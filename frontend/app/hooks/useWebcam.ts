// ============================================================
// hooks/useWebcam.ts
// Webカメラの起動・停止・再起動を安全に管理する Hook (AbortError 対策済み)
// ============================================================

"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface UseWebcamResult {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  isRunning: boolean;
  startCamera: (onReady?: () => void) => Promise<boolean>;
  stopCamera: () => void;
  error: string | null;
}

function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  stream.getTracks().forEach((track) => {
    try {
      track.stop();
    } catch {
      // ignore track stop error
    }
  });
}

export function useWebcam(): UseWebcamResult {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const playPromiseRef = useRef<Promise<void> | null>(null);
  const isMountedRef = useRef(true);
  const requestEpochRef = useRef(0);
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stopCamera = useCallback(() => {
    requestEpochRef.current += 1;
    const video = videoRef.current;
    if (video) {
      video.onloadedmetadata = null;
      const pendingPlay = playPromiseRef.current;
      playPromiseRef.current = null;
      if (pendingPlay) {
        // play() が完了する前に同期 pause() を呼ぶと AbortError になるため、完了後に安全に停止する
        void pendingPlay
          .catch(() => {
            // ignore AbortError during teardown
          })
          .finally(() => {
            if (videoRef.current === video && !streamRef.current) {
              try {
                video.pause();
              } catch {
                // ignore pause error
              }
              video.srcObject = null;
            }
          });
      } else {
        try {
          video.pause();
        } catch {
          // ignore pause error
        }
        video.srcObject = null;
      }
    }
    stopMediaStream(streamRef.current);
    streamRef.current = null;
    if (isMountedRef.current) {
      setIsRunning(false);
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      requestEpochRef.current += 1;
      stopMediaStream(streamRef.current);
      streamRef.current = null;
    };
  }, []);

  const startCamera = useCallback(
    async (onReady?: () => void): Promise<boolean> => {
      const video = videoRef.current;
      if (!video) return false;

      const myEpoch = ++requestEpochRef.current;
      if (isMountedRef.current) {
        setError(null);
      }

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: "user",
              width: { ideal: 640 },
              height: { ideal: 480 },
            },
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({ video: true });
        }

        if (
          !isMountedRef.current ||
          !videoRef.current ||
          myEpoch !== requestEpochRef.current
        ) {
          stopMediaStream(stream);
          return false;
        }

        if (streamRef.current) {
          stopMediaStream(streamRef.current);
        }

        streamRef.current = stream;
        const targetVideo = videoRef.current;
        targetVideo.onloadedmetadata = null;

        return await new Promise<boolean>((resolve) => {
          let settled = false;
          const finish = (ok: boolean) => {
            if (settled) return;
            settled = true;
            resolve(ok);
          };

          targetVideo.onloadedmetadata = async () => {
            if (
              !isMountedRef.current ||
              !videoRef.current ||
              myEpoch !== requestEpochRef.current
            ) {
              finish(false);
              return;
            }
            try {
              if (videoRef.current.paused) {
                const p = videoRef.current.play();
                playPromiseRef.current = p;
                await p;
                if (playPromiseRef.current === p) {
                  playPromiseRef.current = null;
                }
              }
              if (!isMountedRef.current || myEpoch !== requestEpochRef.current) {
                finish(false);
                return;
              }
              setError(null);
              setIsRunning(true);
              onReady?.();
              finish(true);
            } catch (playErr: unknown) {
              playPromiseRef.current = null;
              if (
                playErr instanceof DOMException &&
                playErr.name === "AbortError"
              ) {
                finish(false);
                return;
              }
              console.error("ビデオ再生失敗:", playErr);
              if (isMountedRef.current) {
                setError("カメラ映像の再生に失敗しました");
              }
              finish(false);
            }
          };

          targetVideo.srcObject = stream;
          // すでにメタデータが読み込まれている環境向けのフォールバック
          if (targetVideo.readyState >= 1) {
            void targetVideo.onloadedmetadata(new Event("loadedmetadata"));
          }
        });
      } catch (err) {
        if (!isMountedRef.current || myEpoch !== requestEpochRef.current) {
          return false;
        }
        console.error("カメラ起動失敗:", err);
        setError(
          "カメラ起動失敗 (権限または他アプリでの使用状況を確認してください)"
        );
        setIsRunning(false);
        return false;
      }
    },
    []
  );

  return { videoRef, isRunning, startCamera, stopCamera, error };
}
