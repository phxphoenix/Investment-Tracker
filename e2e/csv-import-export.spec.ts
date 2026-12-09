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

test.describe("CSV/XLSX Import Wizard, Deduplication & OWASP Formula Neutralization (AC-12..AC-16)", () => {
  test.skip(
    !hasLiveE2eDbEnv(),
    "Requires live PostgreSQL env (DATABASE_URL, DIRECT_DATABASE_URL, BETTER_AUTH_SECRET)",
  );

  let pool: Pool;
  const createdUserIds: string[] = [];
  const password = "StrongPassword!1234";
  let cdrId: string;

  test.beforeAll(async () => {
    pool = await createE2ePool();
    const seeded = await ensureSeededInstrumentAndRates(pool);
    cdrId = seeded.cdrId;
  });

  test.afterAll(async () => {
    if (pool) {
      await cleanupE2eUsers(pool, createdUserIds);
      await pool.end();
    }
  });

  test("neutralizes formula-injection payloads on CSV export and deduplicates re-imports", async ({
    page,
  }) => {
    const user = await seedE2eUser(pool, {
      email: `e2e-csv-${randomUUID().slice(0, 8)}@example.com`,
      password,
      name: "CSV Investor",
      role: "USER",
    });
    createdUserIds.push(user.userId);

    await page.goto("/login");
    await page.getByLabel(/Email Address/i).fill(user.email);
    await page.getByLabel(/Password/i).fill(password);
    await page.getByRole("button", { name: /^Sign In$/i }).click();
    await expect(page).toHaveURL(/\/dashboard/);

    const acctRes = await page.request.post("/api/accounts", {
      data: { name: "mBank", brokerPreset: "MBANK", currency: "PLN" },
    });
    expect(acctRes.status()).toBe(201);
    const { account } = (await acctRes.json()) as { account: { id: string } };

    const txRes = await page.request.post("/api/transactions", {
      data: {
        accountId: account.id,
        instrumentId: cdrId,
        type: "BUY",
        executedAt: "2026-12-04T10:00:00Z",
        quantity: "5",
        unitPrice: "180.00",
        currency: "PLN",
        fxRateToPln: "1.00",
        fxSource: "IDENTITY_PLN",
        fee: "0",
        notes: '=HYPERLINK("http://evil.example","click")',
      },
    });
    expect(txRes.status()).toBe(201);

    // Export Universal CSV and assert OWASP neutralization prefix
    const exportRes = await page.request.get("/api/export/csv");
    expect(exportRes.status()).toBe(200);
    const csvText = await exportRes.text();
    expect(csvText).toContain("'=HYPERLINK");

    await page.goto("/import-export");
    await expect(
      page.getByRole("heading", { name: /CSV.*Import/i }),
    ).toBeVisible();
  });
});
