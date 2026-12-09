import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { Pool } from "pg";
import {
  cleanupE2eUsers,
  createE2ePool,
  ensureSeededInstrumentAndRates,
  hasLiveE2eDbEnv,
  seedE2eUser,
} from "./helpers/db-seed";

test.describe("Privacy-by-Design Admin Console & Consent-Based Impersonation (AC-2, AC-23..AC-27)", () => {
  test.skip(
    !hasLiveE2eDbEnv(),
    "Requires live PostgreSQL env (DATABASE_URL, DIRECT_DATABASE_URL, BETTER_AUTH_SECRET)",
  );

  let pool: Pool;
  const createdUserIds: string[] = [];
  const password = "StrongPassword!1234";

  test.beforeAll(async () => {
    pool = await createE2ePool();
    await ensureSeededInstrumentAndRates(pool);
  });

  test.afterAll(async () => {
    if (pool) {
      await cleanupE2eUsers(pool, createdUserIds);
      await pool.end();
    }
  });

  test("blocks admin default portfolio access with 403, generates invite, publishes split, and completes consent impersonation flow", async ({
    browser,
  }) => {
    const admin = await seedE2eUser(pool, {
      email: `e2e-console-admin-${randomUUID().slice(0, 8)}@example.com`,
      password,
      name: "Console Admin",
      role: "ADMIN",
    });
    const investor = await seedE2eUser(pool, {
      email: `e2e-console-user-${randomUUID().slice(0, 8)}@example.com`,
      password,
      name: "Consent User",
      role: "USER",
    });
    createdUserIds.push(admin.userId, investor.userId);

    // 1. User A signs in and creates a support consent token in /settings/security
    const userCtx = await browser.newContext();
    const userPage = await userCtx.newPage();
    await userPage.goto("/login");
    await userPage.getByLabel(/Email Address/i).fill(investor.email);
    await userPage.getByLabel(/Password/i).fill(password);
    await userPage.getByRole("button", { name: /^Sign In$/i }).click();
    await expect(userPage).toHaveURL(/\/dashboard/);

    const consentRes = await userPage.request.post("/api/auth/consent", {
      data: { ttlMinutes: 30 },
    });
    expect(consentRes.status()).toBe(201);
    const { consentToken } = (await consentRes.json()) as {
      consentToken: string;
    };
    expect(consentToken.startsWith("cst_")).toBe(true);

    // 2. Admin signs in and opens /admin
    const adminCtx = await browser.newContext();
    const adminPage = await adminCtx.newPage();
    await adminPage.goto("/login");
    await adminPage.getByLabel(/Email Address/i).fill(admin.email);
    await adminPage.getByLabel(/Password/i).fill(password);
    await adminPage.getByRole("button", { name: /^Sign In$/i }).click();

    await adminPage.goto("/admin");
    await expect(
      adminPage.getByText(/Zero Default Portfolio Access Enforced/i),
    ).toBeVisible();

    // Admin attempting /api/portfolio/summary without consent gets 403 ADMIN_CONSENT_REQUIRED
    const blockedRes = await adminPage.request.get("/api/portfolio/summary");
    expect(blockedRes.status()).toBe(403);
    const blockedJson = (await blockedRes.json()) as { code: string };
    expect(blockedJson.code).toBe("ADMIN_CONSENT_REQUIRED");

    // Admin generates invite code
    await adminPage.getByRole("button", { name: /Generate Invite Code/i }).click();
    await expect(adminPage.getByText(/VSTR-/)).toBeVisible();

    // Admin publishes Global Split via modal
    await adminPage
      .getByRole("button", { name: /\+ Publish Global Split \/ Instrument/i })
      .click();
    const splitDialog = adminPage.getByRole("dialog");
    await expect(splitDialog).toBeVisible();
    await splitDialog
      .getByRole("button", { name: /Publish & Audit Log/i })
      .click();
    await expect(splitDialog).not.toBeVisible();

    // Admin starts consent-based impersonation
    await adminPage.getByLabel(/User-Issued Consent Token/i).fill(consentToken);
    await adminPage.getByRole("button", { name: /Start Support View/i }).click();
    await expect(
      adminPage.getByRole("region", {
        name: /Active support impersonation notice/i,
      }),
    ).toBeVisible();

    // Admin can now view User A's portfolio dashboard with active impersonation banner
    await adminPage.goto("/dashboard");
    await expect(
      adminPage.getByRole("region", {
        name: /Active support impersonation notice/i,
      }),
    ).toBeVisible();

    // End impersonation -> returns to /admin & clears access
    await adminPage
      .getByRole("button", { name: /End Support View/i })
      .click();
    await expect(adminPage).toHaveURL(/\/admin/);

    const afterStopRes = await adminPage.request.get("/api/portfolio/summary");
    expect(afterStopRes.status()).toBe(403);

    await userCtx.close();
    await adminCtx.close();
  });
});
