// tests/reflection_regression_test.ts — TSD.ReflectionArchive 空({})・無効化継承の回帰テスト
import assert from "node:assert/strict";
import { test } from "bun:test";
import { CanvasRenderer, RichKeynoteExtractor } from "../src/index.ts";
import type { IwaData, ReflectionStyle } from "../src/types.ts";
import {
  buildIwaBytes,
  buildKeyContainer,
  createSpyCanvasClass,
  loadRealIworkRuntime,
  makeMinimalPngBytes,
} from "./iwa_test_harness.ts";

const ref = (identifier: number | bigint) => ({ identifier });

test("RichKeynoteExtractor: 空の TSD.ReflectionArchive ({}) は無効として reflection=null に解決し親の反射もクリアする", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  globalThis.ManabaExtIworkParser = rt.parser;

  try {
    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(10), ref(11), ref(12)] } }] },
      {
        id: 10,
        messages: [
          {
            type: 3004,
            data: {
              super: {
                geometry: { position: { x: 40, y: 40 }, size: { width: 120, height: 80 } },
              },
              style: ref(20),
            },
          },
        ],
      },
      {
        id: 11,
        messages: [
          {
            type: 3004,
            data: {
              super: {
                geometry: { position: { x: 220, y: 40 }, size: { width: 120, height: 80 } },
              },
              style: ref(22),
            },
          },
        ],
      },
      {
        id: 12,
        messages: [
          {
            type: 3005,
            data: {
              super: {
                geometry: { position: { x: 400, y: 40 }, size: { width: 120, height: 80 } },
              },
              style: ref(23),
              data: { identifier: 501 },
            },
          },
        ],
      },
      {
        id: 20,
        messages: [
          {
            type: 3015,
            data: {
              shapeProperties: {
                fill: { color: { r: 0.2, g: 0.4, b: 0.8, a: 1 } },
                reflection: {},
              },
            },
          },
        ],
      },
      {
        id: 21,
        messages: [
          {
            type: 3015,
            data: {
              shapeProperties: {
                fill: { color: { r: 0.8, g: 0.2, b: 0.2, a: 1 } },
                reflection: { opacity: 0.5 },
              },
            },
          },
        ],
      },
      {
        id: 22,
        messages: [
          {
            type: 3015,
            data: {
              super: { parent: ref(21) },
              shapeProperties: {
                reflection: {},
              },
            },
          },
        ],
      },
      {
        id: 23,
        messages: [
          {
            type: 3016,
            data: {
              mediaProperties: {
                reflection: {},
              },
            },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, {
      iwaFiles: { "Index/Slide.iwa": iwa },
      extraFiles: { "Data/photo-501.png": makeMinimalPngBytes() },
    });

    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    const items = doc.scenes[0].items as IwaData[];
    const shapeEmpty = items.find((i) => i.id === "10");
    const shapeCleared = items.find((i) => i.id === "11");
    const imageEmpty = items.find((i) => i.id === "12");

    assert.equal(shapeEmpty?.shapeStyle.reflection, null);
    assert.equal(shapeCleared?.shapeStyle.reflection, null);
    assert.equal(imageEmpty?.mediaStyle, null);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
  }
});

test("CanvasRenderer: reflection に opacity 未設定 ({}) が渡されても反転反射を描画しない", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const res = await CanvasRenderer.renderDocumentToPdf({
      scenes: [
        {
          width: 800,
          height: 600,
          items: [
            {
              id: "shape-empty-reflection",
              kind: "shape",
              zIndex: 0,
              x: 100,
              y: 100,
              width: 120,
              height: 80,
              angle: 0,
              shapeStyle: {
                fillColor: "rgba(0, 120, 240, 1)",
                reflection: {} as ReflectionStyle,
              },
            },
          ],
        },
      ],
    });
    assert.equal(res.ok, true);
    const flipOps = ops.filter((o) => o.type === "scale" && o.sx === 1 && o.sy === -1);
    assert.equal(flipOps.length, 0);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});
