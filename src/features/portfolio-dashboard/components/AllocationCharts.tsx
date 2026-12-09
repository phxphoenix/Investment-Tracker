"use client";

import type { AllocationBucketDto } from "@/contracts/portfolio";
import { ZERO, d } from "@/lib/decimal";

const CHART_PALETTE = [
  "#1d4ed8",
  "#0f766e",
  "#b45309",
  "#6d28d9",
  "#0369a1",
  "#475569",
] as const;

const DONUT_RADIUS = 52;
const DONUT_CIRCUMFERENCE = d("326.7256");

interface DonutSegment {
  bucket: AllocationBucketDto;
  color: string;
  dashLength: string;
  dashOffset: string;
}

function buildDonutSegments(buckets: readonly AllocationBucketDto[]): DonutSegment[] {
  let cumulativeOffset = ZERO;
  return buckets.map((bucket, index) => {
    const color = CHART_PALETTE[index % CHART_PALETTE.length]!;
    const fraction = d(bucket.weightPct).div("100");
    const length = DONUT_CIRCUMFERENCE.times(fraction);
    const segment: DonutSegment = {
      bucket,
      color,
      dashLength: length.toFixed(2),
      dashOffset: cumulativeOffset.neg().toFixed(2),
    };
    cumulativeOffset = cumulativeOffset.plus(length);
    return segment;
  });
}

export function AssetAllocationDonutCard({
  buckets,
  holdingsCount,
  activeAssetClass,
  onToggleAssetClass,
}: {
  buckets: readonly AllocationBucketDto[];
  holdingsCount: number;
  activeAssetClass?: string;
  onToggleAssetClass: (assetClass: string) => void;
}) {
  const segments = buildDonutSegments(buckets);
  const ariaSummary =
    buckets.length > 0
      ? `Asset Class Allocation: ${buckets.map((b) => `${b.label} ${b.weightPct}%`).join(", ")}`
      : "Asset Class Allocation: No valued open positions";

  return (
    <article className="ui-card">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 text-lg font-semibold text-[var(--ui-text)]">
          Allocation by Asset Class
        </h3>
        <span className="text-xs font-medium text-[var(--ui-text-muted)]">
          Click slice to filter
        </span>
      </div>

      {buckets.length === 0 ? (
        <p className="m-0 text-sm text-[var(--ui-text-muted)]">
          No valued positions match the current filter criteria.
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-5">
          <svg
            width="150"
            height="150"
            viewBox="0 0 150 150"
            role="img"
            aria-label={ariaSummary}
            className="shrink-0"
          >
            <circle
              cx="75"
              cy="75"
              r={DONUT_RADIUS}
              fill="none"
              stroke="#e2e8f0"
              strokeWidth="22"
            />
            {segments.map((seg) => (
              <circle
                key={seg.bucket.key}
                cx="75"
                cy="75"
                r={DONUT_RADIUS}
                fill="none"
                stroke={seg.color}
                strokeWidth="22"
                strokeDasharray={`${seg.dashLength} ${DONUT_CIRCUMFERENCE.toFixed(2)}`}
                strokeDashoffset={seg.dashOffset}
                transform="rotate(-90 75 75)"
                className="cursor-pointer"
                onClick={() => onToggleAssetClass(seg.bucket.key)}
              />
            ))}
            <text
              x="75"
              y="72"
              textAnchor="middle"
              fontSize="13"
              fontWeight="700"
              fill="#0f172a"
            >
              100%
            </text>
            <text
              x="75"
              y="88"
              textAnchor="middle"
              fontSize="11"
              fill="#475569"
            >
              {holdingsCount} {holdingsCount === 1 ? "Position" : "Positions"}
            </text>
          </svg>

          <ul className="m-0 flex min-w-[11rem] flex-1 list-none flex-col gap-2 p-0">
            {segments.map((seg) => {
              const isPressed = activeAssetClass === seg.bucket.key;
              return (
                <li key={seg.bucket.key}>
                  <button
                    type="button"
                    aria-pressed={isPressed}
                    onClick={() => onToggleAssetClass(seg.bucket.key)}
                    className={`flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--ui-radius-sm)] border px-2.5 py-1.5 text-sm font-semibold text-[var(--ui-text)] ${
                      isPressed
                        ? "border-[var(--ui-primary)] bg-[var(--ui-primary-tint)]"
                        : "border-[var(--ui-border)] bg-[var(--ui-surface)]"
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                        <circle cx="6" cy="6" r="6" fill={seg.color} />
                      </svg>
                      <span>{seg.bucket.label}</span>
                    </span>
                    <span className="ui-tabular" data-percentage="true">
                      {seg.bucket.weightPct}%
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </article>
  );
}

export function ExposureRegionBarCard({
  buckets,
  activeExposureRegion,
  onToggleExposureRegion,
}: {
  buckets: readonly AllocationBucketDto[];
  activeExposureRegion?: string;
  onToggleExposureRegion: (region: string) => void;
}) {
  return (
    <article className="ui-card">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 text-lg font-semibold text-[var(--ui-text)]">
          Allocation by Exposure Region
        </h3>
        <span className="text-xs font-medium text-[var(--ui-text-muted)]">
          User overrides applied
        </span>
      </div>

      {buckets.length === 0 ? (
        <p className="m-0 text-sm text-[var(--ui-text-muted)]">
          No regional exposure buckets available.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {buckets.map((bucket, index) => {
            const color = CHART_PALETTE[index % CHART_PALETTE.length]!;
            const isPressed = activeExposureRegion === bucket.key;
            const widthVal = d(bucket.weightPct).toFixed(2);
            return (
              <button
                key={bucket.key}
                type="button"
                aria-pressed={isPressed}
                onClick={() => onToggleExposureRegion(bucket.key)}
                className={`block min-h-11 w-full cursor-pointer rounded-[var(--ui-radius-sm)] border p-2 text-left ${
                  isPressed
                    ? "border-[var(--ui-primary)] bg-[var(--ui-primary-tint)]"
                    : "border-transparent bg-transparent hover:bg-[var(--ui-surface-muted)]"
                }`}
              >
                <div className="mb-1 flex justify-between gap-2 text-sm font-semibold text-[var(--ui-text)]">
                  <span>{bucket.label}</span>
                  <span className="ui-tabular" data-percentage="true">
                    {bucket.weightPct}%
                  </span>
                </div>
                <svg
                  width="100%"
                  height="12"
                  viewBox="0 0 100 12"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <rect width="100" height="12" rx="4" fill="#f1f5f9" />
                  <rect width={widthVal} height="12" rx="4" fill={color} />
                </svg>
              </button>
            );
          })}
        </div>
      )}
    </article>
  );
}
