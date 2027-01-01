// tests/smart_stroke_regression_test.ts — smartStroke プロシージャルブラシ描画の回帰テスト
import assert from "node:assert/strict";
import { test } from "bun:test";
import { CanvasRenderer, RichKeynoteExtractor } from "../src/index.ts";
import type { ExtractedDocument, SceneItem, ShapeStyle, TableBorderSide } from "../src/types.ts";
import {
  createMockObjects,
  createMockParser,
  createSpyCanvasClass,
  requireItem,
} from "./iwa_test_harness.ts";

test("CanvasRenderer: smartStroke(Chalk2) は明示 dash 無し時に多重ジッター芯線と粒状グレインを決定的に描画する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  const doc: ExtractedDocument = {
    scenes: [
      {
        width: 800,
        height: 600,
        items: [
          {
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
          },
        ],
      },
    ],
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

    // 振る舞い不変条件: 単発均一線ではなく複数パスのブラシ芯線（細線含む）と粒状グレインが描画される
    assert.ok(strokes1.length >= 2, `expected multi-pass strokes, got ${strokes1.length}`);
    assert.ok(
      strokes1.some((s) => s.lineWidth < 8),
      "ブラシ芯線の細線パスが含まれること",
    );
    assert.ok(fills1.length >= 1, "粒状グレインの塗りが描画されること");
    assert.ok(rects1.length >= 10, `expected chalk grain rects, got ${rects1.length}`);

    const strokes2 = ops2.filter((o) => o.type === "stroke");
    const rects2 = ops2.filter((o) => o.type === "rect");
    assert.deepEqual(strokes1, strokes2);
    assert.deepEqual(rects1, rects2);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: 明示 dashPattern がある場合は smartStroke ブラシを重ね描きしない", async () => {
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
            },
          ],
        },
      ],
    });
    assert.equal(res.ok, true);
    const strokes = ops.filter((o) => o.type === "stroke");
    assert.equal(strokes.length, 1);
    assert.equal(strokes[0].globalAlpha, 1);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: smartStroke(Chalk2) は直線(isLine)の filled/open 矢尻にもブラシ質感を描画する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  const openChevron = [
    { type: 1, points: [{ x: 0, y: 0 }] },
    { type: 2, points: [{ x: 3, y: 5 }] },
    { type: 2, points: [{ x: 6, y: 0 }] },
  ];

  const doc: ExtractedDocument = {
    scenes: [
      {
        width: 800,
        height: 600,
        items: [
          {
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
          },
        ],
      },
    ],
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

    assert.deepEqual(
      strokes1,
      ops2.filter((o) => o.type === "stroke"),
    );
    assert.deepEqual(
      rects1,
      ops2.filter((o) => o.type === "rect"),
    );
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: connection 接続線にも smartStroke(Chalk2) と終点矢尻ブラシが適用される", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  const openChevron = [
    { type: 1, points: [{ x: 0, y: 0 }] },
    { type: 2, points: [{ x: 3, y: 5 }] },
    { type: 2, points: [{ x: 6, y: 0 }] },
  ];

  const doc: ExtractedDocument = {
    scenes: [
      {
        width: 800,
        height: 600,
        items: [
          {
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
          },
        ],
      },
    ],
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

test("CanvasRenderer: isLine の strokeCap / miterLimit および open 矢尻の lineCap が style を反映する", async () => {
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
      scenes: [
        {
          width: 800,
          height: 600,
          items: [
            {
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
            },
          ],
        },
      ],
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

test("CanvasRenderer: 反射パス・グラフ枠/凡例枠・表罫線・段落枠線が統一ストローク経路を通る", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const res = await CanvasRenderer.renderDocumentToPdf({
      scenes: [
        {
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
              rows: [
                [
                  {
                    text: "C1",
                    borders: {
                      top: {
                        color: "rgba(237, 34, 13, 1)",
                        width: 4,
                        smartStroke: { strokeName: "Chalk2", randomSeed: 3 },
                      },
                    },
                  },
                ],
              ],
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
              paragraphs: [
                {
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
                },
              ],
            },
          ],
        },
      ],
    });
    assert.equal(res.ok, true);

    // 反射3スライスにも dash [7,3] が適用される (本体1 + 反射3 = 計4回)
    const reflDashes = ops.filter(
      (o) => o.type === "setLineDash" && o.dash[0] === 7 && o.dash[1] === 3,
    );
    assert.equal(reflDashes.length, 4);

    // グラフの borderStroke [5,2] と legendStroke [4,2] の両方に破線が適用される
    assert.ok(ops.some((o) => o.type === "setLineDash" && o.dash[0] === 5 && o.dash[1] === 2));
    assert.ok(ops.some((o) => o.type === "setLineDash" && o.dash[0] === 4 && o.dash[1] === 2));

    // 表セル罫線(赤 Chalk2) と 段落枠線(青 Chalk2) の両方でブラシ多層ストロークが描画される
    const redChalkStrokes = ops.filter(
      (o) => o.type === "stroke" && o.strokeStyle === "rgba(237, 34, 13, 1)",
    );
    const blueChalkStrokes = ops.filter(
      (o) => o.type === "stroke" && o.strokeStyle === "rgba(37, 99, 235, 1)",
    );
    assert.ok(redChalkStrokes.length >= 4);
    assert.ok(blueChalkStrokes.length >= 4);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: 線スタイル × 描画要素の直交組み合わせマトリクスを検証する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  const openChevron = [
    { type: 1, points: [{ x: 0, y: 0 }] },
    { type: 2, points: [{ x: 3, y: 5 }] },
    { type: 2, points: [{ x: 6, y: 0 }] },
  ];

  const styleVariants: Array<{
    name: string;
    shapeStyle: ShapeStyle;
    compactStroke: TableBorderSide;
  }> = [
    {
      name: "solid",
      shapeStyle: {
        fillColor: null,
        strokeColor: "rgba(17, 24, 39, 1)",
        strokeWidth: 4,
      },
      compactStroke: {
        color: "rgba(17, 24, 39, 1)",
        width: 4,
        dashPattern: null,
      },
    },
    {
      name: "dashed",
      shapeStyle: {
        fillColor: null,
        strokeColor: "rgba(17, 24, 39, 1)",
        strokeWidth: 4,
        dashPattern: [8, 3],
        dashOffset: 2,
      },
      compactStroke: {
        color: "rgba(17, 24, 39, 1)",
        width: 4,
        dashPattern: [8, 3],
        dashOffset: 2,
      },
    },
    {
      name: "chalk",
      shapeStyle: {
        fillColor: null,
        strokeColor: "rgba(17, 24, 39, 1)",
        strokeWidth: 4,
        smartStroke: { strokeName: "Chalk2", randomSeed: 19 },
      },
      compactStroke: {
        color: "rgba(17, 24, 39, 1)",
        width: 4,
        dashPattern: null,
        smartStroke: { strokeName: "Chalk2", randomSeed: 19 },
      },
    },
  ];

  const elementBuilders: Array<{
    name: string;
    build: (v: (typeof styleVariants)[number]) => SceneItem;
  }> = [
    {
      name: "line-with-arrows",
      build: (v) => ({
        id: `line-${v.name}`,
        kind: "shape",
        zIndex: 0,
        x: 60,
        y: 120,
        width: 240,
        height: 0,
        isLine: true,
        shapeStyle: {
          ...v.shapeStyle,
          headLineEnd: { identifier: "simple arrow", isFilled: true },
          tailLineEnd: {
            identifier: "open arrow",
            isFilled: false,
            endPoint: { x: 3, y: 5 },
            elements: openChevron,
          },
        },
      }),
    },
    {
      name: "connection-with-arrows",
      build: (v) => ({
        id: `conn-${v.name}`,
        kind: "connection",
        zIndex: 0,
        x: 60,
        y: 120,
        width: 240,
        height: 40,
        pathInfo: {
          naturalWidth: 240,
          naturalHeight: 40,
          elements: [
            { type: 1, points: [{ x: 0, y: 0 }] },
            { type: 2, points: [{ x: 240, y: 40 }] },
          ],
        },
        shapeStyle: {
          ...v.shapeStyle,
          headLineEnd: { identifier: "simple arrow", isFilled: true },
          tailLineEnd: {
            identifier: "open arrow",
            isFilled: false,
            endPoint: { x: 3, y: 5 },
            elements: openChevron,
          },
        },
      }),
    },
    {
      name: "shape-with-reflection",
      build: (v) => ({
        id: `shape-${v.name}`,
        kind: "shape",
        zIndex: 0,
        x: 60,
        y: 120,
        width: 140,
        height: 70,
        shapeStyle: {
          ...v.shapeStyle,
          reflection: { opacity: 0.5 },
        },
      }),
    },
    {
      name: "chart-border-legend",
      build: (v) => ({
        id: `chart-${v.name}`,
        kind: "chart",
        zIndex: 0,
        x: 60,
        y: 80,
        width: 280,
        height: 160,
        chart: {
          type: "bar",
          categories: ["A"],
          series: [{ name: "S1", values: [5] }],
          showLegend: true,
          borderStroke: v.compactStroke,
          legendStroke: v.compactStroke,
        },
      }),
    },
    {
      name: "table-borders",
      build: (v) => ({
        id: `table-${v.name}`,
        kind: "table",
        zIndex: 0,
        x: 60,
        y: 80,
        width: 200,
        height: 60,
        rows: [
          [
            {
              text: "Cell",
              borders: { top: v.compactStroke, bottom: v.compactStroke },
            },
          ],
        ],
      }),
    },
    {
      name: "para-borders",
      build: (v) => ({
        id: `para-${v.name}`,
        kind: "text",
        zIndex: 0,
        x: 60,
        y: 80,
        width: 220,
        height: 80,
        geomWidth: 220,
        geomHeight: 80,
        hasExplicitBox: true,
        paragraphs: [
          {
            align: "left",
            lineHeight: 1.2,
            fontSize: 18,
            paraBorders: 3,
            paraBorderStroke: v.compactStroke,
            runs: [{ text: "Paragraph", fontSize: 18, color: "#000000" }],
          },
        ],
      }),
    },
  ];

  try {
    for (const styleVar of styleVariants) {
      for (const el of elementBuilders) {
        ops.length = 0;
        const res = await CanvasRenderer.renderDocumentToPdf({
          scenes: [{ width: 800, height: 600, items: [el.build(styleVar)] }],
        });
        assert.equal(res.ok, true, `${styleVar.name} x ${el.name} should render`);

        const strokes = ops.filter(
          (o) =>
            (o.type === "stroke" || o.type === "strokeRect") &&
            o.strokeStyle === "rgba(17, 24, 39, 1)",
        );
        const nonEmptyDashes = ops.filter((o) => o.type === "setLineDash" && o.dash.length > 0);
        assert.ok(strokes.length >= 1, `${styleVar.name} x ${el.name} must draw strokes`);

        if (styleVar.name === "solid") {
          assert.equal(
            nonEmptyDashes.length,
            0,
            `${styleVar.name} x ${el.name} should not set dash`,
          );
        } else if (styleVar.name === "dashed") {
          assert.ok(
            nonEmptyDashes.some((d) => d.dash[0] === 8 && d.dash[1] === 3),
            `${styleVar.name} x ${el.name} must apply [8,3] dash`,
          );
        } else if (styleVar.name === "chalk") {
          assert.ok(
            strokes.length >= 4,
            `${styleVar.name} x ${el.name} must draw multi-pass chalk strokes`,
          );
          assert.ok(
            ops.filter((o) => o.type === "rect").length >= 5,
            `${styleVar.name} x ${el.name} must emit chalk grain rects`,
          );
        }
      }
    }
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("RichKeynoteExtractor & CanvasRenderer: smartStroke の追加ブラシプロファイルと parameterValues / patternOffsetDistance を反映する", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  const objects = createMockObjects([
    [
      "doc",
      {
        messages: [
          {
            info: { type: 2 },
            data: {
              size: { width: 1280, height: 720 },
              slideTree: { slides: [{ identifier: "n1" }] },
            },
          },
        ],
      },
    ],
    ["n1", { messages: [{ info: { type: 4 }, data: { slide: { identifier: "s1" } } }] }],
    [
      "s1",
      {
        messages: [
          {
            info: { type: 5 },
            data: { drawablesZOrder: [{ identifier: "shp1" }] },
          },
        ],
      },
    ],
    [
      "shp1",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 80, y: 80 }, size: { width: 220, height: 80 } },
                },
                style: { identifier: "st1" },
              },
            },
          },
        ],
      },
    ],
    ["k1", { messages: [{ info: { type: 100 }, data: { string: "roughness" } }] }],
    ["v1", { messages: [{ info: { type: 101 }, data: { doubleValue: 1.8 } }] }],
    ["k2", { messages: [{ info: { type: 100 }, data: { string: "grainDensity" } }] }],
    ["v2", { messages: [{ info: { type: 101 }, data: { doubleValue: 0.2 } }] }],
    [
      "st1",
      {
        messages: [
          {
            info: { type: 3015 },
            data: {
              shapeProperties: {
                stroke: {
                  color: { r: 0.1, g: 0.3, b: 0.7, a: 1 },
                  width: 8,
                  smartStroke: {
                    strokeName: "Watercolor",
                    randomSeed: 5,
                    patternOffsetDistance: 4.5,
                    parameterValues: {
                      entries: [
                        { key: { identifier: "k1" }, value: { identifier: "v1" } },
                        { key: { identifier: "k2" }, value: { identifier: "v2" } },
                      ],
                    },
                  },
                },
              },
            },
          },
        ],
      },
    ],
  ]);

  globalThis.ManabaExtIworkParser = createMockParser(objects);

  try {
    const doc = await RichKeynoteExtractor.extractDocument(new Uint8Array([1, 2, 3]));
    const shp = requireItem(doc.scenes[0].items, "shape", (i) => i.id === "shp1");
    assert.deepEqual(shp.shapeStyle.smartStroke?.parameterValues, {
      roughness: 1.8,
      grainDensity: 0.2,
    });

    // Watercolor (4パス+下地1 = 5 strokes) と Calligraphy (2パス+下地1 = 3 strokes) で異なるプロファイルが使われる
    const res1 = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res1.ok, true);
    const wcStrokes = ops.filter((o) => o.type === "stroke");
    const wcRects = ops.filter((o) => o.type === "rect");
    assert.equal(wcStrokes.length, 5);
    assert.ok(wcStrokes[1].lineWidth > 4.5, "Watercolor widthSpread が反映されること");

    ops.length = 0;
    const resCalligraphy = await CanvasRenderer.renderDocumentToPdf({
      scenes: [
        {
          width: 800,
          height: 600,
          items: [
            {
              id: "cal",
              kind: "shape",
              zIndex: 0,
              x: 80,
              y: 80,
              width: 220,
              height: 80,
              shapeStyle: {
                strokeColor: "rgba(0, 0, 0, 1)",
                strokeWidth: 8,
                smartStroke: { strokeName: "CalligraphyPen", randomSeed: 5 },
              },
            },
          ],
        },
      ],
    });
    assert.equal(resCalligraphy.ok, true);
    const calStrokes = ops.filter((o) => o.type === "stroke");
    assert.equal(calStrokes.length, 3);
    assert.ok(calStrokes[1].globalAlpha > wcStrokes[1].globalAlpha);

    // patternOffsetDistance が異なるとグレイン配置が変化する
    ops.length = 0;
    if (shp.shapeStyle.smartStroke) {
      shp.shapeStyle.smartStroke.patternOffsetDistance = 12.5;
    }
    await CanvasRenderer.renderDocumentToPdf(doc);
    const wcRectsMoved = ops.filter((o) => o.type === "rect");
    assert.notDeepEqual(wcRects, wcRectsMoved);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("RichKeynoteExtractor & CanvasRenderer: TSD.StrokePatternArchive.count / frame / patternedStroke を抽出・描画する", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  const objects = createMockObjects([
    [
      "doc",
      {
        messages: [
          {
            info: { type: 2 },
            data: {
              size: { width: 1280, height: 720 },
              slideTree: { slides: [{ identifier: "n1" }] },
            },
          },
        ],
      },
    ],
    ["n1", { messages: [{ info: { type: 4 }, data: { slide: { identifier: "s1" } } }] }],
    [
      "s1",
      {
        messages: [
          {
            info: { type: 5 },
            data: {
              drawablesZOrder: [
                { identifier: "shpCount" },
                { identifier: "shpFrame" },
                {
                  identifier: "shpPattern",
                },
              ],
            },
          },
        ],
      },
    ],
    [
      "shpCount",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 40, y: 40 }, size: { width: 120, height: 60 } },
                },
                style: { identifier: "stCount" },
              },
            },
          },
        ],
      },
    ],
    [
      "shpFrame",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 200, y: 40 }, size: { width: 160, height: 100 } },
                },
                style: { identifier: "stFrame" },
              },
            },
          },
        ],
      },
    ],
    [
      "shpPattern",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 400, y: 40 }, size: { width: 160, height: 100 } },
                },
                style: { identifier: "stPattern" },
              },
            },
          },
        ],
      },
    ],
    [
      "stCount",
      {
        messages: [
          {
            info: { type: 3015 },
            data: {
              shapeProperties: {
                stroke: {
                  color: { r: 0, g: 0, b: 0, a: 1 },
                  width: 3,
                  // count: 2 のため末尾 99 は無視され [6, 3] のみが抽出される
                  pattern: { type: 0, count: 2, pattern: [6, 3, 99, 0, 0, 0] },
                },
              },
            },
          },
        ],
      },
    ],
    [
      "stFrame",
      {
        messages: [
          {
            info: { type: 3016 },
            data: {
              mediaProperties: {
                stroke: {
                  color: { r: 0.2, g: 0.2, b: 0.2, a: 1 },
                  width: 4,
                  frame: { frameName: "Headlines", assetScale: 0.8 },
                },
              },
            },
          },
        ],
      },
    ],
    [
      "stPattern",
      {
        messages: [
          {
            info: { type: 3015 },
            data: {
              shapeProperties: {
                stroke: {
                  color: { r: 0.1, g: 0.4, b: 0.8, a: 1 },
                  width: 3,
                  patternedStroke: { patternName: "DashDot" },
                },
              },
            },
          },
        ],
      },
    ],
  ]);

  globalThis.ManabaExtIworkParser = createMockParser(objects);

  try {
    const doc = await RichKeynoteExtractor.extractDocument(new Uint8Array([1, 2, 3]));
    const items = doc.scenes[0].items;
    const cItem = requireItem(items, "shape", (i) => i.id === "shpCount");
    const fItem = requireItem(items, "shape", (i) => i.id === "shpFrame");
    const pItem = requireItem(items, "shape", (i) => i.id === "shpPattern");

    assert.deepEqual(cItem.shapeStyle.dashPattern, [6, 3]);
    assert.equal(fItem.shapeStyle.frame?.frameName, "Headlines");
    assert.ok(Math.abs((fItem.shapeStyle.frame?.assetScale ?? 0) - 0.8) < 1e-6);
    assert.deepEqual(pItem.shapeStyle.patternedStroke, { patternName: "DashDot" });

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    // count:2 由来の [6, 3] 破線
    assert.ok(ops.some((o) => o.type === "setLineDash" && o.dash[0] === 6 && o.dash[1] === 3));
    // Headlines フレームの二重枠 (strokeRect x2)
    const strokeRects = ops.filter((o) => o.type === "strokeRect");
    assert.equal(strokeRects.length, 2);
    // patternedStroke ("DashDot") 由来の 4 要素破線
    assert.ok(ops.some((o) => o.type === "setLineDash" && o.dash.length === 4));
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: maskRect / maskPath 付き画像の額縁枠線(frame)と非矩形マスク上の smartStroke を描画する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;
  globalThis.createImageBitmap = () => Promise.resolve({ width: 200, height: 150, close() {} });

  const diamondMaskPath = {
    naturalWidth: 100,
    naturalHeight: 100,
    elements: [
      { type: 1, points: [{ x: 50, y: 0 }] },
      { type: 2, points: [{ x: 100, y: 50 }] },
      { type: 2, points: [{ x: 50, y: 100 }] },
      { type: 2, points: [{ x: 0, y: 50 }] },
      { type: 5, points: [] },
    ],
  };

  try {
    // 1. maskRect のみ画像 + frame (strokeWidth: 0 でも額縁二重枠が描かれる)
    const resMaskRectFrame = await CanvasRenderer.renderDocumentToPdf({
      scenes: [
        {
          width: 800,
          height: 600,
          items: [
            {
              id: "img-mask-rect-frame",
              kind: "image",
              zIndex: 0,
              x: 50,
              y: 50,
              width: 200,
              height: 150,
              bytes: new Uint8Array([137, 80, 78, 71]),
              mimeType: "image/png",
              maskRect: { x: 20, y: 10, width: 160, height: 120 },
              mediaStyle: {
                strokeColor: "rgba(30, 41, 59, 1)",
                strokeWidth: 0,
                frame: { frameName: "Headlines", assetScale: 1 },
              },
            },
          ],
        },
      ],
    });
    assert.equal(resMaskRectFrame.ok, true);
    const rectFrameStrokes = ops.filter((o) => o.type === "strokeRect");
    assert.equal(rectFrameStrokes.length, 2);
    assert.equal(rectFrameStrokes[0].x, 70);
    assert.equal(rectFrameStrokes[0].y, 60);
    assert.equal(rectFrameStrokes[0].w, 160);
    assert.equal(rectFrameStrokes[0].h, 120);

    // 2. 非矩形 maskPath 画像 + frame → 外接矩形 strokeRect ではなくマスク輪郭を二重ストロークする
    ops.length = 0;
    const resMaskPathFrame = await CanvasRenderer.renderDocumentToPdf({
      scenes: [
        {
          width: 800,
          height: 600,
          items: [
            {
              id: "img-mask-path-frame",
              kind: "image",
              zIndex: 0,
              x: 50,
              y: 50,
              width: 200,
              height: 150,
              bytes: new Uint8Array([137, 80, 78, 71]),
              mimeType: "image/png",
              maskRect: { x: 10, y: 10, width: 120, height: 120 },
              maskPath: diamondMaskPath,
              mediaStyle: {
                strokeColor: "rgba(30, 41, 59, 1)",
                strokeWidth: 4,
                frame: { frameName: "Headlines", assetScale: 1 },
              },
            },
          ],
        },
      ],
    });
    assert.equal(resMaskPathFrame.ok, true);
    assert.equal(ops.filter((o) => o.type === "strokeRect").length, 0);
    assert.equal(ops.filter((o) => o.type === "stroke").length, 2);
    assert.ok(ops.some((o) => o.type === "scale" && o.sx < 1 && o.sy < 1));

    // 3. 非矩形 maskPath 画像 + smartStroke(Chalk2) → 矩形角 (60,60) ではなくひし形頂点 (120,60) 沿いにブラシ描画される
    ops.length = 0;
    const resMaskPathChalk = await CanvasRenderer.renderDocumentToPdf({
      scenes: [
        {
          width: 800,
          height: 600,
          items: [
            {
              id: "img-mask-path-chalk",
              kind: "image",
              zIndex: 0,
              x: 50,
              y: 50,
              width: 200,
              height: 150,
              bytes: new Uint8Array([137, 80, 78, 71]),
              mimeType: "image/png",
              maskRect: { x: 10, y: 10, width: 120, height: 120 },
              maskPath: diamondMaskPath,
              mediaStyle: {
                strokeColor: "rgba(237, 34, 13, 1)",
                strokeWidth: 6,
                smartStroke: { strokeName: "Chalk2", randomSeed: 3 },
              },
            },
          ],
        },
      ],
    });
    assert.equal(resMaskPathChalk.ok, true);
    const chalkStrokes = ops.filter((o) => o.type === "stroke");
    assert.ok(chalkStrokes.length >= 4);
    assert.ok(
      ops.some((o) => o.type === "moveTo" && Math.abs(o.x - 120) < 3 && Math.abs(o.y - 60) < 3),
    );
    assert.ok(
      !ops.some((o) => o.type === "lineTo" && Math.abs(o.x - 60) < 0.5 && Math.abs(o.y - 60) < 0.5),
    );
  } finally {
    globalThis.createImageBitmap = originalCreateImageBitmap;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});
