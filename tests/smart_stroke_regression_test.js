// tests/smart_stroke_regression_test.js — smartStroke プロシージャルブラシ描画の回帰テスト
import assert from "node:assert/strict";
import { createSpyCanvasClass } from "./iwa_test_harness.js";
import "./load_key2pdf.js";

const { CanvasRenderer } = globalThis.Key2Pdf;

Deno.test("CanvasRenderer: smartStroke(Chalk2) は明示 dash 無し時に多重ジッター芯線と粒状グレインを決定的に描画する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  const doc = {
    scenes: [{
      width: 800,
      height: 600,
      items: [{
        id: "chalk-rect",
        kind: "shape",
        zIndex: 0,
        x: 100,
        y: 120,
        width: 122,
        height: 72,
        shapeStyle: {
          fillColor: null,
          strokeColor: "rgba(238, 34, 12, 1)",
          strokeWidth: 8,
          smartStroke: { strokeName: "Chalk2", randomSeed: null },
        },
      }],
    }],
  };

  try {
    const res1 = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res1.ok, true);
    const ops1 = ops.splice(0, ops.length);

    // 決定的再現性: 2回目の描画結果が完全に一致すること
    const res2 = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res2.ok, true);
    const ops2 = ops.splice(0, ops.length);

    const strokes1 = ops1.filter((o) => o.type === "stroke");
    const fills1 = ops1.filter((o) => o.type === "fill");
    const rects1 = ops1.filter((o) => o.type === "rect");
    const dashOps1 = ops1.filter((o) => o.type === "setLineDash" && o.dash.length > 0);

    // 既存の dashOps 契約を維持しつつ (1回のみ)、下地 (alpha=0.2) + 3パスのブラシ芯線 + 粒状グレインが描かれる
    assert.equal(dashOps1.length, 1);
    assert.equal(strokes1.length, 4);
    assert.ok(Math.abs(strokes1[0].globalAlpha - 0.2) < 1e-6);
    assert.ok(strokes1[1].lineWidth < 8);
    assert.equal(fills1.length, 1);
    assert.ok(rects1.length >= 10);

    const strokes2 = ops2.filter((o) => o.type === "stroke");
    const rects2 = ops2.filter((o) => o.type === "rect");
    assert.deepEqual(strokes1, strokes2);
    assert.deepEqual(rects1, rects2);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

Deno.test("CanvasRenderer: 明示 dashPattern がある場合は smartStroke ブラシを重ね描きしない", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const res = await CanvasRenderer.renderDocumentToPdf({
      scenes: [{
        width: 800,
        height: 600,
        items: [{
          id: "dash-override",
          kind: "shape",
          zIndex: 0,
          x: 50,
          y: 50,
          width: 200,
          height: 0,
          shapeStyle: {
            strokeColor: "rgba(0, 0, 0, 1)",
            strokeWidth: 4,
            dashPattern: [6, 4],
            smartStroke: { strokeName: "Chalk2", randomSeed: 7 },
          },
        }],
      }],
    });
    assert.equal(res.ok, true);
    const strokes = ops.filter((o) => o.type === "stroke");
    assert.equal(strokes.length, 1);
    assert.equal(strokes[0].globalAlpha, 1);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

Deno.test("CanvasRenderer: smartStroke(Chalk2) は直線(isLine)の filled/open 矢尻にもブラシ質感を描画する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  const openChevron = [
    { type: 1, points: [{ x: 0, y: 0 }] },
    { type: 2, points: [{ x: 3, y: 5 }] },
    { type: 2, points: [{ x: 6, y: 0 }] },
  ];

  const doc = {
    scenes: [{
      width: 800,
      height: 600,
      items: [{
        id: "chalk-line-arrows",
        kind: "shape",
        zIndex: 0,
        x: 100,
        y: 250,
        width: 400,
        height: 0,
        isLine: true,
        shapeStyle: {
          strokeColor: "rgba(237, 34, 13, 1)",
          strokeWidth: 8,
          smartStroke: { strokeName: "Chalk2", randomSeed: 11 },
          tailLineEnd: {
            identifier: "open arrow",
            isFilled: false,
            endPoint: { x: 3, y: 5 },
            elements: openChevron,
          },
          headLineEnd: {
            identifier: "simple arrow",
            isFilled: true,
          },
        },
      }],
    }],
  };

  try {
    const res1 = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res1.ok, true);
    const ops1 = ops.splice(0, ops.length);

    const res2 = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res2.ok, true);
    const ops2 = ops.splice(0, ops.length);

    const strokes1 = ops1.filter((o) => o.type === "stroke");
    const fills1 = ops1.filter((o) => o.type === "fill");
    const clips1 = ops1.filter((o) => o.type === "clip");
    const rects1 = ops1.filter((o) => o.type === "rect");

    // 軸線 (4) + open矢尻 (4) + filled矢尻輪郭ブラシ (3) = 11 ストローク
    assert.ok(strokes1.length >= 11, `expected >= 11 strokes, got ${strokes1.length}`);
    // filled 矢尻はクリップ内で下地塗り + 粒状ダブ塗り + 輪郭グレインを行う
    assert.ok(clips1.length >= 1, `expected clip for filled chalk arrow, got ${clips1.length}`);
    assert.ok(
      fills1.length >= 3,
      `expected >= 3 fills (base + dabs + grain), got ${fills1.length}`,
    );
    assert.ok(rects1.length >= 20, `expected chalk grain rects, got ${rects1.length}`);

    assert.deepEqual(strokes1, ops2.filter((o) => o.type === "stroke"));
    assert.deepEqual(rects1, ops2.filter((o) => o.type === "rect"));
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

Deno.test("CanvasRenderer: connection 接続線にも smartStroke(Chalk2) と終点矢尻ブラシが適用される", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  const openChevron = [
    { type: 1, points: [{ x: 0, y: 0 }] },
    { type: 2, points: [{ x: 3, y: 5 }] },
    { type: 2, points: [{ x: 6, y: 0 }] },
  ];

  const doc = {
    scenes: [{
      width: 800,
      height: 600,
      items: [{
        id: "chalk-connection",
        kind: "connection",
        zIndex: 0,
        x: 100,
        y: 180,
        width: 260,
        height: 40,
        pathInfo: {
          naturalWidth: 260,
          naturalHeight: 40,
          elements: [
            { type: 1, points: [{ x: 0, y: 0 }] },
            { type: 2, points: [{ x: 130, y: 20 }] },
            { type: 2, points: [{ x: 260, y: 40 }] },
          ],
        },
        shapeStyle: {
          strokeColor: "rgba(237, 34, 13, 1)",
          strokeWidth: 6,
          smartStroke: { strokeName: "Chalk2", randomSeed: 5 },
          tailLineEnd: {
            identifier: "open arrow",
            isFilled: false,
            endPoint: { x: 3, y: 5 },
            elements: openChevron,
          },
          headLineEnd: {
            identifier: "simple arrow",
            isFilled: true,
          },
        },
      }],
    }],
  };

  try {
    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const strokes = ops.filter((o) => o.type === "stroke");
    const fills = ops.filter((o) => o.type === "fill");
    const clips = ops.filter((o) => o.type === "clip");
    const rects = ops.filter((o) => o.type === "rect");

    // 接続線軸線にも alpha=0.2 下地 + 3 パスブラシが描画され、両端矢尻にも適用される
    assert.ok(strokes.some((s) => Math.abs(s.globalAlpha - 0.2) < 1e-6));
    assert.ok(strokes.length >= 11, `expected >= 11 strokes, got ${strokes.length}`);
    assert.ok(clips.length >= 1);
    assert.ok(fills.length >= 3);
    assert.ok(rects.length >= 20);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

Deno.test("CanvasRenderer: isLine の strokeCap / miterLimit および open 矢尻の lineCap が style を反映する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  const openChevron = [
    { type: 1, points: [{ x: 0, y: 0 }] },
    { type: 2, points: [{ x: 3, y: 5 }] },
    { type: 2, points: [{ x: 6, y: 0 }] },
  ];

  try {
    const res = await CanvasRenderer.renderDocumentToPdf({
      scenes: [{
        width: 800,
        height: 600,
        items: [{
          id: "styled-line-arrow",
          kind: "shape",
          zIndex: 0,
          x: 80,
          y: 200,
          width: 240,
          height: 0,
          isLine: true,
          shapeStyle: {
            strokeColor: "rgba(15, 23, 42, 1)",
            strokeWidth: 4,
            strokeCap: "square",
            miterLimit: 6,
            headLineEnd: {
              identifier: "open arrow",
              isFilled: false,
              endPoint: { x: 3, y: 5 },
              elements: openChevron,
            },
          },
        }],
      }],
    });
    assert.equal(res.ok, true);
    const strokes = ops.filter((o) => o.type === "stroke");
    assert.equal(strokes.length, 2);
    assert.equal(strokes[0].lineCap, "square");
    assert.equal(strokes[0].miterLimit, 6);
    assert.equal(strokes[1].lineCap, "square");
    assert.equal(strokes[1].miterLimit, 6);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});
