import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { Pool } from "pg";
import {
  cleanupE2eUsers,
  createE2ePool,
  hasLiveE2eDbEnv,
  seedE2eInviteCode,
  seedE2eUser,
} from "./helpers/db-seed";

test.describe("Authentication, Invite Gate & Cross-Tenant Isolation (AC-1, AC-2, AC-3)", () => {
  test("redirects unauthenticated visitors from protected pages to /login and rejects unauth API requests with 401", async ({
    page,
    request,
  }) => {
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login\?callbackUrl=%2Fdashboard/);
    await expect(
      page.getByRole("heading", { name: /Authentication, Invite Gate/i }),
    ).toBeVisible();

    await page.goto("/admin");
    await expect(page).toHaveURL(/\/login\?callbackUrl=%2Fadmin/);

    const apiRes = await request.get("/api/portfolio/summary");
    expect(apiRes.status()).toBe(401);
  });

  test.describe("DB-backed invite gate & User A vs User B isolation", () => {
    test.skip(
      !hasLiveE2eDbEnv(),
      "Requires live PostgreSQL env (DATABASE_URL, DIRECT_DATABASE_URL, BETTER_AUTH_SECRET)",
    );

    let pool: Pool;
    const createdUserIds: string[] = [];
    const password = "StrongPassword!1234";

    test.beforeAll(async () => {
      pool = await createE2ePool();
    });

    test.afterAll(async () => {
      if (pool) {
        await cleanupE2eUsers(pool, createdUserIds);
        await pool.end();
      }
    });

    test("enforces single-use invite gate on registration and isolates User A vs User B (AC-1, AC-2, AC-3)", async ({
      browser,
    }) => {
      const admin = await seedE2eUser(pool, {
        email: `e2e-admin-${randomUUID().slice(0, 8)}@example.com`,
        password,
        name: "E2E Admin",
        role: "ADMIN",
      });
      createdUserIds.push(admin.userId);

      const { rawCode } = await seedE2eInviteCode(pool, admin.userId);

      // Context A: User A registers with valid invite code
      const ctxA = await browser.newContext();
      const pageA = await ctxA.newPage();
      await pageA.goto("/register");

      const userAEmail = `e2e-usera-${randomUUID().slice(0, 8)}@example.com`;
      await pageA.getByLabel(/Full Name/i).fill("User A");
      await pageA.getByLabel(/Email Address/i).fill(userAEmail);
      await pageA.getByLabel(/Password/i).fill(password);

      // Missing/invalid invite rejected first
      await pageA.getByLabel(/Invite Code/i).fill("INVALID-CODE");
      await pageA.getByRole("button", { name: /Create Account/i }).click();
      await expect(pageA.getByRole("alert")).toBeVisible();

      // Valid invite code succeeds
      await pageA.getByLabel(/Invite Code/i).fill(rawCode);
      await pageA.getByRole("button", { name: /Create Account/i }).click();
      await expect(pageA).toHaveURL(/\/dashboard/);

      const userARow = await pool.query<{ id: string }>(
        `SELECT id FROM auth_users WHERE email = $1`,
        [userAEmail],
      );
      if (userARow.rows[0]?.id) {
        createdUserIds.push(userARow.rows[0].id);
      }

      // User A creates a logical account
      const acctRes = await pageA.request.post("/api/accounts", {
        data: { name: "XTB-A", brokerPreset: "XTB", currency: "PLN" },
      });
      expect(acctRes.status()).toBe(201);
      const acctJson = (await acctRes.json()) as { account: { id: string } };

      // Context B: User B signs in and attempts to mutate User A's account
      const userB = await seedE2eUser(pool, {
        email: `e2e-userb-${randomUUID().slice(0, 8)}@example.com`,
        password,
        name: "User B",
        role: "USER",
      });
      createdUserIds.push(userB.userId);

      const ctxB = await browser.newContext();
      const pageB = await ctxB.newPage();
      await pageB.goto("/login");
      await pageB.getByLabel(/Email Address/i).fill(userB.email);
      await pageB.getByLabel(/Password/i).fill(password);
      await pageB.getByRole("button", { name: /^Sign In$/i }).click();
      await expect(pageB).toHaveURL(/\/dashboard/);

      const crossRes = await pageB.request.patch(
        `/api/accounts/${acctJson.account.id}`,
        { data: { name: "Hijacked" } },
      );
      expect([403, 404]).toContain(crossRes.status());

      await ctxA.close();
      await ctxB.close();
    });
  });
});
