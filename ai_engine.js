/**
 * ai_engine.js
 * Groq LLM integration.
 * - Uses llama-3.1-8b-instant (10x fewer tokens than 70b)
 * - Skips LLM call when system is healthy (saves daily quota)
 * - Handles 429 rate limit gracefully with rule-based fallback
 * - 60s minimum cooldown between consecutive LLM calls
 */

import Groq from "groq-sdk";
import { GROQ_MODEL, GROQ_API_KEY, MYSQL } from "./config.js";
import { log } from "./logger.js";

const groq = new Groq({ apiKey: GROQ_API_KEY });

// Cooldown tracking — avoid hammering the free-tier quota
let lastLLMCallTime = 0;
const LLM_COOLDOWN_MS = 60_000; // min 60s between calls

// ─────────────────────────────────────────────────────────
// System prompt — kept short to save tokens
// ─────────────────────────────────────────────────────────
const SYSTEM_PROMPT = `You are the AI brain of a multi-cloud DB orchestrator.

Nodes:
- azure (20.210.104.38): PRIMARY MySQL — all writes go here
- aws   (13.49.244.123): STANDBY MySQL — replica of azure
- kali  (localhost):     ORCHESTRATOR — no database, brain only

Actions:
  wait          → system healthy
  alert         → anomaly, notify admin
  migrate       → promote aws to primary (ONLY if azure breaching 2+ polls)
  scale_down    → underused VM detected
  move_to_offpeak → schedule migration at 22:00-06:00 UTC

Rules:
1. migrate ONLY if azure CPU>80% OR RAM>90% for streak>=2
2. aws or kali breach does NOT justify migration
3. migration is irreversible — be conservative
4. return ONLY valid JSON, no extra text

JSON schema:
{
  "action": "wait|alert|migrate|scale_down|move_to_offpeak",
  "urgency": "low|medium|high|critical",
  "reason": "one sentence",
  "affected_nodes": ["node"],
  "recommendation": "specific advice"
}`;

// ─────────────────────────────────────────────────────────
// Rule-based fallback — used when Groq is unavailable
// ─────────────────────────────────────────────────────────
function ruleBasedDecision(analysis) {
  const azureBreaches = analysis.breaches.filter(b => b.node === "azure");
  const awsBreaches = analysis.breaches.filter(b => b.node === "aws");
  const kaliBreaches = analysis.breaches.filter(b => b.node === "kali");

  // Critical - Azure has 2+ consecutive breaches
  const critical = azureBreaches.find(b => b.streak >= 2);
  if (critical) {
    return { 
      action: "migrate", 
      urgency: "critical",
      reason: `Azure ${critical.metric} at ${critical.value}% for ${critical.streak} consecutive polls (critical)`,
      affected_nodes: ["azure"], 
      recommendation: "Immediately promote AWS to primary - Azure is degraded" 
    };
  }

  // High - Azure has 1 breach
  if (azureBreaches.length > 0) {
    return { 
      action: "alert", 
      urgency: "high",
      reason: `Azure ${azureBreaches[0].metric} at ${azureBreaches[0].value}% (threshold breached)`,
      affected_nodes: ["azure"], 
      recommendation: "Monitor Azure closely - consider manual intervention" 
    };
  }

  // Medium - AWS or Kali issues (don't trigger migration)
  if (awsBreaches.length > 0 || kaliBreaches.length > 0) {
    return { 
      action: "alert", 
      urgency: "medium",
      reason: `${awsBreaches.length > 0 ? "AWS" : "Kali"} metrics breaching thresholds (not migration-worthy)`,
      affected_nodes: [...awsBreaches.map(b => b.node), ...kaliBreaches.map(b => b.node)], 
      recommendation: "Investigate non-primary nodes - primary is healthy" 
    };
  }

  // Healthy
  return { 
    action: "wait", 
    urgency: "low",
    reason: "All systems operational within thresholds",
    affected_nodes: [], 
    recommendation: "Continue normal monitoring" 
  };
}

// ─────────────────────────────────────────────────────────
// askLLM — sends only breach lines (not full metrics) to save tokens
// ─────────────────────────────────────────────────────────
export async function askLLM(report) {
  if (!GROQ_API_KEY) {
    log("GROQ_API_KEY not set — using rule-based fallback", "warning");
    return ruleBasedDecision({ breaches: [], report });
  }

  const now = Date.now();
  if (now - lastLLMCallTime < LLM_COOLDOWN_MS) {
    const wait = Math.round((LLM_COOLDOWN_MS - (now - lastLLMCallTime)) / 1000);
    log(`LLM cooldown active — ${wait}s remaining, using rule-based fallback`, "info");
    return ruleBasedDecision({ breaches: [], report });
  }

  try {
    lastLLMCallTime = Date.now();

    const completion = await groq.chat.completions.create({
      model:           GROQ_MODEL,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user",   content: report }
      ],
      temperature:     0.2,
      max_tokens:      256,                       // reduced from 512
      response_format: { type: "json_object" }
    });

    const content = completion.choices[0].message.content;
    const decision = JSON.parse(content);
    log(`AI Decision: ${decision.action.toUpperCase()} | ${decision.urgency} | ${decision.reason}`, "info");
    return decision;

  } catch (err) {
    // ── 429 Rate limit ──────────────────────────────────
    if (err.status === 429) {
      const retryAfter = err.headers?.["retry-after"] || 60;
      log(`Groq rate limited — retry in ${retryAfter}s. Using rule-based fallback.`, "warning");
      // Back off for the retry-after duration
      lastLLMCallTime = Date.now() + (parseInt(retryAfter, 10) * 1000) - LLM_COOLDOWN_MS;
      return ruleBasedDecision({ breaches: [], report });
    }

    // ── Auth error ──────────────────────────────────────
    if (err.status === 401) {
      log("Groq API key invalid — check GROQ_API_KEY in .env", "error");
      return { action: "wait", urgency: "low",
               reason: "Invalid API key",
               affected_nodes: [], recommendation: "Fix GROQ_API_KEY in .env" };
    }

    log(`LLM error: ${err.message}`, "error");
    return ruleBasedDecision({ breaches: [], report });
  }
}

// ─────────────────────────────────────────────────────────
// decide — main entry point from aiLoop
// Skips LLM entirely when no breaches (saves quota)
// ─────────────────────────────────────────────────────────
export async function decide(analysis) {
  if (analysis.underutilized && analysis.underutilized.length > 0) {
    const top = analysis.underutilized[0];
    return {
      action: "scale_down",
      urgency: "low",
      reason: `${top.node} underutilized for ${top.windowMinutes} minutes (CPU ${top.avg_cpu}%, RAM ${top.avg_ram}%, Disk ${top.avg_disk}%)`,
      affected_nodes: analysis.underutilized.map(u => u.node),
      recommendation: "Consider resizing or stopping underutilized nodes to reduce cost"
    };
  }

  if (analysis.breaches.length === 0) {
    return { action: "wait", urgency: "low",
             reason: "All metrics within normal range",
             affected_nodes: [], recommendation: "Continue monitoring" };
  }

  // Only send breach lines to LLM — not full metrics dump
  const shortReport = analysis.breaches.map(b =>
    `BREACH: ${b.node} ${b.metric}=${b.value}% (threshold=${b.threshold}%, streak=${b.streak})`
  ).join("\n");

  return askLLM(shortReport);
}

// ─────────────────────────────────────────────────────────
// chatWithAI — natural language chat with live infra context
// ─────────────────────────────────────────────────────────
export async function chatWithAI(message, history, liveContext) {
  if (!GROQ_API_KEY) {
    return { reply: "AI unavailable — GROQ_API_KEY not set.", action: null };
  }

  const systemPrompt = `You are the AI assistant for a live multi-cloud orchestrator.

LIVE CONTEXT:
Metrics:     ${JSON.stringify(liveContext.metrics)}
Replication: ${JSON.stringify(liveContext.replication)}
Primary:     ${liveContext.primary} (${liveContext.primary === "azure" ? "20.210.104.38" : "13.49.244.123"})
Last AI:     ${liveContext.decision?.action} — ${liveContext.decision?.reason}

Answer questions concisely and technically.
To trigger migration, append at the end of your reply:
<<<ACTION>>>{"type":"migrate"}<<<END>>>`;

  try {
    const messages = [
      { role: "system", content: systemPrompt },
      ...history.slice(-6).map(h => ({ role: h.role, content: h.content })),
      { role: "user", content: message }
    ];

    const completion = await groq.chat.completions.create({
      model:       GROQ_MODEL,
      messages,
      temperature: 0.5,
      max_tokens:  512
    });

    const content = completion.choices[0].message.content;

    let action = null;
    const match = content.match(/<<<ACTION>>>(.+?)<<<END>>>/s);
    if (match) {
      try { action = JSON.parse(match[1]); } catch { /* ignore */ }
    }

    const reply = content.replace(/<<<ACTION>>>.+?<<<END>>>/s, "").trim();
    return { reply, action };

  } catch (err) {
    if (err.status === 429) {
      return { reply: "Rate limit reached — please wait a minute before asking again.", action: null };
    }
    log(`Chat error: ${err.message}`, "error");
    return { reply: `Error: ${err.message}`, action: null };
  }
}