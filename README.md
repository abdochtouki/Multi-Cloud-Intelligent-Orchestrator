# 🌐 Multi-Cloud Intelligent Orchestrator

A production-ready Node.js application for real-time multi-cloud database orchestration with AI-driven failover management, MySQL replication monitoring, and cost optimization.

## Features

✅ **Real-Time WebSocket Dashboard** - Live metrics streaming (no polling)
✅ **AI-Powered Decisions** - Groq LLM integration for intelligent failover suggestions
✅ **MySQL Failover Management** - Automatic/manual promotion of standby to primary
✅ **Multi-Cloud Cost Analysis** - Real-time Azure & AWS pricing comparison
✅ **Health Scoring** - Comprehensive infrastructure health assessment
✅ **Off-Peak Scheduler** - Automatic migrations during off-peak hours (22:00-06:00 UTC)
✅ **Interactive Chat** - Ask the AI assistant about infrastructure status
✅ **Event Logging** - Real-time event stream with filtering by level
✅ **Replication Monitoring** - Lag detection, sync health, safe migration checks
✅ **Prometheus Integration** - Native PromQL queries for metrics collection

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│ Web Browser - Real-Time Dashboard (HTML/CSS/JS)            │
│ WebSocket ← → Express.js + ws Server                       │
└────────────────────────┬────────────────────────────────────┘
                         │
        ┌────────────────┼────────────────┐
        │                │                │
        ▼                ▼                ▼
┌──────────────┐ ┌──────────────┐ ┌──────────────┐
│ Azure MySQL  │ │ AWS MySQL    │ │ Prometheus   │
│ (Primary)    │ │ (Standby)    │ │ (Metrics)    │
│ 20.210.x.x   │ │ 13.60.x.x    │ │ :9090        │
└──────────────┘ └──────────────┘ └──────────────┘
        │                │
        └────────────────┘
              │
         MySQL Replication
         (Async Streaming)
```

## Tech Stack

- **Runtime**: Node.js 20+
- **Server**: Express.js 4.18
- **Real-Time**: WebSocket (ws 8.16)
- **Database**: MySQL 8.4 (mysql2 3.9)
- **AI/LLM**: Groq SDK (llama-3.3-70b-versatile)
- **Metrics**: Prometheus HTTP API
- **Frontend**: Vanilla HTML/CSS/JavaScript (no frameworks)
- **Fonts**: JetBrains Mono (Google Fonts)

## Installation & Setup

### 1. Clone Repository
```bash
git clone <repo-url>
cd orchestrator
```

### 2. Install Dependencies
```bash
npm install
```

### 3. Configure Environment
Create a `.env` file:
```env
GROQ_API_KEY=your-groq-api-key-here
NODE_ENV=development
```

### 4. Configure Targets (config.js)
Update the IP addresses and credentials for your infrastructure:
```javascript
export const NODES = {
  azure: { ip: "20.210.104.38", role: "PRIMARY_DB"  },
  aws:   { ip: "13.60.156.39",  role: "STANDBY_DB"  },
  kali:  { ip: "localhost",     role: "ORCHESTRATOR" }
};

export const MYSQL = {
  primary: { host:"20.210.104.38", user:"replicator", password:"replicapass123", ... },
  standby: { host:"13.60.156.39",  user:"replicator", password:"replicapass123", ... }
};
```

### 5. Start the Server
**Development** (with auto-reload):
```bash
npm run dev
```

**Production**:
```bash
npm start
```

Server will be available at `http://localhost:3000`

## API Overview

### WebSocket Messages (Server → Client)

| Type | Data | Interval |
|------|------|----------|
| `metrics` | CPU/RAM/Disk/Network per node | 5s |
| `replication` | IO/SQL running, lag, errors | 10s |
| `ai_decision` | Action, urgency, recommendation | 30s |
| `health_score` | Score 0-100, grade A-F, deductions | 5s |
| `pricing` | Azure/AWS hourly/monthly costs | 60s |
| `event_log` | Timestamped log entries | Instant |
| `alert` | Threshold breach notifications | As needed |
| `schedule` | Off-peak window status | 5s |

### WebSocket Messages (Client → Server)

```javascript
// Request AI chat response
{ type: "chat", data: { message: string, history: array } }

// Trigger manual failover
{ type: "migrate", data: { reason: string } }

// Get replication sync status
{ type: "sync_check", data: {} }

// Test connection to node
{ type: "test_conn", data: { node: "azure" | "aws" } }

// Create database backup
{ type: "backup", data: {} }

// Toggle off-peak scheduler
{ type: "toggle_scheduler", data: {} }
```

## File Structure

```
orchestrator/
├── .env                  # Environment variables (GROQ_API_KEY)
├── package.json         # Dependencies & scripts
├── config.js            # Configuration constants
├── server.js            # Main Express + WebSocket server
├── logger.js            # Event logging & circular buffer
├── metrics.js           # Prometheus queries
├── analyzer.js          # Breach detection & streak tracking
├── ai_engine.js         # Groq LLM integration
├── migrator.js          # MySQL failover logic
├── pricing.js           # Azure + AWS cost APIs
├── scheduler.js         # Off-peak scheduling logic
└── public/
    └── index.html       # Dashboard UI (complete single page)
```

## Configuration

### Thresholds (config.js)
```javascript
export const THRESHOLDS = { 
  cpu: 80,      // CPU breach %
  ram: 90,      // RAM breach %
  disk: 85,     // Disk breach %
  lag: 10,      // Replication lag seconds
  streaks: 2    // Consecutive breaches before alert
};
```

### Off-Peak Window (config.js)
```javascript
export const OFFPEAK = { 
  start: 22,    // 22:00 UTC
  end: 6        // 06:00 UTC (next day)
};
```

### Polling Intervals (config.js)
```javascript
export const POLL_INTERVAL = 5000;   // Metrics every 5s
export const AI_INTERVAL = 30000;    // AI decision every 30s
```

## AI Engine

### System Prompt
The AI operates under these rules:
- Only recommend migration if PRIMARY (Azure) is critically stressed for 2+ consecutive polls
- Never migrate on AWS or Kali spikes alone
- Conservative approach—migration is irreversible
- Supports 5 actions: `wait`, `alert`, `migrate`, `scale_down`, `move_to_offpeak`

### Chat Integration
Users can chat with the AI about:
- Current infrastructure status
- Suggested actions
- Cost optimization
- Replication health
- Migration triggers (via `<<<ACTION>>>...<<<END>>>` blocks)

### Example Chat
```
User: "Should we migrate?"
AI: "Azure is experiencing high CPU (85%). Replication lag is within 
    safe limits. Not yet critical. Monitor closely."

User: "What about costs?"
AI: "AWS would save ~$220/month. Azure trending higher. Consider 
    migration for cost optimization during off-peak hours."
```

## Dashboard Features

### 🎨 Tabs

1. **Dashboard** - Real-time metrics, health scores, alerts
2. **AI Assistant** - Chat interface with live context injection
3. **Actions** - Manual controls: failover, backup, scheduler
4. **Event Logs** - Timestamped event stream (last 50 events)

### 📊 Metrics Panels

- **System Health** - Overall score (0-100), grade (A-F)
- **Azure/AWS Nodes** - CPU, RAM, Disk, Network usage with progress bars
- **Replication Status** - IO/SQL threads, lag, safety indicator
- **AI Decision** - Current recommendation with urgency level
- **Cost Analysis** - Hourly/monthly pricing, savings, session cost
- **Active Alerts** - Real-time threshold breach notifications

### 🎛️ Controls

- **Test Connection** - Verify MySQL connectivity per node
- **Sync Check** - Validate replication is healthy before migration
- **Manual Failover** - Promote AWS to primary with custom reason
- **Create Backup** - Trigger mysqldump of primary database
- **Toggle Scheduler** - Enable/disable auto-migration during off-peak

## Monitoring

### Health Score Calculation

Base score: 100
- Azure CPU > 75%: -15 points
- Azure RAM > 85%: -15 points
- Replication IO stopped: -25 points
- Replication SQL stopped: -25 points
- Replication lag > 5s: -10 points
- Multiple breaches (> 2): -20 points

**Grades**: A (90+), B (75-89), C (60-74), D (<60)

### Event Levels
- `info` - General information
- `success` - Successful operations
- `warning` - Important actions (migrations, breaches)
- `error` - System errors

## Prometheus Setup (Example)

```yaml
# prometheus.yml
global:
  scrape_interval: 15s

scrape_configs:
  - job_name: 'azure'
    static_configs:
      - targets: ['20.210.104.38:9100']
    relabel_configs:
      - source_labels: [__address__]
        target_label: node
        replacement: 'azure'

  - job_name: 'aws'
    static_configs:
      - targets: ['13.60.156.39:9100']
    relabel_configs:
      - source_labels: [__address__]
        target_label: node
        replacement: 'aws'

  - job_name: 'kali'
    static_configs:
      - targets: ['localhost:9100']
    relabel_configs:
      - source_labels: [__address__]
        target_label: node
        replacement: 'kali'
```

## MySQL Replication Setup (Example)

### On Primary (Azure)
```sql
CREATE USER 'replicator'@'%' IDENTIFIED BY 'replicapass123';
GRANT REPLICATION SLAVE, REPLICATION CLIENT ON *.* TO 'replicator'@'%';
GRANT SELECT ON orchestratordb.* TO 'replicator'@'%';

-- Get binary log position
SHOW MASTER STATUS;
```

### On Standby (AWS)
```sql
CREATE USER 'replicator'@'%' IDENTIFIED BY 'replicapass123';
GRANT REPLICATION SLAVE, REPLICATION CLIENT ON *.* TO 'replicator'@'%';

-- Configure replication
CHANGE MASTER TO
  MASTER_HOST='20.210.104.38',
  MASTER_USER='replicator',
  MASTER_PASSWORD='replicapass123',
  MASTER_LOG_FILE='mysql-bin.000001',
  MASTER_LOG_POS=12345;

START REPLICA;

-- Check status
SHOW REPLICA STATUS;
```

## Groq API

### Free Tier Limits
- 30 requests/minute
- 14,400 requests/day
- ~200ms latency
- Model: `llama-3.3-70b-versatile`

### Get API Key
1. Sign up at https://console.groq.com
2. Generate API key
3. Set `GROQ_API_KEY` in `.env`

## Error Handling

- **Connection Failures**: Logged as errors, UI shows disconnection badge
- **LLM Unavailable**: Falls back to "wait" action with notification
- **MySQL Down**: Replication status shows "ERR", migration blocked
- **Prometheus Down**: Metrics return empty, health score degrades

## Performance Tips

1. **Reduce Prometheus Scrape Interval** - Currently 5s, can go lower (1s) for 1000+ nodes
2. **Enable Message Compression** - `ws` supports per-message deflate
3. **Database Connection Pooling** - Use mysql2/promise pooling for high-frequency queries
4. **Cache Pricing API Responses** - Already cached for 1 hour
5. **Browser Tab Visibility** - Pause WebSocket updates when tab is inactive

## Security Considerations

⚠️ **Production Deployment**:
- Use HTTPS/WSS (TLS/SSL)
- Implement authentication/authorization
- Rotate MySQL credentials regularly
- Use secrets management (Vault, AWS Secrets Manager)
- Restrict Prometheus access
- Monitor & log all failover actions
- Rate-limit WebSocket messages
- Validate all inputs server-side

## Troubleshooting

### No metrics appearing
1. Verify Prometheus is running on `localhost:9090`
2. Check Node Exporter is running on target nodes
3. Verify node labels in Prometheus config

### Connection to MySQL fails
1. Verify network connectivity: `telnet 20.210.104.38 3306`
2. Check credentials in `config.js`
3. Verify `replicator` user exists with proper grants

### Groq API errors
1. Verify `GROQ_API_KEY` is set in `.env`
2. Check API key validity in Groq console
3. Monitor rate limits (30 req/min)

### WebSocket connection drops
1. Check browser console for errors
2. Verify server is running: `curl http://localhost:3000/api/health`
3. Check firewall/proxy settings

## Contributing

Pull requests welcome! Areas for enhancement:
- Multi-region support (3+ clouds)
- Custom alert rules engine
- Database query performance analysis
- Kubernetes workload orchestration
- Slack/PagerDuty integrations
- Historical metrics storage (InfluxDB/TimescaleDB)
- ML-based anomaly detection

## License

MIT

## Support

For issues, questions, or feature requests:
1. Check troubleshooting section above
2. Review logs with `npm run dev` for detailed output
3. Open an issue on GitHub with:
   - Node.js version
   - Error message / screenshot
   - Steps to reproduce
   - Relevant config (sanitized)

---

**Built for production multi-cloud database orchestration** 🚀
