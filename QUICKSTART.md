# Quick Start Guide - Multi-Cloud Orchestrator

Get up and running in 5 minutes (with demo Prometheus).

## 1. Install & Start

```bash
npm install
npm start
```

Server runs on `http://localhost:3000`

## 2. Set Your Groq API Key

Edit `.env`:
```env
GROQ_API_KEY=gsk_xxxxxxxxxxxxx
```

Get it at https://console.groq.com

## 3. Configure Your Infrastructure

Edit `config.js` with your actual IPs:

```javascript
export const NODES = {
  azure: { ip: "YOUR_AZURE_IP", role: "PRIMARY_DB" },
  aws:   { ip: "YOUR_AWS_IP",   role: "STANDBY_DB" },
  kali:  { ip: "localhost",      role: "ORCHESTRATOR" }
};

export const MYSQL = {
  primary: { 
    host: "YOUR_AZURE_IP", 
    user: "replicator",
    password: "YOUR_PASSWORD",
    database: "orchestratordb", 
    port: 3306 
  },
  standby: { 
    host: "YOUR_AWS_IP", 
    user: "replicator",
    password: "YOUR_PASSWORD",
    database: "orchestratordb", 
    port: 3306 
  }
};
```

## 4. Set Up Prometheus (Local Demo)

Download & run Prometheus on your machine:

```bash
# macOS
brew install prometheus
prometheus --config.file=/usr/local/etc/prometheus.yml

# Linux
sudo apt-get install prometheus
systemctl start prometheus

# Docker
docker run -d -p 9090:9090 prom/prometheus
```

Then add this to your `prometheus.yml`:

```yaml
global:
  scrape_interval: 15s

scrape_configs:
  - job_name: 'demo-azure'
    static_configs:
      - targets: ['localhost:9100']  # Use Node Exporter locally
    relabel_configs:
      - source_labels: [__address__]
        target_label: node
        replacement: 'azure'

  - job_name: 'demo-aws'
    static_configs:
      - targets: ['localhost:9101']
    relabel_configs:
      - source_labels: [__address__]
        target_label: node
        replacement: 'aws'

  - job_name: 'demo-kali'
    static_configs:
      - targets: ['localhost:9102']
    relabel_configs:
      - source_labels: [__address__]
        target_label: node
        replacement: 'kali'
```

Start Node Exporters on different ports:
```bash
# Terminal 1 (Azure)
node_exporter --collector.textfile.directory=/tmp --web.telemetry-path=/metrics &

# Terminal 2 (AWS)
node_exporter --web.listen-address=:9101 &

# Terminal 3 (Kali)
node_exporter --web.listen-address=:9102 &
```

## 5. Configure MySQL Replication (Optional)

### On Primary (Azure)
```sql
CREATE USER 'replicator'@'%' IDENTIFIED BY 'replicapass123';
GRANT REPLICATION SLAVE, REPLICATION CLIENT ON *.* TO 'replicator'@'%';
GRANT SELECT ON orchestratordb.* TO 'replicator'@'%';
SHOW MASTER STATUS;
```

### On Standby (AWS)
```sql
CREATE USER 'replicator'@'%' IDENTIFIED BY 'replicapass123';
GRANT REPLICATION SLAVE, REPLICATION CLIENT ON *.* TO 'replicator'@'%';

CHANGE MASTER TO
  MASTER_HOST='20.210.104.38',
  MASTER_USER='replicator',
  MASTER_PASSWORD='replicapass123',
  MASTER_LOG_FILE='mysql-bin.000001',
  MASTER_LOG_POS=12345;

START REPLICA;
SHOW REPLICA STATUS;
```

## 6. Open Dashboard

Navigate to: **http://localhost:3000**

You'll see:
- ✅ Real-time metrics from all nodes
- ✅ AI decision recommendations
- ✅ Cost analysis (Azure vs AWS)
- ✅ Replication health status
- 🤖 Chat with AI assistant

## 7. Test Features

### Test Metrics
In the **Dashboard** tab, watch real-time updates every 5 seconds.

### Test Chat
In the **AI Assistant** tab, try:
- "What's the system health?"
- "Should we migrate?"
- "Compare costs"
- "Check replication status"

### Test Failover
1. In **Actions** → **Replication Status**, check if sync is healthy
2. Click "Promote AWS to Primary" (manual)
3. Watch the event log update

### Test Scheduler
1. Toggle "Enable Scheduler"
2. Scheduler auto-migrates during 22:00-06:00 UTC (off-peak)
3. Only works if system is healthy and replication is in sync

## 8. Development Mode

Use auto-reload for development:

```bash
npm run dev
```

Changes to server files auto-restart the server.

## Tips & Tricks

### Simulate High CPU (Linux)
```bash
stress --cpu 2 --timeout 60s
```

### View Server Logs
```bash
# In development
npm run dev

# Check Node.js console output for [v0] debug messages
```

### Test Groq API
```javascript
// Add this to server.js temporarily to test
import { askLLM } from "./ai_engine.js";
const result = await askLLM("Test prompt");
console.log(result);
```

### Check MySQL Connection
```bash
mysql -h 20.210.104.38 -u replicator -preplicapass123 -e "SHOW REPLICA STATUS\G"
```

### Monitor Prometheus Queries
Visit: http://localhost:9090
- Graph tab → Enter: `node_cpu_seconds_total`
- Filter by label: `node="azure"`

## Common Issues

| Problem | Solution |
|---------|----------|
| No metrics | Check Prometheus on `localhost:9090` |
| AI returns empty | Verify `GROQ_API_KEY` in `.env` |
| Can't connect to MySQL | Check IP, port 3306, user permissions |
| Dashboard won't load | Verify server running: `curl http://localhost:3000` |
| WebSocket fails | Check browser console, firewall rules |

## Next Steps

1. **Add Authentication** - Use JWT or OAuth
2. **Add Database** - Store migration history in PostgreSQL
3. **Add Alerts** - Integrate Slack/PagerDuty webhooks
4. **Add Metrics Storage** - Use InfluxDB for historical data
5. **Add Testing** - Unit tests with Jest, E2E with Playwright
6. **Add CI/CD** - GitHub Actions → Deploy to AWS/Azure

## File Reference

```
orchestrator/
├── server.js        ← Main server (Express + WebSocket)
├── config.js        ← Your infrastructure settings
├── ai_engine.js     ← Groq LLM integration
├── migrator.js      ← MySQL failover logic
├── metrics.js       ← Prometheus queries
├── analyzer.js      ← Breach detection
├── logger.js        ← Event logging
├── pricing.js       ← Cost analysis
├── scheduler.js     ← Off-peak scheduling
├── public/
│   └── index.html   ← Dashboard UI
└── .env             ← API keys (GROQ_API_KEY)
```

## Running in Production

```bash
# Install PM2 for process management
npm install -g pm2

# Start with PM2
pm2 start server.js --name "orchestrator"
pm2 save
pm2 startup

# Monitor
pm2 logs orchestrator
```

## SSL/TLS Setup (Production)

With self-signed cert:
```bash
openssl req -x509 -newkey rsa:4096 -keyout key.pem -out cert.pem -days 365 -nodes
```

Update `server.js`:
```javascript
import https from "https";
import fs from "fs";

const options = {
  key: fs.readFileSync('key.pem'),
  cert: fs.readFileSync('cert.pem')
};

const server = https.createServer(options, app);
```

## Get Help

1. Check README.md for detailed docs
2. Review error messages in browser console (`F12`)
3. Check server logs: `npm run dev`
4. Verify Prometheus: http://localhost:9090
5. Test MySQL: `mysql -h <ip> -u replicator -p`

---

**Happy orchestrating!** 🚀
