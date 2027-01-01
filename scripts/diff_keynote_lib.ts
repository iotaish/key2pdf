// scripts/diff_keynote_lib.ts — Keynote 差分検証ツールの純粋ロジック（CLI 引数解析・URL/テキスト比較・集計・HTML 埋め込み）

export interface DiffCliOptions {
  inputs: string[];
  outDir?: string;
  cacheDir: string;
  width: number;
  noOracleCache: boolean;
  oraclePdf?: string;
  noBuild: boolean;
  maxDiffRatio?: number;
  strict: boolean;
  openReport: boolean;
  executablePath?: string;
  recursive: boolean;
  filterPattern?: string;
  limit?: number;
  failFast: boolean;
  baselinePath?: string;
  saveBaselinePath?: string;
  maxRegression: number;
  timeoutSec: number;
  help: boolean;
}

export interface ExtractedLink {
  url: string;
  bounds?: [number, number, number, number];
}

export interface SwiftPageSide {
  text: string;
  explicitLinks: ExtractedLink[];
  detectedLinks: string[];
  rawUrlTokens: string[];
  widthPt: number;
  heightPt: number;
}

export interface SwiftPageMetrics {
  pageNumber: number;
  widthPx: number;
  heightPx: number;
  mae: number;
  rmse: number;
  diffPixelRatio: number;
  maxChannelDiff: number;
  ssim: number;
  oracleImage?: string;
  actualImage?: string;
  diffImage?: string;
  oracleMissing: boolean;
  actualMissing: boolean;
  oracle: SwiftPageSide;
  actual: SwiftPageSide;
}

export interface SwiftDiffOutput {
  oraclePageCount: number;
  actualPageCount: number;
  pages: SwiftPageMetrics[];
}

export interface OverConcatenatedUrl {
  oracleUrl: string;
  actualUrl: string;
  appendedSuffix: string;
}

export interface UrlComparison {
  oracleUrls: string[];
  actualExplicitUrls: string[];
  actualDetectedUrls: string[];
  matched: string[];
  onlyInOracle: string[];
  onlyInActual: string[];
  overConcatenated: OverConcatenatedUrl[];
  hasMismatch: boolean;
}

export interface TextComparison {
  oracleCharCount: number;
  actualCharCount: number;
  tokenRecall: number;
  tokenPrecision: number;
  tokenJaccard: number;
  missingSample: string[];
  extraSample: string[];
}

export type PageSeverity = "ok" | "warn" | "fail";

export interface PageDiffSummary {
  pageNumber: number;
  widthPx: number;
  heightPx: number;
  mae: number;
  rmse: number;
  diffPixelRatio: number;
  maxChannelDiff: number;
  ssim: number;
  oracleImage?: string;
  actualImage?: string;
  diffImage?: string;
  oracleMissing: boolean;
  actualMissing: boolean;
  severity: PageSeverity;
  urlComparison: UrlComparison;
  textComparison: TextComparison;
  oracleText: string;
  actualText: string;
}

export interface DeckDiffReport {
  inputName: string;
  inputPath: string;
  generatedAt: string;
  widthPx: number;
  oraclePageCount: number;
  actualPageCount: number;
  pageCountMismatch: boolean;
  avgDiffPixelRatio: number;
  maxDiffPixelRatio: number;
  minSsim: number;
  avgSsim: number;
  linkMismatchPages: number;
  overConcatenatedCount: number;
  consoleErrors: string[];
  pageErrors: string[];
  maxDiffRatioThreshold?: number;
  passed: boolean;
  failureReasons: string[];
  pages: PageDiffSummary[];
}

export const DIFF_CLI_USAGE = `Usage:
  bun run diff [options] <file-or-dir.key...>

Options:
  --out <dir>              出力先ディレクトリ（既定: .diff-report/<deck-or-suite>）
  --cache-dir <dir>        Oracle PDF / Swift バイナリキャッシュ先（既定: .diff-cache）
  --width <px>             比較ラスタライズ横幅 px（既定: 1280、最小 160）
  --no-oracle-cache        Keynote Oracle PDF キャッシュを使わず再生成する
  --oracle-pdf <path>      Keynote.app の代わりに既存の正解 PDF を指定する（単一入力向け）
  --no-build               dist/key2pdf.bundle.js の事前ビルドをスキップする
  --max-diff-ratio <0..1>  許容する最大画素差分率（例: 0.05）
  --strict                 ページ数不一致・リンク不一致・閾値超過・ブラウザエラー・悪化検出時に終了コード 1 を返す
  --open                   完了後に比較レポート HTML を既定ブラウザで開く（macOS）
  --executable-path <path> Playwright で使用する Chromium 実行ファイルパスを明示指定する
  -r, --recursive          ディレクトリ入力を再帰的に走査し全 .key デッキをスイート検証する
  --filter <regex>         対象デッキを相対パスの正規表現（大文字小文字無視）で絞り込む
  --limit <n>              検証する最大デッキ数を制限する
  --fail-fast              複数デッキ実行時に最初のデッキエラーで即停止する
  --baseline <path>        過去の corpus_report.json / report.json と比較して悪化ページを検出する
  --save-baseline <path>   今回の corpus_report.json をベースラインとして保存する
  --max-regression <0..1>  ベースライン比の diffPixelRatio 悪化許容幅（既定: 0.01）
  --timeout-sec <sec>      1 デッキあたりの Keynote 書き出しタイムアウト秒数（既定: 90）
  -h, --help               このヘルプを表示する
`;

function takeOptionValue(
  args: string[],
  idx: number,
  flag: string,
  inlineValue?: string,
): { value: string; nextIdx: number } {
  if (inlineValue !== undefined) {
    if (inlineValue.length === 0) {
      throw new Error(`Option ${flag} requires a value`);
    }
    return { value: inlineValue, nextIdx: idx };
  }
  const next = args[idx + 1];
  if (next === undefined) {
    throw new Error(`Option ${flag} requires a value`);
  }
  return { value: next, nextIdx: idx + 1 };
}

/**
 * diff_keynote CLI 引数を厳密にパースする
 */
export function parseDiffCliArgs(args: string[]): DiffCliOptions {
  const opts: DiffCliOptions = {
    inputs: [],
    cacheDir: ".diff-cache",
    width: 1280,
    noOracleCache: false,
    noBuild: false,
    strict: false,
    openReport: false,
    recursive: false,
    failFast: false,
    maxRegression: 0.01,
    timeoutSec: 90,
    help: false,
  };

  let positionalOnly = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (positionalOnly) {
      opts.inputs.push(arg);
      continue;
    }
    if (arg === "--") {
      positionalOnly = true;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
      continue;
    }
    if (arg === "-r" || arg === "--recursive") {
      opts.recursive = true;
      continue;
    }
    if (arg === "--fail-fast") {
      opts.failFast = true;
      continue;
    }
    if (arg === "--no-oracle-cache") {
      opts.noOracleCache = true;
      continue;
    }
    if (arg === "--no-build") {
      opts.noBuild = true;
      continue;
    }
    if (arg === "--strict") {
      opts.strict = true;
      continue;
    }
    if (arg === "--open") {
      opts.openReport = true;
      continue;
    }
    if (!arg.startsWith("-")) {
      opts.inputs.push(arg);
      continue;
    }

    const eqIdx = arg.indexOf("=");
    const flag = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg;
    const inlineValue = eqIdx >= 0 ? arg.slice(eqIdx + 1) : undefined;

    if (flag === "--out") {
      const taken = takeOptionValue(args, i, flag, inlineValue);
      opts.outDir = taken.value;
      i = taken.nextIdx;
    } else if (flag === "--cache-dir") {
      const taken = takeOptionValue(args, i, flag, inlineValue);
      opts.cacheDir = taken.value;
      i = taken.nextIdx;
    } else if (flag === "--oracle-pdf") {
      const taken = takeOptionValue(args, i, flag, inlineValue);
      opts.oraclePdf = taken.value;
      i = taken.nextIdx;
    } else if (flag === "--executable-path") {
      const taken = takeOptionValue(args, i, flag, inlineValue);
      opts.executablePath = taken.value;
      i = taken.nextIdx;
    } else if (flag === "--filter") {
      const taken = takeOptionValue(args, i, flag, inlineValue);
      try {
        new RegExp(taken.value, "i");
      } catch (err) {
        throw new Error(
          `Invalid --filter regex "${taken.value}": ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      opts.filterPattern = taken.value;
      i = taken.nextIdx;
    } else if (flag === "--baseline") {
      const taken = takeOptionValue(args, i, flag, inlineValue);
      opts.baselinePath = taken.value;
      i = taken.nextIdx;
    } else if (flag === "--save-baseline") {
      const taken = takeOptionValue(args, i, flag, inlineValue);
      opts.saveBaselinePath = taken.value;
      i = taken.nextIdx;
    } else if (flag === "--limit") {
      const taken = takeOptionValue(args, i, flag, inlineValue);
      const parsed = Number(taken.value);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`Invalid --limit value: ${taken.value} (expected integer >= 1)`);
      }
      opts.limit = parsed;
      i = taken.nextIdx;
    } else if (flag === "--width") {
      const taken = takeOptionValue(args, i, flag, inlineValue);
      const parsed = Number(taken.value);
      if (!Number.isInteger(parsed) || parsed < 160 || parsed > 8192) {
        throw new Error(`Invalid --width value: ${taken.value} (expected integer 160..8192)`);
      }
      opts.width = parsed;
      i = taken.nextIdx;
    } else if (flag === "--max-diff-ratio") {
      const taken = takeOptionValue(args, i, flag, inlineValue);
      const parsed = Number(taken.value);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
        throw new Error(
          `Invalid --max-diff-ratio value: ${taken.value} (expected finite number 0..1)`,
        );
      }
      opts.maxDiffRatio = parsed;
      i = taken.nextIdx;
    } else if (flag === "--max-regression") {
      const taken = takeOptionValue(args, i, flag, inlineValue);
      const parsed = Number(taken.value);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
        throw new Error(
          `Invalid --max-regression value: ${taken.value} (expected finite number 0..1)`,
        );
      }
      opts.maxRegression = parsed;
      i = taken.nextIdx;
    } else if (flag === "--timeout-sec") {
      const taken = takeOptionValue(args, i, flag, inlineValue);
      const parsed = Number(taken.value);
      if (!Number.isInteger(parsed) || parsed < 10 || parsed > 600) {
        throw new Error(`Invalid --timeout-sec value: ${taken.value} (expected integer 10..600)`);
      }
      opts.timeoutSec = parsed;
      i = taken.nextIdx;
    } else {
      throw new Error(`Unknown option: ${flag}`);
    }
  }

  return opts;
}

function trimTrailingUrlPunctuation(raw: string): string {
  let out = raw.trim();
  while (out.length > 0) {
    const last = out[out.length - 1];
    if (last === "." || last === "," || last === ";" || last === "。" || last === "、") {
      out = out.slice(0, -1);
      continue;
    }
    if (last === ")" && !out.slice(0, -1).includes("(")) {
      out = out.slice(0, -1);
      continue;
    }
    if (last === "]" && !out.slice(0, -1).includes("[")) {
      out = out.slice(0, -1);
      continue;
    }
    break;
  }
  return out;
}

function safeDecodeUri(value: string): string {
  try {
    return decodeURIComponent(value).normalize("NFC");
  } catch {
    return value.normalize("NFC");
  }
}

/**
 * URL を比較用に正規化する（プロトコル/ホスト小文字化・デフォルトポート除去・%エンコード統一）
 */
export function normalizeUrlForComparison(raw: string): string {
  const cleaned = trimTrailingUrlPunctuation(String(raw ?? ""));
  if (!cleaned) return "";
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return cleaned;
    }
    if (
      (parsed.protocol === "http:" && parsed.port === "80") ||
      (parsed.protocol === "https:" && parsed.port === "443")
    ) {
      parsed.port = "";
    }
    // 末尾スラッシュのみのルートパスは統一
    if (parsed.pathname === "/" && !parsed.search && !parsed.hash) {
      return `${parsed.protocol}//${parsed.host}`;
    }
    return parsed.href;
  } catch {
    return cleaned;
  }
}

function toPrefixCheckKey(raw: string): string {
  const norm = normalizeUrlForComparison(raw);
  return safeDecodeUri(norm);
}

function dedupeNormalizedUrls(urls: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of urls) {
    const norm = normalizeUrlForComparison(raw);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

/**
 * Oracle 側と Actual 側の抽出リンクを比較し、過連結 URL（後ろの日本語巻き込み等）と不一致を検出する
 */
export function compareUrlSets(
  oracleSide: SwiftPageSide,
  actualSide: SwiftPageSide,
): UrlComparison {
  const oracleUrls = dedupeNormalizedUrls([
    ...(oracleSide.explicitLinks || []).map((l) => l.url),
    ...(oracleSide.detectedLinks || []),
  ]);
  const actualExplicitUrls = dedupeNormalizedUrls(
    (actualSide.explicitLinks || []).map((l) => l.url),
  );
  const actualDetectedUrls = dedupeNormalizedUrls(actualSide.detectedLinks || []);
  const actualRawTokens = dedupeNormalizedUrls(actualSide.rawUrlTokens || []);

  const oracleSet = new Set(oracleUrls);
  const actualUnion = dedupeNormalizedUrls([...actualExplicitUrls, ...actualDetectedUrls]);
  const actualSet = new Set(actualUnion);

  const matched = oracleUrls.filter((u) => actualSet.has(u));
  const onlyInOracle = oracleUrls.filter((u) => !actualSet.has(u));
  const onlyInActual = actualUnion.filter((u) => !oracleSet.has(u));

  const overConcatenated: OverConcatenatedUrl[] = [];
  const overSeen = new Set<string>();
  const actualInspectionPool = dedupeNormalizedUrls([...actualUnion, ...actualRawTokens]);

  const oracleEntries = oracleUrls.map((url) => ({
    url,
    decoded: toPrefixCheckKey(url),
  }));

  for (const candidate of actualInspectionPool) {
    if (oracleSet.has(candidate)) continue;
    const candidateDecoded = toPrefixCheckKey(candidate);
    for (const oracleEntry of oracleEntries) {
      if (candidate === oracleEntry.url || candidateDecoded === oracleEntry.decoded) continue;
      let suffix = "";
      if (
        candidateDecoded.length > oracleEntry.decoded.length &&
        candidateDecoded.startsWith(oracleEntry.decoded)
      ) {
        suffix = candidateDecoded.slice(oracleEntry.decoded.length);
      } else if (
        candidate.length > oracleEntry.url.length &&
        candidate.startsWith(oracleEntry.url)
      ) {
        suffix = candidate.slice(oracleEntry.url.length);
      }
      if (!suffix) continue;
      // 末尾 "/" の有無だけの差は無視
      if (suffix === "/") continue;
      const dedupeKey = `${oracleEntry.url}\0${candidate}`;
      if (overSeen.has(dedupeKey)) continue;
      overSeen.add(dedupeKey);
      overConcatenated.push({
        oracleUrl: oracleEntry.url,
        actualUrl: candidate,
        appendedSuffix: suffix,
      });
    }
  }

  const hasMismatch =
    onlyInOracle.length > 0 || onlyInActual.length > 0 || overConcatenated.length > 0;

  return {
    oracleUrls,
    actualExplicitUrls,
    actualDetectedUrls,
    matched,
    onlyInOracle,
    onlyInActual,
    overConcatenated,
    hasMismatch,
  };
}

function tokenizeTextForComparison(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  const normalized = String(text ?? "")
    .normalize("NFKC")
    .toLowerCase();
  const addToken = (tok: string) => {
    if (!tok) return;
    counts.set(tok, (counts.get(tok) || 0) + 1);
  };

  // 英数字・記号を含む単語トークン
  for (const match of normalized.matchAll(/[a-z0-9][a-z0-9_./:-]*/g)) {
    addToken(match[0]);
  }
  // 日本語・CJK 文字列は 2-gram（1文字のみなら単文字）で比較
  for (const match of normalized.matchAll(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu,
  )) {
    const seq = match[0];
    if (seq.length === 1) {
      addToken(seq);
    } else {
      for (let i = 0; i < seq.length - 1; i++) {
        addToken(seq.slice(i, i + 2));
      }
    }
  }
  return counts;
}

/**
 * ページ抽出テキストを NFKC + トークンバッグ（単語 + 日本語 2-gram）で比較する
 */
export function comparePageTexts(oracleText: string, actualText: string): TextComparison {
  const oracleNorm = String(oracleText ?? "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim();
  const actualNorm = String(actualText ?? "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim();
  const oracleTokens = tokenizeTextForComparison(oracleNorm);
  const actualTokens = tokenizeTextForComparison(actualNorm);

  let oracleTotal = 0;
  let actualTotal = 0;
  let intersection = 0;
  const missingSample: string[] = [];
  const extraSample: string[] = [];

  for (const [tok, count] of oracleTokens) {
    oracleTotal += count;
    const actCount = actualTokens.get(tok) || 0;
    intersection += Math.min(count, actCount);
    if (actCount < count && missingSample.length < 8) {
      missingSample.push(tok);
    }
  }
  for (const [tok, count] of actualTokens) {
    actualTotal += count;
    const oraCount = oracleTokens.get(tok) || 0;
    if (oraCount < count && extraSample.length < 8) {
      extraSample.push(tok);
    }
  }

  const union = oracleTotal + actualTotal - intersection;
  const tokenRecall = oracleTotal === 0 ? (actualTotal === 0 ? 1 : 0) : intersection / oracleTotal;
  const tokenPrecision =
    actualTotal === 0 ? (oracleTotal === 0 ? 1 : 0) : intersection / actualTotal;
  const tokenJaccard = union === 0 ? 1 : intersection / union;

  return {
    oracleCharCount: oracleNorm.length,
    actualCharCount: actualNorm.length,
    tokenRecall: Number(tokenRecall.toFixed(4)),
    tokenPrecision: Number(tokenPrecision.toFixed(4)),
    tokenJaccard: Number(tokenJaccard.toFixed(4)),
    missingSample,
    extraSample,
  };
}

export interface BuildReportParams {
  inputName: string;
  inputPath: string;
  generatedAt: string;
  widthPx: number;
  swiftDiff: SwiftDiffOutput;
  consoleErrors: string[];
  pageErrors: string[];
  maxDiffRatio?: number;
}

/**
 * Swift の比較結果・URL 検証・テキスト検証を統合し DeckDiffReport を生成する
 */
export class DiffReportBuilder {
  static build(params: BuildReportParams): DeckDiffReport {
    const {
      inputName,
      inputPath,
      generatedAt,
      widthPx,
      swiftDiff,
      consoleErrors,
      pageErrors,
      maxDiffRatio,
    } = params;

    const pages: PageDiffSummary[] = (swiftDiff.pages || []).map((page) => {
      const urlComparison = compareUrlSets(page.oracle, page.actual);
      const textComparison = comparePageTexts(page.oracle?.text ?? "", page.actual?.text ?? "");
      const overMaxThreshold = maxDiffRatio !== undefined && page.diffPixelRatio > maxDiffRatio;

      let severity: PageSeverity = "ok";
      if (
        page.oracleMissing ||
        page.actualMissing ||
        urlComparison.hasMismatch ||
        overMaxThreshold
      ) {
        severity = "fail";
      } else if (
        page.diffPixelRatio >= 0.05 ||
        page.ssim < 0.9 ||
        textComparison.tokenRecall < 0.85
      ) {
        severity = "warn";
      }

      return {
        pageNumber: page.pageNumber,
        widthPx: page.widthPx,
        heightPx: page.heightPx,
        mae: page.mae,
        rmse: page.rmse,
        diffPixelRatio: page.diffPixelRatio,
        maxChannelDiff: page.maxChannelDiff,
        ssim: page.ssim,
        oracleImage: page.oracleImage,
        actualImage: page.actualImage,
        diffImage: page.diffImage,
        oracleMissing: page.oracleMissing,
        actualMissing: page.actualMissing,
        severity,
        urlComparison,
        textComparison,
        oracleText: page.oracle?.text ?? "",
        actualText: page.actual?.text ?? "",
      };
    });

    const pageCount = pages.length;
    const pageCountMismatch = swiftDiff.oraclePageCount !== swiftDiff.actualPageCount;
    const avgDiffPixelRatio =
      pageCount > 0 ? pages.reduce((acc, p) => acc + p.diffPixelRatio, 0) / pageCount : 0;
    const maxDiffPixelRatio = pageCount > 0 ? Math.max(...pages.map((p) => p.diffPixelRatio)) : 0;
    const minSsim = pageCount > 0 ? Math.min(...pages.map((p) => p.ssim)) : 1;
    const avgSsim = pageCount > 0 ? pages.reduce((acc, p) => acc + p.ssim, 0) / pageCount : 1;
    const linkMismatchPages = pages.filter((p) => p.urlComparison.hasMismatch).length;
    const overConcatenatedCount = pages.reduce(
      (acc, p) => acc + p.urlComparison.overConcatenated.length,
      0,
    );

    const failureReasons: string[] = [];
    if (pageCountMismatch) {
      failureReasons.push(
        `ページ数不一致: Keynote=${swiftDiff.oraclePageCount}, key2pdf=${swiftDiff.actualPageCount}`,
      );
    }
    if (linkMismatchPages > 0) {
      failureReasons.push(
        `リンク/URL 不一致ページあり: ${linkMismatchPages} ページ（過連結 ${overConcatenatedCount} 件）`,
      );
    }
    if (pageErrors.length > 0) {
      failureReasons.push(`ブラウザ pageerror 発生: ${pageErrors.length} 件`);
    }
    if (maxDiffRatio !== undefined && maxDiffPixelRatio > maxDiffRatio) {
      failureReasons.push(
        `最大画素差分率 ${(maxDiffPixelRatio * 100).toFixed(2)}% が許容上限 ${(
          maxDiffRatio * 100
        ).toFixed(2)}% を超過`,
      );
    }
    const missingPages = pages.filter((p) => p.oracleMissing || p.actualMissing).length;
    if (missingPages > 0 && !pageCountMismatch) {
      failureReasons.push(`ページ欠落あり: ${missingPages} ページ`);
    }

    return {
      inputName,
      inputPath,
      generatedAt,
      widthPx,
      oraclePageCount: swiftDiff.oraclePageCount,
      actualPageCount: swiftDiff.actualPageCount,
      pageCountMismatch,
      avgDiffPixelRatio: Number(avgDiffPixelRatio.toFixed(6)),
      maxDiffPixelRatio: Number(maxDiffPixelRatio.toFixed(6)),
      minSsim: Number(minSsim.toFixed(6)),
      avgSsim: Number(avgSsim.toFixed(6)),
      linkMismatchPages,
      overConcatenatedCount,
      consoleErrors,
      pageErrors,
      maxDiffRatioThreshold: maxDiffRatio,
      passed: failureReasons.length === 0,
      failureReasons,
      pages,
    };
  }
}

function embedReportJsonInHtml(
  templateHtml: string,
  rawPlaceholder: string,
  payload: unknown,
): string {
  const quotedPlaceholder = `"${rawPlaceholder}"`;
  const target = templateHtml.includes(quotedPlaceholder)
    ? quotedPlaceholder
    : templateHtml.includes(rawPlaceholder)
      ? rawPlaceholder
      : null;
  if (!target) {
    throw new Error(`Template HTML does not contain ${rawPlaceholder}`);
  }
  const safeJson = JSON.stringify(payload).replace(/<\//g, "<\\/");
  return templateHtml.replace(target, () => safeJson);
}

/**
 * テンプレート HTML 内の "__REPORT_JSON__" プレースホルダへ JSON を安全に埋め込む
 */
export function renderDiffReportHtml(templateHtml: string, report: DeckDiffReport): string {
  return embedReportJsonInHtml(templateHtml, "__REPORT_JSON__", report);
}

/**
 * ターミナル出力向けの簡潔な検収サマリを整形する
 */
export function formatTerminalSummary(report: DeckDiffReport, reportHtmlPath: string): string {
  const lines: string[] = [];
  const statusTag = report.passed ? "PASS" : "FAIL";
  lines.push(`=== Keynote Differential Report [${statusTag}] : ${report.inputName} ===`);
  lines.push(
    `Pages: oracle=${report.oraclePageCount}, actual=${report.actualPageCount}` +
      ` | DiffRatio avg=${(report.avgDiffPixelRatio * 100).toFixed(2)}%` +
      ` max=${(report.maxDiffPixelRatio * 100).toFixed(2)}%` +
      ` | SSIM min=${report.minSsim.toFixed(4)} avg=${report.avgSsim.toFixed(4)}`,
  );
  lines.push(
    `Links: mismatchPages=${report.linkMismatchPages}, overConcatenated=${report.overConcatenatedCount}` +
      ` | Browser: consoleErrors=${report.consoleErrors.length}, pageErrors=${report.pageErrors.length}`,
  );

  if (report.failureReasons.length > 0) {
    lines.push("Failure reasons:");
    for (const reason of report.failureReasons) {
      lines.push(`  - ${reason}`);
    }
  }

  const worst = [...report.pages]
    .sort(
      (a, b) =>
        (b.urlComparison.hasMismatch ? 1 : 0) - (a.urlComparison.hasMismatch ? 1 : 0) ||
        b.diffPixelRatio - a.diffPixelRatio ||
        a.ssim - b.ssim,
    )
    .slice(0, 5);

  if (worst.length > 0) {
    lines.push("Top pages to inspect:");
    for (const p of worst) {
      const linkInfo = p.urlComparison.hasMismatch
        ? ` linkMismatch(over=${p.urlComparison.overConcatenated.length},onlyOra=${p.urlComparison.onlyInOracle.length},onlyAct=${p.urlComparison.onlyInActual.length})`
        : "";
      lines.push(
        `  P${String(p.pageNumber).padStart(2, "0")}: [${p.severity.toUpperCase()}] ` +
          `diff=${(p.diffPixelRatio * 100).toFixed(2)}% ssim=${p.ssim.toFixed(4)} ` +
          `textRecall=${(p.textComparison.tokenRecall * 100).toFixed(1)}%${linkInfo}`,
      );
    }
  }

  lines.push(`Report HTML: ${reportHtmlPath}`);
  return lines.join("\n");
}

export interface UniqueDeckSlug {
  absPath: string;
  displayPath: string;
  deckId: string;
  slug: string;
}

function fnv1aHex(text: string): string {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function sanitizeSlugSegment(segment: string): string {
  const cleaned = segment.replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^_+|_+$/g, "");
  return cleaned || "item";
}

/**
 * 同名 .key ファイルが複数階層に存在しても衝突しない一意かつ決定的なスラグと表示パスを割り当てる
 */
export function assignUniqueDeckSlugs(items: Array<{ absPath: string }>): UniqueDeckSlug[] {
  if (items.length === 0) return [];

  const splitAll = items.map((item) => {
    const normalized = item.absPath.replace(/\\/g, "/");
    const segs = normalized.split("/");
    return {
      absPath: item.absPath,
      normalized,
      segs,
      dirSegs: segs.slice(0, -1),
    };
  });

  let commonLen = splitAll[0].dirSegs.length;
  for (let i = 1; i < splitAll.length; i++) {
    const cur = splitAll[i].dirSegs;
    let match = 0;
    const limit = Math.min(commonLen, cur.length);
    while (match < limit && splitAll[0].dirSegs[match] === cur[match]) {
      match += 1;
    }
    commonLen = match;
  }

  const usedSlugs = new Set<string>();
  return splitAll.map((entry) => {
    const relSegs = entry.segs.slice(commonLen).filter((s) => s.length > 0);
    const displayPath = relSegs.length > 0 ? relSegs.join("/") : entry.normalized;
    const slugParts = relSegs.map((seg, idx) =>
      sanitizeSlugSegment(idx === relSegs.length - 1 ? seg.replace(/\.key$/i, "") : seg),
    );
    let candidate = slugParts.join("__") || "deck";
    const hash = fnv1aHex(displayPath);
    if (candidate.length > 120) {
      candidate = `${candidate.slice(0, 108)}_${hash}`;
    }
    if (usedSlugs.has(candidate)) {
      candidate = `${candidate.slice(0, 108)}_${hash}`;
    }
    let finalSlug = candidate;
    let suffix = 2;
    while (usedSlugs.has(finalSlug)) {
      finalSlug = `${candidate}_${suffix++}`;
    }
    usedSlugs.add(finalSlug);

    return {
      absPath: entry.absPath,
      displayPath,
      deckId: displayPath,
      slug: finalSlug,
    };
  });
}

export interface CorpusPageMetricLite {
  pageNumber: number;
  diffPixelRatio: number;
  ssim: number;
  hasLinkMismatch: boolean;
  oracleMissing: boolean;
  actualMissing: boolean;
}

export interface DeckBaselineDelta {
  baselineStatus: "pass" | "fail" | "error";
  deltaAvgDiffPixelRatio: number;
  deltaMaxDiffPixelRatio: number;
  deltaAvgSsim: number;
  deltaLinkMismatchPages: number;
  regressedPageCount: number;
  improvedPageCount: number;
}

export interface CorpusRegressionItem {
  deckId: string;
  inputName: string;
  pageNumber: number;
  baselineDiffPixelRatio: number;
  currentDiffPixelRatio: number;
  deltaDiffPixelRatio: number;
  baselineSsim: number;
  currentSsim: number;
  reason: string;
  reportHtmlRelPath?: string;
  diffImageRelPath?: string;
}

export interface CorpusBaselineComparison {
  baselineGeneratedAt?: string;
  maxRegression: number;
  matchedDecks: number;
  newDecks: number;
  regressedPages: CorpusRegressionItem[];
  improvedPages: CorpusRegressionItem[];
}

export interface CorpusDeckEntry {
  deckId: string;
  slug: string;
  inputName: string;
  inputPath: string;
  status: "pass" | "fail" | "error";
  errorMessage?: string;
  reportHtmlRelPath?: string;
  reportJsonRelPath?: string;
  oraclePageCount: number;
  actualPageCount: number;
  pageCountMismatch: boolean;
  avgDiffPixelRatio: number;
  maxDiffPixelRatio: number;
  minSsim: number;
  avgSsim: number;
  linkMismatchPages: number;
  overConcatenatedCount: number;
  consoleErrorsCount: number;
  pageErrorsCount: number;
  failureReasons: string[];
  pageMetrics: CorpusPageMetricLite[];
  baselineDelta?: DeckBaselineDelta;
}

export interface CorpusWorstPageEntry {
  deckId: string;
  inputName: string;
  pageNumber: number;
  severity: PageSeverity;
  diffPixelRatio: number;
  ssim: number;
  mae: number;
  textRecall: number;
  hasLinkMismatch: boolean;
  oracleImageRelPath?: string;
  actualImageRelPath?: string;
  diffImageRelPath?: string;
  reportHtmlRelPath?: string;
  deltaDiffPixelRatio?: number;
}

export interface CorpusLinkMismatchEntry {
  deckId: string;
  inputName: string;
  pageNumber: number;
  onlyInOracle: string[];
  onlyInActual: string[];
  overConcatenated: OverConcatenatedUrl[];
  reportHtmlRelPath?: string;
}

export interface CorpusLowTextEntry {
  deckId: string;
  inputName: string;
  pageNumber: number;
  tokenRecall: number;
  oracleCharCount: number;
  actualCharCount: number;
  missingSample: string[];
  reportHtmlRelPath?: string;
}

export interface CorpusDeckError {
  deckId: string;
  inputPath: string;
  message: string;
}

export interface CorpusDiffReport {
  generatedAt: string;
  suiteName: string;
  widthPx: number;
  totalDecks: number;
  succeededDecks: number;
  failedDecks: number;
  errorDecks: number;
  totalOraclePages: number;
  totalActualPages: number;
  avgDiffPixelRatio: number;
  maxDiffPixelRatio: number;
  avgSsim: number;
  minSsim: number;
  totalLinkMismatchPages: number;
  totalOverConcatenatedCount: number;
  totalBrowserErrors: number;
  decks: CorpusDeckEntry[];
  topWorstPages: CorpusWorstPageEntry[];
  linkMismatchEntries: CorpusLinkMismatchEntry[];
  lowTextRecallPages: CorpusLowTextEntry[];
  deckErrors: CorpusDeckError[];
  baselineComparison?: CorpusBaselineComparison;
  passed: boolean;
  failureReasons: string[];
}

export interface CorpusDeckInput {
  deckId: string;
  slug: string;
  inputName: string;
  inputPath: string;
  report?: DeckDiffReport;
  errorMessage?: string;
  reportHtmlRelPath?: string;
  reportJsonRelPath?: string;
  pagesBaseRelPath?: string;
}

interface NormalizedBaselineDeck {
  deckId: string;
  inputName: string;
  status: "pass" | "fail" | "error";
  avgDiffPixelRatio: number;
  maxDiffPixelRatio: number;
  avgSsim: number;
  linkMismatchPages: number;
  pagesByNum: Map<number, CorpusPageMetricLite>;
}

function normalizeBaselineDecks(baseline: CorpusDiffReport | DeckDiffReport): {
  generatedAt?: string;
  byDeckId: Map<string, NormalizedBaselineDeck>;
  uniqueByName: Map<string, NormalizedBaselineDeck>;
} {
  const byDeckId = new Map<string, NormalizedBaselineDeck>();
  const nameCounts = new Map<string, number>();
  const list: NormalizedBaselineDeck[] = [];

  if ("decks" in baseline && Array.isArray(baseline.decks)) {
    for (const d of baseline.decks) {
      const pagesByNum = new Map<number, CorpusPageMetricLite>();
      for (const pm of d.pageMetrics || []) {
        pagesByNum.set(pm.pageNumber, pm);
      }
      const norm: NormalizedBaselineDeck = {
        deckId: d.deckId,
        inputName: d.inputName,
        status: d.status,
        avgDiffPixelRatio: d.avgDiffPixelRatio,
        maxDiffPixelRatio: d.maxDiffPixelRatio,
        avgSsim: d.avgSsim,
        linkMismatchPages: d.linkMismatchPages,
        pagesByNum,
      };
      byDeckId.set(d.deckId, norm);
      list.push(norm);
      nameCounts.set(d.inputName, (nameCounts.get(d.inputName) || 0) + 1);
    }
  } else if ("pages" in baseline && Array.isArray(baseline.pages)) {
    const pagesByNum = new Map<number, CorpusPageMetricLite>();
    for (const p of baseline.pages) {
      pagesByNum.set(p.pageNumber, {
        pageNumber: p.pageNumber,
        diffPixelRatio: p.diffPixelRatio,
        ssim: p.ssim,
        hasLinkMismatch: p.urlComparison?.hasMismatch ?? false,
        oracleMissing: p.oracleMissing,
        actualMissing: p.actualMissing,
      });
    }
    const norm: NormalizedBaselineDeck = {
      deckId: baseline.inputName,
      inputName: baseline.inputName,
      status: baseline.passed ? "pass" : "fail",
      avgDiffPixelRatio: baseline.avgDiffPixelRatio,
      maxDiffPixelRatio: baseline.maxDiffPixelRatio,
      avgSsim: baseline.avgSsim,
      linkMismatchPages: baseline.linkMismatchPages,
      pagesByNum,
    };
    byDeckId.set(norm.deckId, norm);
    list.push(norm);
    nameCounts.set(norm.inputName, 1);
  }

  const uniqueByName = new Map<string, NormalizedBaselineDeck>();
  for (const item of list) {
    if (nameCounts.get(item.inputName) === 1) {
      uniqueByName.set(item.inputName, item);
    }
  }

  return {
    generatedAt: baseline.generatedAt,
    byDeckId,
    uniqueByName,
  };
}

/**
 * 現在実行のデッキ結果群をベースライン JSON と突き合わせ、ページ単位の悪化・改善を抽出する
 */
export function compareCorpusWithBaseline(
  decks: CorpusDeckEntry[],
  baseline: CorpusDiffReport | DeckDiffReport,
  maxRegression = 0.01,
  diffImageByKey: Map<string, string> = new Map(),
): {
  comparison: CorpusBaselineComparison;
  pageDeltaByKey: Map<string, number>;
} {
  const normBase = normalizeBaselineDecks(baseline);
  const regressedPages: CorpusRegressionItem[] = [];
  const improvedPages: CorpusRegressionItem[] = [];
  const pageDeltaByKey = new Map<string, number>();

  let matchedDecks = 0;
  let newDecks = 0;

  for (const deck of decks) {
    if (deck.status === "error") continue;
    const baseDeck =
      normBase.byDeckId.get(deck.deckId) ?? normBase.uniqueByName.get(deck.inputName);
    if (!baseDeck || baseDeck.status === "error") {
      newDecks += 1;
      continue;
    }

    matchedDecks += 1;
    let regressedCount = 0;
    let improvedCount = 0;

    for (const curPage of deck.pageMetrics) {
      const basePage = baseDeck.pagesByNum.get(curPage.pageNumber);
      if (!basePage) continue;

      const deltaDiff = Number((curPage.diffPixelRatio - basePage.diffPixelRatio).toFixed(6));
      const key = `${deck.deckId}\0${curPage.pageNumber}`;
      pageDeltaByKey.set(key, deltaDiff);

      const newLinkMismatch = !basePage.hasLinkMismatch && curPage.hasLinkMismatch;
      const resolvedLinkMismatch = basePage.hasLinkMismatch && !curPage.hasLinkMismatch;
      const newMissingPage =
        !(basePage.oracleMissing || basePage.actualMissing) &&
        (curPage.oracleMissing || curPage.actualMissing);

      const reasons: string[] = [];
      if (deltaDiff > maxRegression) {
        reasons.push(`diffPixelRatio +${(deltaDiff * 100).toFixed(2)}pt`);
      }
      if (newLinkMismatch) {
        reasons.push("新規リンク不一致");
      }
      if (newMissingPage) {
        reasons.push("新規ページ欠落");
      }

      if (reasons.length > 0) {
        regressedCount += 1;
        regressedPages.push({
          deckId: deck.deckId,
          inputName: deck.inputName,
          pageNumber: curPage.pageNumber,
          baselineDiffPixelRatio: basePage.diffPixelRatio,
          currentDiffPixelRatio: curPage.diffPixelRatio,
          deltaDiffPixelRatio: deltaDiff,
          baselineSsim: basePage.ssim,
          currentSsim: curPage.ssim,
          reason: reasons.join(", "),
          reportHtmlRelPath: deck.reportHtmlRelPath,
          diffImageRelPath: diffImageByKey.get(key),
        });
      } else if (deltaDiff < -maxRegression || resolvedLinkMismatch) {
        improvedCount += 1;
        const impReasons: string[] = [];
        if (deltaDiff < -maxRegression) {
          impReasons.push(`diffPixelRatio ${(deltaDiff * 100).toFixed(2)}pt`);
        }
        if (resolvedLinkMismatch) {
          impReasons.push("リンク不一致解消");
        }
        improvedPages.push({
          deckId: deck.deckId,
          inputName: deck.inputName,
          pageNumber: curPage.pageNumber,
          baselineDiffPixelRatio: basePage.diffPixelRatio,
          currentDiffPixelRatio: curPage.diffPixelRatio,
          deltaDiffPixelRatio: deltaDiff,
          baselineSsim: basePage.ssim,
          currentSsim: curPage.ssim,
          reason: impReasons.join(", "),
          reportHtmlRelPath: deck.reportHtmlRelPath,
          diffImageRelPath: diffImageByKey.get(key),
        });
      }
    }

    deck.baselineDelta = {
      baselineStatus: baseDeck.status,
      deltaAvgDiffPixelRatio: Number(
        (deck.avgDiffPixelRatio - baseDeck.avgDiffPixelRatio).toFixed(6),
      ),
      deltaMaxDiffPixelRatio: Number(
        (deck.maxDiffPixelRatio - baseDeck.maxDiffPixelRatio).toFixed(6),
      ),
      deltaAvgSsim: Number((deck.avgSsim - baseDeck.avgSsim).toFixed(6)),
      deltaLinkMismatchPages: deck.linkMismatchPages - baseDeck.linkMismatchPages,
      regressedPageCount: regressedCount,
      improvedPageCount: improvedCount,
    };
  }

  regressedPages.sort(
    (a, b) =>
      b.deltaDiffPixelRatio - a.deltaDiffPixelRatio ||
      a.deckId.localeCompare(b.deckId) ||
      a.pageNumber - b.pageNumber,
  );
  improvedPages.sort(
    (a, b) =>
      a.deltaDiffPixelRatio - b.deltaDiffPixelRatio ||
      a.deckId.localeCompare(b.deckId) ||
      a.pageNumber - b.pageNumber,
  );

  return {
    comparison: {
      baselineGeneratedAt: normBase.generatedAt,
      maxRegression,
      matchedDecks,
      newDecks,
      regressedPages,
      improvedPages,
    },
    pageDeltaByKey,
  };
}

export interface BuildCorpusReportParams {
  suiteName: string;
  generatedAt: string;
  widthPx: number;
  decks: CorpusDeckInput[];
  baselineReport?: CorpusDiffReport | DeckDiffReport;
  maxRegression?: number;
}

/**
 * 複数デッキの結果からコーパス横断集計レポート (CorpusDiffReport) を構築する
 */
export class CorpusReportBuilder {
  static build(params: BuildCorpusReportParams): CorpusDiffReport {
    const maxRegression = params.maxRegression ?? 0.01;
    const deckEntries: CorpusDeckEntry[] = [];
    const allPages: CorpusWorstPageEntry[] = [];
    const linkMismatchEntries: CorpusLinkMismatchEntry[] = [];
    const lowTextRecallPages: CorpusLowTextEntry[] = [];
    const deckErrors: CorpusDeckError[] = [];
    const diffImageByKey = new Map<string, string>();

    const joinRel = (base: string | undefined, rel: string | undefined): string | undefined => {
      if (!rel) return undefined;
      return base ? `${base}/${rel}` : rel;
    };

    for (const item of params.decks) {
      if (item.errorMessage || !item.report) {
        const message = item.errorMessage || "Unknown deck processing error";
        deckEntries.push({
          deckId: item.deckId,
          slug: item.slug,
          inputName: item.inputName,
          inputPath: item.inputPath,
          status: "error",
          errorMessage: message,
          reportHtmlRelPath: item.reportHtmlRelPath,
          reportJsonRelPath: item.reportJsonRelPath,
          oraclePageCount: 0,
          actualPageCount: 0,
          pageCountMismatch: false,
          avgDiffPixelRatio: 0,
          maxDiffPixelRatio: 0,
          minSsim: 1,
          avgSsim: 1,
          linkMismatchPages: 0,
          overConcatenatedCount: 0,
          consoleErrorsCount: 0,
          pageErrorsCount: 0,
          failureReasons: [message],
          pageMetrics: [],
        });
        deckErrors.push({
          deckId: item.deckId,
          inputPath: item.inputPath,
          message,
        });
        continue;
      }

      const r = item.report;
      const pageMetrics: CorpusPageMetricLite[] = [];
      for (const p of r.pages) {
        pageMetrics.push({
          pageNumber: p.pageNumber,
          diffPixelRatio: p.diffPixelRatio,
          ssim: p.ssim,
          hasLinkMismatch: p.urlComparison.hasMismatch,
          oracleMissing: p.oracleMissing,
          actualMissing: p.actualMissing,
        });

        const diffRel = joinRel(item.pagesBaseRelPath, p.diffImage);
        if (diffRel) {
          diffImageByKey.set(`${item.deckId}\0${p.pageNumber}`, diffRel);
        }

        allPages.push({
          deckId: item.deckId,
          inputName: item.inputName,
          pageNumber: p.pageNumber,
          severity: p.severity,
          diffPixelRatio: p.diffPixelRatio,
          ssim: p.ssim,
          mae: p.mae,
          textRecall: p.textComparison.tokenRecall,
          hasLinkMismatch: p.urlComparison.hasMismatch,
          oracleImageRelPath: joinRel(item.pagesBaseRelPath, p.oracleImage),
          actualImageRelPath: joinRel(item.pagesBaseRelPath, p.actualImage),
          diffImageRelPath: diffRel,
          reportHtmlRelPath: item.reportHtmlRelPath,
        });

        if (p.urlComparison.hasMismatch) {
          linkMismatchEntries.push({
            deckId: item.deckId,
            inputName: item.inputName,
            pageNumber: p.pageNumber,
            onlyInOracle: p.urlComparison.onlyInOracle,
            onlyInActual: p.urlComparison.onlyInActual,
            overConcatenated: p.urlComparison.overConcatenated,
            reportHtmlRelPath: item.reportHtmlRelPath,
          });
        }

        if (p.textComparison.oracleCharCount > 0 && p.textComparison.tokenRecall < 0.9) {
          lowTextRecallPages.push({
            deckId: item.deckId,
            inputName: item.inputName,
            pageNumber: p.pageNumber,
            tokenRecall: p.textComparison.tokenRecall,
            oracleCharCount: p.textComparison.oracleCharCount,
            actualCharCount: p.textComparison.actualCharCount,
            missingSample: p.textComparison.missingSample,
            reportHtmlRelPath: item.reportHtmlRelPath,
          });
        }
      }

      deckEntries.push({
        deckId: item.deckId,
        slug: item.slug,
        inputName: item.inputName,
        inputPath: item.inputPath,
        status: r.passed ? "pass" : "fail",
        reportHtmlRelPath: item.reportHtmlRelPath,
        reportJsonRelPath: item.reportJsonRelPath,
        oraclePageCount: r.oraclePageCount,
        actualPageCount: r.actualPageCount,
        pageCountMismatch: r.pageCountMismatch,
        avgDiffPixelRatio: r.avgDiffPixelRatio,
        maxDiffPixelRatio: r.maxDiffPixelRatio,
        minSsim: r.minSsim,
        avgSsim: r.avgSsim,
        linkMismatchPages: r.linkMismatchPages,
        overConcatenatedCount: r.overConcatenatedCount,
        consoleErrorsCount: r.consoleErrors.length,
        pageErrorsCount: r.pageErrors.length,
        failureReasons: r.failureReasons,
        pageMetrics,
      });
    }

    let baselineComparison: CorpusBaselineComparison | undefined;
    if (params.baselineReport) {
      const cmp = compareCorpusWithBaseline(
        deckEntries,
        params.baselineReport,
        maxRegression,
        diffImageByKey,
      );
      baselineComparison = cmp.comparison;
      for (const page of allPages) {
        const delta = cmp.pageDeltaByKey.get(`${page.deckId}\0${page.pageNumber}`);
        if (delta !== undefined) {
          page.deltaDiffPixelRatio = delta;
        }
      }
    }

    const severityRank: Record<PageSeverity, number> = { fail: 2, warn: 1, ok: 0 };
    allPages.sort(
      (a, b) =>
        (severityRank[b.severity] || 0) - (severityRank[a.severity] || 0) ||
        b.diffPixelRatio - a.diffPixelRatio ||
        a.ssim - b.ssim ||
        a.deckId.localeCompare(b.deckId) ||
        a.pageNumber - b.pageNumber,
    );
    const topWorstPages = allPages.slice(0, 30);

    lowTextRecallPages.sort(
      (a, b) =>
        a.tokenRecall - b.tokenRecall ||
        a.deckId.localeCompare(b.deckId) ||
        a.pageNumber - b.pageNumber,
    );

    const activeDecks = deckEntries.filter((d) => d.status !== "error");
    const succeededDecks = deckEntries.filter((d) => d.status === "pass").length;
    const failedDecks = deckEntries.filter((d) => d.status === "fail").length;
    const errorDecks = deckEntries.filter((d) => d.status === "error").length;

    const totalOraclePages = activeDecks.reduce((acc, d) => acc + d.oraclePageCount, 0);
    const totalActualPages = activeDecks.reduce((acc, d) => acc + d.actualPageCount, 0);
    const totalLinkMismatchPages = activeDecks.reduce((acc, d) => acc + d.linkMismatchPages, 0);
    const totalOverConcatenatedCount = activeDecks.reduce(
      (acc, d) => acc + d.overConcatenatedCount,
      0,
    );
    const totalBrowserErrors = activeDecks.reduce(
      (acc, d) => acc + d.consoleErrorsCount + d.pageErrorsCount,
      0,
    );

    const avgDiffPixelRatio =
      activeDecks.length > 0
        ? activeDecks.reduce((acc, d) => acc + d.avgDiffPixelRatio, 0) / activeDecks.length
        : 0;
    const maxDiffPixelRatio =
      activeDecks.length > 0 ? Math.max(...activeDecks.map((d) => d.maxDiffPixelRatio)) : 0;
    const avgSsim =
      activeDecks.length > 0
        ? activeDecks.reduce((acc, d) => acc + d.avgSsim, 0) / activeDecks.length
        : 1;
    const minSsim = activeDecks.length > 0 ? Math.min(...activeDecks.map((d) => d.minSsim)) : 1;

    const failureReasons: string[] = [];
    if (errorDecks > 0) {
      failureReasons.push(`実行エラー発生デッキ: ${errorDecks} 件`);
    }
    if (failedDecks > 0) {
      failureReasons.push(`不合格デッキ (リンク/ページ数/閾値/エラー): ${failedDecks} 件`);
    }
    if (baselineComparison && baselineComparison.regressedPages.length > 0) {
      failureReasons.push(
        `ベースライン比の悪化ページ検出: ${baselineComparison.regressedPages.length} ページ`,
      );
    }

    return {
      generatedAt: params.generatedAt,
      suiteName: params.suiteName,
      widthPx: params.widthPx,
      totalDecks: deckEntries.length,
      succeededDecks,
      failedDecks,
      errorDecks,
      totalOraclePages,
      totalActualPages,
      avgDiffPixelRatio: Number(avgDiffPixelRatio.toFixed(6)),
      maxDiffPixelRatio: Number(maxDiffPixelRatio.toFixed(6)),
      avgSsim: Number(avgSsim.toFixed(6)),
      minSsim: Number(minSsim.toFixed(6)),
      totalLinkMismatchPages,
      totalOverConcatenatedCount,
      totalBrowserErrors,
      decks: deckEntries,
      topWorstPages,
      linkMismatchEntries,
      lowTextRecallPages: lowTextRecallPages.slice(0, 100),
      deckErrors,
      baselineComparison,
      passed: failureReasons.length === 0,
      failureReasons,
    };
  }
}

/**
 * 横断ダッシュボード HTML テンプレート内の "__CORPUS_REPORT_JSON__" へ JSON を安全に埋め込む
 */
export function renderCorpusReportHtml(templateHtml: string, report: CorpusDiffReport): string {
  return embedReportJsonInHtml(templateHtml, "__CORPUS_REPORT_JSON__", report);
}

/**
 * コーパススイート実行結果のターミナルサマリを整形する
 */
export function formatCorpusTerminalSummary(
  report: CorpusDiffReport,
  dashboardHtmlPath: string,
): string {
  const lines: string[] = [];
  const statusTag = report.passed ? "PASS" : "FAIL";
  lines.push(`=== Keynote Corpus Differential Suite [${statusTag}] : ${report.suiteName} ===`);
  lines.push(
    `Decks: total=${report.totalDecks} (pass=${report.succeededDecks}, fail=${report.failedDecks}, error=${report.errorDecks})` +
      ` | Pages: oracle=${report.totalOraclePages}, actual=${report.totalActualPages}`,
  );
  lines.push(
    `Visual: avgDiff=${(report.avgDiffPixelRatio * 100).toFixed(2)}% maxDiff=${(
      report.maxDiffPixelRatio * 100
    ).toFixed(2)}%` + ` | SSIM avg=${report.avgSsim.toFixed(4)} min=${report.minSsim.toFixed(4)}`,
  );
  lines.push(
    `Links: mismatchPages=${report.totalLinkMismatchPages}, overConcatenated=${report.totalOverConcatenatedCount}` +
      ` | LowTextRecall(<90%)=${report.lowTextRecallPages.length} | BrowserErrors=${report.totalBrowserErrors}`,
  );

  if (report.baselineComparison) {
    const bc = report.baselineComparison;
    lines.push(
      `Baseline: matched=${bc.matchedDecks}, new=${bc.newDecks}, ` +
        `regressed=${bc.regressedPages.length}, improved=${bc.improvedPages.length} ` +
        `(maxRegression=${(bc.maxRegression * 100).toFixed(2)}pt)`,
    );
  }

  if (report.failureReasons.length > 0) {
    lines.push("Failure reasons:");
    for (const reason of report.failureReasons) {
      lines.push(`  - ${reason}`);
    }
  }

  if (report.topWorstPages.length > 0) {
    lines.push("Top worst pages across corpus:");
    for (const p of report.topWorstPages.slice(0, 8)) {
      const deltaStr =
        p.deltaDiffPixelRatio !== undefined
          ? ` delta=${p.deltaDiffPixelRatio >= 0 ? "+" : ""}${(p.deltaDiffPixelRatio * 100).toFixed(
              2,
            )}pt`
          : "";
      const linkFlag = p.hasLinkMismatch ? " [LINK]" : "";
      lines.push(
        `  ${p.deckId} P${String(p.pageNumber).padStart(2, "0")}: ` +
          `[${p.severity.toUpperCase()}] diff=${(p.diffPixelRatio * 100).toFixed(2)}% ` +
          `ssim=${p.ssim.toFixed(4)} recall=${(p.textRecall * 100).toFixed(1)}%` +
          `${deltaStr}${linkFlag}`,
      );
    }
  }

  lines.push(`Dashboard HTML: ${dashboardHtmlPath}`);
  return lines.join("\n");
}
