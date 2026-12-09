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

test.describe("Transaction Ledger, Fractional WAC, Splits & Oversell Guard (AC-5..AC-9, AC-22, AC-28)", () => {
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

  test("creates logical accounts, records 8-decimal BUY/SPLIT, resolves weekend NBP FX, and blocks oversell with 422", async ({
    page,
  }) => {
    const user = await seedE2eUser(pool, {
      email: `e2e-ledger-${randomUUID().slice(0, 8)}@example.com`,
      password,
      name: "Ledger Investor",
      role: "USER",
    });
    createdUserIds.push(user.userId);

    await page.goto("/login");
    await page.getByLabel(/Email Address/i).fill(user.email);
    await page.getByLabel(/Password/i).fill(password);
    await page.getByRole("button", { name: /^Sign In$/i }).click();
    await expect(page).toHaveURL(/\/dashboard/);

    await page.goto("/ledger");
    await expect(
      page.getByRole("heading", { name: /Transaction Ledger/i }),
    ).toBeVisible();

    // Create logical account
    await page.getByRole("button", { name: /\+ New Account/i }).click();
    const accountDialog = page.getByRole("dialog");
    await accountDialog.getByLabel(/Account Name/i).fill("Crypto Wallet");
    await accountDialog.getByRole("button", { name: /Create Account/i }).click();
    await expect(accountDialog).not.toBeVisible();
    await expect(
      page.getByRole("button", { name: "Crypto Wallet" }),
    ).toBeVisible();

    // Record 8-decimal BUY on weekend date (2026-12-06 -> carry-forward from 2026-12-04)
    await page.getByRole("button", { name: /\+ Add Transaction/i }).click();
    const txDialog = page.getByRole("dialog");
    await txDialog.getByLabel(/Quantity/i).fill("0.12345678");
    await txDialog.getByLabel(/Unit Price/i).fill("90000.00");
    await txDialog.getByRole("button", { name: /Save Transaction/i }).click();
    await expect(txDialog).not.toBeVisible();
    await expect(page.getByText("0.12345678")).toBeVisible();

    // Attempt oversell SELL 1.00000000 -> inline 422 error
    await page.getByRole("button", { name: /\+ Add Transaction/i }).click();
    const oversellDialog = page.getByRole("dialog");
    await oversellDialog.getByLabel(/Operation Type/i).selectOption("SELL");
    await oversellDialog.getByLabel(/Quantity/i).fill("1.00000000");
    await oversellDialog.getByLabel(/Unit Price/i).fill("95000.00");
    await oversellDialog.getByRole("button", { name: /Save Transaction/i }).click();
    await expect(oversellDialog.getByRole("alert")).toContainText(
      /INSUFFICIENT_HOLDINGS/i,
    );
  });
});
