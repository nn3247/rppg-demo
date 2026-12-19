// ============================================================
// components/RppgDashboard.tsx
// PC向け1画面収容（スクロール不要）2カラム固定 rPPG 心拍数ダッシュボード
// 左カラム: カメラ映像（下部操作バー）+ 注意事項フッター
// 右カラム: 統合心拍数カード（大きいBPM数値 + 小さめSNR表示 + 120秒時系列グラフ）
// ============================================================

"use client";

import React, { useEffect, useRef } from "react";
import { useFaceLandmarker } from "../hooks/useFaceLandmarker";
import { useRppgSession } from "../hooks/useRppgSession";
import { useWebcam } from "../hooks/useWebcam";
import CameraPreview from "./CameraPreview";
import HeaderBar from "./HeaderBar";
import HeartRateChart from "./charts/HeartRateChart";

export default function RppgDashboard() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const {
    faceLandmarkerRef,
    isReady: isModelReady,
    error: modelError,
  } = useFaceLandmarker();
  const {
    videoRef,
    startCamera,
    stopCamera,
    error: cameraError,
  } = useWebcam();

  const {
    phase,
    isCameraPaused,
    pauseRemainingSec,
    isFaceDetected,
    warmupElapsedSec,
    warmupRequiredSec,
    backendWarmupState,
    latestResult,
    chartHistory,
    serverWarning,
    errorMessage,
    warmupBackend,
    startSession,
    pauseSession,
    resumeSession,
  } = useRppgSession({
    videoRef,
    canvasRef,
    faceLandmarkerRef,
    isModelReady,
    startCamera,
    stopCamera,
  });

  useEffect(() => {
    if (backendWarmupState === "idle") {
      void warmupBackend();
    }
  }, [backendWarmupState, warmupBackend]);

  const elapsedSec = latestResult?.time ?? warmupElapsedSec;
  const effectiveWarning =
    serverWarning ??
    (phase === "idle" && backendWarmupState === "error"
      ? "バックエンドサーバー（/health）に接続できません。サーバーが起動しているか確認してください。"
      : null);

  return (
    <div className="min-h-screen lg:h-dvh lg:max-h-dvh lg:overflow-hidden flex flex-col bg-[#F8FAFC] text-[#0F172A] overflow-x-hidden">
      <HeaderBar
        phase={phase}
        isCameraPaused={isCameraPaused}
        pauseRemainingSec={pauseRemainingSec}
        isFaceDetected={isFaceDetected}
        validFrameRatio={latestResult?.details.valid_frame_ratio ?? null}
        elapsedSec={elapsedSec}
      />

      <main className="flex-1 min-h-0 w-full max-w-[1600px] mx-auto px-3 sm:px-4 py-3 grid grid-cols-1 lg:grid-cols-12 gap-3 lg:overflow-hidden">
        {/* 左カラム (lg:col-span-6): カメラ映像＋操作バー / 注意事項 */}
        <section className="lg:col-span-6 lg:h-full lg:min-h-0 bg-[#FFFFFF] border border-[#E2E8F0] rounded-[8px] p-3.5 flex flex-col gap-2.5 overflow-hidden">
          <CameraPreview
            videoRef={videoRef}
            canvasRef={canvasRef}
            phase={phase}
            isModelReady={isModelReady}
            isCameraPaused={isCameraPaused}
            pauseRemainingSec={pauseRemainingSec}
            isFaceDetected={isFaceDetected}
            warmupElapsedSec={warmupElapsedSec}
            warmupRequiredSec={warmupRequiredSec}
            cameraError={modelError ?? cameraError}
            serverWarning={effectiveWarning}
            errorMessage={errorMessage}
            onStartFresh={() => void startSession()}
            onPauseStop={pauseSession}
            onResume={() => void resumeSession()}
          />

          <div className="shrink-0 border-t border-[#E2E8F0] pt-2 text-[11px] leading-tight text-[#64748B] flex flex-wrap items-center justify-between gap-x-4 gap-y-0.5">
            <span>映像は端末内で処理され、保存されません。</span>
            <span>
              表示される心拍数はカメラ映像からの推定値であり、医療目的には使用できません。
            </span>
          </div>
        </section>

        {/* 右カラム (lg:col-span-6): 統合心拍数カード (BPM数値 + 小さめSNR + 120秒グラフ) */}
        <section className="lg:col-span-6 lg:h-full lg:min-h-0 flex flex-col overflow-hidden">
          <HeartRateChart
            data={chartHistory}
            latestBpm={latestResult?.bpm ?? null}
            latestSnrDb={latestResult?.details.snr_db ?? null}
          />
        </section>
      </main>
    </div>
  );
}
