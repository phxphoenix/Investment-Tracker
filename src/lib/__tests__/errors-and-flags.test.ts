import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AppError,
  forbiddenError,
  problemResponse,
  toProblemDetails,
  validationError,
} from "@/lib/errors";
import { getFeatureFlags } from "@/lib/feature-flags";

describe("RFC 9457 Problem Details & Feature Flags", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("serializes AppError into application/problem+json without stack traces", async () => {
    const err = validationError("Insufficient holdings for sell", [
      { pointer: "/quantity", code: "INSUFFICIENT_HOLDINGS", message: "Exceeds held quantity" },
    ], "INSUFFICIENT_HOLDINGS");

    const res = problemResponse(err, "/api/transactions", "req-123");
    expect(res.status).toBe(422);
    expect(res.headers.get("Content-Type")).toBe("application/problem+json");
    expect(res.headers.get("X-Request-Id")).toBe("req-123");

    const body = await res.json();
    expect(body).toMatchObject({
      status: 422,
      code: "INSUFFICIENT_HOLDINGS",
      instance: "/api/transactions",
      traceId: "req-123",
    });
    expect(body.errors).toHaveLength(1);
    expect(body.stack).toBeUndefined();
  });

  it("masks unexpected internal errors safely", () => {
    const details = toProblemDetails(
      new Error("SELECT * FROM secret_table password=123"),
      "/api/health",
      "trace-xyz",
    );
    expect(details.status).toBe(500);
    expect(details.code).toBe("INTERNAL_ERROR");
    expect(details.detail).not.toContain("password=123");

    const fErr = forbiddenError("Consent required", "ADMIN_CONSENT_REQUIRED");
    expect(fErr).toBeInstanceOf(AppError);
    expect(fErr.status).toBe(403);
    expect(fErr.code).toBe("ADMIN_CONSENT_REQUIRED");
  });

  it("parses progressive rollout feature flags with safe defaults", () => {
    const defaults = getFeatureFlags();
    expect(defaults.inviteOnlyMode).toBe(true);
    expect(defaults.googleOAuth).toBe(false);
    expect(defaults.brokerXlsxImport).toBe(true);
    expect(defaults.adminImpersonation).toBe(true);
    expect(defaults.backgroundSyncEnabled).toBe(true);

    vi.stubEnv("FF_INVITE_ONLY_MODE", "false");
    vi.stubEnv("FF_GOOGLE_OAUTH", "true");
    const overridden = getFeatureFlags();
    expect(overridden.inviteOnlyMode).toBe(false);
    expect(overridden.googleOAuth).toBe(true);
  });
});
