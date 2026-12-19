// ============================================================
// lib/rppg.ts
// 頬12点ROIから領域平均RGB（leftCheek / rightCheek / bothCheeks）を抽出
// ============================================================

import type { RGB, RppgRegionAverages } from "../types";

interface Landmark {
  x: number;
  y: number;
}

const LEFT_CHEEK_IDXS = [330, 347, 348, 280, 266, 425];
const RIGHT_CHEEK_IDXS = [101, 118, 119, 50, 36, 205];

const REGION_SIZE = 20;
const HALF = REGION_SIZE / 2;

function avgRGB(rgbs: RGB[]): RGB {
  if (rgbs.length === 0) return { r: 0, g: 0, b: 0 };
  return {
    r: Math.round(rgbs.reduce((s, c) => s + c.r, 0) / rgbs.length),
    g: Math.round(rgbs.reduce((s, c) => s + c.g, 0) / rgbs.length),
    b: Math.round(rgbs.reduce((s, c) => s + c.b, 0) / rgbs.length),
  };
}

/**
 * 1回の getImageData で左右頬各6点（計12点）の20x20px矩形平均を計算し、
 * WebSocket 送信用に領域平均（leftCheek / rightCheek / bothCheeks）のみ返却する。
 * 画面外・欠損ランドマークは平均計算から除外し、全点が無効な場合は null を返す。
 */
export function extractRppgRegionAverages(
  ctx: CanvasRenderingContext2D,
  lm: Landmark[]
): RppgRegionAverages | null {
  const canvasW = ctx.canvas.width;
  const canvasH = ctx.canvas.height;
  if (canvasW <= 0 || canvasH <= 0) return null;

  const allIdxs = [...LEFT_CHEEK_IDXS, ...RIGHT_CHEEK_IDXS];

  const rects = allIdxs.map((idx) => {
    const pt = lm[idx];
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
    const rawX1 = Math.round(pt.x * canvasW - HALF);
    const rawY1 = Math.round(pt.y * canvasH - HALF);
    const x1 = Math.max(0, rawX1);
    const y1 = Math.max(0, rawY1);
    const x2 = Math.min(canvasW, rawX1 + REGION_SIZE);
    const y2 = Math.min(canvasH, rawY1 + REGION_SIZE);
    const cw = x2 - x1;
    const ch = y2 - y1;
    if (cw <= 0 || ch <= 0) return null;
    return { cx: x1, cy: y1, cw, ch };
  });

  const validRects = rects.filter(
    (r): r is { cx: number; cy: number; cw: number; ch: number } => r !== null
  );
  if (validRects.length === 0) return null;

  const rgbMap = new Map<number, RGB>();

  let minX = canvasW;
  let minY = canvasH;
  let maxX = 0;
  let maxY = 0;

  for (const r of validRects) {
    if (r.cx < minX) minX = r.cx;
    if (r.cy < minY) minY = r.cy;
    if (r.cx + r.cw > maxX) maxX = r.cx + r.cw;
    if (r.cy + r.ch > maxY) maxY = r.cy + r.ch;
  }

  const bboxW = maxX - minX;
  const bboxH = maxY - minY;
  if (bboxW <= 0 || bboxH <= 0) return null;

  const imgData = ctx.getImageData(minX, minY, bboxW, bboxH);
  const data = imgData.data;
  const stride = bboxW * 4;

  allIdxs.forEach((idx, i) => {
    const rect = rects[i];
    if (!rect) return;

    const localX = rect.cx - minX;
    const localY = rect.cy - minY;
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    const count = rect.cw * rect.ch;

    for (let dy = 0; dy < rect.ch; dy++) {
      const rowOffset = (localY + dy) * stride + localX * 4;
      for (let dx = 0; dx < rect.cw; dx++) {
        const pxOffset = rowOffset + dx * 4;
        rSum += data[pxOffset];
        gSum += data[pxOffset + 1];
        bSum += data[pxOffset + 2];
      }
    }

    rgbMap.set(idx, {
      r: Math.round(rSum / count),
      g: Math.round(gSum / count),
      b: Math.round(bSum / count),
    });
  });

  const leftRgbs = LEFT_CHEEK_IDXS.map((idx) => rgbMap.get(idx)).filter(
    (c): c is RGB => c !== undefined
  );
  const rightRgbs = RIGHT_CHEEK_IDXS.map((idx) => rgbMap.get(idx)).filter(
    (c): c is RGB => c !== undefined
  );
  const bothRgbs = [...leftRgbs, ...rightRgbs];

  if (bothRgbs.length === 0) return null;

  const leftCheek = avgRGB(leftRgbs);
  const rightCheek = avgRGB(rightRgbs);
  const bothCheeks = avgRGB(bothRgbs);

  return {
    leftCheek,
    rightCheek,
    bothCheeks,
  };
}
