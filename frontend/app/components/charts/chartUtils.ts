// ============================================================
// components/charts/chartUtils.ts
// 4種 SVG 時系列チャート共通のレスポンシブ計測・ホバー座標解決・時間整形ヘルパー
// ============================================================

"use client";

import { useEffect, useState } from "react";
import type React from "react";

export interface ContainerSize {
  width: number;
  height: number;
}

/** 要素の実際の幅・高さを ResizeObserver で監視し、全 PC 画面サイズで歪みのない SVG 描画を行う */
export function useContainerSize(
  ref: React.RefObject<HTMLDivElement | null>,
  fallback: ContainerSize = { width: 540, height: 120 }
): ContainerSize {
  const [size, setSize] = useState<ContainerSize>(fallback);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const update = () => {
      const rect = el.getBoundingClientRect();
      const nextW = Math.max(220, Math.floor(rect.width));
      const nextH = Math.max(76, Math.floor(rect.height));
      setSize((prev) =>
        prev.width === nextW && prev.height === nextH
          ? prev
          : { width: nextW, height: nextH }
      );
    };

    update();
    if (typeof ResizeObserver === "undefined") return;

    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);

  return size;
}

/** アクティブ経過秒 (sec) を MM:SS 形式で表示する */
export function formatElapsedMmSs(sec: number): string {
  const sTotal = Math.max(0, Math.round(sec));
  const m = Math.floor(sTotal / 60);
  const s = sTotal % 60;
  return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

/** SVG マウス移動イベントから直近データ点インデックスを解決する */
export function resolveHoverIndex(
  e: React.MouseEvent<SVGSVGElement>,
  svgWidth: number,
  padLeft: number,
  innerWidth: number,
  pointCount: number
): number | null {
  if (pointCount <= 0) return null;
  const rect = e.currentTarget.getBoundingClientRect();
  if (rect.width <= 0) return null;
  const relX = ((e.clientX - rect.left) / rect.width) * svgWidth;
  const ratio = Math.max(0, Math.min(1, (relX - padLeft) / innerWidth));
  return Math.round(ratio * (pointCount - 1));
}

/** ホバーツールチップがカード枠外にはみ出さないように左位置 (%) をクランプする */
export function clampTooltipLeftPct(svgX: number, svgWidth: number): number {
  const rawPct = (svgX / Math.max(1, svgWidth)) * 100;
  return Math.max(16, Math.min(84, rawPct));
}
