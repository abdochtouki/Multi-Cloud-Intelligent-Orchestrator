/**
 * forecast.js
 * Lightweight load forecasting using recent Prometheus history.
 * Uses linear regression to predict near-term CPU/RAM trends per node.
 */

import { PROMETHEUS_URL, THRESHOLDS, FORECAST } from "./config.js";

async function promRangeQuery(promql, lookbackMinutes, stepSeconds) {
  const end = Math.floor(Date.now() / 1000);
  const start = end - lookbackMinutes * 60;
  const url = `${PROMETHEUS_URL}/api/v1/query_range?query=${encodeURIComponent(promql)}&start=${start}&end=${end}&step=${stepSeconds}`;

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    const data = await res.json();

    if (data.status !== "success" || !data.data?.result) return {};

    const result = {};
    for (const series of data.data.result) {
      const node = series.metric.node ?? "unknown";
      result[node] = (series.values || []).map(([ts, val]) => ({
        ts: Number(ts),
        value: parseFloat(val)
      }));
    }

    return result;
  } catch (err) {
    console.error(`[forecast] Prometheus range query failed: ${err.message}`);
    return {};
  }
}

function linearRegressionSlope(samples) {
  const n = samples.length;
  if (n < 2) return 0;

  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;

  for (const s of samples) {
    sumX += s.ts;
    sumY += s.value;
    sumXY += s.ts * s.value;
    sumXX += s.ts * s.ts;
  }

  const denom = (n * sumXX) - (sumX * sumX);
  if (denom === 0) return 0;
  return ((n * sumXY) - (sumX * sumY)) / denom;
}

function buildForecast(seriesByNode, threshold, horizonMinutes) {
  const horizonSec = horizonMinutes * 60;
  const nodes = {};
  const alerts = [];

  for (const [node, samples] of Object.entries(seriesByNode)) {
    if (!samples || samples.length < FORECAST.minSamples) continue;

    const slopePerSec = linearRegressionSlope(samples);
    const slopePerMin = slopePerSec * 60;
    const last = samples[samples.length - 1];
    const predicted = last.value + slopePerSec * horizonSec;

    const willBreach = predicted >= threshold && slopePerMin >= FORECAST.minSlopePerMin;
    nodes[node] = {
      current: Math.round(last.value * 100) / 100,
      predicted: Math.round(predicted * 100) / 100,
      slopePerMin: Math.round(slopePerMin * 100) / 100,
      threshold,
      willBreach
    };

    if (willBreach) {
      alerts.push({
        node,
        metric: threshold === THRESHOLDS.cpu ? "cpu" : "ram",
        current: nodes[node].current,
        predicted: nodes[node].predicted,
        threshold,
        horizonMinutes,
        action: "prepare_scale"
      });
    }
  }

  return { nodes, alerts };
}

export async function getForecast() {
  const cpuQuery = `100 - (avg by(node)(rate(node_cpu_seconds_total{mode="idle"}[1m])) * 100)`;
  const ramQuery = `100 - ((node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes) * 100)`;

  const [cpuSeries, ramSeries] = await Promise.all([
    promRangeQuery(cpuQuery, FORECAST.lookbackMinutes, FORECAST.stepSeconds),
    promRangeQuery(ramQuery, FORECAST.lookbackMinutes, FORECAST.stepSeconds)
  ]);

  const cpu = buildForecast(cpuSeries, THRESHOLDS.cpu, FORECAST.horizonMinutes);
  const ram = buildForecast(ramSeries, THRESHOLDS.ram, FORECAST.horizonMinutes);

  return {
    generatedAt: new Date().toISOString(),
    lookbackMinutes: FORECAST.lookbackMinutes,
    horizonMinutes: FORECAST.horizonMinutes,
    cpu,
    ram,
    alerts: [...cpu.alerts, ...ram.alerts]
  };
}
