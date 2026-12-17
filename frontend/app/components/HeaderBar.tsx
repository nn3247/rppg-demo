// ============================================================
// components/HeaderBar.tsx
// コンパクトヘッダー（ステータス・顔トラッキング・経過時間）
// ============================================================

"use client";

import React from "react";
import type { SessionPhase } from "../types";
import { formatElapsedMmSs } from "./charts/chartUtils";

interface HeaderBarProps {
  phase: SessionPhase;
  isCameraPaused: boolean;
  pauseRemainingSec: number;
  isFaceDetected: boolean;
  validFrameRatio: number | null;
  elapsedSec: number;
}

type BadgeTone = "idle" | "active" | "warn" | "error";

const BADGE_TONE_CLASSES: Record<BadgeTone, string> = {
  idle: "bg-[#F1F5F9] text-[#475569]",
  active: "bg-[#ECFDF5] text-[#047857]",
  warn: "bg-[#FFFBEB] text-[#B45309]",
  error: "bg-[#FFF1F2] text-[#BE123C]",
};

const PHASE_LABELS: Record<
  SessionPhase,
  { text: string; tone: BadgeTone; dotColor: string; pulse?: boolean }
> = {
  idle: {
    text: "待機",
    tone: "idle",
    dotColor: "bg-[#94A3B8]",
  },
  connecting: {
    text: "接続中",
    tone: "active",
    dotColor: "bg-[#059669]",
    pulse: true,
  },
  warmup: {
    text: "ウォームアップ中",
    tone: "warn",
    dotColor: "bg-[#D97706]",
    pulse: true,
  },
  measuring: {
    text: "計測中 / 接続済み",
    tone: "active",
    dotColor: "bg-[#059669]",
  },
  paused: {
    text: "停止中（再開可）",
    tone: "warn",
    dotColor: "bg-[#D97706]",
  },
  error: {
    text: "エラー",
    tone: "error",
    dotColor: "bg-[#E11D48]",
  },
};

export default function HeaderBar({
  phase,
  isCameraPaused,
  pauseRemainingSec,
  isFaceDetected,
  validFrameRatio,
  elapsedSec,
}: HeaderBarProps) {
  const badge = PHASE_LABELS[phase];
  const isStreaming = phase === "warmup" || phase === "measuring";

  const faceStatusLabel = isCameraPaused
    ? "一時停止"
    : !isStreaming
      ? "待機"
      : isFaceDetected
        ? "安定"
        : "未検出";
  const faceTone: BadgeTone = isCameraPaused
    ? "warn"
    : !isStreaming
      ? "idle"
      : isFaceDetected
        ? "active"
        : "error";

  return (
    <header className="shrink-0 w-full bg-[#FFFFFF] border-b border-[#E2E8F0] px-3 sm:px-4 py-2 z-40 text-[#0F172A]">
      <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-2.5">
        {/* Left: Brand Title & Session Status Badge */}
        <div className="flex items-center gap-2.5">
          <h1 className="text-[14px] sm:text-[15px] font-bold tracking-tight text-[#0F172A] whitespace-nowrap">
            rPPG 心拍数リアルタイムデモ
          </h1>

          <span
            className={`px-2 py-0.5 rounded-[6px] text-[11px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${BADGE_TONE_CLASSES[badge.tone]}`}
            aria-live="polite"
          >
            <span
              className={`w-[6px] h-[6px] rounded-full ${badge.dotColor} ${
                badge.pulse ? "animate-pulse" : ""
              }`}
            />
            {badge.text}
          </span>
        </div>

        {/* Right: Face Tracking Status & Elapsed Time */}
        <div
          className="flex flex-wrap items-center gap-1.5 text-[11px]"
          aria-label="計測ステータス"
        >
          <span
            className={`hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] font-medium whitespace-nowrap ${BADGE_TONE_CLASSES[faceTone]}`}
          >
            <span>顔トラッキング: {faceStatusLabel}</span>
            {validFrameRatio !== null && (
              <span className="text-[10px] font-mono tabular-nums opacity-80">
                ({(validFrameRatio * 100).toFixed(0)}%)
              </span>
            )}
          </span>

          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[6px] bg-[#F1F5F9] text-[#475569] font-medium whitespace-nowrap">
            <span>経過</span>
            <span className="font-semibold font-mono tabular-nums text-[#0F172A]">
              {formatElapsedMmSs(elapsedSec)}
            </span>
            {isCameraPaused && (
              <span className="text-[10px] text-[#B45309] font-mono tabular-nums">
                (残り {formatElapsedMmSs(pauseRemainingSec)})
              </span>
            )}
          </span>
        </div>
      </div>
    </header>
  );
}
