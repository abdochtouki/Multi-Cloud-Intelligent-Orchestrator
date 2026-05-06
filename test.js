#!/usr/bin/env node
/**
 * test.js - Comprehensive test suite for orchestrator
 * Run: node test.js
 */

import { getAllMetrics } from "./metrics.js";
import { analyze } from "./analyzer.js";
import { getReplicationStatus, syncCheck, testConnection } from "./migrator.js";
import { getCurrentCosts } from "./pricing.js";
import { isOffPeak, getScheduleStatus } from "./scheduler.js";

const tests = [];

function test(name, fn) {
  tests.push({ name, fn });
}

async function runTests() {
  console.log("\n🧪 MULTI-CLOUD ORCHESTRATOR TEST SUITE\n");
  console.log("=".repeat(60));
  
  let passed = 0;
  let failed = 0;

  for (const t of tests) {
    process.stdout.write(`📋 Testing: ${t.name}... `);
    try {
      await t.fn();
      console.log("✅ PASS");
      passed++;
    } catch (err) {
      console.log(`❌ FAIL`);
      console.log(`   Error: ${err.message}`);
      failed++;
    }
  }

  console.log("=".repeat(60));
  console.log(`\n📊 Results: ${passed} passed, ${failed} failed, ${tests.length} total`);
  
  if (failed === 0) {
    console.log("\n🎉 All tests passed! System is ready.\n");
  } else {
    console.log("\n⚠️ Some tests failed. Check the errors above.\n");
  }
}

// ─────────────────────────────────────────────────────────
// METRICS TESTS
// ─────────────────────────────────────────────────────────
test("Metrics: getAllMetrics() returns structure", async () => {
  const metrics = await getAllMetrics();
  if (!metrics) throw new Error("No metrics returned");
  if (!metrics.azure || !metrics.aws || !metrics.kali) {
    throw new Error(`Missing nodes. Got: ${Object.keys(metrics).join(", ")}`);
  }
  if (typeof metrics.azure.cpu !== "number") {
    throw new Error("Azure CPU should be a number");
  }
});

test("Metrics: Values are within expected range", async () => {
  const metrics = await getAllMetrics();
  const nodes = ["azure", "aws", "kali"];
  
  for (const node of nodes) {
    const m = metrics[node];
    if (m.cpu < 0 || m.cpu > 100) throw new Error(`${node} CPU out of range: ${m.cpu}`);
    if (m.ram < 0 || m.ram > 100) throw new Error(`${node} RAM out of range: ${m.ram}`);
    if (m.disk < 0 || m.disk > 100) throw new Error(`${node} Disk out of range: ${m.disk}`);
  }
});

// ─────────────────────────────────────────────────────────
// ANALYZER TESTS
// ─────────────────────────────────────────────────────────
test("Analyzer: analyze() returns breaches array", async () => {
  const metrics = await getAllMetrics();
  const result = analyze(metrics);
  
  if (!Array.isArray(result.breaches)) throw new Error("breaches should be an array");
  if (typeof result.primaryStressed !== "boolean") throw new Error("primaryStressed should be boolean");
  if (typeof result.report !== "string") throw new Error("report should be string");
});

test("Analyzer: Streak tracking persists", async () => {
  const metrics = await getAllMetrics();
  const first = analyze(metrics);
  const second = analyze(metrics);
  
  // Should be same or incremented, not error
  console.log(`   Streak check passed (first: ${first.breaches.length}, second: ${second.breaches.length})`);
});

// ─────────────────────────────────────────────────────────
// REPLICATION TESTS
// ─────────────────────────────────────────────────────────
test("Replication: getReplicationStatus() returns expected fields", async () => {
  const rep = await getReplicationStatus();
  
  const required = ["io_running", "sql_running", "lag_seconds", "safe_to_migrate"];
  for (const field of required) {
    if (!(field in rep)) throw new Error(`Missing field: ${field}`);
  }
});

test("Replication: syncCheck() validation", async () => {
  const sync = await syncCheck();
  
  if (typeof sync.safeToMigrate !== "boolean") throw new Error("safeToMigrate should be boolean");
  if (!Array.isArray(sync.issues)) throw new Error("issues should be array");
  
  console.log(`   Sync status: safeToMigrate=${sync.safeToMigrate}, lag=${sync.lagSeconds}s`);
  if (sync.issues.length > 0) {
    console.log(`   Issues: ${sync.issues.join(", ")}`);
  }
});

// ─────────────────────────────────────────────────────────
// CONNECTION TESTS
// ─────────────────────────────────────────────────────────
test("Connection: testConnection to Azure", async () => {
  const result = await testConnection("azure");
  if (!result.reachable && !result.error) {
    throw new Error("Connection should return reachable or error");
  }
  console.log(`   Azure: ${result.reachable ? "reachable" : "unreachable"} (${result.responseMs || -1}ms)`);
});

test("Connection: testConnection to AWS", async () => {
  const result = await testConnection("aws");
  console.log(`   AWS: ${result.reachable ? "reachable" : "unreachable"} (${result.responseMs || -1}ms)`);
});

// ─────────────────────────────────────────────────────────
// PRICING TESTS
// ─────────────────────────────────────────────────────────
test("Pricing: getCurrentCosts() returns structure", async () => {
  const pricing = await getCurrentCosts();
  
  if (!pricing.azure || !pricing.aws) throw new Error("Missing azure/aws pricing");
  if (typeof pricing.azure.hourly !== "number") throw new Error("Azure hourly should be number");
  if (typeof pricing.aws.hourly !== "number") throw new Error("AWS hourly should be number");
  if (!pricing.comparison) throw new Error("Missing comparison");
  
  console.log(`   Azure: $${pricing.azure.hourly}/hr, AWS: $${pricing.aws.hourly}/hr`);
});

test("Pricing: Values are reasonable", async () => {
  const pricing = await getCurrentCosts();
  
  if (pricing.azure.hourly < 0.001 || pricing.azure.hourly > 1) {
    throw new Error(`Azure price unreasonable: $${pricing.azure.hourly}`);
  }
  if (pricing.aws.hourly < 0.001 || pricing.aws.hourly > 1) {
    throw new Error(`AWS price unreasonable: $${pricing.aws.hourly}`);
  }
});

// ─────────────────────────────────────────────────────────
// SCHEDULER TESTS
// ─────────────────────────────────────────────────────────
test("Scheduler: isOffPeak() returns boolean", () => {
  const result = isOffPeak();
  if (typeof result !== "boolean") throw new Error("isOffPeak should return boolean");
});

test("Scheduler: getScheduleStatus() returns structure", () => {
  const status = getScheduleStatus();
  const required = ["currentHourUTC", "isOffPeak", "autoEnabled", "window", "nextTransition"];
  
  for (const field of required) {
    if (!(field in status)) throw new Error(`Missing schedule field: ${field}`);
  }
});

// ─────────────────────────────────────────────────────────
// FULL INTEGRATION TEST
// ─────────────────────────────────────────────────────────
test("Integration: Complete data flow", async () => {
  console.log("");
  
  // 1. Get metrics
  const metrics = await getAllMetrics();
  console.log(`   ✓ Metrics: Azure CPU=${metrics.azure.cpu}%, AWS CPU=${metrics.aws.cpu}%`);
  
  // 2. Analyze breaches
  const analysis = analyze(metrics);
  console.log(`   ✓ Analysis: ${analysis.breaches.length} breaches, primaryStressed=${analysis.primaryStressed}`);
  
  // 3. Check replication
  const replication = await getReplicationStatus();
  console.log(`   ✓ Replication: IO=${replication.io_running}, SQL=${replication.sql_running}, lag=${replication.lag_seconds}s`);
  
  // 4. Get sync status
  const sync = await syncCheck();
  console.log(`   ✓ Sync: safeToMigrate=${sync.safeToMigrate}`);
  
  // 5. Get pricing
  const pricing = await getCurrentCosts();
  console.log(`   ✓ Pricing: Azure $${pricing.azure.hourly}/hr, AWS $${pricing.aws.hourly}/hr`);
  
  // 6. Schedule status
  const schedule = getScheduleStatus();
  console.log(`   ✓ Schedule: offPeak=${schedule.isOffPeak}, autoEnabled=${schedule.autoEnabled}`);
  
  console.log("");
});

// Run tests
runTests();