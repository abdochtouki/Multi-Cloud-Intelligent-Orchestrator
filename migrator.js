/**
 * migrator.js - MySQL failover with automatic role reversal
 * - Automatic promotion of standby to primary
 * - Automatic reconfiguration of old primary as replica
 * - Handles MySQL 8.4 syntax
 */

import mysql from "mysql2/promise";
import { exec } from "child_process";
import { promisify } from "util";
import { MYSQL, NODES } from "./config.js";
import { log } from "./logger.js";

const execAsync = promisify(exec);
let migrationHistory = [];

// ─────────────────────────────────────────────────────────
// Internal MySQL command executor
// ─────────────────────────────────────────────────────────
async function mysqlCmd(host, sql, useStandbyCreds = false) {
  let connection;
  try {
    // Determine which credentials to use based on host
    let creds;
    if (host === MYSQL.primary.host) {
      creds = MYSQL.primary;
    } else if (host === MYSQL.standby.host) {
      creds = MYSQL.standby;
    } else {
      // Default to primary
      creds = MYSQL.primary;
    }

    connection = await mysql.createConnection({
      host,
      user: creds.user,
      password: creds.password,
      database: creds.database,
      port: creds.port,
      connectTimeout: 10000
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
// getReplicationStatus - Queries the STANDBY node
// ─────────────────────────────────────────────────────────
export async function getReplicationStatus() {
  const result = await mysqlCmd(MYSQL.standby.host, "SHOW REPLICA STATUS");

  if (!result.success) {
    log(`Replication check failed: ${result.error}`, "error");
    return {
      io_running: "CONN_FAILED",
      sql_running: "CONN_FAILED",
      lag_seconds: -1,
      source_host: MYSQL.standby.host,
      last_error: `Cannot connect to standby: ${result.error}`,
      safe_to_migrate: false,
      error: result.error
    };
  }

  if (!result.result || result.result.length === 0) {
    return {
      io_running: "NOT_CONFIGURED",
      sql_running: "NOT_CONFIGURED",
      lag_seconds: -1,
      source_host: "none",
      last_error: "No replica configured on standby node",
      safe_to_migrate: false,
      error: null
    };
  }

  const r = result.result[0];

  // Handle both MySQL 8.4 (Replica_*) and older (Slave_*)
  const io_running = r.Replica_IO_Running ?? r.Slave_IO_Running ?? "ERR";
  const sql_running = r.Replica_SQL_Running ?? r.Slave_SQL_Running ?? "ERR";
  const lag = r.Seconds_Behind_Source ?? r.Seconds_Behind_Master ?? -1;
  const source_host = r.Source_Host ?? r.Master_Host ?? "unknown";
  const last_error = r.Last_IO_Error || r.Last_SQL_Error || "None";

  return {
    io_running: String(io_running),
    sql_running: String(sql_running),
    lag_seconds: typeof lag === "number" ? lag : -1,
    source_host,
    last_error,
    safe_to_migrate: io_running === "Yes" && sql_running === "Yes" && lag >= 0 && lag < 10,
    error: null
  };
}

// ─────────────────────────────────────────────────────────
// syncCheck - Returns safeToMigrate only when ALL checks pass
// ─────────────────────────────────────────────────────────
export async function syncCheck() {
  const rep = await getReplicationStatus();

  const ioOk = rep.io_running === "Yes";
  const sqlOk = rep.sql_running === "Yes";
  const lag = rep.lag_seconds;
  const lagOk = lag >= 0 && lag <= 10;

  const issues = [];
  if (!ioOk) issues.push(`IO thread not running (${rep.io_running})`);
  if (!sqlOk) issues.push(`SQL thread not running (${rep.sql_running})`);
  if (lag < 0) issues.push("Cannot read replication lag (connection issue)");
  else if (!lagOk) issues.push(`Replication lag too high: ${lag}s (max 10s)`);
  if (rep.error) issues.push(`Connection error: ${rep.error}`);

  const safeToMigrate = ioOk && sqlOk && lagOk && issues.length === 0;

  return {
    inSync: ioOk && sqlOk,
    lagSeconds: lag,
    safeToMigrate,
    ioRunning: rep.io_running,
    sqlRunning: rep.sql_running,
    sourceHost: rep.source_host,
    issues,
    lastError: rep.last_error
  };
}

// ─────────────────────────────────────────────────────────
// promoteStandby - Automatic failover with role reversal
// ─────────────────────────────────────────────────────────
export async function promoteStandby(reason = "") {
  log("═══════════════════════════════════════", "warning");
  log("  INITIATING FAILOVER: Azure → AWS", "warning");
  log(`  Reason: ${reason}`, "warning");
  log("═══════════════════════════════════════", "warning");

  const migration = {
    time: new Date().toISOString(),
    from: "azure",
    to: "aws",
    reason,
    status: "failed",
    error: null
  };

  try {
    // Step 1: Stop replica on AWS
    const stopResult = await mysqlCmd(MYSQL.standby.host, "STOP REPLICA");
    if (!stopResult.success) {
      throw new Error(`Failed to stop replica: ${stopResult.error}`);
    }
    log("✅ Replica stopped on AWS", "success");

    // Step 2: Reset replica on AWS (make it standalone primary)
    const resetResult = await mysqlCmd(MYSQL.standby.host, "RESET REPLICA ALL");
    if (!resetResult.success) {
      throw new Error(`Failed to reset replica: ${resetResult.error}`);
    }
    log("✅ AWS reset - now standalone", "success");

    // Step 3: Make AWS writable
    await mysqlCmd(MYSQL.standby.host, "SET GLOBAL read_only = OFF");
    await mysqlCmd(MYSQL.standby.host, "SET GLOBAL super_read_only = OFF");
    log("✅ AWS set to writable (primary)", "success");

    // Step 4: Get master status from AWS
    const masterStatus = await mysqlCmd(MYSQL.standby.host, "SHOW BINARY LOG STATUS");
    let masterFile = "mysql-bin.000001";
    let masterPos = 4;

    if (masterStatus.success && masterStatus.result?.[0]) {
      masterFile = masterStatus.result[0].File;
      masterPos = masterStatus.result[0].Position;
      log(`✅ AWS master: ${masterFile} at position ${masterPos}`, "info");
    }

    // Step 5: Make Azure read-only and configure as replica of AWS
    log("Configuring Azure as replica of AWS...", "info");

    await mysqlCmd(MYSQL.primary.host, "SET GLOBAL read_only = ON");
    await mysqlCmd(MYSQL.primary.host, "SET GLOBAL super_read_only = ON");
    await mysqlCmd(MYSQL.primary.host, "STOP REPLICA");
    await mysqlCmd(MYSQL.primary.host, "RESET REPLICA ALL");

    const changeResult = await mysqlCmd(MYSQL.primary.host, `
      CHANGE REPLICATION SOURCE TO
        SOURCE_HOST = '${MYSQL.standby.host}',
        SOURCE_USER = 'replicator',
        SOURCE_PASSWORD = 'ReplicaPass123!',
        SOURCE_PORT = 3306,
        SOURCE_LOG_FILE = '${masterFile}',
        SOURCE_LOG_POS = ${masterPos},
        GET_SOURCE_PUBLIC_KEY = 1
    `);

    if (!changeResult.success) {
      throw new Error(`Failed to configure Azure as replica: ${changeResult.error}`);
    }

    await mysqlCmd(MYSQL.primary.host, "START REPLICA");
    log("✅ Azure configured as replica of AWS", "success");

    migration.status = "success";
    migrationHistory.push(migration);

    log("🟢 FAILOVER COMPLETE — AWS is PRIMARY, Azure is STANDBY", "success");
    log("⚠️ Update your app connection strings to point to AWS!", "warning");

    return { success: true, newPrimary: "aws" };

  } catch (err) {
    migration.error = err.message;
    migrationHistory.push(migration);
    log(`❌ Failover failed: ${err.message}`, "error");
    return { success: false, error: err.message };
  }
}

// ─────────────────────────────────────────────────────────
// rollbackToAzure - Rollback to Azure as primary
// ─────────────────────────────────────────────────────────
export async function rollbackToAzure(reason = "") {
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
    // Step 1: Stop replica on Azure
    const stopResult = await mysqlCmd(MYSQL.primary.host, "STOP REPLICA");
    if (!stopResult.success) {
      throw new Error(`Failed to stop replica: ${stopResult.error}`);
    }
    log("✅ Replica stopped on Azure", "success");

    // Step 2: Reset replica on Azure
    const resetResult = await mysqlCmd(MYSQL.primary.host, "RESET REPLICA ALL");
    if (!resetResult.success) {
      throw new Error(`Failed to reset replica: ${resetResult.error}`);
    }
    log("✅ Azure reset - now standalone", "success");

    // Step 3: Make Azure writable
    await mysqlCmd(MYSQL.primary.host, "SET GLOBAL read_only = OFF");
    await mysqlCmd(MYSQL.primary.host, "SET GLOBAL super_read_only = OFF");
    log("✅ Azure set to writable (primary)", "success");

    // Step 4: Get master status from Azure
    const masterStatus = await mysqlCmd(MYSQL.primary.host, "SHOW BINARY LOG STATUS");
    let masterFile = "mysql-bin.000001";
    let masterPos = 4;

    if (masterStatus.success && masterStatus.result?.[0]) {
      masterFile = masterStatus.result[0].File;
      masterPos = masterStatus.result[0].Position;
      log(`✅ Azure master: ${masterFile} at position ${masterPos}`, "info");
    }

    // Step 5: Make AWS read-only and configure as replica of Azure
    log("Configuring AWS as replica of Azure...", "info");

    await mysqlCmd(MYSQL.standby.host, "SET GLOBAL read_only = ON");
    await mysqlCmd(MYSQL.standby.host, "SET GLOBAL super_read_only = ON");
    await mysqlCmd(MYSQL.standby.host, "STOP REPLICA");
    await mysqlCmd(MYSQL.standby.host, "RESET REPLICA ALL");

    const changeResult = await mysqlCmd(MYSQL.standby.host, `
      CHANGE REPLICATION SOURCE TO
        SOURCE_HOST = '${MYSQL.primary.host}',
        SOURCE_USER = 'replicator',
        SOURCE_PASSWORD = 'ReplicaPass123!',
        SOURCE_PORT = 3306,
        SOURCE_LOG_FILE = '${masterFile}',
        SOURCE_LOG_POS = ${masterPos},
        GET_SOURCE_PUBLIC_KEY = 1
    `);

    if (!changeResult.success) {
      throw new Error(`Failed to configure AWS as replica: ${changeResult.error}`);
    }

    await mysqlCmd(MYSQL.standby.host, "START REPLICA");
    log("✅ AWS configured as replica of Azure", "success");

    migration.status = "success";
    migrationHistory.push(migration);

    log("🟢 ROLLBACK COMPLETE — Azure is PRIMARY, AWS is STANDBY", "success");

    return { success: true, newPrimary: "azure" };

  } catch (err) {
    migration.error = err.message;
    migrationHistory.push(migration);
    log(`❌ Rollback failed: ${err.message}`, "error");
    return { success: false, error: err.message };
  }
}

// ─────────────────────────────────────────────────────────
// testConnection - Test MySQL connectivity
// ─────────────────────────────────────────────────────────
export async function testConnection(node) {
  const host = node === "azure" ? NODES.azure.ip : NODES.aws.ip;
  const start = Date.now();
  const result = await mysqlCmd(host, "SELECT VERSION() AS v");

  if (!result.success) {
    return {
      reachable: false,
      responseMs: -1,
      version: "unknown",
      error: result.error
    };
  }

  return {
    reachable: true,
    responseMs: Date.now() - start,
    version: result.result[0]?.v ?? "unknown",
    error: null
  };
}

// ─────────────────────────────────────────────────────────
// createBackup - Create database backup
// ─────────────────────────────────────────────────────────
export async function createBackup() {
  const ts = Date.now();
  const filename = `/tmp/backup_${ts}.sql`;

  try {
    log(`Creating backup from primary → ${filename}`, "info");

    const cmd = [
      "mysqldump",
      `-h${MYSQL.primary.host}`,
      `-u${MYSQL.primary.user}`,
      `-p${MYSQL.primary.password}`,
      `--port=${MYSQL.primary.port}`,
      "--ssl-mode=DISABLED",
      "--single-transaction",
      "--quick",
      MYSQL.primary.database,
      `> ${filename}`
    ].join(" ");

    await execAsync(cmd);

    const { stdout } = await execAsync(`du -m ${filename} | cut -f1`);
    const sizeMb = parseFloat(stdout.trim()) || 0;

    log(`✅ Backup created: ${filename} (${sizeMb}MB)`, "success");
    return { success: true, file: filename, sizeMb, timestamp: ts };

  } catch (err) {
    log(`Backup failed: ${err.message}`, "error");
    return { success: false, error: err.message };
  }
}

// ─────────────────────────────────────────────────────────
// getMigrationHistory / getBackupList
// ─────────────────────────────────────────────────────────
export function getMigrationHistory() {
  return migrationHistory;
}

export async function getBackupList() {
  try {
    const { stdout } = await execAsync("ls -la /tmp/backup_*.sql 2>/dev/null || echo ''");
    if (!stdout.trim()) return [];

    return stdout.trim().split("\n").filter(Boolean).map(line => {
      const parts = line.split(/\s+/);
      const file = parts[parts.length - 1];
      const size = parseInt(parts[4] || "0", 10);
      return {
        file,
        sizeMb: Math.round(size / 1024 / 1024 * 100) / 100,
        created: new Date(parseInt(file.replace(/\D/g, "").slice(0, 13))).toISOString()
      };
    });
  } catch {
    return [];
  }
}