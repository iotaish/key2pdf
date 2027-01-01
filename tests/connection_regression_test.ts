// tests/connection_regression_test.ts — 接続線の辺アンカー保持・平行移動オフセット正規化の回帰テスト
import assert from "node:assert/strict";
import { test } from "bun:test";
import { CanvasRenderer, RichKeynoteExtractor } from "../src/index.ts";
import {
  buildIwaBytes,
  buildKeyContainer,
  createSpyCanvasClass,
  loadRealIworkRuntime,
} from "./iwa_test_harness.ts";

const ref = (identifier: number | bigint) => ({ identifier });

test("CanvasRenderer: 接続線の始点が接続元図形の左端に接続している場合は中心へワープしない", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const res = await CanvasRenderer.renderDocumentToPdf({
      scenes: [
        {
          width: 1920,
          height: 1080,
          items: [
            {
              id: "conn-left-edge",
              kind: "connection",
              zIndex: 1,
              x: 319,
              y: 644,
              width: 267,
              height: 348,
              angle: 0,
              // 接続元テキストボックス (左端 x=586, 中心 x=941.5)
              fromBounds: { x: 586, y: 968, width: 711, height: 56, angle: 0 },
              toBounds: null,
              pathInfo: {
                isConnection: true,
                naturalWidth: 267,
                naturalHeight: 348,
                targetWidth: 267,
                targetHeight: 348,
                horizontalFlip: false,
                verticalFlip: false,
                outsetFrom: 0,
                outsetTo: 0,
                elements: [
                  { type: 1, points: [{ x: 267, y: 348 }] },
                  { type: 2, points: [{ x: 90, y: 319 }] },
                  { type: 2, points: [{ x: 0, y: 0 }] },
                ],
              },
              shapeStyle: {
                strokeColor: "rgba(0, 0, 0, 1)",
                strokeWidth: 5,
              },
            },
          ],
        },
      ],
    });
    assert.equal(res.ok, true);

    const moveOp = ops.find((o) => o.type === "moveTo");
    const lineOps = ops.filter((o) => o.type === "lineTo");
    assert.ok(moveOp && lineOps.length > 0);
    // 始点は左端 x=586 付近 (580..587, y=992付近) のまま維持され、中心 (941.5) や下辺にズレないこと
    assert.ok(
      moveOp.x >= 578 && moveOp.x <= 587,
      `expected start near left edge 586, got ${moveOp.x}`,
    );
    assert.ok(moveOp.y >= 980 && moveOp.y <= 1005, `expected start y near 992, got ${moveOp.y}`);
    const maxY = Math.max(moveOp.y, ...lineOps.map((o) => o.y));
    assert.ok(maxY <= 1024, `curve must not drop below fromBounds bottom (maxY=${maxY})`);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("RichKeynoteExtractor: 接続線 path.elements の平行移動オフセットを naturalSize 原点へ正規化する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  globalThis.ManabaExtIworkParser = rt.parser;

  try {
    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(10)] } }] },
      {
        id: 10,
        messages: [
          {
            type: 3009,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 921, y: 644 }, size: { width: 62, height: 108 } },
                },
                style: ref(20),
                pathsource: {
                  connectionLinePathSource: {
                    super: {
                      naturalSize: { width: 227, height: 106 },
                      path: {
                        elements: [
                          { type: 1, points: [{ x: 232, y: 106 }] },
                          { type: 2, points: [{ x: 43, y: 101 }] },
                          { type: 2, points: [{ x: 5, y: 0 }] },
                        ],
                      },
                    },
                  },
                },
              },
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
                stroke: { color: { r: 0, g: 0, b: 0, a: 1 }, width: 4 },
              },
            },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Index/Slide.iwa": iwa } });
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    const conn = doc.scenes[0].items.find((i) => i.kind === "connection");
    assert.ok(conn && conn.kind === "connection");
    // minX=5 がシフトされ、右端 232->227, 左端 5->0 となること
    assert.equal(conn.pathInfo.elements[0].points[0].x, 227);
    assert.equal(conn.pathInfo.elements[2].points[0].x, 0);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
  }
});
