import "dotenv/config";

export const PROMETHEUS_URL = process.env.PROMETHEUS_URL || "http://localhost:9090";
export const GROQ_MODEL     = "llama-3.1-8b-instant";
export const GROQ_API_KEY   = process.env.GROQ_API_KEY || "";
export const PORT           = parseInt(process.env.PORT) || 3000;
export const POLL_INTERVAL  = 2000;   // metrics push every 5s
export const AI_INTERVAL    = 30000;  // AI decision every 30s

export const NODES = {
  azure: { ip: "20.210.104.38", role: "PRIMARY_DB"  },
  aws:   { ip: "13.49.244.123", role: "STANDBY_DB"  },
  kali:  { ip: "localhost",     role: "ORCHESTRATOR" }
};

export const MYSQL = {
  primary: {
    host:     "20.210.104.38",
    user:     "monitor",
    password: "MonitorPass123!",
    database: "orchestratordb",
    port:     3306
  },
  standby: {
    host:     "13.49.244.123",
    user:     "monitor",
    password: "MonitorPass123!",
    database: "orchestratordb",
    port:     3306
  }
};

export const THRESHOLDS = { cpu: 80, ram: 90, disk: 85, lag: 10, streaks: 2 };
export const OFFPEAK    = { start: 22, end: 6 };
export const UNDERUTILIZED = { cpu: 20, ram: 30, disk: 10, windowMinutes: 15 };
export const FORECAST = {
  lookbackMinutes: 30,
  horizonMinutes: 15,
  stepSeconds: 60,
  minSamples: 10,
  minSlopePerMin: 0.1
};
export const CLOUD = {
  actionCooldownMs: parseInt(process.env.CLOUD_ACTION_COOLDOWN_MS) || 600000,
  proactiveScale: process.env.FORECAST_PROACTIVE_SCALE === "true"
};