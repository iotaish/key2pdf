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
