# Deployment Guide

## Local Development

```bash
npm install
npm run dev
# Server runs on http://localhost:3000 with auto-reload
```

## Production Deployment

### Option 1: Direct Node.js

```bash
npm install --production
npm start
```

Use a process manager:
```bash
npm install -g pm2
pm2 start server.js --name "orchestrator" -i max
pm2 startup
pm2 save
```

### Option 2: Docker

Create `Dockerfile`:
```dockerfile
FROM node:20-alpine

WORKDIR /app
COPY package*.json ./
RUN npm ci --only=production

COPY . .
EXPOSE 3000

CMD ["node", "server.js"]
```

Build and run:
```bash
docker build -t orchestrator:latest .
docker run -d \
  -p 3000:3000 \
  -e GROQ_API_KEY=gsk_xxxxx \
  -e NODE_ENV=production \
  --name orchestrator \
  orchestrator:latest
```

### Option 3: Kubernetes

Create `k8s-deployment.yaml`:
```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: orchestrator
spec:
  replicas: 2
  selector:
    matchLabels:
      app: orchestrator
  template:
    metadata:
      labels:
        app: orchestrator
    spec:
      containers:
      - name: orchestrator
        image: orchestrator:latest
        ports:
        - containerPort: 3000
        env:
        - name: GROQ_API_KEY
          valueFrom:
            secretKeyRef:
              name: groq-secret
              key: api-key
        - name: NODE_ENV
          value: "production"
        resources:
          requests:
            memory: "256Mi"
            cpu: "100m"
          limits:
            memory: "512Mi"
            cpu: "500m"
        livenessProbe:
          httpGet:
            path: /api/health
            port: 3000
          initialDelaySeconds: 10
          periodSeconds: 30
---
apiVersion: v1
kind: Service
metadata:
  name: orchestrator-service
spec:
  selector:
    app: orchestrator
  ports:
  - protocol: TCP
    port: 80
    targetPort: 3000
  type: LoadBalancer
```

Deploy:
```bash
kubectl create secret generic groq-secret --from-literal=api-key=gsk_xxxxx
kubectl apply -f k8s-deployment.yaml
```

### Option 4: Cloud Platforms

#### AWS EC2
```bash
# Launch EC2 instance (Node.js AMI)
ssh -i key.pem ec2-user@instance-ip

# Install and run
git clone <repo>
cd orchestrator
npm install
npm start
```

#### Azure App Service
```bash
# Using Azure CLI
az login
az appservice plan create -g mygroup -n myplan --sku B1 --is-linux
az webapp create -g mygroup -n orchestrator --plan myplan --runtime "NODE|20-lts"
git push azure main  # via deployment slot
```

#### Heroku (Legacy)
```bash
heroku create orchestrator
git push heroku main
heroku config:set GROQ_API_KEY=gsk_xxxxx
```

## SSL/TLS Configuration

### Using Let's Encrypt with nginx

```nginx
upstream orchestrator {
    server localhost:3000;
}

server {
    listen 80;
    server_name orchestrator.example.com;
    
    location / {
        return 301 https://$server_name$request_uri;
    }
}

server {
    listen 443 ssl http2;
    server_name orchestrator.example.com;
    
    ssl_certificate /etc/letsencrypt/live/orchestrator.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/orchestrator.example.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers HIGH:!aNULL:!MD5;
    
    # WebSocket support
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    
    location / {
        proxy_pass http://orchestrator;
    }
}
```

Get SSL cert:
```bash
sudo certbot certonly --standalone -d orchestrator.example.com
```

### Node.js with HTTPS

```javascript
import https from 'https';
import fs from 'fs';

const options = {
  key: fs.readFileSync('/path/to/key.pem'),
  cert: fs.readFileSync('/path/to/cert.pem')
};

const server = https.createServer(options, app);
const wss = new WebSocketServer({ server });
// ... rest of server setup
```

## Environment Variables

Set in production:

```bash
# Required
GROQ_API_KEY=gsk_xxxxxxxxxxxxx

# Optional
NODE_ENV=production
PROMETHEUS_URL=http://prometheus:9090
PORT=3000

# For MySQL (if not in config.js)
MYSQL_PRIMARY_HOST=20.210.104.38
MYSQL_PRIMARY_USER=replicator
MYSQL_PRIMARY_PASSWORD=secretpassword
```

## Security Hardening

### 1. Helmet.js for HTTP Headers

```javascript
import helmet from 'helmet';
app.use(helmet());
```

### 2. Rate Limiting

```javascript
import rateLimit from 'express-rate-limit';

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100
});

app.use(limiter);
```

### 3. Input Validation

```javascript
import { body, validationResult } from 'express-validator';

app.post('/api/migrate', [
  body('reason').isString().trim().escape()
], (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }
  // ... process request
});
```

### 4. CORS Configuration

```javascript
import cors from 'cors';

app.use(cors({
  origin: ['https://orchestrator.example.com'],
  credentials: true
}));
```

### 5. Secrets Management

Use AWS Secrets Manager:
```javascript
import AWS from 'aws-sdk';

const secretsManager = new AWS.SecretsManager();
const secret = await secretsManager.getSecretValue({
  SecretId: 'orchestrator/groq-api-key'
}).promise();

const GROQ_API_KEY = secret.SecretString;
```

Or HashiCorp Vault:
```javascript
import vault from 'node-vault';

const client = vault({
  endpoint: 'https://vault.example.com',
  token: process.env.VAULT_TOKEN
});

const secret = await client.read('secret/data/orchestrator');
const GROQ_API_KEY = secret.data.data.groq_api_key;
```

## Monitoring & Logging

### Application Monitoring

```javascript
import pino from 'pino';

const logger = pino({
  level: process.env.LOG_LEVEL || 'info'
});

// Replace console.log
logger.info('Server started');
logger.error('Error:', err);
```

### Error Tracking

```javascript
import Sentry from '@sentry/node';

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  environment: process.env.NODE_ENV
});

app.use(Sentry.Handlers.requestHandler());
app.use(Sentry.Handlers.errorHandler());
```

### Performance Monitoring

```javascript
import StatsD from 'node-statsd';

const statsd = new StatsD();

statsd.timing('metrics.query_time', queryTime);
statsd.gauge('health.score', healthScore);
statsd.increment('migrations.count');
```

## Database Backup & Recovery

### Automated Backups

```bash
# Create backup script (backup.sh)
#!/bin/bash
DATE=$(date +%Y%m%d_%H%M%S)
BACKUP_FILE="/backups/orchestrator_$DATE.sql"

mysqldump -h $MYSQL_HOST -u $MYSQL_USER -p$MYSQL_PASSWORD \
  --all-databases --quick --lock-tables \
  > $BACKUP_FILE

# Upload to S3
aws s3 cp $BACKUP_FILE s3://my-backups/

# Schedule with cron
0 2 * * * /path/to/backup.sh
```

### Restore from Backup

```bash
mysql -h $MYSQL_HOST -u $MYSQL_USER -p < backup_file.sql
```

## Health Checks

### Liveness Probe
```bash
curl http://localhost:3000/api/health
```

### Readiness Check
```bash
# Verify all components are ready
curl http://localhost:3000/api/ready
```

### Custom Health Endpoint

```javascript
app.get('/api/health', async (req, res) => {
  try {
    const metrics = await getAllMetrics();
    const replication = await getReplicationStatus();
    
    const isHealthy = 
      Object.values(metrics).some(m => m.cpu) &&
      replication.io_running === 'Yes';
    
    res.status(isHealthy ? 200 : 503).json({
      status: isHealthy ? 'ok' : 'degraded',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      checks: {
        prometheus: Object.keys(metrics).length > 0,
        mysql: replication.io_running === 'Yes'
      }
    });
  } catch (err) {
    res.status(500).json({
      status: 'error',
      error: err.message
    });
  }
});
```

## Rolling Updates

### Zero-Downtime Deployment

```bash
# 1. Start new instance
docker run -d \
  -p 3001:3000 \
  -e GROQ_API_KEY=... \
  orchestrator:v2 \
  node server.js

# 2. Switch traffic (via nginx/load balancer)
# Update upstream to include :3001

# 3. Monitor metrics
# Watch logs and health checks

# 4. Stop old instance when stable
docker stop orchestrator-v1
```

### Kubernetes Rolling Update

```bash
kubectl set image deployment/orchestrator \
  orchestrator=orchestrator:v2 \
  --record

kubectl rollout status deployment/orchestrator
```

## Scaling Strategy

### Horizontal Scaling

```javascript
// Use load balancer to distribute WebSocket connections
// Each instance operates independently

// For shared state, use Redis:
import redis from 'redis';
const redisClient = redis.createClient();

// Broadcast to all instances
redisClient.publish('orchestrator:metric', JSON.stringify(metric));

// Subscribe to broadcasts
redisClient.subscribe('orchestrator:*');
redisClient.on('message', (channel, message) => {
  broadcast(channel, JSON.parse(message));
});
```

### Vertical Scaling

Increase Node.js heap size:
```bash
node --max-old-space-size=4096 server.js
```

## Disaster Recovery

### Backup Strategy

1. **Database Backups**: Daily automated snapshots
2. **Configuration**: Version control all settings
3. **Logs**: Ship logs to centralized storage (ELK, CloudWatch)
4. **Secrets**: Use secrets management with redundancy

### Recovery Plan

```bash
# 1. Restore from backup
mysql < latest_backup.sql

# 2. Update configuration
export GROQ_API_KEY=... (from secrets manager)

# 3. Restart services
pm2 restart orchestrator

# 4. Verify health
curl http://localhost:3000/api/health

# 5. Monitor for issues
pm2 logs orchestrator
```

## Cost Optimization

### For AWS

1. Use Spot Instances for non-critical services
2. Set up auto-scaling groups
3. Use CloudFront for static assets
4. Enable S3 lifecycle policies for backups

### For Azure

1. Use Reserved Instances
2. Set up auto-scale rules
3. Use Azure Cache for Redis
4. Enable cost management alerts

### For GCP

1. Use Preemptible VMs
2. Set up load balancing
3. Use Cloud Storage lifecycle
4. Monitor with Cost Management

## Maintenance Checklist

Weekly:
- [ ] Review error logs
- [ ] Check Prometheus metrics
- [ ] Verify backups completed
- [ ] Monitor health scores

Monthly:
- [ ] Review security logs
- [ ] Test disaster recovery
- [ ] Update dependencies
- [ ] Capacity planning review

Quarterly:
- [ ] Performance audit
- [ ] Security assessment
- [ ] Cost optimization review
- [ ] Update documentation

---

**You're ready to deploy to production!** 🚀
