import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PortfolioPrincipal } from "@/lib/auth-guards";
import { AppError, forbiddenError, unauthorizedError } from "@/lib/errors";

const requirePortfolioPrincipalMock = vi.fn<
  (req?: Request) => Promise<PortfolioPrincipal>
>();

const listAccountsMock = vi.fn();
const createAccountMock = vi.fn();
const updateAccountMock = vi.fn();
const deleteAccountMock = vi.fn();
const listTransactionsMock = vi.fn();
const createTransactionMock = vi.fn();
const updateTransactionMock = vi.fn();
const deleteTransactionMock = vi.fn();
const resolveFxRateForDateMock = vi.fn();

vi.mock("@/lib/auth-guards", () => ({
  requirePortfolioPrincipal: (...args: unknown[]) =>
    requirePortfolioPrincipalMock(args[0] as Request | undefined),
}));

vi.mock("@/db", () => ({
  getDb: () => ({}),
}));

vi.mock("@/features/transaction-ledger/server/accounts-service", () => ({
  listAccounts: (...args: unknown[]) => listAccountsMock(...args),
  createAccount: (...args: unknown[]) => createAccountMock(...args),
  updateAccount: (...args: unknown[]) => updateAccountMock(...args),
  deleteAccount: (...args: unknown[]) => deleteAccountMock(...args),
}));

vi.mock("@/features/transaction-ledger/server/transactions-service", () => ({
  listTransactions: (...args: unknown[]) => listTransactionsMock(...args),
  createTransaction: (...args: unknown[]) => createTransactionMock(...args),
  updateTransaction: (...args: unknown[]) => updateTransactionMock(...args),
  deleteTransaction: (...args: unknown[]) => deleteTransactionMock(...args),
}));

vi.mock("@/features/market-data/fx-resolver", () => ({
  resolveFxRateForDate: (...args: unknown[]) => resolveFxRateForDateMock(...args),
}));

import {
  GET as getAccounts,
  POST as postAccounts,
} from "@/app/api/accounts/route";
import {
  DELETE as deleteAccountRoute,
  PATCH as patchAccountRoute,
} from "@/app/api/accounts/[id]/route";
import {
  GET as getTransactions,
  POST as postTransactions,
} from "@/app/api/transactions/route";
import {
  DELETE as deleteTransactionRoute,
  PATCH as patchTransactionRoute,
} from "@/app/api/transactions/[id]/route";
import { GET as getFxResolve } from "@/app/api/fx/resolve/route";

const USER_PRINCIPAL: PortfolioPrincipal = {
  tenantUserId: randomUUID(),
  actorUserId: randomUUID(),
  actorEmail: "investor@example.com",
  actorRole: "USER",
  isImpersonated: false,
  consentId: null,
  targetEmail: null,
  impersonationExpiresAt: null,
};

describe("S4 HTTP Route Handlers (/api/accounts, /api/transactions, /api/fx/resolve)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requirePortfolioPrincipalMock.mockResolvedValue(USER_PRINCIPAL);
  });

  it("enforces 401 UNAUTHORIZED and 403 ADMIN_CONSENT_REQUIRED across all S4 routes (AC-3, AC-25)", async () => {
    requirePortfolioPrincipalMock.mockRejectedValueOnce(unauthorizedError());
    const unauthRes = await getAccounts(new Request("http://localhost/api/accounts"));
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("Content-Type")).toBe("application/problem+json");

    requirePortfolioPrincipalMock.mockRejectedValueOnce(
      forbiddenError("Consent required", "ADMIN_CONSENT_REQUIRED"),
    );
    const adminRes = await getTransactions(
      new Request("http://localhost/api/transactions"),
    );
    expect(adminRes.status).toBe(403);
    const body = (await adminRes.json()) as { code: string };
    expect(body.code).toBe("ADMIN_CONSENT_REQUIRED");

    requirePortfolioPrincipalMock.mockRejectedValueOnce(
      forbiddenError("Consent required", "ADMIN_CONSENT_REQUIRED"),
    );
    const fxAdminRes = await getFxResolve(
      new Request("http://localhost/api/fx/resolve?currency=USD&date=2026-12-06"),
    );
    expect(fxAdminRes.status).toBe(403);
  });

  it("validates payloads and maps service results on /api/accounts and /api/accounts/[id]", async () => {
    const acctId = randomUUID();
    listAccountsMock.mockResolvedValueOnce([{ id: acctId, name: "XTB" }]);
    const listRes = await getAccounts(new Request("http://localhost/api/accounts"));
    expect(listRes.status).toBe(200);
    expect(listAccountsMock).toHaveBeenCalledWith(USER_PRINCIPAL.tenantUserId);

    // Invalid empty name -> 422
    const badPost = await postAccounts(
      new Request("http://localhost/api/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "  " }),
      }),
    );
    expect(badPost.status).toBe(422);

    // Valid POST -> 201
    createAccountMock.mockResolvedValueOnce({ id: acctId, name: "XTB" });
    const goodPost = await postAccounts(
      new Request("http://localhost/api/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "XTB", brokerPreset: "XTB", currency: "PLN" }),
      }),
    );
    expect(goodPost.status).toBe(201);

    // Invalid UUID on PATCH -> 422
    const badPatchId = await patchAccountRoute(
      new Request("http://localhost/api/accounts/not-a-uuid", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Renamed" }),
      }),
      { params: Promise.resolve({ id: "not-a-uuid" }) },
    );
    expect(badPatchId.status).toBe(422);

    // Valid PATCH -> 200
    updateAccountMock.mockResolvedValueOnce({ id: acctId, name: "Renamed" });
    const goodPatch = await patchAccountRoute(
      new Request(`http://localhost/api/accounts/${acctId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Renamed" }),
      }),
      { params: Promise.resolve({ id: acctId }) },
    );
    expect(goodPatch.status).toBe(200);

    // Non-empty account delete -> 409 ACCOUNT_NOT_EMPTY
    deleteAccountMock.mockRejectedValueOnce(
      new AppError({
        code: "ACCOUNT_NOT_EMPTY",
        status: 409,
        title: "Conflict",
        detail: "Account has transactions.",
      }),
    );
    const conflictDel = await deleteAccountRoute(
      new Request(`http://localhost/api/accounts/${acctId}`, { method: "DELETE" }),
      { params: Promise.resolve({ id: acctId }) },
    );
    expect(conflictDel.status).toBe(409);
    expect(((await conflictDel.json()) as { code: string }).code).toBe(
      "ACCOUNT_NOT_EMPTY",
    );
  });

  it("handles /api/transactions CRUD, SPLIT validation, 422 INSUFFICIENT_HOLDINGS, and /api/fx/resolve", async () => {
    const acctId = randomUUID();
    const instId = randomUUID();
    const txId = randomUUID();

    // Missing splitRatio on SPLIT -> 422
    const badSplit = await postTransactions(
      new Request("http://localhost/api/transactions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: acctId,
          instrumentId: instId,
          type: "SPLIT",
          executedAt: "2026-12-06T12:00:00Z",
          quantity: "0",
          unitPrice: "0",
          currency: "USD",
          fee: "0",
        }),
      }),
    );
    expect(badSplit.status).toBe(422);

    // Oversell propagates 422 INSUFFICIENT_HOLDINGS
    createTransactionMock.mockRejectedValueOnce(
      new AppError({
        code: "INSUFFICIENT_HOLDINGS",
        status: 422,
        title: "Insufficient Holdings",
        detail: "Oversell",
      }),
    );
    const oversellRes = await postTransactions(
      new Request("http://localhost/api/transactions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: acctId,
          instrumentId: instId,
          type: "SELL",
          executedAt: "2026-12-06T12:00:00Z",
          quantity: "6.00000000",
          unitPrice: "100.00",
          currency: "USD",
          fee: "0",
        }),
      }),
    );
    expect(oversellRes.status).toBe(422);
    expect(((await oversellRes.json()) as { code: string }).code).toBe(
      "INSUFFICIENT_HOLDINGS",
    );

    // Valid PATCH & DELETE
    updateTransactionMock.mockResolvedValueOnce({ id: txId, type: "BUY" });
    const patchRes = await patchTransactionRoute(
      new Request(`http://localhost/api/transactions/${txId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notes: "corrected" }),
      }),
      { params: Promise.resolve({ id: txId }) },
    );
    expect(patchRes.status).toBe(200);

    deleteTransactionMock.mockResolvedValueOnce({ ok: true, id: txId });
    const delRes = await deleteTransactionRoute(
      new Request(`http://localhost/api/transactions/${txId}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: txId }) },
    );
    expect(delRes.status).toBe(200);

    // /api/fx/resolve validates date format and returns resolved DTO
    const badFx = await getFxResolve(
      new Request("http://localhost/api/fx/resolve?currency=USD&date=bad-date"),
    );
    expect(badFx.status).toBe(422);

    resolveFxRateForDateMock.mockResolvedValueOnce({
      currency: "USD",
      requestedDate: "2026-12-06",
      resolvedRateDate: "2026-12-04",
      rateToPln: "3.98420000",
      source: "NBP_CARRY_FORWARD",
      isCarryForward: true,
    });
    const goodFx = await getFxResolve(
      new Request("http://localhost/api/fx/resolve?currency=USD&date=2026-12-06"),
    );
    expect(goodFx.status).toBe(200);
    expect(((await goodFx.json()) as { source: string }).source).toBe(
      "NBP_CARRY_FORWARD",
    );
  });
});
