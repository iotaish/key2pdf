// tests/iwa_totality_test.ts — 実 .iwa/.key バイナリ合成による仕様全域・不変条件・境界・PDF 自己検証テストスイート

import assert from "node:assert/strict";
import { test } from "bun:test";
import { CanvasRenderer, Key2Pdf, RichKeynoteExtractor, ZipReader } from "../src/index.ts";

import {
  buildIwaBytes,
  buildKeyContainer,
  buildSnappyFramedIwa,
  concatBytes,
  createSpyCanvasClass,
  encodeChartDrawableBinary,
  encodeTstTileRowCells,
  encodeVarint,
  type IwaObjectSpec,
  loadRealIworkRuntime,
  makeMinimalPngBytes,
  requireItem,
  requireValue,
  type SpyOp,
  verifyPdfStructure,
} from "./iwa_test_harness.ts";
import {
  IGNORED_METADATA_TYPES,
  isCommandOrSelectionTypeName,
  SUPPORTED_ARCHIVE_TYPES,
  UNSUPPORTED_VISUAL_TYPES,
} from "./iwa_totality_manifest.ts";
import { FIELD_COVERAGE_MANIFEST, getTrackedFieldSchemas } from "./iwa_field_manifest.ts";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import * as key2pdfExports from "../src/index.ts";

const ref = (id: number | bigint | string) => ({ identifier: BigInt(id) });

function makePrng(seed = 0x51a70001) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("Totality Manifest: KeynoteArchives (629型) の全非コマンド型と完全全単射を成す", async () => {
  const rt = await loadRealIworkRuntime();
  const registered = Object.entries(rt.KeynoteArchives).map(([k, v]) => ({
    id: Number(k),
    typeName: String(v.typeName || ""),
  }));
  assert.equal(registered.length, 629);

  for (const id of SUPPORTED_ARCHIVE_TYPES) {
    assert.equal(IGNORED_METADATA_TYPES.has(id), false, `duplicate in IGNORED: ${id}`);
    assert.equal(UNSUPPORTED_VISUAL_TYPES.has(id), false, `duplicate in UNSUPPORTED: ${id}`);
  }
  for (const id of IGNORED_METADATA_TYPES) {
    assert.equal(UNSUPPORTED_VISUAL_TYPES.has(id), false, `duplicate in UNSUPPORTED: ${id}`);
  }

  const uncategorized = [];
  for (const { id, typeName } of registered) {
    const shortName = typeName.split(".").pop() || typeName;
    const inManifest =
      SUPPORTED_ARCHIVE_TYPES.has(id) ||
      IGNORED_METADATA_TYPES.has(id) ||
      UNSUPPORTED_VISUAL_TYPES.has(id);
    if (!inManifest && !isCommandOrSelectionTypeName(shortName)) {
      uncategorized.push(`${id}:${typeName}`);
    }
  }
  assert.deepEqual(uncategorized, []);

  const validIdSet = new Set(registered.map((r) => r.id));
  for (const id of [
    ...SUPPORTED_ARCHIVE_TYPES,
    ...IGNORED_METADATA_TYPES,
    ...UNSUPPORTED_VISUAL_TYPES,
  ]) {
    assert.equal(validIdSet.has(id), true, `manifest references unknown archive type ${id}`);
  }
});

test("Wire E2E (Single-file .key): 実 Snappy+Protobuf デコードから図形・グループ・接続線・装飾テキスト・PDF まで一気通貫で処理する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const iwa = buildIwaBytes(rt, [
      {
        id: 1,
        messages: [
          {
            type: 2,
            data: {
              size: { width: 1920, height: 1080 },
              slideTree: { slides: [ref(2), ref(3)] },
            },
          },
        ],
      },
      { id: 2, messages: [{ type: 4, data: { slide: ref(10), isHidden: false } }] },
      { id: 3, messages: [{ type: 4, data: { slide: ref(11), isHidden: true } }] },
      { id: 11, messages: [{ type: 5, data: { drawablesZOrder: [] } }] },
      {
        id: 9,
        messages: [
          {
            type: 9,
            data: { slideProperties: { fill: { color: { r: 0.95, g: 0.97, b: 1, a: 1 } } } },
          },
        ],
      },
      {
        id: 10,
        messages: [
          {
            type: 5,
            data: {
              style: ref(9),
              drawablesZOrder: [ref(20), ref(21), ref(22), ref(23), ref(24), ref(25)],
            },
          },
        ],
      },
      {
        id: 20,
        messages: [
          {
            type: 7,
            data: {
              super: {
                super: {
                  super: {
                    geometry: { position: { x: 1840, y: 1000 }, size: { width: 60, height: 40 } },
                  },
                },
                ownedStorage: ref(120),
              },
            },
          },
        ],
      },
      { id: 120, messages: [{ type: 2001, data: { text: ["\uFFFC"] } }] },
      {
        id: 21,
        messages: [
          {
            type: 3008,
            data: {
              super: {
                geometry: {
                  position: { x: 100, y: 100 },
                  size: { width: 200, height: 100 },
                  angle: 90,
                },
              },
              children: [ref(210)],
            },
          },
        ],
      },
      {
        id: 210,
        messages: [
          {
            type: 3004,
            data: {
              super: {
                geometry: { position: { x: 0, y: 0 }, size: { width: 40, height: 20 }, angle: 0 },
              },
              style: ref(301),
              pathsource: {
                scalarPathSource: { type: 0, scalar: 10, naturalSize: { width: 40, height: 20 } },
              },
            },
          },
        ],
      },
      {
        id: 22,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 100, y: 300 }, size: { width: 160, height: 80 } },
                },
                style: ref(301),
              },
              isTextBox: false,
            },
          },
        ],
      },
      {
        id: 23,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 500, y: 300 }, size: { width: 160, height: 80 } },
                },
                style: ref(301),
              },
              isTextBox: false,
            },
          },
        ],
      },
      {
        id: 24,
        messages: [
          {
            type: 3009,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 180, y: 340 }, size: { width: 400, height: 40 } },
                },
                style: ref(302),
                pathsource: {
                  connectionLinePathSource: {
                    super: {
                      naturalSize: { width: 400, height: 40 },
                      path: {
                        elements: [
                          { type: 1, points: [{ x: 0, y: 0 }] },
                          { type: 2, points: [{ x: 200, y: 50 }] },
                          { type: 2, points: [{ x: 400, y: 0 }] },
                        ],
                      },
                    },
                  },
                },
              },
              connectedFrom: ref(22),
              connectedTo: ref(23),
            },
          },
        ],
      },
      {
        id: 25,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 80, y: 500 }, size: { width: 700, height: 260 } },
                },
                style: ref(303),
                pathsource: { bezierPathSource: { naturalSize: { width: 700, height: 260 } } },
              },
              ownedStorage: ref(125),
              isTextBox: true,
            },
          },
        ],
      },
      {
        id: 125,
        messages: [
          {
            type: 2001,
            data: {
              text: ["先頭強調\n通常行🚀\n"],
              tableParaStyle: { entries: [{ characterIndex: 0, object: ref(401) }] },
              tableCharStyle: {
                entries: [{ characterIndex: 0, object: ref(402) }, { characterIndex: 2 }],
              },
              tableLayoutStyle: { entries: [{ characterIndex: 0, object: ref(403) }] },
              tableListStyle: { entries: [{ characterIndex: 0, object: ref(404) }] },
              tableParaData: { entries: [{ characterIndex: 0, first: 0 }] },
            },
          },
        ],
      },
      {
        id: 300,
        messages: [
          {
            type: 3015,
            data: { shapeProperties: { fill: { color: { r: 0, g: 0, b: 0, a: 1 } } } },
          },
        ],
      },
      {
        id: 301,
        messages: [
          {
            type: 2025,
            data: {
              super: {
                super: { parent: ref(300) },
                shapeProperties: {
                  fill: {},
                  stroke: {
                    color: { r: 0.1, g: 0.3, b: 0.8, a: 1 },
                    width: 4,
                    pattern: { type: 1 },
                  },
                },
              },
            },
          },
        ],
      },
      {
        id: 302,
        messages: [
          {
            type: 2025,
            data: {
              super: {
                shapeProperties: {
                  stroke: {
                    color: { r: 0.9, g: 0.1, b: 0.1, a: 1 },
                    width: 5,
                    pattern: { type: 0, pattern: [10, 6] },
                  },
                  headLineEnd: {
                    identifier: "arrow",
                    isFilled: true,
                    path: { elements: [{ type: 1, points: [{ x: 0, y: 0 }] }] },
                  },
                },
              },
            },
          },
        ],
      },
      {
        id: 303,
        messages: [
          {
            type: 2025,
            data: { shapeProperties: { paddingNull: true, verticalAlignment: 1 } },
          },
        ],
      },
      {
        id: 401,
        messages: [
          {
            type: 2022,
            data: {
              paraProperties: {
                alignment: 0,
                lineSpacing: { mode: 0, amount: 1.1 },
                spaceAfter: 8,
              },
              charProperties: { fontSize: 30, fontName: "HiraKakuProN-W3" },
            },
          },
        ],
      },
      {
        id: 402,
        messages: [
          {
            type: 2021,
            data: {
              charProperties: {
                bold: true,
                underline: 1,
                strikethru: 1,
                backgroundColor: { r: 1, g: 0.9, b: 0.4, a: 1 },
                fontColor: { r: 0.8, g: 0, b: 0, a: 1 },
              },
            },
          },
        ],
      },
      {
        id: 403,
        messages: [
          {
            type: 2024,
            data: {
              columnProperties: {
                verticalAlignment: 1,
                padding: { top: 10, right: 12, bottom: 10, left: 12 },
              },
            },
          },
        ],
      },
      {
        id: 404,
        messages: [
          {
            type: 2023,
            data: { labelTypes: [3], numberTypes: [0], indents: [24], textIndents: [24] },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    assert.equal(pdfRes.pageCount, 1);
    assert.equal(pdfRes.source, "key2pdf-renderer");

    const verified = verifyPdfStructure(pdfRes.pdfBytes);
    assert.equal(verified.pageCount, 1);
    assert.equal(verified.hasTextLayer, true);
    assert.ok(verified.toUnicodeCount >= 6);

    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    assert.equal(doc.scenes.length, 1);
    const items = doc.scenes[0].items;
    const rotChild = requireItem(items, "shape", (i) => i.id === "210");
    assert.equal(rotChild.angle, 90);
    assert.equal(rotChild.shapeStyle.fillColor, null);
    assert.equal(rotChild.shapeStyle.strokeWidth, 4);

    const conn = requireItem(items, "connection", (i) => i.id === "24");
    assert.ok(conn.fromBounds && conn.toBounds);
    assert.deepEqual(conn.shapeStyle.dashPattern, [10, 6]);

    const txt = requireItem(items, "text", (i) => i.id === "text-25");
    assert.equal(txt.paragraphs.length, 3);
    assert.equal(txt.paragraphs[0].listMarker, "1. ");
    assert.equal(txt.paragraphs[0].runs[0].text, "先頭");
    assert.equal(txt.paragraphs[0].runs[0].strikethru, true);
    assert.equal(txt.paragraphs[0].runs[1].text, "強調");
    assert.equal(txt.paragraphs[0].runs[1].strikethru, false);
    assert.equal(txt.paragraphs[1].listMarker, "2. ");
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "1"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text.includes("🚀")));
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Wire E2E (Index.zip・分割フレーム・Image/Table/Chart 実ヘルパ経路): TST/TSCH/Dataメディアを実バイナリで検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const pngBytes = makeMinimalPngBytes();
    const row0 = encodeTstTileRowCells([
      { kind: "string", stringId: 1 },
      { kind: "number", value: 42 },
    ]);
    const row1 = encodeTstTileRowCells([
      { kind: "duration", seconds: 172800 },
      { kind: "boolean", value: true },
    ]);

    const docIwa = buildIwaBytes(
      rt,
      [
        {
          id: 1,
          messages: [
            {
              type: 2,
              data: { size: { width: 1280, height: 720 }, slideTree: { slides: [ref(2)] } },
            },
          ],
        },
        { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
        {
          id: 3,
          messages: [
            {
              type: 5,
              data: { drawablesZOrder: [ref(10), ref(20), ref(30)] },
            },
          ],
        },
        {
          id: 10,
          messages: [
            {
              type: 3005,
              data: {
                super: {
                  geometry: { position: { x: 40, y: 40 }, size: { width: 200, height: 150 } },
                },
                data: ref(900),
                mask: ref(11),
              },
            },
          ],
        },
        {
          id: 11,
          messages: [
            {
              type: 3006,
              data: {
                super: {
                  geometry: { position: { x: 10, y: 10 }, size: { width: 100, height: 80 } },
                },
              },
            },
          ],
        },
        {
          id: 20,
          messages: [
            {
              type: 5021,
              binary: encodeChartDrawableBinary(rt, {
                chartType: 1,
                categories: ["Q1", "Q2"],
                series: [{ name: "Sales", values: [30, 75] }],
                drawableData: {
                  super: {
                    geometry: { position: { x: 300, y: 60 }, size: { width: 400, height: 240 } },
                  },
                },
              }),
            },
          ],
        },
      ],
      { maxChunkBytes: 48, useBackrefs: true },
    );

    const tableIwa = buildIwaBytes(rt, [
      { id: 10, messages: [{ type: 3083, data: {} }] },
      {
        id: 30,
        messages: [
          {
            type: 6000,
            data: {
              super: {
                geometry: { position: { x: 80, y: 360 }, size: { width: 500, height: 160 } },
              },
              tableModel: ref(31),
            },
          },
        ],
      },
      {
        id: 31,
        messages: [
          {
            type: 6001,
            data: {
              numberOfRows: 2,
              numberOfColumns: 2,
              numberOfHeaderRows: 1,
              baseDataStore: {
                stringTable: ref(32),
                tiles: { tileSize: 256, tiles: [{ tileid: 0, tile: ref(33) }] },
              },
            },
          },
        ],
      },
      {
        id: 32,
        messages: [
          {
            type: 6005,
            data: {
              listType: 1,
              nextListID: 2,
              entries: [{ key: 1, refcount: 1, string: "見出しA" }],
            },
          },
        ],
      },
      {
        id: 33,
        messages: [
          {
            type: 6002,
            data: {
              rowInfos: [
                {
                  tileRowIndex: 0,
                  cellCount: 2,
                  storageVersion: 5,
                  cellStorageBuffer: row0.cellStorageBuffer,
                  cellOffsets: row0.cellOffsets,
                },
                {
                  tileRowIndex: 1,
                  cellCount: 2,
                  storageVersion: 5,
                  cellStorageBuffer: row1.cellStorageBuffer,
                  cellOffsets: row1.cellOffsets,
                },
              ],
            },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, {
      useIndexZip: true,
      iwaFiles: { "Document.iwa": docIwa, "Tables/Table-1.iwa": tableIwa },
      extraFiles: { "Data/photo-900.png": pngBytes },
    });

    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    assert.equal(doc.scenes.length, 1);
    const items = doc.scenes[0].items;

    const img = items.find((i) => i.kind === "image");
    assert.ok(img);
    assert.equal(img.mimeType, "image/png");
    assert.deepEqual(img.bytes, pngBytes);
    assert.deepEqual(img.maskRect, { x: 10, y: 10, width: 100, height: 80 });

    const chart = items.find((i) => i.kind === "chart");
    assert.ok(chart);
    assert.equal(chart.chart.type, "bar");
    assert.deepEqual(chart.chart.categories, ["Q1", "Q2"]);
    assert.deepEqual(chart.chart.series[0].values, [30, 75]);

    const tbl = items.find((i) => i.kind === "table");
    assert.ok(tbl);
    assert.deepEqual(tbl.rows, [
      ["見出しA", "42"],
      ["2", "true"],
    ]);

    const origCreateImageBitmap = globalThis.createImageBitmap;
    globalThis.createImageBitmap = () => Promise.resolve({ close() {} } as unknown as ImageBitmap);
    try {
      const pdfRes = await CanvasRenderer.renderDocumentToPdf(doc, { keyBytes });
      assert.equal(pdfRes.ok, true);
      verifyPdfStructure(pdfRes.pdfBytes);
      assert.ok(ops.some((o) => o.type === "drawImage"));
      assert.ok(ops.some((o) => o.type === "fillText" && o.text === "見出しA"));
      assert.ok(ops.some((o) => o.type === "fillText" && o.text === "42"));
    } finally {
      globalThis.createImageBitmap = origCreateImageBitmap;
    }
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Wire Schema Reality Check: KN.SlideArchive.templateSlide からテンプレート背景・要素を正しく解決する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  globalThis.ManabaExtIworkParser = rt.parser;

  try {
    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { templateSlide: ref(4), drawablesZOrder: [] } }] },
      {
        id: 4,
        messages: [
          {
            type: 6,
            data: {
              style: ref(5),
              titlePlaceholder: ref(6),
              drawablesZOrder: [ref(6), ref(7)],
            },
          },
        ],
      },
      {
        id: 5,
        messages: [
          {
            type: 9,
            data: { slideProperties: { fill: { color: { r: 0.2, g: 0.4, b: 0.6, a: 1 } } } },
          },
        ],
      },
      {
        id: 6,
        messages: [
          {
            type: 7,
            data: {
              super: {
                super: {
                  super: {
                    geometry: { position: { x: 40, y: 40 }, size: { width: 400, height: 60 } },
                  },
                },
                ownedStorage: ref(8),
              },
            },
          },
        ],
      },
      { id: 8, messages: [{ type: 2001, data: { text: ["テンプレート見出し（除外）"] } }] },
      {
        id: 7,
        messages: [
          {
            type: 3004,
            data: {
              super: { geometry: { position: { x: 20, y: 20 }, size: { width: 80, height: 80 } } },
              style: ref(9),
            },
          },
        ],
      },
      {
        id: 9,
        messages: [
          {
            type: 3015,
            data: { shapeProperties: { fill: { color: { r: 1, g: 0.5, b: 0, a: 1 } } } },
          },
        ],
      },
    ]);
    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
    const decoded = await rt.parser.__decodeRaw(keyBytes.buffer);
    const slideData = decoded.objects.get("3")?.messages?.[0]?.data;
    assert.equal(String(slideData?.templateSlide?.identifier), "4");

    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    assert.equal(doc.scenes.length, 1);
    assert.equal(
      requireValue(doc.scenes[0].background, "background").fillColor,
      "rgba(51, 102, 153, 1)",
    );
    // titlePlaceholder (id:6) は除外され、装飾図形 (id:7) のみテンプレート継承される
    assert.equal(doc.scenes[0].items.length, 1);
    assert.equal(doc.scenes[0].items[0].id, "7");
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
  }
});

test("Totality Sweep: 非コマンド 272 アーカイブ型すべてを実バイナリ経由でデコード・抽出・PDF化しても例外が発生しない", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const allNonCmdTypes = [
      ...SUPPORTED_ARCHIVE_TYPES,
      ...IGNORED_METADATA_TYPES,
      ...UNSUPPORTED_VISUAL_TYPES,
    ];
    assert.equal(allNonCmdTypes.length, 272);

    const records: IwaObjectSpec[] = [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
    ];
    const drawableRefs = [];
    let nextId = 1000;
    for (const typeId of allNonCmdTypes) {
      const objId = nextId++;
      records.push({ id: objId, messages: [{ type: typeId, data: {} }] });
      drawableRefs.push(ref(objId));
    }
    records.push({
      id: 3,
      messages: [{ type: 5, data: { drawablesZOrder: drawableRefs } }],
    });

    const iwa = buildIwaBytes(rt, records);
    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Totality.iwa": iwa } });
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    assert.equal((doc.decodedMessages ?? 0) >= allNonCmdTypes.length + 3, true);
    assert.equal(doc.skippedFrames, 0);
    assert.equal(doc.scenes.length, 1);

    const res = await CanvasRenderer.renderDocumentToPdf(doc, { keyBytes });
    assert.equal(res.ok, true);
    verifyPdfStructure(res.pdfBytes);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Pairwise Specification Matrix: 図形種別・塗り・線・テキスト配置・lineSpacingモードの直交組み合わせを検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const shapeVariants = [
      {
        pathsource: {
          scalarPathSource: { type: 0, scalar: 14, naturalSize: { width: 100, height: 60 } },
        },
        fill: { color: { r: 0.2, g: 0.6, b: 0.9, a: 1 } },
        stroke: { color: { r: 0, g: 0, b: 0, a: 1 }, width: 2, pattern: { type: 1 } },
      },
      {
        pathsource: {
          scalarPathSource: { type: 1, scalar: 6, naturalSize: { width: 100, height: 100 } },
        },
        fill: {
          gradient: {
            type: 1,
            stops: [
              { fraction: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
              { fraction: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
            ],
          },
        },
        stroke: { pattern: { type: 2 } },
      },
      {
        pathsource: {
          scalarPathSource: { type: 2, scalar: 20, naturalSize: { width: 120, height: 60 } },
        },
        fill: {},
        stroke: {
          color: { r: 0.1, g: 0.1, b: 0.1, a: 1 },
          width: 3,
          pattern: { type: 0, pattern: [6, 4] },
        },
      },
      {
        pathsource: {
          verticalFlip: true,
          pointPathSource: { type: 100, naturalSize: { width: 90, height: 90 } },
        },
        fill: { color: { r: 0.9, g: 0.8, b: 0.1, a: 1 } },
        stroke: undefined,
      },
      {
        pathsource: {
          horizontalFlip: true,
          pointPathSource: { type: 200, naturalSize: { width: 90, height: 90 } },
        },
        fill: { image: { technique: 0 } },
        stroke: { color: { r: 0, g: 0.5, b: 0, a: 1 }, width: 2, pattern: { type: 1 } },
      },
    ];

    const textMatrix = [
      {
        gw: 0,
        gh: 0,
        vAlign: 0,
        align: 0,
        ls: { mode: 0, amount: 0.9 },
        text: "自動幅・上\n二行目",
      },
      {
        gw: 300,
        gh: 120,
        vAlign: 1,
        align: 2,
        ls: { mode: 1, amount: 42 },
        text: "中央揃え・最小行送り",
      },
      {
        gw: 300,
        gh: 120,
        vAlign: 2,
        align: 1,
        ls: { mode: 2, amount: 34 },
        text: "右・固定行送り(abc)",
      },
      {
        gw: 300,
        gh: 0,
        vAlign: 1,
        align: 2,
        ls: { mode: 3, amount: 26 },
        text: "自動高さ・最大(A\\B)",
      },
      {
        gw: 240,
        gh: 120,
        vAlign: 0,
        align: 0,
        ls: { mode: 4, amount: 8 },
        text: "加算行送り\u2028ソフト改行",
      },
    ];

    const objects: IwaObjectSpec[] = [
      {
        id: 1,
        messages: [
          {
            type: 2,
            data: { size: { width: 1920, height: 1080 }, slideTree: { slides: [ref(2)] } },
          },
        ],
      },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
    ];
    const zOrder = [];
    let id = 100;

    for (const [idx, sv] of shapeVariants.entries()) {
      const styleId = id++;
      const shapeId = id++;
      objects.push({
        id: styleId,
        messages: [
          {
            type: 2025,
            data: { super: { shapeProperties: { fill: sv.fill, stroke: sv.stroke } } },
          },
        ],
      });
      objects.push({
        id: shapeId,
        messages: [
          {
            type: 3004,
            data: {
              super: {
                geometry: {
                  position: { x: 40 + idx * 140, y: 40 },
                  size: { width: 100, height: 80 },
                },
              },
              style: ref(styleId),
              pathsource: sv.pathsource,
            },
          },
        ],
      });
      zOrder.push(ref(shapeId));
    }

    for (const [idx, tm] of textMatrix.entries()) {
      const sStyleId = id++;
      const pStyleId = id++;
      const stId = id++;
      const boxId = id++;
      objects.push({
        id: sStyleId,
        messages: [
          {
            type: 2025,
            data: { shapeProperties: { verticalAlignment: tm.vAlign, paddingNull: idx % 2 === 0 } },
          },
        ],
      });
      objects.push({
        id: pStyleId,
        messages: [
          {
            type: 2022,
            data: {
              paraProperties: { alignment: tm.align, lineSpacing: tm.ls },
              charProperties: { fontSize: 24, fontName: "HiraginoSans-W3" },
            },
          },
        ],
      });
      objects.push({
        id: stId,
        messages: [
          {
            type: 2001,
            data: {
              text: [tm.text],
              tableParaStyle: { entries: [{ characterIndex: 0, object: ref(pStyleId) }] },
            },
          },
        ],
      });
      objects.push({
        id: boxId,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: {
                    position: { x: 60 + idx * 320, y: 300 },
                    size: { width: tm.gw, height: tm.gh },
                  },
                },
                style: ref(sStyleId),
                pathsource: { bezierPathSource: { naturalSize: { width: 280, height: 90 } } },
              },
              ownedStorage: ref(stId),
              isTextBox: true,
            },
          },
        ],
      });
      zOrder.push(ref(boxId));
    }

    objects.push({ id: 3, messages: [{ type: 5, data: { drawablesZOrder: zOrder } }] });

    const iwa = buildIwaBytes(rt, objects);
    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);
    assert.ok(ops.some((o) => o.type === "createRadialGradient"));
    assert.ok(ops.some((o) => o.type === "scale" && o.sx === 1 && o.sy === -1));
    assert.ok(ops.some((o) => o.type === "scale" && o.sx === -1 && o.sy === 1));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "ソフト改行"));
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Container, ZipReader & Boundary Errors: QuickLook優先抽出・破損入力・暗号化・OOXML・上限超過を検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const fakePdf = new TextEncoder().encode("%PDF-1.4\n%preview\n");
    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [] } }] },
    ]);
    const keyWithPreview = await buildKeyContainer(rt, {
      compression: "DEFLATE",
      iwaFiles: { "Document.iwa": iwa },
      extraFiles: { "QuickLook/Preview.pdf": fakePdf },
    });

    const zr = new ZipReader(keyWithPreview);
    assert.ok(zr.findEntry("quicklook/preview.pdf"));
    assert.deepEqual(await zr.readEntry("QuickLook/Preview.pdf"), fakePdf);

    const previewRes = await Key2Pdf.renderKeyToPdf(keyWithPreview, {
      extractEmbeddedPreview: true,
    });
    assert.equal(previewRes.ok, true);
    assert.equal(previewRes.source, "embedded-preview");
    assert.deepEqual(previewRes.pdfBytes, fakePdf);

    const keyInvalidPreview = await buildKeyContainer(rt, {
      compression: "STORE",
      iwaFiles: { "Document.iwa": iwa },
      extraFiles: { "Preview.pdf": new TextEncoder().encode("NOT_A_PDF") },
    });
    const fallbackRes = await Key2Pdf.renderKeyToPdf(keyInvalidPreview, {
      extractEmbeddedPreview: true,
    });
    assert.equal(fallbackRes.ok, true);
    assert.equal(fallbackRes.source, "key2pdf-renderer");

    const encryptedKey = await buildKeyContainer(rt, {
      extraFiles: { "Data/EncryptedPackage": new Uint8Array([1, 2, 3]) },
    });
    const encRes = await Key2Pdf.renderKeyToPdf(encryptedKey);
    assert.equal(encRes.ok, false);
    assert.ok(requireValue(encRes.reason, "encRes.reason").includes("Encrypted"));

    const ooxmlFake = await buildKeyContainer(rt, {
      extraFiles: { "[Content_Types].xml": "<Types/>" },
    });
    const ooxmlRes = await Key2Pdf.renderKeyToPdf(ooxmlFake);
    assert.equal(ooxmlRes.ok, false);
    assert.ok(requireValue(ooxmlRes.reason, "ooxmlRes.reason").includes("OOXML"));

    const iwork09 = await buildKeyContainer(rt, {
      extraFiles: { "index.apxl": "<key:presentation/>" },
    });
    const oldRes = await Key2Pdf.renderKeyToPdf(iwork09);
    assert.equal(oldRes.ok, false);
    assert.ok(requireValue(oldRes.reason, "oldRes.reason").includes("iwork_parse_failed"));

    const badSnappy = buildSnappyFramedIwa(new Uint8Array([1, 2, 3]), { chunkType: 0x01 });
    const badSnappyKey = await buildKeyContainer(rt, {
      iwaFiles: { "Document.iwa": badSnappy },
    });
    const badSnappyRes = await Key2Pdf.renderKeyToPdf(badSnappyKey);
    assert.equal(badSnappyRes.ok, false);

    const truncatedInfo = concatBytes([encodeVarint(20), new Uint8Array([0x08, 0x01])]);
    const corruptFrameKey = await buildKeyContainer(rt, {
      iwaFiles: { "Corrupt.iwa": buildSnappyFramedIwa(truncatedInfo) },
    });
    const corruptDoc = await RichKeynoteExtractor.extractDocument(corruptFrameKey);
    assert.equal(corruptDoc.skippedFrames, 1);
    assert.equal(corruptDoc.scenes.length, 0);

    assert.throws(() => new ZipReader(new Uint8Array([1, 2, 3])), /too small/);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Property-Based Fuzzing: ランダム構造(.iwa)・循環参照・特殊文字でもクラッシュせず座標不変条件とPDF構造を満たす", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  globalThis.ManabaExtIworkParser = rt.parser;

  try {
    const rand = makePrng(0x20261204);
    const sampleStrings = [
      "日本語テスト文字列。",
      "ASCII (parens) & \\backslash",
      "Line1\nLine2\u2028Soft\n",
      "絵文字🚀混在テキスト",
      "\uFFFC埋め込み記号入り",
      "",
    ];

    for (let trial = 0; trial < 20; trial++) {
      const { SpyCanvas, ops } = createSpyCanvasClass();
      globalThis.OffscreenCanvas = SpyCanvas;

      const sceneW = rand() > 0.5 ? 1920 : 1280;
      const sceneH = sceneW === 1920 ? 1080 : 720;
      const objects: IwaObjectSpec[] = [
        {
          id: 1,
          messages: [
            {
              type: 2,
              data: {
                size: { width: sceneW, height: sceneH },
                slideTree: { slides: [ref(2), ref(999999)] },
              },
            },
          ],
        },
        {
          id: 2,
          messages: [
            {
              type: 4,
              data: { slide: ref(3), children: [ref(2)] },
            },
          ],
        },
      ];

      objects.push({
        id: 500,
        messages: [{ type: 2025, data: { super: { super: { parent: ref(501) } } } }],
      });
      objects.push({
        id: 501,
        messages: [
          {
            type: 2025,
            data: {
              super: {
                super: { parent: ref(500) },
                shapeProperties: {
                  fill: { color: { r: rand(), g: rand(), b: rand(), a: 1 } },
                },
              },
            },
          },
        ],
      });
      objects.push({
        id: 600,
        messages: [
          {
            type: 3008,
            data: {
              super: {
                geometry: {
                  position: { x: Math.round(rand() * 200), y: Math.round(rand() * 200) },
                  size: { width: 100, height: 100 },
                  angle: Math.round(rand() * 360),
                },
              },
              children: [ref(601)],
            },
          },
        ],
      });

      const zOrder = [];
      let nextId = 700;
      const itemCount = 3 + Math.floor(rand() * 5);
      for (let i = 0; i < itemCount; i++) {
        const boxId = nextId++;
        const stId = nextId++;
        const psId = nextId++;
        const text = sampleStrings[Math.floor(rand() * sampleStrings.length)];
        const gw = rand() > 0.5 ? 0 : 120 + Math.round(rand() * 400);
        const gh = rand() > 0.5 ? 0 : 40 + Math.round(rand() * 160);
        const lsMode = Math.floor(rand() * 5);
        const lsAmt = lsMode === 0 ? 0.2 + rand() * 1.5 : 15 + rand() * 30;

        objects.push({
          id: psId,
          messages: [
            {
              type: 2022,
              data: {
                paraProperties: {
                  alignment: Math.floor(rand() * 4),
                  lineSpacing: { mode: lsMode, amount: lsAmt },
                },
                charProperties: {
                  fontSize: 12 + Math.round(rand() * 36),
                  fontColor: { r: rand(), g: rand(), b: rand(), a: 1 },
                },
              },
            },
          ],
        });
        objects.push({
          id: stId,
          messages: [
            {
              type: 2001,
              data: {
                text: [text],
                tableParaStyle: { entries: [{ characterIndex: 0, object: ref(psId) }] },
              },
            },
          ],
        });
        objects.push({
          id: boxId,
          messages: [
            {
              type: 2011,
              data: {
                super: {
                  super: {
                    geometry: {
                      position: {
                        x: Math.round(rand() * (sceneW - 200)),
                        y: Math.round(rand() * (sceneH - 200)),
                      },
                      size: { width: gw, height: gh },
                      angle: rand() > 0.7 ? Math.round(rand() * 45) : 0,
                    },
                  },
                  style: ref(501),
                  pathsource: { bezierPathSource: { naturalSize: { width: 220, height: 60 } } },
                },
                ownedStorage: ref(stId),
                isTextBox: true,
              },
            },
          ],
        });
        zOrder.push(ref(boxId));
      }
      zOrder.push(ref(999998));

      objects.push({
        id: 3,
        messages: [{ type: 5, data: { drawablesZOrder: zOrder } }],
      });

      const iwa = buildIwaBytes(rt, objects);
      const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Fuzz.iwa": iwa } });
      const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
      assert.equal(doc.scenes.length, 1);

      for (const item of doc.scenes[0].items) {
        assert.equal(Number.isFinite(item.x), true, `trial ${trial}: non-finite x`);
        assert.equal(Number.isFinite(item.y), true, `trial ${trial}: non-finite y`);
        assert.equal(Number.isFinite(item.width), true, `trial ${trial}: non-finite width`);
        assert.equal(Number.isFinite(item.height), true, `trial ${trial}: non-finite height`);
      }

      const pdfRes = await CanvasRenderer.renderDocumentToPdf(doc, { keyBytes });
      assert.equal(pdfRes.ok, true);
      const verified = verifyPdfStructure(pdfRes.pdfBytes);
      assert.equal(verified.pageCount, 1);

      const nonEmptyTextOps = ops.filter((o) => o.type === "fillText" && o.text.trim().length > 0);
      if (nonEmptyTextOps.length > 0) {
        assert.equal(verified.hasTextLayer, true);
        const hPt = sceneH * 0.5;
        const scaleY = hPt / sceneH;
        for (const tm of verified.tmLines) {
          const matched = nonEmptyTextOps.some((op) => {
            const expectedPdfY = hPt - op.y * scaleY;
            return Math.abs(tm.y - expectedPdfY) < 0.05;
          });
          assert.equal(
            matched,
            true,
            `trial ${trial}: PDF Tm y=${tm.y} did not match any Canvas fillText op`,
          );
        }
      }
    }
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Wire Multi-Page, Scaling, Preview Suffix & Safety Limits: 複数ページPDF・maxRenderWidth縮小・サフィックス抽出・上限ガードを検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const iwa = buildIwaBytes(rt, [
      {
        id: 1,
        messages: [
          {
            type: 2,
            data: {
              size: { width: 1920, height: 1080 },
              slideTree: { slides: [ref(2), ref(3), ref(4)] },
            },
          },
        ],
      },
      { id: 2, messages: [{ type: 4, data: { slide: ref(10), isHidden: false } }] },
      { id: 3, messages: [{ type: 4, data: { slide: ref(11), isHidden: true } }] },
      { id: 4, messages: [{ type: 4, data: { slide: ref(12), isHidden: false } }] },
      { id: 10, messages: [{ type: 5, data: { drawablesZOrder: [ref(20)] } }] },
      { id: 11, messages: [{ type: 5, data: { drawablesZOrder: [] } }] },
      { id: 12, messages: [{ type: 5, data: { drawablesZOrder: [ref(21)] } }] },
      {
        id: 20,
        messages: [
          {
            type: 7,
            data: {
              super: {
                super: {
                  super: {
                    geometry: { position: { x: 1800, y: 1000 }, size: { width: 80, height: 40 } },
                  },
                },
                ownedStorage: ref(120),
              },
            },
          },
        ],
      },
      { id: 120, messages: [{ type: 2001, data: { text: ["\uFFFC"] } }] },
      {
        id: 21,
        messages: [
          {
            type: 7,
            data: {
              super: {
                super: {
                  super: {
                    geometry: { position: { x: 1800, y: 1000 }, size: { width: 80, height: 40 } },
                  },
                },
                ownedStorage: ref(121),
              },
            },
          },
        ],
      },
      { id: 121, messages: [{ type: 2001, data: { text: ["\uFFFC"] } }] },
    ]);

    const fakeSuffixPdf = new TextEncoder().encode("%PDF-1.4\n%suffix\n");
    const keyBytes = await buildKeyContainer(rt, {
      iwaFiles: { "Document.iwa": iwa },
      extraFiles: { "Metadata/preview.pdf": fakeSuffixPdf },
    });

    const prevRes = await Key2Pdf.tryExtractEmbeddedPreview(keyBytes);
    assert.equal(prevRes.ok, true);
    assert.equal(prevRes.source, "embedded-preview");
    assert.deepEqual(prevRes.pdfBytes, fakeSuffixPdf);

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes, {
      extractEmbeddedPreview: false,
      maxRenderWidth: 960,
    });
    assert.equal(pdfRes.ok, true);
    assert.equal(pdfRes.pageCount, 2);
    assert.ok(ops.some((o) => o.type === "scale" && o.sx === 0.5 && o.sy === 0.5));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "1"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "2"));

    const verified = verifyPdfStructure(pdfRes.pdfBytes);
    assert.equal(verified.pageCount, 2);
    assert.equal(verified.hasTextLayer, true);
    assert.equal(verified.tmLines.length, 2);

    await assert.rejects(
      () => rt.parser.__decodeRaw(keyBytes.buffer, { maxObjects: 2 }),
      /safety limit/,
    );
    await assert.rejects(
      () => rt.parser.__decodeRaw(keyBytes.buffer, { maxUncompressedBytes: 16 }),
      /more uncompressed data than allowed|safety limit/,
    );
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Spec P0/P1: プレースホルダ可視性・type12/2005・ImageFill・Shadow・Stroke cap/join・Movieポスターを検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const origCreateImageBitmap = globalThis.createImageBitmap;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;
  globalThis.createImageBitmap = () => Promise.resolve({ width: 64, height: 64, close() {} });

  try {
    const pngBytes = makeMinimalPngBytes();
    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      {
        id: 2,
        messages: [
          {
            type: 4,
            data: { slide: ref(3), isSlideNumberVisible: false },
          },
        ],
      },
      {
        id: 9,
        messages: [
          {
            type: 9,
            data: {
              slideProperties: {
                fill: { image: { imagedata: { identifier: 901n }, technique: 3 } },
                titlePlaceholderVisibility: false,
              },
            },
          },
        ],
      },
      {
        id: 3,
        messages: [
          {
            type: 5,
            data: {
              style: ref(9),
              slideNumberPlaceholder: ref(20),
              drawablesZOrder: [ref(20), ref(21), ref(22), ref(23), ref(24)],
            },
          },
        ],
      },
      // isSlideNumberVisible: false により除外されるべきスライド番号
      {
        id: 20,
        messages: [
          {
            type: 7,
            data: {
              kind: 1,
              super: {
                super: {
                  super: {
                    geometry: { position: { x: 1800, y: 1000 }, size: { width: 60, height: 40 } },
                  },
                },
                ownedStorage: ref(120),
              },
            },
          },
        ],
      },
      { id: 120, messages: [{ type: 2001, data: { text: ["\uFFFC"] } }] },
      // titlePlaceholderVisibility: false により除外されるべきタイトル
      {
        id: 21,
        messages: [
          {
            type: 7,
            data: {
              kind: 2,
              super: {
                super: {
                  super: {
                    geometry: { position: { x: 80, y: 80 }, size: { width: 400, height: 60 } },
                  },
                },
                ownedStorage: ref(121),
              },
            },
          },
        ],
      },
      { id: 121, messages: [{ type: 2001, data: { text: ["非表示タイトル"] } }] },
      // type 12 (PlaceholderArchive) + type 2005 (StorageArchive) は通常表示される
      {
        id: 22,
        messages: [
          {
            type: 12,
            data: {
              kind: 3,
              super: {
                super: {
                  super: {
                    geometry: { position: { x: 80, y: 200 }, size: { width: 500, height: 80 } },
                  },
                },
                ownedStorage: ref(122),
              },
            },
          },
        ],
      },
      { id: 122, messages: [{ type: 2005, data: { text: ["本文Placeholder12"] } }] },
      // ImageFill + Shadow + Stroke cap/join 付き図形
      {
        id: 23,
        messages: [
          {
            type: 3004,
            data: {
              super: {
                geometry: { position: { x: 100, y: 340 }, size: { width: 220, height: 140 } },
              },
              style: ref(300),
            },
          },
        ],
      },
      {
        id: 300,
        messages: [
          {
            type: 3015,
            data: {
              shapeProperties: {
                fill: { image: { imagedata: { identifier: 902n }, technique: 4 } },
                stroke: {
                  color: { r: 0.1, g: 0.2, b: 0.3, a: 1 },
                  width: 6,
                  cap: 1,
                  join: 2,
                  miterLimit: 5,
                  pattern: { type: 1 },
                },
                shadow: {
                  isEnabled: true,
                  color: { r: 0, g: 0, b: 0, a: 0.5 },
                  angle: 315,
                  offset: 8,
                  radius: 6,
                  opacity: 0.8,
                },
              },
            },
          },
        ],
      },
      // 3007 MovieArchive ポスター画像フォールバック
      {
        id: 24,
        messages: [
          {
            type: 3007,
            data: {
              super: {
                geometry: { position: { x: 400, y: 340 }, size: { width: 320, height: 180 } },
              },
              posterImageData: { identifier: 903n },
            },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, {
      iwaFiles: { "Document.iwa": iwa },
      extraFiles: {
        "Data/bg-901.png": pngBytes,
        "Data/fill-902.png": pngBytes,
        "Data/poster-903.png": pngBytes,
      },
    });

    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    assert.equal(doc.scenes.length, 1);
    assert.ok(doc.scenes[0].background?.fillImage?.bytes);
    const items = doc.scenes[0].items;

    // 非表示タイトルとスライド番号は含まれない
    assert.equal(
      items.some(
        (i) => i.kind === "text" && (i.plainText === "1" || i.plainText === "非表示タイトル"),
      ),
      false,
    );
    // type 12 + 2005 が抽出される
    assert.ok(items.some((i) => i.kind === "text" && i.plainText === "本文Placeholder12"));

    const imgShape = requireItem(items, "shape", (i) => i.id === "23");
    assert.ok(imgShape.shapeStyle.fillImage?.bytes);
    assert.equal(imgShape.shapeStyle.strokeCap, "round");
    assert.equal(imgShape.shapeStyle.strokeJoin, "bevel");
    assert.equal(imgShape.shapeStyle.miterLimit, 5);
    assert.ok(imgShape.shapeStyle.shadow);

    const movieImg = requireItem(items, "image", (i) => i.id === "24");
    assert.ok(movieImg.bytes);

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);
    // 背景画像 + ImageFill 図形 + Movie ポスターで計 3 回 drawImage が呼ばれる
    assert.equal(ops.filter((o) => o.type === "drawImage").length, 3);
    assert.ok(ops.some((o) => o.type === "clip"));
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
    globalThis.createImageBitmap = origCreateImageBitmap;
  }
});

test("Wire Schema Reality Check: TSWP.NumberAttachmentArchive (type 2043) とマスター幾何継承によるスライド番号表示・非表示を検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const iwa = buildIwaBytes(rt, [
    { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2), ref(3), ref(4)] } } }] },
    // スライド 1: 表示 (isSlideNumberVisible: true), type 2043 (stringEquivalent="") を使用
    { id: 2, messages: [{ type: 4, data: { slide: ref(10), isSlideNumberVisible: true } }] },
    // スライド 2: 表示 (isSlideNumberVisible: true), 個別ジオメトリ省略でマスターから継承
    { id: 3, messages: [{ type: 4, data: { slide: ref(11), isSlideNumberVisible: true } }] },
    // スライド 3: 非表示 (isSlideNumberVisible: false)
    { id: 4, messages: [{ type: 4, data: { slide: ref(12), isSlideNumberVisible: false } }] },
    // マスタースライド (type 5) + マスター側 slideNumberPlaceholder
    {
      id: 9,
      messages: [
        {
          type: 5,
          data: {
            slideNumberPlaceholder: ref(50),
            drawablesZOrder: [ref(50)],
          },
        },
      ],
    },
    {
      id: 50,
      messages: [
        {
          type: 7,
          data: {
            kind: 1,
            super: {
              super: {
                super: {
                  geometry: { position: { x: 1840, y: 40 }, size: { width: 48, height: 30 } },
                },
              },
              ownedStorage: ref(150),
            },
          },
        },
      ],
    },
    {
      id: 150,
      messages: [
        {
          type: 2001,
          data: {
            text: ["\uFFFC"],
            tableAttachment: { entries: [{ characterIndex: 0, object: ref(250) }] },
          },
        },
      ],
    },
    {
      id: 250,
      messages: [
        {
          type: 2043,
          data: {
            super: { stringEquivalent: "", kind: 0 },
            numberFormat: 0,
            numberFormatName: "decimal",
          },
        },
      ],
    },
    // スライド 1 本体
    {
      id: 10,
      messages: [
        {
          type: 5,
          data: {
            templateSlide: ref(9),
            slideNumberPlaceholder: ref(20),
            drawablesZOrder: [ref(20)],
          },
        },
      ],
    },
    {
      id: 20,
      messages: [
        {
          type: 7,
          data: {
            kind: 1,
            super: {
              super: {
                super: {
                  geometry: { position: { x: 1820, y: 36 }, size: { width: 60, height: 32 } },
                },
              },
              ownedStorage: ref(120),
            },
          },
        },
      ],
    },
    {
      id: 120,
      messages: [
        {
          type: 2001,
          data: {
            text: ["\uFFFC"],
            tableAttachment: { entries: [{ characterIndex: 0, object: ref(220) }] },
          },
        },
      ],
    },
    {
      id: 220,
      messages: [
        {
          type: 2043,
          data: {
            super: { stringEquivalent: "", kind: 0 },
            numberFormat: 0,
            numberFormatName: "decimal",
          },
        },
      ],
    },
    // スライド 2 本体: 個別スライド番号プレースホルダの geometry を省略 (マスター 50 から継承)
    {
      id: 11,
      messages: [
        {
          type: 5,
          data: {
            templateSlide: ref(9),
            slideNumberPlaceholder: ref(21),
            drawablesZOrder: [ref(21)],
          },
        },
      ],
    },
    {
      id: 21,
      messages: [
        {
          type: 7,
          data: {
            kind: 1,
            super: {
              super: { super: {} },
              ownedStorage: ref(121),
            },
          },
        },
      ],
    },
    {
      id: 121,
      messages: [
        {
          type: 2001,
          data: {
            text: ["\uFFFC"],
            tableAttachment: { entries: [{ characterIndex: 0, object: ref(221) }] },
          },
        },
      ],
    },
    {
      id: 221,
      messages: [
        {
          type: 2043,
          data: {
            super: { stringEquivalent: "", kind: 0 },
            numberFormat: 0,
            numberFormatName: "decimal",
          },
        },
      ],
    },
    // スライド 3 本体: 非表示設定のため出力されないこと
    {
      id: 12,
      messages: [
        {
          type: 5,
          data: {
            templateSlide: ref(9),
            slideNumberPlaceholder: ref(22),
            drawablesZOrder: [ref(22)],
          },
        },
      ],
    },
    {
      id: 22,
      messages: [
        {
          type: 7,
          data: {
            kind: 1,
            super: {
              super: {
                super: {
                  geometry: { position: { x: 1820, y: 36 }, size: { width: 60, height: 32 } },
                },
              },
              ownedStorage: ref(122),
            },
          },
        },
      ],
    },
    {
      id: 122,
      messages: [
        {
          type: 2001,
          data: {
            text: ["\uFFFC"],
            tableAttachment: { entries: [{ characterIndex: 0, object: ref(222) }] },
          },
        },
      ],
    },
    {
      id: 222,
      messages: [
        {
          type: 2043,
          data: {
            super: { stringEquivalent: "", kind: 0 },
            numberFormat: 0,
            numberFormatName: "decimal",
          },
        },
      ],
    },
  ]);

  const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
  const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
  assert.equal(doc.scenes.length, 3);

  const s1Num = doc.scenes[0].items.find((i) => i.kind === "text" && i.plainText === "1");
  assert.ok(s1Num, "スライド 1 のスライド番号 '1' が抽出されること");
  assert.equal(s1Num.x, 1820);
  assert.equal(s1Num.y, 36);

  const s2Num = doc.scenes[1].items.find((i) => i.kind === "text" && i.plainText === "2");
  assert.ok(s2Num, "スライド 2 のスライド番号 '2' が抽出されること");
  assert.equal(s2Num.x, 1840);
  assert.equal(s2Num.y, 40);

  assert.equal(
    doc.scenes[2].items.some((i) => i.kind === "text" && i.plainText === "3"),
    false,
    "isSlideNumberVisible: false のスライド 3 にはスライド番号を出力しないこと",
  );
});

test("Spec P1: CalloutPathSource・EditableBezierPathSource・PointPath矢印(0,1,10)の実バイナリ描画を検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      {
        id: 3,
        messages: [
          {
            type: 5,
            data: { drawablesZOrder: [ref(10), ref(11), ref(12), ref(13), ref(14)] },
          },
        ],
      },
      {
        id: 50,
        messages: [
          {
            type: 3015,
            data: {
              shapeProperties: {
                fill: { color: { r: 0.9, g: 0.95, b: 1, a: 1 } },
                stroke: { color: { r: 0.1, g: 0.2, b: 0.4, a: 1 }, width: 2, pattern: { type: 1 } },
              },
            },
          },
        ],
      },
      {
        id: 10,
        messages: [
          {
            type: 3004,
            data: {
              super: {
                geometry: { position: { x: 40, y: 40 }, size: { width: 200, height: 100 } },
              },
              style: ref(50),
              pathsource: {
                calloutPathSource: {
                  naturalSize: { width: 200, height: 100 },
                  tailPosition: { x: 60, y: 130 },
                  tailSize: 28,
                  cornerRadius: 14,
                },
              },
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
                geometry: { position: { x: 300, y: 40 }, size: { width: 160, height: 120 } },
              },
              style: ref(50),
              pathsource: {
                editableBezierPathSource: {
                  naturalSize: { width: 100, height: 100 },
                  subpaths: [
                    {
                      closed: true,
                      nodes: [
                        {
                          nodePoint: { x: 0, y: 0 },
                          inControlPoint: { x: 0, y: 0 },
                          outControlPoint: { x: 50, y: 0 },
                          type: 2,
                        },
                        {
                          nodePoint: { x: 100, y: 50 },
                          inControlPoint: { x: 100, y: 10 },
                          outControlPoint: { x: 100, y: 50 },
                          type: 1,
                        },
                        {
                          nodePoint: { x: 0, y: 100 },
                          inControlPoint: { x: 0, y: 100 },
                          outControlPoint: { x: 0, y: 100 },
                          type: 1,
                        },
                      ],
                    },
                  ],
                },
              },
            },
          },
        ],
      },
      {
        id: 12,
        messages: [
          {
            type: 3004,
            data: {
              super: {
                geometry: { position: { x: 40, y: 240 }, size: { width: 140, height: 60 } },
              },
              style: ref(50),
              pathsource: { pointPathSource: { type: 0, naturalSize: { width: 140, height: 60 } } },
            },
          },
        ],
      },
      {
        id: 13,
        messages: [
          {
            type: 3004,
            data: {
              super: {
                geometry: { position: { x: 220, y: 240 }, size: { width: 140, height: 60 } },
              },
              style: ref(50),
              pathsource: { pointPathSource: { type: 1, naturalSize: { width: 140, height: 60 } } },
            },
          },
        ],
      },
      {
        id: 14,
        messages: [
          {
            type: 3004,
            data: {
              super: {
                geometry: { position: { x: 400, y: 240 }, size: { width: 140, height: 60 } },
              },
              style: ref(50),
              pathsource: {
                pointPathSource: { type: 10, naturalSize: { width: 140, height: 60 } },
              },
            },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
    const res = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(res.ok, true);
    verifyPdfStructure(res.pdfBytes);
    // Callout の角丸 (quadraticCurveTo) と尻尾座標 (100, 170) への lineTo
    assert.ok(ops.some((o) => o.type === "quadraticCurveTo"));
    assert.ok(ops.some((o) => o.type === "lineTo" && o.x === 100 && o.y === 170));
    // EditableBezier の bezierCurveTo
    assert.ok(ops.some((o) => o.type === "bezierCurveTo"));
    // 全 5 図形が fill されている
    assert.equal(ops.filter((o) => o.type === "fill").length, 5);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Spec P1/P2: TST可変列幅/行高さ(6006)・結合セル(6144)・RichTextセル(6218)・上付き/下付き・Capitalization・装飾色を検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const row0 = encodeTstTileRowCells([{ kind: "richText", richTextId: 10 }, null]);
    const row1 = encodeTstTileRowCells([
      { kind: "string", stringId: 1 },
      { kind: "number", value: 99 },
    ]);

    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(30), ref(40)] } }] },
      {
        id: 30,
        messages: [
          {
            type: 6000,
            data: {
              super: {
                geometry: { position: { x: 60, y: 60 }, size: { width: 400, height: 120 } },
              },
              tableModel: ref(31),
            },
          },
        ],
      },
      {
        id: 31,
        messages: [
          {
            type: 6001,
            data: {
              numberOfRows: 2,
              numberOfColumns: 2,
              numberOfHeaderRows: 1,
              baseDataStore: {
                columnHeaders: ref(34),
                rowHeaders: { bucketHashFunction: 0, buckets: [ref(35)] },
                stringTable: ref(32),
                richTextTable: ref(36),
                mergeRegionMap: ref(38),
                tiles: { tileSize: 256, tiles: [{ tileid: 0, tile: ref(33) }] },
              },
            },
          },
        ],
      },
      {
        id: 32,
        messages: [
          {
            type: 6005,
            data: {
              listType: 1,
              nextListID: 2,
              entries: [{ key: 1, refcount: 1, string: "セルB" }],
            },
          },
        ],
      },
      {
        id: 33,
        messages: [
          {
            type: 6002,
            data: {
              rowInfos: [
                {
                  tileRowIndex: 0,
                  cellCount: 2,
                  storageVersion: 5,
                  cellStorageBuffer: row0.cellStorageBuffer,
                  cellOffsets: row0.cellOffsets,
                },
                {
                  tileRowIndex: 1,
                  cellCount: 2,
                  storageVersion: 5,
                  cellStorageBuffer: row1.cellStorageBuffer,
                  cellOffsets: row1.cellOffsets,
                },
              ],
            },
          },
        ],
      },
      {
        id: 34,
        messages: [
          {
            type: 6006,
            data: {
              headers: [
                { index: 0, size: 120 },
                { index: 1, size: 280 },
              ],
            },
          },
        ],
      },
      {
        id: 35,
        messages: [
          {
            type: 6006,
            data: {
              headers: [
                { index: 0, size: 40 },
                { index: 1, size: 80 },
              ],
            },
          },
        ],
      },
      {
        id: 36,
        messages: [
          {
            type: 6005,
            data: {
              listType: 1,
              nextListID: 11,
              entries: [{ key: 10, refcount: 1, richTextPayload: ref(37) }],
            },
          },
        ],
      },
      { id: 37, messages: [{ type: 6218, data: { storage: ref(39) } }] },
      { id: 39, messages: [{ type: 2001, data: { text: ["結合見出し"] } }] },
      {
        id: 38,
        messages: [
          {
            type: 6144,
            data: {
              cellRange: [
                {
                  origin: { expandedCoord: { column: 0, row: 0 } },
                  size: { numColumns: 2, numRows: 1 },
                },
              ],
            },
          },
        ],
      },
      // TSWP superscript + capitalization + underlineColor / strikethruColor
      {
        id: 40,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 60, y: 260 }, size: { width: 500, height: 100 } },
                },
              },
              ownedStorage: ref(41),
              isTextBox: true,
            },
          },
        ],
      },
      {
        id: 41,
        messages: [
          {
            type: 2001,
            data: {
              text: ["x2 hello world"],
              tableCharStyle: {
                entries: [
                  { characterIndex: 0, object: ref(42) },
                  { characterIndex: 1, object: ref(43) },
                  { characterIndex: 2, object: ref(44) },
                ],
              },
            },
          },
        ],
      },
      {
        id: 42,
        messages: [
          {
            type: 2021,
            data: { charProperties: { fontSize: 32 } },
          },
        ],
      },
      {
        id: 43,
        messages: [
          {
            type: 2021,
            data: {
              charProperties: {
                fontSize: 32,
                superscript: 1,
                underline: 1,
                underlineColor: { r: 0, g: 0.8, b: 0, a: 1 },
              },
            },
          },
        ],
      },
      {
        id: 44,
        messages: [
          {
            type: 2021,
            data: {
              charProperties: {
                fontSize: 32,
                capitalization: 1,
                strikethru: 1,
                strikethruColor: { r: 0.9, g: 0.1, b: 0.1, a: 1 },
              },
            },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    const tbl = doc.scenes[0].items.find((i) => i.kind === "table");
    assert.ok(tbl);
    assert.deepEqual(tbl.columnWidths, [120, 280]);
    assert.deepEqual(tbl.rowHeights, [40, 80]);
    assert.deepEqual(tbl.merges, [{ row: 0, col: 0, rowSpan: 1, colSpan: 2 }]);
    assert.deepEqual(tbl.rows, [
      ["結合見出し", ""],
      ["セルB", "99"],
    ]);

    const txt = requireItem(doc.scenes[0].items, "text", (i) => i.id === "text-40");
    assert.equal(txt.paragraphs[0].runs[1].superscript, 1);
    assert.equal(txt.paragraphs[0].runs[1].underlineColor, "rgba(0, 204, 0, 1)");
    assert.equal(txt.paragraphs[0].runs[2].text, " HELLO WORLD");
    assert.equal(txt.paragraphs[0].runs[2].strikethruColor, "rgba(229, 26, 26, 1)");

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);
    // 結合セル (0,0)-(0,1) が幅 400, 高さ 40 で描かれ、被結合セル (0,1) は重複描画されない
    assert.ok(
      ops.some(
        (o) => o.type === "strokeRect" && o.x === 60 && o.y === 60 && o.w === 400 && o.h === 40,
      ),
    );
    assert.ok(
      ops.some(
        (o) => o.type === "strokeRect" && o.x === 60 && o.y === 100 && o.w === 120 && o.h === 80,
      ),
    );
    assert.ok(
      ops.some(
        (o) => o.type === "strokeRect" && o.x === 180 && o.y === 100 && o.w === 280 && o.h === 80,
      ),
    );

    // 上付き文字 "2" のベースライン Y は基準文字 "x" より上側
    const xOp = ops.find((o) => o.type === "fillText" && o.text === "x");
    const supOp = ops.find((o) => o.type === "fillText" && o.text === "2");
    assert.ok(xOp && supOp);
    assert.ok(supOp.y < xOp.y);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Spec Wave 2a: Notes(15)・Mask(3006)非矩形クリップ・ベジェ接続線(3009)・Pie/Donut/StackedBar/Areaグラフを検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;
  globalThis.createImageBitmap = () => Promise.resolve({ width: 100, height: 100, close() {} });

  try {
    const pieBin = encodeChartDrawableBinary(rt, {
      chartType: 5,
      categories: ["Q1", "Q2"],
      series: [{ name: "Sales", values: [30, 70] }],
      drawableData: {
        super: { geometry: { position: { x: 40, y: 300 }, size: { width: 220, height: 180 } } },
      },
    });
    const donutBin = encodeChartDrawableBinary(rt, {
      chartType: 25,
      categories: ["A", "B"],
      series: [{ name: "Share", values: [40, 60] }],
      drawableData: {
        super: { geometry: { position: { x: 280, y: 300 }, size: { width: 220, height: 180 } } },
      },
    });
    const stackedBin = encodeChartDrawableBinary(rt, {
      chartType: 6,
      categories: ["X", "Y"],
      series: [
        { name: "S1", values: [10, 20] },
        { name: "S2", values: [15, 25] },
      ],
      drawableData: {
        super: { geometry: { position: { x: 520, y: 300 }, size: { width: 220, height: 180 } } },
      },
    });
    const areaBin = encodeChartDrawableBinary(rt, {
      chartType: 4,
      categories: ["Jan", "Feb", "Mar"],
      series: [{ name: "Trend", values: [10, 40, 25] }],
      drawableData: {
        super: { geometry: { position: { x: 760, y: 300 }, size: { width: 220, height: 180 } } },
      },
    });

    const iwa = buildIwaBytes(rt, [
      {
        id: 1,
        messages: [
          {
            type: 2,
            data: { size: { width: 1280, height: 720 }, slideTree: { slides: [ref(2)] } },
          },
        ],
      },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      {
        id: 3,
        messages: [
          {
            type: 5,
            data: {
              drawablesZOrder: [ref(10), ref(20), ref(22), ref(30), ref(31), ref(32), ref(33)],
              note: ref(40),
            },
          },
        ],
      },
      {
        id: 10,
        messages: [
          {
            type: 3005,
            data: {
              super: {
                geometry: { position: { x: 40, y: 40 }, size: { width: 200, height: 160 } },
              },
              mask: ref(11),
              data: ref(900),
            },
          },
        ],
      },
      {
        id: 11,
        messages: [
          {
            type: 3006,
            data: {
              super: { geometry: { position: { x: 0, y: 0 }, size: { width: 200, height: 160 } } },
              pathsource: {
                editableBezierPathSource: {
                  naturalSize: { width: 200, height: 160 },
                  subpaths: [
                    {
                      closed: true,
                      nodes: [
                        {
                          nodePoint: { x: 100, y: 0 },
                          inControlPoint: { x: 100, y: 0 },
                          outControlPoint: { x: 100, y: 0 },
                          type: 1,
                        },
                        {
                          nodePoint: { x: 200, y: 80 },
                          inControlPoint: { x: 200, y: 80 },
                          outControlPoint: { x: 200, y: 80 },
                          type: 1,
                        },
                        {
                          nodePoint: { x: 100, y: 160 },
                          inControlPoint: { x: 100, y: 160 },
                          outControlPoint: { x: 100, y: 160 },
                          type: 1,
                        },
                        {
                          nodePoint: { x: 0, y: 80 },
                          inControlPoint: { x: 0, y: 80 },
                          outControlPoint: { x: 0, y: 80 },
                          type: 1,
                        },
                      ],
                    },
                  ],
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
            type: 3009,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 280, y: 40 }, size: { width: 220, height: 120 } },
                },
                style: ref(21),
                pathsource: {
                  connectionLinePathSource: {
                    super: {
                      naturalSize: { width: 220, height: 120 },
                      path: {
                        elements: [
                          { type: 1, points: [{ x: 0, y: 0 }] },
                          {
                            type: 4,
                            points: [
                              { x: 80, y: 100 },
                              { x: 140, y: 20 },
                              { x: 220, y: 120 },
                            ],
                          },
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
        id: 21,
        messages: [
          {
            type: 3015,
            data: {
              shapeProperties: {
                stroke: { color: { r: 0.1, g: 0.2, b: 0.8, a: 1 }, width: 3 },
              },
            },
          },
        ],
      },
      {
        // 2次ベジェ (quadCurveTo) の接続線: 直線化されず曲線サンプリングされること
        id: 22,
        messages: [
          {
            type: 3009,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 40, y: 600 }, size: { width: 200, height: 100 } },
                },
                style: ref(21),
                pathsource: {
                  connectionLinePathSource: {
                    super: {
                      naturalSize: { width: 200, height: 100 },
                      path: {
                        elements: [
                          { type: 1, points: [{ x: 0, y: 50 }] },
                          {
                            type: 3,
                            points: [
                              { x: 100, y: -50 },
                              { x: 200, y: 50 },
                            ],
                          },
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
      { id: 30, messages: [{ type: 5021, binary: pieBin }] },
      { id: 31, messages: [{ type: 5021, binary: donutBin }] },
      { id: 32, messages: [{ type: 5021, binary: stackedBin }] },
      { id: 33, messages: [{ type: 5021, binary: areaBin }] },
      { id: 40, messages: [{ type: 15, data: { containedStorage: ref(41) } }] },
      { id: 41, messages: [{ type: 2001, data: { text: ["スピーカーノート検証本文"] } }] },
    ]);

    const keyBytes = await buildKeyContainer(rt, {
      iwaFiles: { "Index/Slide.iwa": iwa },
      extraFiles: { "Data/photo-900.png": makeMinimalPngBytes() },
    });

    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    assert.deepEqual(doc.scenes[0].notes, ["スピーカーノート検証本文"]);

    const imgItem = doc.scenes[0].items.find((i) => i.kind === "image");
    assert.ok((imgItem?.maskPath?.elements?.length ?? 0) >= 4);

    const connItem = doc.scenes[0].items.find((i) => i.kind === "connection");
    assert.ok((connItem?.pathInfo?.elements?.length ?? 0) >= 2);

    // 2次ベジェ (type 3) 接続線も抽出されること
    const connItems = doc.scenes[0].items.filter((i) => i.kind === "connection");
    assert.equal(connItems.length, 2);
    const connQuad = connItems.find((c) =>
      c.pathInfo?.elements?.some((el) => Number(el.type) === 3),
    );
    assert.ok(connQuad);

    const chartTypes = doc.scenes[0].items
      .filter((i) => i.kind === "chart")
      .map((c) => c.chart.type);
    assert.deepEqual(chartTypes, ["pie", "donut", "stackedBar", "area"]);

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);

    // Mask clip + pie/donut arc + stackedBar fillRect + area fill
    assert.ok(ops.some((o) => o.type === "clip"));
    assert.ok(ops.some((o) => o.type === "drawImage"));
    assert.ok(ops.some((o) => o.type === "arc"));
    assert.ok(ops.some((o) => o.type === "fillRect" && o.fillStyle === "#0b9fe8"));

    // id 22 の 2次ベジェ (type 3) 接続線は直線化されず曲線サンプリングのポリラインで描画されること
    // (始点 (40,650) -> 終点 (240,650)、弧の頂点は弦 y=650 から 50px 上の (140,600))
    const quadLineTos = ops.filter(
      (o) => o.type === "lineTo" && o.x >= 40 && o.x <= 240 && o.y >= 590 && o.y <= 660,
    );
    assert.ok(quadLineTos.length >= 40, `quadLineTos=${quadLineTos.length}`);
    assert.ok(
      quadLineTos.some((o) => o.y < 630),
      "quad curve deviates from chord y=650",
    );
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
    globalThis.createImageBitmap = originalCreateImageBitmap;
  }
});

test("Spec Wave 2b: TSWP Highlight(2013)・Attachment(2008/2043)・DateSmartField(2034)・階層番号リスト・テキストShadow/Stroke・shrinkToFitを検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(10), ref(50)] } }] },
      {
        id: 10,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 40, y: 40 }, size: { width: 500, height: 200 } },
                },
              },
              ownedStorage: ref(11),
              isTextBox: true,
            },
          },
        ],
      },
      {
        id: 11,
        messages: [
          {
            type: 2001,
            data: {
              text: ["注目\n項目A\n子項目 \uFFFC \uFFFC \uFFFC"],
              tableParaStyle: { entries: [{ characterIndex: 0, object: ref(20) }] },
              tableCharStyle: { entries: [{ characterIndex: 0, object: ref(30) }] },
              tableListStyle: {
                entries: [{ characterIndex: 0 }, { characterIndex: 3, object: ref(40) }],
              },
              tableParaData: {
                entries: [
                  { characterIndex: 0, first: 0 },
                  { characterIndex: 3, first: 0 },
                  { characterIndex: 7, first: 1 },
                ],
              },
              tableHighlight: {
                entries: [{ characterIndex: 0, object: ref(60) }, { characterIndex: 2 }],
              },
              tableAttachment: {
                entries: [
                  { characterIndex: 11, object: ref(61) },
                  { characterIndex: 13, object: ref(62) },
                ],
              },
              tableSmartfield: {
                entries: [{ characterIndex: 15, object: ref(63) }],
              },
            },
          },
        ],
      },
      {
        id: 20,
        messages: [
          {
            type: 2022,
            data: {
              paraProperties: {
                fill: { r: 0.9, g: 0.95, b: 1, a: 1 },
              },
            },
          },
        ],
      },
      {
        id: 30,
        messages: [
          {
            type: 2021,
            data: {
              charProperties: {
                fontSize: 28,
                fontColor: { r: 0.1, g: 0.1, b: 0.1, a: 1 },
                tsdStroke: { color: { r: 1, g: 0, b: 0, a: 1 }, width: 2 },
                shadow: {
                  isEnabled: true,
                  offset: 4,
                  radius: 6,
                  angle: 0,
                  opacity: 0.5,
                  color: { r: 0, g: 0, b: 0, a: 1 },
                },
              },
            },
          },
        ],
      },
      {
        id: 40,
        messages: [
          {
            type: 2023,
            data: {
              labelTypes: [3, 3],
              numberTypes: [0, 0],
              tieredNumbers: [true, true],
              fontColor: { r: 0, g: 0.5, b: 0.2, a: 1 },
              fontName: "Courier",
            },
          },
        ],
      },
      {
        id: 50,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 40, y: 260 }, size: { width: 120, height: 42 } },
                },
              },
              ownedStorage: ref(51),
              isTextBox: true,
            },
          },
        ],
      },
      {
        id: 51,
        messages: [
          {
            type: 2001,
            data: {
              text: ["非常に長いテキストを狭い枠に収めて自動縮小させるテスト文字列"],
              tableParaStyle: { entries: [{ characterIndex: 0, object: ref(20) }] },
              tableCharStyle: { entries: [{ characterIndex: 0, object: ref(30) }] },
              tableLayoutStyle: { entries: [{ characterIndex: 0, object: ref(52) }] },
            },
          },
        ],
      },
      {
        id: 52,
        messages: [
          {
            type: 2024,
            data: {
              columnProperties: {
                shrinkToFit: true,
                margins: { left: 4, top: 4, right: 4, bottom: 4 },
              },
            },
          },
        ],
      },
      { id: 60, messages: [{ type: 2013, data: {} }] },
      { id: 61, messages: [{ type: 2008, data: { customMarkString: "†1" } }] },
      { id: 62, messages: [{ type: 2043, data: { stringValue: "42" } }] },
      { id: 63, messages: [{ type: 2034, data: { date: { seconds: 0 } } }] },
    ]);

    const keyBytes = await buildKeyContainer(rt, {
      iwaFiles: { "Index/Slide.iwa": iwa },
    });

    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    const txt = requireItem(doc.scenes[0].items, "text", (i) => i.id === "text-10");
    assert.ok(txt);
    assert.equal(txt.paragraphs[0].paraFillColor, "rgba(229, 242, 255, 1)");
    assert.equal(txt.paragraphs[0].runs[0].backgroundColor, "rgba(255, 243, 161, 0.75)");
    assert.deepEqual(txt.paragraphs[0].runs[0].textStroke, {
      color: "rgba(255, 0, 0, 1)",
      width: 2,
    });
    assert.ok(txt.paragraphs[0].runs[0].textShadow);
    assert.equal(txt.paragraphs[1].listMarker, "1. ");
    assert.equal(txt.paragraphs[1].listMarkerColor, "rgba(0, 128, 51, 1)");
    assert.equal(txt.paragraphs[1].listMarkerFontName, "Courier");
    assert.equal(txt.paragraphs[2].listMarker, "1.1. ");
    assert.ok(txt.plainText?.includes("†1"));
    assert.ok(txt.plainText?.includes("42"));
    assert.ok(txt.plainText?.includes("2001-01-01"));

    const shrinkTxt = requireItem(doc.scenes[0].items, "text", (i) => i.id === "text-50");
    assert.equal(shrinkTxt.shrinkToFit, true);

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);

    assert.ok(ops.some((o) => o.type === "strokeText" && o.strokeStyle === "rgba(255, 0, 0, 1)"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "1.1. "));
    assert.ok(ops.some((o) => o.type === "fillText" && o.shadowBlur > 0));
    const shrunkOp = ops.find((o) => o.type === "fillText" && o.text.includes("非常に"));
    assert.ok(shrunkOp);
    const fsMatch = shrunkOp.font.match(/(\d+(?:\.\d+)?)px/);
    assert.ok(fsMatch && Number(fsMatch[1]) < 28);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Spec Wave 2d: 実スキーマ DateTimeSmartField(2034) の ICU format/localeIdentifier/dateStyle・Hyperlink(2032) 表示テキスト優先・Placeholder(2031) を検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  // 2024-03-05 13:04:05 UTC (火曜日) の Apple epoch 秒
  const SEC = (Date.UTC(2024, 2, 5, 13, 4, 5) - Date.UTC(2001, 0, 1)) / 1000;

  const boxEntry = (id: number, storageId: number): IwaObjectSpec => ({
    id,
    messages: [
      {
        type: 2011,
        data: {
          super: {
            super: {
              geometry: { position: { x: 40, y: 40 }, size: { width: 500, height: 40 } },
            },
          },
          ownedStorage: ref(storageId),
          isTextBox: true,
        },
      },
    ],
  });
  const storageEntry = (id: number, text: string, fieldId: number): IwaObjectSpec => ({
    id,
    messages: [
      {
        type: 2001,
        data: {
          text: [text],
          tableSmartfield: { entries: [{ characterIndex: 0, object: ref(fieldId) }] },
        },
      },
    ],
  });

  try {
    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      {
        id: 3,
        messages: [
          {
            type: 5,
            data: {
              drawablesZOrder: [
                ref(10),
                ref(11),
                ref(12),
                ref(13),
                ref(14),
                ref(15),
                ref(16),
                ref(17),
              ],
            },
          },
        ],
      },
      boxEntry(10, 110),
      storageEntry(110, "\uFFFC", 200),
      // 2034: format "yyyy/MM/dd" (ICU) + localeIdentifier
      {
        id: 200,
        messages: [
          {
            type: 2034,
            data: { format: "yyyy/MM/dd", localeIdentifier: "en_US", date: { seconds: SEC } },
          },
        ],
      },
      boxEntry(11, 111),
      storageEntry(111, "\uFFFC", 201),
      // 2034: format "M月d日" + ja_JP (CJK リテラル混在パターン)
      {
        id: 201,
        messages: [
          {
            type: 2034,
            data: { format: "M月d日", localeIdentifier: "ja_JP", date: { seconds: SEC } },
          },
        ],
      },
      boxEntry(12, 112),
      storageEntry(112, "\uFFFC", 202),
      // 2034: 時刻フォーマット "EEEE, MMMM d, y h:mm:ss a" (en_US)
      {
        id: 202,
        messages: [
          {
            type: 2034,
            data: {
              format: "EEEE, MMMM d, y h:mm:ss a",
              localeIdentifier: "en_US",
              date: { seconds: SEC },
            },
          },
        ],
      },
      boxEntry(13, 113),
      storageEntry(113, "\uFFFC", 203),
      // 2034: format 無し + dateStyle=3 (long) / timeStyle=1 (short) のみ
      {
        id: 203,
        messages: [
          {
            type: 2034,
            data: { localeIdentifier: "en_US", dateStyle: 3, timeStyle: 1, date: { seconds: SEC } },
          },
        ],
      },
      boxEntry(14, 114),
      storageEntry(114, "\uFFFC", 204),
      // 2034: 引用リテラル "yyyy'年'M'月'd'日'" + ja_JP
      {
        id: 204,
        messages: [
          {
            type: 2034,
            data: {
              format: "yyyy'年'M'月'd'日'",
              localeIdentifier: "ja_JP",
              date: { seconds: SEC },
            },
          },
        ],
      },
      boxEntry(15, 115),
      storageEntry(115, "製品サイトへ", 205),
      // 2032 HyperlinkFieldArchive: ストレージの実表示テキストを urlRef で上書きしない
      { id: 205, messages: [{ type: 2032, data: { urlRef: "https://example.com/" } }] },
      boxEntry(16, 116),
      storageEntry(116, "\uFFFC", 206),
      // 2032: \uFFFC のみの場合は urlRef をフォールバック表示 (スライド番号で上書きされない)
      { id: 206, messages: [{ type: 2032, data: { urlRef: "https://example.com/x" } }] },
      boxEntry(17, 117),
      storageEntry(117, "\uFFFC", 207),
      // 2031 PlaceholderSmartFieldArchive: scriptTag/localizable のみ (\uFFFC のみでは空)
      { id: 207, messages: [{ type: 2031, data: { scriptTag: "title", localizable: true } }] },
    ]);

    const keyBytes = await buildKeyContainer(rt, {
      iwaFiles: { "Index/Slide.iwa": iwa },
    });

    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    const items = doc.scenes[0].items;
    const plain = (id: number) =>
      items.find(
        (i): i is Extract<typeof i, { kind: "text" }> => i.kind === "text" && i.id === `text-${id}`,
      )?.plainText;

    assert.equal(plain(10), "2024/03/05");
    assert.equal(plain(11), "3月5日");
    assert.equal(plain(12), "Tuesday, March 5, 2024 1:04:05 PM");
    assert.equal(plain(13), "March 5, 2024, 1:04 PM");
    assert.equal(plain(14), "2024年3月5日");
    assert.equal(plain(15), "製品サイトへ");
    assert.equal(plain(16), "https://example.com/x");
    assert.equal(
      items.find((i) => i.id === "text-17"),
      undefined,
    );

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);

    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "2024/03/05"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "3月5日"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "製品サイトへ"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "https://example.com/x"));
    assert.ok(!ops.some((o) => o.type === "fillText" && o.text === "https://example.com/"));
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Spec Wave 2c: TST 非表示行/列フィルタ・Merge再マップ・CellStyle(6004)・Dateセル(l=5)を検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    // 3行x3列: 行1(隠す), 列1(隠す)。結合 (0,0)-(0,2) は可視後 (0,0) colSpan=2 になる
    const row0 = encodeTstTileRowCells([{ kind: "string", stringId: 1 }, null, null]);
    const row1 = encodeTstTileRowCells([
      { kind: "string", stringId: 2 },
      { kind: "string", stringId: 2 },
      { kind: "string", stringId: 2 },
    ]);
    const row2 = encodeTstTileRowCells([
      { kind: "date", seconds: 86400 },
      { kind: "string", stringId: 2 },
      { kind: "number", value: 77 },
    ]);

    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(30)] } }] },
      {
        id: 30,
        messages: [
          {
            type: 6000,
            data: {
              super: {
                geometry: { position: { x: 50, y: 50 }, size: { width: 320, height: 120 } },
              },
              tableModel: ref(31),
            },
          },
        ],
      },
      {
        id: 31,
        messages: [
          {
            type: 6001,
            data: {
              numberOfRows: 3,
              numberOfColumns: 3,
              numberOfHeaderRows: 1,
              headerRowStyle: ref(40),
              headerRowTextStyle: ref(41),
              baseDataStore: {
                columnHeaders: ref(34),
                rowHeaders: { bucketHashFunction: 0, buckets: [ref(35)] },
                stringTable: ref(32),
                mergeRegionMap: ref(36),
                tiles: { tileSize: 256, tiles: [{ tileid: 0, tile: ref(33) }] },
              },
            },
          },
        ],
      },
      {
        id: 32,
        messages: [
          {
            type: 6005,
            data: {
              listType: 1,
              nextListID: 3,
              entries: [
                { key: 1, refcount: 1, string: "表示ヘッダ" },
                { key: 2, refcount: 1, string: "非表示セル" },
              ],
            },
          },
        ],
      },
      {
        id: 33,
        messages: [
          {
            type: 6002,
            data: {
              rowInfos: [
                {
                  tileRowIndex: 0,
                  cellCount: 3,
                  storageVersion: 5,
                  cellStorageBuffer: row0.cellStorageBuffer,
                  cellOffsets: row0.cellOffsets,
                },
                {
                  tileRowIndex: 1,
                  cellCount: 3,
                  storageVersion: 5,
                  cellStorageBuffer: row1.cellStorageBuffer,
                  cellOffsets: row1.cellOffsets,
                },
                {
                  tileRowIndex: 2,
                  cellCount: 3,
                  storageVersion: 5,
                  cellStorageBuffer: row2.cellStorageBuffer,
                  cellOffsets: row2.cellOffsets,
                },
              ],
            },
          },
        ],
      },
      {
        id: 34,
        messages: [
          {
            type: 6006,
            data: {
              headers: [
                { index: 0, size: 140 },
                { index: 1, size: 100, hidingState: 1 },
                { index: 2, size: 180 },
              ],
            },
          },
        ],
      },
      {
        id: 35,
        messages: [
          {
            type: 6006,
            data: {
              headers: [
                { index: 0, size: 44 },
                { index: 1, size: 30, hidingState: 2 },
                { index: 2, size: 76 },
              ],
            },
          },
        ],
      },
      {
        id: 36,
        messages: [
          {
            type: 6144,
            data: {
              cellRange: [
                {
                  origin: { expandedCoord: { column: 0, row: 0 } },
                  size: { numColumns: 3, numRows: 1 },
                },
              ],
            },
          },
        ],
      },
      {
        id: 40,
        messages: [
          {
            type: 6004,
            data: {
              cellProperties: {
                cellFill: { color: { r: 0.2, g: 0.4, b: 0.8, a: 1 } },
                verticalAlignment: 1,
                topStroke: { color: { r: 0.9, g: 0.1, b: 0.1, a: 1 }, width: 2 },
              },
            },
          },
        ],
      },
      {
        id: 41,
        messages: [
          {
            type: 2022,
            data: {
              charProperties: {
                fontSize: 18,
                bold: true,
                fontColor: { r: 1, g: 1, b: 1, a: 1 },
              },
              paraProperties: { alignment: 2 },
            },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, {
      iwaFiles: { "Index/Slide.iwa": iwa },
    });

    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    const tbl = doc.scenes[0].items.find((i) => i.kind === "table");
    assert.ok(tbl);
    assert.deepEqual(tbl.columnWidths, [140, 180]);
    assert.deepEqual(tbl.rowHeights, [44, 76]);
    assert.deepEqual(tbl.merges, [{ row: 0, col: 0, rowSpan: 1, colSpan: 2 }]);
    assert.deepEqual(tbl.rows, [
      ["表示ヘッダ", ""],
      ["2001-01-02", "77"],
    ]);
    const cs00 = requireValue(tbl.cellStyles?.[0]?.[0], "tbl.cellStyles[0][0]");
    assert.equal(cs00.fillColor, "rgba(51, 102, 204, 1)");
    assert.equal(cs00.color, "rgba(255, 255, 255, 1)");
    assert.equal(cs00.align, "center");
    assert.equal(cs00.verticalAlign, "middle");

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);
    assert.ok(ops.some((o) => o.type === "fillRect" && o.fillStyle === "rgba(51, 102, 204, 1)"));
    // セル幅 (140px) に対して 28px フォントの "2001-01-02" (140px) は収まらないため
    // 従来の横圧縮ではなく自動折り返しされ、分割フラグメントとして描画される
    const dateFragments = ops
      .filter((o) => o.type === "fillText" && o.x < 190 && /^[0-9-]+$/.test(o.text))
      .map((o) => o.text);
    assert.equal(dateFragments.join(""), "2001-01-02");
    assert.ok(!ops.some((o) => o.type === "fillText" && o.text === "非表示セル"));
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Wire Spec: TransformGradient/SmartStroke/Reflection の実バイナリ抽出と放射座標・ブラシdash・反射描画を検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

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
      { id: 2, messages: [{ type: 4, data: { slide: ref(3), isHidden: false } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(20), ref(21)] } }] },
      {
        id: 20,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 100, y: 100 }, size: { width: 200, height: 100 } },
                },
                style: ref(301),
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
      {
        // 直線 (高さ0) にも smartStroke のブラシ dash が適用される
        id: 21,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 100, y: 400 }, size: { width: 300, height: 0 } },
                },
                style: ref(302),
              },
            },
          },
        ],
      },
      {
        // 2025: TSD 系プロパティは super.shapeProperties (実スキーマの配置)
        id: 301,
        messages: [
          {
            type: 2025,
            data: {
              super: {
                shapeProperties: {
                  fill: {
                    gradient: {
                      type: 1, // Radial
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
      {
        id: 302,
        messages: [
          {
            type: 3015,
            data: {
              shapeProperties: {
                stroke: {
                  color: { r: 0.1, g: 0.1, b: 0.1, a: 1 },
                  width: 6,
                  smartStroke: { strokeName: "Chalk2", randomSeed: 7 },
                },
              },
            },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Index/Document.iwa": iwa } });
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    assert.equal(doc.scenes.length, 1);
    const items = doc.scenes[0].items;

    const shape = requireItem(items, "shape", (i) => i.id === "20");
    const g = requireValue(shape.shapeStyle.fillGradient, "fillGradient");
    assert.equal(g.type, "radial");
    assert.deepEqual(g.start, { x: 25, y: 25 });
    assert.deepEqual(g.end, { x: 75, y: 75 });
    assert.deepEqual(g.baseNaturalSize, { width: 100, height: 100 });
    assert.equal(g.opacity, 0.5);
    assert.equal(g.stops.length, 2);
    assert.deepEqual(shape.shapeStyle.smartStroke, {
      strokeName: "Chalk2",
      randomSeed: 42,
      patternOffsetDistance: 3.5,
    });
    assert.deepEqual(shape.shapeStyle.reflection, { opacity: 0.5, transparency: 0.5 });

    const line = requireItem(items, "shape", (i) => i.id === "21");
    assert.equal(line.shapeStyle.smartStroke?.strokeName, "Chalk2");
    assert.equal(line.shapeStyle.smartStroke?.randomSeed, 7);
    assert.equal(line.shapeStyle.reflection, null);

    const res = await CanvasRenderer.renderDocumentToPdf(doc, { keyBytes });
    assert.equal(res.ok, true);
    verifyPdfStructure(res.pdfBytes);

    // 放射グラデーション: start (25,25) は中心 (150,125)、end (75,75)->(250,175) は
    // 外円周上の一点なので r1=hypot(100,50)。Canvas2D の外円中心 (x1,y1) は (x0,y0) と同じ
    const radialOp = ops.find((o) => o.type === "createRadialGradient");
    assert.ok(radialOp);
    assert.equal(radialOp.x0, 150);
    assert.equal(radialOp.y0, 125);
    assert.equal(radialOp.r0, 0);
    assert.equal(radialOp.x1, 150);
    assert.equal(radialOp.y1, 125);
    assert.ok(Math.abs(radialOp.r1 - Math.hypot(100, 50)) < 1e-9);

    // smartStroke: 形状（＋反射スライス）・直線の両方で有効なストロークが描画され、異なる種別でも非例外・決定的であること
    const strokes = ops.filter((o) => o.type === "stroke");
    assert.ok(strokes.length >= 2, "形状と直線の両方でストロークが描画されること");
    assert.ok(
      ops.some((o) => o.type === "rect"),
      "Chalk2 の粒状グレインまたは矩形パスが描かれること",
    );

    // 反射: scale(1,-1) のミラーパスが3スライス + 帯クリップで形状直下に描かれる
    const flips = ops.filter((o) => o.type === "scale" && o.sx === 1 && o.sy === -1);
    assert.equal(flips.length, 3);
    assert.ok(ops.filter((o) => o.type === "clip").length >= 4);
    assert.ok(ops.some((o) => o.type === "translate" && o.x === 0 && o.y === 400)); // 2*(100+100)
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Spec Wave 3a: ImageArchive(3005) の %PDF- プライマリに対する thumbnailData/databaseThumbnailData 優先解決・pasted-image 互換・DCTDecode 抽出を検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  const blobs: ImageBitmapSource[] = [];
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;
  globalThis.createImageBitmap = (blob) => {
    blobs.push(blob);
    return Promise.resolve({ width: 8, height: 8, close() {} } as unknown as ImageBitmap);
  };

  const enc = (s: string) => new TextEncoder().encode(s);
  const thumbPng = makeMinimalPngBytes();
  // ヒューリスティック候補 (pasted-image-small-{n+1}.png) とは別内容・別長にして優先度を判別する
  const heuristicPng = concatBytes([makeMinimalPngBytes(), new Uint8Array([0x41])]);
  const smallPng = concatBytes([makeMinimalPngBytes(), new Uint8Array([0x42, 0x43])]);
  const jpegThumb = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x4a, 0x46, 0xff, 0xd9]);
  const jpegRaw = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x11, 0xff, 0xd9]);

  const pdfA = enc("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");
  const pdfB = enc(
    "%PDF-1.4\n% unique-length-pad-B\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n",
  );
  const pdfC = concatBytes([
    enc(
      `%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegRaw.length} >>\nstream\n`,
    ),
    jpegRaw,
    enc("\nendstream\nendobj\ntrailer\n<<>>\n%%EOF\n"),
  ]);
  const flateJpeg = new Uint8Array(
    await new Response(
      new Blob([jpegRaw]).stream().pipeThrough(new CompressionStream("deflate")),
    ).arrayBuffer(),
  );
  const pdfD = concatBytes([
    enc(
      `%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter [/FlateDecode /DCTDecode] /Length ${flateJpeg.length} >>\nstream\n`,
    ),
    flateJpeg,
    enc("\nendstream\nendobj\ntrailer\n<<>>\n%%EOF\n"),
  ]);
  const pdfE = enc(
    "%PDF-1.4\n% unique-length-pad-E!!\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n",
  );

  const iwa = buildIwaBytes(rt, [
    {
      id: 1,
      messages: [
        {
          type: 2,
          data: { size: { width: 1280, height: 720 }, slideTree: { slides: [ref(2)] } },
        },
      ],
    },
    { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
    {
      id: 3,
      messages: [
        {
          type: 5,
          data: { drawablesZOrder: [ref(10), ref(11), ref(12), ref(13), ref(14)] },
        },
      ],
    },
    {
      id: 10,
      messages: [
        {
          type: 3005,
          data: {
            super: { geometry: { position: { x: 40, y: 40 }, size: { width: 120, height: 90 } } },
            data: ref(900),
            thumbnailData: ref(950),
          },
        },
      ],
    },
    {
      id: 11,
      messages: [
        {
          type: 3005,
          data: {
            super: { geometry: { position: { x: 200, y: 40 }, size: { width: 120, height: 90 } } },
            data: ref(910),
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
            super: { geometry: { position: { x: 360, y: 40 }, size: { width: 120, height: 90 } } },
            data: ref(920),
          },
        },
      ],
    },
    {
      id: 13,
      messages: [
        {
          type: 3005,
          data: {
            super: { geometry: { position: { x: 520, y: 40 }, size: { width: 120, height: 90 } } },
            data: ref(921),
          },
        },
      ],
    },
    {
      id: 14,
      messages: [
        {
          type: 3005,
          data: {
            super: { geometry: { position: { x: 680, y: 40 }, size: { width: 120, height: 90 } } },
            databaseData: ref(930),
            databaseThumbnailData: ref(931),
          },
        },
      ],
    },
  ]);

  const keyBytes = await buildKeyContainer(rt, {
    iwaFiles: { "Index/Slide.iwa": iwa },
    extraFiles: {
      "Data/pasted-image-900.pdf": pdfA,
      "Data/pasted-image-small-901.png": heuristicPng,
      "Data/pasted-image-910.pdf": pdfB,
      "Data/pasted-image-small-911.png": smallPng,
      "Data/doc-920.pdf": pdfC,
      "Data/doc-921.pdf": pdfD,
      "Data/doc-930.pdf": pdfE,
      "Data/thumb-950.png": thumbPng,
      "Data/thumb-931.jpg": jpegThumb,
    },
  });

  try {
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    const items = doc.scenes[0].items.filter((i) => i.kind === "image");
    assert.equal(items.length, 5);
    const [imgA, imgB, , , imgE] = items;
    assert.deepEqual(imgA.bytes, pdfA);
    assert.deepEqual(imgA.thumbnailBytes, thumbPng);
    assert.deepEqual(imgA.fallbackBytes, thumbPng);
    assert.equal(imgA.thumbnailMimeType, "image/png");
    assert.equal(imgA.fallbackMimeType, "image/png");
    assert.deepEqual(imgB.bytes, pdfB);
    assert.equal(imgB.thumbnailBytes, null);
    assert.equal(imgB.fallbackBytes, null);
    assert.deepEqual(imgE.bytes, pdfE);
    assert.deepEqual(imgE.thumbnailBytes, jpegThumb);
    assert.equal(imgE.thumbnailMimeType, "image/jpeg");

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);
    assert.equal(ops.filter((o) => o.type === "drawImage").length, 5);
    assert.equal(blobs.length, 5);
    const typedBlobs = blobs as Blob[];
    // A: thumbnailData の任意メディア (thumb-950.png) が pasted-image-small-901.png より優先される
    assert.equal(typedBlobs[0].type, "image/png");
    assert.equal(typedBlobs[0].size, thumbPng.length);
    // B: thumbnailData が無い従来ケースは pasted-image-910.pdf → pasted-image-small-911.png
    assert.equal(typedBlobs[1].type, "image/png");
    assert.equal(typedBlobs[1].size, smallPng.length);
    // C: 非圧縮 /DCTDecode JPEG XObject を PDF から直接抽出
    assert.equal(typedBlobs[2].type, "image/jpeg");
    assert.equal(typedBlobs[2].size, jpegRaw.length);
    // D: FlateDecode + /DCTDecode の JPEG も抽出できる
    assert.equal(typedBlobs[3].type, "image/jpeg");
    assert.equal(typedBlobs[3].size, jpegRaw.length);
    // E: databaseData / databaseThumbnailData 経由でもサムネイルが優先される
    assert.equal(typedBlobs[4].type, "image/jpeg");
    assert.equal(typedBlobs[4].size, jpegThumb.length);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
    globalThis.createImageBitmap = originalCreateImageBitmap;
  }
});

test("Spec Wave 3b: 回転 ImageArchive(angle:45) + MaskArchive(3006) でマスククリップが回転フレーム内で適用されることを検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;
  globalThis.createImageBitmap = () => Promise.resolve({ width: 100, height: 100, close() {} });

  const iwa = buildIwaBytes(rt, [
    {
      id: 1,
      messages: [
        {
          type: 2,
          data: { size: { width: 1280, height: 720 }, slideTree: { slides: [ref(2)] } },
        },
      ],
    },
    { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
    { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(10), ref(12)] } }] },
    {
      id: 10,
      messages: [
        {
          type: 3005,
          data: {
            super: {
              geometry: {
                position: { x: 100, y: 100 },
                size: { width: 200, height: 150 },
                angle: 45,
              },
            },
            data: ref(900),
            mask: ref(11),
          },
        },
      ],
    },
    {
      id: 11,
      messages: [
        {
          type: 3006,
          data: {
            super: { geometry: { position: { x: 0, y: 0 }, size: { width: 200, height: 150 } } },
            pathsource: {
              editableBezierPathSource: {
                naturalSize: { width: 200, height: 150 },
                subpaths: [
                  {
                    closed: true,
                    nodes: [
                      {
                        nodePoint: { x: 100, y: 0 },
                        inControlPoint: { x: 100, y: 0 },
                        outControlPoint: { x: 100, y: 0 },
                        type: 1,
                      },
                      {
                        nodePoint: { x: 200, y: 75 },
                        inControlPoint: { x: 200, y: 75 },
                        outControlPoint: { x: 200, y: 75 },
                        type: 1,
                      },
                      {
                        nodePoint: { x: 100, y: 150 },
                        inControlPoint: { x: 100, y: 150 },
                        outControlPoint: { x: 100, y: 150 },
                        type: 1,
                      },
                      {
                        nodePoint: { x: 0, y: 75 },
                        inControlPoint: { x: 0, y: 75 },
                        outControlPoint: { x: 0, y: 75 },
                        type: 1,
                      },
                    ],
                  },
                ],
              },
            },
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
              geometry: {
                position: { x: 400, y: 100 },
                size: { width: 100, height: 100 },
                angle: 45,
              },
            },
            data: ref(901),
            mask: ref(13),
          },
        },
      ],
    },
    {
      id: 13,
      messages: [
        {
          type: 3006,
          data: {
            super: { geometry: { position: { x: 10, y: 10 }, size: { width: 50, height: 40 } } },
          },
        },
      ],
    },
  ]);

  const keyBytes = await buildKeyContainer(rt, {
    iwaFiles: { "Index/Slide.iwa": iwa },
    extraFiles: {
      "Data/photo-900.png": makeMinimalPngBytes(),
      "Data/photo-901.png": concatBytes([makeMinimalPngBytes(), new Uint8Array([0x99])]),
    },
  });

  try {
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    const items = doc.scenes[0].items.filter((i) => i.kind === "image");
    assert.equal(items.length, 2);
    const [imgPath, imgRect] = items;
    assert.equal(imgPath.angle, 45);
    assert.deepEqual(imgPath.maskRect, { x: 0, y: 0, width: 200, height: 150 });
    assert.ok((imgPath.maskPath?.elements?.length ?? 0) >= 4);
    assert.equal(imgPath.maskAngle, 0);
    assert.equal(imgRect.angle, 45);
    assert.deepEqual(imgRect.maskRect, { x: 10, y: 10, width: 50, height: 40 });
    assert.equal(imgRect.maskPath, null);

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);

    const rad45 = (-45 * Math.PI) / 180;
    const opIndex = (pred: (o: SpyOp) => boolean) =>
      ops.map((o, i) => (pred(o) ? i : -1)).filter((i) => i >= 0);
    const rotateIdxs = opIndex((o) => o.type === "rotate" && Math.abs(o.rad - rad45) < 1e-9);
    assert.equal(rotateIdxs.length, 2);
    // 画像中心 (x + w/2, y + h/2) への translate → rotate → translate(-cx, -cy)
    assert.ok(ops.some((o) => o.type === "translate" && o.x === 200 && o.y === 175));
    assert.ok(ops.some((o) => o.type === "translate" && o.x === -200 && o.y === -175));
    assert.ok(ops.some((o) => o.type === "translate" && o.x === 450 && o.y === 150));
    assert.ok(ops.some((o) => o.type === "translate" && o.x === -450 && o.y === -150));

    const clipIdxs = opIndex((o) => o.type === "clip");
    assert.equal(clipIdxs.length, 2);
    for (const c of clipIdxs) {
      assert.ok(
        rotateIdxs.some((r) => r < c),
        `clip at op ${c} must be wrapped by a rotate transform`,
      );
    }
    // maskPath のダイヤモンド先頭頂点 (100,0) → moveTo(200,100) も回転適用後にトレースされる
    const firstMoveTo = ops.findIndex((o) => o.type === "moveTo" && o.x === 200 && o.y === 100);
    assert.ok(firstMoveTo > rotateIdxs[0], "mask path must be traced inside the rotated frame");
    // maskRect の矩形クリップも回転後に (410,110,50,40) で適用される
    const rectIdx = ops.findIndex(
      (o) => o.type === "rect" && o.x === 410 && o.y === 110 && o.w === 50 && o.h === 40,
    );
    assert.ok(rectIdx > rotateIdxs[1], "maskRect clip must be inside the rotated frame");
    // drawImage はクリップの後、回転フレーム内で絶対座標 (x, y, w, h) に描画される
    const drawIdxs = opIndex((o) => o.type === "drawImage");
    assert.equal(drawIdxs.length, 2);
    for (const d of drawIdxs) {
      assert.ok(
        clipIdxs.some((c) => c < d),
        `drawImage at op ${d} must follow its clip`,
      );
    }
    assert.deepEqual((({ x, y, w, h }) => ({ x, y, w, h }))(ops[drawIdxs[0]]), {
      x: 100,
      y: 100,
      w: 200,
      h: 150,
    });
    assert.deepEqual((({ x, y, w, h }) => ({ x, y, w, h }))(ops[drawIdxs[1]]), {
      x: 400,
      y: 100,
      w: 100,
      h: 100,
    });
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
    globalThis.createImageBitmap = originalCreateImageBitmap;
  }
});

test("Spec Wave 3c: maskAngle:30 の MaskArchive でクリップ前に rotate(maskAngle)、クリップ後かつ drawImage 前に rotate(-maskAngle) が適用され drawImage は画像回転フレームで描かれることを検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;
  globalThis.createImageBitmap = () => Promise.resolve({ width: 100, height: 100, close() {} });

  const diamondPathSource = {
    editableBezierPathSource: {
      naturalSize: { width: 200, height: 150 },
      subpaths: [
        {
          closed: true,
          nodes: [
            {
              nodePoint: { x: 100, y: 0 },
              inControlPoint: { x: 100, y: 0 },
              outControlPoint: { x: 100, y: 0 },
              type: 1,
            },
            {
              nodePoint: { x: 200, y: 75 },
              inControlPoint: { x: 200, y: 75 },
              outControlPoint: { x: 200, y: 75 },
              type: 1,
            },
            {
              nodePoint: { x: 100, y: 150 },
              inControlPoint: { x: 100, y: 150 },
              outControlPoint: { x: 100, y: 150 },
              type: 1,
            },
            {
              nodePoint: { x: 0, y: 75 },
              inControlPoint: { x: 0, y: 75 },
              outControlPoint: { x: 0, y: 75 },
              type: 1,
            },
          ],
        },
      ],
    },
  };

  const iwa = buildIwaBytes(rt, [
    {
      id: 1,
      messages: [
        {
          type: 2,
          data: { size: { width: 1280, height: 720 }, slideTree: { slides: [ref(2)] } },
        },
      ],
    },
    { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
    { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(10), ref(12)] } }] },
    {
      id: 10,
      messages: [
        {
          type: 3005,
          data: {
            super: {
              geometry: {
                position: { x: 100, y: 100 },
                size: { width: 200, height: 150 },
                angle: 45,
              },
            },
            data: ref(900),
            mask: ref(11),
          },
        },
      ],
    },
    {
      id: 11,
      messages: [
        {
          type: 3006,
          data: {
            super: {
              geometry: {
                position: { x: 0, y: 0 },
                size: { width: 200, height: 150 },
                angle: 30,
              },
            },
            pathsource: diamondPathSource,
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
              geometry: {
                position: { x: 400, y: 100 },
                size: { width: 100, height: 100 },
                angle: 45,
              },
            },
            data: ref(901),
            mask: ref(13),
          },
        },
      ],
    },
    {
      id: 13,
      messages: [
        {
          type: 3006,
          data: {
            super: {
              geometry: {
                position: { x: 10, y: 10 },
                size: { width: 50, height: 40 },
                angle: 30,
              },
            },
          },
        },
      ],
    },
  ]);

  const keyBytes = await buildKeyContainer(rt, {
    iwaFiles: { "Index/Slide.iwa": iwa },
    extraFiles: {
      "Data/photo-900.png": makeMinimalPngBytes(),
      "Data/photo-901.png": makeMinimalPngBytes(),
    },
  });

  try {
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    const items = doc.scenes[0].items.filter((i) => i.kind === "image");
    assert.equal(items.length, 2);
    const [imgPath, imgRect] = items;
    assert.equal(imgPath.angle, 45);
    assert.equal(imgPath.maskAngle, 30);
    assert.deepEqual(imgPath.maskRect, { x: 0, y: 0, width: 200, height: 150 });
    assert.ok((imgPath.maskPath?.elements?.length ?? 0) >= 4);
    assert.equal(imgRect.angle, 45);
    assert.equal(imgRect.maskAngle, 30);
    assert.deepEqual(imgRect.maskRect, { x: 10, y: 10, width: 50, height: 40 });
    assert.equal(imgRect.maskPath, null);

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);

    const rad30 = (-30 * Math.PI) / 180;
    const rad45 = (-45 * Math.PI) / 180;
    const opIndex = (pred: (o: SpyOp) => boolean) =>
      ops.map((o, i) => (pred(o) ? i : -1)).filter((i) => i >= 0);
    const eqRad = (rad: number) => (o: SpyOp) =>
      o.type === "rotate" && Math.abs(o.rad - rad) < 1e-9;
    // rotate(maskAngle) はクリップ前、rotate(-maskAngle) はクリップ後かつ drawImage 前
    const fwdIdxs = opIndex(eqRad(rad30));
    const invIdxs = opIndex(eqRad(-rad30));
    const angleIdxs = opIndex(eqRad(rad45));
    const clipIdxs = opIndex((o) => o.type === "clip");
    const drawIdxs = opIndex((o) => o.type === "drawImage");
    assert.equal(fwdIdxs.length, 2);
    assert.equal(invIdxs.length, 2);
    assert.equal(angleIdxs.length, 2);
    assert.equal(clipIdxs.length, 2);
    assert.equal(drawIdxs.length, 2);
    // zIndex順に image10 (maskPath) → image12 (maskRect のみ) の順で描画される
    assert.ok(
      clipIdxs[0] < drawIdxs[0] && drawIdxs[0] < clipIdxs[1] && clipIdxs[1] < drawIdxs[1],
      "each drawImage must follow its own clip",
    );

    // 画像ごとのマスク中心と描画フレーム (maskRect のみのケースも maskAngle が反映されること)
    const perImage = [
      { mcx: 200, mcy: 175, x: 100, y: 100, w: 200, h: 150 },
      { mcx: 435, mcy: 130, x: 400, y: 100, w: 100, h: 100 },
    ];
    perImage.forEach(({ mcx, mcy, x, y, w, h }, i) => {
      const fwd = fwdIdxs[i];
      const inv = invIdxs[i];
      const clip = clipIdxs[i];
      const draw = drawIdxs[i];
      // rotate(maskAngle) → clip → rotate(-maskAngle) → drawImage の順序
      assert.ok(fwd < clip, `image ${i}: rotate(maskAngle) at ${fwd} must precede clip at ${clip}`);
      assert.ok(
        clip < inv,
        `image ${i}: clip at ${clip} must precede rotate(-maskAngle) at ${inv}`,
      );
      assert.ok(
        inv < draw,
        `image ${i}: rotate(-maskAngle) at ${inv} must precede drawImage at ${draw}`,
      );
      // 画像回転フレーム (angle:45) 内でマスククリップが適用される
      assert.ok(angleIdxs[i] < fwd, `image ${i}: image rotate must precede mask rotate`);
      // 回転はマスク中心 (mcx, mcy) の translate → rotate → translate(-mcx, -mcy) で包まれる
      assert.deepEqual(ops[fwd - 1], { type: "translate", x: mcx, y: mcy });
      assert.deepEqual(ops[fwd + 1], { type: "translate", x: -mcx, y: -mcy });
      assert.deepEqual(ops[inv - 1], { type: "translate", x: mcx, y: mcy });
      assert.deepEqual(ops[inv + 1], { type: "translate", x: -mcx, y: -mcy });
      // drawImage 自体は画像回転フレームの絶対座標 (x, y, w, h) で描かれる
      assert.deepEqual(
        (({ x: dx, y: dy, w: dw, h: dh }) => ({ x: dx, y: dy, w: dw, h: dh }))(ops[draw]),
        { x, y, w, h },
      );
    });

    // maskPath 側: ダイヤモンド先頭頂点 (100,0) → moveTo(200,100) が rotate(maskAngle) と clip の間にトレースされる
    const moveToIdx = ops.findIndex((o) => o.type === "moveTo" && o.x === 200 && o.y === 100);
    assert.ok(
      fwdIdxs[0] < moveToIdx && moveToIdx < clipIdxs[0],
      "mask path must be traced between rotate(maskAngle) and clip",
    );
    // maskRect のみ側: rect(410,110,50,40) も rotate(maskAngle) と clip の間に適用される
    const rectIdx = ops.findIndex(
      (o) => o.type === "rect" && o.x === 410 && o.y === 110 && o.w === 50 && o.h === 40,
    );
    assert.ok(
      fwdIdxs[1] < rectIdx && rectIdx < clipIdxs[1],
      "maskRect must be traced between rotate(maskAngle) and clip",
    );
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
    globalThis.createImageBitmap = originalCreateImageBitmap;
  }
});

test("Spec Table Banding/RichText: TableStyleArchive(6003) bandedRows/bandedFill と RichTextセル(6218+2001) を実スキーマで抽出・描画する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const rowA0 = encodeTstTileRowCells([
      { kind: "string", stringId: 1 },
      {
        kind: "string",
        stringId: 1,
      },
    ]);
    const rowA1 = encodeTstTileRowCells([
      { kind: "richText", richTextId: 10 },
      {
        kind: "number",
        value: 5,
      },
    ]);
    const rowB0 = encodeTstTileRowCells([
      { kind: "string", stringId: 1 },
      {
        kind: "string",
        stringId: 1,
      },
    ]);
    const rowB1 = encodeTstTileRowCells([
      { kind: "string", stringId: 1 },
      {
        kind: "number",
        value: 7,
      },
    ]);
    const rowB2 = encodeTstTileRowCells([
      { kind: "string", stringId: 1 },
      {
        kind: "number",
        value: 8,
      },
    ]);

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
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(30), ref(60)] } }] },
      // 表A: tableStyle に bandedRows=false + bandedFill を明示
      {
        id: 30,
        messages: [
          {
            type: 6000,
            data: {
              super: { geometry: { position: { x: 40, y: 40 }, size: { width: 300, height: 80 } } },
              tableModel: ref(31),
            },
          },
        ],
      },
      {
        id: 31,
        messages: [
          {
            type: 6001,
            data: {
              numberOfRows: 2,
              numberOfColumns: 2,
              numberOfHeaderRows: 1,
              tableStyle: ref(50),
              baseDataStore: {
                stringTable: ref(32),
                richTextTable: ref(36),
                tiles: { tileSize: 256, tiles: [{ tileid: 0, tile: ref(33) }] },
              },
            },
          },
        ],
      },
      // 表B: tableStyle なし (未設定時は従来どおり交互行あり)
      {
        id: 60,
        messages: [
          {
            type: 6000,
            data: {
              super: {
                geometry: { position: { x: 40, y: 200 }, size: { width: 300, height: 120 } },
              },
              tableModel: ref(61),
            },
          },
        ],
      },
      {
        id: 61,
        messages: [
          {
            type: 6001,
            data: {
              numberOfRows: 3,
              numberOfColumns: 2,
              numberOfHeaderRows: 1,
              baseDataStore: {
                stringTable: ref(32),
                tiles: { tileSize: 256, tiles: [{ tileid: 0, tile: ref(63) }] },
              },
            },
          },
        ],
      },
      {
        id: 32,
        messages: [
          {
            type: 6005,
            data: {
              listType: 1,
              nextListID: 2,
              entries: [{ key: 1, refcount: 2, string: "ヘッダ" }],
            },
          },
        ],
      },
      {
        id: 33,
        messages: [
          {
            type: 6002,
            data: {
              rowInfos: [
                {
                  tileRowIndex: 0,
                  cellCount: 2,
                  storageVersion: 5,
                  cellStorageBuffer: rowA0.cellStorageBuffer,
                  cellOffsets: rowA0.cellOffsets,
                },
                {
                  tileRowIndex: 1,
                  cellCount: 2,
                  storageVersion: 5,
                  cellStorageBuffer: rowA1.cellStorageBuffer,
                  cellOffsets: rowA1.cellOffsets,
                },
              ],
            },
          },
        ],
      },
      {
        id: 63,
        messages: [
          {
            type: 6002,
            data: {
              rowInfos: [
                {
                  tileRowIndex: 0,
                  cellCount: 2,
                  storageVersion: 5,
                  cellStorageBuffer: rowB0.cellStorageBuffer,
                  cellOffsets: rowB0.cellOffsets,
                },
                {
                  tileRowIndex: 1,
                  cellCount: 2,
                  storageVersion: 5,
                  cellStorageBuffer: rowB1.cellStorageBuffer,
                  cellOffsets: rowB1.cellOffsets,
                },
                {
                  tileRowIndex: 2,
                  cellCount: 2,
                  storageVersion: 5,
                  cellStorageBuffer: rowB2.cellStorageBuffer,
                  cellOffsets: rowB2.cellOffsets,
                },
              ],
            },
          },
        ],
      },
      // richTextTable: key 10 → RichTextPayloadArchive → TSWP.StorageArchive (2段落 + 文字ラン装飾)
      {
        id: 36,
        messages: [
          {
            type: 6005,
            data: {
              listType: 1,
              nextListID: 11,
              entries: [{ key: 10, refcount: 1, richTextPayload: ref(37) }],
            },
          },
        ],
      },
      {
        id: 37,
        messages: [
          {
            type: 6218,
            data: { storage: ref(39), cellid: { expandedCoord: { row: 1, column: 0 } } },
          },
        ],
      },
      {
        id: 39,
        messages: [
          {
            type: 2001,
            data: {
              text: ["リッチセル", "\n", "2行目"],
              tableCharStyle: {
                entries: [
                  { characterIndex: 0, object: ref(42) },
                  { characterIndex: 5, object: ref(43) },
                ],
              },
            },
          },
        ],
      },
      {
        id: 42,
        messages: [
          {
            type: 2021,
            data: {
              charProperties: {
                fontSize: 20,
                bold: true,
                fontName: "HiraKakuProN-W6",
                fontColor: { r: 0.8, g: 0.1, b: 0.1, a: 1 },
                underline: 1,
              },
            },
          },
        ],
      },
      {
        id: 43,
        messages: [
          {
            type: 2021,
            data: { charProperties: { fontSize: 20, italic: true, strikethru: 1 } },
          },
        ],
      },
      // TST.TableStyleArchive (6003) → tableProperties: bandedRows=false, bandedFill=単色
      {
        id: 50,
        messages: [
          {
            type: 6003,
            data: {
              tableProperties: {
                bandedRows: false,
                bandedFill: { color: { r: 0.1, g: 0.2, b: 0.3, a: 1 } },
              },
            },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Index/Slide.iwa": iwa } });
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    const tables = doc.scenes[0].items.filter((i) => i.kind === "table");
    assert.equal(tables.length, 2);
    const tblA = requireValue(
      tables.find((t) => t.y === 40),
      "tblA",
    );
    const tblB = requireValue(
      tables.find((t) => t.y === 200),
      "tblB",
    );

    // bandedRows の実フラグ読み取り: false が明示 → false、未設定 → 従来どおり true
    assert.equal(tblA.alternatingRows, false);
    assert.equal(tblA.bandedFillColor, "rgba(26, 51, 77, 1)");
    assert.equal(tblB.alternatingRows, true);
    assert.equal(tblB.bandedFillColor, null);

    // リッチテキストセル: plainText は rows へ、段落・ラン装飾は richCells へ保持される
    assert.equal(tblA.rows[1][0], "リッチセル\n2行目");
    const rich = requireValue(tblA.richCells?.[1]?.[0], "tblA.richCells[1][0]");
    assert.ok(rich);
    assert.equal(rich.paragraphs.length, 2);
    const run1 = rich.paragraphs[0].runs[0];
    assert.equal(run1.text, "リッチセル");
    assert.equal(run1.bold, true);
    assert.equal(run1.underline, true);
    assert.equal(run1.fontSize, 20);
    assert.equal(run1.fontName, "HiraKakuProN-W6");
    assert.equal(run1.color, "rgba(204, 26, 26, 1)");
    const run2 = rich.paragraphs[1].runs[0];
    assert.equal(run2.text, "2行目");
    assert.equal(run2.italic, true);
    assert.equal(run2.strikethru, true);

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);

    // bandedRows=false の表Aでは bandedFill 色が一切塗られず、奇数行は白背景
    assert.ok(!ops.some((o) => o.type === "fillRect" && o.fillStyle === "rgba(26, 51, 77, 1)"));
    assert.ok(
      ops.some(
        (o) =>
          o.type === "fillRect" &&
          o.x === 40 &&
          o.y === 80 &&
          o.w === 150 &&
          o.h === 40 &&
          o.fillStyle === "#ffffff",
      ),
    );
    // tableStyle 未設定の表Bでは第1本文行(y=240)が白、第2本文行(y=280)に既定ゼブラ色 (#e5e7eb) が塗られる
    assert.ok(
      ops.some(
        (o) =>
          o.type === "fillRect" &&
          o.x === 40 &&
          o.y === 240 &&
          o.w === 150 &&
          o.h === 40 &&
          o.fillStyle === "#ffffff",
      ),
    );
    assert.ok(
      ops.some(
        (o) =>
          o.type === "fillRect" &&
          o.x === 40 &&
          o.y === 280 &&
          o.w === 150 &&
          o.h === 40 &&
          o.fillStyle === "#e5e7eb",
      ),
    );

    // リッチテキストセルのランが装飾付きで描画される
    const richOp = ops.find((o) => o.type === "fillText" && o.text === "リッチセル");
    assert.ok(richOp);
    assert.ok(richOp.font.includes("700 ") && richOp.font.includes("Hiragino Kaku Gothic ProN"));
    assert.equal(richOp.fillStyle, "rgba(204, 26, 26, 1)");
    const secondOp = ops.find((o) => o.type === "fillText" && o.text === "2行目");
    assert.ok(secondOp);
    assert.ok(secondOp.font.includes("italic "));
    // 下線・取り消し線の stroke
    assert.ok(ops.some((o) => o.type === "stroke" && o.lineWidth >= 1));
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Wire Spec: TSCH グラフ実スタイル(シリーズ色/タイトル/軸範囲/凡例/データラベル)の実バイナリ抽出と描画を検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    // 5021 の unknown field #10000 内 TSCH.ChartArchive に legendFrame #3 と
    // style/nonstyle 参照 (#10, #13-15, #18, #19) を実スキーマどおり埋め込む
    const chartBin = encodeChartDrawableBinary(rt, {
      chartType: 1,
      categories: ["Q1", "Q2"],
      series: [
        { name: "国内", values: [10, 50] },
        { name: "海外", values: [20, 30] },
      ],
      drawableData: {
        super: { geometry: { position: { x: 100, y: 100 }, size: { width: 400, height: 240 } } },
      },
      chartExtra: {
        legendFrame: { origin: { x: 320, y: 20 }, size: { width: 90, height: 50 } },
        chartNonStyle: ref(700),
        valueAxisStyles: [ref(702)],
        valueAxisNonstyles: [ref(701)],
        categoryAxisStyles: [ref(702)],
        seriesPrivateStyles: {
          count: 2,
          entries: [
            { index: 0, reference: ref(703) },
            { index: 1, reference: ref(704) },
          ],
        },
        seriesNonStyles: { entries: [{ index: 0, reference: ref(705) }] },
      },
    });

    const iwa = buildIwaBytes(rt, [
      {
        id: 1,
        messages: [
          {
            type: 2,
            data: { size: { width: 1280, height: 720 }, slideTree: { slides: [ref(2)] } },
          },
        ],
      },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(20)] } }] },
      { id: 20, messages: [{ type: 5021, binary: chartBin }] },
      // 5014 ChartNonStyleArchive: tschchartinfodefaulttitle #10 / showlegend #11 / showtitle #13
      {
        id: 700,
        messages: [
          {
            type: 5014,
            data: {
              tschchartinfodefaulttitle: "売上推移",
              tschchartinfodefaultshowlegend: true,
              tschchartinfodefaultshowtitle: true,
            },
          },
        ],
      },
      // 5016 ChartAxisNonStyleArchive: usermin #11 / usermax #12 (ChartsNSNumberDoubleArchive)
      {
        id: 701,
        messages: [
          {
            type: 5016,
            data: {
              tschchartaxisdefaultusermin: { numberArchive: 0 },
              tschchartaxisdefaultusermax: { numberArchive: 100 },
              tschchartaxisvalueshowlabels: true,
            },
          },
        ],
      },
      // 5012 ChartAxisStyleArchive: valueshowaxis #25 / categoryshowaxis #67
      {
        id: 702,
        messages: [
          {
            type: 5012,
            data: { tschchartaxisvalueshowaxis: true, tschchartaxiscategoryshowaxis: true },
          },
        ],
      },
      // 5011 ChartSeriesStyleArchive: barfill #10 / defaultfill #50
      {
        id: 703,
        messages: [
          {
            type: 5011,
            data: { tschchartseriesbarfill: { color: { r: 1, g: 0, b: 0, a: 1 } } },
          },
        ],
      },
      {
        id: 704,
        messages: [
          {
            type: 5011,
            data: { tschchartseriesdefaultfill: { color: { r: 0, g: 0, b: 1, a: 1 } } },
          },
        ],
      },
      // 5015 ChartSeriesNonStyleArchive: barshowvaluelabels #12
      { id: 705, messages: [{ type: 5015, data: { tschchartseriesbarshowvaluelabels: true } }] },
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Index/Slide.iwa": iwa } });

    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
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
    // シリーズ実色
    assert.equal(chart.chart.series[0].color, "rgba(255, 0, 0, 1)");
    assert.equal(chart.chart.series[1].color, "rgba(0, 0, 255, 1)");
    assert.deepEqual(chart.chart.series[0].values, [10, 50]);

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);
    // タイトル・凡例名・Y軸目盛ラベル・データラベルの描画
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "売上推移"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "国内"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "海外"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "100"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "0"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "50"));
    // シリーズ実色の棒グラフ fillRect
    assert.ok(ops.some((o) => o.type === "fillRect" && o.fillStyle === "rgba(255, 0, 0, 1)"));
    assert.ok(ops.some((o) => o.type === "fillRect" && o.fillStyle === "rgba(0, 0, 255, 1)"));
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Wire Spec: TST.CellStyleArchive(6004) の4辺別罫線を実バイナリで抽出し辺ごとにCanvas描画する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const row0 = encodeTstTileRowCells([{ kind: "string", stringId: 1 }]);

    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(30)] } }] },
      {
        id: 30,
        messages: [
          {
            type: 6000,
            data: {
              super: { geometry: { position: { x: 50, y: 60 }, size: { width: 300, height: 80 } } },
              tableModel: ref(31),
            },
          },
        ],
      },
      {
        id: 31,
        messages: [
          {
            type: 6001,
            data: {
              numberOfRows: 1,
              numberOfColumns: 1,
              bodyCellStyle: ref(40),
              baseDataStore: {
                stringTable: ref(32),
                tiles: { tileSize: 256, tiles: [{ tileid: 0, tile: ref(33) }] },
              },
            },
          },
        ],
      },
      {
        id: 32,
        messages: [
          {
            type: 6005,
            data: {
              listType: 1,
              nextListID: 2,
              entries: [{ key: 1, refcount: 1, string: "ヘッダ" }],
            },
          },
        ],
      },
      {
        id: 33,
        messages: [
          {
            type: 6002,
            data: {
              rowInfos: [
                {
                  tileRowIndex: 0,
                  cellCount: 1,
                  storageVersion: 5,
                  cellStorageBuffer: row0.cellStorageBuffer,
                  cellOffsets: row0.cellOffsets,
                },
              ],
            },
          },
        ],
      },
      {
        id: 40,
        messages: [
          {
            type: 6004,
            data: {
              cellProperties: {
                // top: 太線ソリッド赤 / bottom: 破線黒 / left: width=0 → null / right: pattern.type=2 → null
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
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Index/Slide.iwa": iwa } });

    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    const tbl = doc.scenes[0].items.find((i) => i.kind === "table");
    assert.ok(tbl);
    assert.deepEqual(tbl.rows, [["ヘッダ"]]);
    const cs = requireValue(tbl.cellStyles?.[0]?.[0], "tbl.cellStyles[0][0]");
    assert.ok(cs);
    // 従来の borderColor は先頭の有効ストローク (top) を維持
    assert.equal(cs.borderColor, "rgba(255, 0, 0, 1)");
    // 4辺別罫線: width=0 / pattern.type=2 の辺は null (left/right は含まれない)
    assert.deepEqual(cs.borders, {
      top: { color: "rgba(255, 0, 0, 1)", width: 4, dashPattern: null },
      bottom: { color: "rgba(0, 0, 0, 1)", width: 1.5, dashPattern: [6, 4] },
    });

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);
    // 辺ごとの stroke: top(赤・幅4) と bottom(黒・幅1.5・dash) の2本のみ、strokeRect は使われない
    const strokes = ops.filter((o) => o.type === "stroke");
    assert.equal(strokes.length, 2);
    assert.equal(strokes[0].strokeStyle, "rgba(255, 0, 0, 1)");
    assert.equal(strokes[0].lineWidth, 4);
    assert.equal(strokes[1].strokeStyle, "rgba(0, 0, 0, 1)");
    assert.equal(strokes[1].lineWidth, 1.5);
    assert.equal(ops.filter((o) => o.type === "strokeRect").length, 0);
    // top 辺 (50,60)-(350,60) / bottom 辺 (50,140)-(350,140)
    assert.ok(ops.some((o) => o.type === "moveTo" && o.x === 50 && o.y === 60));
    assert.ok(ops.some((o) => o.type === "lineTo" && o.x === 350 && o.y === 60));
    assert.ok(ops.some((o) => o.type === "moveTo" && o.x === 50 && o.y === 140));
    assert.ok(ops.some((o) => o.type === "lineTo" && o.x === 350 && o.y === 140));
    // bottom 辺の dash [6,4] と描画後のリセット
    assert.ok(
      ops.some(
        (o) =>
          o.type === "setLineDash" && o.dash.length === 2 && o.dash[0] === 6 && o.dash[1] === 4,
      ),
    );
    const dashIdx = ops.findIndex((o) => o.type === "setLineDash" && o.dash[0] === 6);
    assert.ok(ops.slice(dashIdx).some((o) => o.type === "setLineDash" && o.dash.length === 0));
    // left/right の緑・青ストロークは描画されない
    assert.ok(!ops.some((o) => o.type === "stroke" && o.strokeStyle === "rgba(0, 255, 0, 1)"));
    assert.ok(!ops.some((o) => o.type === "stroke" && o.strokeStyle === "rgba(0, 0, 255, 1)"));
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Wire E2E: GroupArchive(3008) の style opacity が実 IWA 経由で図形・テキスト・ネストグループへ乗算継承され PDF 描画に反映される", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    // 実スキーマ確認: TSD.GroupArchive (3008) は style フィールドを持たないため、
    // グループの style は同一オブジェクトの同居メッセージ (3004 の style 参照) として置く
    const iwa = buildIwaBytes(rt, [
      {
        id: 1,
        messages: [
          {
            type: 2,
            data: { size: { width: 1920, height: 1080 }, slideTree: { slides: [ref(2)] } },
          },
        ],
      },
      { id: 2, messages: [{ type: 4, data: { slide: ref(10) } }] },
      { id: 10, messages: [{ type: 5, data: { drawablesZOrder: [ref(600)] } }] },
      {
        id: 600,
        messages: [
          {
            type: 3008,
            data: {
              super: {
                geometry: { position: { x: 0, y: 0 }, size: { width: 400, height: 300 } },
              },
              children: [ref(601), ref(602), ref(603)],
            },
          },
          { type: 3004, data: { style: ref(610) } },
        ],
      },
      // グループ自身の style: opacity = 0.5
      {
        id: 610,
        messages: [
          {
            type: 2025,
            data: { super: { shapeProperties: { opacity: 0.5 } } },
          },
        ],
      },
      // 子図形: 自身 opacity = 0.5 → effective 0.25
      {
        id: 601,
        messages: [
          {
            type: 3004,
            data: {
              super: {
                geometry: { position: { x: 10, y: 10 }, size: { width: 50, height: 30 } },
              },
              style: ref(611),
              pathsource: {
                scalarPathSource: { type: 0, scalar: 10, naturalSize: { width: 50, height: 30 } },
              },
            },
          },
        ],
      },
      {
        id: 611,
        messages: [
          {
            type: 2025,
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
      // 子テキストボックス: 自身 style = グループと同じ 610 (opacity 0.5) → effective 0.25
      {
        id: 602,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 100, y: 100 }, size: { width: 200, height: 60 } },
                },
                style: ref(610),
              },
              ownedStorage: ref(620),
              isTextBox: true,
            },
          },
        ],
      },
      { id: 620, messages: [{ type: 2001, data: { text: ["GroupText"] } }] },
      // ネストグループ: 自身 opacity = 0.5 →孫図形には 0.25
      {
        id: 603,
        messages: [
          {
            type: 3008,
            data: {
              super: {
                geometry: { position: { x: 200, y: 200 }, size: { width: 100, height: 100 } },
              },
              children: [ref(604)],
            },
          },
          { type: 3004, data: { style: ref(612) } },
        ],
      },
      {
        id: 612,
        messages: [
          {
            type: 2025,
            data: { super: { shapeProperties: { opacity: 0.5 } } },
          },
        ],
      },
      {
        id: 604,
        messages: [
          {
            type: 3004,
            data: {
              super: {
                geometry: { position: { x: 0, y: 0 }, size: { width: 20, height: 20 } },
              },
              style: ref(613),
              pathsource: {
                scalarPathSource: { type: 0, scalar: 10, naturalSize: { width: 20, height: 20 } },
              },
            },
          },
        ],
      },
      {
        id: 613,
        messages: [
          {
            type: 2025,
            data: {
              super: { shapeProperties: { fill: { color: { r: 0, g: 0, b: 1, a: 1 } } } },
            },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    assert.equal(doc.scenes.length, 1);
    const items = doc.scenes[0].items;

    const shape = requireItem(items, "shape", (i) => i.id === "601");
    assert.equal(shape.inheritedOpacity, 0.5);
    assert.equal(shape.shapeStyle.opacity, 0.5);

    const text = requireItem(items, "text", (i) => i.id === "text-602");
    assert.ok(text);
    assert.equal(text.opacity, 0.5);
    assert.equal(text.inheritedOpacity, 0.5);

    const nested = requireItem(items, "shape", (i) => i.id === "604");
    assert.equal(nested.inheritedOpacity, 0.25);

    const pdfRes = await CanvasRenderer.renderDocumentToPdf(doc, { keyBytes });
    assert.equal(pdfRes.ok, true);
    const verified = verifyPdfStructure(pdfRes.pdfBytes);
    assert.equal(verified.pageCount, 1);
    assert.equal(verified.hasTextLayer, true);

    // 描画への反映: 赤図形 fill は 0.25、テキスト fillText は 0.25、青孫図形 fill は 0.25
    const redFill = ops.find((o) => o.type === "fill" && o.fillStyle === "rgba(255, 0, 0, 1)");
    assert.ok(redFill);
    assert.ok(Math.abs(redFill.globalAlpha - 0.25) < 1e-9);
    const textOp = ops.find((o) => o.type === "fillText" && o.text === "GroupText");
    assert.ok(textOp);
    assert.ok(Math.abs(textOp.globalAlpha - 0.25) < 1e-9);
    const blueFill = ops.find((o) => o.type === "fill" && o.fillStyle === "rgba(0, 0, 255, 1)");
    assert.ok(blueFill);
    assert.ok(Math.abs(blueFill.globalAlpha - 0.25) < 1e-9);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Wire E2E: 回転テキストボックス (geometry.angle=90) の PDF 透明テキスト層が回転 Tm [0 1 -1 0 x y] を出力する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;
  const fmt = (n: number) => Number(n).toFixed(2).replace(/\.00$/, "");

  try {
    const iwa = buildIwaBytes(rt, [
      {
        id: 1,
        messages: [
          {
            type: 2,
            data: { size: { width: 1920, height: 1080 }, slideTree: { slides: [ref(2)] } },
          },
        ],
      },
      { id: 2, messages: [{ type: 4, data: { slide: ref(10) } }] },
      { id: 10, messages: [{ type: 5, data: { drawablesZOrder: [ref(30), ref(31)] } }] },
      // angle=90 の回転テキストボックス (100,200 200x100 → 回転中心 (200,250))
      {
        id: 30,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: {
                    position: { x: 100, y: 200 },
                    size: { width: 200, height: 100 },
                    angle: 90,
                  },
                },
                style: ref(300),
              },
              ownedStorage: ref(320),
              isTextBox: true,
            },
          },
        ],
      },
      { id: 320, messages: [{ type: 2001, data: { text: ["ROT"] } }] },
      // angle=0 の比較用テキストボックス
      {
        id: 31,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: {
                    position: { x: 500, y: 200 },
                    size: { width: 200, height: 100 },
                    angle: 0,
                  },
                },
                style: ref(300),
              },
              ownedStorage: ref(321),
              isTextBox: true,
            },
          },
        ],
      },
      { id: 321, messages: [{ type: 2001, data: { text: ["PLAIN"] } }] },
      {
        id: 300,
        messages: [
          {
            type: 2025,
            data: { shapeProperties: { paddingNull: true } },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    assert.equal(doc.scenes.length, 1);
    const rotItem = requireItem(doc.scenes[0].items, "text", (i) => i.id === "text-30");
    assert.equal(rotItem.angle, 90);

    const pdfRes = await CanvasRenderer.renderDocumentToPdf(doc, { keyBytes });
    assert.equal(pdfRes.ok, true);
    const verified = verifyPdfStructure(pdfRes.pdfBytes);
    assert.equal(verified.hasTextLayer, true);
    const pdfLatin1 = new TextDecoder("latin1").decode(pdfRes.pdfBytes);

    // Canvas 側の回転: angle=90 → ctx.rotate(-π/2)
    const rotOp = ops.find((o) => o.type === "rotate");
    assert.ok(rotOp);
    assert.ok(Math.abs(rotOp.rad - -Math.PI / 2) < 1e-9);

    // 回転行の Tm: [cos90 sin90 -sin90 cos90 x y] = [0 1 -1 0 x y] で、
    // (x,y) は fillText ローカル座標を中心 (200,250)・rad=-π/2 で回転した点の PDF 座標と一致する
    const f1 = ops.find((o) => o.type === "fillText" && o.text === "ROT");
    assert.ok(f1);
    const cx = 200;
    const cy = 250;
    const rad = -Math.PI / 2;
    const dx = f1.x - cx;
    const dy = f1.y - cy;
    const rx = cx + dx * Math.cos(rad) - dy * Math.sin(rad);
    const ry = cy + dx * Math.sin(rad) + dy * Math.cos(rad);
    assert.equal(pdfLatin1.includes(`0 1 -1 0 ${fmt(rx * 0.5)} ${fmt(540 - ry * 0.5)} Tm\n`), true);

    // angle=0 の行は従来どおり 1 0 0 1 x y Tm (出力互換)
    const f2 = ops.find((o) => o.type === "fillText" && o.text === "PLAIN");
    assert.ok(f2);
    assert.equal(
      pdfLatin1.includes(`1 0 0 1 ${fmt(f2.x * 0.5)} ${fmt(540 - f2.y * 0.5)} Tm\n`),
      true,
    );
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Architecture SSOT: src/ は純 ESM TypeScript モジュールのみで構成され、ブラウザ IIFE バンドルへ変換できる", async () => {
  const actualFiles: string[] = [];
  const collect = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const rel = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        await collect(join(dir, entry.name), rel);
      } else if (entry.isFile()) {
        actualFiles.push(rel);
      }
    }
  };
  await collect(new URL("../src/", import.meta.url).pathname, "src");

  const jsLeftovers = actualFiles.filter((f) => f.endsWith(".js"));
  assert.deepEqual(jsLeftovers, [], "src/ に旧 .js ファイルが残っていないこと");
  assert.ok(actualFiles.includes("src/index.ts"));
  assert.ok(actualFiles.includes("src/browser.ts"));
  for (const name of [
    "Key2Pdf",
    "convert",
    "RichKeynoteExtractor",
    "CanvasRenderer",
    "PdfBuilder",
    "ZipReader",
  ]) {
    assert.ok(name in key2pdfExports, `src/index.ts が ${name} を export していること`);
  }

  const rootDir = new URL("..", import.meta.url).pathname;
  const prevCwd = process.cwd();
  let bundledCode = "";
  process.chdir(rootDir);
  try {
    const res = await Bun.build({
      entrypoints: ["./src/browser.ts"],
      target: "browser",
      format: "iife",
      minify: false,
    });
    assert.equal(res.success, true, "src/browser.ts の IIFE バンドルが成功すること");
    bundledCode = await res.outputs[0].text();
  } finally {
    process.chdir(prevCwd);
  }
  assert.equal(
    /^\s*(?:import|export)\s/m.test(bundledCode),
    false,
    "IIFE バンドル出力にトップレベル ES import/export が含まれないこと",
  );
});

test("Field Totality Manifest: 主要69メッセージ型・711フィールドが実スキーマと全単射を成し supported 全フィールドが src/ で参照されている", async () => {
  const rt = await loadRealIworkRuntime();
  const schemas = getTrackedFieldSchemas(rt);
  assert.equal(Object.keys(schemas).length, 69);

  const srcFiles: string[] = [];
  const collectTs = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const rel = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        await collectTs(join(dir, entry.name), rel);
      } else if (entry.isFile() && entry.name.endsWith(".ts")) {
        srcFiles.push(rel);
      }
    }
  };
  await collectTs(new URL("../src/", import.meta.url).pathname, "src");
  let allSrc = "";
  for (const rel of srcFiles.sort()) {
    allSrc += `\n${await readFile(new URL(`../${rel}`, import.meta.url), "utf8")}`;
  }

  assert.deepEqual(Object.keys(FIELD_COVERAGE_MANIFEST).sort(), Object.keys(schemas).sort());

  let totalFields = 0;
  for (const [typeName, realFields] of Object.entries(schemas)) {
    totalFields += realFields.length;
    const entry = FIELD_COVERAGE_MANIFEST[typeName];
    const seen = new Set<string>();
    for (const cat of ["supported", "deferred", "ignored"] as const) {
      for (const f of entry[cat] || []) {
        assert.equal(seen.has(f), false, `duplicate field ${typeName}.${f}`);
        seen.add(f);
      }
    }
    const realSet = new Set(realFields);
    for (const f of realFields) {
      assert.equal(seen.has(f), true, `uncategorized field ${typeName}.${f}`);
    }
    for (const f of seen) {
      assert.equal(realSet.has(f), true, `unknown manifest field ${typeName}.${f}`);
    }
    const extSet = new Set(entry.external || []);
    for (const f of entry.supported || []) {
      if (extSet.has(f)) continue;
      assert.equal(
        new RegExp(`\\b${f}\\b`).test(allSrc),
        true,
        `supported field ${typeName}.${f} is not referenced anywhere in src/`,
      );
    }
  }
  assert.equal(totalFields, 711);
});

test("Wire E2E: TSD.MediaStyleArchive(3016) の opacity・stroke・shadow・reflection が画像に反映される", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;
  globalThis.createImageBitmap = () => Promise.resolve({ width: 120, height: 80, close() {} });

  try {
    const png = makeMinimalPngBytes();
    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(10)] } }] },
      {
        id: 10,
        messages: [
          {
            type: 3005,
            data: {
              super: {
                geometry: { position: { x: 100, y: 120 }, size: { width: 200, height: 100 } },
              },
              style: ref(20),
              data: { identifier: 101 },
            },
          },
        ],
      },
      {
        id: 20,
        messages: [
          {
            type: 3016,
            data: {
              mediaProperties: {
                opacity: 0.75,
                stroke: { color: { r: 1, g: 0, b: 0, a: 1 }, width: 4, pattern: { type: 1 } },
                shadow: {
                  isEnabled: true,
                  color: { r: 0, g: 0, b: 0, a: 0.5 },
                  angle: 315,
                  offset: 6,
                  radius: 8,
                },
                reflection: { opacity: 0.6 },
              },
            },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, {
      iwaFiles: { "Index/Slide.iwa": iwa },
      extraFiles: { "Data/photo-101.png": png },
    });

    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    const img = doc.scenes[0].items.find((i) => i.kind === "image");
    assert.ok(img);
    assert.equal(img.opacity, 0.75);
    assert.ok(img.mediaStyle);
    assert.equal(img.mediaStyle.strokeWidth, 4);
    assert.equal(img.mediaStyle.strokeColor, "rgba(255, 0, 0, 1)");
    assert.equal(img.mediaStyle.shadow?.radius, 8);
    assert.ok(Math.abs((img.mediaStyle.reflection?.opacity ?? 0) - 0.6) < 1e-6);

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);

    // 本体 drawImage (shadowBlur=8, globalAlpha=0.75) + 反射3スライス drawImage (shadowBlur=0)
    const drawOps = ops.filter((o) => o.type === "drawImage");
    assert.equal(drawOps.length, 4);
    assert.ok(Math.abs(drawOps[0].globalAlpha - 0.75) < 1e-9);
    assert.equal(drawOps[0].shadowBlur, 8);
    assert.equal(drawOps[1].shadowBlur, 0);
    // MediaStyle strokeRect
    const borderRect = ops.find((o) => o.type === "strokeRect");
    assert.ok(borderRect);
    assert.equal(borderRect.strokeStyle, "rgba(255, 0, 0, 1)");
    assert.equal(borderRect.lineWidth, 4);
    // 反射用垂直反転 scale(1,-1) が3回
    assert.equal(ops.filter((o) => o.type === "scale" && o.sx === 1 && o.sy === -1).length, 3);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
    globalThis.createImageBitmap = originalCreateImageBitmap;
  }
});

test("Wire E2E: TSWP.ShapeStyleArchive(2025) の shrinkToFit/columns、CharacterStyle(2021) の *Null 上書き、TSD.ShapeArchive 直付け矢尻を検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(10), ref(11)] } }] },
      {
        id: 10,
        messages: [
          {
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: { position: { x: 40, y: 40 }, size: { width: 420, height: 140 } },
                },
                style: ref(20),
              },
              ownedStorage: ref(30),
              isTextBox: true,
            },
          },
        ],
      },
      {
        id: 20,
        messages: [
          {
            type: 2025,
            data: {
              shapeProperties: {
                shrinkToFit: true,
                columns: { equalColumns: { count: 2, gap: 20 } },
              },
            },
          },
        ],
      },
      {
        id: 30,
        messages: [
          {
            type: 2001,
            data: {
              text: ["赤文字既定カラーへ戻る"],
              tableParaStyle: { entries: [{ characterIndex: 0, object: ref(40) }] },
              tableCharStyle: { entries: [{ characterIndex: 3, object: ref(41) }] },
            },
          },
        ],
      },
      {
        id: 40,
        messages: [
          {
            type: 2022,
            data: {
              charProperties: {
                fontSize: 22,
                fontColor: { r: 1, g: 0, b: 0, a: 1 },
                shadow: { isEnabled: true, offset: 3, radius: 5 },
                tsdStroke: { color: { r: 0, g: 0, b: 1, a: 1 }, width: 2, pattern: { type: 1 } },
              },
            },
          },
        ],
      },
      {
        id: 41,
        messages: [
          {
            type: 2021,
            data: {
              charProperties: {
                fontColorNull: true,
                shadowNull: true,
                tsdStrokeNull: true,
              },
            },
          },
        ],
      },
      // TSD.ShapeArchive 直付けの headLineEnd (実線矢印) / tailLineEnd ("none" でスタイル矢尻をクリア)
      {
        id: 11,
        messages: [
          {
            type: 3004,
            data: {
              super: { geometry: { position: { x: 40, y: 240 }, size: { width: 200, height: 0 } } },
              style: ref(21),
              headLineEnd: { identifier: "arrow", isFilled: true },
              tailLineEnd: { identifier: "none" },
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
                stroke: { color: { r: 0, g: 0, b: 0, a: 1 }, width: 4, pattern: { type: 1 } },
                tailLineEnd: { identifier: "circle", isFilled: true },
              },
            },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);

    const txt = doc.scenes[0].items.find((i) => i.kind === "text");
    assert.ok(txt);
    assert.equal(txt.shrinkToFit, true);
    assert.deepEqual(txt.columns, { mode: "equal", count: 2, gap: 20 });

    const runs = txt.paragraphs[0].runs;
    assert.equal(runs[0].text, "赤文字");
    assert.equal(runs[0].color, "rgba(255, 0, 0, 1)");
    assert.ok(runs[0].textShadow);
    assert.ok(runs[0].textStroke);
    assert.equal(runs[1].text, "既定カラーへ戻る");
    assert.equal(runs[1].color, "#000000");
    assert.equal(runs[1].textShadow, null);
    assert.equal(runs[1].textStroke, null);

    const shp = requireItem(doc.scenes[0].items, "shape", (i) => i.id === "11");
    assert.ok(shp);
    assert.equal(shp.shapeStyle.headLineEnd?.identifier, "arrow");
    assert.equal(shp.shapeStyle.tailLineEnd, null);

    const res = await CanvasRenderer.renderDocumentToPdf(doc, { keyBytes });
    assert.equal(res.ok, true);
    const r0 = requireValue(
      ops.find((o) => o.type === "fillText" && o.text === "赤文字"),
      "r0",
    );
    const r1 = requireValue(
      ops.find((o) => o.type === "fillText" && o.text === "既定カラーへ戻る"),
      "r1",
    );
    assert.equal(r0.fillStyle, "rgba(255, 0, 0, 1)");
    assert.equal(r0.shadowBlur, 5);
    assert.equal(r1.fillStyle, "#000000");
    assert.equal(r1.shadowBlur, 0);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Wire E2E: 表セルの3値罫線クリア・無枠抑止・TableStyle(6003) 親継承・回転表Tm・Chart5010背景/カテゴリラベルを検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const row0 = encodeTstTileRowCells([{ kind: "string", stringId: 1 }]);
    const row1 = encodeTstTileRowCells([{ kind: "string", stringId: 2 }]);
    const chartBin = encodeChartDrawableBinary(rt, {
      chartType: 1,
      categories: ["春", "夏"],
      series: [{ name: "売上", values: [20, 80] }],
      chartExtra: {
        chartStyle: ref(70),
        chartNonStyle: ref(71),
        legendStyle: ref(72),
        categoryAxisNonstyles: [ref(73)],
      },
      drawableData: {
        super: {
          geometry: { position: { x: 500, y: 120 }, size: { width: 400, height: 240 }, angle: 30 },
        },
      },
    });

    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(30), ref(80)] } }] },
      {
        id: 30,
        messages: [
          {
            type: 6000,
            data: {
              super: {
                geometry: {
                  position: { x: 80, y: 100 },
                  size: { width: 220, height: 120 },
                  angle: 45,
                },
              },
              tableModel: ref(31),
            },
          },
        ],
      },
      {
        id: 31,
        messages: [
          {
            type: 6001,
            data: {
              numberOfRows: 2,
              numberOfColumns: 1,
              tableStyle: ref(51),
              bodyCellStyle: ref(60),
              baseDataStore: {
                stringTable: ref(32),
                tiles: { tileSize: 256, tiles: [{ tileid: 0, tile: ref(33) }] },
                rowHeaders: { buckets: [ref(34)] },
              },
            },
          },
        ],
      },
      {
        id: 32,
        messages: [
          {
            type: 6005,
            data: {
              listType: 1,
              nextListID: 3,
              entries: [
                { key: 1, refcount: 1, string: "上セル" },
                { key: 2, refcount: 1, string: "無枠セル" },
              ],
            },
          },
        ],
      },
      {
        id: 33,
        messages: [
          {
            type: 6002,
            data: {
              rowInfos: [
                {
                  tileRowIndex: 0,
                  cellCount: 1,
                  storageVersion: 5,
                  cellStorageBuffer: row0.cellStorageBuffer,
                  cellOffsets: row0.cellOffsets,
                },
                {
                  tileRowIndex: 1,
                  cellCount: 1,
                  storageVersion: 5,
                  cellStorageBuffer: row1.cellStorageBuffer,
                  cellOffsets: row1.cellOffsets,
                },
              ],
            },
          },
        ],
      },
      {
        id: 34,
        messages: [
          {
            type: 6006,
            data: { headers: [{ index: 1, size: 60, cellStyle: ref(61) }] },
          },
        ],
      },
      // 親 TableStyle (bandedRows=false) → 子 TableStyle が継承
      {
        id: 50,
        messages: [
          {
            type: 6003,
            data: {
              tableProperties: {
                bandedRows: false,
                bandedFill: { color: { r: 0.9, g: 0.9, b: 0.9, a: 1 } },
              },
            },
          },
        ],
      },
      {
        id: 51,
        messages: [
          {
            type: 6003,
            data: { super: { parent: ref(50) }, tableProperties: {} },
          },
        ],
      },
      // 親 CellStyle: 4辺すべて赤罫線
      {
        id: 60,
        messages: [
          {
            type: 6004,
            data: {
              cellProperties: {
                topStroke: { color: { r: 1, g: 0, b: 0, a: 1 }, width: 2, pattern: { type: 1 } },
                rightStroke: { color: { r: 1, g: 0, b: 0, a: 1 }, width: 2, pattern: { type: 1 } },
                bottomStroke: { color: { r: 1, g: 0, b: 0, a: 1 }, width: 2, pattern: { type: 1 } },
                leftStroke: { color: { r: 1, g: 0, b: 0, a: 1 }, width: 2, pattern: { type: 1 } },
              },
            },
          },
        ],
      },
      // 子 CellStyle (行1): 4辺とも TSDEmptyPattern で親罫線をクリア & cellFill: {} (明示透過) & textWrap=false & padding
      {
        id: 61,
        messages: [
          {
            type: 6004,
            data: {
              super: { parent: ref(60) },
              cellProperties: {
                cellFill: {},
                textWrap: false,
                padding: { left: 14, top: 10, right: 14, bottom: 10 },
                topStroke: { pattern: { type: 2 } },
                rightStroke: { pattern: { type: 2 } },
                bottomStroke: { pattern: { type: 2 } },
                leftStroke: { pattern: { type: 2 } },
              },
            },
          },
        ],
      },
      // 5010 / 5014 / 5013 / 5016 (Chart)
      {
        id: 70,
        messages: [
          {
            type: 5010,
            data: {
              tschchartinfodefaultbackgroundfill: { color: { r: 0.96, g: 0.98, b: 1, a: 1 } },
              tschchartinfodefaultshowborder: true,
              tschchartinfodefaultborderstroke: {
                color: { r: 0.2, g: 0.3, b: 0.4, a: 1 },
                width: 3,
                pattern: { type: 1 },
              },
              tschchartinfodefaulttitlecolor: { r: 0.8, g: 0.1, b: 0.1, a: 1 },
            },
          },
        ],
      },
      {
        id: 71,
        messages: [
          {
            type: 5014,
            data: {
              tschchartinfodefaulttitle: "季節売上",
              tschchartinfodefaultshowtitle: true,
              tschchartinfodefaultshowlegend: true,
            },
          },
        ],
      },
      {
        id: 72,
        messages: [
          {
            type: 5013,
            data: {
              tschlegendmodeldefaultfill: { color: { r: 1, g: 1, b: 0.9, a: 1 } },
              tschlegendmodeldefaultstroke: {
                color: { r: 0, g: 0, b: 0, a: 1 },
                width: 1,
                pattern: { type: 1 },
              },
            },
          },
        ],
      },
      {
        id: 73,
        messages: [
          {
            type: 5016,
            data: { tschchartaxiscategoryshowlabels: false },
          },
        ],
      },
      { id: 80, messages: [{ type: 5021, binary: chartBin }] },
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);

    const tbl = doc.scenes[0].items.find((i) => i.kind === "table");
    assert.ok(tbl);
    assert.equal(tbl.alternatingRows, false);
    assert.equal(tbl.angle, 45);
    const tblCs00 = requireValue(tbl.cellStyles?.[0]?.[0], "tbl.cellStyles[0][0]");
    const tblCs10 = requireValue(tbl.cellStyles?.[1]?.[0], "tbl.cellStyles[1][0]");
    assert.deepEqual(Object.keys(requireValue(tblCs00.borders, "tblCs00.borders")), [
      "top",
      "right",
      "bottom",
      "left",
    ]);
    assert.deepEqual(tblCs10.borders, {});
    assert.equal(tblCs10.transparentFill, true);
    assert.equal(tblCs10.textWrap, false);
    assert.deepEqual(tblCs10.padding, { left: 14, top: 10, right: 14, bottom: 10 });

    const cht = doc.scenes[0].items.find((i) => i.kind === "chart");
    assert.ok(cht);
    assert.equal(cht.angle, 30);
    assert.equal(cht.chart.showCategoryAxisLabels, false);
    assert.equal(cht.chart.titleColor, "rgba(204, 26, 26, 1)");
    assert.equal(
      (cht.chart.backgroundFill as { fillColor?: string }).fillColor,
      "rgba(245, 250, 255, 1)",
    );
    assert.equal(
      (cht.chart.legendFill as { fillColor?: string }).fillColor,
      "rgba(255, 255, 229, 1)",
    );

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);
    const pdfLatin1 = new TextDecoder("latin1").decode(pdfRes.pdfBytes);
    // 回転テーブル (45度) テキスト層 Tm: cos45=0.71, sin45=0.71
    assert.equal(/0\.71 0\.71 -0\.71 0\.71 [\d.-]+ [\d.-]+ Tm/.test(pdfLatin1), true);
    // showCategoryAxisLabels: false により "春"/"夏" は描画されない
    assert.equal(
      ops.some((o) => o.type === "fillText" && o.text === "春"),
      false,
    );
    // タイトル色・チャート背景・凡例背景が描画される
    const titleOp = requireValue(
      ops.find((o) => o.type === "fillText" && o.text === "季節売上"),
      "titleOp",
    );
    assert.equal(titleOp.fillStyle, "rgba(204, 26, 26, 1)");
    assert.ok(ops.some((o) => o.type === "fillRect" && o.fillStyle === "rgba(245, 250, 255, 1)"));
    assert.ok(ops.some((o) => o.type === "fillRect" && o.fillStyle === "rgba(255, 255, 229, 1)"));
    // 回転チャート (30度) の rotate
    assert.ok(
      ops.some((o) => o.type === "rotate" && Math.abs(o.rad - (-30 * Math.PI) / 180) < 1e-9),
    );
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Spec Wave 2e: 実Protobuf TST TableStyle(6003)グリッド罫線・StrokeSidecar(6305/6306)・tableNameタイトルを検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(50)] } }] },
      {
        id: 40,
        messages: [
          {
            type: 6003,
            data: {
              tableProperties: {
                bandedRows: false,
                vStrokesVisible: false,
                hStrokesVisible: true,
                hrSeparatorVisible: true,
                tableBorderVisible: true,
                headerRowSeparatorStroke: {
                  color: { r: 0.8, g: 0.1, b: 0.1, a: 1 },
                  width: 3,
                  pattern: { type: 1 },
                },
                tableBodyHorizontalStroke: {
                  color: { r: 0.2, g: 0.4, b: 0.8, a: 1 },
                  width: 1.5,
                  pattern: { type: 1 },
                },
              },
            },
          },
        ],
      },
      {
        id: 41,
        messages: [
          {
            type: 6306,
            data: {
              rowColumnIndex: 1,
              strokeRuns: [
                {
                  origin: 0,
                  length: 2,
                  order: 1,
                  stroke: {
                    color: { r: 0.5, g: 0.5, b: 0.5, a: 1 },
                    width: 1,
                    pattern: { type: 1 },
                  },
                },
                {
                  origin: 1,
                  length: 1,
                  order: 5,
                  stroke: {
                    color: { r: 0.1, g: 0.7, b: 0.2, a: 1 },
                    width: 4,
                    pattern: { type: 1 },
                  },
                },
              ],
            },
          },
        ],
      },
      {
        id: 42,
        messages: [
          {
            type: 6305,
            data: {
              maxOrder: 5,
              columnCount: 2,
              rowCount: 3,
              bottomRowStrokeLayers: [ref(41)],
            },
          },
        ],
      },
      {
        id: 43,
        messages: [
          {
            type: 3015,
            data: {
              shapeProperties: {
                fill: { color: { r: 0.1, g: 0.2, b: 0.5, a: 1 } },
              },
            },
          },
        ],
      },
      {
        id: 44,
        messages: [
          {
            type: 2022,
            data: {
              charProperties: {
                fontSize: 20,
                bold: true,
                fontColor: { r: 1, g: 1, b: 1, a: 1 },
              },
            },
          },
        ],
      },
      {
        id: 450,
        messages: [
          {
            type: 6005,
            data: {
              entries: [
                { key: 1, string: "H1" },
                { key: 2, string: "H2" },
                { key: 3, string: "A1" },
                { key: 4, string: "A2" },
                { key: 5, string: "B1" },
                { key: 6, string: "B2" },
              ],
            },
          },
        ],
      },
      {
        id: 45,
        messages: [
          {
            type: 6002,
            data: {
              rowInfos: [
                {
                  tileRowIndex: 0,
                  ...encodeTstTileRowCells([
                    { kind: "string", stringId: 1 },
                    { kind: "string", stringId: 2 },
                  ]),
                },
                {
                  tileRowIndex: 1,
                  ...encodeTstTileRowCells([
                    { kind: "string", stringId: 3 },
                    { kind: "string", stringId: 4 },
                  ]),
                },
                {
                  tileRowIndex: 2,
                  ...encodeTstTileRowCells([
                    { kind: "string", stringId: 5 },
                    { kind: "string", stringId: 6 },
                  ]),
                },
              ],
            },
          },
        ],
      },
      {
        id: 46,
        messages: [
          {
            type: 6001,
            data: {
              tableStyle: ref(40),
              strokeSidecar: ref(42),
              numberOfRows: 3,
              numberOfColumns: 2,
              numberOfHeaderRows: 1,
              tableNameEnabled: true,
              tableName: "月次推移",
              tableNameHeight: 36,
              tableNameBorderEnabled: true,
              tableNameShapeStyle: ref(43),
              tableNameStyle: ref(44),
              baseDataStore: {
                stringTable: ref(450),
                tiles: { tileSize: 256, tiles: [{ tileid: 0, tile: ref(45) }] },
              },
            },
          },
        ],
      },
      {
        id: 50,
        messages: [
          {
            type: 6000,
            data: {
              super: {
                geometry: { position: { x: 80, y: 100 }, size: { width: 400, height: 216 } },
              },
              tableModel: ref(46),
            },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    const tbl = doc.scenes[0].items.find((i) => i.kind === "table");
    assert.ok(tbl);
    assert.equal(tbl.tableNameEnabled, true);
    assert.equal(tbl.tableName, "月次推移");
    assert.equal(tbl.tableNameHeight, 36);
    assert.equal(tbl.tableNameBorderEnabled, true);
    // bodyTargetH = 216 - 36 = 180 -> 3 rows of 60
    assert.equal(
      Math.round(requireValue(tbl.rowHeights, "tbl.rowHeights").reduce((s, h) => s + h, 0)),
      180,
    );
    // Header bottom = headerRowSeparatorStroke (width 3)
    assert.equal(tbl.cellStyles?.[0]?.[0]?.borders?.bottom?.width, 3);
    // Interior vertical suppressed by vStrokesVisible: false
    assert.equal(tbl.cellStyles?.[1]?.[0]?.borders?.right, undefined);
    // StrokeSidecar order 5 wins on (1, 1) bottom border (width 4) over order 1 (width 1)
    assert.equal(tbl.cellStyles?.[1]?.[0]?.borders?.bottom?.width, 1);
    assert.equal(tbl.cellStyles?.[1]?.[1]?.borders?.bottom?.width, 4);

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "月次推移"));
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Spec Wave 2f: 実Protobuf ImageArchive(3005)調整画像・InstantAlpha・Movie(3007)audioOnly・ImageFill.tint・phase・ContactShadowを検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;
  globalThis.createImageBitmap = () => Promise.resolve({ width: 64, height: 64, close() {} });

  try {
    const rawPng = makeMinimalPngBytes();
    const adjustedPng = concatBytes([rawPng, new Uint8Array([1, 2, 3, 4])]);
    const audioPng = concatBytes([rawPng, new Uint8Array([5, 6, 7])]);
    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(60), ref(61), ref(62)] } }] },
      {
        id: 50,
        messages: [
          {
            type: 3015,
            data: {
              shapeProperties: {
                fill: {
                  image: {
                    imagedata: { identifier: 201 },
                    technique: 3,
                    tint: { r: 1, g: 0, b: 0, a: 0.25 },
                  },
                },
                stroke: {
                  color: { r: 0, g: 0, b: 0, a: 1 },
                  width: 2,
                  pattern: { type: 0, phase: 4.5, pattern: [10, 4] },
                },
                shadow: {
                  type: 1,
                  isEnabled: true,
                  color: { r: 0, g: 0, b: 0, a: 0.5 },
                  radius: 6,
                  contactShadow: { height: 0.25, offset: 8 },
                },
              },
            },
          },
        ],
      },
      {
        id: 60,
        messages: [
          {
            type: 3005,
            data: {
              super: {
                geometry: { position: { x: 50, y: 60 }, size: { width: 120, height: 90 } },
              },
              data: { identifier: 201 },
              adjustedImageData: { identifier: 202 },
              instantAlphaPath: {
                elements: [
                  { type: 1, points: [{ x: 10, y: 10 }] },
                  { type: 2, points: [{ x: 110, y: 10 }] },
                  { type: 2, points: [{ x: 110, y: 80 }] },
                  { type: 5, points: [] },
                ],
              },
            },
          },
        ],
      },
      {
        id: 61,
        messages: [
          {
            type: 3007,
            data: {
              super: {
                geometry: { position: { x: 220, y: 60 }, size: { width: 100, height: 100 } },
              },
              audioOnly: true,
              audioOnlyImageData: { identifier: 203 },
            },
          },
        ],
      },
      {
        id: 62,
        messages: [
          {
            type: 3004,
            data: {
              super: {
                geometry: { position: { x: 400, y: 60 }, size: { width: 160, height: 100 } },
              },
              style: ref(50),
              strokePatternOffsetDistance: 3.5,
              pathsource: {
                bezierPathSource: {
                  naturalSize: { width: 160, height: 100 },
                  path: {
                    elements: [
                      { type: 1, points: [{ x: 0, y: 0 }] },
                      { type: 2, points: [{ x: 160, y: 0 }] },
                      { type: 2, points: [{ x: 160, y: 100 }] },
                      { type: 2, points: [{ x: 0, y: 100 }] },
                      { type: 5, points: [] },
                    ],
                  },
                },
              },
            },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, {
      iwaFiles: { "Document.iwa": iwa },
      extraFiles: {
        "Data/raw-201.png": rawPng,
        "Data/adj-202.png": adjustedPng,
        "Data/audio-203.png": audioPng,
      },
    });

    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    const items = doc.scenes[0].items;
    const imgItem = requireItem(items, "image", (i) => Boolean(i.instantAlphaPath));
    assert.ok(imgItem);
    assert.equal(imgItem.bytes?.length, adjustedPng.length);
    const audioItem = requireItem(items, "image", (i) => !i.instantAlphaPath);
    assert.ok(audioItem);
    assert.equal(audioItem.bytes?.length, audioPng.length);
    const shpItem = items.find((i) => i.kind === "shape");
    assert.ok(shpItem);
    assert.equal(shpItem.shapeStyle.fillImage?.tint, "rgba(255, 0, 0, 0.25)");
    assert.equal(shpItem.shapeStyle.dashOffset, 3.5);
    assert.equal(shpItem.shapeStyle.shadow?.type, "contact");
    assert.equal(shpItem.shapeStyle.shadow?.contactHeight, 0.25);

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);
    assert.ok(ops.some((o) => o.type === "ellipse" && o.y === 168));
    assert.ok(ops.some((o) => o.type === "fillRect" && o.fillStyle === "rgba(255, 0, 0, 0.25)"));
    assert.ok(ops.some((o) => o.type === "stroke" && o.lineDashOffset === 3.5));
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
    globalThis.createImageBitmap = originalCreateImageBitmap;
  }
});

test("Spec Wave 2g: 実Protobuf TSWP グラデ文字・単語装飾・段落罫線・タブ揃え+decimalTab・List幾何・RubyField(2042)を検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(80)] } }] },
      {
        id: 70,
        messages: [
          {
            type: 2023,
            data: {
              labelTypes: [1],
              indents: [0],
              textIndents: [24],
              geometries: [{ scale: 0.75, baselineOffset: 3.5, scaleWithText: true }],
            },
          },
        ],
      },
      {
        id: 71,
        messages: [
          {
            type: 2022,
            data: {
              charProperties: { fontSize: 20 },
              paraProperties: {
                listStyle: ref(70),
                borders: 3,
                ruleWidth: 2,
                ruleOffset: { x: 4, y: 2 },
                stroke: {
                  color: { r: 0, g: 0.5, b: 1, a: 1 },
                  width: 2,
                  pattern: { type: 1 },
                },
                decimalTab: ".",
                tabs: {
                  tabs: [{ position: 260, alignment: 3, leader: "." }],
                },
              },
            },
          },
        ],
      },
      {
        id: 72,
        messages: [
          {
            type: 2021,
            data: {
              charProperties: {
                underline: 1,
                wordUnderline: true,
                strikethru: 1,
                wordStrikethru: true,
                tsdFill: {
                  gradient: {
                    type: 0,
                    stops: [
                      { color: { r: 1, g: 0, b: 0, a: 1 }, fraction: 0 },
                      { color: { r: 0, g: 0, b: 1, a: 1 }, fraction: 1 },
                    ],
                  },
                },
              },
            },
          },
        ],
      },
      {
        id: 73,
        messages: [
          {
            type: 2042,
            data: { rubyText: "かんじ" },
          },
        ],
      },
      {
        id: 75,
        messages: [
          {
            type: 2001,
            data: {
              text: ["漢字 foo\t12.5"],
              tableParaStyle: { entries: [{ characterIndex: 0, object: ref(71) }] },
              tableCharStyle: {
                entries: [{ characterIndex: 0, object: ref(72) }, { characterIndex: 8 }],
              },
              tableListStyle: { entries: [{ characterIndex: 0, object: ref(70) }] },
              tableParaData: { entries: [{ characterIndex: 0, first: 0 }] },
              tableRubyfield: {
                entries: [{ characterIndex: 0, object: ref(73) }, { characterIndex: 2 }],
              },
            },
          },
        ],
      },
      {
        id: 80,
        messages: [
          {
            type: 2011,
            data: {
              isTextBox: true,
              super: {
                geometry: { position: { x: 100, y: 100 }, size: { width: 500, height: 200 } },
              },
              ownedStorage: ref(75),
            },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    const txt = doc.scenes[0].items.find((i) => i.kind === "text");
    assert.ok(txt);
    const p = txt.paragraphs[0];
    assert.equal(p.paraBorders, 3);
    assert.equal(p.decimalTab, ".");
    assert.equal(p.listMarkerGeometry?.scale, 0.75);
    assert.equal(p.listMarkerGeometry?.baselineOffset, 3.5);
    assert.equal(p.runs[0].rubyText, "かんじ");
    assert.equal(p.runs[0].wordUnderline, true);
    assert.equal(p.runs[0].wordStrikethru, true);
    assert.ok(p.runs[0].textFillGradient);

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "かんじ"));
    assert.ok(ops.some((o) => o.type === "createLinearGradient"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "."));
    assert.ok(ops.some((o) => o.type === "stroke" && o.lineWidth === 2));
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

test("Spec Wave 2h: 監査バグ修正 (tsdFillNull継承保持・strokeNullクリア・enhancedImageData/thumbnailAdjustedフォールバック・deprecated罫線とempty)", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;
  globalThis.createImageBitmap = () => Promise.resolve({ width: 40, height: 40, close() {} });

  try {
    const rawPng = makeMinimalPngBytes();
    const enhPng = concatBytes([rawPng, new Uint8Array([9, 9, 9])]);
    const thumbAdjPng = concatBytes([rawPng, new Uint8Array([7, 7, 7, 7])]);
    const pdfDataBytes = new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF");

    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      {
        id: 3,
        messages: [
          {
            type: 5,
            data: { drawablesZOrder: [ref(10), ref(20), ref(30), ref(40), ref(50)] },
          },
        ],
      },
      // テキスト継承: 親は赤 fontColor + gradient tsdFill + 下罫線、子は tsdFillNull / strokeNull
      {
        id: 11,
        messages: [
          {
            type: 2022,
            data: {
              charProperties: {
                fontSize: 20,
                fontColor: { r: 1, g: 0, b: 0, a: 1 },
                tsdFill: {
                  gradient: {
                    type: 0,
                    stops: [
                      { color: { r: 0, g: 1, b: 0, a: 1 }, fraction: 0 },
                      { color: { r: 0, g: 0, b: 1, a: 1 }, fraction: 1 },
                    ],
                  },
                },
              },
              paraProperties: {
                borders: 2,
                ruleWidth: 3,
                stroke: { color: { r: 0, g: 0, b: 1, a: 1 }, width: 2, pattern: { type: 1 } },
              },
            },
          },
        ],
      },
      {
        id: 12,
        messages: [
          {
            type: 2021,
            data: { charProperties: { tsdFillNull: true } },
          },
        ],
      },
      {
        id: 13,
        messages: [
          {
            type: 2022,
            data: {
              super: { super: { parent: ref(11) } },
              paraProperties: { strokeNull: true },
            },
          },
        ],
      },
      {
        id: 14,
        messages: [
          {
            type: 2001,
            data: {
              text: ["AB\nNoBorder"],
              tableParaStyle: {
                entries: [
                  { characterIndex: 0, object: ref(11) },
                  {
                    characterIndex: 3,
                    object: ref(13),
                  },
                ],
              },
              tableCharStyle: {
                entries: [{ characterIndex: 1, object: ref(12) }, { characterIndex: 2 }],
              },
            },
          },
        ],
      },
      {
        id: 10,
        messages: [
          {
            type: 2011,
            data: {
              isTextBox: true,
              super: {
                geometry: { position: { x: 40, y: 40 }, size: { width: 240, height: 120 } },
              },
              ownedStorage: ref(14),
            },
          },
        ],
      },
      // enhancedImageData フォールバック
      {
        id: 20,
        messages: [
          {
            type: 3005,
            data: {
              super: {
                geometry: { position: { x: 320, y: 40 }, size: { width: 100, height: 80 } },
              },
              data: { identifier: 301 },
              enhancedImageData: { identifier: 302 },
            },
          },
        ],
      },
      // %PDF data + thumbnailAdjustedImageData 優先フォールバック
      {
        id: 30,
        messages: [
          {
            type: 3005,
            data: {
              super: {
                geometry: { position: { x: 450, y: 40 }, size: { width: 100, height: 80 } },
              },
              data: { identifier: 303 },
              thumbnailData: { identifier: 301 },
              thumbnailAdjustedImageData: { identifier: 304 },
            },
          },
        ],
      },
      // deprecatedHeaderRowSeparatorStroke (.stroke と empty: true 継承クリア)
      {
        id: 41,
        messages: [
          {
            type: 6003,
            data: {
              tableProperties: {
                deprecatedHeaderRowSeparatorStroke: {
                  stroke: { color: { r: 0, g: 0.6, b: 0, a: 1 }, width: 2.5, pattern: { type: 1 } },
                },
              },
            },
          },
        ],
      },
      {
        id: 42,
        messages: [
          {
            type: 6003,
            data: {
              super: { super: { parent: ref(41) } },
              tableProperties: {
                deprecatedHeaderRowSeparatorStroke: { empty: true },
              },
            },
          },
        ],
      },
      {
        id: 43,
        messages: [
          {
            type: 6005,
            data: {
              entries: [
                { key: 1, string: "H" },
                { key: 2, string: "B" },
              ],
            },
          },
        ],
      },
      {
        id: 44,
        messages: [
          {
            type: 6002,
            data: {
              rowInfos: [
                { tileRowIndex: 0, ...encodeTstTileRowCells([{ kind: "string", stringId: 1 }]) },
                { tileRowIndex: 1, ...encodeTstTileRowCells([{ kind: "string", stringId: 2 }]) },
              ],
            },
          },
        ],
      },
      {
        id: 45,
        messages: [
          {
            type: 6001,
            data: {
              tableStyle: ref(41),
              numberOfRows: 2,
              numberOfColumns: 1,
              numberOfHeaderRows: 1,
              baseDataStore: {
                stringTable: ref(43),
                tiles: { tileSize: 256, tiles: [{ tileid: 0, tile: ref(44) }] },
              },
            },
          },
        ],
      },
      {
        id: 40,
        messages: [
          {
            type: 6000,
            data: {
              super: {
                geometry: { position: { x: 40, y: 200 }, size: { width: 120, height: 80 } },
              },
              tableModel: ref(45),
            },
          },
        ],
      },
      {
        id: 55,
        messages: [
          {
            type: 6001,
            data: {
              tableStyle: ref(42),
              numberOfRows: 2,
              numberOfColumns: 1,
              numberOfHeaderRows: 1,
              baseDataStore: {
                stringTable: ref(43),
                tiles: { tileSize: 256, tiles: [{ tileid: 0, tile: ref(44) }] },
              },
            },
          },
        ],
      },
      {
        id: 50,
        messages: [
          {
            type: 6000,
            data: {
              super: {
                geometry: { position: { x: 200, y: 200 }, size: { width: 120, height: 80 } },
              },
              tableModel: ref(55),
            },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, {
      iwaFiles: { "Document.iwa": iwa },
      extraFiles: {
        "Data/raw-301.png": rawPng,
        "Data/enh-302.png": enhPng,
        "Data/vec-303.pdf": pdfDataBytes,
        "Data/thumadj-304.png": thumbAdjPng,
      },
    });

    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    const items = doc.scenes[0].items;
    const txt = items.find((i) => i.kind === "text");
    assert.ok(txt);
    assert.ok(txt.paragraphs[0].runs[0].textFillGradient);
    assert.equal(txt.paragraphs[0].runs[1].textFillGradient, null);
    // tsdFillNull: true でも親の赤 fontColor が保持される
    assert.equal(txt.paragraphs[0].runs[1].color, "rgba(255, 0, 0, 1)");
    // 2段目は strokeNull: true で paraBorderStroke が null クリア
    assert.equal(txt.paragraphs[1].paraBorderStroke, null);

    const imgs = items.filter((i) => i.kind === "image");
    assert.equal(imgs[0].bytes?.length, enhPng.length);
    assert.equal(imgs[1].fallbackBytes?.length, thumbAdjPng.length);

    const tbls = items.filter((i) => i.kind === "table");
    assert.equal(tbls[0].cellStyles?.[0]?.[0]?.borders?.bottom?.width, 2.5);
    assert.equal(tbls[1].cellStyles?.[0]?.[0]?.borders?.bottom, undefined);

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);
    // 画像2枚とも drawImage が呼ばれる (%PDF は thumbnailAdjustedImageData へフォールバック)
    assert.equal(ops.filter((o) => o.type === "drawImage").length, 2);
    // strokeNull の段落には青い段落罫線が1回だけ(1段目分のみ)描かれる
    assert.equal(
      ops.filter((o) => o.type === "stroke" && o.strokeStyle === "rgba(0, 0, 255, 1)").length,
      1,
    );
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
    globalThis.createImageBitmap = originalCreateImageBitmap;
  }
});

test("Wire Schema Reality Check: TST.TableModelArchive v5 richTextTable(0x10)・styleTable(0x20/0x40)・mergeOwner.formulaStore・交互行/個別セル背景色を検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  // 実 Keynote v5 cellStorageBuffer (flags: 0x01/0x08/0x10/0x20/0x40/0x1000/0x2000) エンコーダ
  type V5CellSpec = {
    kind: "empty" | "number" | "string" | "richText";
    value?: number;
    stringId?: number;
    richTextId?: number;
    cellStyleId?: number;
    textStyleId?: number;
    baseFmtId?: number;
    numberFmtId?: number;
  };
  const encodeV5RichOrStyledCell = (spec: V5CellSpec) => {
    const parts = [];
    let flags = 0;
    const header = new Uint8Array(12);
    header[0] = 5;
    if (spec.kind === "empty") {
      header[1] = 0;
    } else if (spec.kind === "number") {
      header[1] = 2;
      flags |= 0x01;
      const dec = new Uint8Array(16);
      const dv = new DataView(dec.buffer);
      dv.setUint32(0, (spec.value ?? 0) >>> 0, true);
      dec[14] = (6176 & 0x7f) << 1;
      dec[15] = (6176 >>> 7) & 0x7f;
      parts.push(dec);
    } else if (spec.kind === "string") {
      header[1] = 3;
      flags |= 0x08;
      const b = new Uint8Array(4);
      new DataView(b.buffer).setUint32(0, (spec.stringId ?? 0) >>> 0, true);
      parts.push(b);
    } else if (spec.kind === "richText") {
      header[1] = 9;
      flags |= 0x10;
      const b = new Uint8Array(4);
      new DataView(b.buffer).setUint32(0, (spec.richTextId ?? 0) >>> 0, true);
      parts.push(b);
    }
    if (spec.cellStyleId !== undefined) {
      flags |= 0x20;
      const b = new Uint8Array(4);
      new DataView(b.buffer).setUint32(0, spec.cellStyleId >>> 0, true);
      parts.push(b);
    }
    if (spec.textStyleId !== undefined) {
      flags |= 0x40;
      const b = new Uint8Array(4);
      new DataView(b.buffer).setUint32(0, spec.textStyleId >>> 0, true);
      parts.push(b);
    }
    if (spec.baseFmtId !== undefined) {
      flags |= 0x1000;
      const b = new Uint8Array(4);
      new DataView(b.buffer).setUint32(0, spec.baseFmtId >>> 0, true);
      parts.push(b);
    }
    if (spec.numberFmtId !== undefined) {
      flags |= 0x2000;
      const b = new Uint8Array(4);
      new DataView(b.buffer).setUint32(0, spec.numberFmtId >>> 0, true);
      parts.push(b);
    }
    new DataView(header.buffer).setUint32(8, flags >>> 0, true);
    return concatBytes([header, ...parts]);
  };

  const encodeV5Row = (cellSpecs: Array<V5CellSpec | null>) => {
    const offsets = new Uint16Array(cellSpecs.length);
    const chunks = [];
    let cursor = 0;
    for (let c = 0; c < cellSpecs.length; c++) {
      const spec = cellSpecs[c];
      if (!spec) {
        offsets[c] = 0xffff;
        continue;
      }
      offsets[c] = cursor;
      const rec = encodeV5RichOrStyledCell(spec);
      chunks.push(rec);
      cursor += rec.length;
    }
    return {
      cellStorageBuffer: concatBytes(chunks),
      cellOffsets: new Uint8Array(offsets.buffer, offsets.byteOffset, offsets.byteLength),
    };
  };

  try {
    const r0 = encodeV5Row([
      { kind: "richText", richTextId: 1, cellStyleId: 1, textStyleId: 2 },
      { kind: "string", stringId: 1, cellStyleId: 1, textStyleId: 2 },
      { kind: "empty", cellStyleId: 1 },
    ]);
    const r1 = encodeV5Row([
      { kind: "string", stringId: 2 },
      { kind: "string", stringId: 3, cellStyleId: 3 },
      { kind: "number", value: 32768, numberFmtId: 4 },
    ]);
    const r2 = encodeV5Row([
      { kind: "string", stringId: 5 },
      { kind: "string", stringId: 6 },
      { kind: "string", stringId: 7 },
    ]);

    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3), isSlideNumberVisible: false } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [ref(10)] } }] },
      {
        id: 10,
        messages: [
          {
            type: 6000,
            data: {
              super: {
                geometry: { position: { x: 40, y: 40 }, size: { width: 450, height: 180 } },
              },
              tableModel: ref(11),
            },
          },
        ],
      },
      {
        id: 11,
        messages: [
          {
            type: 6001,
            data: {
              numberOfRows: 3,
              numberOfColumns: 3,
              numberOfHeaderRows: 1,
              tableStyle: ref(20),
              bodyCellStyle: ref(21),
              headerRowStyle: ref(21),
              baseDataStore: {
                tiles: { tileSize: 256, tiles: [{ tileid: 0, tile: ref(12) }] },
                stringTable: ref(13),
                richTextTable: ref(14),
                styleTable: ref(15),
                formatTable: ref(16),
              },
              mergeOwner: {
                formulaStore: {
                  formulas: [
                    {
                      formulaIndex: 0,
                      formula: {
                        aSTNodeArray: {
                          aSTNode: [
                            {
                              aSTNodeType: 67,
                              aSTColonTract: {
                                absoluteColumn: [{ rangeBegin: 1, rangeEnd: 2 }],
                                absoluteRow: [{ rangeBegin: 0 }],
                              },
                            },
                          ],
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        ],
      },
      {
        id: 12,
        messages: [
          {
            type: 6002,
            data: {
              rowInfos: [
                { tileRowIndex: 0, cellCount: 3, ...r0 },
                { tileRowIndex: 1, cellCount: 3, ...r1 },
                { tileRowIndex: 2, cellCount: 3, ...r2 },
              ],
            },
          },
        ],
      },
      {
        id: 13,
        messages: [
          {
            type: 6005,
            data: {
              entries: [
                { key: 1, string: "結合見出し" },
                { key: 2, string: "B1" },
                { key: 3, string: "強調セル" },
                { key: 4, string: "D1" },
                { key: 5, string: "B2" },
                { key: 6, string: "C2" },
                { key: 7, string: "D2" },
              ],
            },
          },
        ],
      },
      {
        id: 14,
        messages: [
          {
            type: 6005,
            data: {
              entries: [{ key: 1, richTextPayload: ref(30) }],
            },
          },
        ],
      },
      {
        id: 16,
        messages: [
          {
            type: 6005,
            data: {
              entries: [{ key: 4, format: { formatType: 256, showThousandsSeparator: true } }],
            },
          },
        ],
      },
      {
        id: 30,
        messages: [
          {
            type: 6218,
            data: {
              cellid: { packedData: 0x00ffffff }, // sentinel cellid → cellStorageBuffer key で解決
              storage: ref(31),
            },
          },
        ],
      },
      {
        id: 31,
        messages: [
          {
            type: 2001,
            data: {
              text: ["10^2"],
              tableCharStyle: {
                entries: [{ characterIndex: 3, object: ref(32) }],
              },
            },
          },
        ],
      },
      {
        id: 32,
        messages: [
          {
            type: 2021,
            data: { charProperties: { superscript: 1 } },
          },
        ],
      },
      {
        id: 15,
        messages: [
          {
            type: 6005,
            data: {
              entries: [
                { key: 1, reference: ref(40) }, // 青ヘッダ塗り
                { key: 2, reference: ref(41) }, // 白文字スタイル (richText の defaultParaStyleId にも適用)
                { key: 3, reference: ref(42) }, // 個別セル赤系塗り
              ],
            },
          },
        ],
      },
      {
        id: 40,
        messages: [
          {
            type: 6004,
            data: { cellProperties: { cellFill: { color: { r: 0.2, g: 0.4, b: 0.8, a: 1 } } } },
          },
        ],
      },
      {
        id: 41,
        messages: [
          {
            type: 2022,
            data: {
              charProperties: {
                fontSize: 22,
                fontColor: { r: 1, g: 1, b: 1, a: 1 },
              },
              paraProperties: { alignment: 2 },
            },
          },
        ],
      },
      {
        id: 42,
        messages: [
          {
            type: 6004,
            data: { cellProperties: { cellFill: { color: { r: 0.9, g: 0.7, b: 0.7, a: 1 } } } },
          },
        ],
      },
      {
        id: 20,
        messages: [
          {
            type: 6003,
            data: {
              tableProperties: {
                bandedRows: true,
                bandedFill: { color: { r: 0.85, g: 0.85, b: 0.85, a: 1 } },
              },
            },
          },
        ],
      },
      // bodyCellStyle: 空 cellFill ({}) → 透過しつつ交互行 bandedFill を維持
      {
        id: 21,
        messages: [
          {
            type: 6004,
            data: { cellProperties: { cellFill: {} } },
          },
        ],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    const tbl = doc.scenes[0].items.find((i) => i.kind === "table");
    assert.ok(tbl);
    assert.equal(tbl.rows[0][0], "10^2");
    assert.equal(tbl.rows[1][2], "32,768");
    const rc00 = requireValue(tbl.richCells?.[0]?.[0], "tbl.richCells[0][0]");
    assert.ok(rc00, "flags & 0x10 の richTextTable セルが抽出されること");
    assert.equal(rc00.paragraphs[0].runs[0].color, "rgba(255, 255, 255, 1)");
    assert.deepEqual(tbl.merges, [{ row: 0, col: 1, rowSpan: 1, colSpan: 2 }]);
    assert.equal(tbl.cellStyles?.[0]?.[0]?.fillColor, "rgba(51, 102, 204, 1)");
    assert.equal(tbl.cellStyles?.[1]?.[1]?.fillColor, "rgba(229, 178, 178, 1)");
    assert.equal(tbl.cellStyles?.[2]?.[0]?.transparentFill, true);
    assert.equal(tbl.cellStyles?.[2]?.[0]?.cellTransparentFill, false);

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);
    // r=0 は青ヘッダ塗り・結合幅 300px、r=1(第1本文行)は個別赤塗りのみで他セルは透過、r=2(第2本文行)は bandedFill
    assert.ok(
      ops.some(
        (o) => o.type === "fillRect" && o.y === 40 && o.fillStyle === "rgba(51, 102, 204, 1)",
      ),
    );
    assert.ok(
      ops.some(
        (o) =>
          o.type === "fillRect" &&
          o.x === 190 &&
          o.y === 40 &&
          o.w === 300 &&
          o.fillStyle === "rgba(51, 102, 204, 1)",
      ),
    );
    assert.ok(
      ops.some(
        (o) => o.type === "fillRect" && o.y === 100 && o.fillStyle === "rgba(229, 178, 178, 1)",
      ),
    );
    assert.ok(
      ops.some(
        (o) => o.type === "fillRect" && o.y === 160 && o.fillStyle === "rgba(217, 217, 217, 1)",
      ),
    );
    assert.equal(
      ops.some((o) => o.type === "fillRect" && o.y === 100 && o.x === 40),
      false,
    );
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});
