import assert from "node:assert/strict";
import test from "node:test";
import {
  clampTooltipLeftPct,
  formatElapsedMmSs,
  resolveHoverIndexByTime,
} from "../app/components/charts/chartUtils.ts";
import {
  getBackendHttpUrl,
  getBackendWsUrl,
} from "../app/lib/backendUrls.ts";
import { extractRppgRegionAverages } from "../app/lib/rppg.ts";

const LEFT_CHEEK_IDXS = [330, 347, 348, 280, 266, 425];
const RIGHT_CHEEK_IDXS = [101, 118, 119, 50, 36, 205];
const ALL_CHEEK_IDXS = [...LEFT_CHEEK_IDXS, ...RIGHT_CHEEK_IDXS];

function makeUniformCanvasCtx(width, height, fill) {
  return {
    canvas: { width, height },
    getImageData: (_x, _y, bw, bh) => {
      const data = new Uint8ClampedArray(bw * bh * 4);
      for (let i = 0; i < bw * bh; i++) {
        data[i * 4] = fill.r;
        data[i * 4 + 1] = fill.g;
        data[i * 4 + 2] = fill.b;
        data[i * 4 + 3] = 255;
      }
      return { data };
    },
  };
}

test("extractRppgRegionAverages computes averages and excludes out-of-bounds points", () => {
  const ctx = makeUniformCanvasCtx(640, 480, { r: 180, g: 140, b: 120 });

  // All 12 landmarks valid
  const allValid = [];
  for (const idx of ALL_CHEEK_IDXS) {
    allValid[idx] = { x: 0.5, y: 0.5 };
  }
  assert.deepEqual(extractRppgRegionAverages(ctx, allValid), {
    leftCheek: { r: 180, g: 140, b: 120 },
    rightCheek: { r: 180, g: 140, b: 120 },
    bothCheeks: { r: 180, g: 140, b: 120 },
  });

  // Partial out-of-bounds on 4 edges does not pollute average with {0,0,0}
  const partial = [];
  partial[330] = { x: -0.5, y: 0.5 };
  partial[347] = { x: 0.5, y: -0.5 };
  partial[348] = { x: 1.5, y: 0.5 };
  partial[280] = { x: 0.5, y: 0.5 };
  partial[266] = { x: 0.5, y: 0.5 };
  partial[425] = { x: 0.5, y: 0.5 };
  for (const idx of RIGHT_CHEEK_IDXS) {
    partial[idx] = { x: 0.5, y: 0.5 };
  }
  const resPartial = extractRppgRegionAverages(ctx, partial);
  assert.deepEqual(resPartial, {
    leftCheek: { r: 180, g: 140, b: 120 },
    rightCheek: { r: 180, g: 140, b: 120 },
    bothCheeks: { r: 180, g: 140, b: 120 },
  });

  // All landmarks out of bounds returns null
  const noneValid = [];
  for (const idx of ALL_CHEEK_IDXS) {
    noneValid[idx] = { x: -1.0, y: -1.0 };
  }
  assert.equal(extractRppgRegionAverages(ctx, noneValid), null);
});

test("backendUrls resolves defaults and derives HTTP/WS URLs consistently", () => {
  const origHttp = process.env.NEXT_PUBLIC_BACKEND_HTTP_URL;
  const origWs = process.env.NEXT_PUBLIC_BACKEND_WS_URL;
  try {
    delete process.env.NEXT_PUBLIC_BACKEND_HTTP_URL;
    delete process.env.NEXT_PUBLIC_BACKEND_WS_URL;
    assert.equal(getBackendHttpUrl(), "http://localhost:8080");
    assert.equal(getBackendWsUrl(), "ws://localhost:8080/ws/rppg");

    process.env.NEXT_PUBLIC_BACKEND_HTTP_URL = "https://demo.example.com///";
    assert.equal(getBackendHttpUrl(), "https://demo.example.com");
    assert.equal(getBackendWsUrl(), "wss://demo.example.com/ws/rppg");

    delete process.env.NEXT_PUBLIC_BACKEND_HTTP_URL;
    process.env.NEXT_PUBLIC_BACKEND_WS_URL = "wss://ws.example.com/ws/rppg/";
    assert.equal(getBackendHttpUrl(), "https://ws.example.com");
    assert.equal(getBackendWsUrl(), "wss://ws.example.com/ws/rppg");
  } finally {
    if (origHttp === undefined) delete process.env.NEXT_PUBLIC_BACKEND_HTTP_URL;
    else process.env.NEXT_PUBLIC_BACKEND_HTTP_URL = origHttp;
    if (origWs === undefined) delete process.env.NEXT_PUBLIC_BACKEND_WS_URL;
    else process.env.NEXT_PUBLIC_BACKEND_WS_URL = origWs;
  }
});

test("chartUtils formats time, clamps tooltips, and resolves hover index by time axis", () => {
  assert.equal(formatElapsedMmSs(0), "00:00");
  assert.equal(formatElapsedMmSs(65.4), "01:05");
  assert.equal(formatElapsedMmSs(-5), "00:00");

  assert.equal(clampTooltipLeftPct(0, 500), 16);
  assert.equal(clampTooltipLeftPct(500, 500), 84);
  assert.equal(clampTooltipLeftPct(250, 500), 50);

  const pts = [
    { time: 10 },
    { time: 11 },
    { time: 12 },
    { time: 28 },
    { time: 29 },
    { time: 30 },
  ];
  const makeMouseEvent = (clientX) => ({
    clientX,
    currentTarget: {
      getBoundingClientRect: () => ({ left: 0, width: 100 }),
    },
  });

  // x=20% => t=14 => nearest point is t=12 (index 2)
  assert.equal(
    resolveHoverIndexByTime(makeMouseEvent(20), 100, 0, 100, pts, 10, 30),
    2
  );
  // x=75% => t=25 => nearest point is t=28 (index 3)
  assert.equal(
    resolveHoverIndexByTime(makeMouseEvent(75), 100, 0, 100, pts, 10, 30),
    3
  );
  // Edge cases: empty points or non-positive rect width return null
  assert.equal(
    resolveHoverIndexByTime(makeMouseEvent(50), 100, 0, 100, [], 10, 30),
    null
  );
  assert.equal(
    resolveHoverIndexByTime(
      { clientX: 50, currentTarget: { getBoundingClientRect: () => ({ left: 0, width: 0 }) } },
      100,
      0,
      100,
      pts,
      10,
      30
    ),
    null
  );
});

test("extractRppgRegionAverages handles zero-size canvas and NaN landmarks safely", () => {
  const zeroCtx = makeUniformCanvasCtx(0, 0, { r: 100, g: 100, b: 100 });
  const lm = [];
  for (const idx of ALL_CHEEK_IDXS) {
    lm[idx] = { x: 0.5, y: 0.5 };
  }
  assert.equal(extractRppgRegionAverages(zeroCtx, lm), null);

  const validCtx = makeUniformCanvasCtx(640, 480, { r: 150, g: 130, b: 110 });
  const nanLm = [];
  for (const idx of ALL_CHEEK_IDXS) {
    nanLm[idx] = { x: Number.NaN, y: 0.5 };
  }
  assert.equal(extractRppgRegionAverages(validCtx, nanLm), null);
});
