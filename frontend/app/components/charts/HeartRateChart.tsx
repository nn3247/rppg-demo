// ============================================================
// components/charts/HeartRateChart.tsx
// 右カラム統合心拍数カード: 大きいBPM数値 + 小さめSNRバッジ + 120秒時系列SVGチャート
// ============================================================

"use client";

import React, { useRef, useState } from "react";
import type { ChartPoint } from "../../types";
import {
  clampTooltipLeftPct,
  formatElapsedMmSs,
  resolveHoverIndexByTime,
  useContainerSize,
} from "./chartUtils";

interface HeartRateChartProps {
  data: ChartPoint[];
  latestBpm: number | null;
  latestSnrDb: number | null;
  warmupRequiredSec?: number;
}

const PAD = { top: 14, right: 16, bottom: 22, left: 36 };
const Y_MIN = 45;
const Y_MAX = 150;
const Y_TICKS = [45, 80, 115, 150];

function getSnrBadgeStyle(snrDb: number | null): {
  label: string;
  classes: string;
} {
  if (snrDb === null || !Number.isFinite(snrDb) || snrDb <= -90.0) {
    return {
      label: "SNR --.- dB",
      classes: "bg-[#F7F6F2] text-[#57534E] border-[#E4E2DC]",
    };
  }
  const formatted = `SNR ${snrDb >= 0 ? "+" : ""}${snrDb.toFixed(1)} dB`;
  if (snrDb >= 3.0) {
    return {
      label: `${formatted} · 良好`,
      classes: "bg-[#F0FDFA] text-[#0F766E] border-[#99F6E4]",
    };
  }
  if (snrDb >= 0.0) {
    return {
      label: `${formatted} · 注意`,
      classes: "bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]",
    };
  }
  return {
    label: `${formatted} · 不良`,
    classes: "bg-[#FEF2F2] text-[#B91C1C] border-[#FECACA]",
  };
}

export default function HeartRateChart({
  data,
  latestBpm,
  latestSnrDb,
  warmupRequiredSec = 10,
}: HeartRateChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { width, height } = useContainerSize(containerRef, {
    width: 600,
    height: 320,
  });

  const innerW = Math.max(10, width - PAD.left - PAD.right);
  const innerH = Math.max(10, height - PAD.top - PAD.bottom);

  const xMin = data.length > 0 ? data[0].time : 0;
  const xMax =
    data.length > 1 ? data[data.length - 1].time : Math.max(xMin + 120, 120);

  const toX = (t: number) =>
    PAD.left + ((t - xMin) / Math.max(1e-6, xMax - xMin)) * innerW;
  const toY = (bpm: number) => {
    const clamped = Math.max(Y_MIN, Math.min(Y_MAX, bpm));
    return PAD.top + (1 - (clamped - Y_MIN) / (Y_MAX - Y_MIN)) * innerH;
  };

  type BpmSegment = Array<ChartPoint & { bpm: number }>;
  const segments: BpmSegment[] = [];
  let currentSeg: BpmSegment = [];
  for (const pt of data) {
    if (typeof pt.bpm === "number" && Number.isFinite(pt.bpm)) {
      currentSeg.push(pt as ChartPoint & { bpm: number });
    } else if (currentSeg.length > 0) {
      segments.push(currentSeg);
      currentSeg = [];
    }
  }
  if (currentSeg.length > 0) {
    segments.push(currentSeg);
  }

  const baselineY = PAD.top + innerH;
  const hasAnyValid = segments.length > 0;
  const lastValidPoint = hasAnyValid
    ? segments[segments.length - 1][segments[segments.length - 1].length - 1]
    : null;
  const latestIsValid =
    data.length > 0 &&
    typeof data[data.length - 1].bpm === "number" &&
    Number.isFinite(data[data.length - 1].bpm);

  const activeHoverIdx =
    hoverIdx !== null && data.length > 0
      ? Math.min(hoverIdx, data.length - 1)
      : null;
  const hoveredPoint = activeHoverIdx !== null ? data[activeHoverIdx] : null;
  const shownBpm = hoveredPoint ? hoveredPoint.bpm : latestBpm;
  const shownSnrDb = hoveredPoint ? hoveredPoint.snr_db : latestSnrDb;
  const snrBadge = getSnrBadgeStyle(shownSnrDb);

  return (
    <div className="h-full min-h-[280px] bg-[#FFFFFF] border border-[#E4E2DC] rounded-[4px] p-4 flex flex-col gap-3 overflow-hidden text-[#18181B]">
      {/* Unified Header: Title + Compact SNR Indicator + Prominent BPM Display */}
      <div className="shrink-0 flex flex-wrap items-end justify-between gap-3 border-b border-[#E4E2DC] pb-3">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline gap-2">
            <h2 className="text-[15px] font-semibold text-[#18181B]">心拍数</h2>
            <span className="text-[11px] text-[#57534E]">
              rPPG 推定値 / 直近120秒
            </span>
          </div>
          <div className="flex items-center">
            <span
              className={`inline-flex items-center px-2 py-0.5 rounded-[3px] border text-[10px] font-mono font-medium tabular-nums ${snrBadge.classes}`}
            >
              {snrBadge.label}
            </span>
          </div>
        </div>

        <div className="flex items-baseline gap-1.5" aria-live="polite">
          <span className="text-[36px] sm:text-[42px] leading-none font-bold font-mono tabular-nums tracking-tight text-[#18181B]">
            {shownBpm !== null ? shownBpm.toFixed(1) : "--.-"}
          </span>
          <span className="text-[13px] font-medium text-[#57534E]">BPM</span>
        </div>
      </div>

      {/* Inline SVG Time-Series Chart */}
      <div ref={containerRef} className="relative flex-1 min-h-[180px] w-full">
        <svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${width} ${height}`}
          className="absolute inset-0 block w-full h-full select-none touch-none"
          role="img"
          aria-label="心拍数の時系列グラフ"
          onPointerDown={(e) =>
            setHoverIdx(
              resolveHoverIndexByTime(
                e,
                width,
                PAD.left,
                innerW,
                data,
                xMin,
                xMax
              )
            )
          }
          onPointerMove={(e) =>
            setHoverIdx(
              resolveHoverIndexByTime(
                e,
                width,
                PAD.left,
                innerW,
                data,
                xMin,
                xMax
              )
            )
          }
          onPointerLeave={() => setHoverIdx(null)}
          onPointerCancel={() => setHoverIdx(null)}
        >
          {Y_TICKS.map((tick) => {
            const y = toY(tick);
            return (
              <g key={tick}>
                <line
                  x1={PAD.left}
                  y1={y}
                  x2={width - PAD.right}
                  y2={y}
                  stroke="#EFEDE7"
                />
                <text
                  x={PAD.left - 6}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-[#57534E] text-[10px] font-mono tabular-nums"
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
            const x = PAD.left + frac * innerW;
            const tVal = xMin + frac * (xMax - xMin);
            return (
              <g key={frac}>
                <line
                  x1={x}
                  y1={PAD.top}
                  x2={x}
                  y2={baselineY}
                  stroke="#EFEDE7"
                />
                <text
                  x={x}
                  y={height - 4}
                  textAnchor={
                    frac === 0 ? "start" : frac === 1 ? "end" : "middle"
                  }
                  className="fill-[#57534E] text-[10px] font-mono tabular-nums"
                >
                  {formatElapsedMmSs(tVal)}
                </text>
              </g>
            );
          })}

          {segments.map((seg, idx) => {
            const coords = seg.map((d) => ({
              x: toX(d.time),
              y: toY(d.bpm),
            }));
            const pts = coords
              .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
              .join(" ");
            return (
              <g key={idx}>
                {coords.length > 1 ? (
                  <polyline
                    fill="none"
                    stroke="#E11D48"
                    strokeWidth={1.85}
                    strokeLinejoin="round"
                    points={pts}
                  />
                ) : (
                  <circle
                    cx={coords[0].x}
                    cy={coords[0].y}
                    r={3}
                    fill="#E11D48"
                  />
                )}
              </g>
            );
          })}

          {latestIsValid && lastValidPoint && (
            <circle
              cx={toX(lastValidPoint.time)}
              cy={toY(lastValidPoint.bpm)}
              r={3.5}
              fill="#E11D48"
            />
          )}

          {hoveredPoint && (
            <g>
              <line
                x1={toX(hoveredPoint.time)}
                y1={PAD.top}
                x2={toX(hoveredPoint.time)}
                y2={baselineY}
                stroke="#78716C"
                strokeWidth={1}
                strokeDasharray="2 2"
              />
              {typeof hoveredPoint.bpm === "number" && (
                <circle
                  cx={toX(hoveredPoint.time)}
                  cy={toY(hoveredPoint.bpm)}
                  r={4}
                  fill="#E11D48"
                  stroke="#FFFFFF"
                  strokeWidth={1.5}
                />
              )}
            </g>
          )}
        </svg>

        {hoveredPoint && (
          <div
            className="pointer-events-none absolute top-1 z-20 -translate-x-1/2 rounded-[4px] border border-[#E4E2DC] bg-[#FFFFFF] px-2.5 py-1 text-[10px] font-mono tabular-nums text-[#18181B] whitespace-nowrap"
            style={{
              left: `${clampTooltipLeftPct(toX(hoveredPoint.time), width)}%`,
            }}
          >
            <span className="text-[#57534E] mr-2">
              {formatElapsedMmSs(hoveredPoint.time)}
            </span>
            <span className="text-[#18181B] font-semibold">
              {typeof hoveredPoint.bpm === "number"
                ? `${hoveredPoint.bpm.toFixed(1)} BPM`
                : "BPM 算出待機中"}
            </span>
          </div>
        )}

        {!hasAnyValid && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none px-10 text-center">
            <span className="text-[12px] text-[#57534E]">
              {data.length > 0
                ? "rPPG 信号不良 / 計測待機中..."
                : `${warmupRequiredSec.toFixed(0)}秒間のウォームアップ完了後に心拍数を表示します`}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
