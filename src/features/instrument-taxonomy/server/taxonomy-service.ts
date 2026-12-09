import { and, asc, eq } from "drizzle-orm";
import type { z } from "zod";
import type {
  AssetClass,
  InstrumentDto,
  ListInstrumentsQuerySchema,
  OverrideInstrumentInput,
  UserTagDto,
} from "@/contracts/instruments";
import { getDb, type AppDatabase } from "@/db/client";
import { withTenantTransactionOn, type DbTransaction } from "@/db/rls";
import {
  instruments,
  instrumentTags,
  marketPrices,
  userInstrumentOverrides,
  userTags,
} from "@/db/schema";
import { notFoundError } from "@/lib/errors";

export type ListInstrumentsQuery = z.infer<typeof ListInstrumentsQuerySchema>;

export interface GlobalInstrumentRecord {
  id: string;
  isin: string | null;
  ticker: string;
  mic: string;
  name: string;
  assetClass: AssetClass;
  listingCountry: string;
  exposureRegion: string;
  currency: string;
  isActive: boolean;
}

export interface CachedPriceRecord {
  price: string;
  currency: string;
  fetchedAt: Date;
  status: "FRESH" | "ERROR";
}

export interface InstrumentOverrideRecord {
  assetClassOverride: AssetClass | null;
  exposureRegionOverride: string | null;
}

export interface MergeInstrumentDictionaryInput {
  instruments: readonly GlobalInstrumentRecord[];
  pricesByInstrumentId: ReadonlyMap<string, CachedPriceRecord>;
  overridesByInstrumentId: ReadonlyMap<string, InstrumentOverrideRecord>;
  tagsByInstrumentId: ReadonlyMap<string, readonly UserTagDto[]>;
  query?: ListInstrumentsQuery;
}

function matchesInstrumentQuery(
  dto: InstrumentDto,
  query?: ListInstrumentsQuery,
): boolean {
  if (!query) {
    return true;
  }
  if (query.assetClass && dto.effectiveAssetClass !== query.assetClass) {
    return false;
  }
  if (query.mic && dto.mic.toUpperCase() !== query.mic.trim().toUpperCase()) {
    return false;
  }
  if (
    query.currency &&
    dto.currency.toUpperCase() !== query.currency.trim().toUpperCase()
  ) {
    return false;
  }
  if (query.q && query.q.trim().length > 0) {
    const needle = query.q.trim().toLowerCase();
    const haystacks = [
      dto.ticker,
      dto.isin ?? "",
      dto.name,
      dto.mic,
      dto.effectiveAssetClass,
      dto.effectiveExposureRegion,
      dto.exposureRegion,
      ...dto.tags.map((t) => t.name),
    ];
    const matched = haystacks.some((item) => item.toLowerCase().includes(needle));
    if (!matched) {
      return false;
    }
  }
  return true;
}

/**
 * Pure merger projecting the global instrument dictionary with a tenant's
 * personal overrides, custom tags, and latest cached market prices.
 */
export function mergeInstrumentDictionary(
  input: MergeInstrumentDictionaryInput,
): InstrumentDto[] {
  const merged: InstrumentDto[] = [];

  for (const inst of input.instruments) {
    const override = input.overridesByInstrumentId.get(inst.id);
    const price = input.pricesByInstrumentId.get(inst.id);
    const rawTags = input.tagsByInstrumentId.get(inst.id) ?? [];
    const sortedTags = [...rawTags].sort((a, b) => a.name.localeCompare(b.name));

    const dto: InstrumentDto = {
      id: inst.id,
      isin: inst.isin,
      ticker: inst.ticker,
      mic: inst.mic,
      name: inst.name,
      assetClass: inst.assetClass,
      listingCountry: inst.listingCountry,
      exposureRegion: inst.exposureRegion,
      currency: inst.currency,
      isActive: inst.isActive,
      assetClassOverride: override?.assetClassOverride ?? null,
      exposureRegionOverride: override?.exposureRegionOverride ?? null,
      effectiveAssetClass: override?.assetClassOverride ?? inst.assetClass,
      effectiveExposureRegion:
        override?.exposureRegionOverride ?? inst.exposureRegion,
      tags: sortedTags,
      cachedPrice: price ? price.price : null,
      priceCurrency: price ? price.currency : null,
      priceFetchedAt: price ? price.fetchedAt.toISOString() : null,
      priceStatus: price ? price.status : null,
    };

    if (matchesInstrumentQuery(dto, input.query)) {
      merged.push(dto);
    }
  }

  return merged;
}

async function loadSingleInstrumentDtoInTx(
  tx: DbTransaction,
  userId: string,
  instrumentId: string,
): Promise<InstrumentDto> {
  const [instRow] = await tx
    .select()
    .from(instruments)
    .where(eq(instruments.id, instrumentId))
    .limit(1);

  if (!instRow) {
    throw notFoundError("Instrument not found.");
  }

  const [priceRows, overrideRows, tagRows] = await Promise.all([
    tx
      .select({
        price: marketPrices.price,
        currency: marketPrices.currency,
        fetchedAt: marketPrices.fetchedAt,
        status: marketPrices.status,
      })
      .from(marketPrices)
      .where(eq(marketPrices.instrumentId, instrumentId))
      .limit(1),
    tx
      .select({
        assetClassOverride: userInstrumentOverrides.assetClassOverride,
        exposureRegionOverride: userInstrumentOverrides.exposureRegionOverride,
      })
      .from(userInstrumentOverrides)
      .where(
        and(
          eq(userInstrumentOverrides.userId, userId),
          eq(userInstrumentOverrides.instrumentId, instrumentId),
        ),
      )
      .limit(1),
    tx
      .select({
        id: userTags.id,
        name: userTags.name,
      })
      .from(instrumentTags)
      .innerJoin(userTags, eq(instrumentTags.tagId, userTags.id))
      .where(
        and(
          eq(instrumentTags.userId, userId),
          eq(instrumentTags.instrumentId, instrumentId),
        ),
      ),
  ]);

  const pricesMap = new Map<string, CachedPriceRecord>();
  if (priceRows[0]) {
    pricesMap.set(instrumentId, priceRows[0]);
  }
  const overridesMap = new Map<string, InstrumentOverrideRecord>();
  if (overrideRows[0]) {
    overridesMap.set(instrumentId, overrideRows[0]);
  }
  const tagsMap = new Map<string, UserTagDto[]>();
  tagsMap.set(instrumentId, tagRows);

  const [dto] = mergeInstrumentDictionary({
    instruments: [instRow],
    pricesByInstrumentId: pricesMap,
    overridesByInstrumentId: overridesMap,
    tagsByInstrumentId: tagsMap,
  });

  if (!dto) {
    throw notFoundError("Instrument not found.");
  }
  return dto;
}

/**
 * Lists active global instruments merged with the tenant's overrides and custom tags
 * inside a fail-closed PostgreSQL RLS transaction.
 */
export async function listInstrumentsForUser(
  userId: string,
  query?: ListInstrumentsQuery,
  executor?: AppDatabase,
): Promise<InstrumentDto[]> {
  const db = executor ?? getDb();
  return withTenantTransactionOn(db, userId, async (tx) => {
    const [instRows, priceRows, overrideRows, tagRows] = await Promise.all([
      tx
        .select()
        .from(instruments)
        .where(eq(instruments.isActive, true))
        .orderBy(asc(instruments.ticker), asc(instruments.mic)),
      tx
        .select({
          instrumentId: marketPrices.instrumentId,
          price: marketPrices.price,
          currency: marketPrices.currency,
          fetchedAt: marketPrices.fetchedAt,
          status: marketPrices.status,
        })
        .from(marketPrices),
      tx
        .select({
          instrumentId: userInstrumentOverrides.instrumentId,
          assetClassOverride: userInstrumentOverrides.assetClassOverride,
          exposureRegionOverride: userInstrumentOverrides.exposureRegionOverride,
        })
        .from(userInstrumentOverrides)
        .where(eq(userInstrumentOverrides.userId, userId)),
      tx
        .select({
          instrumentId: instrumentTags.instrumentId,
          id: userTags.id,
          name: userTags.name,
        })
        .from(instrumentTags)
        .innerJoin(userTags, eq(instrumentTags.tagId, userTags.id))
        .where(eq(instrumentTags.userId, userId)),
    ]);

    const pricesMap = new Map<string, CachedPriceRecord>();
    for (const row of priceRows) {
      pricesMap.set(row.instrumentId, {
        price: row.price,
        currency: row.currency,
        fetchedAt: row.fetchedAt,
        status: row.status,
      });
    }

    const overridesMap = new Map<string, InstrumentOverrideRecord>();
    for (const row of overrideRows) {
      overridesMap.set(row.instrumentId, {
        assetClassOverride: row.assetClassOverride,
        exposureRegionOverride: row.exposureRegionOverride,
      });
    }

    const tagsMap = new Map<string, UserTagDto[]>();
    for (const row of tagRows) {
      const list = tagsMap.get(row.instrumentId) ?? [];
      list.push({ id: row.id, name: row.name });
      tagsMap.set(row.instrumentId, list);
    }

    return mergeInstrumentDictionary({
      instruments: instRows,
      pricesByInstrumentId: pricesMap,
      overridesByInstrumentId: overridesMap,
      tagsByInstrumentId: tagsMap,
      query,
    });
  });
}

/**
 * Sets or clears a tenant's personal asset class and exposure region override
 * for a specific global instrument.
 */
export async function upsertInstrumentOverride(
  userId: string,
  instrumentId: string,
  input: OverrideInstrumentInput,
  executor?: AppDatabase,
): Promise<InstrumentDto> {
  const db = executor ?? getDb();
  return withTenantTransactionOn(db, userId, async (tx) => {
    const [exists] = await tx
      .select({ id: instruments.id })
      .from(instruments)
      .where(eq(instruments.id, instrumentId))
      .limit(1);

    if (!exists) {
      throw notFoundError("Instrument not found.");
    }

    const assetClassOverride = input.assetClassOverride ?? null;
    const exposureRegionOverride = input.exposureRegionOverride?.trim() || null;

    if (assetClassOverride === null && exposureRegionOverride === null) {
      await tx
        .delete(userInstrumentOverrides)
        .where(
          and(
            eq(userInstrumentOverrides.userId, userId),
            eq(userInstrumentOverrides.instrumentId, instrumentId),
          ),
        );
    } else {
      await tx
        .insert(userInstrumentOverrides)
        .values({
          userId,
          instrumentId,
          assetClassOverride,
          exposureRegionOverride,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [
            userInstrumentOverrides.userId,
            userInstrumentOverrides.instrumentId,
          ],
          set: {
            assetClassOverride,
            exposureRegionOverride,
            updatedAt: new Date(),
          },
        });
    }

    return loadSingleInstrumentDtoInTx(tx, userId, instrumentId);
  });
}

/**
 * Removes all personal taxonomy overrides for an instrument, reverting to global defaults.
 */
export async function deleteInstrumentOverride(
  userId: string,
  instrumentId: string,
  executor?: AppDatabase,
): Promise<InstrumentDto> {
  const db = executor ?? getDb();
  return withTenantTransactionOn(db, userId, async (tx) => {
    const [exists] = await tx
      .select({ id: instruments.id })
      .from(instruments)
      .where(eq(instruments.id, instrumentId))
      .limit(1);

    if (!exists) {
      throw notFoundError("Instrument not found.");
    }

    await tx
      .delete(userInstrumentOverrides)
      .where(
        and(
          eq(userInstrumentOverrides.userId, userId),
          eq(userInstrumentOverrides.instrumentId, instrumentId),
        ),
      );

    return loadSingleInstrumentDtoInTx(tx, userId, instrumentId);
  });
}

/**
 * Attaches a tenant-scoped custom tag (1-50 chars) to an instrument,
 * creating the tag record idempotently if needed.
 */
export async function attachInstrumentTag(
  userId: string,
  instrumentId: string,
  tagName: string,
  executor?: AppDatabase,
): Promise<{ tag: UserTagDto; instrument: InstrumentDto }> {
  const db = executor ?? getDb();
  return withTenantTransactionOn(db, userId, async (tx) => {
    const [exists] = await tx
      .select({ id: instruments.id })
      .from(instruments)
      .where(eq(instruments.id, instrumentId))
      .limit(1);

    if (!exists) {
      throw notFoundError("Instrument not found.");
    }

    const trimmed = tagName.trim();
    const normalizedName = trimmed.toLowerCase();

    await tx
      .insert(userTags)
      .values({
        userId,
        name: trimmed,
        normalizedName,
      })
      .onConflictDoNothing({
        target: [userTags.userId, userTags.normalizedName],
      });

    const [tagRow] = await tx
      .select({
        id: userTags.id,
        name: userTags.name,
      })
      .from(userTags)
      .where(
        and(
          eq(userTags.userId, userId),
          eq(userTags.normalizedName, normalizedName),
        ),
      )
      .limit(1);

    if (!tagRow) {
      throw new Error("Failed to resolve user tag record.");
    }

    await tx
      .insert(instrumentTags)
      .values({
        userId,
        instrumentId,
        tagId: tagRow.id,
      })
      .onConflictDoNothing({
        target: [
          instrumentTags.userId,
          instrumentTags.instrumentId,
          instrumentTags.tagId,
        ],
      });

    const instrument = await loadSingleInstrumentDtoInTx(tx, userId, instrumentId);
    return { tag: tagRow, instrument };
  });
}

/**
 * Detaches a tenant-scoped custom tag from an instrument by tagId or tag name.
 */
export async function detachInstrumentTag(
  userId: string,
  instrumentId: string,
  identifier: { tagId?: string; name?: string },
  executor?: AppDatabase,
): Promise<{ tagId: string | null; instrument: InstrumentDto }> {
  const db = executor ?? getDb();
  return withTenantTransactionOn(db, userId, async (tx) => {
    const [exists] = await tx
      .select({ id: instruments.id })
      .from(instruments)
      .where(eq(instruments.id, instrumentId))
      .limit(1);

    if (!exists) {
      throw notFoundError("Instrument not found.");
    }

    let resolvedTagId = identifier.tagId ?? null;
    if (!resolvedTagId && identifier.name) {
      const normalized = identifier.name.trim().toLowerCase();
      const [found] = await tx
        .select({ id: userTags.id })
        .from(userTags)
        .where(
          and(
            eq(userTags.userId, userId),
            eq(userTags.normalizedName, normalized),
          ),
        )
        .limit(1);
      resolvedTagId = found?.id ?? null;
    }

    if (resolvedTagId) {
      await tx
        .delete(instrumentTags)
        .where(
          and(
            eq(instrumentTags.userId, userId),
            eq(instrumentTags.instrumentId, instrumentId),
            eq(instrumentTags.tagId, resolvedTagId),
          ),
        );
    }

    const instrument = await loadSingleInstrumentDtoInTx(tx, userId, instrumentId);
    return { tagId: resolvedTagId, instrument };
  });
}
