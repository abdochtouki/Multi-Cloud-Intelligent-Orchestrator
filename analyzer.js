/**
 * analyzer.js
 * Detects threshold breaches and tracks consecutive streaks per node:metric.
 * Kali breaches do NOT trigger primaryStressed — only azure does.
 */

import { THRESHOLDS, UNDERUTILIZED } from "./config.js";

const streakMap = new Map();
const historyMap = new Map();

function addSample(node, metrics, now) {
  const entry = {
    ts: now,
    cpu: metrics[node]?.cpu ?? 0,
    ram: metrics[node]?.ram ?? 0,
    disk: metrics[node]?.disk ?? 0
  };

  const list = historyMap.get(node) ?? [];
  list.push(entry);
  historyMap.set(node, list);
}

function getWindowSamples(node, now) {
  const windowMs = UNDERUTILIZED.windowMinutes * 60 * 1000;
  const list = historyMap.get(node) ?? [];
  const cutoff = now - windowMs;
  const filtered = list.filter(s => s.ts >= cutoff);
  historyMap.set(node, filtered);
  return filtered;
}

function computeAverages(samples) {
  if (samples.length === 0) return null;
  const sums = samples.reduce((acc, s) => {
    acc.cpu += s.cpu;
    acc.ram += s.ram;
    acc.disk += s.disk;
    return acc;
  }, { cpu: 0, ram: 0, disk: 0 });

  return {
    cpu: sums.cpu / samples.length,
    ram: sums.ram / samples.length,
    disk: sums.disk / samples.length,
    samples: samples.length
  };
}

export function analyze(metrics) {
  const breaches = [];
  let primaryStressed = false;
  const underutilized = [];
  const now = Date.now();

  for (const node of ["azure", "aws", "kali"]) {
    addSample(node, metrics, now);
    const samples = getWindowSamples(node, now);
    const averages = computeAverages(samples);
    if (averages) {
      if (
        averages.cpu < UNDERUTILIZED.cpu &&
        averages.ram < UNDERUTILIZED.ram &&
        averages.disk < UNDERUTILIZED.disk
      ) {
        underutilized.push({
          node,
          avg_cpu: Math.round(averages.cpu * 100) / 100,
          avg_ram: Math.round(averages.ram * 100) / 100,
          avg_disk: Math.round(averages.disk * 100) / 100,
          windowMinutes: UNDERUTILIZED.windowMinutes,
          samples: averages.samples,
          recommendation: "Consider resizing or stopping this node during low usage"
        });
      }
    }

    for (const metric of ["cpu", "ram", "disk"]) {
      const value     = metrics[node]?.[metric] ?? 0;
      const threshold = THRESHOLDS[metric];
      const key       = `${node}:${metric}`;

      if (value > threshold) {
        const streak = (streakMap.get(key) ?? 0) + 1;
        streakMap.set(key, streak);

        // Only azure breaches count toward migration decision
        if (node === "azure" && streak >= THRESHOLDS.streaks) {
          primaryStressed = true;
        }

        breaches.push({
          node,
          metric,
          value:     Math.round(value * 100) / 100,
          threshold,
          streak
        });
      } else {
        streakMap.delete(key);
      }
    }
  }

  // Short report — only breach lines (saves Groq tokens)
  const report = breaches.length === 0
    ? "System healthy — all metrics within thresholds"
    : breaches.map(b =>
        `BREACH: ${b.node} ${b.metric}=${b.value}% (threshold=${b.threshold}%, streak=${b.streak})`
      ).join("\n");

  return { breaches, primaryStressed, underutilized, report, raw: metrics };
}