// ============================================================
// lib/backendUrls.ts
// バックエンド HTTP (/health) および WebSocket (/ws/rppg) URL 解決
// ============================================================

export function getBackendHttpUrl(): string {
  const raw = process.env.NEXT_PUBLIC_BACKEND_HTTP_URL?.trim();
  if (raw) {
    return raw.replace(/\/+$/, "");
  }
  const wsRaw = process.env.NEXT_PUBLIC_BACKEND_WS_URL?.trim();
  if (wsRaw) {
    return wsRaw
      .replace(/^wss:/, "https:")
      .replace(/^ws:/, "http:")
      .replace(/\/ws\/rppg\/?$/, "")
      .replace(/\/+$/, "");
  }
  return "http://localhost:8080";
}

export function getBackendWsUrl(): string {
  const wsRaw = process.env.NEXT_PUBLIC_BACKEND_WS_URL?.trim();
  if (wsRaw) {
    return wsRaw.replace(/\/+$/, "");
  }
  const httpUrl = getBackendHttpUrl();
  const wsBase = httpUrl
    .replace(/^https:/, "wss:")
    .replace(/^http:/, "ws:");
  return `${wsBase}/ws/rppg`;
}
