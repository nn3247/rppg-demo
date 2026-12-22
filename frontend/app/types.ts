// ============================================================
// app/types.ts
// rPPG リアルタイム心拍数デモ 共通型定義
// ============================================================

export interface RGB {
  r: number;
  g: number;
  b: number;
}

/** バックエンドへ送信する頬 ROI 領域平均 RGB */
export interface RppgRegionAverages {
  leftCheek: RGB;
  rightCheek: RGB;
  bothCheeks: RGB;
}

/** WebSocket frames 配列内の 1 フレーム（ランドマーク座標は送信しない） */
export interface RppgFramePayload {
  time: number;
  client_epoch_ms: number;
  client_perf_ms: number;
  face_detected: boolean;
  rppg: RppgRegionAverages | null;
}

/** Server -> Client WebSocket メッセージ */
export interface WsReadyMessage {
  type: "ready";
  session_id: string;
  window_sec: number;
  warmup_sec: number;
  stride_sec: number;
  pause_timeout_sec?: number;
}

export interface WsStatusMessage {
  type: "status";
  status: string;
  total_paused_ms: number;
}

export interface WsWarmupMessage {
  type: "warmup";
  elapsed_sec: number;
  required_sec: number;
}

export interface WsRppgResultMessage {
  type: "rppg_result";
  time: number;
  bpm: number | null;
  details: {
    raw_bpm: number | null;
    snr_db: number | null;
    selected_roi: string | null;
    valid_frame_ratio: number;
  };
  process_ms: number;
}

export interface WsWarningMessage {
  type: "warning";
  code: string;
  message: string;
}

export interface WsErrorMessage {
  type: "error";
  code: string;
  message: string;
}

export interface WsPongMessage {
  type: "pong";
  timestamp_ms: number | null;
}

export type ServerWsMessage =
  | WsReadyMessage
  | WsStatusMessage
  | WsWarmupMessage
  | WsRppgResultMessage
  | WsWarningMessage
  | WsErrorMessage
  | WsPongMessage;

/** 心拍数時系列グラフ描画用の 1 点 */
export interface ChartPoint {
  time: number;
  bpm: number | null;
  snr_db: number | null;
  valid_frame_ratio: number;
}

export type SessionPhase =
  | "idle"
  | "connecting"
  | "warmup"
  | "measuring"
  | "paused"
  | "error";

export type BackendWarmupState = "idle" | "warming" | "ready" | "error";
