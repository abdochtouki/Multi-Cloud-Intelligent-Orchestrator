/**
 * server.js
 * Express + WebSocket server.
 * - Pushes metrics every 5s via WebSocket (no polling needed)
 * - AI decision loop every 30s
 * - Pricing loop every 60s
 * - computeHealthScore uses lag_seconds (consistent with migrator.js)
 */

import express        from "express";
import { WebSocketServer } from "ws";
import { createServer }    from "http";
import { fileURLToPath }   from "url";
import { dirname, join }   from "path";
import mysql from "mysql2/promise"; 
import { PORT, POLL_INTERVAL, AI_INTERVAL, MYSQL, CLOUD } from "./config.js";
import { log, getEvents, eventEmitter }     from "./logger.js";
import { getAllMetrics }                     from "./metrics.js";
import { analyze }                          from "./analyzer.js";
import { decide, chatWithAI }               from "./ai_engine.js";
import {
  getReplicationStatus,
  promoteStandby,
  testConnection,
  syncCheck,
  createBackup,
  getMigrationHistory,
  getBackupList
} from "./migrator.js";
import { getCurrentCosts, getSessionCost } from "./pricing.js";
import { getForecast } from "./forecast.js";
import { executeCloudAction } from "./cloud/index.js";
import {
  getScheduleStatus,
  shouldAutoMigrate,
  toggleAuto
} from "./scheduler.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname  = dirname(__filename);

const app    = express();
const server = createServer(app);
const wss    = new WebSocketServer({ server });

const startTime = new Date();

// Shared state — pushed to every new client on connect
let lastMetrics     = {};
let lastReplication = {};
let lastDecision    = { action: "wait", urgency: "low", reason: "Starting..." };
let lastPricing     = {};
let lastUnderutilized = [];
let lastUnderutilizedKey = "";
let lastForecast = null;
let lastCloudAction = { key: "", time: 0 };

function shouldExecuteCloudAction(action, nodes) {
  const key = `${action}:${(nodes || []).slice().sort().join(",")}`;
  const now = Date.now();
  if (lastCloudAction.key === key && now - lastCloudAction.time < CLOUD.actionCooldownMs) {
    return false;
  }
  lastCloudAction = { key, time: now };
  return true;
}

app.use(express.json());
app.use(express.static(join(__dirname, "public")));

app.get("/",           (req, res) => res.sendFile(join(__dirname, "public", "index.html")));
app.get("/api/health", (req, res) => res.json({ status: "ok", uptime: process.uptime() }));

// ─────────────────────────────────────────────────────────
// Broadcast helper
// ─────────────────────────────────────────────────────────
function broadcast(type, data) {
  const msg = JSON.stringify({ type, data, ts: Date.now() });
  wss.clients.forEach(client => {
    if (client.readyState === 1) client.send(msg);
  });
}

// Forward log events to all clients instantly
eventEmitter.on("event", event => broadcast("event_log", event));

// ─────────────────────────────────────────────────────────
// Helper: MySQL command execution
// ─────────────────────────────────────────────────────────
async function mysqlCmd(host, sql) {
  let connection;
  try {
    const creds = host === MYSQL.primary.host ? MYSQL.primary : MYSQL.standby;
    connection = await mysql.createConnection({
      host,
      user: creds.user,
      password: creds.password,
      database: creds.database,
      port: creds.port,
      connectTimeout: 5000
    });
    const [rows] = await connection.execute(sql);
    return { success: true, result: rows, error: null };
  } catch (err) {
    return { success: false, result: null, error: err.message };
  } finally {
    if (connection) await connection.end().catch(() => {});
  }
}

// ─────────────────────────────────────────────────────────
// Helper: Check read-only status
// ─────────────────────────────────────────────────────────
async function checkReadOnly(host) {
  let connection;
  try {
    const creds = host === MYSQL.primary.host ? MYSQL.primary : MYSQL.standby;
    connection = await mysql.createConnection({
      host, 
      user: creds.user, 
      password: creds.password,
      database: creds.database, 
      port: creds.port, 
      connectTimeout: 5000
    });
    const [rows] = await connection.execute("SELECT @@global.read_only AS ro");
    return rows[0]?.ro === 1;
  } catch {
    return null;
  } finally {
    if (connection) await connection.end().catch(() => {});
  }
}

// ─────────────────────────────────────────────────────────
// Rollback: Make Azure primary again
// ─────────────────────────────────────────────────────────
async function rollbackToAzure(reason = "") {
  log("═══════════════════════════════════════", "warning");
  log("  ROLLBACK: AWS → Azure", "warning");
  log(`  Reason: ${reason}`, "warning");
  log("═══════════════════════════════════════", "warning");

  const migration = {
    time: new Date().toISOString(),
    from: "aws",
    to: "azure",
    reason,
    status: "failed",
    error: null
  };

  try {
    // First, ensure Azure is writable
    await mysqlCmd(MYSQL.primary.host, "SET GLOBAL read_only = 0");
    log("✅ Azure set to writable", "success");

    // Stop any existing replication on Azure
    await mysqlCmd(MYSQL.primary.host, "STOP REPLICA");
    
    // Get AWS master status
    const awsStatus = await mysqlCmd(MYSQL.standby.host, "SHOW MASTER STATUS");
    if (awsStatus.success && awsStatus.result?.[0]) {
      const logFile = awsStatus.result[0].File;
      const logPos = awsStatus.result[0].Position;
      
      await mysqlCmd(MYSQL.primary.host, 
        `CHANGE MASTER TO MASTER_HOST='${MYSQL.standby.host}', 
         MASTER_USER='${MYSQL.standby.user}', 
         MASTER_PASSWORD='${MYSQL.standby.password}', 
         MASTER_LOG_FILE='${logFile}', 
         MASTER_LOG_POS=${logPos}`);
      
      await mysqlCmd(MYSQL.primary.host, "START REPLICA");
      log("✅ Azure configured as replica of AWS", "success");
    }

    migration.status = "success";
    const history = getMigrationHistory();
    history.push(migration);
    
    log("🟢 ROLLBACK COMPLETE — Azure is now PRIMARY again", "success");
    return { success: true, newPrimary: "azure" };

  } catch (err) {
    migration.error = err.message;
    const history = getMigrationHistory();
    history.push(migration);
    log(`❌ Rollback failed: ${err.message}`, "error");
    return { success: false, error: err.message };
  }
}

// ─────────────────────────────────────────────────────────
// WebSocket connection handler
// ─────────────────────────────────────────────────────────
wss.on("connection", ws => {
  log("Dashboard client connected", "info");

  // Push current state immediately to new client
  ws.send(JSON.stringify({ type: "metrics",     data: lastMetrics }));
  ws.send(JSON.stringify({ type: "replication", data: lastReplication }));
  ws.send(JSON.stringify({ type: "ai_decision", data: lastDecision }));
  ws.send(JSON.stringify({ type: "pricing",     data: lastPricing }));
  ws.send(JSON.stringify({ type: "underutilized", data: lastUnderutilized }));
  ws.send(JSON.stringify({ type: "forecast",    data: lastForecast }));
  ws.send(JSON.stringify({ type: "event_log",   data: getEvents(50) }));
  ws.send(JSON.stringify({ type: "history",     data: getMigrationHistory() }));

  ws.on("message", async raw => {
    try {
      const msg = JSON.parse(raw);

      switch (msg.type) {

        // ── AI Chat ─────────────────────────────────────
        case "chat": {
          const liveCtx = {
            metrics:     lastMetrics,
            replication: lastReplication,
            primary:     "azure",
            decision:    lastDecision
          };
          const { reply, action } = await chatWithAI(
            msg.data.message,
            msg.data.history || [],
            liveCtx
          );
          ws.send(JSON.stringify({ type: "chat_reply", data: { reply, action } }));

          if (action?.type === "migrate") {
            broadcast("migration_starting", {});
            const result = await promoteStandby("AI chat triggered migration");
            broadcast("migration_result", result);
            broadcast("history", getMigrationHistory());
          }
          break;
        }

        // ── Manual Migration ─────────────────────────────
        case "migrate": {
          const check = await syncCheck();
          if (!check.safeToMigrate) {
            ws.send(JSON.stringify({
              type: "error",
              data: { message: "Not safe to migrate: " + check.issues.join(", ") }
            }));
          } else {
            broadcast("migration_starting", {});
            const result = await promoteStandby(msg.data?.reason || "Manual trigger");
            broadcast("migration_result", result);
            broadcast("history", getMigrationHistory());
          }
          break;
        }

        // ── Sync Check ───────────────────────────────────
        case "sync_check": {
          const result = await syncCheck();
          ws.send(JSON.stringify({ type: "sync_result", data: result }));
          break;
        }

        // ── Connection Test ──────────────────────────────
        case "test_conn": {
          const result = await testConnection(msg.data.node);
          ws.send(JSON.stringify({ type: "conn_result", data: result }));
          break;
        }

        // ── Backup ───────────────────────────────────────
        case "backup": {
          const result = await createBackup();
          ws.send(JSON.stringify({ type: "backup_result", data: result }));
          break;
        }

        // ── Scheduler Toggle ─────────────────────────────
        case "toggle_scheduler": {
          const enabled = toggleAuto();
          broadcast("scheduler_toggled", { enabled });
          log(`Off-peak auto-migration ${enabled ? "ENABLED" : "DISABLED"}`, "info");
          break;
        }


        // ── Get ReadOnly Status ──────────────────────────
        case "get_readonly": {
          try {
            const [azureRO, awsRO] = await Promise.all([
              checkReadOnly(MYSQL.primary.host),
              checkReadOnly(MYSQL.standby.host)
            ]);
            ws.send(JSON.stringify({ 
              type: "readonly_status", 
              data: { azure: azureRO, aws: awsRO } 
            }));
          } catch (err) {
            log(`Read-only check failed: ${err.message}`, "error");
          }
          break;
        }

        // ── Rollback (Azure becomes primary again) ────────
        case "rollback": {
          log("ROLLBACK requested: AWS → Azure", "warning");
          const result = await rollbackToAzure(msg.data?.reason || "Manual rollback");
          broadcast("migration_result", result);
          broadcast("history", getMigrationHistory());
          ws.send(JSON.stringify({ type: "migration_result", data: result }));
          break;
        }

        default:
          log(`Unknown WS message type: ${msg.type}`, "warning");
      }

    } catch (err) {
      log(`WebSocket message error: ${err.message}`, "error");
      ws.send(JSON.stringify({ type: "error", data: { message: err.message } }));
    }
  });

  ws.on("close", () => log("Dashboard client disconnected", "info"));
});

// ─────────────────────────────────────────────────────────
// computeHealthScore
// Uses lag_seconds (consistent with migrator.js field name)
// ─────────────────────────────────────────────────────────
function computeHealthScore(metrics, replication, analysis) {
  let score = 100;
  const deductions = [];

  const az  = metrics.azure || {};
  const lag = replication.lag_seconds;

  if ((az.cpu  || 0) > 80) { score -= 20; deductions.push("Azure CPU > 80%"); }
  if ((az.ram  || 0) > 90) { score -= 20; deductions.push("Azure RAM > 90%"); }
  if ((az.disk || 0) > 85) { score -= 10; deductions.push("Azure disk > 85%"); }

  if (replication.io_running  !== "Yes") { score -= 15; deductions.push("Replica IO stopped"); }
  if (replication.sql_running !== "Yes") { score -= 15; deductions.push("Replica SQL stopped"); }

  if (typeof lag === "number" && lag >= 0 && lag > 10) {
    score -= 10;
    deductions.push(`Replication lag ${lag}s`);
  }

  const extra = Math.min(analysis.breaches.length * 5, 15);
  if (extra > 0) {
    score -= extra;
    deductions.push(`${analysis.breaches.length} active alert(s)`);
  }

  score = Math.max(0, Math.min(100, score));

  const grade = score >= 90 ? "A"
              : score >= 75 ? "B"
              : score >= 50 ? "C"
              : score >= 25 ? "D" : "F";

  const color = score >= 80 ? "#00ff87"
              : score >= 50 ? "#ffd60a" : "#ff3c5f";

  return { score: Math.round(score), grade, deductions, color };
}

// ─────────────────────────────────────────────────────────
// Metrics loop — every 5s
// ─────────────────────────────────────────────────────────
async function metricsLoop() {
  try {
    const [metrics, replication] = await Promise.all([
      getAllMetrics(),
      getReplicationStatus()
    ]);
    const analysis = analyze(metrics);
    const health   = computeHealthScore(metrics, replication, analysis);
    const schedule = getScheduleStatus();
    const underutilized = analysis.underutilized || [];

    lastMetrics     = metrics;
    lastReplication = replication;

    broadcast("metrics",      metrics);
    broadcast("replication",  replication);
    broadcast("health_score", health);
    broadcast("schedule",     schedule);

    analysis.breaches.forEach(b => broadcast("alert", b));

    const underutilizedKey = JSON.stringify(underutilized);
    if (underutilizedKey !== lastUnderutilizedKey) {
      lastUnderutilizedKey = underutilizedKey;
      lastUnderutilized = underutilized;
      broadcast("underutilized", underutilized);
    }

  } catch (err) {
    log(`Metrics loop error: ${err.message}`, "error");
  }
}

// ─────────────────────────────────────────────────────────
// AI loop — every 30s
// ─────────────────────────────────────────────────────────
async function aiLoop() {
  try {
    const metrics     = await getAllMetrics();
    const replication = await getReplicationStatus();
    const analysis    = analyze(metrics);
    const decision    = await decide(analysis);

    lastDecision = decision;
    broadcast("ai_decision", decision);

    // AI-triggered migration
    if (decision.action === "migrate") {
      const check = await syncCheck();
      if (check.safeToMigrate) {
        log("AI triggered migration!", "warning");
        const result = await promoteStandby(decision.reason);
        broadcast("migration_result", result);
        broadcast("history", getMigrationHistory());
      } else {
        log(`AI wants to migrate but replication not safe: ${check.issues.join(", ")}`, "warning");
      }
    }

    if (["scale_down", "scale_up", "prepare_scale"].includes(decision.action)) {
      const nodes = decision.affected_nodes || [];
      if (shouldExecuteCloudAction(decision.action, nodes)) {
        const result = await executeCloudAction(decision.action, nodes);
        log(`Cloud action ${decision.action} executed: ${JSON.stringify(result)}`, "info");
        broadcast("event_log", { time: new Date().toISOString(), level: "info", message: `Cloud action ${decision.action} executed` });
      }
    }

    // Off-peak auto scheduler
    if (shouldAutoMigrate(analysis, replication)) {
      log("Scheduler: off-peak auto-migration triggered", "warning");
      const result = await promoteStandby("Off-peak auto scheduler");
      broadcast("migration_result", result);
      broadcast("history", getMigrationHistory());
    }

  } catch (err) {
    log(`AI loop error: ${err.message}`, "error");
  }
}

// ─────────────────────────────────────────────────────────
// Pricing loop — every 60s
// ─────────────────────────────────────────────────────────
async function pricingLoop() {
  try {
    const pricing = await getCurrentCosts();
    const session = getSessionCost(startTime.getTime());
    lastPricing   = { ...pricing, session };
    broadcast("pricing", lastPricing);
  } catch (err) {
    log(`Pricing loop error: ${err.message}`, "error");
  }
}

// ─────────────────────────────────────────────────────────
// Forecast loop — every 60s
// ─────────────────────────────────────────────────────────
async function forecastLoop() {
  try {
    const forecast = await getForecast();
    lastForecast = forecast;
    broadcast("forecast", forecast);

    forecast.alerts.forEach(a => {
      broadcast("alert", {
        node: a.node,
        metric: `forecast_${a.metric}`,
        value: a.predicted,
        threshold: a.threshold,
        streak: `${a.horizonMinutes}m`
      });
    });

    if (CLOUD.proactiveScale && forecast.alerts.length > 0) {
      const nodes = [...new Set(forecast.alerts.map(a => a.node))];
      if (shouldExecuteCloudAction("prepare_scale", nodes)) {
        const result = await executeCloudAction("prepare_scale", nodes);
        log(`Forecast proactive scale executed: ${JSON.stringify(result)}`, "info");
        broadcast("event_log", { time: new Date().toISOString(), level: "info", message: "Forecast proactive scale executed" });
      }
    }
  } catch (err) {
    log(`Forecast loop error: ${err.message}`, "error");
  }
}
// Add this function to detect primary
async function detectPrimary() {
  try {
    const azureRO = await checkReadOnly(MYSQL.primary.host);
    const awsRO = await checkReadOnly(MYSQL.standby.host);
    
    if (azureRO === true && awsRO === false) {
      // AWS is primary, Azure is standby - swap in config
      log("Detected AWS as PRIMARY, swapping roles", "info");
      const temp = { ...MYSQL.primary };
      MYSQL.primary = { ...MYSQL.standby };
      MYSQL.standby = temp;
    }
  } catch (err) {
    log(`Primary detection failed: ${err.message}`, "error");
  }
}

// Call it on startup
await detectPrimary();

// ─────────────────────────────────────────────────────────
// Start
// ─────────────────────────────────────────────────────────
setInterval(metricsLoop,  POLL_INTERVAL);
setInterval(aiLoop,       AI_INTERVAL);
setInterval(pricingLoop,  60_000);
setInterval(forecastLoop, 60_000);

// Initial runs
await metricsLoop();
await aiLoop();
await pricingLoop();
await forecastLoop();

server.listen(PORT, () => {
  console.log(`
╔══════════════════════════════════════════╗
║   MULTI-CLOUD ORCHESTRATOR  v2.0        ║
║                                          ║
║   Dashboard → http://localhost:${PORT}     ║
║   Primary   → Azure  20.210.104.38      ║
║   Standby   → AWS    13.49.244.123      ║
║   Kali      → Brain only (no DB)        ║
╚══════════════════════════════════════════╝`);
  log(`Server running on port ${PORT}`, "success");
});