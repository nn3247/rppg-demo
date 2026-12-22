// ============================================================
// components/CameraPreview.tsx
// 左カラム: ビューポート適応カメラ映像・10sウォームアップ進捗・操作バー(開始/停止/再開)
// ============================================================

"use client";

import React from "react";
import type { ConnectingStage } from "../hooks/useRppgSession";
import type { SessionPhase } from "../types";
import { formatElapsedMmSs } from "./charts/chartUtils";

interface CameraPreviewProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  phase: SessionPhase;
  connectingStage?: ConnectingStage;
  isModelReady: boolean;
  modelError?: string | null;
  onRetryModel?: () => void;
  isCameraPaused: boolean;
  pauseRemainingSec: number;
  isFaceDetected: boolean;
  warmupElapsedSec: number;
  warmupRequiredSec: number;
  cameraError: string | null;
  serverWarning: string | null;
  errorMessage: string | null;
  canRetryBackend?: boolean;
  onRetryBackend?: () => void;
  onStartFresh: () => void;
  onPauseStop: () => void;
  onResume: () => void;
}

export default function CameraPreview({
  videoRef,
  canvasRef,
  phase,
  connectingStage = null,
  isModelReady,
  modelError = null,
  onRetryModel,
  isCameraPaused,
  pauseRemainingSec,
  isFaceDetected,
  warmupElapsedSec,
  warmupRequiredSec,
  cameraError,
  serverWarning,
  errorMessage,
  canRetryBackend = false,
  onRetryBackend,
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

  const stageStep =
    phase === "measuring" ? 2 : phase === "warmup" ? 1 : 0;

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-1.5 text-[#18181B]">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[13px] font-semibold text-[#18181B]">
          カメラ映像（リアルタイム計測）
        </h2>

        {/* Compact 2-stage indicator (phase5 slash-separated style) */}
        <div className="hidden sm:flex items-center gap-1.5 text-[11px]">
          <span
            className={
              stageStep === 1
                ? "text-[#18181B] font-semibold"
                : "text-[#57534E]"
            }
          >
            0〜{warmupRequiredSec.toFixed(0)}s ウォームアップ
          </span>
          <span className="text-[#C7C3B9]" aria-hidden="true">
            /
          </span>
          <span
            className={
              stageStep === 2
                ? "text-[#0F766E] font-semibold"
                : "text-[#57534E]"
            }
          >
            {warmupRequiredSec.toFixed(0)}s〜 1秒ごと更新
          </span>
        </div>
      </div>

      {/* Preview frame + integrated bottom control bar */}
      <div className="flex-1 min-h-0 rounded-[4px] overflow-hidden border border-[#E4E2DC] bg-[#FFFFFF] flex flex-col">
        <div
          className={`relative flex-1 min-h-[220px] aspect-video lg:aspect-auto w-full overflow-hidden ${
            isRunning ? "bg-[#18181B]" : "bg-[#F7F6F2]"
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
            <div className="absolute top-2 left-2 z-20 flex items-center gap-2 pointer-events-none bg-[#18181B]/85 px-2 py-0.5 rounded-[3px]">
              <span className="text-[10px] font-mono tabular-nums text-white inline-flex items-center gap-1.5">
                <span className="w-[6px] h-[6px] rounded-full bg-[#EF4444] animate-pulse" />
                25 FPS
              </span>
              <span className="h-2.5 w-px bg-white/25" aria-hidden="true" />
              <span className="text-[10px] font-medium inline-flex items-center gap-1.5 text-white">
                <span
                  className={`w-[6px] h-[6px] rounded-full ${
                    isFaceDetected ? "bg-[#2DD4BF]" : "bg-[#EF4444]"
                  }`}
                />
                {isFaceDetected ? "顔認識 OK" : "顔未検出"}
              </span>
            </div>
          )}

          {/* Idle / Error placeholder */}
          {!isRunning && !isPaused && (
            <div className="absolute inset-2 flex flex-col items-center justify-center rounded-[3px] bg-[#F7F6F2] border border-dashed border-[#C7C3B9] text-center px-4 py-3">
              <p className="text-sm font-semibold text-[#18181B]">
                下の「カメラ起動・測定開始」から計測を開始できます
              </p>
            </div>
          )}

          {/* Connecting overlay (camera startup vs WebSocket connection) */}
          {phase === "connecting" && (
            <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-[#18181B]/85 p-4 text-center">
              <div className="w-5 h-5 border-2 border-[#2DD4BF] border-t-transparent rounded-full animate-spin" />
              <p className="text-xs font-semibold text-white">
                {connectingStage === "camera"
                  ? "カメラを起動しています..."
                  : "サーバーへ接続しています..."}
              </p>
              <p className="text-[11px] text-[#E4E2DC]">
                {connectingStage === "camera"
                  ? "カメラ権限の確認が表示された場合は許可してください"
                  : `接続完了後、${warmupRequiredSec.toFixed(0)}秒間のウォームアップを開始します`}
              </p>
            </div>
          )}

          {/* Paused placeholder */}
          {isPaused && (
            <div className="absolute inset-2 flex flex-col items-center justify-center rounded-[3px] bg-[#F7F6F2] border border-dashed border-[#C7C3B9] text-center p-4 z-20">
              <p className="text-sm font-semibold text-[#18181B]">一時停止中</p>
              <p className="text-[11px] text-[#44403C] mt-1 max-w-md leading-relaxed">
                状態保持 残り{" "}
                <span className="font-mono font-semibold tabular-nums text-[#18181B]">
                  {formatElapsedMmSs(pauseRemainingSec)}
                </span>
                。「再開」で継続、または「新規開始」で最初から計測できます。
              </p>
            </div>
          )}

          {/* Warmup progress overlay */}
          {phase === "warmup" && (
            <div className="absolute bottom-2 left-2 right-2 z-20 bg-[#FFFFFF] border border-[#E4E2DC] rounded-[4px] px-2.5 py-1.5">
              <div className="flex items-center justify-between text-[11px] text-[#18181B] mb-1">
                <span className="font-medium truncate">
                  初期蓄積中（{warmupRequiredSec.toFixed(0)}秒で心拍数表示）
                </span>
                <span className="font-mono font-semibold tabular-nums text-[#0F766E] shrink-0 ml-2">
                  {warmupElapsedSec.toFixed(1)}s / {warmupRequiredSec.toFixed(0)}s
                </span>
              </div>
              <div className="w-full h-1.5 bg-[#EFEDE7] rounded-[2px] overflow-hidden">
                <div
                  className="h-full bg-[#0F766E] transition-all duration-150"
                  style={{ width: `${warmupPct}%` }}
                />
              </div>
            </div>
          )}

          {/* Face not detected warning overlay */}
          {isStreaming && !isCameraPaused && !isFaceDetected && (
            <div className="absolute inset-0 z-30 pointer-events-none flex items-center justify-center bg-[#18181B]/65 p-3">
              <div className="bg-[#FFFFFF] text-[#18181B] px-4 py-2.5 rounded-[4px] text-center border border-[#FECACA]">
                <p className="font-semibold text-xs text-[#B91C1C]">
                  顔が検出されていません
                </p>
                <p className="text-[11px] mt-0.5 text-[#44403C]">
                  カメラ正面を見てください
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Bottom control bar: 1 primary action + quiet text link */}
        <div className="shrink-0 bg-[#FFFFFF] px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#E4E2DC]">
          <div className="flex flex-wrap items-center gap-3">
            {!isRunning && !isPaused && (
              modelError && !isModelReady && onRetryModel ? (
                <button
                  type="button"
                  onClick={onRetryModel}
                  className="min-h-[44px] lg:min-h-[30px] lg:h-[30px] px-4 rounded-[4px] text-[12px] font-medium bg-[#0F766E] hover:bg-[#115E59] text-white transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
                >
                  MediaPipeを再読込
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onStartFresh}
                  disabled={!isModelReady}
                  className="min-h-[44px] lg:min-h-[30px] lg:h-[30px] px-4 rounded-[4px] text-[12px] font-medium bg-[#0F766E] hover:bg-[#115E59] text-white disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
                >
                  {isModelReady ? "カメラ起動・測定開始" : "MediaPipe準備中..."}
                </button>
              )
            )}

            {isRunning && (
              <button
                type="button"
                onClick={onPauseStop}
                className="min-h-[44px] lg:min-h-[30px] lg:h-[30px] px-4 rounded-[4px] text-[12px] font-medium bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[#B91C1C] border border-[#FECACA] transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B91C1C]"
              >
                停止
              </button>
            )}

            {isPaused && (
              <>
                <button
                  type="button"
                  onClick={onResume}
                  className="min-h-[44px] lg:min-h-[30px] lg:h-[30px] px-4 rounded-[4px] text-[12px] font-medium bg-[#0F766E] hover:bg-[#115E59] text-white transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
                >
                  再開
                </button>
                <button
                  type="button"
                  onClick={onStartFresh}
                  disabled={!isModelReady}
                  className="min-h-[44px] lg:min-h-[30px] px-1 text-[12px] font-medium text-[#57534E] hover:text-[#18181B] underline underline-offset-4 disabled:opacity-40 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
                >
                  新規開始
                </button>
              </>
            )}
          </div>

          <span
            className={`text-[11px] font-mono tabular-nums ${
              phase === "error" || (modelError && !isModelReady)
                ? "text-[#B91C1C]"
                : "text-[#57534E]"
            }`}
          >
            {isPaused
              ? `保持残り ${formatElapsedMmSs(pauseRemainingSec)}`
              : phase === "connecting" && connectingStage === "camera"
                ? "カメラ起動中"
                : isRunning
                  ? "WS 接続中"
                  : phase === "error" || (modelError && !isModelReady)
                    ? "エラー（再試行可）"
                    : "待機中"}
          </span>
        </div>
      </div>

      {(cameraError || serverWarning || errorMessage) && (() => {
        const isErrorBanner = Boolean(errorMessage || cameraError);
        const bannerText = errorMessage || cameraError || serverWarning;
        return (
          <div
            className={`shrink-0 rounded-[4px] border px-2.5 py-1.5 text-[11px] break-words flex flex-wrap items-center justify-between gap-2 ${
              isErrorBanner
                ? "border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]"
                : "border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]"
            }`}
            role={isErrorBanner ? "alert" : "status"}
            aria-live={isErrorBanner ? "assertive" : "polite"}
          >
            <span>{bannerText}</span>
            {isErrorBanner && modelError && !isModelReady && onRetryModel && (
              <button
                type="button"
                onClick={onRetryModel}
                className="shrink-0 font-medium underline underline-offset-2 text-[#B91C1C] hover:text-[#18181B] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B91C1C]"
              >
                再読込
              </button>
            )}
            {!isErrorBanner && canRetryBackend && onRetryBackend && (
              <button
                type="button"
                onClick={onRetryBackend}
                className="shrink-0 font-medium underline underline-offset-2 text-[#92400E] hover:text-[#18181B] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
              >
                再確認
              </button>
            )}
          </div>
        );
      })()}
    </div>
  );
}
