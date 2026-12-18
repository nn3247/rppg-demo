// ============================================================
// components/CameraPreview.tsx
// 左カラム: ビューポート適応カメラ映像・10sウォームアップ進捗・操作バー(開始/停止/再開)
// ============================================================

"use client";

import React from "react";
import type { SessionPhase } from "../types";
import { formatElapsedMmSs } from "./charts/chartUtils";

interface CameraPreviewProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  phase: SessionPhase;
  isModelReady: boolean;
  isCameraPaused: boolean;
  pauseRemainingSec: number;
  isFaceDetected: boolean;
  warmupElapsedSec: number;
  warmupRequiredSec: number;
  cameraError: string | null;
  serverWarning: string | null;
  errorMessage: string | null;
  onStartFresh: () => void;
  onPauseStop: () => void;
  onResume: () => void;
}

export default function CameraPreview({
  videoRef,
  canvasRef,
  phase,
  isModelReady,
  isCameraPaused,
  pauseRemainingSec,
  isFaceDetected,
  warmupElapsedSec,
  warmupRequiredSec,
  cameraError,
  serverWarning,
  errorMessage,
  onStartFresh,
  onPauseStop,
  onResume,
}: CameraPreviewProps) {
  const isRunning =
    phase === "connecting" || phase === "warmup" || phase === "measuring";
  const isPaused = phase === "paused";
  const isStreaming = phase === "warmup" || phase === "measuring";
  const warmupPct = Math.min(
    100,
    Math.max(0, (warmupElapsedSec / Math.max(1, warmupRequiredSec)) * 100)
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2 text-[#0F172A]">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[13px] font-semibold text-[#0F172A]">
          カメラ映像（リアルタイム計測）
        </h2>

        {/* Compact 2-stage indicator */}
        <div className="hidden sm:flex items-center gap-1.5 text-[10px]">
          <span
            className={`font-medium ${
              phase === "warmup"
                ? "text-[#D97706] font-semibold"
                : phase === "measuring"
                  ? "text-[#475569]"
                  : "text-[#94A3B8]"
            }`}
          >
            0〜10s ウォームアップ
          </span>
          <span className="text-[#CBD5E1]">→</span>
          <span
            className={`font-medium ${
              phase === "measuring"
                ? "text-[#047857] font-semibold"
                : "text-[#94A3B8]"
            }`}
          >
            10s〜 1秒ごと更新
          </span>
        </div>
      </div>

      {/* Preview frame + integrated bottom control bar */}
      <div className="flex-1 min-h-0 rounded-[8px] overflow-hidden border border-[#E2E8F0] bg-[#FFFFFF] flex flex-col">
        <div
          className={`relative flex-1 min-h-[220px] aspect-video lg:aspect-auto w-full overflow-hidden ${
            isRunning ? "bg-[#0F172A]" : "bg-[#F1F5F9]"
          }`}
        >
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="absolute inset-0 w-full h-full object-cover -scale-x-100"
          />
          <canvas ref={canvasRef} className="hidden" aria-hidden="true" />

          {/* Top-left Minimal Telemetry HUD */}
          {isStreaming && !isCameraPaused && (
            <div className="absolute top-2.5 left-2.5 z-20 flex items-center gap-2.5 pointer-events-none bg-[#0F172A]/80 px-2.5 py-1 rounded-[6px]">
              <span className="text-[10px] font-mono tabular-nums text-white inline-flex items-center gap-1.5">
                <span className="w-[6px] h-[6px] rounded-full bg-[#E11D48] animate-pulse" />
                25 FPS
              </span>
              <span className="h-2.5 w-px bg-white/25" aria-hidden="true" />
              <span className="text-[10px] font-medium inline-flex items-center gap-1.5 text-white">
                <span
                  className={`w-[6px] h-[6px] rounded-full ${
                    isFaceDetected ? "bg-[#10B981]" : "bg-[#E11D48]"
                  }`}
                />
                {isFaceDetected ? "顔認識 OK" : "顔未検出"}
              </span>
            </div>
          )}

          {/* Idle / Error placeholder */}
          {!isRunning && !isPaused && (
            <div className="absolute inset-2 flex flex-col items-center justify-center rounded-[6px] bg-[#F1F5F9] border border-dashed border-[#CBD5E1] text-center px-4 py-3">
              <p className="text-sm font-semibold text-[#475569]">
                下の「カメラ起動・測定開始」を押してください
              </p>
              <p className="text-[11px] text-[#64748B] mt-1.5 max-w-[440px] leading-relaxed">
                映像そのものはサーバーへ送信されず、
                <br className="hidden sm:inline" />
                ブラウザ上で抽出した頬ROIの平均RGBのみを送信します
              </p>
            </div>
          )}

          {/* Connecting overlay */}
          {phase === "connecting" && (
            <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2.5 bg-[#0F172A]/85 p-4 text-center">
              <div className="w-6 h-6 border-2 border-[#60A5FA] border-t-transparent rounded-full animate-spin" />
              <p className="text-sm font-semibold text-white">
                サーバーへ接続しています...
              </p>
              <p className="text-[11px] text-[#CBD5E1]">
                接続完了後、10秒間のウォームアップを開始します
              </p>
            </div>
          )}

          {/* Paused placeholder */}
          {isPaused && (
            <div className="absolute inset-2 flex flex-col items-center justify-center rounded-[6px] bg-[#F1F5F9] border border-dashed border-[#CBD5E1] text-center p-4 z-20">
              <span className="px-2 py-0.5 rounded-[6px] bg-[#FFFBEB] text-[#B45309] text-[11px] font-medium mb-1.5">
                STOPPED / 状態保持中
              </span>
              <p className="text-base font-semibold text-[#0F172A]">
                停止中（カメラOFF）
              </p>
              <p className="text-[11px] text-[#475569] mt-1.5 max-w-md leading-relaxed">
                リングバッファは最大5分間保持されます（残り{" "}
                <span className="font-mono font-semibold tabular-nums text-[#0F172A]">
                  {formatElapsedMmSs(pauseRemainingSec)}
                </span>
                ）。下の「再開」で継続、または「カメラ起動・測定開始」で新規測定を開始できます。
              </p>
            </div>
          )}

          {/* Warmup progress overlay (0-10s) */}
          {phase === "warmup" && (
            <div className="absolute bottom-2.5 left-2.5 right-2.5 z-20 bg-[#FFFFFF]/95 border border-[#E2E8F0] rounded-[8px] px-3 py-2">
              <div className="flex items-center justify-between text-[11px] text-[#0F172A] mb-1">
                <span className="font-medium">
                  ウォームアップ中（10秒間のRGB蓄積後に心拍数を表示）
                </span>
                <span className="font-mono font-semibold tabular-nums text-[#2563EB]">
                  {warmupElapsedSec.toFixed(1)}s / {warmupRequiredSec.toFixed(0)}s
                </span>
              </div>
              <div className="w-full h-1.5 bg-[#E2E8F0] rounded-[4px] overflow-hidden">
                <div
                  className="h-full bg-[#2563EB] transition-all duration-150"
                  style={{ width: `${warmupPct}%` }}
                />
              </div>
            </div>
          )}

          {/* Face not detected warning overlay */}
          {isStreaming && !isCameraPaused && !isFaceDetected && (
            <div className="absolute inset-0 z-30 pointer-events-none flex items-center justify-center bg-[#0F172A]/60">
              <div className="bg-[#FFFFFF] text-[#0F172A] px-5 py-3 rounded-[8px] text-center border border-[#FECDD3]">
                <p className="font-semibold text-sm text-[#BE123C]">
                  顔が検出されていません
                </p>
                <p className="text-xs mt-1 text-[#475569]">
                  カメラ正面に顔を向けてください
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Bottom control bar */}
        <div className="shrink-0 bg-[#FFFFFF] px-3 py-2 flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0]">
          <div className="flex flex-wrap items-center gap-2">
            {!isRunning && !isPaused && (
              <button
                type="button"
                onClick={onStartFresh}
                disabled={!isModelReady}
                className="min-h-[44px] lg:min-h-[32px] lg:h-[32px] px-4 rounded-[8px] text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer inline-flex items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
              >
                {isModelReady ? "カメラ起動・測定開始" : "MediaPipe準備中..."}
              </button>
            )}

            {isRunning && (
              <button
                type="button"
                onClick={onPauseStop}
                className="min-h-[44px] lg:min-h-[32px] lg:h-[32px] px-4 rounded-[8px] text-[12px] font-medium bg-[#FFF1F2] hover:bg-[#FFE4E6] text-[#BE123C] border border-[#FECDD3] transition cursor-pointer inline-flex items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E11D48]"
              >
                <span className="w-[8px] h-[8px] rounded-[2px] bg-[#E11D48] inline-block" />
                停止
              </button>
            )}

            {isPaused && (
              <>
                <button
                  type="button"
                  onClick={onResume}
                  className="min-h-[44px] lg:min-h-[32px] lg:h-[32px] px-4 rounded-[8px] text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition cursor-pointer inline-flex items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
                >
                  <span
                    className="w-0 h-0 border-y-[4px] border-y-transparent border-l-[6px] border-l-white inline-block"
                    aria-hidden="true"
                  />
                  再開
                </button>
                <button
                  type="button"
                  onClick={onStartFresh}
                  disabled={!isModelReady}
                  className="min-h-[44px] lg:min-h-[32px] lg:h-[32px] px-3.5 rounded-[8px] text-[12px] font-medium bg-[#FFFFFF] hover:bg-[#F8FAFC] text-[#0F172A] border border-[#E2E8F0] hover:border-[#CBD5E1] disabled:opacity-40 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
                >
                  カメラ起動・測定開始
                </button>
              </>
            )}
          </div>

          <span className="text-[10px] font-mono tabular-nums text-[#64748B]">
            {isPaused
              ? `保持残り ${formatElapsedMmSs(pauseRemainingSec)}`
              : isRunning
                ? "WS 接続維持中"
                : "待機中"}
          </span>
        </div>
      </div>

      {(cameraError || serverWarning || errorMessage) && (() => {
        const isErrorBanner = Boolean(errorMessage || cameraError);
        const bannerText = errorMessage || cameraError || serverWarning;
        return (
          <div
            className={`shrink-0 rounded-[8px] border px-2.5 py-1.5 text-[11px] break-words ${
              isErrorBanner
                ? "border-[#FECDD3] bg-[#FFF1F2] text-[#BE123C]"
                : "border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]"
            }`}
            role={isErrorBanner ? "alert" : "status"}
            aria-live={isErrorBanner ? "assertive" : "polite"}
          >
            {bannerText}
          </div>
        );
      })()}
    </div>
  );
}
