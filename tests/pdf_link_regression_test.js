// tests/pdf_link_regression_test.js — PDF 透明テキスト層の行ブロック分離と URL リンク境界の回帰テスト
import assert from "node:assert/strict";
import { verifyPdfStructure } from "./iwa_test_harness.js";
import "./load_key2pdf.js";

const { PdfBuilder } = globalThis.Key2Pdf;

function toChars(str, width) {
  return [...str].map((ch) => ({ ch, width }));
}

Deno.test("PdfBuilder: 各テキスト行を独立した BT..ET と幅0空白で分離し URL 範囲のみに Link アノテーションを付与する", () => {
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
        runs: [{
          fontSize: 48,
          isMono: false,
          chars: toChars("仕組み上，両方の書き方を同時に使用できるが，一般的ではない．", 48),
        }],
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
