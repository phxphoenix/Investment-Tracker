import { randomUUID } from "node:crypto";
import pino from "pino";

const REDACT_PATHS = [
  "password",
  "passwordHash",
  "token",
  "tokenHash",
  "secret",
  "totpSecret",
  "consentToken",
  "authorization",
  "cookie",
  "email",
  "req.headers.authorization",
  "req.headers.cookie",
  "headers.authorization",
  "headers.cookie",
  "*.password",
  "*.passwordHash",
  "*.token",
  "*.tokenHash",
  "*.secret",
  "*.totpSecret",
  "*.consentToken",
  "*.email",
  "*.balance",
  "*.quantity",
  "*.unitPrice",
  "*.marketValuePln",
  "*.costBasisPln",
];

export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "test" ? "silent" : "info"),
  redact: {
    paths: REDACT_PATHS,
    censor: "[REDACTED]",
  },
  base: {
    service: "vestra-ledger",
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});

export function createRequestLogger(correlationId?: string) {
  return logger.child({
    correlationId: correlationId && correlationId.trim() ? correlationId : randomUUID(),
  });
}

export function getCorrelationId(headers?: Headers): string {
  const incoming = headers?.get("x-request-id")?.trim();
  return incoming && incoming.length <= 128 ? incoming : randomUUID();
}
