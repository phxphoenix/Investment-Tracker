import { and, eq, inArray } from "drizzle-orm";
import type {
  ImportCommitInput,
  ImportCommitResponseDto,
  ImportPreset,
  ImportPreviewResponseDto,
  ImportPreviewRowDto,
  ImportRowError,
  ParsedLedgerCandidate,
} from "@/contracts/import-export";
import { ImportCommitInputSchema } from "@/contracts/import-export";
import type { FxResolutionSource } from "@/contracts/transactions";
import {
  withTenantTransaction,
  withTenantTransactionOn,
  type AppDatabase,
  type DbTransaction,
} from "@/db";
import { brokerAccounts, instruments, importBatches, transactions } from "@/db/schema";
import {
  validateLedgerTimeline,
  type LedgerTransactionInput,
} from "@/features/ledger-engine/wac-replay";
import { resolveFxRateForDate } from "@/features/market-data/fx-resolver";
import { ZERO, d, formatFixed8 } from "@/lib/decimal";
import { AppError, validationError } from "@/lib/errors";
import { withSpan } from "@/lib/telemetry";
import { computeCanonicalDedupHash } from "./dedup";
import { getBrokerParser } from "./parsers";
import { validateImportUpload } from "./upload-guard";

export interface PreviewImportUpload {
  preset: ImportPreset;
  filename: string;
  mimeType: string;
  buffer: Buffer;
  customMapping?: Record<string, string>;
  overrideAccountName?: string;
}

export interface ImportServiceOptions {
  executor?: AppDatabase;
}

interface InstrumentIndexEntry {
  id: string;
  isin: string | null;
  ticker: string;
  mic: string;
  currency: string;
}

function buildInstrumentLookup(rows: readonly InstrumentIndexEntry[]) {
  const byIsin = new Map<string, InstrumentIndexEntry>();
  const byTickerMic = new Map<string, InstrumentIndexEntry>();
  const byTicker = new Map<string, InstrumentIndexEntry>();
  const byBaseTicker = new Map<string, InstrumentIndexEntry | null>();

  for (const inst of rows) {
    if (inst.isin) {
      byIsin.set(inst.isin.trim().toUpperCase(), inst);
    }
    const tickerUpper = inst.ticker.trim().toUpperCase();
    const micUpper = inst.mic.trim().toUpperCase();
    byTickerMic.set(`${tickerUpper}::${micUpper}`, inst);
    if (!byTicker.has(tickerUpper)) {
      byTicker.set(tickerUpper, inst);
    }

    const base = tickerUpper.split(/[.-]/)[0] ?? tickerUpper;
    if (!byBaseTicker.has(base)) {
      byBaseTicker.set(base, inst);
    } else if (byBaseTicker.get(base)?.id !== inst.id) {
      // Ambiguous base ticker across exchanges
      byBaseTicker.set(base, null);
    }
  }

  return function resolveInstrument(
    candidate: Pick<ParsedLedgerCandidate, "isin" | "ticker" | "mic">,
  ): InstrumentIndexEntry | undefined {
    if (candidate.isin) {
      const match = byIsin.get(candidate.isin.trim().toUpperCase());
      if (match) return match;
    }

    const tickerUpper = candidate.ticker.trim().toUpperCase();
    if (candidate.mic) {
      const micUpper = candidate.mic.trim().toUpperCase();
      const exact = byTickerMic.get(`${tickerUpper}::${micUpper}`);
      if (exact) return exact;
    }

    const directTicker = byTicker.get(tickerUpper);
    if (directTicker) return directTicker;

    // Broker suffix fallback (e.g. XTB "AAPL.US" -> "AAPL", "BTC" -> "BTC-USD")
    const base = tickerUpper.split(".")[0] ?? tickerUpper;
    const baseDirect = byTicker.get(base);
    if (baseDirect) return baseDirect;

    const uniqueBase = byBaseTicker.get(base);
    return uniqueBase ?? undefined;
  };
}

function presetToBrokerEnum(preset: ImportPreset): "CUSTOM" | "UNIVERSAL_CSV" | "XTB" | "MBANK" {
  switch (preset) {
    case "UNIVERSAL_CSV":
      return "UNIVERSAL_CSV";
    case "XTB":
      return "XTB";
    case "MBANK":
      return "MBANK";
    case "CUSTOM_MAPPING":
      return "CUSTOM";
  }
}

export async function previewImportForUser(
  userId: string,
  upload: PreviewImportUpload,
  options?: ImportServiceOptions,
): Promise<ImportPreviewResponseDto> {
  const validated = validateImportUpload({
    filename: upload.filename,
    mimeType: upload.mimeType,
    buffer: upload.buffer,
    preset: upload.preset,
  });

  return withSpan("import.dry_run", { preset: upload.preset }, async () => {
    const parser = getBrokerParser(upload.preset);
    const parsed = await parser.parse(
      upload.buffer,
      validated.safeFilename,
      upload.customMapping,
    );

    const run = async (tx: DbTransaction): Promise<ImportPreviewResponseDto> => {
      const [allInstruments, existingTxRows] = await Promise.all([
        tx
          .select({
            id: instruments.id,
            isin: instruments.isin,
            ticker: instruments.ticker,
            mic: instruments.mic,
            currency: instruments.currency,
          })
          .from(instruments),
        tx
          .select({
            dedupHash: transactions.dedupHash,
            executedAt: transactions.executedAt,
            accountName: brokerAccounts.name,
            type: transactions.type,
            ticker: instruments.ticker,
            quantity: transactions.quantity,
            unitPrice: transactions.unitPrice,
            currency: transactions.currency,
            fee: transactions.fee,
            splitRatio: transactions.splitRatio,
          })
          .from(transactions)
          .innerJoin(brokerAccounts, eq(transactions.accountId, brokerAccounts.id))
          .innerJoin(instruments, eq(transactions.instrumentId, instruments.id))
          .where(eq(transactions.userId, userId)),
      ]);

      const resolveInstrument = buildInstrumentLookup(allInstruments);
      const existingHashes = new Set<string>();
      for (const row of existingTxRows) {
        existingHashes.add(row.dedupHash);
        existingHashes.add(
          computeCanonicalDedupHash({
            executedAt: row.executedAt,
            accountName: row.accountName,
            type: row.type,
            ticker: row.ticker,
            quantity: row.quantity,
            unitPrice: row.unitPrice,
            currency: row.currency,
            fee: row.fee,
            splitRatio: row.splitRatio,
          }),
        );
      }

      const fxMemo = new Map<
        string,
        { rateToPln: string; source: FxResolutionSource }
      >();
      const seenHashesInUpload = new Set<string>();
      const previewRows: ImportPreviewRowDto[] = [];
      const combinedErrors: ImportRowError[] = [...parsed.rowErrors];

      for (const candidate of parsed.candidates) {
        const effectiveAccountName =
          upload.overrideAccountName?.trim() || candidate.accountName;
        const effectiveCandidate: ParsedLedgerCandidate =
          effectiveAccountName !== candidate.accountName
            ? {
                ...candidate,
                accountName: effectiveAccountName,
                dedupHash: computeCanonicalDedupHash({
                  executedAt: candidate.executedAt,
                  accountName: effectiveAccountName,
                  type: candidate.type,
                  ticker: candidate.ticker,
                  quantity: candidate.quantity,
                  unitPrice: candidate.unitPrice,
                  currency: candidate.currency,
                  fee: candidate.fee,
                  splitRatio: candidate.splitRatio,
                }),
              }
            : candidate;

        const inst = resolveInstrument(effectiveCandidate);
        if (!inst) {
          const msg = `Instrument "${effectiveCandidate.ticker}" not found in global dictionary on line ${effectiveCandidate.lineNumber}`;
          combinedErrors.push({
            lineNumber: effectiveCandidate.lineNumber,
            field: "ticker",
            message: msg,
          });
          previewRows.push({
            ...effectiveCandidate,
            status: "ERROR",
            errorMessage: msg,
          });
          continue;
        }

        // Resolve FX rate to PLN
        let resolvedFxRateToPln = effectiveCandidate.fxRateToPln;
        let resolvedFxSource: FxResolutionSource | undefined =
          effectiveCandidate.fxSource;
        const normalizedCurrency = effectiveCandidate.currency.trim().toUpperCase();

        if (normalizedCurrency === "PLN") {
          resolvedFxRateToPln = "1.00000000";
          resolvedFxSource = "IDENTITY_PLN";
        } else if (resolvedFxRateToPln) {
          resolvedFxSource = resolvedFxSource ?? "MANUAL";
        } else {
          const dateYmd = effectiveCandidate.executedAt.slice(0, 10);
          const memoKey = `${normalizedCurrency}::${dateYmd}`;
          const cachedMemo = fxMemo.get(memoKey);
          if (cachedMemo) {
            resolvedFxRateToPln = cachedMemo.rateToPln;
            resolvedFxSource = cachedMemo.source;
          } else {
            try {
              const resolved = await resolveFxRateForDate(
                tx,
                normalizedCurrency,
                dateYmd,
                { fetchIfMissing: true },
              );
              resolvedFxRateToPln = resolved.rateToPln;
              resolvedFxSource = resolved.source;
              fxMemo.set(memoKey, {
                rateToPln: resolved.rateToPln,
                source: resolved.source,
              });
            } catch (err) {
              const msg =
                err instanceof AppError
                  ? err.detail
                  : `Failed to resolve ${normalizedCurrency}/PLN FX rate for ${dateYmd} on line ${effectiveCandidate.lineNumber}`;
              combinedErrors.push({
                lineNumber: effectiveCandidate.lineNumber,
                field: "fxRateToPln",
                message: msg,
              });
              previewRows.push({
                ...effectiveCandidate,
                instrumentId: inst.id,
                status: "ERROR",
                errorMessage: msg,
              });
              continue;
            }
          }
        }

        const canonicalDedupHash = computeCanonicalDedupHash({
          executedAt: effectiveCandidate.executedAt,
          accountName: effectiveCandidate.accountName,
          type: effectiveCandidate.type,
          ticker: inst.ticker,
          quantity: effectiveCandidate.quantity,
          unitPrice: effectiveCandidate.unitPrice,
          currency: normalizedCurrency,
          fee: effectiveCandidate.fee,
          splitRatio: effectiveCandidate.splitRatio,
        });

        const isDuplicate =
          existingHashes.has(canonicalDedupHash) ||
          seenHashesInUpload.has(canonicalDedupHash);
        seenHashesInUpload.add(canonicalDedupHash);

        previewRows.push({
          ...effectiveCandidate,
          dedupHash: canonicalDedupHash,
          instrumentId: inst.id,
          resolvedFxRateToPln,
          resolvedFxSource,
          status: isDuplicate ? "DUPLICATE" : "NEW",
        });
      }

      // Include parser-level malformed rows in the preview table as ERROR entries
      for (const err of parsed.rowErrors) {
        previewRows.push({
          lineNumber: err.lineNumber,
          accountName: upload.overrideAccountName?.trim() || "—",
          executedAt: "",
          type: "BUY",
          ticker: "—",
          quantity: "0",
          unitPrice: "0",
          currency: "PLN",
          fee: "0",
          dedupHash: `error-line-${err.lineNumber}`,
          status: "ERROR",
          errorMessage: err.message,
        });
      }

      previewRows.sort((a, b) => a.lineNumber - b.lineNumber);
      combinedErrors.sort((a, b) => a.lineNumber - b.lineNumber);

      const newCount = previewRows.filter((r) => r.status === "NEW").length;
      const duplicateCount = previewRows.filter((r) => r.status === "DUPLICATE").length;
      const errorCount = previewRows.filter((r) => r.status === "ERROR").length;

      return {
        preset: upload.preset,
        filename: validated.safeFilename,
        detectedHeaders: parsed.detectedHeaders,
        summary: {
          totalRows: previewRows.length,
          newCount,
          duplicateCount,
          errorCount,
        },
        rows: previewRows,
        rowErrors: combinedErrors,
      };
    };

    if (options?.executor) {
      return withTenantTransactionOn(options.executor, userId, run);
    }
    return withTenantTransaction(userId, run);
  });
}

function normalizeCommitDecimal(
  raw: string,
  pointer: string,
  mustBePositive: boolean,
): string {
  try {
    const val = d(raw);
    if (mustBePositive ? val.lte(ZERO) : val.lt(ZERO)) {
      throw validationError(`Invalid numeric value for ${pointer}`);
    }
    return formatFixed8(val);
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw validationError(`Invalid decimal format for ${pointer}`);
  }
}

export async function commitImportForUser(
  userId: string,
  rawInput: ImportCommitInput,
  options?: ImportServiceOptions,
): Promise<ImportCommitResponseDto> {
  const parsedInput = ImportCommitInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    throw validationError(
      "Invalid import commit payload.",
      parsedInput.error.issues.map((issue) => ({
        pointer: `/${issue.path.join("/")}`,
        code: "VALIDATION_ERROR",
        message: issue.message,
      })),
    );
  }

  const input = parsedInput.data;

  return withSpan("import.commit", { preset: input.preset }, async () => {
    const run = async (tx: DbTransaction): Promise<ImportCommitResponseDto> => {
      const uniqueInstrumentIds = [...new Set(input.rows.map((r) => r.instrumentId))];
      const validInstruments = await tx
        .select({ id: instruments.id, ticker: instruments.ticker })
        .from(instruments)
        .where(inArray(instruments.id, uniqueInstrumentIds));

      if (validInstruments.length !== uniqueInstrumentIds.length) {
        throw validationError("One or more referenced instruments do not exist.");
      }
      const instrumentById = new Map(validInstruments.map((i) => [i.id, i]));

      // Ensure logical broker accounts exist for all imported rows
      const accountNames = [...new Set(input.rows.map((r) => r.accountName.trim()))];
      const normalizedNames = accountNames.map((name) => name.toLowerCase());

      await tx
        .insert(brokerAccounts)
        .values(
          accountNames.map((name) => ({
            userId,
            name,
            normalizedName: name.toLowerCase(),
            brokerPreset: presetToBrokerEnum(input.preset),
            currency: "PLN",
          })),
        )
        .onConflictDoNothing({
          target: [brokerAccounts.userId, brokerAccounts.normalizedName],
        });

      const accountRows = await tx
        .select({
          id: brokerAccounts.id,
          normalizedName: brokerAccounts.normalizedName,
        })
        .from(brokerAccounts)
        .where(
          and(
            eq(brokerAccounts.userId, userId),
            inArray(brokerAccounts.normalizedName, normalizedNames),
          ),
        );

      const accountIdByNorm = new Map(
        accountRows.map((a) => [a.normalizedName, a.id]),
      );

      // Load existing user transactions joined with accounts & instruments for canonical deduplication + WAC validation
      const existingTxRows = await tx
        .select({
          id: transactions.id,
          accountId: transactions.accountId,
          accountName: brokerAccounts.name,
          instrumentId: transactions.instrumentId,
          ticker: instruments.ticker,
          type: transactions.type,
          executedAt: transactions.executedAt,
          createdAt: transactions.createdAt,
          quantity: transactions.quantity,
          unitPrice: transactions.unitPrice,
          currency: transactions.currency,
          fxRateToPln: transactions.fxRateToPln,
          fee: transactions.fee,
          splitRatio: transactions.splitRatio,
          dedupHash: transactions.dedupHash,
        })
        .from(transactions)
        .innerJoin(brokerAccounts, eq(transactions.accountId, brokerAccounts.id))
        .innerJoin(instruments, eq(transactions.instrumentId, instruments.id))
        .where(eq(transactions.userId, userId));

      const existingHashes = new Set<string>();
      for (const r of existingTxRows) {
        existingHashes.add(r.dedupHash);
        existingHashes.add(
          computeCanonicalDedupHash({
            executedAt: r.executedAt,
            accountName: r.accountName,
            type: r.type,
            ticker: r.ticker,
            quantity: r.quantity,
            unitPrice: r.unitPrice,
            currency: r.currency,
            fee: r.fee,
            splitRatio: r.splitRatio,
          }),
        );
      }
      const seenPayloadHashes = new Set<string>();

      const normalizedNewRows: Array<{
        accountId: string;
        accountName: string;
        instrumentId: string;
        type: ImportCommitInput["rows"][number]["type"];
        executedAt: Date;
        quantity: string;
        unitPrice: string;
        currency: string;
        fxRateToPln: string;
        fxSource: ImportCommitInput["rows"][number]["fxSource"];
        fee: string;
        splitRatio: string | null;
        dedupHash: string;
        notes: string | null;
      }> = [];

      for (const row of input.rows) {
        const accountId = accountIdByNorm.get(row.accountName.trim().toLowerCase());
        if (!accountId) {
          throw validationError(`Failed to resolve logical account "${row.accountName}".`);
        }

        const inst = instrumentById.get(row.instrumentId);
        if (!inst) {
          throw validationError(`Failed to resolve instrument "${row.instrumentId}".`);
        }

        const qty = normalizeCommitDecimal(
          row.quantity,
          `/rows/${row.lineNumber}/quantity`,
          row.type === "BUY" || row.type === "SELL",
        );
        const unitPrice = normalizeCommitDecimal(
          row.unitPrice,
          `/rows/${row.lineNumber}/unitPrice`,
          false,
        );
        const normalizedCurrency = row.currency.trim().toUpperCase();
        const fxRate =
          normalizedCurrency === "PLN"
            ? "1.00000000"
            : normalizeCommitDecimal(
                row.fxRateToPln,
                `/rows/${row.lineNumber}/fxRateToPln`,
                true,
              );
        const fxSource =
          normalizedCurrency === "PLN" ? "IDENTITY_PLN" : row.fxSource;
        const fee = normalizeCommitDecimal(
          row.fee || "0",
          `/rows/${row.lineNumber}/fee`,
          false,
        );
        const splitRatio =
          row.type === "SPLIT"
            ? normalizeCommitDecimal(
                row.splitRatio ?? "",
                `/rows/${row.lineNumber}/splitRatio`,
                true,
              )
            : null;

        // Always recompute canonical dedupHash server-side (ignoring client-supplied row.dedupHash)
        const serverDedupHash = computeCanonicalDedupHash({
          executedAt: row.executedAt,
          accountName: row.accountName,
          type: row.type,
          ticker: inst.ticker,
          quantity: qty,
          unitPrice,
          currency: normalizedCurrency,
          fee,
          splitRatio,
        });

        if (
          existingHashes.has(serverDedupHash) ||
          seenPayloadHashes.has(serverDedupHash)
        ) {
          continue;
        }
        seenPayloadHashes.add(serverDedupHash);

        normalizedNewRows.push({
          accountId,
          accountName: row.accountName.trim(),
          instrumentId: row.instrumentId,
          type: row.type,
          executedAt: new Date(row.executedAt),
          quantity: qty,
          unitPrice,
          currency: normalizedCurrency,
          fxRateToPln: fxRate,
          fxSource,
          fee,
          splitRatio,
          dedupHash: serverDedupHash,
          notes: row.notes ?? null,
        });
      }

      // Chronological WAC oversell check across existing + new rows (AC-9)
      if (normalizedNewRows.length > 0) {
        const timeline: LedgerTransactionInput[] = [
          ...existingTxRows.map((r) => ({
            id: r.id,
            accountId: r.accountId,
            instrumentId: r.instrumentId,
            type: r.type,
            executedAt: r.executedAt,
            createdAt: r.createdAt,
            quantity: r.quantity,
            unitPrice: r.unitPrice,
            currency: r.currency,
            fxRateToPln: r.fxRateToPln,
            fee: r.fee,
            splitRatio: r.splitRatio,
          })),
          ...normalizedNewRows.map((r, idx) => ({
            id: `import-${idx}-${r.dedupHash.slice(0, 8)}`,
            accountId: r.accountId,
            accountName: r.accountName,
            instrumentId: r.instrumentId,
            type: r.type,
            executedAt: r.executedAt,
            quantity: r.quantity,
            unitPrice: r.unitPrice,
            currency: r.currency,
            fxRateToPln: r.fxRateToPln,
            fee: r.fee,
            splitRatio: r.splitRatio,
          })),
        ];
        validateLedgerTimeline(timeline);
      }

      const [batch] = await tx
        .insert(importBatches)
        .values({
          userId,
          preset: input.preset,
          filename: input.filename,
          totalRows: input.rows.length,
          insertedRows: normalizedNewRows.length,
          duplicateRows: input.rows.length - normalizedNewRows.length,
          errorRows: 0,
        })
        .returning({ id: importBatches.id });

      let insertedRows = 0;
      if (normalizedNewRows.length > 0) {
        const inserted = await tx
          .insert(transactions)
          .values(
            normalizedNewRows.map((r) => ({
              userId,
              accountId: r.accountId,
              instrumentId: r.instrumentId,
              type: r.type,
              executedAt: r.executedAt,
              quantity: r.quantity,
              unitPrice: r.unitPrice,
              currency: r.currency,
              fxRateToPln: r.fxRateToPln,
              fxSource: r.fxSource,
              fee: r.fee,
              splitRatio: r.splitRatio,
              dedupHash: r.dedupHash,
              importBatchId: batch!.id,
              notes: r.notes,
            })),
          )
          .onConflictDoNothing({
            target: [transactions.userId, transactions.dedupHash],
          })
          .returning({ id: transactions.id });

        insertedRows = inserted.length;
        if (insertedRows !== normalizedNewRows.length) {
          await tx
            .update(importBatches)
            .set({
              insertedRows,
              duplicateRows: input.rows.length - insertedRows,
            })
            .where(
              and(eq(importBatches.id, batch!.id), eq(importBatches.userId, userId)),
            );
        }
      }

      return {
        batchId: batch!.id,
        insertedRows,
        duplicateRows: input.rows.length - insertedRows,
      };
    };

    if (options?.executor) {
      return withTenantTransactionOn(options.executor, userId, run);
    }
    return withTenantTransaction(userId, run);
  });
}
