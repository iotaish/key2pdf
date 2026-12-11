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
  deno task diff [options] <file-or-dir.key...>

Options:
  --out <dir>              出力先ディレクトリ（既定: .diff-report/<deck-name>）
  --cache-dir <dir>        Oracle PDF / Swift バイナリキャッシュ先（既定: .diff-cache）
  --width <px>             比較ラスタライズ横幅 px（既定: 1280、最小 160）
  --no-oracle-cache        Keynote Oracle PDF キャッシュを使わず再生成する
  --oracle-pdf <path>      Keynote.app の代わりに既存の正解 PDF を指定する（単一入力向け）
  --no-build               dist/key2pdf.bundle.js の事前ビルドをスキップする
  --max-diff-ratio <0..1>  許容する最大画素差分率（例: 0.05）
  --strict                 ページ数不一致・リンク不一致・閾値超過・ブラウザエラー時に終了コード 1 を返す
  --open                   完了後に比較レポート HTML を既定ブラウザで開く（macOS）
  --executable-path <path> Playwright で使用する Chromium 実行ファイルパスを明示指定する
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
  const actualInspectionPool = dedupeNormalizedUrls([
    ...actualUnion,
    ...actualRawTokens,
  ]);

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
        candidate.length > oracleEntry.url.length && candidate.startsWith(oracleEntry.url)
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

  const hasMismatch = onlyInOracle.length > 0 || onlyInActual.length > 0 ||
    overConcatenated.length > 0;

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
  const normalized = String(text ?? "").normalize("NFKC").toLowerCase();
  const addToken = (tok: string) => {
    if (!tok) return;
    counts.set(tok, (counts.get(tok) || 0) + 1);
  };

  // 英数字・記号を含む単語トークン
  for (const match of normalized.matchAll(/[a-z0-9][a-z0-9_./:-]*/g)) {
    addToken(match[0]);
  }
  // 日本語・CJK 文字列は 2-gram（1文字のみなら単文字）で比較
  for (
    const match of normalized.matchAll(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu,
    )
  ) {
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
  const oracleNorm = String(oracleText ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
  const actualNorm = String(actualText ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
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
  const tokenPrecision = actualTotal === 0
    ? (oracleTotal === 0 ? 1 : 0)
    : intersection / actualTotal;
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
        page.oracleMissing || page.actualMissing || urlComparison.hasMismatch || overMaxThreshold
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
    const avgDiffPixelRatio = pageCount > 0
      ? pages.reduce((acc, p) => acc + p.diffPixelRatio, 0) / pageCount
      : 0;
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
        `最大画素差分率 ${(maxDiffPixelRatio * 100).toFixed(2)}% が許容上限 ${
          (maxDiffRatio * 100).toFixed(2)
        }% を超過`,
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

/**
 * テンプレート HTML 内の "__REPORT_JSON__" プレースホルダへ JSON を安全に埋め込む
 */
export function renderDiffReportHtml(templateHtml: string, report: DeckDiffReport): string {
  const quotedPlaceholder = '"__REPORT_JSON__"';
  const rawPlaceholder = "__REPORT_JSON__";
  const target = templateHtml.includes(quotedPlaceholder)
    ? quotedPlaceholder
    : templateHtml.includes(rawPlaceholder)
    ? rawPlaceholder
    : null;
  if (!target) {
    throw new Error(`Template HTML does not contain ${rawPlaceholder}`);
  }
  const safeJson = JSON.stringify(report).replace(/<\//g, "<\\/");
  return templateHtml.replace(target, () => safeJson);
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
    .sort((a, b) =>
      (b.urlComparison.hasMismatch ? 1 : 0) - (a.urlComparison.hasMismatch ? 1 : 0) ||
      b.diffPixelRatio - a.diffPixelRatio ||
      a.ssim - b.ssim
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
