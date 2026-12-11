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

Deno.test("CanvasRenderer: 反射パス・グラフ枠/凡例枠・表罫線・段落枠線が統一ストローク経路を通る", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const res = await CanvasRenderer.renderDocumentToPdf({
      scenes: [{
        width: 1280,
        height: 720,
        items: [
          {
            id: "reflected-dashed",
            kind: "shape",
            zIndex: 0,
            x: 40,
            y: 40,
            width: 120,
            height: 60,
            shapeStyle: {
              fillColor: null,
              strokeColor: "rgba(0, 0, 0, 1)",
              strokeWidth: 3,
              dashPattern: [7, 3],
              dashOffset: 2,
              reflection: { opacity: 0.5 },
            },
          },
          {
            id: "chart-legend-dashed",
            kind: "chart",
            zIndex: 1,
            x: 200,
            y: 40,
            width: 300,
            height: 180,
            chart: {
              type: "bar",
              categories: ["A"],
              series: [{ name: "S1", values: [10] }],
              showLegend: true,
              borderStroke: {
                color: "rgba(10, 20, 30, 1)",
                width: 2,
                dashPattern: [5, 2],
                dashOffset: 1,
              },
              legendStroke: {
                color: "rgba(20, 40, 60, 1)",
                width: 2,
                dashPattern: [4, 2],
              },
            },
          },
          {
            id: "table-chalk-border",
            kind: "table",
            zIndex: 2,
            x: 40,
            y: 260,
            width: 200,
            height: 60,
            rows: [[{
              text: "C1",
              borders: {
                top: {
                  color: "rgba(237, 34, 13, 1)",
                  width: 4,
                  smartStroke: { strokeName: "Chalk2", randomSeed: 3 },
                },
              },
            }]],
          },
          {
            id: "para-chalk-border",
            kind: "text",
            zIndex: 3,
            x: 300,
            y: 260,
            width: 240,
            height: 80,
            geomWidth: 240,
            geomHeight: 80,
            hasExplicitBox: true,
            paragraphs: [{
              align: "left",
              lineHeight: 1.2,
              fontSize: 20,
              paraBorders: 2,
              paraBorderStroke: {
                color: "rgba(37, 99, 235, 1)",
                width: 3,
                smartStroke: { strokeName: "Chalk2", randomSeed: 9 },
              },
              runs: [{ text: "hello", fontSize: 20, color: "#000000" }],
            }],
          },
        ],
      }],
    });
    assert.equal(res.ok, true);

    // 反射3スライスにも dash [7,3] が適用される (本体1 + 反射3 = 計4回)
    const reflDashes = ops.filter((o) =>
      o.type === "setLineDash" && o.dash[0] === 7 && o.dash[1] === 3
    );
    assert.equal(reflDashes.length, 4);

    // グラフの borderStroke [5,2] と legendStroke [4,2] の両方に破線が適用される
    assert.ok(ops.some((o) => o.type === "setLineDash" && o.dash[0] === 5 && o.dash[1] === 2));
    assert.ok(ops.some((o) => o.type === "setLineDash" && o.dash[0] === 4 && o.dash[1] === 2));

    // 表セル罫線(赤 Chalk2) と 段落枠線(青 Chalk2) の両方でブラシ多層ストロークが描画される
    const redChalkStrokes = ops.filter((o) =>
      o.type === "stroke" && o.strokeStyle === "rgba(237, 34, 13, 1)"
    );
    const blueChalkStrokes = ops.filter((o) =>
      o.type === "stroke" && o.strokeStyle === "rgba(37, 99, 235, 1)"
    );
    assert.ok(redChalkStrokes.length >= 4);
    assert.ok(blueChalkStrokes.length >= 4);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});
