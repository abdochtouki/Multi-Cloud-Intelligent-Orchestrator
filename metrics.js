/**
 * metrics.js
 * Queries Prometheus HTTP API for all node metrics.
 * Node labels in Prometheus must match: azure, aws, kali.
 * Returns 0 for any node that has no data (not an error).
 */

import { PROMETHEUS_URL } from "./config.js";

async function promQuery(promql) {
  try {
    const url  = `${PROMETHEUS_URL}/api/v1/query?query=${encodeURIComponent(promql)}`;
    const res  = await fetch(url, { signal: AbortSignal.timeout(5000) });
    const data = await res.json();

    if (data.status !== "success" || !data.data?.result) return {};

    const result = {};
    for (const item of data.data.result) {
      const node = item.metric.node ?? "unknown";
      result[node] = parseFloat(item.value[1]);
    }
    return result;

  } catch (err) {
    console.error(`[metrics] Prometheus query failed: ${err.message}`);
    return {};
  }
}

export async function getCPU() {
  return promQuery(`100 - (avg by(node)(rate(node_cpu_seconds_total{mode="idle"}[1m])) * 100)`);
}

export async function getRAM() {
  return promQuery(`100 - ((node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes) * 100)`);
}

export async function getDisk() {
  return promQuery(`100 - ((node_filesystem_avail_bytes{mountpoint="/"} / node_filesystem_size_bytes{mountpoint="/"}) * 100)`);
}

export async function getLoadAvg() {
  return promQuery(`node_load1`);
}

export async function getNetworkRx() {
  return promQuery(`rate(node_network_receive_bytes_total{device!="lo"}[1m])`);
}

export async function getAllMetrics() {
  const [cpu, ram, disk, load, net] = await Promise.all([
    getCPU(), getRAM(), getDisk(), getLoadAvg(), getNetworkRx()
  ]);

  const build = (node) => ({
    cpu:      cpu[node]  ?? 0,
    ram:      ram[node]  ?? 0,
    disk:     disk[node] ?? 0,
    load:     load[node] ?? 0,
    net_kbps: (net[node] ?? 0) / 1024
  });

  return { azure: build("azure"), aws: build("aws"), kali: build("kali") };
}