// ============================================================
// hooks/useFaceLandmarker.ts
// MediaPipe FaceLandmarker のシングルトン・参照カウント初期化管理 Hook
// （React StrictMode での二重マウントによる早期 close() 競合を防止）
// ============================================================

"use client";

import { useEffect, useRef, useState } from "react";
import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";

interface UseFaceLandmarkerResult {
  faceLandmarkerRef: React.RefObject<FaceLandmarker | null>;
  isReady: boolean;
  error: string | null;
}

let sharedLandmarker: FaceLandmarker | null = null;
let sharedInitPromise: Promise<FaceLandmarker> | null = null;
let activeConsumers = 0;
let disposeTimer: ReturnType<typeof setTimeout> | null = null;

async function acquireFaceLandmarker(): Promise<FaceLandmarker> {
  if (disposeTimer !== null) {
    clearTimeout(disposeTimer);
    disposeTimer = null;
  }
  if (sharedLandmarker) {
    return sharedLandmarker;
  }
  if (!sharedInitPromise) {
    sharedInitPromise = (async () => {
      const filesetResolver = await FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.34/wasm"
      );
      const modelAssetPath =
        "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
      let landmarker: FaceLandmarker;
      // M-5: GPU delegate を優先し、非対応環境では CPU へ自動フォールバックする
      try {
        landmarker = await FaceLandmarker.createFromOptions(filesetResolver, {
          baseOptions: {
            modelAssetPath,
            delegate: "GPU",
          },
          outputFaceBlendshapes: false,
          outputFacialTransformationMatrixes: false,
          runningMode: "VIDEO",
          numFaces: 1,
        });
      } catch (gpuErr) {
        console.warn(
          "[MediaPipe] GPU delegate 初期化不可のため CPU へフォールバックします:",
          gpuErr
        );
        landmarker = await FaceLandmarker.createFromOptions(filesetResolver, {
          baseOptions: {
            modelAssetPath,
            delegate: "CPU",
          },
          outputFaceBlendshapes: false,
          outputFacialTransformationMatrixes: false,
          runningMode: "VIDEO",
          numFaces: 1,
        });
      }
      sharedLandmarker = landmarker;
      return landmarker;
    })().catch((err) => {
      sharedInitPromise = null;
      throw err;
    });
  }
  return sharedInitPromise;
}

function releaseFaceLandmarker(): void {
  if (activeConsumers > 0) return;
  if (disposeTimer !== null) {
    clearTimeout(disposeTimer);
  }
  // StrictMode の即座なアンマウント→再マウントでは破棄せず、実際の画面離脱時のみ解放する
  disposeTimer = setTimeout(() => {
    disposeTimer = null;
    if (activeConsumers === 0 && sharedLandmarker) {
      try {
        sharedLandmarker.close();
      } catch {
        // ignore close error
      }
      sharedLandmarker = null;
      sharedInitPromise = null;
    }
  }, 250);
}

export function useFaceLandmarker(): UseFaceLandmarkerResult {
  const faceLandmarkerRef = useRef<FaceLandmarker | null>(sharedLandmarker);
  const [isReady, setIsReady] = useState<boolean>(sharedLandmarker !== null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    activeConsumers += 1;

    acquireFaceLandmarker()
      .then((landmarker) => {
        if (cancelled) return;
        faceLandmarkerRef.current = landmarker;
        setIsReady(true);
        setError(null);
      })
      .catch((err: unknown) => {
        console.error("[MediaPipe] 初期化エラー:", err);
        if (!cancelled) {
          setError("MediaPipeモデルの読み込みに失敗しました");
        }
      });

    return () => {
      cancelled = true;
      activeConsumers = Math.max(0, activeConsumers - 1);
      faceLandmarkerRef.current = null;
      releaseFaceLandmarker();
    };
  }, []);

  return { faceLandmarkerRef, isReady, error };
}
