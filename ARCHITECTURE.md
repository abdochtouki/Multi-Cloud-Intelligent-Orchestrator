# Architecture & Design Decisions

## System Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                     WEB BROWSER (CLIENT)                        │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │  Real-Time Dashboard (HTML/CSS/Vanilla JavaScript)       │   │
│  │  - 4 Tabs: Dashboard, AI Chat, Actions, Event Logs       │   │
│  │  - Live metrics, health score, replication status        │   │
│  │  - Cost analysis, AI recommendations                     │   │
│  │  - Manual controls (failover, backup, scheduler)         │   │
│  └──────────────────────────────────────────────────────────┘   │
└────────────────────────────┬─────────────────────────────────────┘
                             │
                      WebSocket (wss://)
                      Binary Protocol: JSON
                             │
┌────────────────────────────▼─────────────────────────────────────┐
│              EXPRESS.JS SERVER + WEBSOCKET SERVER                │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │  server.js - HTTP + WebSocket Handler                    │   │
│  │  - REST endpoints: /api/health, /, /public/*             │   │
│  │  - WebSocket: broadcast to all clients, handle incoming  │   │
│  │  - Three async loops: metrics (5s), AI (30s), pricing    │   │
│  └──────────────────────────────────────────────────────────┘   │
└────┬──────────┬──────────┬──────────┬──────────┬──────────────────┘
     │          │          │          │          │
     ▼          ▼          ▼          ▼          ▼
 ┌────────┐ ┌───────┐ ┌────────┐ ┌────────┐ ┌──────────┐
 │metrics │ │analyzer│ │ai_    │ │migrator│ │pricing   │
 │.js     │ │.js     │ │engine.│ │.js     │ │.js       │
 │        │ │        │ │js     │ │        │ │          │
 │Prom    │ │Breach  │ │Groq   │ │MySQL   │ │Azure+AWS │
 │HTTP    │ │Detect  │ │LLM    │ │Failover│ │API       │
 │API     │ │Streak  │ │Chat   │ │Backup  │ │Caching   │
 └────────┘ └───────┘ └────────┘ └────────┘ └──────────┘
     │          │          │          │          │
     └──────────┴──────────┴──────────┴──────────┘
                         │
        ┌────────────────┼────────────────┐
        │                │                │
        ▼                ▼                ▼
   ┌─────────┐      ┌─────────┐     ┌──────────┐
   │ Azure   │      │ AWS     │     │Prometheus│
   │ MySQL   │      │ MySQL   │     │ (9090)   │
   │(Primary)│      │(Standby)│     │ PromQL   │
   │20.210   │      │13.60    │     │HTTP API  │
   │Replic.  │◄────►│Replic.  │     │Scrape    │
   │Stream   │      │Sync     │     │Interval  │
   └─────────┘      └─────────┘     └──────────┘
```

## Data Flow Lifecycle

### 1. Metrics Collection (Every 5 seconds)

```
server.js:metricsLoop()
  ↓
metrics.js:getAllMetrics()
  ↓
Prometheus HTTP API queries (6 parallel):
  - getCPU()        → PromQL: avg CPU by node
  - getRAM()        → PromQL: available memory
  - getDisk()       → PromQL: disk usage
  - getLoadAvg()    → PromQL: load average
  - getNetworkRx()  → PromQL: network receive rate
  ↓
Returns: { azure, aws, kali: { cpu, ram, disk, load, net_kbps } }
  ↓
analyzer.js:analyze()
  ↓
Check each metric against THRESHOLDS:
  - If breaching: increment streak counter
  - If not breaching: reset streak counter
  - If streak >= 2: add to breaches array
  ↓
Returns: { breaches: [...], report: "...", raw: metrics }
  ↓
computeHealthScore() in server.js
  ↓
Deduct points for:
  - High CPU/RAM (Azure primary)
  - Replication IO/SQL stopped
  - Replication lag > 5s
  - Multiple breaches
  ↓
Broadcast to all WebSocket clients:
  - "metrics"       → Raw metrics for UI charts
  - "health_score"  → Score 0-100, grade A-F
  - "alert"         → Each breach as separate alert
```

### 2. AI Decision Loop (Every 30 seconds)

```
server.js:aiLoop()
  ↓
Call metricsLoop() internally to get fresh data
  ↓
analyzer.js:analyze()
  ↓
ai_engine.js:decide()
  ↓
If breaches.length === 0:
  Return { action: "wait", urgency: "low", ... }
Else:
  Call ai_engine.js:askLLM()
    ↓
    SYSTEM_PROMPT:
    "You are AI brain of multi-cloud orchestrator.
     Infrastructure: azure (primary), aws (standby), kali (orchestrator)
     Available actions: wait, alert, migrate, scale_down, move_to_offpeak
     RULES:
     1. Only migrate if azure breaching 2+ consecutive polls
     2. AWS/kali spikes don't justify migration
     3. Be conservative—migration is irreversible
     Return valid JSON only."
    ↓
    groq.chat.completions.create({
      model: "llama-3.3-70b-versatile",
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: analysis.report }
      ],
      temperature: 0.2,
      response_format: { type: "json_object" }
    })
    ↓
    Parse JSON response
    ↓
    Return decision object

If decision.action === "migrate":
  Check syncCheck():
    ↓ Queries SHOW REPLICA STATUS
    ↓ Returns { safeToMigrate, lagSeconds, issues }
  ↓
  If safeToMigrate:
    Call migrator.js:promoteStandby()
      ↓ STOP REPLICA on AWS
      ↓ RESET REPLICA ALL on AWS
      ↓ Log migration to migrationHistory
      ↓ Emit "success" event

Broadcast to all WebSocket clients:
  - "ai_decision"    → Action, urgency, reason, recommendation
  - "migration_result" (if triggered)
```

### 3. Pricing Loop (Every 60 seconds)

```
server.js:pricingLoop()
  ↓
pricing.js:getCurrentCosts()
  ↓
Check priceCache (1 hour TTL):
  If cached and fresh: Return cached
  Else: Fetch fresh
  ↓
getAzurePrice():
  Fetch: https://prices.azure.com/api/retail/prices?
         serviceName=Virtual%20Machines&
         armRegionName=eastus&skuName=B1S&
         priceType=Consumption
  ↓
  Parse items[0].retailPrice ($/hour)
  Fallback: $0.05 if error
  ↓
getAWSPrice():
  Fetch: https://ec2.shop?instance=t3.micro&
         region=us-east-1&os=linux
  Accept: application/json
  ↓
  Parse spot_price or linux_price
  Fallback: $0.03 if error
  ↓
Calculate costs:
  - Azure hourly: $X
  - Azure daily:  $X * 24
  - Azure monthly: $X * 730
  ↓
  - AWS hourly: $Y
  - AWS daily:  $Y * 24
  - AWS monthly: $Y * 730
  ↓
  savings = | azure_monthly - aws_monthly |
  cheaper = (savings < 0 ? "aws" : "azure")
  ↓
sessionCost():
  hours = (Date.now() - startTime) / 3600000
  azureTotal = 0.05 * hours
  awsTotal = 0.03 * hours

Cache result for 1 hour

Broadcast to all WebSocket clients:
  - "pricing" → Complete pricing object with session costs
```

## WebSocket Message Protocol

### Message Format
```javascript
{
  type: string,           // Message type identifier
  data: object | array,   // Payload data
  ts: number             // Server timestamp (milliseconds)
}
```

### Server → Client Messages

#### metrics
```javascript
{
  type: "metrics",
  data: {
    azure: { cpu: 45.2, ram: 78.5, disk: 32.1, load: 2.3, net_kbps: 1024 },
    aws:   { cpu: 28.3, ram: 52.0, disk: 21.5, load: 1.1, net_kbps: 512 },
    kali:  { cpu: 12.0, ram: 34.2, disk: 15.0, load: 0.5, net_kbps: 256 }
  }
}
```

#### replication
```javascript
{
  type: "replication",
  data: {
    io_running: "Yes",
    sql_running: "Yes",
    lag_seconds: 2,
    source_host: "20.210.104.38",
    last_error: ""
  }
}
```

#### ai_decision
```javascript
{
  type: "ai_decision",
  data: {
    action: "wait|alert|migrate|scale_down|move_to_offpeak",
    urgency: "low|medium|high|critical",
    reason: "System healthy, all metrics within thresholds",
    affected_nodes: ["azure"],
    recommendation: "Continue monitoring"
  }
}
```

#### health_score
```javascript
{
  type: "health_score",
  data: {
    score: 92,
    grade: "A",
    deductions: ["Azure CPU trending high"],
    color: "#22c55e"
  }
}
```

#### pricing
```javascript
{
  type: "pricing",
  data: {
    azure: { hourly: 0.05, daily: 1.20, monthly: 36.50, source: "Azure API" },
    aws: { hourly: 0.03, daily: 0.72, monthly: 21.90, source: "EC2.shop" },
    comparison: {
      cheaper: "aws",
      savingsPerMonth: 14.60,
      recommendation: "AWS saves $14.60/month"
    },
    session: { azureTotal: 0.15, awsTotal: 0.09, sessionHours: 3.2 },
    lastUpdated: "2024-06-02T18:30:00.000Z"
  }
}
```

#### alert
```javascript
{
  type: "alert",
  data: {
    node: "azure",
    metric: "cpu",
    value: 85.5,
    threshold: 80,
    streak: 2
  }
}
```

#### event_log
```javascript
{
  type: "event_log",
  data: [
    { time: "2024-06-02T18:30:00.000Z", level: "info", message: "Client connected" },
    { time: "2024-06-02T18:30:05.000Z", level: "warning", message: "Azure CPU breach: 85%" }
  ]
}
```

### Client → Server Messages

#### chat
```javascript
{
  type: "chat",
  data: {
    message: "Should we migrate to AWS?",
    history: [
      { role: "user", content: "What's the current CPU?" },
      { role: "assistant", content: "Azure CPU is at 45%..." }
    ]
  }
}
```

#### migrate
```javascript
{
  type: "migrate",
  data: {
    reason: "Manual trigger due to high load"
  }
}
```

#### sync_check
```javascript
{
  type: "sync_check",
  data: {}
}
```

#### test_conn
```javascript
{
  type: "test_conn",
  data: {
    node: "azure" | "aws"
  }
}
```

#### backup
```javascript
{
  type: "backup",
  data: {}
}
```

#### toggle_scheduler
```javascript
{
  type: "toggle_scheduler",
  data: {}
}
```

## Module Responsibilities

### config.js
- **Purpose**: Centralized configuration
- **Exports**: Constants for nodes, MySQL, thresholds, off-peak times
- **Dependencies**: dotenv
- **Usage**: Imported by all modules for configuration

### logger.js
- **Purpose**: Event logging with circular buffer
- **Exports**: log(), getEvents(), eventEmitter
- **Storage**: In-memory circular buffer (200 events max)
- **Features**: ANSI color output, EventEmitter for real-time streaming
- **Dependencies**: Node.js events module

### metrics.js
- **Purpose**: Prometheus integration
- **Exports**: getCPU(), getRAM(), getDisk(), getLoadAvg(), getNetworkRx(), getAllMetrics()
- **API**: Prometheus HTTP API (default: localhost:9090)
- **PromQL Queries**: 5 queries aggregated per node
- **Error Handling**: Returns empty {} on failure
- **Dependencies**: native fetch()

### analyzer.js
- **Purpose**: Breach detection and streak tracking
- **Exports**: analyze()
- **Storage**: Internal Map for streak counters
- **Logic**: 
  - Increments streak if value > threshold
  - Resets streak if value ≤ threshold
  - Tracks separately for each node:metric pair
- **Output**: { breaches, primaryStressed, report, raw }
- **Dependencies**: config.js

### ai_engine.js
- **Purpose**: Groq LLM integration
- **Exports**: askLLM(), decide(), chatWithAI()
- **Model**: llama-3.3-70b-versatile (Groq free tier)
- **Rate Limits**: 30 req/min, 14,400 req/day
- **Features**:
  - System prompt with infrastructure context
  - JSON response parsing
  - Error fallback to "wait" action
  - Chat mode with live context injection
- **Dependencies**: groq-sdk, config.js, logger.js

### migrator.js
- **Purpose**: MySQL failover and replication management
- **Exports**: 
  - getReplicationStatus()
  - promoteStandby()
  - testConnection()
  - syncCheck()
  - createBackup()
  - getMigrationHistory()
  - getBackupList()
- **Storage**: In-memory array for migration history
- **Operations**:
  - Connects via mysql2/promise
  - Executes arbitrary SQL
  - Handles connection errors gracefully
- **Dependencies**: mysql2/promise, config.js, logger.js

### pricing.js
- **Purpose**: Cloud cost analysis
- **Exports**: getAzurePrice(), getAWSPrice(), getCurrentCosts(), getSessionCost()
- **API Calls**:
  - Azure Retail Prices API (free, no auth)
  - EC2.shop (community API)
- **Caching**: 1 hour TTL for getCurrentCosts()
- **Fallbacks**: $0.05 (Azure), $0.03 (AWS) on API failure
- **Session Tracking**: Hours elapsed since server start
- **Dependencies**: native fetch()

### scheduler.js
- **Purpose**: Off-peak scheduling for auto-migrations
- **Exports**: 
  - isOffPeak()
  - getScheduleStatus()
  - toggleAuto()
  - isAutoEnabled()
  - shouldAutoMigrate()
- **Off-Peak Hours**: 22:00-06:00 UTC (configurable)
- **Auto-Migrate Conditions**: 
  1. isOffPeak() === true
  2. autoEnabled === true
  3. Replication IO/SQL running
  4. No active breaches
- **Dependencies**: config.js

### server.js
- **Purpose**: Main application server
- **Structure**: Express.js + ws (WebSocket)
- **Endpoints**:
  - GET / → Serve index.html
  - GET /api/health → { status, uptime }
  - Static: /public/* → Dashboard assets
- **WebSocket Handlers**:
  - connection → Send full current state
  - message → Route to appropriate handler
  - close → Log disconnection
- **Async Loops**:
  - metricsLoop (5s) → Metrics, health, alerts
  - aiLoop (30s) → AI decisions, auto-migration
  - pricingLoop (60s) → Cost updates
- **Broadcast Function**: Sends to all connected WebSocket clients
- **Event Listeners**: Listens to logger.eventEmitter for instant event propagation
- **Dependencies**: All modules above

### public/index.html
- **Purpose**: Single-page dashboard application
- **Architecture**: Vanilla HTML/CSS/JavaScript (no frameworks)
- **CSS Styling**: 
  - Custom theme with CSS variables
  - Responsive grid layout
  - Glassmorphism effects
  - Dark mode (slate/blue color scheme)
  - Progress bars with dynamic coloring
- **JavaScript**:
  - WebSocket client (automatic reconnection)
  - Message handlers for each message type
  - DOM update functions
  - Event delegation for buttons/inputs
  - Chart.js integration (JS included via CDN)
- **UI Elements**:
  - 4 tabs: Dashboard, AI Chat, Actions, Logs
  - Real-time metrics panels
  - Health score visualization
  - Chat interface with message history
  - Migration controls
  - Event log stream
  - Status badge

## State Management

### Server-Side State

```javascript
// In server.js
const startTime = new Date();                  // Session start
let lastMetrics = {};                         // Current metrics
let lastReplication = {};                     // Current replication status
let lastDecision = { action: "wait", ... };   // Latest AI decision
let lastPricing = {};                         // Latest pricing
let chatHistory = [];                         // Conversation history

// In analyzer.js
const streakMap = new Map();                  // Breach streak counters

// In migrator.js
const migrationHistory = [];                  // Migration audit trail

// In pricing.js
let priceCache = null;                        // Cached prices
let cacheTime = 0;                            // Cache timestamp

// In scheduler.js
let autoEnabled = false;                      // Scheduler toggle
```

### Client-Side State

```javascript
// In browser (index.html)
// Implicit state updated via DOM manipulation
const chatHistory = [];                       // Chat messages in UI

// All metrics shown in real-time via WebSocket updates
// No client-side cache—server is single source of truth
```

## Error Handling Strategy

### Graceful Degradation

| Component | Error | Fallback |
|-----------|-------|----------|
| Prometheus | Connection refused | Return {} (empty metrics) |
| MySQL | Connection failed | Replication status shows "ERR" |
| Groq API | Rate limit exceeded | Return "wait" action |
| Groq API | Invalid API key | Return "wait" with notification |
| Pricing API | 404 Not found | Use hardcoded fallback prices |
| WebSocket | Connection lost | Client shows "DISCONNECTED" badge |

### Logging

```javascript
// All errors logged via logger.js
log("Error message", "error");

// Creates event:
// { time: "2024-...", level: "error", message: "Error message" }

// Emitted via eventEmitter to all WebSocket clients instantly
// Also buffered in circular buffer (last 200 events)
```

## Performance Characteristics

### Throughput
- Metrics: 1 request every 5s (6 PromQL queries in parallel)
- AI Decisions: 1 LLM call every 30s (only if breaches detected)
- Pricing: 1 API call every 60s (cached for 1 hour after first call)
- Replication: 1 query every 10s (only in metrics loop)

### Latency
- Metrics → Dashboard: ~50-100ms (WebSocket broadcast)
- LLM Response: ~200-500ms (Groq free tier ~200ms)
- MySQL Query: ~10-50ms (local network, depends on query)
- Prometheus Query: ~5-20ms (local Prometheus instance)

### Memory
- Circular log buffer: ~20KB (200 events × 100 bytes avg)
- Streak map: ~100 bytes (max 9 nodes × 3 metrics)
- Migration history: ~1KB per migration (timestamp, nodes, reason)
- Chat history: ~10-100KB (depends on conversation length)
- WebSocket connections: ~10-50KB per connected client

### Network
- Per-client bandwidth: ~1-2 KB/s (metrics only, excluding chat)
- UI assets: ~50KB (index.html single page)
- JavaScript: ~50KB (Vanilla JS, no frameworks)

## Scalability

### Horizontal Scaling
To support multiple orchestrators:

```javascript
// Use Redis for shared state
import redis from "redis";
const redisClient = redis.createClient();

// Publish metrics to Redis channel
redisClient.publish("orchestrator:metrics", JSON.stringify(metrics));

// Subscribe to other orchestrators
redisClient.subscribe("orchestrator:*");
```

### Supporting More Nodes

Update config.js:
```javascript
export const NODES = {
  azure:  { ip: "20.210.104.38", role: "PRIMARY_DB" },
  aws:    { ip: "13.60.156.39",  role: "STANDBY_DB" },
  gcp:    { ip: "34.x.x.x",      role: "SECONDARY_DB" },
  azure2: { ip: "40.x.x.x",      role: "CACHE_LAYER" },
  // ... up to N nodes
};
```

Each node automatically:
- Queried by metrics.js
- Analyzed by analyzer.js
- Included in AI context
- Displayed in dashboard

### Load Testing

```bash
# Simulate high WebSocket traffic
npm install -g artillery

artillery run load-test.yml
```

## Security Considerations

### Current State (Development)
- No authentication
- Plaintext WebSocket (ws://)
- MySQL credentials hardcoded
- No input validation

### Production Requirements

1. **WebSocket Security**
   - Use WSS (TLS/SSL)
   - Implement JWT authentication
   - Rate limit by IP
   - Message size limits

2. **Database Security**
   - Use secrets manager (AWS Secrets Manager, HashiCorp Vault)
   - Rotate credentials regularly
   - Restrict MySQL user to orchestratordb only
   - Use SSH tunneling if across internet

3. **API Security**
   - Validate all inputs server-side
   - Sanitize Groq responses
   - Implement CSRF protection
   - Add HTTP security headers

4. **Monitoring**
   - Log all migration actions (immutable audit trail)
   - Alert on unauthorized access attempts
   - Monitor resource usage (prevent DoS)
   - Encrypt logs containing sensitive data

---

**This architecture balances simplicity, real-time responsiveness, and reliability for multi-cloud database orchestration.**
