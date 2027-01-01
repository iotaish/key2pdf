// tests/pdf_link_regression_test.ts — PDF 透明テキスト層の行ブロック分離と URL リンク境界・図形ハイパーリンクの回帰テスト
import assert from "node:assert/strict";
import { test } from "bun:test";
import { CanvasRenderer, PdfBuilder, RichKeynoteExtractor } from "../src/index.ts";
import {
  buildIwaBytes,
  buildKeyContainer,
  createSpyCanvasClass,
  loadRealIworkRuntime,
  makeMinimalPngBytes,
  verifyPdfStructure,
} from "./iwa_test_harness.ts";

const ref = (id: number | bigint) => ({ identifier: BigInt(id) });

function toChars(str: string, width: number) {
  return [...str].map((ch) => ({ ch, width }));
}

test("PdfBuilder: 各テキスト行を独立した BT..ET と幅0空白で分離し URL 範囲のみに Link アノテーションを付与する", () => {
  const url = "http://localhost:8080/keiyo_add?id=8&code=JE18&name=蘇我駅";
  const page = {
    jpegBytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    pixelWidth: 1920,
    pixelHeight: 1080,
    pageWidthPt: 960,
    pageHeightPt: 540,
    sceneWidth: 1920,
    sceneHeight: 1080,
    textLines: [
      {
        x: 184,
        y: 386,
        runs: [{ fontSize: 48, isMono: false, chars: toChars(url, 28) }],
      },
      {
        x: 1208,
        y: 490,
        runs: [{ fontSize: 48, isMono: false, chars: toChars("パラメータ", 48) }],
      },
      {
        x: 101,
        y: 999,
        runs: [
          {
            fontSize: 48,
            isMono: false,
            chars: toChars("仕組み上，両方の書き方を同時に使用できるが，一般的ではない．", 48),
          },
        ],
      },
    ],
  };

  const pdfBytes = PdfBuilder.buildFromJpegPages([page]);
  verifyPdfStructure(pdfBytes);

  const latin1 = new TextDecoder("latin1").decode(pdfBytes);

  // 各テキスト行が個別の BT..ET で分離されていること (3 行 -> 3 ブロック)
  const btCount = (latin1.match(/\bBT\n/g) || []).length;
  const etCount = (latin1.match(/\bET\n/g) || []).length;
  assert.equal(btCount, 3);
  assert.equal(etCount, 3);

  // URL アノテーションが 1 件だけ生成され、後続の日本語ボックスを巻き込んでいないこと
  const uriMatches = [...latin1.matchAll(/\/URI \(([^)]+)\)/g)].map((m) => m[1]);
  assert.equal(uriMatches.length, 1);
  assert.equal(
    uriMatches[0],
    "http://localhost:8080/keiyo_add?id=8&code=JE18&name=%E8%98%87%E6%88%91%E9%A7%85",
  );
  assert.equal(uriMatches[0].includes("パラメータ"), false);
  assert.equal(uriMatches[0].includes("仕組み"), false);
  assert.equal(latin1.includes("/Annots ["), true);
  assert.equal(latin1.includes("/Subtype /Link"), true);
});

test("PdfBuilder: 異なる文字幅の '/' を含むURLでも TJ 水平補正による分断を発生させない", () => {
  const sampleUrl = "https://example.org/org/repo/HEAD/install.sh";
  const page = {
    jpegBytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    pixelWidth: 1920,
    pixelHeight: 1080,
    pageWidthPt: 960,
    pageHeightPt: 540,
    sceneWidth: 1920,
    sceneHeight: 1080,
    textLines: [
      {
        x: 100,
        y: 120,
        // 先に出現する狭いプロポーショナル '/' (幅 277/1000 em)
        runs: [
          {
            fontSize: 20,
            isMono: false,
            chars: toChars("a/b", 10).map((c) => (c.ch === "/" ? { ch: "/", width: 5.54 } : c)),
          },
        ],
      },
      {
        x: 100,
        y: 220,
        // 後に出現する広い等幅 '/' (幅 600/1000 em) を含む URL
        runs: [
          {
            fontSize: 20,
            isMono: false,
            chars: toChars(sampleUrl, 12),
          },
        ],
      },
    ],
  };

  const pdfBytes = PdfBuilder.buildFromJpegPages([page]);
  verifyPdfStructure(pdfBytes);

  const latin1 = new TextDecoder("latin1").decode(pdfBytes);
  // 2 行目の TJ 内に大きな水平位置補正値 (>= 20) が挿入されていないこと
  const tjLines = [...latin1.matchAll(/\[([^\]]+)\] TJ/g)].map((m) => m[1]);
  const urlTj = tjLines.find((t) => t.length > 40);
  assert.ok(urlTj, "URL 用の TJ 出力が存在すること");
  const bigAdjustments = [...urlTj.matchAll(/>(-?\d+)</g)]
    .map((m) => Math.abs(Number(m[1])))
    .filter((n) => n >= 20);
  assert.deepEqual(bigAdjustments, []);

  // 明示的 Link アノテーションも完全な URL で保持されること
  const uriMatches = [...latin1.matchAll(/\/URI \(([^)]+)\)/g)].map((m) => m[1]);
  assert.deepEqual(uriMatches, [sampleUrl]);
});

test("RichKeynoteExtractor & CanvasRenderer: TSD.DrawableArchive.hyperlinkUrl (図形・テキストボックス・画像・回転・グループ) を PDF Link アノテーションへ反映する", async () => {
  const rt = await loadRealIworkRuntime();
  const pngBytes = makeMinimalPngBytes();
  const iwa = buildIwaBytes(rt, [
    { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
    { id: 2, messages: [{ type: 4, data: { slide: ref(3), isSlideNumberVisible: false } }] },
    {
      id: 3,
      messages: [
        {
          type: 5,
          data: { drawablesZOrder: [ref(10), ref(11), ref(12), ref(13), ref(14)] },
        },
      ],
    },
    // 10: 図形 (2011) + hyperlinkUrl + 塗りスタイル
    {
      id: 10,
      messages: [
        {
          type: 2011,
          data: {
            super: {
              super: {
                geometry: {
                  position: { x: 100, y: 100 },
                  size: { width: 200, height: 100 },
                  angle: 0,
                },
                hyperlinkUrl: "https://example.com/shape",
              },
              style: ref(20),
            },
            isTextBox: false,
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
            super: {
              shapeProperties: { fill: { color: { r: 0.2, g: 0.4, b: 0.8, a: 1 } } },
            },
          },
        },
      ],
    },
    // 11: テキストボックス (2011, isTextBox: true) + hyperlinkUrl (本文に URL なし)
    {
      id: 11,
      messages: [
        {
          type: 2011,
          data: {
            super: {
              super: {
                geometry: {
                  position: { x: 400, y: 100 },
                  size: { width: 300, height: 80 },
                  angle: 0,
                },
                hyperlinkUrl: "https://example.com/textbox",
              },
            },
            ownedStorage: ref(21),
            isTextBox: true,
          },
        },
      ],
    },
    { id: 21, messages: [{ type: 2001, data: { text: ["Click Here"] } }] },
    // 12: 画像 (3005) + hyperlinkUrl (TSD.ImageArchive.super === TSD.DrawableArchive)
    {
      id: 12,
      messages: [
        {
          type: 3005,
          data: {
            super: {
              geometry: {
                position: { x: 100, y: 300 },
                size: { width: 240, height: 160 },
                angle: 0,
              },
              hyperlinkUrl: "https://example.com/image",
            },
            data: ref(901),
          },
        },
      ],
    },
    // 13: 回転図形 (angle: 45) + hyperlinkUrl
    {
      id: 13,
      messages: [
        {
          type: 2011,
          data: {
            super: {
              super: {
                geometry: {
                  position: { x: 500, y: 300 },
                  size: { width: 100, height: 100 },
                  angle: 45,
                },
                hyperlinkUrl: "https://example.com/rotated",
              },
              style: ref(20),
            },
            isTextBox: false,
          },
        },
      ],
    },
    // 14: グループ (3008) + hyperlinkUrl
    {
      id: 14,
      messages: [
        {
          type: 3008,
          data: {
            super: {
              geometry: {
                position: { x: 800, y: 200 },
                size: { width: 180, height: 120 },
                angle: 0,
              },
              hyperlinkUrl: "https://example.com/group",
            },
            children: [ref(15)],
          },
        },
      ],
    },
    {
      id: 15,
      messages: [
        {
          type: 2011,
          data: {
            super: {
              super: {
                geometry: { position: { x: 0, y: 0 }, size: { width: 180, height: 120 }, angle: 0 },
              },
              style: ref(20),
            },
            isTextBox: false,
          },
        },
      ],
    },
  ]);

  const keyBytes = await buildKeyContainer(rt, {
    iwaFiles: { "Document.iwa": iwa },
    extraFiles: { "Data/img-901.png": pngBytes },
  });
  const doc = await RichKeynoteExtractor.extractDocument(keyBytes);

  const prevOffscreen = globalThis.OffscreenCanvas;
  const prevCreateImageBitmap = globalThis.createImageBitmap;
  const { SpyCanvas } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;
  globalThis.createImageBitmap = (() =>
    Promise.resolve({ width: 1, height: 1, close() {} })) as unknown as typeof createImageBitmap;
  try {
    const res = await CanvasRenderer.renderDocumentToPdf(doc, { keyBytes });
    assert.equal(res.ok, true);
    assert.ok(res.pdfBytes);
    verifyPdfStructure(res.pdfBytes);
    const latin1 = new TextDecoder("latin1").decode(res.pdfBytes);
    const annotMatches = [
      ...latin1.matchAll(
        /\/Subtype \/Link \/Rect \[([^\]]+)\] \/Border \[0 0 0\] \/A << \/S \/URI \/URI \(([^)]+)\) >>/g,
      ),
    ].map((m) => ({ rect: m[1].split(" ").map(Number), uri: m[2] }));

    const byUri = new Map(annotMatches.map((a) => [a.uri, a.rect]));
    assert.deepEqual([...byUri.keys()].sort(), [
      "https://example.com/group",
      "https://example.com/image",
      "https://example.com/rotated",
      "https://example.com/shape",
      "https://example.com/textbox",
    ]);
    // 1920x1080 -> 960x540 pt (scale 0.5): shape (100,100,200,100) -> [50, 440, 150, 490]
    assert.deepEqual(byUri.get("https://example.com/shape"), [50, 440, 150, 490]);
    assert.deepEqual(byUri.get("https://example.com/textbox"), [200, 450, 350, 490]);
    assert.deepEqual(byUri.get("https://example.com/image"), [50, 310, 170, 390]);
    assert.deepEqual(byUri.get("https://example.com/group"), [400, 380, 490, 440]);
    // 回転 45 度の 100x100 ボックス (pt 上で 50x50) は外接矩形が 50*sqrt(2) ≈ 70.71 幅になる
    const rotRect = byUri.get("https://example.com/rotated");
    assert.ok(rotRect);
    assert.ok(rotRect[2] - rotRect[0] > 70 && rotRect[2] - rotRect[0] < 72);
    assert.ok(rotRect[3] - rotRect[1] > 70 && rotRect[3] - rotRect[1] < 72);
  } finally {
    globalThis.OffscreenCanvas = prevOffscreen;
    globalThis.createImageBitmap = prevCreateImageBitmap;
  }
});
