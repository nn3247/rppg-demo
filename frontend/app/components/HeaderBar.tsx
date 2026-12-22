// ============================================================
// components/HeaderBar.tsx
// コンパクトヘッダー（ステータス・顔トラッキング・経過時間）
// ============================================================

"use client";

import React from "react";
import type { ConnectingStage } from "../hooks/useRppgSession";
import type { SessionPhase } from "../types";
import { formatElapsedMmSs } from "./charts/chartUtils";

interface HeaderBarProps {
  phase: SessionPhase;
  connectingStage?: ConnectingStage;
  isCameraPaused: boolean;
  pauseRemainingSec: number;
  isFaceDetected: boolean;
  validFrameRatio: number | null;
  elapsedSec: number;
}

const PHASE_INDICATOR: Record<
  SessionPhase,
  { text: string; dotClass: string; textClass: string; pulse?: boolean }
> = {
  idle: {
    text: "待機中",
    dotClass: "bg-[#78716C]",
    textClass: "text-[#44403C]",
  },
  connecting: {
    text: "接続中",
    dotClass: "bg-[#0F766E]",
    textClass: "text-[#18181B]",
    pulse: true,
  },
  warmup: {
    text: "準備中",
    dotClass: "bg-[#0F766E]",
    textClass: "text-[#18181B]",
    pulse: true,
  },
  measuring: {
    text: "計測中",
    dotClass: "bg-[#0F766E]",
    textClass: "text-[#18181B]",
  },
  paused: {
    text: "一時停止",
    dotClass: "bg-[#78716C]",
    textClass: "text-[#44403C]",
  },
  error: {
    text: "エラー",
    dotClass: "bg-[#B91C1C]",
    textClass: "text-[#B91C1C]",
  },
};

export default function HeaderBar({
  phase,
  connectingStage = null,
  isCameraPaused,
  pauseRemainingSec,
  isFaceDetected,
  validFrameRatio,
  elapsedSec,
}: HeaderBarProps) {
  const baseIndicator = PHASE_INDICATOR[phase];
  const indicator =
    phase === "connecting" && connectingStage === "camera"
      ? { ...baseIndicator, text: "カメラ起動中" }
      : baseIndicator;
  const isStreaming = phase === "warmup" || phase === "measuring";
  const isMeasuring = phase === "measuring";
  const isFaceMissing = isStreaming && !isCameraPaused && !isFaceDetected;

  const faceValue = isCameraPaused
    ? "停止"
    : !isStreaming
      ? "待機"
      : isFaceDetected
        ? validFrameRatio !== null && isMeasuring
          ? `${(validFrameRatio * 100).toFixed(0)}%`
          : "安定"
        : "未検出";
  const faceValueClass = isFaceMissing
    ? "text-[#B91C1C]"
    : isStreaming && isFaceDetected
      ? "text-[#18181B]"
      : "text-[#57534E]";

  return (
    <header className="shrink-0 w-full bg-[#FFFFFF] border-b border-[#E4E2DC] px-3 sm:px-5 py-2 z-40 text-[#18181B]">
      <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-2 sm:gap-3">
        {/* Left: Brand Title & Real State Indicator */}
        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3.5">
          <h1 className="font-display text-[15px] sm:text-[17px] font-bold tracking-tight text-[#18181B] whitespace-nowrap">
            rPPG 心拍数リアルタイムデモ
          </h1>

          <span
            className="inline-flex items-center gap-1.5 whitespace-nowrap"
            aria-live="polite"
          >
            <span
              className={`w-[6px] h-[6px] rounded-full ${indicator.dotClass} ${
                indicator.pulse ? "animate-pulse" : ""
              }`}
              aria-hidden="true"
            />
            <span className={`text-xs font-medium ${indicator.textClass}`}>
              {indicator.text}
            </span>
          </span>
        </div>

        {/* Right: Hairline Metrics Bar (phase5 instrument style) */}
        <div
          className="inline-flex items-center border border-[#E4E2DC] rounded-[4px] bg-[#FFFFFF] divide-x divide-[#E4E2DC]"
          aria-label="計測ステータス"
        >
          <div className="inline-flex px-2 sm:px-2.5 py-1 items-baseline gap-1.5 whitespace-nowrap">
            <span className="text-[11px] text-[#57534E]">顔検出</span>
            <span
              className={`text-xs font-medium tabular-nums ${faceValueClass}`}
            >
              {faceValue}
            </span>
          </div>

          <div className="px-2 sm:px-2.5 py-1 inline-flex items-baseline gap-1.5 whitespace-nowrap">
            <span className="text-[11px] text-[#57534E]">経過</span>
            <span className="text-xs font-medium font-mono tabular-nums text-[#18181B]">
              {formatElapsedMmSs(elapsedSec)}
            </span>
            {isCameraPaused && (
              <span className="text-[11px] font-mono tabular-nums text-[#92400E] ml-1">
                残り {formatElapsedMmSs(pauseRemainingSec)}
              </span>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
