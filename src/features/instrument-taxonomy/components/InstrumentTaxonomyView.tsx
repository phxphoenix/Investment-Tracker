"use client";

import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  AssetClassSchema,
  type AssetClass,
  type InstrumentDto,
} from "@/contracts/instruments";
import { AppShell, type ImpersonationBannerInfo } from "@/components/AppShell";

const ASSET_CLASSES = AssetClassSchema.options;

export function InstrumentTaxonomyView({
  initialInstruments,
  impersonation,
}: {
  initialInstruments: InstrumentDto[];
  impersonation?: {
    targetEmail: string;
    consentId: string;
    expiresAt: string;
  } | null;
}) {
  const router = useRouter();
  const [instruments, setInstruments] =
    useState<InstrumentDto[]>(initialInstruments);
  const [searchQuery, setSearchQuery] = useState("");
  const [assetClassFilter, setAssetClassFilter] = useState<string>("");
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Override & Tag Drawer State
  const [editingId, setEditingId] = useState<string | null>(null);
  const [overrideAssetClass, setOverrideAssetClass] = useState<string>("");
  const [overrideExposureRegion, setOverrideExposureRegion] = useState<string>("");
  const [newTagInput, setNewTagInput] = useState("");
  const [tagError, setTagError] = useState<string | null>(null);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const modalTriggerRef = useRef<HTMLButtonElement | null>(null);
  const tagInputRef = useRef<HTMLInputElement | null>(null);

  const editingInstrument = useMemo(
    () => instruments.find((i) => i.id === editingId) ?? null,
    [instruments, editingId],
  );

  const filteredInstruments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return instruments.filter((inst) => {
      if (assetClassFilter && inst.effectiveAssetClass !== assetClassFilter) {
        return false;
      }
      if (!q) {
        return true;
      }
      const haystacks = [
        inst.ticker,
        inst.isin ?? "",
        inst.name,
        inst.mic,
        inst.effectiveAssetClass,
        inst.effectiveExposureRegion,
        inst.exposureRegion,
        ...inst.tags.map((t) => t.name),
      ];
      return haystacks.some((h) => h.toLowerCase().includes(q));
    });
  }, [instruments, searchQuery, assetClassFilter]);

  const openDrawer = useCallback(
    (inst: InstrumentDto, triggerEl: HTMLButtonElement | null) => {
      modalTriggerRef.current = triggerEl;
      setEditingId(inst.id);
      setOverrideAssetClass(inst.assetClassOverride ?? "");
      setOverrideExposureRegion(inst.exposureRegionOverride ?? "");
      setNewTagInput("");
      setTagError(null);
      setDrawerError(null);
    },
    [],
  );

  const closeDrawer = useCallback(() => {
    setEditingId(null);
    setTagError(null);
    setDrawerError(null);
    modalTriggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!editingId) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeDrawer();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [editingId, closeDrawer]);

  const handleRefreshCatalog = useCallback(async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const response = await fetch("/api/instruments", {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      const payload = (await response.json().catch(() => null)) as
        | { instruments?: InstrumentDto[]; detail?: string }
        | null;
      if (!response.ok || !payload?.instruments) {
        setErrorMessage(
          payload?.detail ?? "Failed to reload global instrument dictionary.",
        );
        return;
      }
      setInstruments(payload.instruments);
    } catch {
      setErrorMessage("Network error while reloading instrument dictionary.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  const replaceInstrumentInState = useCallback((updated: InstrumentDto) => {
    setInstruments((prev) =>
      prev.map((item) => (item.id === updated.id ? updated : item)),
    );
  }, []);

  const handleSaveOverride = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingInstrument) return;

    setDrawerError(null);
    setErrorMessage(null);

    const trimmedRegion = overrideExposureRegion.trim();
    if (trimmedRegion.length > 80) {
      setDrawerError("Exposure region override must be at most 80 characters.");
      return;
    }

    setIsSaving(true);
    try {
      const response = await fetch(
        `/api/instruments/${encodeURIComponent(editingInstrument.id)}/override`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            assetClassOverride:
              overrideAssetClass === ""
                ? null
                : (overrideAssetClass as AssetClass),
            exposureRegionOverride:
              trimmedRegion === "" ? null : trimmedRegion,
          }),
        },
      );
      const payload = (await response.json().catch(() => null)) as
        | { instrument?: InstrumentDto; detail?: string; code?: string }
        | null;

      if (!response.ok || !payload?.instrument) {
        const msg =
          payload?.detail ??
          "422 VALIDATION_ERROR — Taxonomy override rejected.";
        setDrawerError(msg);
        setErrorMessage(msg);
        return;
      }

      replaceInstrumentInState(payload.instrument);
      setStatusMessage(
        `Saved tenant-scoped taxonomy override for ${payload.instrument.ticker}.`,
      );
      closeDrawer();
    } catch {
      setDrawerError("Network error while saving personal taxonomy override.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleResetOverride = async () => {
    if (!editingInstrument) return;
    setIsSaving(true);
    setDrawerError(null);
    try {
      const response = await fetch(
        `/api/instruments/${encodeURIComponent(editingInstrument.id)}/override`,
        { method: "DELETE" },
      );
      const payload = (await response.json().catch(() => null)) as
        | { instrument?: InstrumentDto; detail?: string }
        | null;

      if (!response.ok || !payload?.instrument) {
        setDrawerError(payload?.detail ?? "Unable to reset personal override.");
        return;
      }

      replaceInstrumentInState(payload.instrument);
      setOverrideAssetClass("");
      setOverrideExposureRegion("");
      setStatusMessage(
        `Reverted ${payload.instrument.ticker} to global defaults.`,
      );
    } catch {
      setDrawerError("Network error while resetting personal override.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleAddTag = async () => {
    if (!editingInstrument) return;
    const trimmed = newTagInput.trim();
    if (trimmed.length === 0 || trimmed.length > 50) {
      const msg =
        "Tag must be between 1 and 50 characters (HTTP 422 validation guard).";
      setTagError(msg);
      setErrorMessage(`422 VALIDATION_ERROR — ${msg}`);
      tagInputRef.current?.focus();
      return;
    }

    setTagError(null);
    setDrawerError(null);
    setErrorMessage(null);
    setIsSaving(true);

    try {
      const response = await fetch(
        `/api/instruments/${encodeURIComponent(editingInstrument.id)}/tags`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: trimmed }),
        },
      );
      const payload = (await response.json().catch(() => null)) as
        | { instrument?: InstrumentDto; detail?: string }
        | null;

      if (!response.ok || !payload?.instrument) {
        const msg =
          payload?.detail ??
          "Tag must be between 1 and 50 characters (HTTP 422 validation guard).";
        setTagError(msg);
        setErrorMessage(msg);
        tagInputRef.current?.focus();
        return;
      }

      replaceInstrumentInState(payload.instrument);
      setNewTagInput("");
      setStatusMessage(
        `Added custom tag #${trimmed} to ${payload.instrument.ticker}.`,
      );
    } catch {
      setDrawerError("Network error while adding custom tag.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleDetachTag = async (tagId: string, tagName: string) => {
    if (!editingInstrument) return;
    setIsSaving(true);
    setDrawerError(null);
    try {
      const response = await fetch(
        `/api/instruments/${encodeURIComponent(editingInstrument.id)}/tags?tagId=${encodeURIComponent(tagId)}`,
        { method: "DELETE" },
      );
      const payload = (await response.json().catch(() => null)) as
        | { instrument?: InstrumentDto; detail?: string }
        | null;

      if (!response.ok || !payload?.instrument) {
        setDrawerError(payload?.detail ?? "Failed to detach custom tag.");
        return;
      }

      replaceInstrumentInState(payload.instrument);
      setStatusMessage(
        `Removed custom tag #${tagName} from ${payload.instrument.ticker}.`,
      );
    } catch {
      setDrawerError("Network error while detaching custom tag.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleEndImpersonation = useCallback(async () => {
    try {
      await fetch("/api/admin/impersonation/stop", { method: "POST" });
    } finally {
      router.push("/admin");
      router.refresh();
    }
  }, [router]);

  const impersonationBanner: ImpersonationBannerInfo | null = useMemo(() => {
    if (!impersonation) return null;
    return {
      targetEmail: impersonation.targetEmail,
      consentId: impersonation.consentId,
      expiresAtLabel: impersonation.expiresAt.slice(0, 16).replace("T", " "),
      onEndImpersonation: () => {
        void handleEndImpersonation();
      },
    };
  }, [impersonation, handleEndImpersonation]);

  const firstInstrument = filteredInstruments[0] ?? instruments[0] ?? null;

  return (
    <AppShell
      title="Instrument Dictionary, User Overrides & Custom Tags"
      eyebrow="Vestra Ledger · Global Dictionary & Tenant-Scoped Taxonomy"
      showPrivacyToggle={false}
      impersonation={impersonationBanner}
      headerActions={
        firstInstrument ? (
          <button
            type="button"
            className="ui-btn ui-btn-primary"
            aria-haspopup="dialog"
            onClick={(e) => openDrawer(firstInstrument, e.currentTarget)}
          >
            Edit {firstInstrument.ticker} Override &amp; Tags
          </button>
        ) : undefined
      }
    >
      {/* Live Status Region */}
      {statusMessage ? (
        <div
          role="status"
          aria-live="polite"
          className="mb-4 rounded-[var(--ui-radius-md)] border border-[var(--ui-success)] bg-[var(--ui-success-bg)] px-4 py-2.5 text-sm font-semibold text-[var(--ui-success)]"
        >
          {statusMessage}
        </div>
      ) : null}

      {/* Error State Banner (AC-11) */}
      {errorMessage ? (
        <section
          className="mb-5 rounded-[var(--ui-radius-md)] border border-[var(--ui-danger)] bg-[var(--ui-danger-bg)] p-4 text-[var(--ui-danger)]"
          role="alert"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="m-0 text-base font-bold">
                Taxonomy Override or Tag Validation Alert (AC-11)
              </h2>
              <p className="mt-1 mb-0 text-sm">{errorMessage}</p>
            </div>
            <button
              type="button"
              className="ui-btn"
              onClick={() => setErrorMessage(null)}
            >
              Dismiss
            </button>
          </div>
        </section>
      ) : null}

      {/* Tenant Isolation Notice (AC-10) */}
      <div className="mb-5 rounded-[var(--ui-radius-md)] border border-[#93c5fd] bg-[var(--ui-primary-tint)] px-4 py-3 text-sm text-[#1e3a8a]">
        <strong>Strict Tenant Isolation (AC-10):</strong> Overrides (such as
        changing an instrument&apos;s asset class or exposure region) and custom
        tags (<code>#retirement</code>, <code>#core</code>) apply{" "}
        <strong>only to your portfolio</strong>. Other users still see global
        defaults.
      </div>

      {isLoading ? (
        <section
          className="ui-card"
          aria-busy="true"
          aria-label="Loading instrument dictionary"
        >
          <p className="m-0 text-sm font-semibold text-[var(--ui-text-muted)]">
            Merging global instrument dictionary with tenant-scoped overrides and
            custom tags...
          </p>
        </section>
      ) : (
        <article className="ui-card">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="m-0 text-lg font-semibold text-[var(--ui-text)]">
              Global Instrument Dictionary &amp; Your Effective Taxonomy
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="instrument-search-input" className="sr-only">
                Search instruments by ticker, ISIN or MIC
              </label>
              <input
                id="instrument-search-input"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search ticker, ISIN, MIC..."
                className="min-h-11 w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-1.5 text-base text-[var(--ui-text)] sm:w-64"
              />

              <label htmlFor="instrument-asset-filter" className="sr-only">
                Filter by asset class
              </label>
              <select
                id="instrument-asset-filter"
                value={assetClassFilter}
                onChange={(e) => setAssetClassFilter(e.target.value)}
                className="min-h-11 rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-1.5 text-base text-[var(--ui-text)]"
              >
                <option value="">All Asset Classes</option>
                {ASSET_CLASSES.map((ac) => (
                  <option key={ac} value={ac}>
                    {ac}
                  </option>
                ))}
              </select>

              <button
                type="button"
                className="ui-btn"
                onClick={() => void handleRefreshCatalog()}
              >
                Refresh
              </button>
            </div>
          </div>

          {filteredInstruments.length === 0 ? (
            <section
              className="py-10 text-center"
              aria-labelledby="empty-heading"
            >
              <h3
                id="empty-heading"
                className="mt-0 mb-2 text-xl font-bold text-[var(--ui-text)]"
              >
                No Instruments Match Search Query
              </h3>
              <p className="mx-auto mt-0 mb-5 max-w-md text-sm text-[var(--ui-text-muted)]">
                Try searching by ISIN (<code>IE00B4L5Y983</code>), ticker (
                <code>EUNL.DE</code>, <code>CDR.WA</code>), or MIC exchange code
                (<code>XETR</code>, <code>XWAR</code>).
              </p>
              <button
                type="button"
                className="ui-btn ui-btn-primary"
                onClick={() => {
                  setSearchQuery("");
                  setAssetClassFilter("");
                }}
              >
                Show All Global Instruments
              </button>
            </section>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-[var(--ui-border)] bg-[var(--ui-surface-muted)] text-xs font-semibold text-[var(--ui-text-muted)]">
                    <th scope="col" className="p-3 whitespace-nowrap">
                      Ticker / ISIN
                    </th>
                    <th scope="col" className="p-3 whitespace-nowrap">
                      Asset Class
                    </th>
                    <th scope="col" className="p-3 whitespace-nowrap">
                      MIC &amp; Listing
                    </th>
                    <th scope="col" className="p-3 whitespace-nowrap">
                      Exposure Region (Global vs. Yours)
                    </th>
                    <th scope="col" className="p-3 whitespace-nowrap">
                      Currency
                    </th>
                    <th scope="col" className="p-3 whitespace-nowrap">
                      Your Custom Tags
                    </th>
                    <th scope="col" className="p-3 whitespace-nowrap">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filteredInstruments.map((inst) => (
                    <tr
                      key={inst.id}
                      className="border-b border-[var(--ui-border)] align-top text-sm"
                    >
                      <td className="p-3">
                        <strong className="text-[var(--ui-text)]">
                          {inst.ticker}
                        </strong>
                        <span className="mt-0.5 block text-xs text-[var(--ui-text-muted)]">
                          {inst.isin ? `${inst.isin} · ` : ""}
                          {inst.name}
                        </span>
                      </td>

                      <td className="p-3">
                        {inst.assetClassOverride ? (
                          <>
                            <span className="inline-block rounded-full bg-[var(--ui-primary-tint)] px-2 py-0.5 text-xs font-bold text-[var(--ui-primary)]">
                              {inst.effectiveAssetClass} (Override)
                            </span>
                            <span className="mt-0.5 block text-xs text-[var(--ui-text-muted)]">
                              Global default: {inst.assetClass}
                            </span>
                          </>
                        ) : (
                          <span>{inst.effectiveAssetClass}</span>
                        )}
                      </td>

                      <td className="p-3 whitespace-nowrap">
                        {inst.mic} ({inst.listingCountry})
                      </td>

                      <td className="p-3">
                        {inst.exposureRegionOverride ? (
                          <>
                            <span className="inline-block rounded-full bg-[var(--ui-primary-tint)] px-2 py-0.5 text-xs font-bold text-[var(--ui-primary)]">
                              {inst.effectiveExposureRegion} (Override)
                            </span>
                            <span className="mt-0.5 block text-xs text-[var(--ui-text-muted)]">
                              Global default: {inst.exposureRegion}
                            </span>
                          </>
                        ) : (
                          <>
                            <span>{inst.exposureRegion}</span>
                            <span className="mt-0.5 block text-xs text-[var(--ui-text-muted)]">
                              Using global default
                            </span>
                          </>
                        )}
                      </td>

                      <td className="ui-tabular p-3 whitespace-nowrap">
                        {inst.currency}
                      </td>

                      <td className="p-3">
                        <div className="flex flex-wrap gap-1">
                          {inst.tags.length === 0 ? (
                            <span className="text-xs text-[var(--ui-text-muted)]">
                              None
                            </span>
                          ) : (
                            inst.tags.map((tag) => (
                              <span
                                key={tag.id}
                                className="inline-flex items-center rounded-full border border-[var(--ui-border)] bg-[var(--ui-surface-muted)] px-2 py-0.5 text-xs font-semibold text-[var(--ui-text)]"
                              >
                                #{tag.name}
                              </span>
                            ))
                          )}
                        </div>
                      </td>

                      <td className="p-3 whitespace-nowrap">
                        <button
                          type="button"
                          className="ui-btn"
                          aria-haspopup="dialog"
                          onClick={(e) => openDrawer(inst, e.currentTarget)}
                        >
                          Customize
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </article>
      )}

      {/* Override & Custom Tags Drawer Modal */}
      {editingInstrument ? (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="override-modal-title"
          aria-describedby="override-modal-desc"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeDrawer();
          }}
        >
          <div className="w-full max-w-lg rounded-[var(--ui-radius-lg)] border border-[var(--ui-border)] bg-[var(--ui-surface)] p-6 shadow-[var(--ui-shadow-lg)]">
            <div className="mb-4 flex items-start justify-between gap-3">
              <div>
                <h2
                  id="override-modal-title"
                  className="m-0 text-lg font-bold text-[var(--ui-text)]"
                >
                  Customize Taxonomy: {editingInstrument.ticker}
                </h2>
                <p
                  id="override-modal-desc"
                  className="mt-1 mb-0 text-sm text-[var(--ui-text-muted)]"
                >
                  Personal overrides for asset class, exposure region, and
                  custom user tags (max 50 chars).
                </p>
              </div>
              <button
                type="button"
                className="ui-btn"
                aria-label="Close taxonomy drawer"
                onClick={closeDrawer}
              >
                Close
              </button>
            </div>

            {drawerError ? (
              <p
                role="alert"
                className="mt-0 mb-4 rounded-[var(--ui-radius-sm)] border border-[var(--ui-danger)] bg-[var(--ui-danger-bg)] p-2.5 text-sm font-semibold text-[var(--ui-danger)]"
              >
                {drawerError}
              </p>
            ) : null}

            <form onSubmit={(e) => void handleSaveOverride(e)} noValidate>
              <div className="mb-4">
                <label
                  htmlFor="override-asset-class"
                  className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
                >
                  Asset Class Override
                </label>
                <select
                  id="override-asset-class"
                  value={overrideAssetClass}
                  onChange={(e) => setOverrideAssetClass(e.target.value)}
                  className="min-h-11 w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
                >
                  <option value="">
                    Use Global Default ({editingInstrument.assetClass})
                  </option>
                  {ASSET_CLASSES.map((ac) => (
                    <option key={ac} value={ac}>
                      {ac}
                    </option>
                  ))}
                </select>
              </div>

              <div className="mb-4">
                <label
                  htmlFor="override-exposure"
                  className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
                >
                  Exposure Region Override
                </label>
                <input
                  id="override-exposure"
                  type="text"
                  value={overrideExposureRegion}
                  onChange={(e) => setOverrideExposureRegion(e.target.value)}
                  placeholder={editingInstrument.exposureRegion}
                  className="min-h-11 w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
                />
                <p className="mt-1 mb-0 text-xs text-[var(--ui-text-muted)]">
                  Global default: <code>{editingInstrument.exposureRegion}</code>
                </p>
              </div>

              <div className="mb-4">
                <label
                  htmlFor="new-tag-input"
                  className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
                >
                  Custom User Tags (1&ndash;50 chars)
                </label>
                <div className="flex gap-2">
                  <input
                    ref={tagInputRef}
                    id="new-tag-input"
                    type="text"
                    value={newTagInput}
                    onChange={(e) => {
                      setNewTagInput(e.target.value);
                      if (tagError) setTagError(null);
                    }}
                    placeholder="e.g., dividend-growth"
                    aria-describedby="tag-error"
                    aria-invalid={Boolean(tagError)}
                    className={`min-h-11 flex-1 rounded-[var(--ui-radius-sm)] border px-3 py-2 text-base text-[var(--ui-text)] ${
                      tagError
                        ? "border-[var(--ui-danger)] bg-[#fff5f5]"
                        : "border-[var(--ui-border)] bg-[var(--ui-surface)]"
                    }`}
                  />
                  <button
                    type="button"
                    className="ui-btn"
                    disabled={isSaving}
                    onClick={() => void handleAddTag()}
                  >
                    Add Tag
                  </button>
                </div>
                {tagError ? (
                  <p
                    id="tag-error"
                    className="mt-1 mb-0 text-sm font-semibold text-[var(--ui-danger)]"
                  >
                    {tagError}
                  </p>
                ) : null}

                <div
                  className="mt-2.5 flex flex-wrap gap-1.5"
                  aria-label="Attached custom tags"
                >
                  {editingInstrument.tags.map((tag) => (
                    <span
                      key={tag.id}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--ui-border)] bg-[var(--ui-surface-muted)] px-2.5 py-1 text-xs font-semibold text-[var(--ui-text)]"
                    >
                      <span>#{tag.name}</span>
                      <button
                        type="button"
                        aria-label={`Remove tag #${tag.name}`}
                        disabled={isSaving}
                        onClick={() => void handleDetachTag(tag.id, tag.name)}
                        className="min-h-6 min-w-6 cursor-pointer border-0 bg-transparent px-1 text-sm font-bold text-[var(--ui-danger)]"
                      >
                        &times;
                      </button>
                    </span>
                  ))}
                </div>
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
                {editingInstrument.assetClassOverride ||
                editingInstrument.exposureRegionOverride ? (
                  <button
                    type="button"
                    className="ui-btn mr-auto"
                    disabled={isSaving}
                    onClick={() => void handleResetOverride()}
                  >
                    Reset Defaults
                  </button>
                ) : null}
                <button
                  type="button"
                  className="ui-btn"
                  onClick={closeDrawer}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="ui-btn ui-btn-primary"
                  disabled={isSaving}
                >
                  {isSaving ? "Saving..." : "Save Personal Override"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </AppShell>
  );
}
