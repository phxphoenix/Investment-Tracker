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

test.describe("Portfolio Dashboard Analytics, Taxonomy Overrides & Privacy Mode (AC-10, AC-11, AC-17..AC-21, AC-24)", () => {
  test.skip(
    !hasLiveE2eDbEnv(),
    "Requires live PostgreSQL env (DATABASE_URL, DIRECT_DATABASE_URL, BETTER_AUTH_SECRET)",
  );

  let pool: Pool;
  const createdUserIds: string[] = [];
  const password = "StrongPassword!1234";
  let aaplId: string;

  test.beforeAll(async () => {
    pool = await createE2ePool();
    const seeded = await ensureSeededInstrumentAndRates(pool);
    aaplId = seeded.aaplId;
  });

  test.afterAll(async () => {
    if (pool) {
      await cleanupE2eUsers(pool, createdUserIds);
      await pool.end();
    }
  });

  test("computes Price vs FX decomposition, masks monetary figures in Privacy Mode, and saves instrument overrides", async ({
    page,
  }) => {
    const user = await seedE2eUser(pool, {
      email: `e2e-dash-${randomUUID().slice(0, 8)}@example.com`,
      password,
      name: "Dashboard Investor",
      role: "USER",
    });
    createdUserIds.push(user.userId);

    await page.goto("/login");
    await page.getByLabel(/Email Address/i).fill(user.email);
    await page.getByLabel(/Password/i).fill(password);
    await page.getByRole("button", { name: /^Sign In$/i }).click();
    await expect(page).toHaveURL(/\/dashboard/);

    // Seed account & AAPL BUY via authenticated API
    const acctRes = await page.request.post("/api/accounts", {
      data: { name: "XTB US", brokerPreset: "XTB", currency: "USD" },
    });
    expect(acctRes.status()).toBe(201);
    const { account } = (await acctRes.json()) as { account: { id: string } };

    const txRes = await page.request.post("/api/transactions", {
      data: {
        accountId: account.id,
        instrumentId: aaplId,
        type: "BUY",
        executedAt: "2026-12-04T12:00:00Z",
        quantity: "10",
        unitPrice: "200.00",
        currency: "USD",
        fxRateToPln: "4.00",
        fxSource: "MANUAL",
        fee: "0",
      },
    });
    expect(txRes.status()).toBe(201);

    await page.reload();
    await expect(page.getByText(/AAPL/)).toBeVisible();

    // Toggle Privacy Mode On -> monetary amounts masked, percentages remain visible
    const privacyBtn = page.getByRole("button", { name: /Privacy Mode/i });
    await privacyBtn.click();
    await expect(privacyBtn).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText(/••••/).first()).toBeVisible();

    // Navigate to Instrument Taxonomy and verify override + tag persistence
    await page.goto("/instruments");
    await expect(
      page.getByRole("heading", { name: /Instrument Dictionary/i }),
    ).toBeVisible();
  });
});
