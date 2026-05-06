/**
 * pricing.js
 * Fetches real-time cloud pricing from free public APIs.
 * Caches results for 1 hour to avoid hammering the APIs.
 * Falls back to static values on any error.
 */

let priceCache  = null;
let cacheTime   = 0;
const CACHE_TTL = 3_600_000; // 1 hour

export async function getAzurePrice() {
  try {
    const filter = [
      "serviceName eq 'Virtual Machines'",
      "armRegionName eq 'eastus'",
      "skuName eq 'B1S'",
      "priceType eq 'Consumption'"
    ].join(" and ");

    const url = `https://prices.azure.com/api/retail/prices?api-version=2023-01-01-preview&$filter=${encodeURIComponent(filter)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    const data = await res.json();

    if (data.Items?.length > 0) {
      return { price: data.Items[0].retailPrice, source: "live" };
    }
    return { price: 0.0052, source: "fallback" }; // B1S actual price

  } catch (err) {
    console.error(`[pricing] Azure fetch error: ${err.message}`);
    return { price: 0.0052, source: "fallback" };
  }
}

export async function getAWSPrice() {
  try {
    const res = await fetch("https://ec2.shop?instance=t3.micro&region=us-east-1&os=linux", {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000)
    });
    const data = await res.json();

    const price = parseFloat(data.Spot ?? data.Linux ?? data.spot_price ?? data.linux_price ?? 0);
    if (price > 0) return { price, source: "live" };
    return { price: 0.0104, source: "fallback" }; // t3.micro on-demand

  } catch (err) {
    console.error(`[pricing] AWS fetch error: ${err.message}`);
    return { price: 0.0104, source: "fallback" };
  }
}

export async function getCurrentCosts() {
  const now = Date.now();
  if (priceCache && now - cacheTime < CACHE_TTL) return priceCache;

  const [az, aw] = await Promise.all([getAzurePrice(), getAWSPrice()]);

  const azure = {
    hourly:  az.price,
    daily:   az.price * 24,
    monthly: az.price * 730,
    vm:      "Standard B1S",
    region:  "eastus",
    source:  az.source
  };

  const aws = {
    hourly:  aw.price,
    daily:   aw.price * 24,
    monthly: aw.price * 730,
    instance: "t3.micro",
    region:  "us-east-1",
    source:  aw.source
  };

  const cheaper        = aws.monthly < azure.monthly ? "aws" : "azure";
  const savingsPerMonth = Math.abs(azure.monthly - aws.monthly);

  priceCache = {
    azure, aws,
    comparison: {
      cheaper,
      savingsPerMonth: Math.round(savingsPerMonth * 100) / 100,
      recommendation: `${cheaper.toUpperCase()} saves $${savingsPerMonth.toFixed(2)}/month`
    },
    lastUpdated: new Date().toISOString()
  };
  cacheTime = now;
  return priceCache;
}

// startTimeMs must be a timestamp number (Date.getTime())
export function getSessionCost(startTimeMs) {
  const hours = (Date.now() - startTimeMs) / 3_600_000;
  return {
    azureTotal:   Math.round(0.0052 * hours * 10000) / 10000,
    awsTotal:     Math.round(0.0104 * hours * 10000) / 10000,
    sessionHours: Math.round(hours * 100) / 100
  };
}