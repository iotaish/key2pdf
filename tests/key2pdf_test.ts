import assert from "node:assert/strict";
import { test } from "bun:test";
import { CanvasRenderer, Key2Pdf, PdfBuilder, RichKeynoteExtractor } from "../src/index.ts";
import type {
  ExtractedDocument,
  IwaData,
  IworkObjectEntry,
  LineEndStyle,
  PathInfo,
  RichText,
  TableItem,
} from "../src/types.ts";
import {
  buildIwaBytes,
  buildKeyContainer,
  concatBytes,
  createMockObjects,
  createMockParser,
  createSpyCanvasClass as _createSpyCanvasClass,
  encodeVarint,
  loadRealIworkRuntime,
  requireItem,
  requireValue,
  type SpyOp,
} from "./iwa_test_harness.ts";

// 手組み protobuf ペイロード用の小ヘルパ (5021 unknown field #10000 内の ChartArchive 等)
const doubleLE = (v: number) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, v, true);
  return b;
};
const fieldVarint = (no: number, v: number) =>
  concatBytes([encodeVarint((no << 3) | 0), encodeVarint(v)]);
const fieldBytes = (no: number, bytes: Uint8Array) =>
  concatBytes([encodeVarint((no << 3) | 2), encodeVarint(bytes.length), bytes]);
const refBytes = (id: number) => fieldVarint(1, id); // TSP.Reference #1 identifier
const pointBytes = (x: number, y: number) =>
  concatBytes([
    concatBytes([encodeVarint((1 << 3) | 1), doubleLE(x)]),
    concatBytes([encodeVarint((2 << 3) | 1), doubleLE(y)]),
  ]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** createImageBitmap で実際にデコードできる 1x1 RGBA の有効な PNG を生成する */
async function makeValidPngBytes() {
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(8 + data.length + 4);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, 1); // width
  dv.setUint32(4, 1); // height
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const raw = new Uint8Array([0, 255, 0, 0, 255]); // filter 0 + 1px red
  const cs = new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"));
  const idatData = new Uint8Array(await new Response(cs).arrayBuffer());
  const parts = [
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", idatData),
    chunk("IEND", new Uint8Array(0)),
  ];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

const createSpyCanvasClass = () => _createSpyCanvasClass({ fixedCharWidth: 10 });

test("RichKeynoteExtractor: GroupArchive・ConnectionLine・文字ラン・透過枠・スライド番号を抽出する", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;

  const objects = createMockObjects([
    [
      "doc",
      {
        messages: [
          {
            info: { type: 2 },
            data: {
              size: { width: 1920, height: 1080 },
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
                { identifier: "ph1" },
                { identifier: "grp1" },
                { identifier: "boxFrom" },
                { identifier: "boxTo" },
                { identifier: "conn1" },
                { identifier: "hlText" },
              ],
            },
          },
        ],
      },
    ],
    // スライド番号プレースホルダ (type 7)
    [
      "ph1",
      {
        messages: [
          {
            info: { type: 7 },
            data: {
              super: {
                geometry: { position: { x: 1880, y: 50 }, size: { width: 0, height: 0 }, angle: 0 },
              },
              ownedStorage: { identifier: "stPh" },
            },
          },
        ],
      },
    ],
    ["stPh", { messages: [{ info: { type: 2001 }, data: { text: ["\uFFFC"] } }] }],
    // グループ図形 (type 3008)
    [
      "grp1",
      {
        messages: [
          {
            info: { type: 3008 },
            data: {
              super: {
                geometry: {
                  position: { x: 400, y: 200 },
                  size: { width: 300, height: 80 },
                  angle: 0,
                },
              },
              children: [{ identifier: "grpChild" }],
            },
          },
        ],
      },
    ],
    [
      "grpChild",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: {
                    position: { x: 20, y: 10 },
                    size: { width: 100, height: 0 },
                    angle: 0,
                  },
                  style: { identifier: "arrowStyle" },
                },
              },
              ownedStorage: { identifier: "stEmpty" },
              isTextBox: false,
            },
          },
        ],
      },
    ],
    ["stEmpty", { messages: [{ info: { type: 2001 }, data: { text: [] } }] }],
    [
      "arrowStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: {
              super: {
                shapeProperties: {
                  fill: {},
                  stroke: { color: { r: 1, g: 0, b: 0, a: 1 }, width: 6, pattern: { type: 1 } },
                  headLineEnd: {
                    identifier: "simple arrow",
                    isFilled: true,
                    path: { elements: [{ type: 1 }] },
                  },
                },
              },
            },
          },
        ],
      },
    ],
    // 接続元・接続先ボックス（黒塗りの親スタイルを fill: {} で透過上書き）
    [
      "boxParentStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: { super: { shapeProperties: { fill: { color: { r: 0, g: 0, b: 0, a: 1 } } } } },
          },
        ],
      },
    ],
    [
      "boxRedOutlineStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: {
              super: {
                super: { parent: { identifier: "boxParentStyle" } },
                shapeProperties: {
                  fill: {},
                  stroke: {
                    color: { r: 0.8, g: 0.1, b: 0.1, a: 1 },
                    width: 5,
                    pattern: { type: 1 },
                  },
                },
              },
            },
          },
        ],
      },
    ],
    [
      "boxFrom",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: {
                    position: { x: 100, y: 300 },
                    size: { width: 180, height: 60 },
                    angle: 0,
                  },
                  style: { identifier: "boxRedOutlineStyle" },
                },
              },
              isTextBox: false,
            },
          },
        ],
      },
    ],
    [
      "boxTo",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: {
                    position: { x: 500, y: 300 },
                    size: { width: 180, height: 60 },
                    angle: 0,
                  },
                  style: { identifier: "boxRedOutlineStyle" },
                },
              },
              isTextBox: false,
            },
          },
        ],
      },
    ],
    // 接続線 (type 3009 — Keynote 実データ同様 data.super.pathsource に配置)
    [
      "conn1",
      {
        messages: [
          {
            info: { type: 3009 },
            data: {
              super: {
                super: {
                  geometry: {
                    position: { x: 190, y: 330 },
                    size: { width: 400, height: 40 },
                    angle: 0,
                  },
                  style: { identifier: "arrowStyle" },
                },
                pathsource: {
                  connectionLinePathSource: {
                    super: {
                      naturalSize: { width: 400, height: 40 },
                      path: {
                        elements: [
                          { type: 1, points: [{ x: 0, y: 0 }] },
                          { type: 2, points: [{ x: 200, y: 60 }] },
                          { type: 2, points: [{ x: 400, y: 0 }] },
                        ],
                      },
                    },
                  },
                },
              },
              connectedFrom: { identifier: "boxFrom" },
              connectedTo: { identifier: "boxTo" },
            },
          },
        ],
      },
    ],
    // 文字単位装飾付きテキスト (object なしリセット境界で修飾が解除されることも確認)
    [
      "hlText",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: {
                    position: { x: 60, y: 500 },
                    size: { width: 0, height: 0 },
                    angle: 0,
                  },
                },
                pathsource: { bezierPathSource: { naturalSize: { width: 400, height: 50 } } },
              },
              ownedStorage: { identifier: "stRich" },
              isTextBox: true,
            },
          },
        ],
      },
    ],
    [
      "stRich",
      {
        messages: [
          {
            info: { type: 2001 },
            data: {
              text: ["A旧B新通常"],
              tableCharStyle: {
                entries: [
                  { characterIndex: 0, object: { identifier: "csNorm" } },
                  { characterIndex: 1, object: { identifier: "csStrike" } },
                  { characterIndex: 2, object: { identifier: "csBg" } },
                  { characterIndex: 4 },
                ],
              },
            },
          },
        ],
      },
    ],
    [
      "csNorm",
      {
        messages: [
          {
            info: { type: 2021 },
            data: { charProperties: { fontSize: 32, fontColor: { r: 0, g: 0, b: 0, a: 1 } } },
          },
        ],
      },
    ],
    [
      "csStrike",
      {
        messages: [
          {
            info: { type: 2021 },
            data: {
              charProperties: {
                fontSize: 32,
                strikethru: 1,
                fontColor: { r: 0.4, g: 0.4, b: 0.4, a: 1 },
              },
            },
          },
        ],
      },
    ],
    [
      "csBg",
      {
        messages: [
          {
            info: { type: 2021 },
            data: {
              charProperties: {
                fontSize: 32,
                backgroundColor: { r: 0.9, g: 0.95, b: 0.9, a: 1 },
                fontColor: { r: 0.1, g: 0.3, b: 0.8, a: 1 },
              },
            },
          },
        ],
      },
    ],
  ]);

  globalThis.ManabaExtIworkParser = createMockParser(objects);

  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc = await RichKeynoteExtractor.extractDocument(new Uint8Array([1, 2, 3]));
    assert.equal(doc.scenes.length, 1);
    const items = doc.scenes[0].items;

    // ページ番号 "1"
    const phText = items.find((i) => i.kind === "text" && i.plainText === "1");
    assert.ok(phText);

    // グループ子要素座標 (400+20, 200+10) = (420, 210)
    const grpArrow = requireItem(items, "shape", (i) => i.id === "grpChild");
    assert.equal(grpArrow.x, 420);
    assert.equal(grpArrow.y, 210);
    assert.equal(grpArrow.shapeStyle.strokeWidth, 6);

    // fill: {} により親の黒塗りが透過上書きされている
    const boxFromShape = requireItem(items, "shape", (i) => i.id === "boxFrom");
    assert.equal(boxFromShape.shapeStyle.fillColor, null);
    assert.equal(boxFromShape.shapeStyle.strokeWidth, 5);

    // 接続線
    const conn = requireItem(items, "connection", (i) => i.id === "conn1");
    assert.ok(conn.fromBounds);
    assert.ok(conn.toBounds);

    // ラン単位装飾 (object なしリセット境界で修飾が解除される)
    const hlItem = requireItem(items, "text", (i) => i.id === "text-hlText");
    assert.equal(hlItem.width, 400);
    assert.equal(hlItem.hasExplicitBox, false);
    assert.equal(hlItem.paragraphs[0].runs.length, 4);
    assert.equal(hlItem.paragraphs[0].runs[1].strikethru, true);
    assert.equal(hlItem.paragraphs[0].runs[2].backgroundColor, "rgba(230, 242, 230, 1)");
    assert.equal(hlItem.paragraphs[0].runs[3].text, "通常");
    assert.equal(hlItem.paragraphs[0].runs[3].backgroundColor, null);
    assert.equal(hlItem.paragraphs[0].runs[3].strikethru, false);

    // Canvas 描画 + PDF 化 + 透明テキスト層検証
    const pdfRes = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(pdfRes.ok, true);
    assert.equal(pdfRes.pageCount, 1);
    assert.equal(
      ops.some((o) => o.type === "fillText" && o.text === "1"),
      true,
    );
    assert.equal(
      ops.some((o) => o.type === "fillRect" && o.fillStyle === "rgba(230, 242, 230, 1)"),
      true,
    );
    const pdfLatin1 = new TextDecoder("latin1").decode(pdfRes.pdfBytes);
    assert.equal(pdfLatin1.includes("\n3 Tr\n"), true);
    assert.equal(pdfLatin1.includes("/ToUnicode"), true);
    assert.equal(pdfLatin1.includes("/CIDToGIDMap"), true);
    assert.equal(pdfLatin1.includes("<901A>"), true); // "通" (U+901A)
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: 明示ボックス中央配置と移動済み接続線カーブ再計算", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          items: [
            {
              id: "box-1",
              kind: "shape",
              zIndex: 0,
              x: 100,
              y: 240,
              width: 220,
              height: 100,
              shapeStyle: { strokeWidth: 3, strokeColor: "rgba(0,0,0,1)", fillColor: null },
            },
            {
              id: "text-box-1",
              kind: "text",
              zIndex: 1,
              x: 100,
              y: 240,
              resolvedX: 100,
              resolvedY: 240,
              width: 220,
              height: 100,
              geomWidth: 220,
              geomHeight: 100,
              hasExplicitBox: true,
              naturalWidth: 220,
              naturalHeight: 100,
              align: "center",
              verticalAlign: "middle",
              padding: { top: 4, right: 4, bottom: 4, left: 4 },
              paragraphs: [
                {
                  align: "center",
                  lineHeight: 1.2,
                  runs: [{ text: "一覧", fontSize: 32, color: "rgba(0,0,0,1)" }],
                },
              ],
            },
            {
              id: "conn-moved",
              kind: "connection",
              zIndex: 2,
              x: 180,
              y: 340,
              width: 400,
              height: 500,
              fromBounds: { x: 820, y: 890, width: 220, height: 100 },
              toBounds: { x: 100, y: 240, width: 220, height: 100 },
              pathInfo: {
                elements: [
                  { type: 1, points: [{ x: 520, y: 600 }] }, // 旧 fromCenter=(700,940) -> 移動後は (930,940)
                  { type: 2, points: [{ x: 60, y: 360 }] },
                  { type: 2, points: [{ x: 30, y: -50 }] },
                ],
              },
              shapeStyle: {
                strokeWidth: 4,
                strokeColor: "rgba(0,0,0,1)",
                headLineEnd: { identifier: "arrow", isFilled: true },
              },
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const textOp = ops.find((o) => o.type === "fillText" && o.text === "一覧");
    assert.ok(textOp);
    assert.equal(textOp.textBaseline, "alphabetic");
    // 明示ボックス (y=240, h=100) 内の中央付近にベースラインが配置され、PDF 側 Tm Y と完全一致する
    assert.equal(textOp.y > 280 && textOp.y < 325, true);
    const pdfLatin1 = new TextDecoder("latin1").decode(res.pdfBytes);
    const expectedPdfY = (540 - textOp.y * 0.5).toFixed(2).replace(/\.00$/, "");
    assert.equal(pdfLatin1.includes(` ${expectedPdfY} Tm\n`), true);

    // 移動後の接続元ボックス左端 (x=820) 付近から線が始まっている
    const moveOp = ops.find((o) => o.type === "moveTo");
    assert.ok(moveOp);
    assert.equal(moveOp.x > 780 && moveOp.x <= 822, true);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: 明朝・太字ゴシック・欧文フォントの汎用解決とベースライン一致", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          items: [
            {
              id: "text-fonts",
              kind: "text",
              zIndex: 0,
              x: 100,
              y: 200,
              width: 800,
              height: 200,
              geomWidth: 800,
              geomHeight: 0,
              align: "left",
              verticalAlign: "top",
              padding: { top: 4, right: 4, bottom: 4, left: 4 },
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.2,
                  runs: [{ text: "明朝見出し", fontSize: 40, fontName: "HiraMinProN-W3" }],
                },
                {
                  align: "left",
                  lineHeight: 1.2,
                  runs: [{ text: "太字ゴシック", fontSize: 40, fontName: "HiraKakuProN-W6" }],
                },
                {
                  align: "left",
                  lineHeight: 1.2,
                  runs: [{ text: "Helvetica Body", fontSize: 32, fontName: "HelveticaNeue-Light" }],
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const minchoOp = ops.find((o) => o.type === "fillText" && o.text === "明朝見出し");
    const boldOp = ops.find((o) => o.type === "fillText" && o.text === "太字ゴシック");
    const helvOp = ops.find((o) => o.type === "fillText" && o.text === "Helvetica Body");
    assert.ok(minchoOp?.font.includes("Hiragino Mincho ProN") && minchoOp.font.includes("serif"));
    assert.ok(boldOp?.font.startsWith("600 ") && boldOp.font.includes("Hiragino Kaku Gothic ProN"));
    assert.ok(helvOp?.font.startsWith("300 ") && helvOp.font.includes("Helvetica Neue"));
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("RichKeynoteExtractor: lineSpacingモード・paddingNull・ColumnStyle・空行フォント・回転グループ・uFFFC境界を正確に抽出する", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;

  const objects = createMockObjects([
    [
      "doc",
      {
        messages: [
          {
            info: { type: 2 },
            data: {
              size: { width: 1920, height: 1080 },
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
                { identifier: "rotGrp" },
                { identifier: "codeBox" },
                { identifier: "inlineObjBox" },
              ],
            },
          },
        ],
      },
    ],
    // 90度回転グループ (サイズ 200x100, 位置 100,200) -> 中心 (200,250) 周りに子要素 (0,0,40,20) を回転
    [
      "rotGrp",
      {
        messages: [
          {
            info: { type: 3008 },
            data: {
              super: {
                geometry: {
                  position: { x: 100, y: 200 },
                  size: { width: 200, height: 100 },
                  angle: 90,
                },
              },
              children: [{ identifier: "rotChild" }],
            },
          },
        ],
      },
    ],
    [
      "rotChild",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 0, y: 0 }, size: { width: 40, height: 20 }, angle: 0 },
                  style: { identifier: "child3015Style" },
                },
              },
              isTextBox: false,
            },
          },
        ],
      },
    ],
    // 3015 TSD.ShapeStyleArchive 継承と 2025 paddingNull
    [
      "base3015",
      {
        messages: [
          {
            info: { type: 3015 },
            data: {
              shapeProperties: {
                stroke: { color: { r: 0.8, g: 0.1, b: 0.1, a: 1 }, width: 4, pattern: { type: 1 } },
              },
            },
          },
        ],
      },
    ],
    [
      "child3015Style",
      {
        messages: [
          {
            info: { type: 2025 },
            data: {
              super: {
                super: { parent: { identifier: "base3015" } },
              },
              shapeProperties: { paddingNull: true },
            },
          },
        ],
      },
    ],
    // ColumnStyle (2024) + lineSpacing 各モード + 空行フォント継承
    [
      "codeParentShapeStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: {
              shapeProperties: {
                padding: { top: 20, right: 20, bottom: 20, left: 20 },
                verticalAlignment: 0,
              },
            },
          },
        ],
      },
    ],
    [
      "codeShapeStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: {
              super: { super: { parent: { identifier: "codeParentShapeStyle" } } },
              shapeProperties: { paddingNull: true },
            },
          },
        ],
      },
    ],
    [
      "colLayout",
      {
        messages: [
          {
            info: { type: 2024 },
            data: {
              columnProperties: {
                verticalAlignment: 1,
                padding: { top: 8, right: 6, bottom: 12, left: 6 },
              },
            },
          },
        ],
      },
    ],
    [
      "psCompact",
      {
        messages: [
          {
            info: { type: 2022 },
            data: {
              paraProperties: {
                lineSpacing: { mode: 0, amount: 0.85 },
                spaceAfter: 10,
              },
              charProperties: { fontSize: 18, fontName: "Menlo-Regular" },
            },
          },
        ],
      },
    ],
    [
      "psExact",
      {
        messages: [
          {
            info: { type: 2022 },
            data: {
              super: { parent: { identifier: "psCompact" } },
              paraProperties: {
                lineSpacing: { mode: 2, amount: 30 },
                spaceBefore: 14,
                spaceAfter: 0,
              },
            },
          },
        ],
      },
    ],
    [
      "psBetween",
      {
        messages: [
          {
            info: { type: 2022 },
            data: {
              super: { parent: { identifier: "psExact" } },
              paraProperties: {
                lineSpacing: { mode: 4, amount: 6 },
              },
            },
          },
        ],
      },
    ],
    [
      "codeBox",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: {
                    position: { x: 80, y: 120 },
                    size: { width: 500, height: 300 },
                    angle: 0,
                  },
                  style: { identifier: "codeShapeStyle" },
                },
              },
              ownedStorage: { identifier: "stCode" },
              isTextBox: true,
            },
          },
        ],
      },
    ],
    [
      "stCode",
      {
        messages: [
          {
            info: { type: 2001 },
            data: {
              text: ["A\n\nB\nC"],
              tableParaStyle: {
                entries: [
                  { characterIndex: 0, object: { identifier: "psCompact" } },
                  { characterIndex: 3, object: { identifier: "psExact" } },
                  { characterIndex: 5, object: { identifier: "psBetween" } },
                ],
              },
              tableLayoutStyle: {
                entries: [{ characterIndex: 0, object: { identifier: "colLayout" } }],
              },
            },
          },
        ],
      },
    ],
    // \uFFFC を先頭に含む文字列でも charStyle インデックスがずれないことを確認
    [
      "inlineObjBox",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: {
                    position: { x: 80, y: 500 },
                    size: { width: 400, height: 80 },
                    angle: 0,
                  },
                },
              },
              ownedStorage: { identifier: "stInline" },
              isTextBox: true,
            },
          },
        ],
      },
    ],
    [
      "csBlue",
      {
        messages: [
          {
            info: { type: 2021 },
            data: { charProperties: { fontSize: 28, fontColor: { r: 0, g: 0.2, b: 0.9, a: 1 } } },
          },
        ],
      },
    ],
    [
      "stInline",
      {
        messages: [
          {
            info: { type: 2001 },
            data: {
              text: ["\uFFFC先頭後"],
              tableCharStyle: {
                entries: [
                  { characterIndex: 0 },
                  { characterIndex: 2, object: { identifier: "csBlue" } },
                ],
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

    // 回転グループの子要素 (親中心 200,250 周りに +90deg = Canvas -90deg 回転)
    const rotChild = requireItem(items, "shape", (i) => i.id === "rotChild");
    assert.ok(rotChild);
    assert.equal(rotChild.angle, 90);
    assert.equal(rotChild.shapeStyle.strokeWidth, 4);
    assert.equal(Math.round(rotChild.x), 140);
    assert.equal(Math.round(rotChild.y), 320);

    // ColumnStyle (2024) による verticalAlign/padding 上書きと lineSpacing モード・空行フォント継承
    const codeText = requireItem(items, "text", (i) => i.id === "text-codeBox");
    assert.ok(codeText);
    assert.equal(codeText.verticalAlign, "middle");
    assert.deepEqual(codeText.padding, { top: 8, right: 6, bottom: 12, left: 6 });
    assert.equal(codeText.paragraphs.length, 4);
    assert.deepEqual(codeText.paragraphs[0].lineSpacing, { mode: 0, amount: 0.85 });
    assert.equal(codeText.paragraphs[0].spaceAfter, 10);
    assert.equal(codeText.paragraphs[1].runs.length, 0);
    assert.equal(codeText.paragraphs[1].fontSize, 18);
    assert.equal(codeText.paragraphs[1].fontName, "Menlo-Regular");
    assert.deepEqual(codeText.paragraphs[2].lineSpacing, { mode: 2, amount: 30 });
    assert.equal(codeText.paragraphs[2].spaceBefore, 14);
    assert.deepEqual(codeText.paragraphs[3].lineSpacing, { mode: 4, amount: 6 });

    // \uFFFC 除去後もインデックス 2 ("頭後") から csBlue が適用される
    const inlineText = requireItem(items, "text", (i) => i.id === "text-inlineObjBox");
    assert.ok(inlineText);
    assert.equal(inlineText.paragraphs[0].runs.length, 2);
    assert.equal(inlineText.paragraphs[0].runs[0].text, "先");
    assert.equal(inlineText.paragraphs[0].runs[1].text, "頭後");
    assert.equal(inlineText.paragraphs[0].runs[1].fontSize, 28);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
  }
});

test("CanvasRenderer: 段落間余白・CoreText非スケールleading・lineSpacingモード・ソフト改行・非対称paddingを反映する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          items: [
            // 1. Hiragino CJK 行送り (mult=1.0 -> 1.50x, mult=1.2 -> 1.70x) と段落間 spaceAfter/spaceBefore 畳み込み
            {
              id: "text-para-spacing",
              kind: "text",
              zIndex: 0,
              x: 100,
              y: 100,
              resolvedX: 100,
              resolvedY: 100,
              width: 800,
              height: 0,
              geomWidth: 800,
              geomHeight: 0,
              hasExplicitBox: false,
              align: "left",
              verticalAlign: "top",
              padding: { top: 4, right: 4, bottom: 4, left: 4 },
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.0,
                  lineSpacing: { mode: 0, amount: 1.0 },
                  spaceBefore: 40, // 先頭段落なので上端に余白は入らない
                  spaceAfter: 12,
                  fontSize: 40,
                  fontName: "HiraginoSans-W3",
                  runs: [
                    {
                      text: "第一段落",
                      fontSize: 40,
                      fontName: "HiraginoSans-W3",
                      color: "#000000",
                    },
                  ],
                },
                {
                  align: "left",
                  lineHeight: 1.2,
                  lineSpacing: { mode: 0, amount: 1.2 },
                  spaceBefore: 20, // max(12, 20) = 20 が段落間に入る
                  spaceAfter: 0,
                  fontSize: 40,
                  fontName: "HiraginoSans-W3",
                  runs: [
                    {
                      text: "第二段落\u2028折返し行",
                      fontSize: 40,
                      fontName: "HiraginoSans-W3",
                      color: "#000000",
                    },
                  ],
                },
              ],
            },
            // 2. Menlo ASCII vs CJK 混在と空行フォントサイズ継承
            {
              id: "text-mono-mixed",
              kind: "text",
              zIndex: 1,
              x: 100,
              y: 500,
              resolvedX: 100,
              resolvedY: 500,
              width: 800,
              height: 0,
              geomWidth: 800,
              geomHeight: 0,
              hasExplicitBox: false,
              align: "left",
              verticalAlign: "top",
              padding: { top: 0, right: 0, bottom: 0, left: 0 },
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.2,
                  lineSpacing: { mode: 0, amount: 1.2 },
                  spaceBefore: 0,
                  spaceAfter: 0,
                  fontSize: 20,
                  fontName: "Menlo-Regular",
                  runs: [
                    {
                      text: "<table>",
                      fontSize: 20,
                      fontName: "Menlo-Regular",
                      color: "#000000",
                    },
                  ],
                },
                {
                  align: "left",
                  lineHeight: 1.2,
                  lineSpacing: { mode: 0, amount: 1.2 },
                  spaceBefore: 0,
                  spaceAfter: 0,
                  fontSize: 20,
                  fontName: "Menlo-Regular",
                  runs: [],
                },
                {
                  align: "left",
                  lineHeight: 1.2,
                  lineSpacing: { mode: 0, amount: 1.2 },
                  spaceBefore: 0,
                  spaceAfter: 0,
                  fontSize: 20,
                  fontName: "Menlo-Regular",
                  runs: [
                    {
                      text: "<a>追加</a>",
                      fontSize: 20,
                      fontName: "Menlo-Regular",
                      color: "#000000",
                    },
                  ],
                },
                {
                  align: "left",
                  lineHeight: 1.2,
                  lineSpacing: { mode: 0, amount: 1.2 },
                  spaceBefore: 0,
                  spaceAfter: 0,
                  fontSize: 20,
                  fontName: "Menlo-Regular",
                  runs: [
                    {
                      text: "</body>",
                      fontSize: 20,
                      fontName: "Menlo-Regular",
                      color: "#000000",
                    },
                  ],
                },
              ],
            },
            // 3. 非対称 padding + geomHeight>0 での中央・下端配置
            {
              id: "text-asym-middle",
              kind: "text",
              zIndex: 2,
              x: 1100,
              y: 200,
              resolvedX: 1100,
              resolvedY: 200,
              width: 300,
              height: 120,
              geomWidth: 0,
              geomHeight: 120,
              hasExplicitBox: false,
              align: "left",
              verticalAlign: "middle",
              padding: { top: 20, right: 0, bottom: 0, left: 0 },
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.0,
                  lineSpacing: { mode: 0, amount: 1.0 },
                  spaceBefore: 0,
                  spaceAfter: 0,
                  fontSize: 40,
                  fontName: "HiraginoSans-W3",
                  runs: [
                    { text: "中央", fontSize: 40, fontName: "HiraginoSans-W3", color: "#000000" },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const p1 = ops.find((o) => o.type === "fillText" && o.text === "第一段落");
    const p2a = ops.find((o) => o.type === "fillText" && o.text === "第二段落");
    const p2b = ops.find((o) => o.type === "fillText" && o.text === "折返し行");
    assert.ok(p1 && p2a && p2b);
    // 第一段落 (y=100, pad.top=4, 40px Hiragino mult=1.0 -> ascent=34): baseline = 138
    assert.equal(Math.round(p1.y), 138);
    // 第一段落 lineHeight = 40*1.0 + 40*0.5 = 60, spaceBefore=20, 第二段落 extraAboveBaseline = 40*0.2 = 8
    // p2a baseline = 104 + 60 + 20 + 34 + 8 = 226
    assert.equal(Math.round(p2a.y), 226);
    // ソフト改行 (\u2028) は段落間余白を入れず 第二段落 lineHeight = 40*1.2 + 20 = 68 だけ進む
    assert.equal(Math.round(p2b.y - p2a.y), 68);

    // Menlo ASCII (1.19*1.2 = 1.428 -> 28.56px) と空行 (28.56px) と Menlo+CJK (28.56 + 9.4 = 37.96px < 1.92*20)
    const tblOp = ops.find((o) => o.type === "fillText" && o.text === "<table>");
    const addOp = ops.find((o) => o.type === "fillText" && o.text === "<a>追加</a>");
    const bodyOp = ops.find((o) => o.type === "fillText" && o.text === "</body>");
    assert.ok(tblOp && addOp && bodyOp);
    const gapOverBlank = addOp.y - tblOp.y;
    const cjkStep = bodyOp.y - addOp.y;
    assert.ok(gapOverBlank > 55 && gapOverBlank < 59, `expected ~57.12, got ${gapOverBlank}`);
    assert.ok(cjkStep > 36 && cjkStep < 39, `expected ~37.96, got ${cjkStep}`);

    // geomWidth===0, geomHeight===120, pad.top=20, pad.bottom=0 -> contentH=100 内に 40px 文字が中央配置
    const midOp = ops.find((o) => o.type === "fillText" && o.text === "中央");
    assert.ok(midOp);
    // startY = 200 + 20 + (100 - 40)/2 = 250 -> baseline = 250 + 34 = 284
    assert.equal(Math.round(midOp.y), 284);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Key2Pdf.renderKeyToPdf: 空入力時は empty_input を返す", async () => {
  const res = await Key2Pdf.renderKeyToPdf(new Uint8Array(0));
  assert.equal(res.ok, false);
  assert.equal(res.reason, "empty_input");
});

test("RichKeynoteExtractor: ベジェ/角丸図形・グラデーション・スライド背景・マスター要素・非表示除外・リスト記号を抽出する", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;

  const objects = createMockObjects([
    [
      "doc",
      {
        messages: [
          {
            info: { type: 2 },
            data: {
              size: { width: 1280, height: 720 },
              slideTree: { slides: [{ identifier: "n1" }, { identifier: "nHidden" }] },
            },
          },
        ],
      },
    ],
    [
      "nHidden",
      {
        messages: [
          { info: { type: 4 }, data: { isHidden: true, slide: { identifier: "sHidden" } } },
        ],
      },
    ],
    ["sHidden", { messages: [{ info: { type: 5 }, data: { drawablesZOrder: [] } }] }],
    [
      "n1",
      {
        messages: [{ info: { type: 4 }, data: { isHidden: false, slide: { identifier: "s1" } } }],
      },
    ],
    [
      "masterStyle",
      {
        messages: [
          {
            info: { type: 9 },
            data: {
              slideProperties: {
                fill: { color: { r: 0.1, g: 0.15, b: 0.25, a: 1 } },
              },
            },
          },
        ],
      },
    ],
    [
      "master1",
      {
        messages: [
          {
            info: { type: 5 },
            data: {
              style: { identifier: "masterStyle" },
              titlePlaceholder: { identifier: "masterTitlePh" },
              drawablesZOrder: [{ identifier: "masterTitlePh" }, { identifier: "masterBadge" }],
            },
          },
        ],
      },
    ],
    [
      "masterTitlePh",
      {
        messages: [
          {
            info: { type: 7 },
            data: {
              super: { geometry: { position: { x: 50, y: 40 }, size: { width: 400, height: 60 } } },
            },
          },
        ],
      },
    ],
    [
      "masterBadge",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 20, y: 20 }, size: { width: 80, height: 80 } },
                },
                style: { identifier: "gradShapeStyle" },
                pathsource: {
                  scalarPathSource: { type: 0, scalar: 16, naturalSize: { width: 80, height: 80 } },
                },
              },
            },
          },
        ],
      },
    ],
    [
      "gradShapeStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: {
              shapeProperties: {
                fill: {
                  gradient: {
                    type: 0,
                    anglegradient: { gradientangle: 0 },
                    stops: [
                      { fraction: 0, color: { r: 0.2, g: 0.4, b: 0.9, a: 1 } },
                      { fraction: 1, color: { r: 0.1, g: 0.8, b: 0.6, a: 1 } },
                    ],
                  },
                },
              },
            },
          },
        ],
      },
    ],
    [
      "bezierShape",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 200, y: 100 }, size: { width: 120, height: 120 } },
                },
                style: { identifier: "bezierStyle" },
                pathsource: {
                  horizontalFlip: true,
                  bezierPathSource: {
                    naturalSize: { width: 100, height: 100 },
                    path: {
                      elements: [
                        { type: 1, points: [{ x: 0, y: 0 }] },
                        {
                          type: 4,
                          points: [
                            { x: 50, y: 0 },
                            { x: 100, y: 50 },
                            { x: 100, y: 100 },
                          ],
                        },
                        { type: 5, points: [] },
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
    [
      "bezierStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: {
              shapeProperties: {
                fill: { color: { r: 0.9, g: 0.2, b: 0.2, a: 1 } },
              },
            },
          },
        ],
      },
    ],
    [
      "listStyleNum",
      {
        messages: [
          {
            info: { type: 2023 },
            data: {
              labelTypes: [3],
              numberTypes: [0],
              indents: [24],
              textIndents: [24],
            },
          },
        ],
      },
    ],
    [
      "listTextStorage",
      {
        messages: [
          {
            info: { type: 2001 },
            data: {
              text: ["項目A\n項目B"],
              tableParaStyle: {
                entries: [{ characterIndex: 0, object: { identifier: "whitePara" } }],
              },
              tableListStyle: {
                entries: [{ characterIndex: 0, object: { identifier: "listStyleNum" } }],
              },
              tableParaData: { entries: [{ characterIndex: 0, first: 0 }] },
            },
          },
        ],
      },
    ],
    [
      "whitePara",
      {
        messages: [
          {
            info: { type: 2022 },
            data: {
              charProperties: {
                fontSize: 28,
                fontColor: { r: 1, g: 1, b: 1, a: 1 },
              },
            },
          },
        ],
      },
    ],
    [
      "listBox",
      {
        messages: [
          {
            info: { type: 3004 },
            data: {
              isTextBox: true,
              super: {
                geometry: { position: { x: 100, y: 300 }, size: { width: 500, height: 150 } },
              },
              ownedStorage: { identifier: "listTextStorage" },
            },
          },
        ],
      },
    ],
    [
      "s1",
      {
        messages: [
          {
            info: { type: 5 },
            data: {
              templateSlide: { identifier: "master1" },
              drawablesZOrder: [{ identifier: "bezierShape" }, { identifier: "listBox" }],
            },
          },
        ],
      },
    ],
  ]);

  globalThis.ManabaExtIworkParser = createMockParser(objects);

  try {
    const doc = await RichKeynoteExtractor.extractDocument(new Uint8Array([1, 2, 3]));
    assert.equal(doc.scenes.length, 1); // 非表示スライドは除外
    const scene = doc.scenes[0];
    assert.equal(
      requireValue(scene.background, "scene.background").fillColor,
      "rgba(26, 38, 64, 1)",
    );
    // masterTitlePh は除外され、masterBadge + bezierShape + listBox が含まれる
    assert.equal(scene.items.length, 3);
    const badge = requireItem(scene.items, "shape", (i) => i === scene.items[0]);
    assert.equal(badge.shapeStyle.fillGradient?.type, "linear");
    assert.equal((badge.pathInfo as IwaData).scalarType, 0);
    const bez = requireItem(scene.items, "shape", (i) => i === scene.items[1]);
    assert.equal(bez.pathInfo?.horizontalFlip, true);
    assert.equal(bez.pathInfo?.elements.length, 3);
    const listText = requireItem(scene.items, "text", (i) => i === scene.items[2]);
    assert.equal(listText.paragraphs[0].listMarker, "1. ");
    assert.equal(listText.paragraphs[1].listMarker, "2. ");
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
  }
});

test("CanvasRenderer: ベジェパス描画・ダーク背景白文字維持・日本語禁則とワードラップを検証する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          id: "slide-1",
          slideNumber: 1,
          width: 1000,
          height: 600,
          background: { fillColor: "rgba(20, 30, 50, 1)", fillGradient: null },
          items: [
            {
              id: "bez1",
              kind: "shape",
              zIndex: 0,
              x: 50,
              y: 50,
              width: 200,
              height: 100,
              angle: 0,
              shapeStyle: {
                fillGradient: {
                  type: "linear",
                  angle: 0,
                  stops: [
                    { fraction: 0, color: "rgba(10, 20, 30, 1)" },
                    { fraction: 1, color: "rgba(40, 60, 80, 1)" },
                  ],
                },
                strokeWidth: 2,
                strokeColor: "rgba(255, 255, 255, 1)",
              },
              pathInfo: {
                horizontalFlip: true,
                verticalFlip: false,
                naturalWidth: 100,
                naturalHeight: 100,
                elements: [
                  { type: 1, points: [{ x: 0, y: 0 }] },
                  {
                    type: 4,
                    points: [
                      { x: 50, y: 0 },
                      { x: 100, y: 50 },
                      { x: 100, y: 100 },
                    ],
                  },
                  { type: 5, points: [] },
                ],
              },
            },
            {
              id: "txt1",
              kind: "text",
              zIndex: 1,
              x: 100,
              y: 200,
              width: 118, // pad left+right=8 -> wrapWidth=110 (11文字分: "あいうえおかきくけこ。" は11文字=110px、英語は単語折り返し)
              height: 200,
              geomWidth: 118,
              geomHeight: 200,
              hasExplicitBox: true,
              align: "left",
              verticalAlign: "top",
              padding: { top: 4, right: 4, bottom: 4, left: 4 },
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  listMarker: "1. ",
                  runs: [
                    {
                      text: "Hello World",
                      fontSize: 20,
                      color: "rgba(255, 255, 255, 1)",
                    },
                  ],
                },
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  runs: [
                    {
                      text: "あいうえおかきくけこさ。テスト",
                      fontSize: 20,
                      color: "rgba(255, 255, 255, 1)",
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    // 1. グラデーション & ベジェ曲線 & horizontalFlip (-1, 1) が使われたか
    assert.ok(ops.some((o) => o.type === "createLinearGradient"));
    assert.ok(ops.some((o) => o.type === "bezierCurveTo" && o.x === 250 && o.y === 150));
    assert.ok(ops.some((o) => o.type === "scale" && o.sx === -1 && o.sy === 1));

    // 2. ダーク背景上で白文字が暗転していないこと
    const textOps = ops.filter((o) => o.type === "fillText");
    assert.ok(textOps.length >= 4);
    assert.ok(textOps.every((o) => o.fillStyle === "rgba(255, 255, 255, 1)"));

    // 3. ワードラップ: "1. Hello " の次に "World" が単語丸ごと次行へ送られていること
    assert.ok(textOps.some((o) => o.text === "World"));

    // 4. 日本語行頭禁則: "。" が行頭に来ず、直前の "さ" ごと次行 ("さ。テスト") に送られていること
    assert.ok(!textOps.some((o) => o.text.startsWith("。")));
    assert.ok(textOps.some((o) => o.text.startsWith("さ。")));
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("RichKeynoteExtractor & CanvasRenderer: lineSpacing倍数<1.0で上飛び出しせず、geomHeight===0の中央配置も維持する", async () => {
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
              size: { width: 1920, height: 1080 },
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
                { identifier: "hdrTitle" },
                { identifier: "lblBoxOne" },
                { identifier: "lblBoxTwo" },
              ],
            },
          },
        ],
      },
    ],
    [
      "midTitleStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: { shapeProperties: { verticalAlignment: 1, fill: {} } },
          },
        ],
      },
    ],
    [
      "mintBoxStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: {
              shapeProperties: {
                verticalAlignment: 0,
                fill: { color: { r: 0.85, g: 0.96, b: 0.9, a: 1 } },
              },
            },
          },
        ],
      },
    ],
    [
      "psTitle",
      {
        messages: [
          {
            info: { type: 2022 },
            data: {
              paraProperties: { lineSpacing: { mode: 0, amount: 0.9 }, spaceBefore: 45 },
              charProperties: { fontSize: 48, fontName: "HiraKakuProN-W3" },
            },
          },
        ],
      },
    ],
    [
      "psTight",
      {
        messages: [
          {
            info: { type: 2022 },
            data: {
              paraProperties: { lineSpacing: { mode: 0, amount: 0.1 }, spaceBefore: 45 },
              charProperties: { fontSize: 42, fontName: "HiraKakuProN-W3" },
            },
          },
        ],
      },
    ],
    [
      "stHdr",
      {
        messages: [
          {
            info: { type: 2001 },
            data: {
              text: ["見出しタイトル"],
              tableParaStyle: {
                entries: [{ characterIndex: 0, object: { identifier: "psTitle" } }],
              },
            },
          },
        ],
      },
    ],
    [
      "stOne",
      {
        messages: [
          {
            info: { type: 2001 },
            data: {
              text: ["作ってください"],
              tableParaStyle: {
                entries: [{ characterIndex: 0, object: { identifier: "psTight" } }],
              },
            },
          },
        ],
      },
    ],
    [
      "stTwo",
      {
        messages: [
          {
            info: { type: 2001 },
            data: {
              text: ["※順序に注意\n逆にすると動きません"],
              tableParaStyle: {
                entries: [{ characterIndex: 0, object: { identifier: "psTight" } }],
              },
            },
          },
        ],
      },
    ],
    [
      "hdrTitle",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 30, y: 57.4 }, size: { width: 0, height: 0 } },
                  style: { identifier: "midTitleStyle" },
                },
                pathsource: { bezierPathSource: { naturalSize: { width: 400, height: 56 } } },
              },
              ownedStorage: { identifier: "stHdr" },
              isTextBox: true,
            },
          },
        ],
      },
    ],
    [
      "lblBoxOne",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 484, y: 799 }, size: { width: 311, height: 0 } },
                  style: { identifier: "mintBoxStyle" },
                },
                pathsource: { bezierPathSource: { naturalSize: { width: 311, height: 50 } } },
              },
              ownedStorage: { identifier: "stOne" },
              isTextBox: true,
            },
          },
        ],
      },
    ],
    [
      "lblBoxTwo",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 1212, y: 645 }, size: { width: 473, height: 0 } },
                  style: { identifier: "mintBoxStyle" },
                },
                pathsource: { bezierPathSource: { naturalSize: { width: 473, height: 120.2 } } },
              },
              ownedStorage: { identifier: "stTwo" },
              isTextBox: true,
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
    const hdr = requireItem(items, "text", (i) => i.id === "text-hdrTitle");
    const one = requireItem(items, "text", (i) => i.id === "text-lblBoxOne");
    const two = requireItem(items, "text", (i) => i.id === "text-lblBoxTwo");
    // geomHeight===0 + middle は中心基準 (57.4 - 56/2 = 29.4) を維持
    assert.equal(Math.round((hdr.resolvedY ?? 0) * 10) / 10, 29.4);
    assert.equal(one.resolvedY, 799);
    assert.equal(two.resolvedY, 645);

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const opHdr = ops.find((o) => o.type === "fillText" && o.text === "見出しタイトル");
    const opOne = ops.find((o) => o.type === "fillText" && o.text === "作ってください");
    const opTwo1 = ops.find((o) => o.type === "fillText" && o.text === "※順序に注意");
    const opTwo2 = ops.find((o) => o.type === "fillText" && o.text === "逆にすると動きません");
    const mintRects = ops.filter(
      (o) => o.type === "fillRect" && o.fillStyle === "rgba(217, 245, 230, 1)",
    );
    assert.ok(opHdr && opOne && opTwo1 && opTwo2);
    assert.equal(mintRects.length, 2);

    // 見出し (y=57.4 中心, fs=48) は青線 (y=98.7) より上側に収まる
    assert.ok(opHdr.y < 85, `expected opHdr.y < 85, got ${opHdr.y}`);

    // lineSpacing amount=0.1 でも extraAboveBaseline が負にならず、背景矩形内に 1行目・2行目とも収まる
    const rectOne = mintRects[0];
    const rectTwo = mintRects[1];
    assert.ok(
      opOne.y >= rectOne.y + 30 && opOne.y <= rectOne.y + rectOne.h,
      `expected opOne inside rectOne (${rectOne.y}..${rectOne.y + rectOne.h}), got ${opOne.y}`,
    );
    assert.ok(
      opTwo1.y >= rectTwo.y + 30 && opTwo1.y <= rectTwo.y + 50,
      `expected opTwo1 inside top half of rectTwo (${rectTwo.y}..), got ${opTwo1.y}`,
    );
    assert.ok(
      opTwo2.y >= rectTwo.y + 95 && opTwo2.y <= rectTwo.y + rectTwo.h,
      `expected opTwo2 inside bottom half of rectTwo (${rectTwo.y}..${
        rectTwo.y + rectTwo.h
      }), got ${opTwo2.y}`,
    );
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: geomHeight===0 + middleアンカーで背景と文字のY座標が一致し別図形と重ならない (issue #9 回帰)", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    // 自動高さテキストボックス (geomHeight===0, verticalAlign=middle) と別図形が重なるケースを再現
    // pos.y=500 がアンカー中心、natH=120 → resolvedY = 500 - 120/2 = 440 がボックス上端
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          background: null,
          items: [
            {
              id: "bg-shape",
              kind: "shape",
              zIndex: 0,
              x: 100,
              y: 460,
              width: 400,
              height: 80,
              shapeStyle: {
                fillColor: "rgba(200, 220, 255, 1)",
                strokeWidth: 0,
              },
              pathInfo: {
                elements: [
                  { type: 1, points: [{ x: 0, y: 0 }] },
                  { type: 2, points: [{ x: 400, y: 0 }] },
                  { type: 2, points: [{ x: 400, y: 80 }] },
                  { type: 2, points: [{ x: 0, y: 80 }] },
                  { type: 5, points: [] },
                ],
              },
            },
            {
              id: "auto-text",
              kind: "text",
              zIndex: 1,
              x: 120,
              y: 500,
              resolvedX: 120,
              resolvedY: 440,
              width: 360,
              height: 0,
              geomWidth: 360,
              geomHeight: 0,
              hasExplicitBox: false,
              naturalWidth: 360,
              naturalHeight: 120,
              align: "left",
              verticalAlign: "middle",
              padding: { top: 8, right: 8, bottom: 8, left: 8 },
              boxShapeStyle: {
                fillColor: "rgba(255, 240, 200, 1)",
                strokeWidth: 1,
                strokeColor: "rgba(0,0,0,1)",
              },
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.2,
                  lineSpacing: { mode: 0, amount: 1.5 },
                  fontSize: 24,
                  runs: [{ text: "テスト文字列", fontSize: 24, color: "rgba(0,0,0,1)" }],
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    // 背景図形（薄紫）とテキストボックス背景（薄黄色）の fillRect を取得
    const labelRect = ops.find(
      (o) => o.type === "fillRect" && o.fillStyle === "rgba(255, 240, 200, 1)",
    );
    const textOp = ops.find((o) => o.type === "fillText" && o.text === "テスト文字列");
    assert.ok(labelRect, "label background rect should be drawn");
    assert.ok(textOp, "text should be drawn");

    // 背景の上端は resolvedY (=440) を基準に計算されていること（extractorのアンカー計算が維持される）
    // lineSpacing倍率が大きい場合 extraAboveBaseline が負になり上下にずれることがあるが、
    // resolvedY を中心とした範囲内に収まることを確認
    assert.ok(
      Math.abs(labelRect.y - 440) <= 120,
      `label rect top should be near 440 (resolvedY), got ${labelRect.y}`,
    );

    // テキストのベースラインが背景矩形内に収まること（上下にはみ出さない）
    assert.ok(
      textOp.y > labelRect.y && textOp.y < labelRect.y + labelRect.h,
      `text baseline ${textOp.y} should be inside label rect (${labelRect.y}..${
        labelRect.y + labelRect.h
      })`,
    );

    // 別図形（薄青）とテキストボックス背景（薄黄）が重なっても、
    // テキストボックス背景のY座標は resolvedY (=440) を維持し、ずれないこと
    const blueRect = ops.find(
      (o) =>
        (o.type === "fillRect" || o.type === "fill") && o.fillStyle === "rgba(200, 220, 255, 1)",
    );
    assert.ok(blueRect);
    // 薄黄背景 (440..440+h) と薄青図形 (460..540) は一部重なるが、
    // テキストは薄黄背景の中に描画されるため視認性が保たれる
    assert.ok(
      textOp.y >= labelRect.y && textOp.y <= labelRect.y + labelRect.h,
      "text must stay within its own label background",
    );
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: geomWidth===0 は自動折り返しせず、UDEVGothic は Osaka-Mono を優先フォールバックする", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    // 1. x=1290 で幅 1920 付近まで届くテキストでも、geomWidth===0 なら途中改行されない
    // 2. UDEVGothic-Regular は 1:2 半角等幅フォールバックとして Osaka-Mono を Menlo より前に含む
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          background: null,
          items: [
            {
              id: "right-edge-auto",
              kind: "text",
              zIndex: 0,
              x: 1290,
              y: 450,
              resolvedX: 1290,
              resolvedY: 450,
              width: 455,
              height: 56,
              geomWidth: 0,
              geomHeight: 0,
              hasExplicitBox: false,
              align: "left",
              verticalAlign: "top",
              padding: { top: 4, right: 4, bottom: 4, left: 4 },
              paragraphs: [
                {
                  align: "left",
                  lineSpacing: { mode: 0, amount: 0.1 },
                  fontSize: 48,
                  runs: [
                    {
                      text: "(2) repoにチェックを入れる",
                      fontSize: 48,
                      fontName: "HiraKakuProN-W3",
                      color: "rgba(0,0,0,1)",
                    },
                  ],
                },
              ],
            },
            {
              id: "udev-code",
              kind: "text",
              zIndex: 1,
              x: 141,
              y: 380,
              resolvedX: 141,
              resolvedY: 380,
              width: 1389,
              height: 120,
              geomWidth: 0,
              geomHeight: 0,
              hasExplicitBox: false,
              align: "left",
              verticalAlign: "top",
              padding: { top: 4, right: 4, bottom: 4, left: 4 },
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.0,
                  fontSize: 48,
                  runs: [
                    {
                      text: "if( req.query.test1 ) // 長めのコメント文字列チェックテスト",
                      fontSize: 48,
                      fontName: "UDEVGothic-Regular",
                      color: "rgba(0,0,0,1)",
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const textOps = ops.filter((o) => o.type === "fillText");
    const autoOps = textOps.filter((o) => o.text.includes("repo") || o.text === "る");
    assert.equal(autoOps.length, 1);
    assert.equal(autoOps[0].text, "(2) repoにチェックを入れる");

    const codeOps = textOps.filter((o) => o.text.includes("req.query.test1"));
    assert.equal(codeOps.length, 1);
    assert.ok(
      codeOps[0].font.includes("Osaka-Mono") &&
        codeOps[0].font.indexOf("Osaka-Mono") < codeOps[0].font.indexOf("Menlo"),
      `expected Osaka-Mono before Menlo in ${codeOps[0].font}`,
    );
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: lineSpacing倍率<0.5とspaceBefore併用時にmaxFs*0.5下限クランプで末尾行が溢れない", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const paragraphs = Array.from({ length: 18 }, (_, i) => ({
      align: "left" as const,
      lineSpacing: { mode: 0, amount: 0.2 },
      spaceBefore: 37,
      fontSize: 36,
      runs: [
        {
          text: `Synthetic line ${String(i + 1).padStart(2, "0")}`,
          fontSize: 36,
          fontName: "Menlo",
          color: "rgba(0,0,0,1)",
        },
      ],
    }));
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          background: { fillColor: "rgba(255,255,255,1)" },
          items: [
            {
              id: "tight-log-box",
              kind: "text",
              zIndex: 0,
              x: 100,
              y: 100,
              resolvedX: 100,
              resolvedY: 100,
              width: 900,
              height: 845,
              geomWidth: 900,
              geomHeight: 845,
              hasExplicitBox: true,
              align: "left",
              verticalAlign: "top",
              padding: { top: 4, right: 4, bottom: 4, left: 4 },
              paragraphs,
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);
    const lineOps = ops.filter(
      (o) => o.type === "fillText" && o.text.startsWith("Synthetic line "),
    );
    assert.equal(lineOps.length, 18);
    const step = lineOps[1].y - lineOps[0].y;
    assert.ok(step > 40 && step < 50, `expected step ~45.6px without 0.5*maxFs clamp, got ${step}`);
    assert.ok(
      lineOps[17].y < 100 + 845,
      `expected final line baseline (${lineOps[17].y}) inside box bottom (945)`,
    );
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: geomWidth===0の左寄せテキストはスライド右端(またはnaturalWidth大きい方)で折り返し右溢れを防ぐ", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          background: { fillColor: "rgba(255,255,255,1)" },
          items: [
            {
              id: "long-path-auto",
              kind: "text",
              zIndex: 0,
              x: 70,
              y: 200,
              resolvedX: 70,
              resolvedY: 200,
              width: 1600,
              height: 120,
              geomWidth: 0,
              geomHeight: 0,
              hasExplicitBox: false,
              align: "left",
              verticalAlign: "top",
              padding: { top: 4, right: 4, bottom: 4, left: 4 },
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 48,
                  runs: [
                    {
                      text: "/seg".repeat(55),
                      fontSize: 48,
                      fontName: "CourierNewPSMT",
                      color: "rgba(0,0,0,1)",
                    },
                  ],
                },
              ],
            },
            {
              id: "wide-note-auto",
              kind: "text",
              zIndex: 1,
              x: 900,
              y: 500,
              resolvedX: 900,
              resolvedY: 500,
              width: 1200,
              height: 80,
              geomWidth: 0,
              geomHeight: 0,
              hasExplicitBox: false,
              align: "left",
              verticalAlign: "top",
              padding: { top: 4, right: 4, bottom: 4, left: 4 },
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 40,
                  runs: [
                    {
                      text: "seg ".repeat(26).trim(),
                      fontSize: 40,
                      fontName: "Helvetica",
                      color: "rgba(0,0,0,1)",
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);
    const wrappedLines = ops.filter(
      (o) => o.type === "fillText" && o.text.includes("/") && o.y < 400,
    );
    assert.ok(
      wrappedLines.length >= 2,
      `expected slide-edge wrap into >=2 lines, got ${wrappedLines.length}`,
    );
    const noteLines = ops.filter((o) => o.type === "fillText" && o.y >= 480);
    assert.equal(
      noteLines.length,
      1,
      "rawW > (sceneW - boxLeft) の単一行テキストは不要に折り返さない",
    );
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});
test("RichKeynoteExtractor & CanvasRenderer: 末尾改行の空段落を残し、中央揃えの自動高さボックスを半行ずらさない", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  const textBox = (storageId: string, y: number): IworkObjectEntry => ({
    messages: [
      {
        info: { type: 2011 },
        data: {
          super: {
            super: {
              geometry: { position: { x: 100, y }, size: { width: 600, height: 0 } },
              style: { identifier: "midStyle" },
            },
            pathsource: { bezierPathSource: { naturalSize: { width: 600, height: 56 } } },
          },
          ownedStorage: { identifier: storageId },
          isTextBox: true,
        },
      },
    ],
  });
  const storage = (text: string): IworkObjectEntry => ({
    messages: [
      {
        info: { type: 2001 },
        data: {
          text: [text],
          tableParaStyle: { entries: [{ characterIndex: 0, object: { identifier: "ps" } }] },
        },
      },
    ],
  });
  const objects = createMockObjects([
    [
      "doc",
      {
        messages: [
          {
            info: { type: 2 },
            data: {
              size: { width: 1920, height: 1080 },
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
            data: { drawablesZOrder: [{ identifier: "boxTrail" }, { identifier: "boxPlain" }] },
          },
        ],
      },
    ],
    [
      "midStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: { shapeProperties: { verticalAlignment: 1, fill: {} } },
          },
        ],
      },
    ],
    [
      "ps",
      {
        messages: [
          {
            info: { type: 2022 },
            data: { charProperties: { fontSize: 48, fontName: "HiraKakuProN-W3" } },
          },
        ],
      },
    ],
    ["stTrail", storage("GET /a\nHOST: b\n")],
    ["stPlain", storage("GET /c\nHOST: d")],
    ["boxTrail", textBox("stTrail", 500)],
    ["boxPlain", textBox("stPlain", 500)],
  ]);

  globalThis.ManabaExtIworkParser = createMockParser(objects);

  try {
    const doc = await RichKeynoteExtractor.extractDocument(new Uint8Array([1, 2, 3]));
    const items = doc.scenes[0].items;
    const trail = requireItem(items, "text", (i) => i.id === "text-boxTrail");
    const plain = requireItem(items, "text", (i) => i.id === "text-boxPlain");
    // 末尾改行の後ろの空段落が残る
    assert.equal(trail.paragraphs.length, 3);
    assert.equal(trail.paragraphs[2].runs.length, 0);
    assert.equal(plain.paragraphs.length, 2);

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const yOf = (text: string) => ops.find((o) => o.type === "fillText" && o.text === text)?.y;
    // main の自動高さボックスは boxTop 基準で統一されているため、空段落の有無で
    // 中央揃えの 1 行目 Y 座標は変わらない（空段落は保持されるが描画位置には影響しない）
    assert.ok(Math.abs(yOf("GET /c") - yOf("GET /a")) < 0.5);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("RichKeynoteExtractor & CanvasRenderer: bezierPathSourceの固有座標系スケーリングと微小高さ回転矢印の描画を保証する", async () => {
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
              size: { width: 1920, height: 1080 },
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
                { identifier: "docIcon" },
                { identifier: "rotCircle" },
                { identifier: "leftArrow" },
              ],
            },
          },
        ],
      },
    ],
    [
      "fillStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: { shapeProperties: { fill: { color: { r: 0, g: 0, b: 0, a: 1 } } } },
          },
        ],
      },
    ],
    [
      "arrowStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: {
              shapeProperties: {
                fill: {},
                stroke: { color: { r: 0, g: 0, b: 0, a: 1 }, width: 7, pattern: { type: 1 } },
                headLineEnd: {
                  identifier: "simple arrow",
                  isFilled: true,
                  endPoint: { x: 3, y: 0 },
                  path: {
                    elements: [
                      { type: 1, points: [{ x: 0, y: 0 }] },
                      { type: 2, points: [{ x: 3, y: 6 }] },
                      { type: 2, points: [{ x: 6, y: 0 }] },
                      { type: 5, points: [] },
                    ],
                  },
                },
              },
            },
          },
        ],
      },
    ],
    [
      "docIcon",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: {
                    position: { x: 150, y: 630 },
                    size: { width: 85.73, height: 111.02 },
                  },
                },
                style: { identifier: "fillStyle" },
                pathsource: {
                  bezierPathSource: {
                    naturalSize: { width: 85.73, height: 111.02 },
                    path: {
                      elements: [
                        { type: 1, points: [{ x: 0, y: 0 }] },
                        { type: 2, points: [{ x: 279.25, y: 0 }] },
                        { type: 2, points: [{ x: 279.25, y: 361.625 }] },
                        { type: 2, points: [{ x: 0, y: 361.625 }] },
                        { type: 5, points: [] },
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
    [
      "rotCircle",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 400, y: 100 }, size: { width: 100, height: 100 } },
                },
                style: { identifier: "fillStyle" },
                pathsource: {
                  bezierPathSource: {
                    naturalSize: { width: 100, height: 100 },
                    path: {
                      elements: [
                        { type: 1, points: [{ x: 85.355339, y: 14.644661 }] },
                        {
                          type: 4,
                          points: [
                            { x: 104.881554, y: 34.170876 },
                            { x: 104.881554, y: 65.829124 },
                            { x: 85.355339, y: 85.355339 },
                          ],
                        },
                        {
                          type: 4,
                          points: [
                            { x: 65.829124, y: 104.881554 },
                            { x: 34.170876, y: 104.881554 },
                            { x: 14.644661, y: 85.355339 },
                          ],
                        },
                        {
                          type: 4,
                          points: [
                            { x: -4.881554, y: 65.829124 },
                            { x: -4.881554, y: 34.170876 },
                            { x: 14.644661, y: 14.644661 },
                          ],
                        },
                        {
                          type: 4,
                          points: [
                            { x: 34.170876, y: -4.881554 },
                            { x: 65.829124, y: -4.881554 },
                            { x: 85.355339, y: 14.644661 },
                          ],
                        },
                        { type: 5, points: [] },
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
    [
      "leftArrow",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: {
                    position: { x: 430, y: 382 },
                    size: { width: 658, height: 2.201305815147797e-14 },
                    angle: 180,
                  },
                },
                style: { identifier: "arrowStyle" },
                pathsource: {
                  bezierPathSource: {
                    naturalSize: { width: 658, height: 2.201305815147797e-14 },
                    path: {
                      elements: [
                        { type: 1, points: [{ x: 0, y: 0 }] },
                        { type: 2, points: [{ x: 658, y: 2.201305815147797e-14 }] },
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
    const items = doc.scenes[0].items;
    const icon = requireItem(items, "shape", (i) => i.id === "docIcon");
    const circle = requireItem(items, "shape", (i) => i.id === "rotCircle");
    const arrow = requireItem(items, "shape", (i) => i.id === "leftArrow");

    assert.ok(
      Math.abs((requireValue(icon.pathInfo, "icon.pathInfo").naturalWidth ?? 0) - 279.25) < 1e-4,
    );
    assert.ok(
      Math.abs((requireValue(icon.pathInfo, "icon.pathInfo").naturalHeight ?? 0) - 361.625) < 1e-4,
    );
    assert.ok(
      Math.abs((requireValue(circle.pathInfo, "circle.pathInfo").naturalWidth ?? 0) - 100) < 1e-3,
    );
    assert.ok(
      Math.abs((requireValue(circle.pathInfo, "circle.pathInfo").naturalHeight ?? 0) - 100) < 1e-3,
    );
    assert.equal(arrow.isLine, true);
    assert.equal(arrow.height, 0);

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    // docIcon の lineTo 頂点が 150+85.73, 630+111.02 に正規化されていること
    const iconLineTos = ops.filter(
      (o) => o.type === "lineTo" && o.x >= 150 && o.x <= 240 && o.y >= 630 && o.y <= 750,
    );
    assert.ok(
      iconLineTos.some((o) => Math.abs(o.x - 235.73) < 0.1 && Math.abs(o.y - 741.02) < 0.1),
    );
    assert.ok(!ops.some((o) => o.type === "lineTo" && o.y > 800));

    // leftArrow の線描画 (stroke) と矢尻 (fill) の両方が実行されること
    const arrowRotIdx = ops.findIndex(
      (o) => o.type === "rotate" && Math.abs(o.rad + Math.PI) < 1e-6,
    );
    assert.ok(arrowRotIdx >= 0);
    const arrowOps = ops.slice(arrowRotIdx);
    assert.ok(arrowOps.some((o) => o.type === "stroke"));
    assert.ok(arrowOps.some((o) => o.type === "fill"));

    // 塗りつぶし矢印の軸線 (stroke) は先端 (x=430+658=1088) より手前で止まり突き抜けない
    const arrowMove = requireValue(
      arrowOps.find((o) => o.type === "moveTo"),
      "arrowMove",
    );
    const arrowLine = requireValue(
      arrowOps.find((o) => o.type === "lineTo"),
      "arrowLine",
    );
    assert.equal(arrowMove.x, 430);
    assert.ok(
      arrowLine.x > 1060 && arrowLine.x < 1075,
      `expected trimmed head < 1075, got ${arrowLine.x}`,
    );
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: 双方向短矢印と接続線でも棒の先端が塗りつぶし矢尻を突き抜けない", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          items: [
            {
              id: "short-dbl",
              kind: "shape",
              zIndex: 0,
              x: 422,
              y: 235,
              width: 63,
              height: 0,
              angle: 90,
              isLine: true,
              shapeStyle: {
                strokeColor: "rgba(0, 0, 0, 1)",
                strokeWidth: 6,
                headLineEnd: { identifier: "simple arrow", isFilled: true },
                tailLineEnd: { identifier: "simple arrow", isFilled: true },
              },
            },
            {
              id: "conn-dbl",
              kind: "connection",
              zIndex: 1,
              x: 0,
              y: 0,
              width: 200,
              height: 100,
              pathInfo: {
                isConnection: true,
                elements: [
                  { type: 1, points: [{ x: 100, y: 500 }] },
                  { type: 2, points: [{ x: 300, y: 500 }] },
                ],
              },
              shapeStyle: {
                strokeColor: "rgba(0, 0, 0, 1)",
                strokeWidth: 6,
                headLineEnd: { identifier: "simple arrow", isFilled: true },
                tailLineEnd: { identifier: "simple arrow", isFilled: true },
              },
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    // short-dbl (x=422..485): 両端とも矢尻の先端 (422, 485) から約 18.9px 内側で軸が終わる
    const dblMove = ops.find((o) => o.type === "moveTo" && o.y === 235);
    const dblLine = ops.find((o) => o.type === "lineTo" && o.y === 235);
    assert.ok(dblMove && dblMove.x > 435 && dblMove.x < 445);
    assert.ok(dblLine && dblLine.x > 460 && dblLine.x < 472);

    // conn-dbl (x=100..300): 両端とも 100, 300 の内側で軸が止まる
    const connMoves = ops.filter((o) => o.type === "moveTo" && o.y === 500);
    const connLines = ops.filter((o) => o.type === "lineTo" && o.y === 500);
    assert.ok(connMoves[0].x > 115 && connMoves[0].x < 125);
    assert.ok(connLines[connLines.length - 1].x > 275 && connLines[connLines.length - 1].x < 285);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: LineEndArchiveのelementsとendPointから矢尻形状描画と厳密セットバックを行う", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  const diamondPath = [
    { type: 1, points: [{ x: 3, y: 0 }] },
    { type: 2, points: [{ x: 6, y: 3 }] },
    { type: 2, points: [{ x: 3, y: 6 }] },
    { type: 2, points: [{ x: 0, y: 3 }] },
    { type: 5, points: [] },
  ];
  const openChevronPath = [
    { type: 1, points: [{ x: 0, y: 0 }] },
    { type: 2, points: [{ x: 3, y: 5 }] },
    { type: 2, points: [{ x: 6, y: 0 }] },
  ];
  const circlePath = [
    { type: 1, points: [{ x: 3, y: 0 }] },
    {
      type: 4,
      points: [
        { x: 4.656854, y: 0 },
        { x: 6, y: 1.343146 },
        { x: 6, y: 3 },
      ],
    },
    {
      type: 4,
      points: [
        { x: 6, y: 4.656854 },
        { x: 4.656854, y: 6 },
        { x: 3, y: 6 },
      ],
    },
    {
      type: 4,
      points: [
        { x: 1.343146, y: 6 },
        { x: 0, y: 4.656854 },
        { x: 0, y: 3 },
      ],
    },
    {
      type: 4,
      points: [
        { x: 0, y: 1.343146 },
        { x: 1.343146, y: 0 },
        { x: 3, y: 0 },
      ],
    },
    { type: 5, points: [] },
  ];

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          items: [
            {
              id: "diamond-to-circle",
              kind: "shape",
              zIndex: 0,
              x: 100,
              y: 200,
              width: 300,
              height: 0,
              angle: 0,
              isLine: true,
              shapeStyle: {
                strokeColor: "rgba(0, 0, 0, 1)",
                strokeWidth: 5, // targetSpan=18, scale=3
                tailLineEnd: {
                  identifier: "filled diamond",
                  isFilled: true,
                  endPoint: { x: 3, y: 0 }, // setback = 6*3 - 0.5 = 17.5
                  elements: diamondPath,
                },
                headLineEnd: {
                  identifier: "filled circle",
                  isFilled: true,
                  endPoint: { x: 3, y: 3 }, // setback = 3*3 - 0.5 = 8.5 (円の中心)
                  elements: circlePath,
                },
              },
            },
            {
              id: "hollow-diamond",
              kind: "shape",
              zIndex: 1,
              x: 100,
              y: 600,
              width: 300,
              height: 0,
              angle: 0,
              isLine: true,
              shapeStyle: {
                strokeColor: "rgba(0, 0, 0, 1)",
                strokeWidth: 5, // targetSpan=18, scale=3
                headLineEnd: {
                  identifier: "hollow diamond",
                  isFilled: false,
                  endPoint: { x: 3, y: 0 }, // tipY-endY=6 → setback = 6*3 = 18 (中空内部を横切らない)
                  elements: diamondPath,
                },
              },
            },
            {
              id: "open-chevron",
              kind: "shape",
              zIndex: 2,
              x: 100,
              y: 400,
              width: 300,
              height: 0,
              angle: 0,
              isLine: true,
              shapeStyle: {
                strokeColor: "rgba(0, 0, 0, 1)",
                strokeWidth: 5,
                headLineEnd: {
                  identifier: "open arrow",
                  isFilled: false,
                  endPoint: { x: 3, y: 5 }, // setback = 0 (先端頂点に接続)
                  elements: openChevronPath,
                },
              },
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    // diamond(setback=17.5) と circle(setback=8.5) で左右のセットバック距離が非対称に反映される
    const line1Move = ops.find((o) => o.type === "moveTo" && o.y === 200);
    const line1End = ops.find((o) => o.type === "lineTo" && o.y === 200);
    assert.ok(line1Move && Math.abs(line1Move.x - 117.5) < 0.01);
    assert.ok(line1End && Math.abs(line1End.x - 391.5) < 0.01);
    // filled circle の bezierCurveTo が描画されていること
    assert.equal(ops.filter((o) => o.type === "bezierCurveTo").length, 4);

    // hollow diamond (isFilled: false, endPoint=(3,0), tipY=6) は tipY-endY 由来で
    // setback=18 となり、軸線は先端 (400,600) まで伸びず後頂点 (382,600) で止まる
    const line3Move = ops.find(
      (o) => o.type === "moveTo" && o.y === 600 && Math.abs(o.x - 100) < 0.01,
    );
    const line3End = ops.find(
      (o) => o.type === "lineTo" && o.y === 600 && Math.abs(o.x - 382) < 0.01,
    );
    assert.ok(line3Move);
    assert.ok(line3End);
    assert.ok(!ops.some((o) => o.type === "lineTo" && o.y === 600 && Math.abs(o.x - 400) < 0.01));
    // hollow diamond は塗りつぶされず stroke で描かれる (fill は filled な 2 矢尻のみ)
    assert.equal(ops.filter((o) => o.type === "fill").length, 2);

    // open arrow (endPoint = (3,5)) はセットバック 0 で先端まで描かれ、矢尻は stroke で描画される
    const line2Move = requireValue(
      ops.find((o) => o.type === "moveTo" && o.y === 400),
      "line2Move",
    );
    const line2End = requireValue(
      ops.find((o) => o.type === "lineTo" && o.y === 400),
      "line2End",
    );
    assert.equal(line2Move.x, 100);
    assert.equal(line2End.x, 400);
    // open arrow の頂点座標 (0,0) が描かれていること
    const openTipMove = ops.findLast((o) => o.type === "moveTo");
    assert.ok(openTipMove && openTipMove.x < 0);
    assert.equal(ops[ops.length - 1].type, "stroke");
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("RichKeynoteExtractor: TransformGradient/SmartStroke/Reflection を実スキーマフィールド名で抽出する", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;

  const objects = createMockObjects([
    [
      "doc",
      {
        messages: [
          {
            info: { type: 2 },
            data: {
              size: { width: 1920, height: 1080 },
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
            data: { drawablesZOrder: [{ identifier: "radialShape" }, { identifier: "chalkLine" }] },
          },
        ],
      },
    ],
    [
      "radialShape",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 100, y: 100 }, size: { width: 200, height: 100 } },
                },
                style: { identifier: "radialStyle" },
                pathsource: {
                  scalarPathSource: {
                    type: 0,
                    scalar: 14,
                    naturalSize: { width: 200, height: 100 },
                  },
                },
              },
            },
          },
        ],
      },
    ],
    [
      "chalkLine",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 0, y: 400 }, size: { width: 300, height: 0 } },
                },
                style: { identifier: "chalkStyle" },
              },
            },
          },
        ],
      },
    ],
    // 2025 (TSWP.ShapeStyleArchive) の TSD 系プロパティは super.shapeProperties に載る
    [
      "radialStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: {
              super: {
                shapeProperties: {
                  fill: {
                    gradient: {
                      type: 1,
                      opacity: 0.5,
                      transformgradient: {
                        start: { x: 25, y: 25 },
                        end: { x: 75, y: 75 },
                        baseNaturalSize: { width: 100, height: 100 },
                      },
                      stops: [
                        { fraction: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
                        { fraction: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
                      ],
                    },
                  },
                  stroke: {
                    color: { r: 0, g: 0, b: 0, a: 1 },
                    width: 4,
                    pattern: { type: 1 },
                    smartStroke: {
                      strokeName: "Chalk2",
                      randomSeed: 42,
                      patternOffsetDistance: 3.5,
                    },
                  },
                  reflection: { opacity: 0.5 },
                },
              },
            },
          },
        ],
      },
    ],
    // 3015 (TSD.ShapeStyleArchive) は shapeProperties 直下
    [
      "chalkStyle",
      {
        messages: [
          {
            info: { type: 3015 },
            data: {
              shapeProperties: {
                stroke: {
                  color: { r: 0.2, g: 0.2, b: 0.2, a: 1 },
                  width: 6,
                  smartStroke: { strokeName: "Chalk2", randomSeed: 7 },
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
    assert.equal(doc.scenes.length, 1);
    const items = doc.scenes[0].items;

    const radial = requireItem(items, "shape", (i) => i.id === "radialShape");
    const g = requireValue(radial.shapeStyle.fillGradient, "radial.shapeStyle.fillGradient");
    assert.equal(g.type, "radial");
    assert.deepEqual(g.start, { x: 25, y: 25 });
    assert.deepEqual(g.end, { x: 75, y: 75 });
    assert.deepEqual(g.baseNaturalSize, { width: 100, height: 100 });
    assert.equal(g.opacity, 0.5);
    assert.equal(g.stops.length, 2);
    assert.equal(g.stops[0].color, "rgba(255, 0, 0, 1)");
    assert.equal(g.stops[1].fraction, 1);
    assert.deepEqual(radial.shapeStyle.smartStroke, {
      strokeName: "Chalk2",
      randomSeed: 42,
      patternOffsetDistance: 3.5,
    });
    assert.deepEqual(radial.shapeStyle.reflection, { opacity: 0.5, transparency: 0.5 });

    const chalk = requireItem(items, "shape", (i) => i.id === "chalkLine");
    assert.equal(chalk.shapeStyle.smartStroke?.strokeName, "Chalk2");
    assert.equal(chalk.shapeStyle.smartStroke?.randomSeed, 7);
    assert.equal(chalk.shapeStyle.smartStroke?.patternOffsetDistance, null);
    assert.equal(chalk.shapeStyle.reflection, null);
    assert.equal(chalk.shapeStyle.dashPattern, null);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
  }
});

test("CanvasRenderer: 放射グラデーション座標写像・smartStrokeブラシdash・反射パスを検証する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          items: [
            {
              // baseNaturalSize {100,100} の自然座標: (25,25)->(150,125), (75,75)->(250,175)
              id: "radial-offset",
              kind: "shape",
              zIndex: 0,
              x: 100,
              y: 100,
              width: 200,
              height: 100,
              shapeStyle: {
                fillGradient: {
                  type: "radial",
                  opacity: 1,
                  start: { x: 25, y: 25 },
                  end: { x: 75, y: 75 },
                  baseNaturalSize: { width: 100, height: 100 },
                  stops: [
                    { fraction: 0, color: "rgba(255, 0, 0, 1)" },
                    { fraction: 1, color: "rgba(0, 0, 255, 1)" },
                  ],
                },
              },
            },
            {
              // baseNaturalSize 無し → 0..1 正規化座標として解釈
              id: "radial-normalized",
              kind: "shape",
              zIndex: 1,
              x: 100,
              y: 300,
              width: 200,
              height: 100,
              shapeStyle: {
                fillGradient: {
                  type: "radial",
                  start: { x: 0.25, y: 0.25 },
                  end: { x: 0.75, y: 0.75 },
                  stops: [{ fraction: 0, color: "rgba(0, 255, 0, 1)" }],
                },
              },
            },
            {
              // start/end 無し → 中心フォールバック
              id: "radial-centered",
              kind: "shape",
              zIndex: 2,
              x: 100,
              y: 500,
              width: 200,
              height: 100,
              shapeStyle: {
                fillGradient: {
                  type: "radial",
                  stops: [{ fraction: 0, color: "rgba(0, 0, 0, 1)" }],
                },
              },
            },
            {
              id: "chalk-shape",
              kind: "shape",
              zIndex: 3,
              x: 500,
              y: 100,
              width: 120,
              height: 80,
              shapeStyle: {
                fillColor: "rgba(255, 255, 255, 1)",
                strokeColor: "rgba(0, 0, 0, 1)",
                strokeWidth: 4,
                smartStroke: { strokeName: "Chalk2", randomSeed: 7 },
              },
            },
            {
              // dashPattern があれば smartStroke より優先
              id: "dash-override",
              kind: "shape",
              zIndex: 4,
              x: 500,
              y: 300,
              width: 120,
              height: 80,
              shapeStyle: {
                fillColor: null,
                strokeColor: "rgba(0, 0, 0, 1)",
                strokeWidth: 4,
                dashPattern: [6, 4],
                smartStroke: { strokeName: "Chalk2", randomSeed: 7 },
              },
            },
            {
              // 反射あり: 形状の下に垂直反転したフェード付きパスが描かれる
              id: "reflected",
              kind: "shape",
              zIndex: 5,
              x: 500,
              y: 500,
              width: 120,
              height: 80,
              shapeStyle: {
                fillColor: "rgba(0, 0, 255, 1)",
                strokeColor: "rgba(0, 0, 0, 1)",
                strokeWidth: 2,
                reflection: { opacity: 0.5, transparency: 0.5 },
              },
            },
            {
              // 反射なし: scale(1,-1) の反射パスが発生しない
              id: "plain",
              kind: "shape",
              zIndex: 6,
              x: 500,
              y: 700,
              width: 120,
              height: 80,
              shapeStyle: { fillColor: "rgba(0, 255, 0, 1)", reflection: null },
            },
            {
              // 反射無効: opacity=0 なら transparency=1 でも反射パスを描かない
              id: "reflection-zero-opacity",
              kind: "shape",
              zIndex: 7,
              x: 500,
              y: 900,
              width: 120,
              height: 80,
              shapeStyle: {
                fillColor: "rgba(255, 0, 255, 1)",
                reflection: { opacity: 0, transparency: 1 },
              },
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const radialOps = ops.filter((o) => o.type === "createRadialGradient");
    assert.equal(radialOps.length, 3);
    // baseNaturalSize スケール: 中心 (x0,y0)=(100+25*2, 100+25*1)=(150,125)。
    // end (75,75)->(250,175) は外円周上の一点なので r1=hypot(100,50) であり、
    // Canvas2D の外円中心 (x1,y1) は内円中心と同じ (x0,y0) になる
    const g0 = radialOps[0];
    assert.equal(g0.x0, 150);
    assert.equal(g0.y0, 125);
    assert.equal(g0.r0, 0);
    assert.equal(g0.x1, 150);
    assert.equal(g0.y1, 125);
    assert.ok(Math.abs(g0.r1 - Math.hypot(100, 50)) < 1e-9);
    // 正規化座標フォールバックも同じ写像になる
    const g1 = radialOps[1];
    assert.equal(g1.x0, 150);
    assert.equal(g1.y0, 325);
    assert.equal(g1.x1, 150);
    assert.equal(g1.y1, 325);
    // 中心フォールバック: cx=200, cy=550, r1=max(200,100)/2=100
    const g2 = radialOps[2];
    assert.equal(g2.x0, 200);
    assert.equal(g2.y0, 550);
    assert.equal(g2.x1, 200);
    assert.equal(g2.y1, 550);
    assert.equal(g2.r1, 100);

    // smartStroke: Chalk2 は単発均一線ではなくブラシストローク＋粒状グレインとして描かれ、
    // 明示 dashPattern [6,4] がある要素では smartStroke を上書きして破線のみで描画される
    const strokes = ops.filter((o) => o.type === "stroke");
    assert.ok(strokes.length >= 4, "Chalk2 により複数ストロークが描画されること");
    assert.ok(
      ops.some((o) => o.type === "rect"),
      "Chalk2 の粒状グレインが描かれること",
    );
    const dashOps = ops.filter((o) => o.type === "setLineDash" && o.dash.length > 0);
    assert.ok(dashOps.some((o) => o.dash.length === 2 && o.dash[0] === 6 && o.dash[1] === 4));

    // 反射: scale(1,-1) が3スライス分 + クリップ, 本体とは別の fill が追加される
    const flipOps = ops.filter((o) => o.type === "scale" && o.sx === 1 && o.sy === -1);
    assert.equal(flipOps.length, 3);
    const clipOps = ops.filter((o) => o.type === "clip");
    assert.ok(clipOps.length >= 4); // 反射帯1 + スライス3
    const fillOps = ops.filter((o) => o.type === "fill");
    // 本体7枚 (dash-override は fillColor:null でストロークのみ) + 反射3枚
    assert.ok(fillOps.length >= 10, `fill ops: ${fillOps.length}`);
    // 反射パスは形状直下 (y=580..660) のミラーなので translate(0, 2*(500+80)) が記録される
    assert.ok(ops.some((o) => o.type === "translate" && o.x === 0 && o.y === 1160));

    // reflection: null または opacity=0 の図形では反射パスが追加されない (flip は先ほどの3のみ)
    assert.equal(ops.filter((o) => o.type === "scale" && o.sy === -1).length, 3);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("RichKeynoteExtractor: editableBezierPathSourceのsubpaths実bbox正規化とpointPathSource制御点抽出を行う", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  const node = (x: number, y: number) => ({
    nodePoint: { x, y },
    inControlPoint: { x, y },
    outControlPoint: { x, y },
    type: 1,
  });
  const objects = createMockObjects([
    [
      "doc",
      {
        messages: [
          {
            info: { type: 2 },
            data: {
              size: { width: 1920, height: 1080 },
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
            data: { drawablesZOrder: [{ identifier: "ebShape" }, { identifier: "ppsShape" }] },
          },
        ],
      },
    ],
    [
      "fillStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: { shapeProperties: { fill: { color: { r: 0, g: 0, b: 0, a: 1 } } } },
          },
        ],
      },
    ],
    [
      "ebShape",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 100, y: 100 }, size: { width: 200, height: 120 } },
                },
                style: { identifier: "fillStyle" },
                pathsource: {
                  editableBezierPathSource: {
                    // subpaths の実bbox は (50,20)-(150,80) の 100x60 であり naturalSize とは異なる
                    naturalSize: { width: 400, height: 300 },
                    subpaths: [
                      {
                        closed: true,
                        nodes: [node(50, 20), node(150, 20), node(150, 80), node(50, 80)],
                      },
                    ],
                  },
                },
              },
            },
          },
        ],
      },
    ],
    [
      "ppsShape",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 400, y: 100 }, size: { width: 200, height: 100 } },
                },
                style: { identifier: "fillStyle" },
                pathsource: {
                  pointPathSource: {
                    type: 1,
                    point: { x: 30, y: 10 },
                    naturalSize: { width: 100, height: 50 },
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
    const items = doc.scenes[0].items;
    const eb = requireItem(items, "shape", (i) => i.id === "ebShape");
    const pps = requireItem(items, "shape", (i) => i.id === "ppsShape");
    const ebPath = requireValue(eb.pathInfo, "eb.pathInfo");
    const ppsPath = requireValue(pps.pathInfo, "pps.pathInfo");

    // editableBezierPathSource: 実曲線bbox (100x60) が naturalWidth/naturalHeight へ反映され、
    // 要素は bbox 原点 (50,20) 分だけシフトされる
    assert.ok(Math.abs((ebPath.naturalWidth ?? 0) - 100) < 1e-9);
    assert.ok(Math.abs((ebPath.naturalHeight ?? 0) - 60) < 1e-9);
    assert.deepEqual(ebPath.elements[0].points[0], { x: 0, y: 0 });
    assert.deepEqual(ebPath.elements[1].points[0], { x: 100, y: 0 });

    // pointPathSource: TSD.PointPathSourceArchive の type / point / naturalSize がそのまま抽出される
    assert.equal(ppsPath.pointType, 1);
    assert.deepEqual(ppsPath.controlPoint, { x: 30, y: 10 });
    assert.ok(Math.abs((ppsPath.naturalWidth ?? 0) - 100) < 1e-9);
    assert.ok(Math.abs((ppsPath.naturalHeight ?? 0) - 50) < 1e-9);

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const hasOp = (type: string, x: number, y: number) =>
      ops.some((o) => o.type === type && Math.abs(o.x - x) < 1e-6 && Math.abs(o.y - y) < 1e-6);

    // ebShape は 200x120 へスケールされ、bbox 原点が (100,100) に描画される
    assert.ok(hasOp("moveTo", 100, 100));
    assert.ok(hasOp("lineTo", 300, 100));
    assert.ok(hasOp("lineTo", 300, 220));

    // ppsShape の右向き矢印は制御点由来の headW=30*(200/100)=60, shaftInset=10*(100/50)=20 で描画される
    assert.ok(hasOp("moveTo", 400, 120));
    assert.ok(hasOp("lineTo", 540, 120));
    assert.ok(hasOp("lineTo", 540, 100));
    assert.ok(hasOp("lineTo", 600, 150));
    assert.ok(hasOp("lineTo", 540, 200));
    assert.ok(hasOp("lineTo", 540, 180));
    assert.ok(hasOp("lineTo", 400, 180));
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: pointPathSourceの矢印(0/1/10)と星(100)をcontrolPointで忠実に描画する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  const pps = (
    pointType: number,
    controlPoint: { x: number; y: number } | null,
    natW = 100,
    natH = 50,
  ): PathInfo => ({
    elements: [],
    pointType,
    controlPoint,
    naturalWidth: natW,
    naturalHeight: natH,
  });
  const shape = (id: string, x: number, y: number, pathInfo: PathInfo, w = 200, h = 100) => ({
    id,
    kind: "shape" as const,
    zIndex: 0,
    x,
    y,
    width: w,
    height: h,
    angle: 0,
    pathInfo,
    shapeStyle: { fillColor: "rgba(0, 0, 0, 1)" },
  });

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          items: [
            shape("arrow-right", 0, 0, pps(1, { x: 30, y: 10 })),
            shape("arrow-left", 300, 0, pps(0, { x: 30, y: 10 })),
            shape("arrow-double", 600, 0, pps(10, { x: 25, y: 12.5 })),
            shape("arrow-fallback", 900, 0, pps(1, null)),
            shape("star-cp", 0, 200, pps(100, { x: 50, y: 32 }, 100, 100), 100, 100),
            shape("star-fallback", 200, 200, pps(100, null, 100, 100), 100, 100),
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const hasOp = (type: string, x: number, y: number) =>
      ops.some((o) => o.type === type && Math.abs(o.x - x) < 1e-6 && Math.abs(o.y - y) < 1e-6);

    // 右向き矢印: controlPoint.x=30 → headW=30*(200/100)=60, controlPoint.y=10 → shaftInset=10*(100/50)=20
    assert.ok(hasOp("moveTo", 0, 20));
    assert.ok(hasOp("lineTo", 140, 20));
    assert.ok(hasOp("lineTo", 140, 0));
    assert.ok(hasOp("lineTo", 200, 50));
    assert.ok(hasOp("lineTo", 140, 100));
    assert.ok(hasOp("lineTo", 140, 80));
    assert.ok(hasOp("lineTo", 0, 80));

    // 左向き矢印: 同じ制御点で headW=60, shaftInset=20
    assert.ok(hasOp("moveTo", 300, 50));
    assert.ok(hasOp("lineTo", 360, 0));
    assert.ok(hasOp("lineTo", 360, 20));
    assert.ok(hasOp("lineTo", 500, 20));
    assert.ok(hasOp("lineTo", 500, 80));
    assert.ok(hasOp("lineTo", 360, 80));
    assert.ok(hasOp("lineTo", 360, 100));

    // 双方向矢印: headW=25*(200/100)=50, shaftInset=12.5*(100/50)=25
    assert.ok(hasOp("moveTo", 600, 50));
    assert.ok(hasOp("lineTo", 650, 0));
    assert.ok(hasOp("lineTo", 650, 25));
    assert.ok(hasOp("lineTo", 750, 25));
    assert.ok(hasOp("lineTo", 750, 0));
    assert.ok(hasOp("lineTo", 800, 50));
    assert.ok(hasOp("lineTo", 750, 100));
    assert.ok(hasOp("lineTo", 750, 75));
    assert.ok(hasOp("lineTo", 650, 75));
    assert.ok(hasOp("lineTo", 650, 100));

    // controlPoint 無しのフォールバック: headW=min(200*0.45, max(200*0.25, 100*0.55))=55, shaftInset=25
    assert.ok(hasOp("moveTo", 900, 25));
    assert.ok(hasOp("lineTo", 1045, 25));
    assert.ok(hasOp("lineTo", 1045, 0));
    assert.ok(hasOp("lineTo", 1100, 50));
    assert.ok(hasOp("lineTo", 1045, 100));
    assert.ok(hasOp("lineTo", 1045, 75));
    assert.ok(hasOp("lineTo", 900, 75));

    // 星 (制御点あり): 中心 (50,250) からの正規化距離 |32-50|/50=0.36 が内径比になる
    assert.ok(hasOp("moveTo", 50, 200));
    const starAngle = -Math.PI / 2 + Math.PI / 5;
    assert.ok(
      hasOp("lineTo", 50 + 50 * 0.36 * Math.cos(starAngle), 250 + 50 * 0.36 * Math.sin(starAngle)),
    );

    // 星 (フォールバック): 内径比 0.4
    assert.ok(hasOp("moveTo", 250, 200));
    assert.ok(
      hasOp("lineTo", 250 + 50 * 0.4 * Math.cos(starAngle), 250 + 50 * 0.4 * Math.sin(starAngle)),
    );
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: LineEndArchiveの各プリセットが極細線(1.5px)と太線(10px)で正しくスケールする", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  const openChevron = [
    { type: 1, points: [{ x: 0, y: 0 }] },
    { type: 2, points: [{ x: 3, y: 5 }] },
    { type: 2, points: [{ x: 6, y: 0 }] },
  ];
  const diamond = [
    { type: 1, points: [{ x: 3, y: 0 }] },
    { type: 2, points: [{ x: 6, y: 3 }] },
    { type: 2, points: [{ x: 3, y: 6 }] },
    { type: 2, points: [{ x: 0, y: 3 }] },
    { type: 5, points: [] },
  ];
  const circle = [
    { type: 1, points: [{ x: 3, y: 0 }] },
    {
      type: 4,
      points: [
        { x: 4.656854, y: 0 },
        { x: 6, y: 1.343146 },
        { x: 6, y: 3 },
      ],
    },
    {
      type: 4,
      points: [
        { x: 6, y: 4.656854 },
        { x: 4.656854, y: 6 },
        { x: 3, y: 6 },
      ],
    },
    {
      type: 4,
      points: [
        { x: 1.343146, y: 6 },
        { x: 0, y: 4.656854 },
        { x: 0, y: 3 },
      ],
    },
    {
      type: 4,
      points: [
        { x: 0, y: 1.343146 },
        { x: 1.343146, y: 0 },
        { x: 3, y: 0 },
      ],
    },
    { type: 5, points: [] },
  ];
  const invertedArrow = [
    { type: 1, points: [{ x: 3, y: 0 }] },
    { type: 2, points: [{ x: 6, y: 6 }] },
    { type: 2, points: [{ x: 0, y: 6 }] },
    { type: 5, points: [] },
  ];
  const tBar = [
    { type: 1, points: [{ x: 0, y: 0 }] },
    { type: 2, points: [{ x: 6, y: 0 }] },
  ];

  const lineItem = (id: string, y: number, strokeWidth: number, headLineEnd: LineEndStyle) => ({
    id,
    kind: "shape" as const,
    zIndex: 0,
    x: 0,
    y,
    width: 300,
    height: 0,
    angle: 0,
    isLine: true,
    shapeStyle: {
      strokeColor: "rgba(0, 0, 0, 1)",
      strokeWidth,
      headLineEnd,
    },
  });

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          items: [
            lineItem("thin-open", 100, 1.5, {
              identifier: "open arrow",
              isFilled: false,
              endPoint: { x: 3, y: 5 },
              elements: openChevron,
            }),
            lineItem("thick-open", 200, 10, {
              identifier: "open arrow",
              isFilled: false,
              endPoint: { x: 3, y: 5 },
              elements: openChevron,
            }),
            lineItem("thin-diamond", 300, 1.5, {
              identifier: "filled diamond",
              isFilled: true,
              endPoint: { x: 3, y: 0 },
              elements: diamond,
            }),
            lineItem("thick-diamond", 400, 10, {
              identifier: "filled diamond",
              isFilled: true,
              endPoint: { x: 3, y: 0 },
              elements: diamond,
            }),
            lineItem("thick-circle", 500, 10, {
              identifier: "filled circle",
              isFilled: true,
              endPoint: { x: 3, y: 3 },
              elements: circle,
            }),
            lineItem("thick-inverted", 600, 10, {
              identifier: "inverted arrow",
              isFilled: true,
              endPoint: { x: 3, y: 6 },
              elements: invertedArrow,
            }),
            lineItem("thin-tbar", 700, 1.5, {
              identifier: "line",
              isFilled: false,
              endPoint: { x: 3, y: 0 },
              elements: tBar,
            }),
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const hasOp = (type: string, x: number, y: number) =>
      ops.some((o) => o.type === type && Math.abs(o.x - x) < 1e-6 && Math.abs(o.y - y) < 1e-6);
    const shaftEnd = (y: number) =>
      requireValue(
        ops.find((o) => o.type === "lineTo" && o.y === y),
        `shaftEnd(${y})`,
      );

    // open arrow (非塗りつぶし) は太さに関わらずセットバック 0 で軸が先端まで伸びる
    assert.ok(Math.abs(shaftEnd(100).x - 300) < 1e-9);
    assert.ok(Math.abs(shaftEnd(200).x - 300) < 1e-9);
    // sw=1.5: targetSpan=max(11, 5.4)=11, scale=11/6 → moveTo(-55/6, -5.5), lineTo(-55/6, 5.5)
    assert.ok(hasOp("moveTo", -55 / 6, -5.5));
    assert.ok(hasOp("lineTo", -55 / 6, 5.5));
    // sw=10: targetSpan=36, scale=6 → moveTo(-30, -18), lineTo(-30, 18)
    assert.ok(hasOp("moveTo", -30, -18));
    assert.ok(hasOp("lineTo", -30, 18));

    // filled diamond: sw=1.5 → setback=11-0.5=10.5, sw=10 → setback=36-0.5=35.5
    assert.ok(Math.abs(shaftEnd(300).x - 289.5) < 1e-9);
    assert.ok(Math.abs(shaftEnd(400).x - 264.5) < 1e-9);
    assert.ok(hasOp("moveTo", -11, 0));
    assert.ok(hasOp("moveTo", -36, 0));

    // filled circle: sw=10, endPoint(3,3) → setback=(6-3)*6-0.5=17.5、円は 4 本のベジェで描画
    assert.ok(Math.abs(shaftEnd(500).x - 282.5) < 1e-9);
    assert.equal(ops.filter((o) => o.type === "bezierCurveTo").length, 4);

    // inverted arrow: endPoint が基部 (3,6) なのでセットバック 0 で軸は全長、頭は後方へ (-36,0) に伸びる
    assert.ok(Math.abs(shaftEnd(600).x - 300) < 1e-9);
    assert.ok(hasOp("lineTo", 0, 18));
    assert.ok(hasOp("lineTo", 0, -18));

    // T バー (line): 非塗りつぶしなのでセットバック 0、バーは進行方向と直交に (0,±5.5) へ描画
    assert.ok(Math.abs(shaftEnd(700).x - 300) < 1e-9);
    assert.ok(hasOp("moveTo", 0, -5.5));
    assert.ok(hasOp("lineTo", 0, 5.5));

    // 塗りつぶし矢尻 4 個が fill、軸 7 本 + 非塗りつぶし矢尻 3 個が stroke
    assert.equal(ops.filter((o) => o.type === "fill").length, 4);
    assert.equal(ops.filter((o) => o.type === "stroke").length, 10);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("RichKeynoteExtractor (実Protobufワイヤ): tracking・baselineShift・tabs/defaultTabStops を抽出する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;
  const ref = (id: number | bigint | string) => ({ identifier: BigInt(id) });

  try {
    const iwa = buildIwaBytes(rt, [
      {
        id: 1,
        messages: [
          {
            type: 2,
            data: {
              size: { width: 1920, height: 1080 },
              slideTree: { slides: [ref(2)] },
            },
          },
        ],
      },
      { id: 2, messages: [{ type: 4, data: { slide: ref(10), isHidden: false } }] },
      {
        id: 9,
        messages: [
          {
            type: 9,
            data: { slideProperties: { fill: { color: { r: 1, g: 1, b: 1, a: 1 } } } },
          },
        ],
      },
      {
        id: 10,
        messages: [{ type: 5, data: { style: ref(9), drawablesZOrder: [ref(20), ref(22)] } }],
      },
      {
        id: 300,
        messages: [
          {
            type: 2025,
            data: { super: { shapeProperties: { fill: { color: { r: 1, g: 1, b: 1, a: 1 } } } } },
          },
        ],
      },
      {
        id: 20,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 100, y: 100 }, size: { width: 600, height: 200 } },
                },
                style: ref(300),
              },
              ownedStorage: ref(21),
              isTextBox: true,
            },
          },
        ],
      },
      {
        id: 21,
        messages: [
          {
            type: 2001,
            data: {
              text: ["A\tB apple"],
              tableCharStyle: {
                entries: [
                  { characterIndex: 0, object: ref(30) },
                  { characterIndex: 3, object: ref(31) },
                ],
              },
              tableParaStyle: { entries: [{ characterIndex: 0, object: ref(32) }] },
            },
          },
        ],
      },
      // TSWP.CharacterStylePropertiesArchive: tracking (no=27, float) / baselineShift (no=14, float)
      {
        id: 30,
        messages: [
          {
            type: 2021,
            data: { charProperties: { fontSize: 20, tracking: 0.1, baselineShift: 5 } },
          },
        ],
      },
      {
        id: 31,
        messages: [
          {
            type: 2021,
            data: { charProperties: { fontSize: 20, baselineShift: -2 } },
          },
        ],
      },
      // TSWP.ParagraphStylePropertiesArchive: tabs (no=25, TabsArchive) / defaultTabStops (no=4)
      {
        id: 32,
        messages: [
          {
            type: 2022,
            data: {
              paraProperties: {
                alignment: 0,
                defaultTabStops: 48,
                tabs: {
                  tabs: [
                    { position: 120, alignment: 2, leader: "." },
                    { position: 60, alignment: 0, leader: "" },
                  ],
                },
              },
            },
          },
        ],
      },
      // タブ・シフトなしのプレーンテキスト (デフォルト値の検証用)
      {
        id: 22,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 100, y: 400 }, size: { width: 600, height: 100 } },
                },
                style: ref(300),
              },
              ownedStorage: ref(23),
              isTextBox: true,
            },
          },
        ],
      },
      { id: 23, messages: [{ type: 2001, data: { text: ["plain"] } }] },
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    assert.equal(doc.scenes.length, 1);

    const txt = requireItem(doc.scenes[0].items, "text", (i) => i.id === "text-20");
    assert.ok(txt);
    const para = txt.paragraphs[0];
    // タブストップは pos 昇順に正規化され、alignment/leader が保持される
    assert.deepEqual(para.tabs, [
      { pos: 60, alignment: 0, leader: "" },
      { pos: 120, alignment: 2, leader: "." },
    ]);
    assert.equal(para.defaultTabStops, 48);
    assert.equal(para.runs.length, 2);
    assert.equal(para.runs[0].text, "A\tB");
    assert.ok(
      Math.abs((para.runs[0].tracking ?? 0) - 0.1) < 1e-6,
      `tracking=${para.runs[0].tracking}`,
    );
    assert.ok(
      Math.abs(Number(para.runs[0].baselineShift) - 5) < 1e-6,
      `baselineShift=${para.runs[0].baselineShift}`,
    );
    assert.equal(para.runs[1].text, " apple");
    assert.equal(para.runs[1].tracking, 0);
    assert.ok(Math.abs(Number(para.runs[1].baselineShift) + 2) < 1e-6);

    // スタイル未指定の段落は tabs=null / baselineShift=0 がデフォルト
    const plain = requireItem(doc.scenes[0].items, "text", (i) => i.id === "text-22");
    assert.ok(plain);
    assert.equal(plain.paragraphs[0].tabs, null);
    assert.equal(plain.paragraphs[0].runs[0].baselineShift, 0);
    assert.equal(plain.paragraphs[0].runs[0].tracking, 0);

    // 描画・PDF 化まで一気通貫で通ること (タブを含むテキストの描画パスを exercising)
    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    assert.equal(pdfRes.pageCount, 1);
    assert.ok(ops.some((o) => o.type === "fillText"));
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: tracking・baselineShift・タブストップ・palt詰めを描画へ反映する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          id: "slide-1",
          slideNumber: 1,
          width: 1000,
          height: 800,
          background: { fillColor: "rgba(255, 255, 255, 1)", fillGradient: null },
          items: [
            {
              id: "txt1",
              kind: "text",
              zIndex: 0,
              x: 100,
              y: 100,
              width: 500,
              height: 500,
              geomWidth: 500,
              geomHeight: 500,
              hasExplicitBox: true,
              align: "left",
              verticalAlign: "top",
              padding: { top: 4, right: 4, bottom: 4, left: 4 },
              paragraphs: [
                // tracking 0.1 * fontSize 20 = +2px / glyph
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  runs: [{ text: "AB", fontSize: 20, color: "rgba(0, 0, 0, 1)", tracking: 0.1 }],
                },
                // tracking なしのコントロール (単一 fillText でそのまま描かれる)
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  runs: [{ text: "CD", fontSize: 20, color: "rgba(0, 0, 0, 1)" }],
                },
                // baselineShift (正で上へ) と上付き文字との合成
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  runs: [
                    { text: "X", fontSize: 20, color: "rgba(0, 0, 0, 1)" },
                    { text: "Y", fontSize: 20, color: "rgba(0, 0, 0, 1)", baselineShift: 6 },
                    {
                      text: "Z",
                      fontSize: 20,
                      color: "rgba(0, 0, 0, 1)",
                      superscript: 1,
                      baselineShift: 4,
                    },
                  ],
                },
                // タブストップ pos=160 まで進む
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  tabs: [{ pos: 160, alignment: 0, leader: "" }],
                  runs: [{ text: "A\tB", fontSize: 20, color: "rgba(0, 0, 0, 1)" }],
                },
                // palt 詰め: （）が半幅アドバンスになる
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  runs: [{ text: "（HTML+JS）", fontSize: 20, color: "rgba(0, 0, 0, 1)" }],
                },
                // タブストップ未指定時は defaultTabStops=40 のデフォルトタブへフォールバック
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  defaultTabStops: 40,
                  runs: [{ text: "P\tQ", fontSize: 20, color: "rgba(0, 0, 0, 1)" }],
                },
              ],
            },
            // 狭いボックス: tracking ありだと "ABC" が 3 行に割れる (なしなら 2 行)
            {
              id: "txt2",
              kind: "text",
              zIndex: 1,
              x: 700,
              y: 100,
              width: 30,
              height: 200,
              geomWidth: 30,
              geomHeight: 200,
              hasExplicitBox: true,
              align: "left",
              verticalAlign: "top",
              padding: { top: 4, right: 4, bottom: 4, left: 4 },
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  runs: [{ text: "ABC", fontSize: 20, color: "rgba(0, 0, 0, 1)", tracking: 0.1 }],
                },
              ],
            },
            {
              id: "txt3",
              kind: "text",
              zIndex: 2,
              x: 700,
              y: 400,
              width: 30,
              height: 200,
              geomWidth: 30,
              geomHeight: 200,
              hasExplicitBox: true,
              align: "left",
              verticalAlign: "top",
              padding: { top: 4, right: 4, bottom: 4, left: 4 },
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  runs: [{ text: "ABC", fontSize: 20, color: "rgba(0, 0, 0, 1)" }],
                },
              ],
            },
            // palt がなければ折り返す幅でも、詰めによって 1 行に収まる
            {
              id: "txt4",
              kind: "text",
              zIndex: 3,
              x: 700,
              y: 700,
              width: 34,
              height: 100,
              geomWidth: 34,
              geomHeight: 100,
              hasExplicitBox: true,
              align: "left",
              verticalAlign: "top",
              padding: { top: 4, right: 4, bottom: 4, left: 4 },
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  runs: [{ text: "（あ）", fontSize: 20, color: "rgba(0, 0, 0, 1)" }],
                },
              ],
            },
            // palt 開き括弧のずらし描画: "ア（H）" で （ の実インクが後続の H と重ならないこと
            {
              id: "txt5",
              kind: "text",
              zIndex: 4,
              x: 300,
              y: 650,
              width: 300,
              height: 100,
              geomWidth: 300,
              geomHeight: 100,
              hasExplicitBox: true,
              align: "left",
              verticalAlign: "top",
              padding: { top: 4, right: 4, bottom: 4, left: 4 },
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  runs: [{ text: "ア（H）", fontSize: 20, color: "rgba(0, 0, 0, 1)" }],
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const textOps = ops.filter((o) => o.type === "fillText");
    const find = (text: string, xPrefix?: number) =>
      textOps.filter((o) => o.text === text && (xPrefix === undefined || o.x >= xPrefix));

    // 1. tracking: "AB" が glyph ごとに 10px + tracking*fontSize(2px) = 12px 刻みで配置される
    const opA = find("A", 100).find((o) => o.x < 200);
    const opB = find("B", 100).find((o) => o.x < 200);
    assert.ok(opA && opB, "tracking run should be drawn per glyph");
    assert.equal(opA.x, 104); // contentLeft = 100 + pad.left(4)
    assert.equal(opB.x, 116); // 104 + 10 + 0.1*20
    assert.equal(opA.y, opB.y);

    // 2. tracking なしの "CD" は単一の fillText で x=104 に描かれる
    const opCD = find("CD", 100);
    assert.equal(opCD.length, 1);
    assert.equal(opCD[0].x, 104);

    // 3. baselineShift: Y は X より 6px 上、Z は上付き(-0.35*20=-7) と shift(-4) で 11px 上
    const opX = find("X", 100)[0];
    const opY = find("Y", 100)[0];
    const opZ = find("Z", 100)[0];
    assert.ok(opX && opY && opZ);
    assert.equal(opY.y, opX.y - 6);
    assert.equal(opZ.y, opX.y - 20 * 0.35 - 4);

    // 4. タブ: "A" のあと tab は pos=160 のタブストップへ進み、"B" は 104+160=264 に描かれる
    const opA2 = find("A", 100).find((o) => o.x === 104 && o.text === "A" && o.y > opX.y);
    const opB2 = find("B", 100).find((o) => o.x > 200);
    assert.ok(opA2 && opB2, "tab run should be drawn as A then B");
    assert.equal(opB2.x, 264);

    // 5. デフォルトタブ (defaultTabStops=40): "Q" は 104+40=144 に描かれる
    const opQ = find("Q", 100).find((o) => o.x > 100);
    assert.ok(opQ);
    assert.equal(opQ.x, 144);

    // 6. palt: 開き括弧 "（" は詰めた半幅分だけ左にずらして単独描画され (104 - 5 = 99)、
    //    後続の "HTML+JS）" は半幅詰め分 5px 進んだ 109 から描かれる
    const opOpen = textOps.find((o) => o.text === "（" && o.x >= 90 && o.x < 200);
    const opRest = find("HTML+JS）", 100)[0];
    assert.ok(opOpen && opRest, `palt ops: ${textOps.map((o) => o.text).join(",")}`);
    assert.equal(opOpen.x, 99); // 104 - (10 * 0.5)
    assert.equal(opRest.x, 109); // 104 + (10 * 0.5)

    // 7. 狭いボックスでのワードラップ: tracking ありは 3 行、なしは 2 行 ("AB" が1行になる)
    // (txt2 は y=100 のボックス、txt3 は y=400 のボックスなので y 帯で区別する)
    const ys2 = textOps
      .filter((o) => o.x === 704 && o.y < 300 && ["A", "B", "C"].includes(o.text))
      .map((o) => o.y);
    assert.equal(ys2.length, 3);
    assert.ok(ys2[0] < ys2[1] && ys2[1] < ys2[2], "tracking run should wrap into 3 lines");
    const opAB = textOps.find((o) => o.text === "AB" && o.x === 704 && o.y >= 300);
    const opC = textOps.find((o) => o.text === "C" && o.x === 704 && o.y >= 300);
    assert.ok(opAB && opC, "non-tracking run should wrap into AB / C");
    assert.ok(opC.y > opAB.y);

    // 8. palt 詰めにより「（あ）」は wrapWidth=26 でも 1 行に収まる
    const opA3 = textOps.find((o) => o.text === "（" && o.x >= 690 && o.x < 710);
    const opAtoji = find("あ）", 700)[0];
    assert.ok(opA3 && opAtoji);
    assert.equal(opAtoji.y, opA3.y);
    assert.equal(opA3.x, 699); // 704 - (10 * 0.5): 開き括弧は半幅左へずらして描画される
    assert.equal(opAtoji.x, opA3.x + 10); // アドバンスが半幅 (5px) 詰まるため差は rawW=10

    // 9. palt 開き括弧のずらし: "ア（H）" では「ア」を描いた後、「（」が単独で半幅左
    //    (penX - trimmedLeft) に描かれ、後続の "H）" は penX が半幅詰め分だけ進んだ位置から描かれる
    //    「H」を含む fillText の X - 「（」の fillText X は rawW=10 であり、0.5*rawW=5 ではない
    const opKana = textOps.find((o) => o.text === "ア" && o.x >= 300);
    const opOpenH = textOps.find((o) => o.text === "（" && o.x >= 300 && o.x < 400);
    const opHAfter = textOps.find((o) => o.text === "H）" && o.x >= 300);
    assert.ok(
      opKana && opOpenH && opHAfter,
      `palt open-shift ops: ${textOps.map((o) => `${o.text}@${o.x}`).join(",")}`,
    );
    assert.equal(opKana.x, 304); // contentLeft = 300 + pad.left(4)
    assert.equal(opOpenH.x, 309); // 304 + rawW(10) - trimmed(5): （ の実インクは [314..319] から始まる
    assert.ok(opOpenH.x < opHAfter.x, "「（」は後続文字より左に描かれる");
    assert.equal(opHAfter.x, 319);
    assert.equal(opHAfter.x - opOpenH.x, 10); // rawW (0.5 * rawW = 5 ではない)
    assert.notEqual(opHAfter.x - opOpenH.x, 5);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: 表セルのリッチテキスト(複数ラン装飾・フォント解決・セル揃え)と自動折り返しを描画し透明テキスト層へ出力する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const longText = "長いテキストをセル幅に応じて自動で折り返す";
    const richCell: RichText = {
      plainText: "赤太字下線取消ハイライト",
      align: "left",
      lineHeight: 1.2,
      lineSpacing: null,
      fontSize: 20,
      color: "#000000",
      paragraphs: [
        {
          align: "left",
          lineHeight: 1.2,
          fontSize: 20,
          runs: [
            {
              text: "赤太字",
              fontSize: 20,
              fontName: "HiraKakuProN-W6",
              color: "rgba(200, 0, 0, 1)",
              bold: true,
            },
            { text: "下線", fontSize: 20, underline: true, underlineColor: "rgba(0, 0, 255, 1)" },
            {
              text: "取消",
              fontSize: 20,
              strikethru: true,
              strikethruColor: "rgba(0, 150, 0, 1)",
            },
          ],
        },
        {
          align: "right",
          lineHeight: 1.2,
          fontSize: 20,
          runs: [
            {
              text: "ハイライト",
              fontSize: 20,
              italic: true,
              backgroundColor: "rgba(255, 243, 161, 0.75)",
            },
          ],
        },
      ],
    };
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          items: [
            {
              id: "tbl-rich",
              kind: "table",
              zIndex: 0,
              x: 40,
              y: 40,
              width: 360,
              height: 176,
              rows: [
                ["項目", "詳細"],
                [
                  { text: longText, align: "left", verticalAlign: "top" },
                  "赤太字下線取消ハイライト",
                ],
                ["第2本文", "行3"],
              ],
              richCells: [
                [null, null],
                [null, richCell],
                [null, null],
              ],
              columnWidths: [160, 200],
              rowHeights: [44, 88, 44],
              headerRows: 1,
              alternatingRows: true,
              bandedFillColor: "rgba(9, 8, 7, 1)",
              fontSize: 20,
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    // 交互行背景: ヘッダ行は #e2e8f0、第1本文行(r=1)は白、第2本文行(r=2)は bandedFillColor
    assert.ok(
      ops.some(
        (o) => o.type === "fillRect" && o.x === 40 && o.y === 40 && o.fillStyle === "#e2e8f0",
      ),
    );
    assert.ok(
      ops.some(
        (o) =>
          o.type === "fillRect" &&
          o.x === 40 &&
          o.y === 84 &&
          o.w === 160 &&
          o.h === 88 &&
          o.fillStyle === "#ffffff",
      ),
    );
    assert.ok(
      ops.some(
        (o) =>
          o.type === "fillRect" &&
          o.x === 40 &&
          o.y === 172 &&
          o.w === 160 &&
          o.h === 44 &&
          o.fillStyle === "rgba(9, 8, 7, 1)",
      ),
    );
    assert.ok(
      ops.some(
        (o) =>
          o.type === "fillRect" &&
          o.x === 200 &&
          o.y === 172 &&
          o.w === 200 &&
          o.h === 44 &&
          o.fillStyle === "rgba(9, 8, 7, 1)",
      ),
    );

    // リッチテキストセル: 左揃え段落は contentLeft (x=208) から、右揃え段落は右端揃え
    const boldOp = ops.find((o) => o.type === "fillText" && o.text === "赤太字");
    assert.ok(boldOp);
    assert.ok(boldOp.font.includes("700 ") && boldOp.font.includes("Hiragino Kaku Gothic ProN"));
    assert.equal(boldOp.fillStyle, "rgba(200, 0, 0, 1)");
    assert.equal(boldOp.x, 208);
    const hlOp = ops.find((o) => o.type === "fillText" && o.text === "ハイライト");
    assert.ok(hlOp);
    assert.ok(hlOp.font.includes("italic "));
    assert.equal(hlOp.x, 208 + 184 - 50); // contentLeft + contentW - 行幅 (右揃え)
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "下線"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "取消"));
    // 下線・取り消し線がそれぞれの色で stroke される
    assert.ok(ops.some((o) => o.type === "stroke" && o.strokeStyle === "rgba(0, 0, 255, 1)"));
    assert.ok(ops.some((o) => o.type === "stroke" && o.strokeStyle === "rgba(0, 150, 0, 1)"));
    // ハイライト背景
    assert.ok(
      ops.some((o) => o.type === "fillRect" && o.fillStyle === "rgba(255, 243, 161, 0.75)"),
    );

    // 長いテキストセルは横圧縮されず複数行に自動折り返しされる (セル (1,0): x 40..200, y 84..172)
    const wrapOps = ops.filter(
      (o) =>
        o.type === "fillText" &&
        o.x >= 48 &&
        o.x < 200 &&
        o.y >= 84 &&
        o.y < 172 &&
        hasCjkTest(o.text),
    );
    assert.ok(wrapOps.length >= 2);
    assert.equal(wrapOps.map((o) => o.text).join(""), longText);
    assert.ok(new Set(wrapOps.map((o) => o.y)).size >= 2);

    // 透明テキスト層: 2 ヘッダ行 + 2 折り返し行 + 2 リッチ段落 = 6 行以上の Tm
    const pdfLatin1 = new TextDecoder("latin1").decode(res.pdfBytes);
    assert.ok(pdfLatin1.includes("\n3 Tr\n"));
    assert.ok(pdfLatin1.includes("<8D64>")); // 「赤」の ToUnicode
    const tmCount = (pdfLatin1.match(/ Tm\n/g) || []).length;
    assert.ok(tmCount >= 6, `expected >= 6 text lines, got ${tmCount}`);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

function hasCjkTest(text: string) {
  return /[\u3000-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(String(text));
}

test("CanvasRenderer: alternatingRows=false では交互行背景を塗らず、true/未設定では塗る", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const baseTable = (id: string, x: number, extra: Partial<TableItem> = {}): TableItem => ({
      id,
      kind: "table",
      zIndex: 0,
      x,
      y: 40,
      width: 100,
      height: 90,
      rows: [["a"], ["b"], ["c"]],
      columnWidths: [100],
      rowHeights: [30, 30, 30],
      fontSize: 20,
      ...extra,
    });
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          items: [
            baseTable("tbl-noband", 40, { alternatingRows: false }),
            baseTable("tbl-band", 200, { alternatingRows: true }),
            baseTable("tbl-default", 360),
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    // alternatingRows: false → 奇数行も白背景のまま
    assert.ok(!ops.some((o) => o.type === "fillRect" && o.x === 40 && o.fillStyle === "#e5e7eb"));
    assert.equal(
      ops.filter((o) => o.type === "fillRect" && o.x === 40 && o.fillStyle === "#ffffff").length,
      3,
    );
    // alternatingRows: true → 奇数行 (y=70) に既定ゼブラ色
    assert.ok(
      ops.some(
        (o) =>
          o.type === "fillRect" &&
          o.x === 200 &&
          o.y === 70 &&
          o.h === 30 &&
          o.fillStyle === "#e5e7eb",
      ),
    );
    // 未設定 (undefined) でも従来どおりゼブラあり
    assert.ok(
      ops.some(
        (o) =>
          o.type === "fillRect" &&
          o.x === 360 &&
          o.y === 70 &&
          o.h === 30 &&
          o.fillStyle === "#e5e7eb",
      ),
    );
    for (const t of ["a", "b", "c"]) {
      assert.ok(ops.some((o) => o.type === "fillText" && o.text === t));
    }
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("RichKeynoteExtractor: グラフ実スタイル(シリーズ色/タイトル/軸/凡例/データラベル)を5021と参照アーカイブから抽出する", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;

  // TSCH.ChartArchive (unknown field #10000 内) の手組みバイナリ
  // 実スキーマ: #1 chartType / #3 legendFrame / #10 chartNonStyle / #13-14 axis refs /
  // #18 seriesPrivateStyles / #19 seriesNonStyles (TSP.SparseReferenceArray)
  const chartArchivePayload = concatBytes([
    fieldVarint(1, 1), // chartType = 1 (column)
    fieldBytes(
      3,
      concatBytes([
        // legendFrame: TSCH.RectArchive
        fieldBytes(1, pointBytes(320, 20)), // origin
        fieldBytes(2, pointBytes(90, 50)), // size
      ]),
    ),
    fieldBytes(10, refBytes(700)), // chartNonStyle
    fieldBytes(13, refBytes(702)), // valueAxisStyles[0]
    fieldBytes(14, refBytes(701)), // valueAxisNonstyles[0]
    fieldBytes(15, refBytes(702)), // categoryAxisStyles[0]
    fieldBytes(
      18,
      concatBytes([
        // seriesPrivateStyles
        fieldBytes(2, concatBytes([fieldVarint(1, 0), fieldBytes(2, refBytes(703))])),
        fieldBytes(2, concatBytes([fieldVarint(1, 1), fieldBytes(2, refBytes(704))])),
      ]),
    ),
    fieldBytes(
      19,
      concatBytes([
        // seriesNonStyles
        fieldBytes(2, concatBytes([fieldVarint(1, 0), fieldBytes(2, refBytes(705))])),
      ]),
    ),
  ]);
  const unknownSym = Symbol("protobuf-ts/unknown");
  const chartData: IwaData = {
    super: {
      geometry: { position: { x: 100, y: 100 }, size: { width: 400, height: 240 } },
    },
  };
  (chartData as Record<PropertyKey, unknown>)[unknownSym] = [
    {
      no: 10000,
      wireType: 2,
      data: concatBytes([encodeVarint(chartArchivePayload.length), chartArchivePayload]),
    },
  ];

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
        messages: [{ info: { type: 5 }, data: { drawablesZOrder: [{ identifier: "chart1" }] } }],
      },
    ],
    ["chart1", { messages: [{ info: { type: 5021 }, data: chartData }] }],
    // 5014 ChartNonStyleArchive: title #10 / showlegend #11 / showtitle #13
    [
      "700",
      {
        messages: [
          {
            info: { type: 5014 },
            data: {
              tschchartinfodefaulttitle: "売上推移",
              tschchartinfodefaultshowlegend: true,
              tschchartinfodefaultshowtitle: true,
            },
          },
        ],
      },
    ],
    // 5016 ChartAxisNonStyleArchive: usermin #11 / usermax #12
    [
      "701",
      {
        messages: [
          {
            info: { type: 5016 },
            data: {
              tschchartaxisdefaultusermin: { numberArchive: 0 },
              tschchartaxisdefaultusermax: { numberArchive: 100 },
              tschchartaxisvalueshowlabels: true,
            },
          },
        ],
      },
    ],
    // 5012 ChartAxisStyleArchive: valueshowaxis #25 / categoryshowaxis #67
    [
      "702",
      {
        messages: [
          {
            info: { type: 5012 },
            data: { tschchartaxisvalueshowaxis: true, tschchartaxiscategoryshowaxis: true },
          },
        ],
      },
    ],
    // 5011 ChartSeriesStyleArchive: barfill #10 / defaultfill #50
    [
      "703",
      {
        messages: [
          {
            info: { type: 5011 },
            data: { tschchartseriesbarfill: { color: { r: 1, g: 0, b: 0, a: 1 } } },
          },
        ],
      },
    ],
    [
      "704",
      {
        messages: [
          {
            info: { type: 5011 },
            data: { tschchartseriesdefaultfill: { color: { r: 0, g: 0, b: 1, a: 1 } } },
          },
        ],
      },
    ],
    // 5015 ChartSeriesNonStyleArchive: barshowvaluelabels #12
    [
      "705",
      {
        messages: [{ info: { type: 5015 }, data: { tschchartseriesbarshowvaluelabels: true } }],
      },
    ],
  ]);

  globalThis.ManabaExtIworkParser = createMockParser(objects, {
    helpers: {
      findDataFile: () => undefined,
      readZipBytes: () => Promise.resolve(new Uint8Array()),
      detectMime: () => "image/png",
      parseChart: () => ({
        type: "bar",
        categories: ["Q1", "Q2"],
        series: [
          { name: "国内", values: [10, 50] },
          { name: "海外", values: [20, 30] },
        ],
      }),
      parseTableRows: () => [],
    },
  });

  try {
    const doc = await RichKeynoteExtractor.extractDocument(new Uint8Array([1, 2, 3]));
    const chart = doc.scenes[0].items.find((i) => i.kind === "chart");
    assert.ok(chart);
    assert.equal(chart.chart.type, "bar");
    assert.deepEqual(chart.chart.categories, ["Q1", "Q2"]);
    // タイトル / 凡例
    assert.equal(chart.chart.title, "売上推移");
    assert.equal(chart.chart.showTitle, true);
    assert.equal(chart.chart.showLegend, true);
    assert.equal(chart.chart.legendPosition, "right");
    assert.deepEqual(chart.chart.legendFrame, { x: 320, y: 20, width: 90, height: 50 });
    // 軸
    assert.equal(chart.chart.showValueAxis, true);
    assert.equal(chart.chart.showCategoryAxis, true);
    assert.equal(chart.chart.valueAxisMin, 0);
    assert.equal(chart.chart.valueAxisMax, 100);
    // データラベル
    assert.equal(chart.chart.showValueLabels, true);
    // シリーズ実色 (barfill → series0, defaultfill → series1)
    assert.equal(chart.chart.series[0].color, "rgba(255, 0, 0, 1)");
    assert.equal(chart.chart.series[1].color, "rgba(0, 0, 255, 1)");
    assert.deepEqual(chart.chart.series[0].values, [10, 50]);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
  }
});

test("CanvasRenderer: グラフのシリーズ色・タイトル・Y軸目盛・凡例・データラベルを描画する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1280,
          height: 720,
          items: [
            {
              id: "c1",
              kind: "chart",
              zIndex: 0,
              x: 100,
              y: 100,
              width: 400,
              height: 240,
              chart: {
                type: "bar",
                categories: ["Q1", "Q2"],
                series: [
                  { name: "国内", values: [10, 50], color: "rgba(255, 0, 0, 1)" },
                  { name: "海外", values: [20, 30], color: "rgba(0, 0, 255, 1)" },
                ],
                title: "売上推移",
                showTitle: true,
                showLegend: true,
                legendPosition: "right",
                showValueAxis: true,
                valueAxisMin: 0,
                valueAxisMax: 100,
                showValueLabels: true,
              },
            },
          ],
        },
      ],
    };
    const pdfRes = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(pdfRes.ok, true);
    assert.equal(pdfRes.pageCount, 1);

    // タイトル
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "売上推移"));
    // 凡例: シリーズ名 + 実色スウォッチ
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "国内"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "海外"));
    assert.ok(ops.some((o) => o.type === "fillRect" && o.fillStyle === "rgba(255, 0, 0, 1)"));
    assert.ok(ops.some((o) => o.type === "fillRect" && o.fillStyle === "rgba(0, 0, 255, 1)"));
    // Y軸スケールラベル (valueAxisMax=100 由来の目盛 0,25,50,75,100)
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "100"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "0"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "25"));
    // データラベル (showValueLabels)
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "50"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "30"));
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("RichKeynoteExtractor: TST.CellStyleArchive(6004)の4辺別罫線を実スキーマフィールドから抽出する", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;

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
        messages: [{ info: { type: 5 }, data: { drawablesZOrder: [{ identifier: "tbl1" }] } }],
      },
    ],
    [
      "tbl1",
      {
        messages: [
          {
            info: { type: 6000 },
            data: {
              super: { geometry: { position: { x: 50, y: 60 }, size: { width: 300, height: 80 } } },
              tableModel: { identifier: "tm1" },
            },
          },
        ],
      },
    ],
    [
      "tm1",
      {
        messages: [
          {
            info: { type: 6001 },
            data: {
              numberOfRows: 1,
              numberOfColumns: 1,
              bodyCellStyle: { identifier: "cs1" },
              baseDataStore: { stringTable: { identifier: "st1" } },
            },
          },
        ],
      },
    ],
    [
      "st1",
      {
        messages: [
          {
            info: { type: 6005 },
            data: { entries: [{ key: 1, refcount: 1, string: "セル" }] },
          },
        ],
      },
    ],
    // 6004 CellStyleArchive: cellProperties #11 → topStroke #10 / rightStroke #11 /
    // bottomStroke #12 / leftStroke #13 (TSD.StrokeArchive: color #1 / width #2 / pattern #6)
    [
      "cs1",
      {
        messages: [
          {
            info: { type: 6004 },
            data: {
              cellProperties: {
                topStroke: { color: { r: 1, g: 0, b: 0, a: 1 }, width: 4, pattern: { type: 1 } },
                rightStroke: { color: { r: 0, g: 0, b: 1, a: 1 }, width: 2, pattern: { type: 2 } },
                bottomStroke: {
                  color: { r: 0, g: 0, b: 0, a: 1 },
                  width: 1.5,
                  pattern: { type: 0, pattern: [6, 4] },
                },
                leftStroke: { color: { r: 0, g: 1, b: 0, a: 1 }, width: 0, pattern: { type: 1 } },
              },
            },
          },
        ],
      },
    ],
  ]);

  globalThis.ManabaExtIworkParser = createMockParser(objects, {
    helpers: {
      findDataFile: () => undefined,
      readZipBytes: () => Promise.resolve(new Uint8Array()),
      detectMime: () => "image/png",
      parseChart: () => null,
      parseTableRows: () => [["セル"]],
    },
  });

  try {
    const doc = await RichKeynoteExtractor.extractDocument(new Uint8Array([1, 2, 3]));
    const tbl = doc.scenes[0].items.find((i) => i.kind === "table");
    assert.ok(tbl);
    const cs = requireValue(tbl.cellStyles?.[0]?.[0], "tbl.cellStyles[0][0]");
    assert.ok(cs);
    // 従来の borderColor (先頭の有効ストローク) は維持
    assert.equal(cs.borderColor, "rgba(255, 0, 0, 1)");
    // 4辺別: top=太線ソリッド, bottom=破線, right=pattern.type=2 → null, left=width=0 → null
    assert.deepEqual(cs.borders, {
      top: { color: "rgba(255, 0, 0, 1)", width: 4, dashPattern: null },
      bottom: { color: "rgba(0, 0, 0, 1)", width: 1.5, dashPattern: [6, 4] },
    });
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
  }
});

test("CanvasRenderer: テーブルセルの4辺別枠線を辺ごとに色・太さ・dashで描画する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1280,
          height: 720,
          items: [
            {
              id: "t1",
              kind: "table",
              zIndex: 0,
              x: 50,
              y: 60,
              width: 300,
              height: 80,
              rows: [["A", "B"]],
              columnWidths: [150, 150],
              rowHeights: [80],
              cellStyles: [
                [
                  {
                    borders: {
                      top: { color: "rgba(255, 0, 0, 1)", width: 4, dashPattern: null },
                      bottom: { color: "rgba(0, 0, 0, 1)", width: 1.5, dashPattern: [6, 4] },
                    },
                  },
                  null,
                ],
              ],
              headerRows: 0,
              headerColumns: 0,
              merges: [],
              fontSize: 24,
            },
          ],
        },
      ],
    };
    const pdfRes = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(pdfRes.ok, true);
    assert.equal(pdfRes.pageCount, 1);

    // セル(0,0) は top/bottom の2辺のみ stroke、セル(0,1) は従来どおり strokeRect 1回
    const strokes = ops.filter((o) => o.type === "stroke");
    assert.equal(strokes.length, 2);
    assert.equal(strokes[0].strokeStyle, "rgba(255, 0, 0, 1)");
    assert.equal(strokes[0].lineWidth, 4);
    assert.equal(strokes[1].strokeStyle, "rgba(0, 0, 0, 1)");
    assert.equal(strokes[1].lineWidth, 1.5);
    const rects = ops.filter((o) => o.type === "strokeRect");
    assert.equal(rects.length, 1);
    // top 辺: (50,60)-(200,60), bottom 辺: (50,140)-(200,140) ※セル(0,0)は幅150
    assert.ok(ops.some((o) => o.type === "moveTo" && o.x === 50 && o.y === 60));
    assert.ok(ops.some((o) => o.type === "lineTo" && o.x === 200 && o.y === 60));
    assert.ok(ops.some((o) => o.type === "moveTo" && o.x === 50 && o.y === 140));
    assert.ok(ops.some((o) => o.type === "lineTo" && o.x === 200 && o.y === 140));
    // bottom 辺は dash [6,4]、描画後に dash リセットされる
    assert.ok(
      ops.some(
        (o) =>
          o.type === "setLineDash" && o.dash.length === 2 && o.dash[0] === 6 && o.dash[1] === 4,
      ),
    );
    const dashIdx = ops.findIndex((o) => o.type === "setLineDash" && o.dash[0] === 6);
    assert.ok(ops.slice(dashIdx).some((o) => o.type === "setLineDash" && o.dash.length === 0));
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("RichKeynoteExtractor (実Protobufワイヤ): ColumnStyleArchive の多段組 (equalColumns/nonEqualColumns/columnsNull) を抽出する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;
  const ref = (id: number | bigint | string) => ({ identifier: BigInt(id) });

  try {
    const iwa = buildIwaBytes(rt, [
      {
        id: 1,
        messages: [
          {
            type: 2,
            data: {
              size: { width: 1920, height: 1080 },
              slideTree: { slides: [ref(2)] },
            },
          },
        ],
      },
      { id: 2, messages: [{ type: 4, data: { slide: ref(10), isHidden: false } }] },
      {
        id: 9,
        messages: [
          {
            type: 9,
            data: { slideProperties: { fill: { color: { r: 1, g: 1, b: 1, a: 1 } } } },
          },
        ],
      },
      {
        id: 10,
        messages: [
          {
            type: 5,
            data: { style: ref(9), drawablesZOrder: [ref(20), ref(22), ref(24)] },
          },
        ],
      },
      {
        id: 300,
        messages: [
          {
            type: 2025,
            data: { super: { shapeProperties: { fill: { color: { r: 1, g: 1, b: 1, a: 1 } } } } },
          },
        ],
      },
      // 等幅3段組 (count=3, gap=16) + verticalAlignment/padding/continuous
      {
        id: 20,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 100, y: 100 }, size: { width: 600, height: 300 } },
                },
                style: ref(300),
              },
              ownedStorage: ref(21),
              isTextBox: true,
            },
          },
        ],
      },
      {
        id: 21,
        messages: [
          {
            type: 2001,
            data: {
              text: ["本文テキスト"],
              tableLayoutStyle: { entries: [{ characterIndex: 0, object: ref(40) }] },
            },
          },
        ],
      },
      {
        id: 40,
        messages: [
          {
            type: 2024,
            data: {
              columnProperties: {
                verticalAlignment: 1,
                padding: { top: 8, right: 6, bottom: 12, left: 6 },
                continuous: true,
                columns: { equalColumns: { count: 3, gap: 16 } },
              },
            },
          },
        ],
      },
      // 個別幅段組 (first + following[{gap, width}])
      {
        id: 22,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 100, y: 450 }, size: { width: 600, height: 200 } },
                },
                style: ref(300),
              },
              ownedStorage: ref(23),
              isTextBox: true,
            },
          },
        ],
      },
      {
        id: 23,
        messages: [
          {
            type: 2001,
            data: {
              text: ["個別幅本文"],
              tableLayoutStyle: { entries: [{ characterIndex: 0, object: ref(41) }] },
            },
          },
        ],
      },
      {
        id: 41,
        messages: [
          {
            type: 2024,
            data: {
              columnProperties: {
                columns: {
                  nonEqualColumns: {
                    first: 200,
                    following: [
                      { gap: 10, width: 180 },
                      { gap: 12, width: 160 },
                    ],
                  },
                },
              },
            },
          },
        ],
      },
      // columnsNull=true は明示的な段組なし
      {
        id: 24,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 100, y: 700 }, size: { width: 600, height: 100 } },
                },
                style: ref(300),
              },
              ownedStorage: ref(25),
              isTextBox: true,
            },
          },
        ],
      },
      {
        id: 25,
        messages: [
          {
            type: 2001,
            data: {
              text: ["段組なし"],
              tableLayoutStyle: { entries: [{ characterIndex: 0, object: ref(42) }] },
            },
          },
        ],
      },
      {
        id: 42,
        messages: [
          {
            type: 2024,
            data: { columnProperties: { columnsNull: true } },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    assert.equal(doc.scenes.length, 1);

    // 等幅段組: count/gap が欠落なく保持され、既存の verticalAlign/padding 上書きも維持
    const txtEq = requireItem(doc.scenes[0].items, "text", (i) => i.id === "text-20");
    assert.ok(txtEq);
    assert.deepEqual(txtEq.columns, { mode: "equal", count: 3, gap: 16 });
    assert.equal(txtEq.columnContinuous, true);
    assert.equal(txtEq.verticalAlign, "middle");
    assert.deepEqual(txtEq.padding, { top: 8, right: 6, bottom: 12, left: 6 });

    // 個別幅段組: first と following[{gap, width}] が保持される
    const txtNeq = requireItem(doc.scenes[0].items, "text", (i) => i.id === "text-22");
    assert.ok(txtNeq);
    assert.deepEqual(txtNeq.columns, {
      mode: "nonEqual",
      first: 200,
      following: [
        { gap: 10, width: 180 },
        { gap: 12, width: 160 },
      ],
    });

    // columnsNull は段組なし (null) として保持される
    const txtNull = requireItem(doc.scenes[0].items, "text", (i) => i.id === "text-24");
    assert.ok(txtNull);
    assert.equal(txtNull.columns, null);

    // 描画・PDF 化まで一気通貫で通ること
    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    assert.equal(pdfRes.pageCount, 1);
    assert.ok(ops.some((o) => o.type === "fillText"));
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: ColumnStyle 多段組の段流し込み描画と PDF 透明テキスト層の座標一致を検証する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    // ボックス x=100 w=420、padding 0、2段組 gap=20 -> 各段幅 200、段1 X=100、段2 X=320
    // 20px で 1文字 10px -> 1段 20文字/行。90文字 -> 5行 (20,20,20,20,10)
    // 行高 37.72px、ボックス高 120 -> 段1 に 3行 (113.16px)、段2 に 2行 流し込まれる
    const longText = "あ".repeat(90);
    const doc: ExtractedDocument = {
      scenes: [
        {
          id: "slide-1",
          slideNumber: 1,
          width: 1000,
          height: 800,
          background: { fillColor: "rgba(255, 255, 255, 1)", fillGradient: null },
          items: [
            {
              id: "txtCols",
              kind: "text",
              zIndex: 0,
              x: 100,
              y: 100,
              resolvedX: 100,
              resolvedY: 100,
              width: 420,
              height: 120,
              geomWidth: 420,
              geomHeight: 120,
              hasExplicitBox: true,
              align: "left",
              verticalAlign: "top",
              padding: { top: 0, right: 0, bottom: 0, left: 0 },
              columns: { mode: "equal", count: 2, gap: 20 },
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  runs: [{ text: longText, fontSize: 20, color: "rgba(0, 0, 0, 1)" }],
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const textOps = ops.filter((o) => o.type === "fillText");
    // 段1 (X=100) に 3行、段2 (X=320) に 2行
    const col0Ops = textOps.filter((o) => o.x === 100);
    const col1Ops = textOps.filter((o) => o.x === 320);
    assert.equal(col0Ops.length, 3, `col0 ops: ${textOps.map((o) => `${o.x},${o.y}`).join(" ")}`);
    assert.equal(col1Ops.length, 2, `col1 ops: ${textOps.map((o) => `${o.x},${o.y}`).join(" ")}`);
    // 段ごとに上から順に並ぶ (行高 37.72px)
    assert.ok(Math.abs(col0Ops[1].y - col0Ops[0].y - 37.72) < 0.01);
    assert.ok(Math.abs(col0Ops[2].y - col0Ops[1].y - 37.72) < 0.01);
    assert.ok(Math.abs(col1Ops[1].y - col1Ops[0].y - 37.72) < 0.01);
    // 段2 の先頭行は段1 の先頭行と同じ Y (段の上端から開始)
    assert.ok(Math.abs(col0Ops[0].y - col1Ops[0].y) < 0.01);
    // 折り返しは段幅 200 (20文字) 基準: 各行 20文字 (最終行のみ 10文字)
    assert.equal(col0Ops[0].text.length, 20);
    assert.equal(col1Ops[1].text.length, 10);

    // PDF 透明テキスト層 (Tm) の座標がキャンバス描画と一致する (scaleX=scaleY=0.5, hPt=400)
    const pdfLatin1 = new TextDecoder("latin1").decode(res.pdfBytes);
    const fmt = (n: number) => Number(n).toFixed(2).replace(/\.00$/, "");
    for (const op of [...col0Ops, ...col1Ops]) {
      const expectedX = fmt(op.x * 0.5);
      const expectedY = fmt(400 - op.y * 0.5);
      assert.ok(
        pdfLatin1.includes(`1 0 0 1 ${expectedX} ${expectedY} Tm\n`),
        `missing Tm for fillText at (${op.x}, ${op.y}): expected 1 0 0 1 ${expectedX} ${expectedY} Tm`,
      );
    }
    // 段2 の Tm X は 320*0.5=160 であり段1 (50) と区別できる
    assert.ok(pdfLatin1.includes("1 0 0 1 160 "), "column 2 Tm x should be 160");
    assert.ok(pdfLatin1.includes("1 0 0 1 50 "), "column 1 Tm x should be 50");
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: 背景なしの淡色文字を自動暗転せずデータ通りの色で描画する (issue #26)", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          id: "slide-1",
          slideNumber: 1,
          width: 1000,
          height: 600,
          // 白背景・図形背景なし -> hasBackground=false のケース
          background: { fillColor: "rgba(255, 255, 255, 1)", fillGradient: null },
          items: [
            {
              id: "txtLight",
              kind: "text",
              zIndex: 0,
              x: 100,
              y: 100,
              resolvedX: 100,
              resolvedY: 100,
              width: 500,
              height: 100,
              geomWidth: 500,
              geomHeight: 100,
              hasExplicitBox: true,
              align: "left",
              verticalAlign: "top",
              padding: { top: 4, right: 4, bottom: 4, left: 4 },
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  // 輝度 230 > 205 の淡色 (従来は 0.45 倍に暗転されていた)
                  runs: [{ text: "淡色テキスト", fontSize: 20, color: "rgba(230, 230, 230, 1)" }],
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const op = ops.find((o) => o.type === "fillText" && o.text === "淡色テキスト");
    assert.ok(op);
    assert.equal(op.fillStyle, "rgba(230, 230, 230, 1)");
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: 上部1行見出しのフォントサイズを自動縮小せずデータ通りに描画する (issue #26)", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          id: "slide-1",
          slideNumber: 1,
          width: 1000,
          height: 600,
          background: { fillColor: "rgba(255, 255, 255, 1)", fillGradient: null },
          items: [
            {
              id: "txtHeader",
              kind: "text",
              zIndex: 0,
              x: 50,
              y: 40, // boxTop < 90
              resolvedX: 50,
              resolvedY: 40,
              width: 900, // wrapWidth = 892 > 400
              height: 80,
              geomWidth: 900,
              geomHeight: 80,
              hasExplicitBox: true,
              align: "left",
              verticalAlign: "top",
              padding: { top: 4, right: 4, bottom: 4, left: 4 },
              plainText: "あ".repeat(50), // 50文字*20px = 1000px > headerLimit 882 -> 旧実装は 0.88 倍に縮小
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 40,
                  runs: [{ text: "あ".repeat(50), fontSize: 40, color: "rgba(0, 0, 0, 1)" }],
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const headerOps = ops.filter((o) => o.type === "fillText" && o.y < 120);
    assert.ok(headerOps.length >= 1);
    // 0.88 倍自動縮小が外れ、全行がデータ通りの 40px で描画される
    for (const op of headerOps) {
      assert.ok(op.font.startsWith("40px"), `header font should stay 40px, got ${op.font}`);
    }
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: 2次ベジェ(type 3)接続線は直線ショートカットされず曲線サンプリングされて描画される", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          items: [
            {
              id: "conn-quad",
              kind: "connection",
              zIndex: 0,
              x: 100,
              y: 100,
              width: 400,
              height: 200,
              pathInfo: {
                isConnection: true,
                naturalWidth: 400,
                naturalHeight: 200,
                elements: [
                  { type: 1, points: [{ x: 0, y: 100 }] },
                  // quadCurveTo: 制御点 (200,-100) -> 終点 (400,100)。弧の頂点は弦 y=200 から 100px 上の (300,100)
                  {
                    type: 3,
                    points: [
                      { x: 200, y: -100 },
                      { x: 400, y: 100 },
                    ],
                  },
                ],
              },
              shapeStyle: { strokeWidth: 3, strokeColor: "rgba(0,0,0,1)" },
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const move = ops.find((o) => o.type === "moveTo");
    assert.ok(move && Math.abs(move.x - 100) < 1e-9 && Math.abs(move.y - 200) < 1e-9);
    // 曲線が 1 セグメント 40 分割のポリラインとして描画されること (type 3 の描画スキップ/直線化を防止)
    const lineTos = ops.filter((o) => o.type === "lineTo");
    assert.ok(lineTos.length >= 40, `lineTo count = ${lineTos.length}`);
    // 弦 (始点 (100,200) -> 終点 (500,200) の直線 y=200) から大きく離れる評価点があること
    const maxDev = Math.max(...lineTos.map((o) => Math.abs(o.y - 200)));
    assert.ok(maxDev > 50, `max deviation from chord = ${maxDev}`);
    const last = lineTos[lineTos.length - 1];
    assert.ok(Math.abs(last.x - 500) < 1e-6 && Math.abs(last.y - 200) < 1e-6);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

function connectionStrokePoints(ops: SpyOp[]): SpyOp[] {
  return [ops.find((o) => o.type === "moveTo"), ...ops.filter((o) => o.type === "lineTo")].filter(
    (o): o is SpyOp => Boolean(o),
  );
}

test("CanvasRenderer: 3次ベジェ(type 4)接続線はfrom/to図形移動時に端点だけでなく制御点も追従再計算される", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  const buildDoc = (withBounds: boolean): ExtractedDocument => ({
    scenes: [
      {
        width: 1920,
        height: 1080,
        items: [
          {
            id: "conn-cubic",
            kind: "connection",
            zIndex: 0,
            x: 0,
            y: 0,
            width: 400,
            height: 300,
            // 移動後: from 中心 (550,450), to 中心 (950,850) (旧端点は (0,150) と (400,150))
            ...(withBounds
              ? {
                  fromBounds: { x: 500, y: 400, width: 100, height: 100 },
                  toBounds: { x: 900, y: 800, width: 100, height: 100 },
                }
              : {}),
            pathInfo: {
              isConnection: true,
              naturalWidth: 400,
              naturalHeight: 300,
              elements: [
                { type: 1, points: [{ x: 0, y: 150 }] },
                // curveTo: 制御点 (100,-50),(300,350) -> 終点 (400,150)
                {
                  type: 4,
                  points: [
                    { x: 100, y: -50 },
                    { x: 300, y: 350 },
                    { x: 400, y: 150 },
                  ],
                },
              ],
            },
            shapeStyle: { strokeWidth: 3, strokeColor: "rgba(0,0,0,1)" },
          },
        ],
      },
    ],
  });

  try {
    // 移動なし: 旧パスのまま x <= 400 で描画される
    let res = await CanvasRenderer.renderDocumentToPdf(buildDoc(false));
    assert.equal(res.ok, true);
    const before = connectionStrokePoints(ops);
    assert.ok(before.length >= 40, `before=${before.length}`);
    const maxXBefore = Math.max(...before.map((p) => p.x));
    assert.ok(maxXBefore <= 400.5, `maxXBefore=${maxXBefore}`);

    ops.length = 0;
    // 移動あり: 端点がボックス中心へスナップし制御点も追従する
    res = await CanvasRenderer.renderDocumentToPdf(buildDoc(true));
    assert.equal(res.ok, true);
    const after = connectionStrokePoints(ops);
    assert.ok(after.length >= 20, `after=${after.length}`);
    const maxXAfter = Math.max(...after.map((p) => p.x));
    // 制御点まで追従して曲線が to 側 (x≈950) へ伸びること (境界クリップのみでは maxX は 400 に留まる)
    assert.ok(maxXAfter > 800, `maxXAfter=${maxXAfter}`);
    assert.ok(maxXAfter - maxXBefore > 300, `delta=${maxXAfter - maxXBefore}`);
    // 始点側も from 側 (x>500) から描画が始まること (旧始点 x=0 からは始まらない)
    assert.ok(after[0].x > 500, `first=${after[0].x},${after[0].y}`);
    // 終点側は to ボックス手前 (x>800) まで描画されること
    const last = after[after.length - 1];
    assert.ok(last.x > 800, `last=${last.x},${last.y}`);
    // 追従後も曲線の膨らみが維持されていること (直線化されていないこと)
    const chordLen = Math.hypot(last.x - after[0].x, last.y - after[0].y);
    const ux = (last.x - after[0].x) / chordLen;
    const uy = (last.y - after[0].y) / chordLen;
    const maxDev = Math.max(
      ...after.map((p) => Math.abs((p.x - after[0].x) * -uy + (p.y - after[0].y) * ux)),
    );
    assert.ok(maxDev > 20, `maxDev=${maxDev}`);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: 多点(直交)接続線もfrom/to図形移動時に中間点を含めて追従再計算される", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  const buildDoc = (withBounds: boolean): ExtractedDocument => ({
    scenes: [
      {
        width: 1920,
        height: 1080,
        items: [
          {
            id: "conn-multi",
            kind: "connection",
            zIndex: 0,
            x: 0,
            y: 0,
            width: 400,
            height: 300,
            ...(withBounds
              ? {
                  fromBounds: { x: 500, y: 400, width: 100, height: 100 },
                  toBounds: { x: 900, y: 800, width: 100, height: 100 },
                }
              : {}),
            pathInfo: {
              isConnection: true,
              naturalWidth: 400,
              naturalHeight: 300,
              elements: [
                { type: 1, points: [{ x: 0, y: 0 }] },
                { type: 2, points: [{ x: 133, y: 0 }] },
                { type: 2, points: [{ x: 266, y: 150 }] },
                { type: 2, points: [{ x: 400, y: 300 }] },
              ],
            },
            shapeStyle: { strokeWidth: 3, strokeColor: "rgba(0,0,0,1)" },
          },
        ],
      },
    ],
  });

  try {
    let res = await CanvasRenderer.renderDocumentToPdf(buildDoc(false));
    assert.equal(res.ok, true);
    const before = connectionStrokePoints(ops);
    const maxXBefore = Math.max(...before.map((p) => p.x));
    assert.ok(maxXBefore <= 400.5, `maxXBefore=${maxXBefore}`);

    ops.length = 0;
    res = await CanvasRenderer.renderDocumentToPdf(buildDoc(true));
    assert.equal(res.ok, true);
    const after = connectionStrokePoints(ops);
    const maxXAfter = Math.max(...after.map((p) => p.x));
    // 中間点 (133,0),(266,150) も弦フレーム写像で追従し、x が旧パス最大 400 を大きく超えること
    assert.ok(maxXAfter > 700, `maxXAfter=${maxXAfter}`);
    // 始点側は from ボックスより右 (x>500) から描画されること
    assert.ok(after[0].x > 500, `first=${after[0].x},${after[0].y}`);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: 接続線の矢尻角度はベジェ終端の接線方向と一致する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          items: [
            {
              // 3次ベジェのみ: 終端接線は 3*(p3-c2) = (300,300) なので角度 pi/4
              id: "conn-cubic-arrow",
              kind: "connection",
              zIndex: 0,
              x: 0,
              y: 0,
              width: 300,
              height: 100,
              pathInfo: {
                isConnection: true,
                naturalWidth: 300,
                naturalHeight: 100,
                elements: [
                  { type: 1, points: [{ x: 0, y: 0 }] },
                  {
                    type: 4,
                    points: [
                      { x: 100, y: 100 },
                      { x: 200, y: -100 },
                      { x: 300, y: 0 },
                    ],
                  },
                ],
              },
              shapeStyle: {
                strokeWidth: 3,
                strokeColor: "rgba(0,0,0,1)",
                headLineEnd: { identifier: "simple arrow", isFilled: true },
              },
            },
            {
              // 曲線 + 終端直線セグメント (300,0)->(400,40): サンプリング評価点が共線するため
              // 角度は直線方向 atan2(40,100) と一致すること
              id: "conn-mixed-arrow",
              kind: "connection",
              zIndex: 1,
              x: 0,
              y: 200,
              width: 400,
              height: 100,
              pathInfo: {
                isConnection: true,
                naturalWidth: 400,
                naturalHeight: 100,
                elements: [
                  { type: 1, points: [{ x: 0, y: 0 }] },
                  {
                    type: 4,
                    points: [
                      { x: 100, y: 100 },
                      { x: 200, y: -100 },
                      { x: 300, y: 0 },
                    ],
                  },
                  { type: 2, points: [{ x: 400, y: 40 }] },
                ],
              },
              shapeStyle: {
                strokeWidth: 3,
                strokeColor: "rgba(0,0,0,1)",
                headLineEnd: { identifier: "simple arrow", isFilled: true },
              },
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const rotates = ops.filter((o) => o.type === "rotate").map((o) => o.rad);
    assert.equal(rotates.length, 2);
    // 3次ベジェ終端の解析的接線角度 pi/4 に対し、密サンプリングした評価点による角度がほぼ一致すること
    const cubicAngle = rotates.find((r) => Math.abs(r - Math.PI / 4) < 0.05);
    assert.ok(Number.isFinite(cubicAngle), `rotates=${rotates}`);
    // 終端が直線セグメントなら評価点が共線し角度は直線方向 atan2(40,100) と一致すること
    const lineAngle = rotates.find((r) => Math.abs(r - Math.atan2(40, 100)) < 1e-9);
    assert.ok(Number.isFinite(lineAngle), `rotates=${rotates}`);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("RichKeynoteExtractor: DateTimeSmartField(2034) の ICU format/localeIdentifier/dateStyle と Hyperlink(2032)/Placeholder(2031) の表示テキスト優先を検証する", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;

  // 2024-03-05 13:04:05 UTC (2024-03-05 は火曜日) の Apple epoch 秒
  const SEC = (Date.UTC(2024, 2, 5, 13, 4, 5) - Date.UTC(2001, 0, 1)) / 1000;

  const box = (id: string, storageId: string): [string, IworkObjectEntry] => [
    id,
    {
      messages: [
        {
          info: { type: 2011 },
          data: {
            super: {
              super: {
                geometry: { position: { x: 10, y: 10 }, size: { width: 500, height: 40 } },
              },
            },
            ownedStorage: { identifier: storageId },
            isTextBox: true,
          },
        },
      ],
    },
  ];
  const storage = (id: string, text: string, fieldId: string): [string, IworkObjectEntry] => [
    id,
    {
      messages: [
        {
          info: { type: 2001 },
          data: {
            text: [text],
            tableSmartfield: { entries: [{ characterIndex: 0, object: { identifier: fieldId } }] },
          },
        },
      ],
    },
  ];
  const field = (id: string, type: number, data: IwaData): [string, IworkObjectEntry] => [
    id,
    { messages: [{ info: { type }, data }] },
  ];

  const objects = createMockObjects([
    [
      "doc",
      {
        messages: [
          {
            info: { type: 2 },
            data: {
              size: { width: 1920, height: 1080 },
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
                { identifier: "bFmt1" },
                { identifier: "bFmt2" },
                { identifier: "bFmt3" },
                { identifier: "bFmt4" },
                { identifier: "bFmt5" },
                { identifier: "bStyle" },
                { identifier: "bDefault" },
                { identifier: "bLinkText" },
                { identifier: "bLinkOnly" },
                { identifier: "bPhOnly" },
              ],
            },
          },
        ],
      },
    ],
    // ICU format 各種 (実スキーマ 2034: format / localeIdentifier / dateStyle / timeStyle / date.seconds)
    box("bFmt1", "stFmt1"),
    storage("stFmt1", "\uFFFC", "fFmt1"),
    field("fFmt1", 2034, {
      format: "yyyy/MM/dd",
      localeIdentifier: "en_US",
      date: { seconds: SEC },
    }),
    box("bFmt2", "stFmt2"),
    storage("stFmt2", "\uFFFC", "fFmt2"),
    field("fFmt2", 2034, {
      format: "M月d日",
      localeIdentifier: "ja_JP",
      date: { seconds: SEC },
    }),
    box("bFmt3", "stFmt3"),
    storage("stFmt3", "\uFFFC", "fFmt3"),
    field("fFmt3", 2034, {
      format: "EEEE, MMMM d, y",
      localeIdentifier: "en_US",
      date: { seconds: SEC },
    }),
    box("bFmt4", "stFmt4"),
    storage("stFmt4", "\uFFFC", "fFmt4"),
    field("fFmt4", 2034, {
      format: "yy/MM/dd h:mm a",
      localeIdentifier: "en_US",
      date: { seconds: SEC },
    }),
    box("bFmt5", "stFmt5"),
    storage("stFmt5", "\uFFFC", "fFmt5"),
    field("fFmt5", 2034, {
      format: "yyyy'年'M'月'd'日' HH:mm:ss",
      localeIdentifier: "ja_JP",
      date: { seconds: SEC },
    }),
    // format無し + dateStyle/timeStyle のみ (en_US long date + short time)
    box("bStyle", "stStyle"),
    storage("stStyle", "\uFFFC", "fStyle"),
    field("fStyle", 2034, {
      localeIdentifier: "en_US",
      dateStyle: 3,
      timeStyle: 1,
      date: { seconds: SEC },
    }),
    // format・スタイル無しの従来デフォルト (yyyy-MM-dd) フォールバック
    box("bDefault", "stDefault"),
    storage("stDefault", "\uFFFC", "fDefault"),
    field("fDefault", 2034, { date: { seconds: SEC } }),
    // HyperlinkFieldArchive: ストレージに実表示テキストがある場合は urlRef で上書きしない
    box("bLinkText", "stLinkText"),
    storage("stLinkText", "製品サイトへ", "fLinkText"),
    field("fLinkText", 2032, { urlRef: "https://example.com/" }),
    // HyperlinkFieldArchive: \uFFFC のみの場合は urlRef をフォールバック表示し、スライド番号で上書きしない
    box("bLinkOnly", "stLinkOnly"),
    storage("stLinkOnly", "\uFFFC", "fLinkOnly"),
    field("fLinkOnly", 2032, { urlRef: "https://example.com/x" }),
    // PlaceholderSmartFieldArchive: \uFFFC のみの場合は空 (スライド番号 "1" にならない)
    box("bPhOnly", "stPhOnly"),
    storage("stPhOnly", "\uFFFC", "fPhOnly"),
    field("fPhOnly", 2031, { scriptTag: "title", localizable: true }),
  ]);

  globalThis.ManabaExtIworkParser = createMockParser(objects);

  try {
    const doc = await RichKeynoteExtractor.extractDocument(new Uint8Array([1, 2, 3]));
    const items = doc.scenes[0].items;
    const plain = (id: string) =>
      items.find(
        (i): i is Extract<typeof i, { kind: "text" }> => i.kind === "text" && i.id === `text-${id}`,
      )?.plainText;

    assert.equal(plain("bFmt1"), "2024/03/05");
    assert.equal(plain("bFmt2"), "3月5日");
    assert.equal(plain("bFmt3"), "Tuesday, March 5, 2024");
    assert.equal(plain("bFmt4"), "24/03/05 1:04 PM");
    assert.equal(plain("bFmt5"), "2024年3月5日 13:04:05");
    assert.equal(plain("bStyle"), "March 5, 2024, 1:04 PM");
    assert.equal(plain("bDefault"), "2024-03-05");
    // 表示テキスト優先: urlRef では上書きされない
    assert.equal(plain("bLinkText"), "製品サイトへ");
    // \uFFFC のみのハイパーリンクは urlRef を表示し、スライド番号 "1" にはならない
    assert.equal(plain("bLinkOnly"), "https://example.com/x");
    // プレースホルダフィールドのみのボックスはスライド番号で上書きされず空になる
    assert.equal(
      items.find((i) => i.id === "text-bPhOnly"),
      undefined,
    );
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
  }
});

test("PdfBuilder: 回転テキスト行は [cosθ sinθ -sinθ cosθ x y] Tm を出力し angle=0 は従来形式を維持する", () => {
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const page = {
    jpegBytes: fakeJpeg,
    pixelWidth: 1920,
    pixelHeight: 1080,
    sceneWidth: 1920,
    sceneHeight: 1080,
    textLines: [
      { x: 100, y: 50, runs: [{ fontSize: 20, chars: [{ ch: "A", width: 10 }] }] },
      { x: 200, y: 300, angle: 90, runs: [{ fontSize: 20, chars: [{ ch: "B", width: 10 }] }] },
      { x: 400, y: 100, angle: -90, runs: [{ fontSize: 20, chars: [{ ch: "C", width: 10 }] }] },
      { x: 600, y: 200, angle: 45, runs: [{ fontSize: 20, chars: [{ ch: "D", width: 10 }] }] },
    ],
  };
  const pdf = new TextDecoder("latin1").decode(PdfBuilder.buildFromJpegPages([page]));
  const tmLines = [
    ...pdf.matchAll(/^(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) Tm$/gm),
  ].map((m) => m.slice(1).map(Number));
  assert.equal(tmLines.length, 4);
  // angle=0 (未設定) は従来どおりの恒等 Tm (出力互換)
  assert.deepEqual(tmLines[0], [1, 0, 0, 1, 50, 515]); // X=x*0.5, Y=540-y*0.5
  // angle=90 → θ=π/2 → [0 1 -1 0 x y]
  assert.deepEqual(tmLines[1], [0, 1, -1, 0, 100, 390]);
  // angle=-90 → [0 -1 1 0 x y]
  assert.deepEqual(tmLines[2], [0, -1, 1, 0, 200, 490]);
  // angle=45 → [cos45 sin45 -sin45 cos45 x y]
  const c = Math.SQRT1_2;
  assert.ok(Math.abs(tmLines[3][0] - c) < 0.005);
  assert.ok(Math.abs(tmLines[3][1] - c) < 0.005);
  assert.ok(Math.abs(tmLines[3][2] + c) < 0.005);
  assert.ok(Math.abs(tmLines[3][3] - c) < 0.005);
  assert.deepEqual(tmLines[3].slice(4), [300, 440]);
  // Canvas との符号整合: ctx.rotate(toCanvasRadians(angleDeg)) = rotate(-θ) で描画される
  // テキスト進行方向 (1,0) は、Canvas(y-down) では (cos(-θ), sin(-θ))、
  // PDF(y-up) では (cos(-θ), -sin(-θ)) = (cosθ, sinθ) = Tm の (a,b) と一致すること
  for (const [angleDeg, tm] of [
    [90, tmLines[1]],
    [-90, tmLines[2]],
    [45, tmLines[3]],
  ] as const) {
    const theta = (angleDeg * Math.PI) / 180;
    const dirPdf = [Math.cos(theta), Math.sin(theta)];
    assert.ok(Math.abs(tm[0] - dirPdf[0]) < 0.005, `a for ${angleDeg}`);
    assert.ok(Math.abs(tm[1] - dirPdf[1]) < 0.005, `b for ${angleDeg}`);
  }
});

test("CanvasRenderer: 回転テキストの PDF 透明テキスト層 Tm 原点が Canvas 回転後のベースライン起点と一致する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;
  const fmt = (n: number) => Number(n).toFixed(2).replace(/\.00$/, "");

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          items: [
            {
              id: "rot-text",
              kind: "text",
              zIndex: 0,
              x: 100,
              y: 200,
              resolvedX: 100,
              resolvedY: 200,
              width: 200,
              height: 100,
              geomWidth: 200,
              geomHeight: 100,
              hasExplicitBox: true,
              angle: 90,
              padding: { top: 0, right: 0, bottom: 0, left: 0 },
              align: "left",
              verticalAlign: "top",
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.2,
                  runs: [{ text: "ABC", fontSize: 32, color: "rgba(0,0,0,1)" }],
                },
              ],
            },
            {
              id: "plain-text",
              kind: "text",
              zIndex: 1,
              x: 500,
              y: 200,
              resolvedX: 500,
              resolvedY: 200,
              width: 200,
              height: 100,
              geomWidth: 200,
              geomHeight: 100,
              hasExplicitBox: true,
              angle: 0,
              padding: { top: 0, right: 0, bottom: 0, left: 0 },
              align: "left",
              verticalAlign: "top",
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.2,
                  runs: [{ text: "DEF", fontSize: 32, color: "rgba(0,0,0,1)" }],
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);
    const pdfLatin1 = new TextDecoder("latin1").decode(res.pdfBytes);

    // Canvas 側では angle=90 → ctx.rotate(-π/2) が記録される
    const rotOp = ops.find((o) => o.type === "rotate");
    assert.ok(rotOp);
    assert.ok(Math.abs(rotOp.rad - -Math.PI / 2) < 1e-9);

    // 回転テキスト行: fillText のローカル座標を回転中心 (200,250)・rad=-π/2 で回転した点が
    // PDF Tm の平行移動 (x,y) と一致することを数学的に検証する
    const f1 = ops.find((o) => o.type === "fillText" && o.text === "ABC");
    assert.ok(f1);
    const cx = 200;
    const cy = 250;
    const rad = -Math.PI / 2;
    const dx = f1.x - cx;
    const dy = f1.y - cy;
    const rx = cx + dx * Math.cos(rad) - dy * Math.sin(rad);
    const ry = cy + dx * Math.sin(rad) + dy * Math.cos(rad);
    const expectedX = fmt(rx * 0.5);
    const expectedY = fmt(540 - ry * 0.5);
    assert.equal(pdfLatin1.includes(`0 1 -1 0 ${expectedX} ${expectedY} Tm\n`), true);

    // angle=0 の行は従来どおり 1 0 0 1 x y Tm (出力互換)
    const f2 = ops.find((o) => o.type === "fillText" && o.text === "DEF");
    assert.ok(f2);
    assert.equal(
      pdfLatin1.includes(`1 0 0 1 ${fmt(f2.x * 0.5)} ${fmt(540 - f2.y * 0.5)} Tm\n`),
      true,
    );
    assert.equal(pdfLatin1.includes("\n3 Tr\n"), true);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("RichKeynoteExtractor & CanvasRenderer: GroupArchive(3008) の style opacity が図形・テキスト・接続線・画像・ネストグループへ乗算継承される", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;

  const objects = createMockObjects([
    [
      "doc",
      {
        messages: [
          {
            info: { type: 2 },
            data: {
              size: { width: 1920, height: 1080 },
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
            data: { drawablesZOrder: [{ identifier: "grp" }] },
          },
        ],
      },
    ],
    // グループ: 3008 と、style 参照を持つ同居メッセージ (実スキーマの 3008 には style フィールドが無いため
    // オブジェクト単位で style を解決する) で opacity=0.5 を持つ
    [
      "grp",
      {
        messages: [
          {
            info: { type: 3008 },
            data: {
              super: {
                geometry: { position: { x: 0, y: 0 }, size: { width: 400, height: 300 } },
              },
              children: [
                { identifier: "gShape" },
                { identifier: "gText" },
                { identifier: "gConn" },
                { identifier: "gImg" },
                { identifier: "gNested" },
              ],
            },
          },
          { info: { type: 3004 }, data: { style: { identifier: "grpStyle" } } },
        ],
      },
    ],
    [
      "grpStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: { super: { shapeProperties: { opacity: 0.5 } } },
          },
        ],
      },
    ],
    // 子図形: 自身の style opacity=0.5 → effective 0.25
    [
      "gShape",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 10, y: 10 }, size: { width: 50, height: 30 } },
                  style: { identifier: "halfStyle" },
                },
                pathsource: {
                  scalarPathSource: { type: 0, scalar: 10, naturalSize: { width: 50, height: 30 } },
                },
              },
            },
          },
        ],
      },
    ],
    [
      "halfStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: {
              super: {
                shapeProperties: {
                  fill: { color: { r: 1, g: 0, b: 0, a: 1 } },
                  opacity: 0.5,
                },
              },
            },
          },
        ],
      },
    ],
    // 子テキスト: 自身の style は grpStyle (opacity=0.5) → effective 0.25
    [
      "gText",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 100, y: 100 }, size: { width: 200, height: 60 } },
                  style: { identifier: "grpStyle" },
                },
              },
              ownedStorage: { identifier: "st1" },
              isTextBox: true,
            },
          },
        ],
      },
    ],
    ["st1", { messages: [{ info: { type: 2001 }, data: { text: ["Hello"] } }] }],
    // 子接続線: 自身 opacity 無し (1) → effective 0.5
    [
      "gConn",
      {
        messages: [
          {
            info: { type: 3009 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 0, y: 250 }, size: { width: 300, height: 40 } },
                  style: { identifier: "fullStyle" },
                },
                pathsource: {
                  connectionLinePathSource: {
                    super: {
                      naturalSize: { width: 300, height: 40 },
                      path: {
                        elements: [
                          { type: 1, points: [{ x: 0, y: 0 }] },
                          { type: 2, points: [{ x: 300, y: 0 }] },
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
    ],
    // 子画像: 自身 opacity 無し → inherited のみ
    [
      "gImg",
      {
        messages: [
          {
            info: { type: 3005 },
            data: {
              super: {
                geometry: { position: { x: 300, y: 10 }, size: { width: 60, height: 40 } },
              },
              style: { identifier: "fullStyle" },
              data: { identifier: "media1" },
            },
          },
        ],
      },
    ],
    [
      "fullStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: {
              super: {
                shapeProperties: {
                  stroke: { color: { r: 0, g: 0, b: 1, a: 1 }, width: 3, pattern: { type: 1 } },
                  fill: { color: { r: 0, g: 0, b: 1, a: 1 } },
                },
              },
            },
          },
        ],
      },
    ],
    // ネストグループ: 自身 opacity=0.5 → 子には 0.5*0.5=0.25 が継承される
    [
      "gNested",
      {
        messages: [
          {
            info: { type: 3008 },
            data: {
              super: {
                geometry: { position: { x: 200, y: 200 }, size: { width: 100, height: 100 } },
              },
              children: [{ identifier: "gShape2" }],
            },
          },
          { info: { type: 3004 }, data: { style: { identifier: "nestedStyle" } } },
        ],
      },
    ],
    [
      "nestedStyle",
      {
        messages: [
          {
            info: { type: 2025 },
            data: { super: { shapeProperties: { opacity: 0.5 } } },
          },
        ],
      },
    ],
    [
      "gShape2",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 0, y: 0 }, size: { width: 20, height: 20 } },
                  style: { identifier: "fullStyle" },
                },
                pathsource: {
                  scalarPathSource: { type: 0, scalar: 10, naturalSize: { width: 20, height: 20 } },
                },
              },
            },
          },
        ],
      },
    ],
  ]);

  globalThis.ManabaExtIworkParser = createMockParser(objects);

  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc = await RichKeynoteExtractor.extractDocument(new Uint8Array([1, 2, 3]));
    assert.equal(doc.scenes.length, 1);
    const items = doc.scenes[0].items;

    // 抽出レベル: 乗算継承された inheritedOpacity と自身の opacity
    const gShape = requireItem(items, "shape", (i) => i.id === "gShape");
    assert.equal(gShape.inheritedOpacity, 0.5);
    assert.equal(gShape.shapeStyle.opacity, 0.5);

    const gText = requireItem(items, "text", (i) => i.id === "text-gText");
    assert.ok(gText);
    assert.equal(gText.opacity, 0.5);
    assert.equal(gText.inheritedOpacity, 0.5);

    const gConn = requireItem(items, "connection", (i) => i.id === "gConn");
    assert.equal(gConn.inheritedOpacity, 0.5);
    assert.equal(gConn.shapeStyle.opacity, 1);

    const gImg = requireItem(items, "image", (i) => i.id === "gImg");
    assert.equal(gImg.inheritedOpacity, 0.5);
    assert.equal(gImg.opacity, 1);

    const gShape2 = requireItem(items, "shape", (i) => i.id === "gShape2");
    assert.equal(gShape2.inheritedOpacity, 0.25); // 0.5 (外側) × 0.5 (ネスト)

    // 描画レベル: ctx.globalAlpha に反映されること (図形 0.25 / テキスト 0.25 / 接続線 0.5 / ネスト図形 0.25)
    const pdfRes = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(pdfRes.ok, true);

    const shapeFill = ops.find((o) => o.type === "fill" && o.fillStyle === "rgba(255, 0, 0, 1)");
    assert.ok(shapeFill);
    assert.ok(Math.abs(shapeFill.globalAlpha - 0.25) < 1e-9);

    const textOp = ops.find((o) => o.type === "fillText" && o.text === "Hello");
    assert.ok(textOp);
    assert.ok(Math.abs(textOp.globalAlpha - 0.25) < 1e-9);

    const connStroke = ops.find(
      (o) => o.type === "stroke" && o.strokeStyle === "rgba(0, 0, 255, 1)",
    );
    assert.ok(connStroke);
    assert.ok(Math.abs(connStroke.globalAlpha - 0.5) < 1e-9);

    const nestedFill = ops.filter((o) => o.type === "fill" && o.fillStyle === "rgba(0, 0, 255, 1)");
    assert.ok(nestedFill.some((o) => Math.abs(o.globalAlpha - 0.25) < 1e-9));

    // 画像: inheritedOpacity が自身の opacity と合成されて drawImage の globalAlpha に反映されること
    const imgDoc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          items: [
            {
              id: "img",
              kind: "image",
              zIndex: 0,
              x: 10,
              y: 10,
              width: 60,
              height: 40,
              angle: 0,
              opacity: 0.5,
              inheritedOpacity: 0.5,
              bytes: await makeValidPngBytes(),
              mimeType: "image/png",
            },
          ],
        },
      ],
    };
    ops.length = 0;
    const originalCreateImageBitmap = globalThis.createImageBitmap;
    globalThis.createImageBitmap = () =>
      Promise.resolve({ width: 60, height: 40, close() {} } as unknown as ImageBitmap);
    try {
      const imgRes = await CanvasRenderer.renderDocumentToPdf(imgDoc);
      assert.equal(imgRes.ok, true);
    } finally {
      globalThis.createImageBitmap = originalCreateImageBitmap;
    }
    const drawOp = ops.find((o) => o.type === "drawImage");
    assert.ok(drawOp);
    assert.ok(Math.abs(drawOp.globalAlpha - 0.25) < 1e-9);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: 表セルのTSDEmptyPattern無枠抑止・透明塗り・カスタムpadding・textWrap:false・セルクリップ・回転表Tmを検証する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1280,
          height: 720,
          items: [
            {
              id: "tbl-fidelity",
              kind: "table",
              zIndex: 0,
              x: 100,
              y: 120,
              angle: 45,
              width: 240,
              height: 120,
              rows: [
                ["無枠透明", "既定枠セル"],
                ["あいうえおかきくけこさしすせそ", "セル4"],
              ],
              columnWidths: [120, 120],
              rowHeights: [60, 60],
              headerRows: 0,
              headerColumns: 0,
              alternatingRows: false,
              merges: [],
              fontSize: 16,
              cellStyles: [
                [
                  // 明示無枠 (borders: {}) かつ明示透過 (transparentFill: true)
                  {
                    borders: {},
                    transparentFill: true,
                    padding: { left: 20, right: 20, top: 4, bottom: 4 },
                  },
                  // borders: null (未設定) → 既定 strokeRect にフォールバック
                  { borders: null, fillColor: "rgba(240, 248, 255, 1)" },
                ],
                [
                  // textWrap: false → 長文でも 1 行で描画され、セル (100, 180, 120, 60) でクリップされる
                  { borders: {}, textWrap: false },
                  { borders: {} },
                ],
              ],
            },
          ],
        },
      ],
    };
    const pdfRes = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(pdfRes.ok, true);
    const pdfLatin1 = new TextDecoder("latin1").decode(pdfRes.pdfBytes);

    // 回転角 45 度の Canvas 回転および PDF 回転 Tm
    assert.ok(
      ops.some((o) => o.type === "rotate" && Math.abs(o.rad - (-45 * Math.PI) / 180) < 1e-9),
    );
    assert.equal(/0\.71 0\.71 -0\.71 0\.71 [\d.-]+ [\d.-]+ Tm/.test(pdfLatin1), true);

    // セル (0,0) は transparentFill: true のため白背景 fillRect が出ず、セル (0,1)/(1,0)/(1,1) の3回のみ
    const cellFills = ops.filter((o) => o.type === "fillRect" && o.w === 120 && o.h === 60);
    assert.equal(cellFills.length, 3);
    assert.ok(!cellFills.some((o) => o.x === 100 && o.y === 120));

    // セル (0,0), (1,0), (1,1) は borders: {} のため strokeRect が出ず、borders: null の (0,1) のみ strokeRect 1回
    const cellStrokeRects = ops.filter((o) => o.type === "strokeRect");
    assert.equal(cellStrokeRects.length, 1);
    assert.equal(cellStrokeRects[0].x, 220);
    assert.equal(cellStrokeRects[0].y, 120);
    assert.equal(ops.filter((o) => o.type === "stroke").length, 0);

    // textWrap: false の長文は 1 行の fillText として出力される (SpyCanvas では 1 文字 10px で幅150px > 104px だが折り返されない)
    const longOp = ops.find(
      (o) => o.type === "fillText" && o.text === "あいうえおかきくけこさしすせそ",
    );
    assert.ok(longOp);

    // 各セルテキスト描画前にセル矩形 (w=120, h=60) への rect + clip が発行される
    const clipRectOps = ops.filter((o) => o.type === "rect" && o.w === 120 && o.h === 60);
    assert.equal(clipRectOps.length, 4);
    assert.ok(ops.filter((o) => o.type === "clip").length >= 4);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: 多段組(ColumnStyle)とshrinkToFit併用時は段割り当て後にオーバーフロー判定する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    // 2段組 (各段幅 = (300 - 20)/2 = 140) かつ高さ 60 (padding 0 -> contentH=60)
    // 2行のテキスト (各行 height ~ 24px -> 1段あたり1行ずつ収まるので 2段組では縮小不要、1段扱いなら 48px だが 3行だと 1段目72px>60px)
    // ここでは 3行分 (各行 24px: 1段だけなら合計 72px > contentH=60 で縮小されるが、2段組に流せば 段1=48px / 段2=24px <= 60 で収まる) を検証!
    const mkLines = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        align: "left" as const,
        lineHeight: 1.0,
        spaceBefore: 0,
        spaceAfter: 0,
        fontSize: 20,
        runs: [{ text: `L${i + 1}`, fontSize: 20, color: "#000000" }],
      }));

    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1280,
          height: 720,
          items: [
            {
              id: "col-fit-ok",
              kind: "text",
              zIndex: 0,
              x: 50,
              y: 50,
              resolvedX: 50,
              resolvedY: 50,
              width: 300,
              height: 60,
              geomWidth: 300,
              geomHeight: 60,
              hasExplicitBox: true,
              padding: { top: 0, right: 0, bottom: 0, left: 0 },
              shrinkToFit: true,
              columns: { mode: "equal", count: 2, gap: 20 },
              paragraphs: mkLines(3),
            },
            {
              id: "col-fit-shrink",
              kind: "text",
              zIndex: 1,
              x: 50,
              y: 200,
              resolvedX: 50,
              resolvedY: 200,
              width: 300,
              height: 45,
              geomWidth: 300,
              geomHeight: 45,
              hasExplicitBox: true,
              padding: { top: 0, right: 0, bottom: 0, left: 0 },
              shrinkToFit: true,
              columns: { mode: "equal", count: 2, gap: 20 },
              // 6行 = 2段でも 3行/段 > 45px となるため縮小が発動すべき
              paragraphs: mkLines(6).map((p, i) => ({
                ...p,
                runs: [{ text: `S${i + 1}`, fontSize: 20, color: "#000000" }],
              })),
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const l1 = ops.find((o) => o.type === "fillText" && o.text === "L1");
    const l3 = ops.find((o) => o.type === "fillText" && o.text === "L3");
    assert.ok(l1 && l3);
    // 2段組で収まるため fontSize=20px のまま縮小されないこと
    assert.ok(l1.font.includes("20px"), `expected unshrunk 20px, got ${l1.font}`);
    // L3 は 2段目 (x >= 50 + 140 + 20 = 210) に配置されること
    assert.ok(l3.x >= 200, `expected L3 in 2nd column, got x=${l3.x}`);

    // 全段で溢れる S1..S6 は 20px 未満へ縮小されること
    const s1 = ops.find((o) => o.type === "fillText" && o.text === "S1");
    assert.ok(s1);
    const fsMatch = s1.font.match(/(\d+(?:\.\d+)?)px/);
    assert.ok(fsMatch && Number(fsMatch[1]) < 20, `expected shrunk <20px, got ${s1.font}`);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: stackedBar(valueAxisMin>0)・legendFrame実座標・カテゴリ軸ラベル・5010背景枠線タイトル色・pieStartAngle・グラフ回転を描画する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1280,
          height: 720,
          items: [
            {
              id: "stacked",
              kind: "chart",
              zIndex: 0,
              x: 100,
              y: 100,
              angle: 30,
              width: 400,
              height: 200,
              chart: {
                type: "stackedBar",
                categories: ["CatA"],
                series: [
                  { name: "S1", values: [30], color: "rgba(255, 0, 0, 1)" },
                  { name: "S2", values: [30], color: "rgba(0, 0, 255, 1)" },
                ],
                valueAxisMin: 20,
                valueAxisMax: 100,
                showValueAxis: true,
                showValueMajorGridlines: true,
                showCategoryAxis: true,
                showCategoryAxisLabels: true,
                title: "積上チャート",
                showTitle: true,
                titleColor: "rgba(120, 20, 30, 1)",
                backgroundFill: { fillColor: "rgba(250, 250, 240, 1)" },
                borderStroke: { color: "rgba(10, 20, 30, 1)", width: 2 },
                showLegend: true,
                legendFrame: { x: 15, y: 18, width: 110, height: 48 },
                legendFill: { fillColor: "rgba(240, 240, 255, 1)" },
                legendStroke: { color: "rgba(50, 50, 100, 1)", width: 1 },
              },
            },
            {
              id: "pie-start",
              kind: "chart",
              zIndex: 1,
              x: 600,
              y: 100,
              width: 200,
              height: 200,
              chart: {
                type: "pie",
                categories: ["X", "Y"],
                series: [{ name: "Share", values: [50, 50] }],
                pieStartAngle: 90,
                showLegend: false,
              },
            },
          ],
        },
      ],
    };
    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    // stackedBar + valueAxisMin=20, valueAxisMax=100, height=200 (y:100..300):
    // S1(30): y=275..300 (h=25), S2(30->cum=60): y=200..275 (h=75)
    const s1Rect = ops.find(
      (o) => o.type === "fillRect" && o.fillStyle === "rgba(255, 0, 0, 1)" && o.w > 10,
    );
    const s2Rect = ops.find(
      (o) => o.type === "fillRect" && o.fillStyle === "rgba(0, 0, 255, 1)" && o.w > 10,
    );
    assert.ok(s1Rect && s2Rect);
    assert.ok(Math.abs(s1Rect.y - 275) < 1e-6 && Math.abs(s1Rect.h - 25) < 1e-6);
    assert.ok(Math.abs(s2Rect.y - 200) < 1e-6 && Math.abs(s2Rect.h - 75) < 1e-6);

    // legendFrame 実座標: obj.x + 15 = 115, obj.y + 18 = 118, w = 110
    assert.ok(ops.some((o) => o.type === "fillRect" && o.x === 115 && o.y === 118 && o.w === 110));
    // カテゴリ軸ラベル "CatA"
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "CatA"));
    // 5010 背景・枠線・タイトル色
    assert.ok(
      ops.some(
        (o) =>
          o.type === "fillRect" &&
          o.fillStyle === "rgba(250, 250, 240, 1)" &&
          o.w === 400 &&
          o.h === 200,
      ),
    );
    assert.ok(
      ops.some(
        (o) =>
          o.type === "strokeRect" && o.strokeStyle === "rgba(10, 20, 30, 1)" && o.lineWidth === 2,
      ),
    );
    const tOp = requireValue(
      ops.find((o) => o.type === "fillText" && o.text === "積上チャート"),
      "tOp",
    );
    assert.equal(tOp.fillStyle, "rgba(120, 20, 30, 1)");
    // 回転チャート (30度)
    assert.ok(
      ops.some((o) => o.type === "rotate" && Math.abs(o.rad - (-30 * Math.PI) / 180) < 1e-9),
    );
    // pieStartAngle=90 → startAngle = -π
    const pieArc = ops.find((o) => o.type === "arc");
    assert.ok(pieArc);
    assert.ok(Math.abs(pieArc.s - -Math.PI) < 1e-9);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: 接続線のoutsetFrom/outsetToクリップ余白とshadow・strokeCap・strokeJoinを反映する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1280,
          height: 720,
          items: [
            {
              id: "conn-outset",
              kind: "connection",
              zIndex: 0,
              x: 100,
              y: 100,
              width: 300,
              height: 0,
              fromBounds: { x: 60, y: 70, width: 80, height: 60 }, // right edge = 140
              toBounds: { x: 360, y: 70, width: 80, height: 60 }, // left edge = 360
              pathInfo: {
                isConnection: true,
                outsetFrom: 20,
                outsetTo: 20,
                elements: [
                  { type: 1, points: [{ x: 0, y: 0 }] },
                  { type: 2, points: [{ x: 300, y: 0 }] },
                ],
                naturalWidth: 300,
                naturalHeight: 0,
              },
              shapeStyle: {
                strokeColor: "rgba(0, 100, 200, 1)",
                strokeWidth: 4,
                strokeCap: "round",
                strokeJoin: "bevel",
                shadow: { color: "rgba(0, 0, 0, 0.5)", angle: 315, offset: 4, radius: 6 },
              },
            },
          ],
        },
      ],
    };
    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const firstMove = ops.find((o) => o.type === "moveTo");
    const lastLine = [...ops].reverse().find((o) => o.type === "lineTo");
    assert.ok(firstMove && lastLine);
    // fromBounds right=140 + outsetFrom=20 => 始点は >= 160
    assert.ok(firstMove.x >= 160, `expected clipped start >= 160, got ${firstMove.x}`);
    // toBounds left=360 - outsetTo=20 => 終点は <= 340
    assert.ok(lastLine.x <= 340, `expected clipped end <= 340, got ${lastLine.x}`);

    const strokeOp = ops.find((o) => o.type === "stroke");
    assert.ok(strokeOp);
    assert.equal(strokeOp.lineCap, "round");
    assert.equal(strokeOp.lineJoin, "bevel");
    assert.equal(strokeOp.shadowBlur, 6);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("RichKeynoteExtractor: CharacterStyleの*Nullと親CellStyle罫線のTSDEmptyPatternクリアを3値解決する", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;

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
            data: { drawablesZOrder: [{ identifier: "txt1" }, { identifier: "tbl1" }] },
          },
        ],
      },
    ],
    [
      "txt1",
      {
        messages: [
          {
            info: { type: 2011 },
            data: {
              super: {
                super: {
                  geometry: { position: { x: 20, y: 20 }, size: { width: 300, height: 60 } },
                },
              },
              ownedStorage: { identifier: "st1" },
              isTextBox: true,
            },
          },
        ],
      },
    ],
    [
      "st1",
      {
        messages: [
          {
            info: { type: 2001 },
            data: {
              text: ["あいう"],
              tableParaStyle: { entries: [{ characterIndex: 0, object: { identifier: "p1" } }] },
              tableCharStyle: { entries: [{ characterIndex: 1, object: { identifier: "c1" } }] },
            },
          },
        ],
      },
    ],
    [
      "p1",
      {
        messages: [
          {
            info: { type: 2022 },
            data: {
              charProperties: {
                fontName: "Georgia",
                fontColor: { r: 0, g: 0.5, b: 1, a: 1 },
                backgroundColor: { r: 1, g: 1, b: 0, a: 1 },
                underline: 1,
                underlineWidth: 3,
              },
            },
          },
        ],
      },
    ],
    [
      "c1",
      {
        messages: [
          {
            info: { type: 2021 },
            data: {
              charProperties: {
                fontNameNull: true,
                fontColorNull: true,
                backgroundColorNull: true,
              },
            },
          },
        ],
      },
    ],
    [
      "tbl1",
      {
        messages: [
          {
            info: { type: 6000 },
            data: {
              super: {
                geometry: { position: { x: 20, y: 120 }, size: { width: 200, height: 60 } },
              },
              tableModel: { identifier: "tm1" },
            },
          },
        ],
      },
    ],
    [
      "tm1",
      {
        messages: [
          {
            info: { type: 6001 },
            data: {
              numberOfRows: 1,
              numberOfColumns: 1,
              bodyCellStyle: { identifier: "csParent" },
              baseDataStore: {
                rowHeaders: { buckets: [{ identifier: "rb1" }] },
              },
            },
          },
        ],
      },
    ],
    [
      "rb1",
      {
        messages: [
          {
            info: { type: 6006 },
            data: { headers: [{ index: 0, size: 60, cellStyle: { identifier: "csRow" } }] },
          },
        ],
      },
    ],
    [
      "csParent",
      {
        messages: [
          {
            info: { type: 6004 },
            data: {
              cellProperties: {
                topStroke: { color: { r: 1, g: 0, b: 0, a: 1 }, width: 2, pattern: { type: 1 } },
                bottomStroke: { color: { r: 0, g: 0, b: 1, a: 1 }, width: 2, pattern: { type: 1 } },
              },
            },
          },
        ],
      },
    ],
    [
      "csRow",
      {
        messages: [
          {
            info: { type: 6004 },
            data: {
              cellProperties: {
                topStroke: { pattern: { type: 2 } }, // TSDEmptyPattern で親 topStroke をクリア
              },
            },
          },
        ],
      },
    ],
  ]);

  globalThis.ManabaExtIworkParser = createMockParser(objects, {
    helpers: {
      findDataFile: () => undefined,
      readZipBytes: () => Promise.resolve(new Uint8Array()),
      detectMime: () => "image/png",
      parseChart: () => null,
      parseTableRows: () => [["A"]],
    },
  });

  try {
    const doc = await RichKeynoteExtractor.extractDocument(new Uint8Array([1, 2, 3]));
    const txt = requireItem(doc.scenes[0].items, "text");
    assert.equal(txt.paragraphs[0].runs[0].fontName, "Georgia");
    assert.equal(txt.paragraphs[0].runs[0].color, "rgba(0, 128, 255, 1)");
    assert.equal(txt.paragraphs[0].runs[0].underlineWidth, 3);
    assert.equal(txt.paragraphs[0].runs[1].fontName, undefined);
    assert.equal(txt.paragraphs[0].runs[1].color, "#000000");
    assert.equal(txt.paragraphs[0].runs[1].backgroundColor, null);

    const tbl = requireItem(doc.scenes[0].items, "table");
    assert.deepEqual(Object.keys(requireValue(tbl.cellStyles?.[0]?.[0]?.borders, "borders")), [
      "bottom",
    ]);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
  }
});

test("CanvasRenderer: Wave2 表タイトル(tableName)・ImageFillティント・破線dashOffset・コンタクト/カーブ影・instantAlphaPathを描画する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;
  globalThis.createImageBitmap = () => Promise.resolve({ width: 100, height: 80, close() {} });

  try {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 1]);
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1920,
          height: 1080,
          background: { fillColor: "#ffffff" },
          items: [
            {
              id: "tblTitle",
              kind: "table",
              zIndex: 1,
              x: 100,
              y: 80,
              width: 300,
              height: 150,
              tableName: "売上サマリ",
              tableNameEnabled: true,
              tableNameHeight: 30,
              tableNameBorderEnabled: true,
              tableNameShapeStyle: {
                fillColor: "rgba(30, 64, 175, 1)",
                strokeColor: "#1e3a8a",
                strokeWidth: 2,
              },
              tableNameTextStyle: { color: "#ffffff", fontSize: 18, align: "center", bold: true },
              rows: [
                ["A", "B"],
                ["1", "2"],
              ],
              columnWidths: [150, 150],
              rowHeights: [60, 60],
              merges: [],
            },
            {
              id: "shpWave2",
              kind: "shape",
              zIndex: 2,
              x: 500,
              y: 100,
              width: 200,
              height: 120,
              pathInfo: {
                elements: [
                  { type: 1, points: [{ x: 0, y: 0 }] },
                  { type: 2, points: [{ x: 200, y: 0 }] },
                  { type: 2, points: [{ x: 200, y: 120 }] },
                  { type: 2, points: [{ x: 0, y: 120 }] },
                  { type: 5, points: [] },
                ],
                naturalWidth: 200,
                naturalHeight: 120,
              },
              shapeStyle: {
                fillColor: "#e2e8f0",
                fillImage: {
                  bytes: pngBytes,
                  mimeType: "image/png",
                  technique: 3,
                  tint: "rgba(255, 0, 0, 0.3)",
                },
                strokeColor: "#0f172a",
                strokeWidth: 3,
                dashPattern: [12, 6],
                dashOffset: 4.5,
                shadow: {
                  type: "contact",
                  color: "rgba(0, 0, 0, 0.4)",
                  radius: 8,
                  contactHeight: 0.5,
                  contactOffset: 10,
                },
              },
            },
            {
              id: "imgAlpha",
              kind: "image",
              zIndex: 3,
              x: 800,
              y: 100,
              width: 160,
              height: 100,
              bytes: pngBytes,
              mimeType: "image/png",
              mediaStyle: {
                shadow: {
                  type: "curved",
                  color: "rgba(15, 23, 42, 0.45)",
                  radius: 6,
                  curve: 0.5,
                  offset: 8,
                },
              },
              instantAlphaPath: {
                elements: [
                  { type: 1, points: [{ x: 20, y: 10 }] },
                  { type: 2, points: [{ x: 140, y: 10 }] },
                  { type: 2, points: [{ x: 140, y: 90 }] },
                  { type: 2, points: [{ x: 20, y: 90 }] },
                  { type: 5, points: [] },
                ],
                naturalWidth: 160,
                naturalHeight: 100,
              },
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc, { maxRenderWidth: 1920 });
    assert.equal(res.ok, true);
    // Table title banner + PDF text layer
    assert.ok(
      ops.some(
        (o) =>
          o.type === "fillRect" &&
          o.x === 100 &&
          o.y === 80 &&
          o.w === 300 &&
          o.h === 30 &&
          o.fillStyle === "rgba(30, 64, 175, 1)",
      ),
    );
    assert.ok(
      ops.some(
        (o) => o.type === "strokeRect" && o.x === 100 && o.y === 80 && o.w === 300 && o.h === 30,
      ),
    );
    const titleFillText = ops.find((o) => o.type === "fillText" && o.text === "売上サマリ");
    assert.ok(titleFillText);
    assert.equal(titleFillText.fillStyle, "#ffffff");
    // Contact shadow ellipse + Curved shadow quad
    const ellOp = ops.find((o) => o.type === "ellipse");
    assert.ok(ellOp);
    assert.equal(ellOp.x, 600);
    assert.equal(ellOp.y, 230); // 100 + 120 + 10
    assert.ok(ops.some((o) => o.type === "quadraticCurveTo"));
    // ImageFill tint overlay
    assert.ok(
      ops.some(
        (o) =>
          o.type === "fillRect" &&
          o.x === 500 &&
          o.y === 100 &&
          o.fillStyle === "rgba(255, 0, 0, 0.3)",
      ),
    );
    // Stroke dashOffset applied during stroke
    const dashStroke = ops.find((o) => o.type === "stroke" && o.lineDashOffset === 4.5);
    assert.ok(dashStroke);
    // instantAlphaPath clip path on image
    assert.ok(ops.some((o) => o.type === "moveTo" && o.x === 820 && o.y === 110));
    assert.ok(ops.some((o) => o.type === "clip"));
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
    globalThis.createImageBitmap = originalCreateImageBitmap;
  }
});

test("CanvasRenderer: Wave2 テキストグラデーション・単語装飾・段落罫線・右/小数点タブ+リーダ・リスト幾何・ルビを描画する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1200,
          height: 800,
          background: { fillColor: "#ffffff" },
          items: [
            {
              id: "txtWave2",
              kind: "text",
              zIndex: 1,
              x: 80,
              y: 60,
              width: 600,
              height: 400,
              geomWidth: 600,
              geomHeight: 400,
              hasExplicitBox: true,
              padding: { top: 10, right: 10, bottom: 10, left: 10 },
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  listMarker: "• ",
                  listMarkerGeometry: { scale: 0.75, baselineOffset: 4, scaleWithText: true },
                  listMarkerShadow: {
                    color: "rgba(0, 0, 0, 0.5)",
                    angle: 315,
                    offset: 2,
                    radius: 3,
                  },
                  paraBorders: 4,
                  paraBorderStroke: { color: "#dc2626", width: 2 },
                  ruleOffset: { x: 6, y: 2 },
                  tabs: [
                    { pos: 260, alignment: 2, leader: "." },
                    { pos: 420, alignment: 3, leader: "" },
                  ],
                  decimalTab: ".",
                  runs: [
                    {
                      text: "A B",
                      fontSize: 20,
                      color: "#111827",
                      textFillGradient: {
                        type: "linear",
                        angle: 0,
                        stops: [
                          { color: "rgba(255, 0, 0, 1)", fraction: 0 },
                          { color: "rgba(0, 0, 255, 1)", fraction: 1 },
                        ],
                      },
                      underline: true,
                      wordUnderline: true,
                      strikethru: true,
                      wordStrikethru: true,
                      rubyText: "エービー",
                    },
                    { text: "\tRIGHT\t12.34", fontSize: 20, color: "#111827" },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc, { maxRenderWidth: 1200 });
    assert.equal(res.ok, true);
    // Gradient text fill
    assert.ok(ops.some((o) => o.type === "createLinearGradient"));
    assert.ok(
      ops.some((o) => o.type === "fillText" && o.text === "A B" && o.fillStyle?._type === "linear"),
    );
    // Ruby text centered above "A B"
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "エービー"));
    // List marker scaled (20 * 0.75 = 15px) and shadowed
    const bulletOp = ops.find((o) => o.type === "fillText" && o.text === "• ");
    assert.ok(bulletOp);
    assert.ok(bulletOp.font.includes("15px"));
    assert.equal(bulletOp.shadowColor, "rgba(0, 0, 0, 0.5)");
    // Right & decimal tab positioning + "." leader glyphs
    const rightOp = ops.find((o) => o.type === "fillText" && o.text.includes("RIGHT"));
    assert.ok(rightOp);
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "."));
    const numOp = ops.find((o) => o.type === "fillText" && o.text.includes("12.34"));
    assert.ok(numOp);
    // "12" width = 20px, decimal tab at 420 -> contentLeft(90) + 420 - 20 = 490
    assert.equal(Math.round(numOp.x), 490);
    // Word underline / strikethru split into 2 word segments ("A" width 10, space 10 skipped, "B" width 10)
    const decoStrokes = ops.filter(
      (o) => o.type === "stroke" && o.lineWidth > 0 && o.strokeStyle === "#111827",
    );
    assert.equal(decoStrokes.length, 4); // 2 word segments x (underline + strikethru)
    // Paragraph border (mode 4 -> top, bottom, left, right)
    assert.ok(
      ops.some((o) => o.type === "stroke" && o.strokeStyle === "#dc2626" && o.lineWidth === 2),
    );
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("CanvasRenderer: paraBorders未指定strokeでの既定罫線・2行折返し範囲・strokeNull抑止・tableNameBorderEnabled:false・中央タブ・scaleWithText:falseを検証する", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc: ExtractedDocument = {
      scenes: [
        {
          width: 1200,
          height: 900,
          background: { fillColor: "#ffffff" },
          items: [
            {
              id: "txtAudit",
              kind: "text",
              zIndex: 1,
              x: 50,
              y: 40,
              width: 140,
              height: 320,
              geomWidth: 140,
              geomHeight: 320,
              hasExplicitBox: true,
              padding: { top: 0, right: 0, bottom: 0, left: 0 },
              paragraphs: [
                {
                  // 2行折り返し + paraBorders: 2 (下線) + ruleWidth: 3 + paraBorderStroke 未設定 (undefined)
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  paraBorders: 2,
                  ruleWidth: 3,
                  runs: [{ text: "123456789012345 12345", fontSize: 20, color: "#0f172a" }],
                },
                {
                  // 2行折り返し + paraBorders: 4 (全周) で2行分高さを張る
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  paraBorders: 4,
                  paraBorderStroke: { color: "#2563eb", width: 2 },
                  runs: [{ text: "ABCDEFGHIJKLMNO PQRST", fontSize: 20, color: "#0f172a" }],
                },
                {
                  // strokeNull 相当の paraBorderStroke: null で抑止
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  paraBorders: 2,
                  paraBorderStroke: null,
                  ruleWidth: 5,
                  runs: [{ text: "Suppressed", fontSize: 20, color: "#991b1b" }],
                },
                {
                  // 中央タブ (alignment: 1)
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 20,
                  tabs: [{ pos: 100, alignment: 1, leader: "" }],
                  runs: [{ text: "\tABCD", fontSize: 20, color: "#0f172a" }],
                },
              ],
            },
            {
              id: "txtListFixed",
              kind: "text",
              zIndex: 2,
              x: 300,
              y: 40,
              width: 300,
              height: 120,
              geomWidth: 300,
              geomHeight: 120,
              hasExplicitBox: true,
              padding: { top: 0, right: 0, bottom: 0, left: 0 },
              paragraphs: [
                {
                  align: "left",
                  lineHeight: 1.2,
                  fontSize: 36,
                  listMarker: "* ",
                  listMarkerGeometry: { scale: 0.5, baselineOffset: 2, scaleWithText: false },
                  runs: [{ text: "Fixed bullet", fontSize: 36, color: "#0f172a" }],
                },
              ],
            },
            {
              id: "tblNoTitleBorder",
              kind: "table",
              zIndex: 3,
              x: 100,
              y: 420,
              width: 300,
              height: 110,
              tableName: "タイトル枠なし",
              tableNameEnabled: true,
              tableNameHeight: 30,
              tableNameBorderEnabled: false,
              tableNameShapeStyle: {
                fillColor: "#f8fafc",
                strokeColor: "#ef4444",
                strokeWidth: 4,
              },
              tableNameTextStyle: { tsdFillColor: "#1d4ed8", fontSize: 18, align: "center" },
              rows: [["C1", "C2"]],
              columnWidths: [150, 150],
              rowHeights: [80],
              merges: [],
            },
          ],
        },
      ],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc, { maxRenderWidth: 1200 });
    assert.equal(res.ok, true);

    // 1. paraBorders: 2 & ruleWidth: 3 で既定線描 (#0f172a, width=3) が描かれ、null (width=5) は抑止
    assert.ok(
      ops.some((o) => o.type === "stroke" && o.strokeStyle === "#0f172a" && o.lineWidth === 3),
    );
    assert.equal(
      ops.some((o) => o.type === "stroke" && o.lineWidth === 5),
      false,
    );

    // 2. 2行折り返し段落 (paraBorders: 4) の縦線が2行分の高さを持つ
    const vMoves = [];
    for (let i = 0; i + 1 < ops.length; i++) {
      if (
        ops[i].type === "moveTo" &&
        ops[i + 1].type === "lineTo" &&
        ops[i].x === ops[i + 1].x &&
        ops[i].x === 50 &&
        ops[i + 1].y > ops[i].y
      ) {
        vMoves.push(ops[i + 1].y - ops[i].y);
      }
    }
    assert.ok(vMoves.some((h) => h > 30)); // 1行 (~24px) を超える 2行分高さ

    // 3. 中央タブ: "ABCD" 幅=40px を boxLeft(50) + 100 (=150) に中央揃え -> x = 150 - 20 = 130
    const centerTabOp = ops.find((o) => o.type === "fillText" && o.text === "ABCD");
    assert.ok(centerTabOp);
    assert.equal(Math.round(centerTabOp.x), 130);

    // 4. scaleWithText: false -> 本文 36px でもリスト記号は基準 24 * 0.5 = 12px
    const fixedBullet = ops.find((o) => o.type === "fillText" && o.text === "* ");
    assert.ok(fixedBullet);
    assert.ok(fixedBullet.font.includes("12px"));

    // 5. tableNameBorderEnabled: false -> shapeStyle に strokeColor があってもタイトル枠線を描かない
    assert.equal(
      ops.some((o) => o.type === "strokeRect" && o.strokeStyle === "#ef4444"),
      false,
    );
    const titleOp = ops.find((o) => o.type === "fillText" && o.text === "タイトル枠なし");
    assert.ok(titleOp);
    assert.equal(titleOp.fillStyle, "#1d4ed8");
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});
