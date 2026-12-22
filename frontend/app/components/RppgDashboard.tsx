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
    retry: retryModel,
  } = useFaceLandmarker();
  const {
    videoRef,
    startCamera,
    stopCamera,
    error: cameraError,
  } = useWebcam();

  const {
    phase,
    connectingStage,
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

  // バックエンド起動が遅れた場合でもリロードなしで復帰できるよう、待機中の /health 失敗時は自動再試行する
  useEffect(() => {
    if (phase !== "idle" || backendWarmupState !== "error") {
      return;
    }
    const timer = setInterval(() => {
      void warmupBackend();
    }, 3000);
    return () => clearInterval(timer);
  }, [backendWarmupState, phase, warmupBackend]);

  const elapsedSec = latestResult?.time ?? warmupElapsedSec;
  const isBackendUnreachable =
    phase === "idle" && backendWarmupState === "error";
  const effectiveWarning =
    serverWarning ??
    (isBackendUnreachable
      ? "バックエンドサーバー（/health）に接続できません。サーバーが起動しているか確認してください。"
      : null);

  return (
    <div className="min-h-screen lg:h-dvh lg:max-h-dvh lg:overflow-hidden flex flex-col bg-[#F7F6F2] text-[#18181B] overflow-x-hidden">
      <HeaderBar
        phase={phase}
        connectingStage={connectingStage}
        isCameraPaused={isCameraPaused}
        pauseRemainingSec={pauseRemainingSec}
        isFaceDetected={isFaceDetected}
        validFrameRatio={latestResult?.details.valid_frame_ratio ?? null}
        elapsedSec={elapsedSec}
      />

      <main className="flex-1 min-h-0 w-full max-w-[1600px] mx-auto px-3 sm:px-4 py-2.5 grid grid-cols-1 lg:grid-cols-12 gap-3 lg:overflow-hidden">
        {/* 左カラム (lg:col-span-6): カメラ映像＋操作バー / 注意事項 */}
        <section className="lg:col-span-6 lg:h-full lg:min-h-0 bg-[#FFFFFF] border border-[#E4E2DC] rounded-[4px] p-3 flex flex-col gap-2 overflow-hidden">
          <CameraPreview
            videoRef={videoRef}
            canvasRef={canvasRef}
            phase={phase}
            connectingStage={connectingStage}
            isModelReady={isModelReady}
            modelError={modelError}
            onRetryModel={retryModel}
            isCameraPaused={isCameraPaused}
            pauseRemainingSec={pauseRemainingSec}
            isFaceDetected={isFaceDetected}
            warmupElapsedSec={warmupElapsedSec}
            warmupRequiredSec={warmupRequiredSec}
            cameraError={modelError ?? cameraError}
            serverWarning={effectiveWarning}
            errorMessage={errorMessage}
            canRetryBackend={isBackendUnreachable}
            onRetryBackend={() => void warmupBackend()}
            onStartFresh={() => void startSession()}
            onPauseStop={pauseSession}
            onResume={() => void resumeSession()}
          />

          <div className="shrink-0 border-t border-[#E4E2DC] pt-1.5 text-[11px] leading-tight text-[#57534E]">
            <span>心拍数はカメラ映像からの推定値であり、医療目的には使用できません。</span>
          </div>
        </section>

        {/* 右カラム (lg:col-span-6): 統合心拍数カード (BPM数値 + 小さめSNR + 120秒グラフ) */}
        <section className="lg:col-span-6 lg:h-full lg:min-h-0 flex flex-col overflow-hidden">
          <HeartRateChart
            data={chartHistory}
            latestBpm={latestResult?.bpm ?? null}
            latestSnrDb={latestResult?.details.snr_db ?? null}
            warmupRequiredSec={warmupRequiredSec}
          />
        </section>
      </main>
    </div>
  );
}
