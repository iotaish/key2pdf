// tests/diff_keynote_test.ts — Differential Testing 純粋ロジックとレポートテンプレート規約の単体テスト
import assert from "node:assert/strict";
import {
  comparePageTexts,
  compareUrlSets,
  DiffReportBuilder,
  formatTerminalSummary,
  normalizeUrlForComparison,
  parseDiffCliArgs,
  renderDiffReportHtml,
  type SwiftDiffOutput,
  type SwiftPageSide,
} from "../scripts/diff_keynote_lib.ts";

function makeSide(overrides: Partial<SwiftPageSide> = {}): SwiftPageSide {
  return {
    text: "",
    explicitLinks: [],
    detectedLinks: [],
    rawUrlTokens: [],
    widthPt: 960,
    heightPt: 540,
    ...overrides,
  };
}

Deno.test("parseDiffCliArgs: 複数入力・全フラグ・デフォルト値・異常値エラーを正しく処理する", () => {
  const defaults = parseDiffCliArgs(["slides/a.key", "slides/b.key"]);
  assert.deepEqual(defaults.inputs, ["slides/a.key", "slides/b.key"]);
  assert.equal(defaults.cacheDir, ".diff-cache");
  assert.equal(defaults.width, 1280);
  assert.equal(defaults.noOracleCache, false);
  assert.equal(defaults.noBuild, false);
  assert.equal(defaults.strict, false);
  assert.equal(defaults.openReport, false);
  assert.equal(defaults.help, false);

  const parsed = parseDiffCliArgs([
    "--out",
    "/tmp/out",
    "--cache-dir=/tmp/cache",
    "--width",
    "1920",
    "--no-oracle-cache",
    "--oracle-pdf",
    "/tmp/ora.pdf",
    "--no-build",
    "--max-diff-ratio=0.025",
    "--strict",
    "--open",
    "--executable-path",
    "/usr/local/bin/chromium",
    "--",
    "-weird-name.key",
  ]);
  assert.equal(parsed.outDir, "/tmp/out");
  assert.equal(parsed.cacheDir, "/tmp/cache");
  assert.equal(parsed.width, 1920);
  assert.equal(parsed.noOracleCache, true);
  assert.equal(parsed.oraclePdf, "/tmp/ora.pdf");
  assert.equal(parsed.noBuild, true);
  assert.equal(parsed.maxDiffRatio, 0.025);
  assert.equal(parsed.strict, true);
  assert.equal(parsed.openReport, true);
  assert.equal(parsed.executablePath, "/usr/local/bin/chromium");
  assert.deepEqual(parsed.inputs, ["-weird-name.key"]);

  assert.throws(() => parseDiffCliArgs(["--unknown-flag"]), /Unknown option/);
  assert.throws(() => parseDiffCliArgs(["--width", "80"]), /Invalid --width/);
  assert.throws(() => parseDiffCliArgs(["--max-diff-ratio", "1.5"]), /Invalid --max-diff-ratio/);
  assert.throws(() => parseDiffCliArgs(["--out"]), /requires a value/);
});

Deno.test("compareUrlSets: パーセントエンコード同一視・S7型日本語過連結・欠落/余剰を正確に検出する", () => {
  const decodedUrl = "http://localhost:8080/keiyo_add?id=8&code=JE18&name=蘇我駅";
  const encodedUrl =
    "http://localhost:8080/keiyo_add?id=8&code=JE18&name=%E8%98%87%E6%88%91%E9%A7%85";

  assert.equal(normalizeUrlForComparison(decodedUrl), normalizeUrlForComparison(encodedUrl));

  // 一致ケース（Oracle は未エンコード文字、Actual は %エンコード付き明示 Link）
  const matchedRes = compareUrlSets(
    makeSide({ detectedLinks: [decodedUrl] }),
    makeSide({
      explicitLinks: [{ url: encodedUrl }],
      detectedLinks: [encodedUrl],
      rawUrlTokens: [decodedUrl],
    }),
  );
  assert.equal(matchedRes.hasMismatch, false);
  assert.equal(matchedRes.matched.length, 1);
  assert.equal(matchedRes.overConcatenated.length, 0);

  // 過連結ケース（S7 相当: URL の後ろに後続テキストが結合）
  const badToken =
    `${decodedUrl}パラメータ仕組み上，両方の書き方を同時に使用できるが，一般的ではない`;
  const overRes = compareUrlSets(
    makeSide({ detectedLinks: [decodedUrl] }),
    makeSide({
      explicitLinks: [],
      detectedLinks: [badToken],
      rawUrlTokens: [badToken],
    }),
  );
  assert.equal(overRes.hasMismatch, true);
  assert.equal(overRes.overConcatenated.length, 1);
  assert.equal(overRes.overConcatenated[0].oracleUrl, normalizeUrlForComparison(decodedUrl));
  assert.match(overRes.overConcatenated[0].appendedSuffix, /^パラメータ/);
  assert.equal(overRes.onlyInOracle.length, 1);

  // 余剰・欠落ケース
  const diffRes = compareUrlSets(
    makeSide({ explicitLinks: [{ url: "https://example.com/a." }] }),
    makeSide({ explicitLinks: [{ url: "https://example.com/b" }] }),
  );
  assert.equal(diffRes.hasMismatch, true);
  assert.deepEqual(diffRes.onlyInOracle, ["https://example.com/a"]);
  assert.deepEqual(diffRes.onlyInActual, ["https://example.com/b"]);
});

Deno.test("comparePageTexts: NFKC正規化・日本語2-gramリコールと欠落サンプルを算出する", () => {
  const same = comparePageTexts("ＡＰＩ設計　2026年\nGET /items", "API設計 2026年 GET /items");
  assert.equal(same.tokenRecall, 1);
  assert.equal(same.tokenPrecision, 1);
  assert.equal(same.tokenJaccard, 1);
  assert.deepEqual(same.missingSample, []);

  const partial = comparePageTexts(
    "クライアントはHTTPリクエストを送信する",
    "クライアントは送信する",
  );
  assert.ok(partial.tokenRecall < 1);
  assert.ok(partial.missingSample.length > 0);
});

Deno.test("DiffReportBuilder & formatTerminalSummary: 指標集計・閾値判定・ページ数不一致を正しく判定する", () => {
  const swiftDiff: SwiftDiffOutput = {
    oraclePageCount: 2,
    actualPageCount: 2,
    pages: [
      {
        pageNumber: 1,
        widthPx: 1280,
        heightPx: 720,
        mae: 0.004,
        rmse: 0.015,
        diffPixelRatio: 0.01,
        maxChannelDiff: 40,
        ssim: 0.985,
        oracleImage: "pages/p01_oracle.png",
        actualImage: "pages/p01_actual.png",
        diffImage: "pages/p01_diff.png",
        oracleMissing: false,
        actualMissing: false,
        oracle: makeSide({ text: "Slide 1 title" }),
        actual: makeSide({ text: "Slide 1 title" }),
      },
      {
        pageNumber: 2,
        widthPx: 1280,
        heightPx: 720,
        mae: 0.08,
        rmse: 0.16,
        diffPixelRatio: 0.12,
        maxChannelDiff: 255,
        ssim: 0.82,
        oracleImage: "pages/p02_oracle.png",
        actualImage: "pages/p02_actual.png",
        diffImage: "pages/p02_diff.png",
        oracleMissing: false,
        actualMissing: false,
        oracle: makeSide({
          text: "https://example.com/api",
          detectedLinks: ["https://example.com/api"],
        }),
        actual: makeSide({
          text: "https://example.com/api説明文",
          detectedLinks: ["https://example.com/api説明文"],
          rawUrlTokens: ["https://example.com/api説明文"],
        }),
      },
    ],
  };

  const report = DiffReportBuilder.build({
    inputName: "sample.key",
    inputPath: "/tmp/sample.key",
    generatedAt: "2026-12-11T12:00:00.000Z",
    widthPx: 1280,
    swiftDiff,
    consoleErrors: [],
    pageErrors: [],
    maxDiffRatio: 0.05,
  });

  assert.equal(report.passed, false);
  assert.equal(report.linkMismatchPages, 1);
  assert.equal(report.overConcatenatedCount, 1);
  assert.equal(report.maxDiffPixelRatio, 0.12);
  assert.equal(report.minSsim, 0.82);
  assert.equal(report.pages[0].severity, "ok");
  assert.equal(report.pages[1].severity, "fail");
  assert.ok(report.failureReasons.some((r) => r.includes("リンク/URL 不一致")));
  assert.ok(report.failureReasons.some((r) => r.includes("許容上限")));

  const summary = formatTerminalSummary(report, "/tmp/out/index.html");
  assert.match(summary, /\[FAIL\]/);
  assert.match(summary, /P02:/);
  assert.match(summary, /Report HTML: \/tmp\/out\/index\.html/);

  // ページ数不一致判定
  const mismatchReport = DiffReportBuilder.build({
    inputName: "mismatch.key",
    inputPath: "/tmp/mismatch.key",
    generatedAt: "2026-12-11T12:00:00.000Z",
    widthPx: 1280,
    swiftDiff: { oraclePageCount: 3, actualPageCount: 2, pages: [swiftDiff.pages[0]] },
    consoleErrors: [],
    pageErrors: ["ReferenceError: test"],
  });
  assert.equal(mismatchReport.passed, false);
  assert.equal(mismatchReport.pageCountMismatch, true);
  assert.ok(mismatchReport.failureReasons.some((r) => r.includes("ページ数不一致")));
  assert.ok(mismatchReport.failureReasons.some((r) => r.includes("pageerror")));
});

Deno.test("renderDiffReportHtml & diff_report_template.html: 安全なJSON埋め込みとフロントエンド規約準拠を検証する", async () => {
  const templateUrl = new URL("../scripts/diff_report_template.html", import.meta.url);
  const templateHtml = await Deno.readTextFile(templateUrl);

  // フロントエンド規約の静的チェック: div-soup 回避・#id セレクタ禁止・classList/innerHTML 禁止
  assert.equal(/<div[\s>]/i.test(templateHtml), false, "template should not use <div> wrappers");
  assert.match(templateHtml, /<template\s+class="page-card-template">/);

  const styleMatch = /<style>([\s\S]*?)<\/style>/i.exec(templateHtml);
  assert.ok(styleMatch, "style block should exist");
  // CSS の { ... } プロパティ値部分を取り除き、セレクタ部に #id が無いことを検証
  const cssWithoutBlocks = styleMatch[1].replace(/\{[^{}]*\}/g, " ");
  assert.equal(
    /#[A-Za-z_-]/.test(cssWithoutBlocks),
    false,
    "CSS must not contain #id selectors",
  );

  const scriptMatches = [...templateHtml.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)];
  assert.ok(scriptMatches.length >= 2);
  const viewerScript = scriptMatches[scriptMatches.length - 1][1];
  assert.equal(
    /\b(classList|className|innerHTML)\b/.test(viewerScript),
    false,
    "viewer script must use data-* and template cloning instead of classList/className/innerHTML",
  );

  const report = DiffReportBuilder.build({
    inputName: "xss</script>$$&.key",
    inputPath: "/tmp/xss.key",
    generatedAt: "2026-12-11T12:00:00.000Z",
    widthPx: 1280,
    swiftDiff: { oraclePageCount: 0, actualPageCount: 0, pages: [] },
    consoleErrors: [],
    pageErrors: [],
  });
  const html = renderDiffReportHtml(templateHtml, report);
  assert.equal(html.includes("__REPORT_JSON__"), false);
  assert.equal(html.includes("xss<\\/script>$$&.key"), true);
});
