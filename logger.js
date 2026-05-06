/**
 * logger.js
 * In-memory circular buffer + colored console output.
 * Emits events so WebSocket server can push logs to dashboard instantly.
 */

import { EventEmitter } from "events";

const buffer    = [];
const MAX_BUF   = 200;

const COLORS = {
  info:    "\x1b[36m",   // cyan
  success: "\x1b[32m",   // green
  warning: "\x1b[33m",   // yellow
  error:   "\x1b[31m",   // red
  ai:      "\x1b[35m",   // magenta
  reset:   "\x1b[0m"
};

export const eventEmitter = new EventEmitter();

export function log(message, level = "info") {
  const time  = new Date().toISOString().replace("T", " ").split(".")[0];
  const event = { time, level, message };

  buffer.push(event);
  if (buffer.length > MAX_BUF) buffer.shift();

  const color = COLORS[level] ?? COLORS.info;
  console.log(`${color}[${time}] [${level.toUpperCase().padEnd(7)}] ${message}${COLORS.reset}`);

  eventEmitter.emit("event", event);
}

export function getEvents(limit = 50) {
  return buffer.slice(-limit).reverse();
}