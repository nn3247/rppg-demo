// ============================================================
// hooks/useRppgSession.ts
// 25fps MediaPipe 頬RGB抽出・5フレームWS送信・10sウォームアップ・pause/resume 管理 Hook
// ============================================================

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FaceLandmarker } from "@mediapipe/tasks-vision";
import { getBackendHttpUrl, getBackendWsUrl } from "../lib/backendUrls";
import { extractRppgRegionAverages } from "../lib/rppg";
import type {
  BackendWarmupState,
  ChartPoint,
  RppgFramePayload,
  ServerWsMessage,
  SessionPhase,
  WsRppgResultMessage,
} from "../types";

const TARGET_FPS = 25;
const FRAME_INTERVAL_MS = 1000 / TARGET_FPS; // 40ms
const MICRO_BATCH_SIZE = 5; // 5フレーム / 0.2s ごとに送信
const DEFAULT_WARMUP_SEC = 10.0;
const DEFAULT_PAUSE_TIMEOUT_SEC = 300; // 既定5分間無再開で自動切断（サーバー設定で上書き可）
const HEARTBEAT_INTERVAL_MS = 20_000;
const CHART_HISTORY_MAX_POINTS = 120; // 直近120秒（1秒ストライド=120点）

function formatPauseDurationLabel(sec: number): string {
  const rounded = Math.max(1, Math.round(sec));
  if (rounded % 60 === 0) {
    return `${rounded / 60}分`;
  }
  return `${rounded}秒`;
}

export interface UseRppgSessionOptions {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  faceLandmarkerRef: React.RefObject<FaceLandmarker | null>;
  isModelReady: boolean;
  startCamera: (onReady?: () => void) => Promise<boolean>;
  stopCamera: () => void;
}

export type ConnectingStage = "camera" | "ws" | null;

export interface UseRppgSessionResult {
  phase: SessionPhase;
  connectingStage: ConnectingStage;
  isCameraPaused: boolean;
  pauseRemainingSec: number;
  isFaceDetected: boolean;
  warmupElapsedSec: number;
  warmupRequiredSec: number;
  backendWarmupState: BackendWarmupState;
  latestResult: WsRppgResultMessage | null;
  chartHistory: ChartPoint[];
  serverWarning: string | null;
  errorMessage: string | null;
  sessionId: string | null;
  totalPausedMs: number;
  warmupBackend: () => Promise<void>;
  startSession: () => Promise<void>;
  pauseSession: () => void;
  resumeSession: () => Promise<void>;
}

export function useRppgSession({
  videoRef,
  canvasRef,
  faceLandmarkerRef,
  isModelReady,
  startCamera,
  stopCamera,
}: UseRppgSessionOptions): UseRppgSessionResult {
  const [phase, setPhase] = useState<SessionPhase>("idle");
  const [connectingStage, setConnectingStage] = useState<ConnectingStage>(null);
  const [isCameraPaused, setIsCameraPaused] = useState(false);
  const [pauseRemainingSec, setPauseRemainingSec] = useState(
    DEFAULT_PAUSE_TIMEOUT_SEC
  );
  const [isFaceDetected, setIsFaceDetected] = useState(true);
  const [warmupElapsedSec, setWarmupElapsedSec] = useState(0);
  const [warmupRequiredSec, setWarmupRequiredSec] = useState(DEFAULT_WARMUP_SEC);
  const [backendWarmupState, setBackendWarmupState] =
    useState<BackendWarmupState>("idle");
  const [latestResult, setLatestResult] = useState<WsRppgResultMessage | null>(
    null
  );
  const [chartHistory, setChartHistory] = useState<ChartPoint[]>([]);
  const [serverWarning, setServerWarning] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [totalPausedMs, setTotalPausedMs] = useState(0);

  // Mutable refs for 25fps rAF loop & WebSocket lifecycle
  const wsRef = useRef<WebSocket | null>(null);
  const wsEpochRef = useRef(0);
  const sessionEpochRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const phaseRef = useRef<SessionPhase>("idle");
  const isPausedRef = useRef(false);
  const isResumingRef = useRef(false);
  const isWarmingBackendRef = useRef(false);
  const pauseTimeoutSecRef = useRef(DEFAULT_PAUSE_TIMEOUT_SEC);
  const pauseStartedAtMsRef = useRef<number | null>(null);
  const intentionalCloseRef = useRef(false);
  const hasMeasuredRef = useRef(false);
  const heartbeatTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pauseCountdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(
    null
  );

  // Sampling & MediaPipe loop timing
  const lastSampleTimeRef = useRef(0);
  const nextSampleTimeRef = useRef(0);
  const lastVideoTimeRef = useRef(-1);
  const lastDetectMsRef = useRef(-1);
  const sessionStartPerfMsRef = useRef<number | null>(null);
  const isFaceDetectedRef = useRef(true);

  // Micro-batch frame buffer (5 frames / 0.2s)
  const frameBatchRef = useRef<RppgFramePayload[]>([]);

  const updatePhase = useCallback((next: SessionPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const clearTimers = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (heartbeatTimerRef.current !== null) {
      clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
    if (pauseCountdownTimerRef.current !== null) {
      clearInterval(pauseCountdownTimerRef.current);
      pauseCountdownTimerRef.current = null;
    }
  }, []);

  const flushBatch = useCallback(() => {
    const ws = wsRef.current;
    if (
      !ws ||
      ws.readyState !== WebSocket.OPEN ||
      frameBatchRef.current.length === 0
    ) {
      return;
    }
    const batch = frameBatchRef.current.splice(0, frameBatchRef.current.length);
    ws.send(
      JSON.stringify({
        type: "frames",
        frames: batch,
      })
    );
  }, []);

  const warmupBackend = useCallback(async () => {
    if (isWarmingBackendRef.current) {
      return;
    }
    isWarmingBackendRef.current = true;
    setBackendWarmupState("warming");
    try {
      const res = await fetch(`${getBackendHttpUrl()}/health`, {
        method: "GET",
        cache: "no-store",
      });
      if (res.ok) {
        try {
          const data = (await res.json()) as {
            warmup_sec?: unknown;
            pause_timeout_sec?: unknown;
          };
          if (
            typeof data.warmup_sec === "number" &&
            Number.isFinite(data.warmup_sec) &&
            data.warmup_sec > 0
          ) {
            setWarmupRequiredSec(data.warmup_sec);
          }
          if (
            typeof data.pause_timeout_sec === "number" &&
            Number.isFinite(data.pause_timeout_sec) &&
            data.pause_timeout_sec > 0
          ) {
            pauseTimeoutSecRef.current = Math.round(data.pause_timeout_sec);
            if (!isPausedRef.current) {
              setPauseRemainingSec(pauseTimeoutSecRef.current);
            }
          }
        } catch {
          // ignore non-JSON body
        }
        setBackendWarmupState("ready");
      } else {
        setBackendWarmupState("error");
      }
    } catch {
      setBackendWarmupState("error");
    } finally {
      isWarmingBackendRef.current = false;
    }
  }, []);

  const captureLoopRef = useRef<((timestamp: number) => void) | null>(null);

  const captureStep = useCallback(
    (timestamp: number) => {
      if (isPausedRef.current || phaseRef.current === "idle") {
        return;
      }
      if (captureLoopRef.current) {
        rafRef.current = requestAnimationFrame(captureLoopRef.current);
      }

      if (nextSampleTimeRef.current === 0) {
        nextSampleTimeRef.current = timestamp;
      }
      if (timestamp < nextSampleTimeRef.current) {
        return;
      }

      const video = videoRef.current;
      const canvas = canvasRef.current;
      const landmarker = faceLandmarkerRef.current;
      if (!video || !canvas || !landmarker) return;
      if (
        video.readyState < 2 ||
        video.videoWidth === 0 ||
        video.videoHeight === 0 ||
        video.currentTime === lastVideoTimeRef.current
      ) {
        return;
      }

      const prevSampleTs = lastSampleTimeRef.current;
      lastSampleTimeRef.current = timestamp;
      // 60Hz モニター環境でも平均 25fps を維持する（大幅遅延時はバースト防止のためリセット）
      const nextTarget = nextSampleTimeRef.current + FRAME_INTERVAL_MS;
      nextSampleTimeRef.current =
        timestamp - nextTarget > FRAME_INTERVAL_MS
          ? timestamp + FRAME_INTERVAL_MS
          : nextTarget;

      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;

      if (canvas.width !== video.videoWidth) canvas.width = video.videoWidth;
      if (canvas.height !== video.videoHeight) canvas.height = video.videoHeight;

      lastVideoTimeRef.current = video.currentTime;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      const detectMs = Math.floor(performance.now());
      if (detectMs <= lastDetectMsRef.current) return;
      lastDetectMsRef.current = detectMs;

      try {
        const result = landmarker.detectForVideo(video, detectMs);
        const hasFace = Boolean(result.faceLandmarks?.length);

        if (hasFace !== isFaceDetectedRef.current) {
          isFaceDetectedRef.current = hasFace;
          setIsFaceDetected(hasFace);
        }

        const lm = hasFace ? result.faceLandmarks[0] : null;

        if (
          phaseRef.current === "warmup" ||
          phaseRef.current === "measuring"
        ) {
          const nowPerf = performance.now();
          if (sessionStartPerfMsRef.current === null) {
            sessionStartPerfMsRef.current = nowPerf;
          }
          const relTimeSec = Number(
            ((nowPerf - sessionStartPerfMsRef.current) / 1000).toFixed(3)
          );

          // ランドマーク座標は送信せず、頬12点ROIの平均RGBのみ抽出して送信する
          const rppg = lm ? extractRppgRegionAverages(ctx, lm) : null;

          frameBatchRef.current.push({
            time: relTimeSec,
            client_epoch_ms: Date.now(),
            client_perf_ms: Number(nowPerf.toFixed(2)),
            face_detected: hasFace,
            rppg,
          });

          if (
            frameBatchRef.current.length >= MICRO_BATCH_SIZE ||
            (prevSampleTs > 0 && timestamp - prevSampleTs > 250)
          ) {
            flushBatch();
          }
        }
      } catch (err) {
        console.warn("[MediaPipe] 頬RGB抽出ループエラー:", err);
      }
    },
    [canvasRef, faceLandmarkerRef, flushBatch, videoRef]
  );

  useEffect(() => {
    captureLoopRef.current = captureStep;
  }, [captureStep]);

  const startCaptureLoop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
    }
    lastSampleTimeRef.current = 0;
    nextSampleTimeRef.current = 0;
    lastVideoTimeRef.current = -1;
    if (captureLoopRef.current) {
      rafRef.current = requestAnimationFrame(captureLoopRef.current);
    }
  }, []);

  const closeActiveWebSocket = useCallback(
    (reason = "Client closed session") => {
      wsEpochRef.current += 1;
      intentionalCloseRef.current = true;
      pauseStartedAtMsRef.current = null;
      clearTimers();
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        try {
          if (
            ws.readyState === WebSocket.OPEN ||
            ws.readyState === WebSocket.CONNECTING
          ) {
            ws.close(1000, reason);
          }
        } catch {
          // ignore close error
        }
      }
    },
    [clearTimers]
  );

  const connectWebSocket = useCallback(() => {
    const myEpoch = ++wsEpochRef.current;
    intentionalCloseRef.current = false;
    setConnectingStage("ws");
    updatePhase("connecting");
    setErrorMessage(null);

    const url = getBackendWsUrl();
    const ws = new WebSocket(url);
    wsRef.current = ws;
    let hasHandledReady = false;

    ws.onopen = () => {
      if (wsRef.current !== ws || wsEpochRef.current !== myEpoch) {
        return;
      }
      if (heartbeatTimerRef.current !== null) {
        clearInterval(heartbeatTimerRef.current);
      }
      heartbeatTimerRef.current = setInterval(() => {
        if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping", timestamp_ms: Date.now() }));
        }
      }, HEARTBEAT_INTERVAL_MS);
    };

    ws.onmessage = (evt) => {
      if (wsRef.current !== ws || wsEpochRef.current !== myEpoch) {
        return;
      }
      try {
        const msg = JSON.parse(String(evt.data)) as ServerWsMessage;
        if (msg.type === "ready") {
          if (hasHandledReady) {
            return;
          }
          hasHandledReady = true;
          setConnectingStage(null);
          setBackendWarmupState("ready");
          setSessionId(msg.session_id);
          setWarmupRequiredSec(msg.warmup_sec);
          if (
            typeof msg.pause_timeout_sec === "number" &&
            Number.isFinite(msg.pause_timeout_sec) &&
            msg.pause_timeout_sec > 0
          ) {
            pauseTimeoutSecRef.current = Math.round(msg.pause_timeout_sec);
            setPauseRemainingSec(pauseTimeoutSecRef.current);
          }
          sessionStartPerfMsRef.current = performance.now();
          frameBatchRef.current = [];
          updatePhase("warmup");
          startCaptureLoop();
        } else if (msg.type === "status") {
          setTotalPausedMs(msg.total_paused_ms);
        } else if (msg.type === "warmup") {
          setServerWarning(null);
          setWarmupElapsedSec(msg.elapsed_sec);
          setWarmupRequiredSec(msg.required_sec);
          if (!isPausedRef.current && phaseRef.current !== "measuring") {
            updatePhase("warmup");
          }
        } else if (msg.type === "rppg_result") {
          setServerWarning(null);
          setErrorMessage(null);
          setLatestResult(msg);
          hasMeasuredRef.current = true;
          if (!isPausedRef.current) {
            updatePhase("measuring");
          }
          const point: ChartPoint = {
            time: msg.time,
            bpm: msg.bpm,
            snr_db: msg.details.snr_db,
            valid_frame_ratio: msg.details.valid_frame_ratio,
          };
          setChartHistory((prev) => {
            if (prev.length > 0 && point.time <= prev[prev.length - 1].time) {
              return prev;
            }
            const next = [...prev, point];
            return next.length > CHART_HISTORY_MAX_POINTS
              ? next.slice(next.length - CHART_HISTORY_MAX_POINTS)
              : next;
          });
        } else if (msg.type === "warning") {
          setServerWarning(msg.message);
        } else if (msg.type === "error") {
          setErrorMessage(`${msg.code}: ${msg.message}`);
        }
      } catch (err) {
        console.warn("[WS] メッセージ解析失敗:", err);
      }
    };

    ws.onclose = (ev) => {
      if (wsRef.current !== ws || wsEpochRef.current !== myEpoch) {
        return;
      }
      if (heartbeatTimerRef.current !== null) {
        clearInterval(heartbeatTimerRef.current);
        heartbeatTimerRef.current = null;
      }
      wsRef.current = null;

      if (intentionalCloseRef.current) {
        return;
      }

      clearTimers();
      stopCamera();
      setConnectingStage(null);
      pauseStartedAtMsRef.current = null;
      isPausedRef.current = false;
      isResumingRef.current = false;
      setIsCameraPaused(false);
      setPauseRemainingSec(pauseTimeoutSecRef.current);

      if (ev.code === 4008) {
        setServerWarning(
          `一時停止が${formatPauseDurationLabel(pauseTimeoutSecRef.current)}間続いたためサーバー接続を終了しました（グラフ履歴は保持されています）。`
        );
        updatePhase("idle");
        return;
      }

      if (ev.code === 4003) {
        setErrorMessage(
          `サーバー接続が拒否されました (code=${ev.code})`
        );
        updatePhase("error");
        return;
      }

      setErrorMessage(
        "バックエンドサーバーとの接続が切断されました（グラフ履歴は保持されています）。再測定する場合は「カメラ起動・測定開始」を押してください。"
      );
      updatePhase("error");
    };

    ws.onerror = () => {
      if (wsRef.current !== ws || wsEpochRef.current !== myEpoch) {
        return;
      }
      // 切断処理は onclose で一元実行
    };
  }, [clearTimers, startCaptureLoop, stopCamera, updatePhase]);

  const startSession = useCallback(async () => {
    if (!isModelReady) {
      setErrorMessage("MediaPipe モデルの初期化完了をお待ちください。");
      return;
    }

    const myStartEpoch = ++sessionEpochRef.current;
    closeActiveWebSocket();
    stopCamera();

    intentionalCloseRef.current = false;
    isPausedRef.current = false;
    isResumingRef.current = false;
    pauseStartedAtMsRef.current = null;
    hasMeasuredRef.current = false;
    setIsCameraPaused(false);
    setPauseRemainingSec(pauseTimeoutSecRef.current);
    setTotalPausedMs(0);
    setChartHistory([]);
    setLatestResult(null);
    setServerWarning(null);
    setErrorMessage(null);
    setWarmupElapsedSec(0);
    sessionStartPerfMsRef.current = null;
    frameBatchRef.current = [];
    setConnectingStage("camera");
    updatePhase("connecting");

    const camOk = await startCamera();
    if (sessionEpochRef.current !== myStartEpoch) {
      if (camOk) {
        stopCamera();
      }
      return;
    }
    if (!camOk) {
      setConnectingStage(null);
      updatePhase("error");
      return;
    }

    connectWebSocket();
  }, [
    closeActiveWebSocket,
    connectWebSocket,
    isModelReady,
    startCamera,
    stopCamera,
    updatePhase,
  ]);

  const pauseSession = useCallback(() => {
    // 接続中（カメラ起動待ち・WS ready 待ち）の停止は接続試行をキャンセルして待機へ戻す
    if (phaseRef.current === "connecting") {
      sessionEpochRef.current += 1;
      closeActiveWebSocket("Client cancelled connection");
      stopCamera();
      setConnectingStage(null);
      isPausedRef.current = false;
      isResumingRef.current = false;
      setIsCameraPaused(false);
      setPauseRemainingSec(pauseTimeoutSecRef.current);
      frameBatchRef.current = [];
      updatePhase("idle");
      return;
    }

    if (
      phaseRef.current === "idle" ||
      phaseRef.current === "paused" ||
      phaseRef.current === "error" ||
      isPausedRef.current
    ) {
      return;
    }

    const ws = wsRef.current;
    flushBatch();
    isPausedRef.current = true;
    isResumingRef.current = false;
    pauseStartedAtMsRef.current = Date.now();
    setIsCameraPaused(true);
    updatePhase("paused");

    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    stopCamera();

    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "pause", timestamp_ms: Date.now() }));
    }

    const timeoutSec = pauseTimeoutSecRef.current;
    setPauseRemainingSec(timeoutSec);
    if (pauseCountdownTimerRef.current !== null) {
      clearInterval(pauseCountdownTimerRef.current);
    }
    pauseCountdownTimerRef.current = setInterval(() => {
      const startedAt = pauseStartedAtMsRef.current;
      if (startedAt === null || !isPausedRef.current) {
        return;
      }
      const elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
      const remaining = Math.max(0, timeoutSec - elapsedSec);
      setPauseRemainingSec(remaining);
      if (remaining <= 0) {
        sessionEpochRef.current += 1;
        closeActiveWebSocket("Client pause timeout");
        stopCamera();
        isPausedRef.current = false;
        isResumingRef.current = false;
        setIsCameraPaused(false);
        setServerWarning(
          `停止から${formatPauseDurationLabel(timeoutSec)}経過したためサーバー接続を終了しました（グラフ履歴は保持されています）。`
        );
        updatePhase("idle");
      }
    }, 1000);
  }, [closeActiveWebSocket, flushBatch, stopCamera, updatePhase]);

  const resumeSession = useCallback(async () => {
    if (
      (!isPausedRef.current && phaseRef.current !== "paused") ||
      isResumingRef.current
    ) {
      return;
    }

    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      pauseStartedAtMsRef.current = null;
      clearTimers();
      stopCamera();
      isPausedRef.current = false;
      setIsCameraPaused(false);
      setPauseRemainingSec(pauseTimeoutSecRef.current);
      setErrorMessage(
        "サーバーとの接続が既に切断されているため再開できません。「カメラ起動・測定開始」から新しく開始してください。"
      );
      updatePhase("error");
      return;
    }

    const myEpoch = sessionEpochRef.current;
    isResumingRef.current = true;
    let camOk = false;
    try {
      camOk = await startCamera();
    } finally {
      isResumingRef.current = false;
    }

    // カメラ再起動待ち中にタイムアウト・新規開始・アンマウントが発生した場合は中断する
    if (sessionEpochRef.current !== myEpoch || !isPausedRef.current) {
      if (camOk) {
        stopCamera();
      }
      return;
    }

    if (!camOk) {
      setErrorMessage("カメラの再起動に失敗しました。権限を確認してください。");
      return;
    }

    if (wsRef.current !== ws || ws.readyState !== WebSocket.OPEN) {
      pauseStartedAtMsRef.current = null;
      clearTimers();
      stopCamera();
      isPausedRef.current = false;
      setIsCameraPaused(false);
      setPauseRemainingSec(pauseTimeoutSecRef.current);
      setErrorMessage(
        "カメラ再起動中にサーバーとの接続が切断されました。「カメラ起動・測定開始」から新しく開始してください。"
      );
      updatePhase("error");
      return;
    }

    if (pauseCountdownTimerRef.current !== null) {
      clearInterval(pauseCountdownTimerRef.current);
      pauseCountdownTimerRef.current = null;
    }
    pauseStartedAtMsRef.current = null;
    setErrorMessage(null);
    isPausedRef.current = false;
    setIsCameraPaused(false);
    setPauseRemainingSec(pauseTimeoutSecRef.current);

    ws.send(JSON.stringify({ type: "resume", timestamp_ms: Date.now() }));

    updatePhase(hasMeasuredRef.current ? "measuring" : "warmup");
    startCaptureLoop();
  }, [clearTimers, startCamera, startCaptureLoop, stopCamera, updatePhase]);

  useEffect(() => {
    return () => {
      sessionEpochRef.current += 1;
      wsEpochRef.current += 1;
      intentionalCloseRef.current = true;
      pauseStartedAtMsRef.current = null;
      isResumingRef.current = false;
      clearTimers();
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        try {
          ws.close(1000, "Component unmount");
        } catch {
          // ignore
        }
      }
      stopCamera();
    };
  }, [clearTimers, stopCamera]);

  return {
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
    sessionId,
    totalPausedMs,
    warmupBackend,
    startSession,
    pauseSession,
    resumeSession,
  };
}
