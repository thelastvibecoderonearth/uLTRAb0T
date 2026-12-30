import pino from "pino";

const VALID_LOG_LEVELS = new Set(["fatal", "error", "warn", "info", "debug", "trace", "silent"]);

export function resolveLogLevel(): string {
  const raw = (process.env.LOG_LEVEL ?? "").trim().toLowerCase();
  return VALID_LOG_LEVELS.has(raw) ? raw : "info";
}

export const logger = pino({
  level: resolveLogLevel(),
  redact: [
    "req.headers.authorization",
    "req.headers.cookie",
    "res.headers['set-cookie']",
  ],
});
