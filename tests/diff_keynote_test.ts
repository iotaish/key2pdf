// tests/diff_keynote_test.ts — Differential Testing 純粋ロジックとレポートテンプレート規約の単体テスト
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "bun:test";
import {
  assignUniqueDeckSlugs,
  compareCorpusWithBaseline,
  comparePageTexts,
  compareUrlSets,
  CorpusReportBuilder,
  DiffReportBuilder,
  formatCorpusTerminalSummary,
  formatTerminalSummary,
  normalizeUrlForComparison,
  parseDiffCliArgs,
  renderCorpusReportHtml,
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

test("parseDiffCliArgs: 複数入力・全フラグ・デフォルト値・異常値エラーを正しく処理する", () => {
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

test("compareUrlSets: パーセントエンコード同一視・S7型日本語過連結・欠落/余剰を正確に検出する", () => {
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
  const badToken = `${decodedUrl}パラメータ仕組み上，両方の書き方を同時に使用できるが，一般的ではない`;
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

test("comparePageTexts: NFKC正規化・日本語2-gramリコールと欠落サンプルを算出する", () => {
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

test("DiffReportBuilder & formatTerminalSummary: 指標集計・閾値判定・ページ数不一致を正しく判定する", () => {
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

function assertTemplateConventions(templateHtml: string, requiredTemplateClass: string) {
  assert.equal(/<div[\s>]/i.test(templateHtml), false, "template should not use <div> wrappers");
  assert.ok(
    templateHtml.includes(`<template class="${requiredTemplateClass}">`),
    `missing template.${requiredTemplateClass}`,
  );

  const styleMatch = /<style>([\s\S]*?)<\/style>/i.exec(templateHtml);
  assert.ok(styleMatch, "style block should exist");
  const cssWithoutBlocks = styleMatch[1].replace(/\{[^{}]*\}/g, " ");
  assert.equal(/#[A-Za-z_-]/.test(cssWithoutBlocks), false, "CSS must not contain #id selectors");

  const scriptMatches = [...templateHtml.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)];
  assert.ok(scriptMatches.length >= 2);
  const viewerScript = scriptMatches[scriptMatches.length - 1][1];
  assert.equal(
    /\b(classList|className|innerHTML)\b/.test(viewerScript),
    false,
    "viewer script must use data-* and template cloning instead of classList/className/innerHTML",
  );
}

test("renderDiffReportHtml & diff_report_template.html: 安全なJSON埋め込みとフロントエンド規約準拠を検証する", async () => {
  const templateUrl = new URL("../scripts/diff_report_template.html", import.meta.url);
  const templateHtml = await readFile(templateUrl, "utf8");
  assertTemplateConventions(templateHtml, "page-card-template");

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

test("parseDiffCliArgs: コーパス用オプション(-r/--filter/--limit/--fail-fast/--baseline等)と異常値を検証する", () => {
  const defaults = parseDiffCliArgs(["decks/"]);
  assert.equal(defaults.recursive, false);
  assert.equal(defaults.failFast, false);
  assert.equal(defaults.maxRegression, 0.01);
  assert.equal(defaults.timeoutSec, 90);

  const corpusOpts = parseDiffCliArgs([
    "-r",
    "--filter",
    "web|設計",
    "--limit=10",
    "--fail-fast",
    "--baseline",
    ".diff-cache/base.json",
    "--save-baseline=.diff-cache/out.json",
    "--max-regression",
    "0.02",
    "--timeout-sec=180",
    "share/",
  ]);
  assert.equal(corpusOpts.recursive, true);
  assert.equal(corpusOpts.filterPattern, "web|設計");
  assert.equal(corpusOpts.limit, 10);
  assert.equal(corpusOpts.failFast, true);
  assert.equal(corpusOpts.baselinePath, ".diff-cache/base.json");
  assert.equal(corpusOpts.saveBaselinePath, ".diff-cache/out.json");
  assert.equal(corpusOpts.maxRegression, 0.02);
  assert.equal(corpusOpts.timeoutSec, 180);
  assert.deepEqual(corpusOpts.inputs, ["share/"]);

  assert.throws(() => parseDiffCliArgs(["--filter", "["]), /Invalid --filter regex/);
  assert.throws(() => parseDiffCliArgs(["--limit", "0"]), /Invalid --limit/);
  assert.throws(() => parseDiffCliArgs(["--max-regression", "-0.1"]), /Invalid --max-regression/);
  assert.throws(() => parseDiffCliArgs(["--timeout-sec", "5"]), /Invalid --timeout-sec/);
});

test("assignUniqueDeckSlugs: 同名ファイルや深い階層でも衝突しない決定的スラグを割り当てる", () => {
  const assigned = assignUniqueDeckSlugs([
    { absPath: "/Users/test/share/2025年入学/1s/アイデアソン/1.ガイダンス.key" },
    { absPath: "/Users/test/share/2025年入学/1s/プログラミング言語/1.ガイダンス.key" },
    { absPath: "/Users/test/share/2026年入学/1s/プログラミング言語/1.ガイダンス.key" },
    { absPath: "/Users/test/share/2025年入学/a_b/c.key" },
    { absPath: "/Users/test/share/2025年入学/a/b_c.key" },
  ]);

  assert.equal(assigned.length, 5);
  assert.equal(assigned[0].displayPath, "2025年入学/1s/アイデアソン/1.ガイダンス.key");
  assert.equal(assigned[1].displayPath, "2025年入学/1s/プログラミング言語/1.ガイダンス.key");
  assert.equal(assigned[2].displayPath, "2026年入学/1s/プログラミング言語/1.ガイダンス.key");

  const slugs = new Set(assigned.map((a) => a.slug));
  assert.equal(slugs.size, 5, "all slugs must be unique");

  const single = assignUniqueDeckSlugs([{ absPath: "/tmp/foo/deck.key" }]);
  assert.equal(single[0].displayPath, "deck.key");
  assert.equal(single[0].slug, "deck");
});

test("CorpusReportBuilder & compareCorpusWithBaseline: 横断集計・回帰悪化/改善検出・エラー集計を検証する", () => {
  const baseDeck1 = DiffReportBuilder.build({
    inputName: "deck1.key",
    inputPath: "/share/a/deck1.key",
    generatedAt: "2026-12-11T10:00:00.000Z",
    widthPx: 1280,
    swiftDiff: {
      oraclePageCount: 2,
      actualPageCount: 2,
      pages: [
        {
          pageNumber: 1,
          widthPx: 1280,
          heightPx: 720,
          mae: 0.01,
          rmse: 0.02,
          diffPixelRatio: 0.02,
          maxChannelDiff: 40,
          ssim: 0.96,
          oracleImage: "pages/p01_oracle.png",
          actualImage: "pages/p01_actual.png",
          diffImage: "pages/p01_diff.png",
          oracleMissing: false,
          actualMissing: false,
          oracle: makeSide({ text: "hello" }),
          actual: makeSide({ text: "hello" }),
        },
        {
          pageNumber: 2,
          widthPx: 1280,
          heightPx: 720,
          mae: 0.04,
          rmse: 0.08,
          diffPixelRatio: 0.1,
          maxChannelDiff: 200,
          ssim: 0.85,
          oracleImage: "pages/p02_oracle.png",
          actualImage: "pages/p02_actual.png",
          diffImage: "pages/p02_diff.png",
          oracleMissing: false,
          actualMissing: false,
          oracle: makeSide({ text: "https://example.com", detectedLinks: ["https://example.com"] }),
          actual: makeSide({ text: "broken", detectedLinks: [] }),
        },
      ],
    },
    consoleErrors: [],
    pageErrors: [],
  });

  const baselineCorpus = CorpusReportBuilder.build({
    suiteName: "share",
    generatedAt: "2026-12-11T10:00:00.000Z",
    widthPx: 1280,
    decks: [
      {
        deckId: "a/deck1.key",
        slug: "a__deck1",
        inputName: "deck1.key",
        inputPath: "/share/a/deck1.key",
        report: baseDeck1,
        reportHtmlRelPath: "decks/a__deck1/index.html",
        reportJsonRelPath: "decks/a__deck1/report.json",
        pagesBaseRelPath: "decks/a__deck1",
      },
    ],
  });

  // 今回: P1 が悪化 (+0.05 > maxRegression=0.01)、P2 は改善 (-0.06 & リンク解消)、さらに新規デッキで実行エラー
  const curDeck1 = DiffReportBuilder.build({
    inputName: "deck1.key",
    inputPath: "/share/a/deck1.key",
    generatedAt: "2026-12-11T11:00:00.000Z",
    widthPx: 1280,
    swiftDiff: {
      oraclePageCount: 2,
      actualPageCount: 2,
      pages: [
        {
          pageNumber: 1,
          widthPx: 1280,
          heightPx: 720,
          mae: 0.03,
          rmse: 0.05,
          diffPixelRatio: 0.07,
          maxChannelDiff: 180,
          ssim: 0.9,
          oracleImage: "pages/p01_oracle.png",
          actualImage: "pages/p01_actual.png",
          diffImage: "pages/p01_diff.png",
          oracleMissing: false,
          actualMissing: false,
          oracle: makeSide({ text: "hello" }),
          actual: makeSide({ text: "he" }),
        },
        {
          pageNumber: 2,
          widthPx: 1280,
          heightPx: 720,
          mae: 0.01,
          rmse: 0.03,
          diffPixelRatio: 0.04,
          maxChannelDiff: 50,
          ssim: 0.95,
          oracleImage: "pages/p02_oracle.png",
          actualImage: "pages/p02_actual.png",
          diffImage: "pages/p02_diff.png",
          oracleMissing: false,
          actualMissing: false,
          oracle: makeSide({ text: "https://example.com", detectedLinks: ["https://example.com"] }),
          actual: makeSide({
            text: "https://example.com",
            explicitLinks: [{ url: "https://example.com" }],
          }),
        },
      ],
    },
    consoleErrors: [],
    pageErrors: [],
  });

  const currentCorpus = CorpusReportBuilder.build({
    suiteName: "share",
    generatedAt: "2026-12-11T11:00:00.000Z",
    widthPx: 1280,
    decks: [
      {
        deckId: "a/deck1.key",
        slug: "a__deck1",
        inputName: "deck1.key",
        inputPath: "/share/a/deck1.key",
        report: curDeck1,
        reportHtmlRelPath: "decks/a__deck1/index.html",
        reportJsonRelPath: "decks/a__deck1/report.json",
        pagesBaseRelPath: "decks/a__deck1",
      },
      {
        deckId: "b/broken.key",
        slug: "b__broken",
        inputName: "broken.key",
        inputPath: "/share/b/broken.key",
        errorMessage: "timeout",
      },
    ],
    baselineReport: baselineCorpus,
    maxRegression: 0.01,
  });

  assert.equal(currentCorpus.totalDecks, 2);
  assert.equal(currentCorpus.succeededDecks, 1);
  assert.equal(currentCorpus.errorDecks, 1);
  assert.equal(currentCorpus.passed, false);
  assert.equal(currentCorpus.lowTextRecallPages.length, 1);
  assert.equal(
    currentCorpus.topWorstPages[0].diffImageRelPath,
    "decks/a__deck1/pages/p01_diff.png",
  );
  assert.ok(currentCorpus.baselineComparison);
  assert.equal(currentCorpus.baselineComparison.matchedDecks, 1);
  assert.equal(currentCorpus.baselineComparison.regressedPages.length, 1);
  assert.equal(currentCorpus.baselineComparison.regressedPages[0].pageNumber, 1);
  assert.equal(currentCorpus.baselineComparison.improvedPages.length, 1);
  assert.equal(currentCorpus.baselineComparison.improvedPages[0].pageNumber, 2);

  // 単一 DeckDiffReport をベースラインにした場合も突き合わせできる
  const singleBaseCmp = compareCorpusWithBaseline(currentCorpus.decks, baseDeck1, 0.01);
  assert.equal(singleBaseCmp.comparison.matchedDecks, 1);
  assert.equal(singleBaseCmp.comparison.regressedPages.length, 1);

  const summary = formatCorpusTerminalSummary(currentCorpus, "/tmp/suite/index.html");
  assert.match(summary, /\[FAIL\]/);
  assert.match(summary, /regressed=1, improved=1/);
  assert.match(summary, /Dashboard HTML: \/tmp\/suite\/index\.html/);
});

test("renderCorpusReportHtml & diff_corpus_template.html: ダッシュボード埋め込みとフロントエンド規約準拠を検証する", async () => {
  const templateUrl = new URL("../scripts/diff_corpus_template.html", import.meta.url);
  const templateHtml = await readFile(templateUrl, "utf8");
  assertTemplateConventions(templateHtml, "deck-row-template");

  const report = CorpusReportBuilder.build({
    suiteName: "corpus</script>$$&.suite",
    generatedAt: "2026-12-11T12:00:00.000Z",
    widthPx: 1280,
    decks: [],
  });
  const html = renderCorpusReportHtml(templateHtml, report);
  assert.equal(html.includes("__CORPUS_REPORT_JSON__"), false);
  assert.equal(html.includes("corpus<\\/script>$$&.suite"), true);
});
