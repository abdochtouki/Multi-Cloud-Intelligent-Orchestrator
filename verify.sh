#!/bin/bash
# verify.sh - Quick verification script

echo "🔍 MULTI-CLOUD ORCHESTRATOR VERIFICATION"
echo "======================================"
echo ""

# Check Node.js
echo "1. Checking Node.js..."
node --version
if [ $? -ne 0 ]; then
    echo "❌ Node.js not found! Please install Node.js 20+"
    exit 1
fi
echo "✅ Node.js OK"
echo ""

# Check dependencies
echo "2. Checking dependencies..."
if [ ! -d "node_modules" ]; then
    echo "⚠️ Dependencies not installed. Running npm install..."
    npm install
fi
echo "✅ Dependencies OK"
echo ""

# Check .env file
echo "3. Checking .env configuration..."
if [ ! -f ".env" ]; then
    echo "⚠️ .env file not found. Creating from .env.example..."
    cp .env.example .env
    echo "✅ Created .env - please add your GROQ_API_KEY"
else
    echo "✅ .env file exists"
fi
echo ""

# Check GROQ_API_KEY
if grep -q "GROQ_API_KEY=gsk_" .env 2>/dev/null; then
    echo "✅ GROQ_API_KEY configured"
else
    echo "⚠️ GROQ_API_KEY not set in .env"
fi
echo ""

# Check Prometheus
echo "4. Checking Prometheus connection..."
curl -s http://localhost:9090/api/v1/query?query=up > /dev/null 2>&1
if [ $? -eq 0 ]; then
    echo "✅ Prometheus reachable on :9090"
else
    echo "⚠️ Prometheus not responding (optional for local testing)"
fi
echo ""

# Check MySQL (optional)
echo "5. Checking MySQL connections..."
nc -zv -w 3 20.210.104.38 3306 2>/dev/null
if [ $? -eq 0 ]; then
    echo "✅ Azure MySQL reachable"
else
    echo "⚠️ Azure MySQL not reachable (update config.js if needed)"
fi

nc -zv -w 3 13.49.244.123 3306 2>/dev/null
if [ $? -eq 0 ]; then
    echo "✅ AWS MySQL reachable"
else
    echo "⚠️ AWS MySQL not reachable (update config.js if needed)"
fi
echo ""

# Start server
echo "6. Starting server (press Ctrl+C to stop after verification)..."
timeout 10 node server.js &
SERVER_PID=$!
sleep 5

# Check server health
curl -s http://localhost:3000/api/health
if [ $? -eq 0 ]; then
    echo ""
    echo "✅ Server running on port 3000"
else
    echo "❌ Server failed to start"
fi

kill $SERVER_PID 2>/dev/null
echo ""

echo "======================================"
echo "🎉 Verification complete!"
echo ""
echo "Next steps:"
echo "1. Run 'node test.js' for comprehensive testing"
echo "2. Start server: npm start"
echo "3. Open browser: http://localhost:3000"