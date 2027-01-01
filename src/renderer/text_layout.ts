// src/renderer/text_layout.ts — フォント解決・日本語約物/禁則折り返し・多段組・装飾ラン描画

import { rotatePointAround } from "../shared/geometry.ts";
import type { Canvas2DContextLike, IwaData, LineTransform, TextLineEntry } from "../types.ts";
import {
  applyCanvasShadow,
  buildCanvasFillStyle,
  clearCanvasShadow,
  strokeCurrentPath,
  withBoxFrame,
} from "./box_context.ts";

export const SANS_FONT_STACK =
  '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", "Noto Sans JP", system-ui, sans-serif';
export const SERIF_FONT_STACK =
  '"Hiragino Mincho ProN", "Yu Mincho", "MS PMincho", "Times New Roman", "Noto Serif JP", Georgia, serif';
export const ROUNDED_FONT_STACK =
  '"Hiragino Maru Gothic ProN", "Hiragino Sans", "Yu Gothic", "Meiryo", "Noto Sans JP", system-ui, sans-serif';
export const MONO_FONT_STACK =
  '"Menlo", "Monaco", "SFMono-Regular", "Consolas", "Noto Sans Mono CJK JP", monospace';

const POSTSCRIPT_FAMILY_MAP: ReadonlyArray<[RegExp, string]> = [
  [/^HiraKakuProN/i, '"Hiragino Kaku Gothic ProN", "Hiragino Sans"'],
  [/^HiraginoSans/i, '"Hiragino Sans"'],
  [/^HiraMinProN/i, '"Hiragino Mincho ProN"'],
  [/^HiraMaruProN/i, '"Hiragino Maru Gothic ProN"'],
  [/^YuGo/i, '"Yu Gothic"'],
  [/^YuMin/i, '"Yu Mincho"'],
  [/^HelveticaNeue/i, '"Helvetica Neue"'],
  [/^Helvetica/i, '"Helvetica"'],
  [/^TimesNewRoman/i, '"Times New Roman"'],
  [/^CourierNew/i, '"Courier New"'],
  [/^AvenirNext/i, '"Avenir Next"'],
  [/^SFPro/i, '"SF Pro Display", "SF Pro Text"'],
  [/^UDEVGothic/i, '"UDEV Gothic", "UDEVGothic", "Osaka-Mono"'],
  [/^HackGen/i, '"HackGen", "Osaka-Mono"'],
  [/^Cica/i, '"Cica", "Osaka-Mono"'],
  [/^Ricty/i, '"Ricty", "Osaka-Mono"'],
];

export function isMonoFont(fontName: unknown): boolean {
  return /menlo|monaco|courier|consolas|sfmono|sourcecodepro|firacode|jetbrains|inconsolata|udevgothic|cica|ricty|hackgen|bizud.*gothic|mono/i.test(
    String(fontName || ""),
  );
}

function isSerifFont(fontName: unknown): boolean {
  return /mincho|minpron|times|georgia|palatino|baskerville|garamond|cochin|serif/i.test(
    String(fontName || ""),
  );
}

function isRoundedFont(fontName: unknown): boolean {
  return /maru|round/i.test(String(fontName || ""));
}

function isCjkFont(fontName: unknown): boolean {
  return /hira|hiragino|yugo|yumin|noto.*(?:jp|cjk|sc|tc|kr)|meiryo|gothic|mincho|osaka|toppan|tsukushi/i.test(
    String(fontName || ""),
  );
}

function hasCjkChars(text: string): boolean {
  return /[\u3000-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(String(text || ""));
}

function resolveFontWeight(run: IwaData | null | undefined): string {
  if (run?.bold) return "700";
  const fn = String(run?.fontName || "");
  if (/(?:bold|heavy|black|extrab|ultrab|-w[7-9]\b)/i.test(fn)) return "700";
  if (/(?:semibold|demibold|-w[56]\b)/i.test(fn)) return "600";
  if (/(?:medium|-w4\b)/i.test(fn)) return "500";
  if (/(?:light|thin|ultralight|-w[12]\b)/i.test(fn)) return "300";
  return "";
}

function resolveCssFamilyStack(fontName: unknown): string {
  const raw = String(fontName || "").trim();
  const fallback = isMonoFont(raw)
    ? MONO_FONT_STACK
    : isSerifFont(raw)
      ? SERIF_FONT_STACK
      : isRoundedFont(raw)
        ? ROUNDED_FONT_STACK
        : SANS_FONT_STACK;
  if (!raw) return fallback;

  for (const [pattern, cssName] of POSTSCRIPT_FAMILY_MAP) {
    if (pattern.test(raw)) return `${cssName}, ${fallback}`;
  }
  const baseName = raw
    .replace(/[-_](?:Regular|Bold|Italic|Oblique|Medium|Light|Semibold|W\d+).*$/i, "")
    .replace(/PS(?:MT|BoldMT|ItalicMT)?$/i, "")
    .replace(/[^A-Za-z0-9\s\-_]/g, "")
    .trim();
  return baseName ? `"${baseName}", ${fallback}` : fallback;
}

export function buildFont(run: IwaData | null | undefined): string {
  const baseSize = Math.max(10, Number(run?.fontSize) || 22);
  const fontSize =
    run?.superscript === 1 || run?.superscript === 2
      ? Math.max(8, Math.round(baseSize * 0.65))
      : baseSize;
  const fn = String(run?.fontName || "");
  const isItalic = Boolean(run?.italic) || /(?:italic|oblique)/i.test(fn);
  const italic = isItalic ? "italic " : "";
  const weight = resolveFontWeight(run);
  const weightPrefix = weight ? `${weight} ` : "";
  const family = resolveCssFamilyStack(fn);
  return `${italic}${weightPrefix}${fontSize}px ${family}`;
}

function effectiveRunFontSize(run: IwaData | null | undefined): number {
  const base = Math.max(10, Number(run?.fontSize) || 22);
  return run?.superscript === 1 || run?.superscript === 2
    ? Math.max(8, Math.round(base * 0.65))
    : base;
}

const PALT_OPEN_CHARS = "（「『【〔〈《";
const PALT_CLOSE_CHARS = "）」』】〕〉》、。";

function isPaltChar(ch: string): boolean {
  return PALT_OPEN_CHARS.includes(ch) || PALT_CLOSE_CHARS.includes(ch);
}

function charWidthOf(
  ctx: Canvas2DContextLike,
  font: string,
  ch: string,
  charCache: Map<string, number> | null | undefined,
): number {
  if (!charCache) return Number(ctx.measureText(ch).width) || 0;
  const key = `${font}\0${ch}`;
  let w = charCache.get(key);
  if (w === undefined) {
    w = Number(ctx.measureText(ch).width) || 0;
    charCache.set(key, w);
  }
  return w;
}

function measureRunText(
  ctx: Canvas2DContextLike,
  run: IwaData | null | undefined,
  text: string,
  charCache: Map<string, number> | null | undefined,
): number {
  const str = String(text || "");
  if (!str) return 0;
  let w = Number(ctx.measureText(str).width) || 0;
  const chars = Array.from(str);
  const tracking = Number(run?.tracking) || 0;
  if (tracking !== 0) {
    w += tracking * effectiveRunFontSize(run) * chars.length;
  }
  for (const ch of chars) {
    if (isPaltChar(ch)) w -= 0.5 * charWidthOf(ctx, ctx.font, ch, charCache);
  }
  return w;
}

interface TabStopInfo {
  pos: number;
  alignment: number;
  leader: string;
}

function nextTabStopInfo(pos: number, tabs: IwaData[] | null | undefined): TabStopInfo | null {
  if (Array.isArray(tabs)) {
    let best: TabStopInfo | null = null;
    for (const t of tabs) {
      const p = Number(t?.pos);
      if (Number.isFinite(p) && p > pos && (!best || p < best.pos)) {
        best = {
          pos: p,
          alignment: Number.isFinite(Number(t?.alignment)) ? Number(t.alignment) : 0,
          leader: typeof t?.leader === "string" ? t.leader : "",
        };
      }
    }
    return best;
  }
  return null;
}

function nextTabStop(pos: number, tabs: IwaData[] | null | undefined): number | null {
  return nextTabStopInfo(pos, tabs)?.pos ?? null;
}

function tabAdvanceWidth(
  pos: number,
  tabs: IwaData[] | null | undefined,
  defaultTabStops: number,
  fontSize: number,
): number {
  const stop = nextTabStop(pos, tabs);
  if (stop !== null) return Math.max(0, stop - pos);
  const interval =
    Number.isFinite(defaultTabStops) && defaultTabStops > 0
      ? defaultTabStops
      : Math.max(24, (Number(fontSize) || 24) * 3);
  return (Math.floor(pos / interval) + 1) * interval - pos;
}

function measureFontMetrics(
  ctx: Canvas2DContextLike,
  font: string,
  fontSize: number,
  hasCjk = true,
): { ascent: number; descent: number; actualRatio: number } {
  const prevBaseline = ctx.textBaseline;
  const sample = hasCjk ? "あMg" : "Mg";
  ctx.font = font;

  ctx.textBaseline = "top";
  const mTop = ctx.measureText(sample);

  ctx.textBaseline = "alphabetic";
  const mAlpha = ctx.measureText(sample);
  ctx.textBaseline = prevBaseline;

  const topToAlpha =
    Number.isFinite(mTop?.alphabeticBaseline) && mTop.alphabeticBaseline < 0
      ? -mTop.alphabeticBaseline
      : null;
  const ascent =
    topToAlpha ??
    (Number.isFinite(mAlpha?.fontBoundingBoxAscent) && mAlpha.fontBoundingBoxAscent > 0
      ? mAlpha.fontBoundingBoxAscent
      : Number.isFinite(mAlpha?.actualBoundingBoxAscent) && mAlpha.actualBoundingBoxAscent > 0
        ? mAlpha.actualBoundingBoxAscent
        : fontSize * 0.85);
  const descent =
    Number.isFinite(mAlpha?.fontBoundingBoxDescent) && mAlpha.fontBoundingBoxDescent >= 0
      ? mAlpha.fontBoundingBoxDescent
      : Number.isFinite(mAlpha?.actualBoundingBoxDescent) && mAlpha.actualBoundingBoxDescent >= 0
        ? mAlpha.actualBoundingBoxDescent
        : fontSize * 0.15;

  const actAsc =
    Number.isFinite(mAlpha?.actualBoundingBoxAscent) && mAlpha.actualBoundingBoxAscent > 0
      ? mAlpha.actualBoundingBoxAscent
      : ascent;
  const actDesc =
    Number.isFinite(mAlpha?.actualBoundingBoxDescent) && mAlpha.actualBoundingBoxDescent >= 0
      ? mAlpha.actualBoundingBoxDescent
      : descent;
  return {
    ascent,
    descent,
    actualRatio: fontSize > 0 ? (actAsc + actDesc) / fontSize : 1.0,
  };
}

function collectCharEntries(
  ctx: Canvas2DContextLike,
  font: string,
  text: string,
  totalWidth: number,
  charCache: Map<string, number> | null | undefined,
  run: IwaData | null | undefined,
  tabs: IwaData[] | null | undefined,
  defaultTabStops: number,
  runStartPos = 0,
): Array<{ ch: string; width: number }> {
  const chars = Array.from(String(text || ""));
  if (chars.length === 0) return [];
  ctx.font = font;
  const rawWidths = chars.map((ch) => charWidthOf(ctx, font, ch, charCache));
  const tracking = Number(run?.tracking) || 0;
  const trackExtra = tracking !== 0 ? tracking * effectiveRunFontSize(run) : 0;
  const adjWidths = chars.map((ch, i) => {
    if (ch === "\t") return 0;
    let w = rawWidths[i];
    if (run && isPaltChar(ch)) w *= 0.5;
    if (trackExtra !== 0) w += trackExtra;
    return w;
  });
  if (chars.some((c) => c === "\t")) {
    let pos = Number(runStartPos) || 0;
    const fs = run ? effectiveRunFontSize(run) : 20;
    for (let i = 0; i < chars.length; i++) {
      if (chars[i] === "\t") {
        adjWidths[i] = tabAdvanceWidth(
          pos,
          Array.isArray(tabs) ? tabs : null,
          Number(defaultTabStops) || 0,
          fs,
        );
      }
      pos += adjWidths[i];
    }
  }
  const rawSum = adjWidths.reduce((s, w) => s + w, 0);
  const scale = rawSum > 0 && totalWidth > 0 ? totalWidth / rawSum : 1;
  return chars.map((ch, idx) => ({ ch, width: adjWidths[idx] * scale }));
}

const NO_LINE_START_RE = /^[、。，．・：；？！゛゜ゝゞヽヾー’”）〕］｝〉》」』】°′″℃％‰.,!?;:)\]}]/;
const NO_LINE_END_RE = /^[（〔［｛〈《「『【‘“([{]/;

interface TextToken {
  text: string;
  isBreak?: boolean;
  isTab?: boolean;
  isSpace?: boolean;
  isWord?: boolean;
}

function tokenizeRunText(text: string): TextToken[] {
  const tokens: TextToken[] = [];
  const str = String(text || "");
  let i = 0;
  while (i < str.length) {
    const ch = str[i];
    if (ch === "\u2028" || ch === "\r") {
      tokens.push({ text: ch, isBreak: true });
      i++;
    } else if (ch === "\t") {
      tokens.push({ text: ch, isTab: true });
      i++;
    } else if (ch === " ") {
      tokens.push({ text: ch, isSpace: true });
      i++;
    } else if (/[A-Za-z0-9_'".,!?;:\-/]/.test(ch)) {
      let j = i + 1;
      while (j < str.length && /[A-Za-z0-9_'".,!?;:-]/.test(str[j])) {
        j++;
      }
      tokens.push({ text: str.slice(i, j), isWord: j - i > 1 });
      i = j;
    } else {
      tokens.push({ text: ch });
      i++;
    }
  }
  return tokens;
}

export function wrapStyledParagraph(
  ctx: Canvas2DContextLike,
  para: IwaData,
  maxWidth: number,
  fallbackFontSize = 24,
  charCache: Map<string, number> = new Map(),
): IwaData[] {
  const baseRuns: IwaData[] = para.runs || [];
  const defaultFs = Math.max(10, Number(para.fontSize) || Number(fallbackFontSize) || 24);
  if (baseRuns.length === 0) {
    return [{ runs: [], width: 0, maxFontSize: defaultFs, lineIndexInPara: 0 }];
  }

  const markerGeom = para.listMarkerGeometry;
  const runs: IwaData[] = para.listMarker
    ? [
        (() => {
          const baseFirst = baseRuns[0];
          const baseMarkerFs =
            markerGeom && markerGeom.scaleWithText === false
              ? 24
              : Math.max(10, Number(baseFirst.fontSize) || defaultFs);
          const markerFs =
            markerGeom && Number.isFinite(markerGeom.scale) && markerGeom.scale > 0
              ? Math.max(8, Math.round(baseMarkerFs * markerGeom.scale))
              : baseFirst.fontSize;
          const markerShift =
            (Number(baseFirst.baselineShift) || 0) +
            (markerGeom && Number.isFinite(markerGeom.baselineOffset)
              ? Number(markerGeom.baselineOffset)
              : 0);
          return {
            ...baseFirst,
            text: para.listMarker,
            fontSize: markerFs,
            baselineShift: markerShift,
            color: para.listMarkerColor || baseFirst.color,
            fontName: para.listMarkerFontName || baseFirst.fontName,
            textShadow: para.listMarkerShadow || baseFirst.textShadow || null,
            textFillGradient: null,
            underline: false,
            strikethru: false,
            backgroundColor: null,
            rubyText: null,
            isListMarker: true,
          };
        })(),
        ...baseRuns,
      ]
    : baseRuns;

  const firstLineIndent = Math.max(0, Number(para.firstLineIndent) || 0);
  const leftIndent = Math.max(0, Number(para.leftIndent) || 0);
  const rightIndent = Math.max(0, Number(para.rightIndent) || 0);
  const lineMaxWidth = (lineIdx: number): number => {
    const indent = lineIdx === 0 ? firstLineIndent : leftIndent;
    return Math.max(20, maxWidth - indent - rightIndent);
  };

  const lines: IwaData[] = [];
  let currentLineRuns: IwaData[] = [];
  let currentLineWidth = 0;
  let currentMaxFs = 0;

  const paraTabs: IwaData[] | null = Array.isArray(para.tabs) ? para.tabs : null;
  const paraDefaultTab = Number(para.defaultTabStops) || 0;

  const pushCurrentLine = (): void => {
    lines.push({
      runs: currentLineRuns,
      width: currentLineWidth,
      maxFontSize: currentMaxFs || defaultFs,
      lineIndexInPara: lines.length,
      tabs: paraTabs,
      defaultTabStops: paraDefaultTab,
    });
    currentLineRuns = [];
    currentLineWidth = 0;
    currentMaxFs = 0;
  };

  const appendPiece = (
    run: IwaData,
    font: string,
    runFs: number,
    text: string,
    width: number,
  ): void => {
    const last = currentLineRuns[currentLineRuns.length - 1];
    if (last && last.font === font && last._runRef === run) {
      last.text += text;
      last.width += width;
    } else {
      currentLineRuns.push({ ...run, _runRef: run, text, font, width });
    }
    currentLineWidth += width;
    currentMaxFs = Math.max(currentMaxFs, runFs);
  };

  const runItems = runs.map((run) => ({
    run,
    font: buildFont(run),
    runFs: Math.max(10, Number(run.fontSize) || defaultFs),
    tokens: tokenizeRunText(run.text),
  }));
  const decChar =
    typeof para.decimalTab === "string" && para.decimalTab.length > 0 ? para.decimalTab : ".";

  const measureTabFieldAhead = (
    startRunIdx: number,
    startTokIdx: number,
  ): { fullW: number; beforeDecW: number } => {
    let fullW = 0;
    let beforeDecW = 0;
    let foundDec = false;
    for (let r = startRunIdx; r < runItems.length; r++) {
      const item = runItems[r];
      ctx.font = item.font;
      const tStart = r === startRunIdx ? startTokIdx + 1 : 0;
      let stop = false;
      for (let k = tStart; k < item.tokens.length; k++) {
        const t = item.tokens[k];
        if (t.isTab || t.isBreak) {
          stop = true;
          break;
        }
        const tw = measureRunText(ctx, item.run, t.text, charCache);
        if (!foundDec) {
          const decIdx = t.text.indexOf(decChar);
          if (decIdx >= 0) {
            beforeDecW +=
              decIdx > 0 ? measureRunText(ctx, item.run, t.text.slice(0, decIdx), charCache) : 0;
            foundDec = true;
          } else {
            beforeDecW += tw;
          }
        }
        fullW += tw;
      }
      if (stop) break;
    }
    return { fullW, beforeDecW: foundDec ? beforeDecW : fullW };
  };

  for (let runIdx = 0; runIdx < runItems.length; runIdx++) {
    const { run, font, runFs, tokens } = runItems[runIdx];
    ctx.font = font;

    for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
      const tok = tokens[tIdx];
      if (tok.isBreak) {
        pushCurrentLine();
        continue;
      }

      if (tok.isTab) {
        let stopInfo = nextTabStopInfo(currentLineWidth, paraTabs);
        if (!stopInfo || (stopInfo.alignment === 0 && !stopInfo.leader)) {
          let tabAdv = tabAdvanceWidth(currentLineWidth, paraTabs, paraDefaultTab, runFs);
          if (
            currentLineWidth + tabAdv > lineMaxWidth(lines.length) &&
            currentLineRuns.length > 0
          ) {
            pushCurrentLine();
            tabAdv = tabAdvanceWidth(0, paraTabs, paraDefaultTab, runFs);
          }
          appendPiece(run, font, runFs, tok.text, tabAdv);
          continue;
        }
        const field = measureTabFieldAhead(runIdx, tIdx);
        ctx.font = font;
        const anchorFor = (st: TabStopInfo): number =>
          st.alignment === 1
            ? field.fullW / 2
            : st.alignment === 2
              ? field.fullW
              : st.alignment === 3
                ? field.beforeDecW
                : 0;
        let tabAdv = Math.max(0, stopInfo.pos - currentLineWidth - anchorFor(stopInfo));
        if (currentLineWidth + tabAdv > lineMaxWidth(lines.length) && currentLineRuns.length > 0) {
          pushCurrentLine();
          stopInfo = nextTabStopInfo(0, paraTabs);
          tabAdv = stopInfo
            ? Math.max(0, stopInfo.pos - anchorFor(stopInfo))
            : tabAdvanceWidth(0, paraTabs, paraDefaultTab, runFs);
        }
        currentLineRuns.push({
          ...run,
          _runRef: null,
          text: "\t",
          font,
          width: tabAdv,
          isTabRun: true,
          tabLeader: stopInfo?.leader || "",
        });
        currentLineWidth += tabAdv;
        currentMaxFs = Math.max(currentMaxFs, runFs);
        continue;
      }

      const tokW = measureRunText(ctx, run, tok.text, charCache);
      const maxW = lineMaxWidth(lines.length);

      if (currentLineWidth + tokW > maxW && currentLineRuns.length > 0) {
        if (tok.isSpace) {
          pushCurrentLine();
          continue;
        }

        let carriedText = "";
        let carriedRun: IwaData | null = null;
        if (NO_LINE_START_RE.test(tok.text) && currentLineRuns.length > 0) {
          const lastRun = currentLineRuns[currentLineRuns.length - 1];
          if (lastRun.text.length > 1 && !NO_LINE_START_RE.test(lastRun.text.slice(-1))) {
            const popped = lastRun.text.slice(-1);
            lastRun.text = lastRun.text.slice(0, -1);
            ctx.font = lastRun.font;
            const newW = measureRunText(ctx, lastRun, lastRun.text, charCache);
            currentLineWidth -= lastRun.width - newW;
            lastRun.width = newW;
            carriedText = popped;
            carriedRun = lastRun;
            ctx.font = font;
          }
        }

        pushCurrentLine();
        if (carriedText && carriedRun) {
          ctx.font = carriedRun.font;
          const cw = measureRunText(ctx, carriedRun, carriedText, charCache);
          appendPiece(
            carriedRun._runRef || carriedRun,
            carriedRun.font,
            carriedRun.fontSize || runFs,
            carriedText,
            cw,
          );
          ctx.font = font;
        }
      }

      if (tok.isWord && tokW > lineMaxWidth(lines.length) && currentLineRuns.length === 0) {
        let seg = "";
        for (const ch of tok.text) {
          const nextSeg = seg + ch;
          const segW = measureRunText(ctx, run, nextSeg, charCache);
          if (segW > lineMaxWidth(lines.length) && seg.length > 0) {
            appendPiece(run, font, runFs, seg, measureRunText(ctx, run, seg, charCache));
            pushCurrentLine();
            seg = ch;
          } else {
            seg = nextSeg;
          }
        }
        if (seg) {
          appendPiece(run, font, runFs, seg, measureRunText(ctx, run, seg, charCache));
        }
        continue;
      }

      if (NO_LINE_END_RE.test(tok.text) && tIdx + 1 < tokens.length && currentLineRuns.length > 0) {
        const nextTok = tokens[tIdx + 1];
        const nextW = nextTok.isBreak
          ? 0
          : nextTok.isTab
            ? tabAdvanceWidth(currentLineWidth + tokW, paraTabs, paraDefaultTab, runFs)
            : measureRunText(ctx, run, nextTok.text, charCache);
        if (currentLineWidth + tokW + nextW > lineMaxWidth(lines.length)) {
          pushCurrentLine();
        }
      }

      appendPiece(run, font, runFs, tok.text, tokW);
    }
  }

  if (currentLineRuns.length > 0 || lines.length === 0) {
    pushCurrentLine();
  }
  return lines;
}

export function resolveLineSpacingMetrics(
  ctx: Canvas2DContextLike,
  para: IwaData,
  line: IwaData,
  fallbackFontSize: number,
): {
  hasCjk: boolean;
  lineAscent: number;
  lineDescent: number;
  extraAboveBaseline: number;
  lineHeightPx: number;
} {
  const runs: IwaData[] = line.runs || [];
  const lineText = runs.map((r) => r.text || "").join("");
  const hasCjk = hasCjkChars(lineText);
  const hasMono =
    runs.length > 0 ? runs.some((r) => isMonoFont(r?.fontName)) : isMonoFont(para.fontName);
  const hasCjkFont =
    runs.length > 0
      ? runs.some((r) => isCjkFont(r?.fontName) && !isMonoFont(r?.fontName))
      : isCjkFont(para.fontName) && !isMonoFont(para.fontName);
  const hasCjkMono =
    runs.length > 0
      ? runs.some((r) => isCjkFont(r?.fontName) && isMonoFont(r?.fontName))
      : isCjkFont(para.fontName) && isMonoFont(para.fontName);
  const maxFs = Math.max(10, Number(line.maxFontSize) || Number(para.fontSize) || fallbackFontSize);

  let lineAscent = 0;
  let lineDescent = 0;
  for (const run of runs) {
    if (!run.text) continue;
    const fs = Math.max(10, Number(run.fontSize) || maxFs);
    const m = measureFontMetrics(ctx, run.font, fs, hasCjk || hasCjkFont);
    lineAscent = Math.max(lineAscent, m.ascent);
    lineDescent = Math.max(lineDescent, m.descent);
  }
  if (lineAscent <= 0) {
    const fallbackFont = runs[0]?.font || buildFont({ fontSize: maxFs, fontName: para.fontName });
    const m = measureFontMetrics(ctx, fallbackFont, maxFs, hasCjk || hasCjkFont);
    lineAscent = m.ascent > 0 ? m.ascent : maxFs * 0.85;
    lineDescent = m.descent >= 0 ? m.descent : maxFs * 0.15;
  }

  const minBaseRatio = hasMono ? 1.19 : hasCjkFont ? 1.0 : 1.18;
  const baseAscDesc = Math.max(lineAscent + lineDescent, maxFs * minBaseRatio);
  const leadingPx = hasCjkFont
    ? maxFs * 0.5
    : hasCjk && !hasCjkMono
      ? Math.max(0, maxFs * 0.5 - Math.max(0, lineDescent - maxFs * 0.12))
      : 0;

  const ls = para.lineSpacing;
  const mode = Number.isFinite(ls?.mode) ? Number(ls.mode) : 0;
  const rawAmt = Number.isFinite(ls?.amount)
    ? Number(ls.amount)
    : Number.isFinite(para.lineHeight) && Number(para.lineHeight) > 0
      ? Number(para.lineHeight)
      : 1.2;

  const naturalH = baseAscDesc + leadingPx;
  let lineHeightPx = naturalH;
  let extraAboveBaseline = 0;

  if (mode === 1) {
    lineHeightPx = Math.max(naturalH, rawAmt);
    extraAboveBaseline = Math.max(0, lineHeightPx - naturalH);
  } else if (mode === 2) {
    lineHeightPx = rawAmt > 0 ? rawAmt : naturalH;
    extraAboveBaseline = lineHeightPx - naturalH;
  } else if (mode === 3) {
    lineHeightPx = rawAmt > 0 ? Math.min(naturalH, rawAmt) : naturalH;
    extraAboveBaseline = lineHeightPx - naturalH;
  } else if (mode === 4) {
    lineHeightPx = naturalH + Math.max(0, rawAmt);
    extraAboveBaseline = 0;
  } else {
    const mult = rawAmt > 0 ? rawAmt : 1.0;
    const scaledBase = baseAscDesc * mult;
    extraAboveBaseline = Math.max(0, scaledBase - baseAscDesc);
    // 段落前余白(spaceBefore)と併用される 0.2 等の上限クランプ解除（下限1pxのみ維持）
    lineHeightPx = Math.max(1, scaledBase + leadingPx);
  }

  return {
    hasCjk,
    lineAscent,
    lineDescent,
    extraAboveBaseline,
    lineHeightPx,
  };
}

export interface ComputedColumn {
  x: number;
  width: number;
}

export function computeColumnGeometry(
  columns: IwaData | null | undefined,
  contentLeft: number,
  contentW: number,
): { columns: ComputedColumn[] } | null {
  if (!columns || !Number.isFinite(contentW) || contentW <= 0) return null;
  let cols: ComputedColumn[] | null = null;
  if (columns.mode === "equal") {
    const count = Math.max(1, Math.round(Number(columns.count) || 1));
    if (count < 2) return null;
    const gap = Math.max(0, Number(columns.gap) || 0);
    const colW = (contentW - gap * (count - 1)) / count;
    if (colW < 20) return null;
    cols = Array.from({ length: count }, (_, i) => ({
      x: contentLeft + i * (colW + gap),
      width: colW,
    }));
  } else if (columns.mode === "nonEqual") {
    const following: IwaData[] = Array.isArray(columns.following) ? columns.following : [];
    if (following.length === 0) return null;
    const widths = [Number(columns.first) || 0, ...following.map((f) => Number(f?.width) || 0)];
    const gaps = following.map((f) => Math.max(0, Number(f?.gap) || 0));
    if (widths.some((w) => w < 20)) return null;
    const total = widths.reduce((s, w) => s + w, 0) + gaps.reduce((s, g) => s + g, 0);
    const scale = total > contentW && total > 0 ? contentW / total : 1;
    cols = [];
    let x = contentLeft;
    for (let i = 0; i < widths.length; i++) {
      cols.push({ x, width: widths[i] * scale });
      x += widths[i] * scale + (i < gaps.length ? gaps[i] * scale : 0);
    }
  }
  if (!cols || cols.length < 2) return null;
  return { columns: cols };
}

export function assignColumnsToLines(
  columns: ComputedColumn[],
  lines: IwaData[],
  columnHeight: number | null,
): number[] {
  const colCount = columns.length;
  const colOf = new Array<number>(lines.length).fill(0);
  const paraGap = (line: IwaData, prevY: number, prevLh: number): number =>
    Math.max(0, line.yOffset - prevY - prevLh);
  let prevY = 0;
  let prevLh = 0;
  if (columnHeight === null) {
    const per = Math.max(1, Math.ceil(lines.length / colCount));
    for (let i = 0; i < lines.length; i++) {
      colOf[i] = Math.min(colCount - 1, Math.floor(i / per));
    }
  } else {
    let colIdx = 0;
    let colUsed = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const gap = paraGap(line, prevY, prevLh);
      if (
        colIdx < colCount - 1 &&
        colUsed > 0 &&
        colUsed + gap + line.lineHeightPx > columnHeight
      ) {
        colIdx++;
        colUsed = line.lineHeightPx;
      } else {
        colUsed += gap + line.lineHeightPx;
      }
      colOf[i] = colIdx;
      prevY = line.yOffset;
      prevLh = line.lineHeightPx;
    }
  }
  const colYs = new Array<number>(colCount).fill(0);
  prevY = 0;
  prevLh = 0;
  let lastCol = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const c = colOf[i];
    const gap = paraGap(line, prevY, prevLh);
    line.column = c;
    if (c !== lastCol) {
      line.columnYOffset = 0;
      colYs[c] = line.lineHeightPx;
    } else {
      colYs[c] += gap;
      line.columnYOffset = colYs[c];
      colYs[c] += line.lineHeightPx;
    }
    prevY = line.yOffset;
    prevLh = line.lineHeightPx;
    lastCol = c;
  }
  return colYs;
}

/**
 * 下線・打ち消し線 (run全体 または wordOnly 単語単位) を描画する
 */
function drawTextDecorationLine(
  ctx: Canvas2DContextLike,
  y: number,
  color: string,
  lineWidth: number,
  wordOnly: boolean,
  curX: number,
  run: IwaData,
  charEntries: Array<{ ch: string; width: number }> | null,
  lineTabs: IwaData[] | null,
  lineDefaultTab: number,
  runStartPos: number,
  charCache: Map<string, number> | null | undefined,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  if (!wordOnly) {
    ctx.beginPath();
    ctx.moveTo(curX, y);
    ctx.lineTo(curX + run.width, y);
    ctx.stroke();
    return;
  }
  const entries =
    charEntries ||
    collectCharEntries(
      ctx,
      run.font,
      String(run.text || ""),
      run.width,
      charCache,
      run,
      lineTabs,
      lineDefaultTab,
      runStartPos,
    );
  let segStart: number | null = null;
  let segW = 0;
  let penX = curX;
  for (const entry of entries) {
    if (!/\s/.test(entry.ch)) {
      if (segStart === null) segStart = penX;
      segW += entry.width;
    } else if (segStart !== null && segW > 0) {
      ctx.beginPath();
      ctx.moveTo(segStart, y);
      ctx.lineTo(segStart + segW, y);
      ctx.stroke();
      segStart = null;
      segW = 0;
    }
    penX += entry.width;
  }
  if (segStart !== null && segW > 0) {
    ctx.beginPath();
    ctx.moveTo(segStart, y);
    ctx.lineTo(segStart + segW, y);
    ctx.stroke();
  }
}

export function drawStyledLineRuns(
  ctx: Canvas2DContextLike,
  line: IwaData,
  lineStartX: number,
  baselineY: number,
  textLines: TextLineEntry[] | null,
  charCache: Map<string, number> | null | undefined,
  lineTransform: LineTransform | null = null,
): void {
  const pdfRuns: Array<{
    text: string;
    fontSize: number;
    isMono: boolean;
    width: number;
    chars: Array<{ ch: string; width: number }>;
  }> = [];
  let curX = lineStartX;
  const { lineAscent, lineDescent } = line;
  for (const run of line.runs || []) {
    if (!run.text) continue;
    ctx.font = run.font;
    const fillColor = String(run.color || "#000000");
    const baseFs = Math.max(10, Number(run.fontSize) || 20);
    const fs =
      run.superscript === 1 || run.superscript === 2
        ? Math.max(8, Math.round(baseFs * 0.65))
        : baseFs;
    const baselineShift = Number(run.baselineShift) || 0;
    const runBaselineY =
      (run.superscript === 1
        ? baselineY - baseFs * 0.35
        : run.superscript === 2
          ? baselineY + baseFs * 0.2
          : baselineY) - baselineShift;

    if (run.isTabRun) {
      if (run.tabLeader && run.width > 0) {
        ctx.fillStyle = fillColor;
        const lw = Math.max(2, Number(ctx.measureText(run.tabLeader).width) || fs * 0.4);
        const maxEndX = curX + Math.min(run.width, 10000) - 1;
        let lx = curX + 2;
        while (lx + lw <= maxEndX) {
          ctx.fillText(run.tabLeader, lx, runBaselineY);
          lx += lw;
        }
      }
      if (textLines && run.text.length > 0) {
        pdfRuns.push({
          text: run.text,
          fontSize: fs,
          isMono: isMonoFont(run.fontName),
          width: run.width,
          chars: [{ ch: "\t", width: run.width }],
        });
      }
      curX += run.width;
      continue;
    }

    if (run.backgroundColor) {
      ctx.fillStyle = run.backgroundColor;
      ctx.fillRect(
        curX,
        baselineY - lineAscent,
        run.width + 1,
        Math.max((line.maxFontSize || 24) * 1.15, lineAscent + lineDescent),
      );
    }

    let runFillStyle: string | CanvasGradient = fillColor;
    if (run.textFillGradient) {
      runFillStyle =
        buildCanvasFillStyle(
          ctx,
          { fillGradient: run.textFillGradient, fillColor },
          curX,
          runBaselineY - lineAscent,
          Math.max(1, run.width),
          Math.max(1, lineAscent + lineDescent),
        ) || fillColor;
    }
    ctx.fillStyle = runFillStyle;
    if (run.textShadow) {
      applyCanvasShadow(ctx, run.textShadow);
    }
    const tracking = Number(run.tracking) || 0;
    const runText = String(run.text);
    const hasTab = runText.indexOf("\t") >= 0;
    const hasPalt = Array.from(runText).some((ch) => isPaltChar(ch));
    const lineTabs: IwaData[] | null = Array.isArray(line.tabs) ? line.tabs : null;
    const lineDefaultTab = Number(line.defaultTabStops) || 0;
    const runStartPos = curX - lineStartX;
    const charEntries =
      tracking !== 0 || hasTab || hasPalt || textLines
        ? collectCharEntries(
            ctx,
            run.font,
            runText,
            run.width,
            charCache,
            run,
            lineTabs,
            lineDefaultTab,
            runStartPos,
          )
        : null;
    if (!charEntries) {
      ctx.fillText(runText, curX, runBaselineY);
      if (
        run.textStroke?.color &&
        run.textStroke?.width > 0 &&
        typeof ctx.strokeText === "function"
      ) {
        ctx.strokeStyle = run.textStroke.color;
        ctx.lineWidth = run.textStroke.width;
        ctx.strokeText(runText, curX, runBaselineY);
      }
    } else {
      const strokeRun =
        run.textStroke?.color && run.textStroke?.width > 0 && typeof ctx.strokeText === "function";
      if (strokeRun) {
        ctx.strokeStyle = run.textStroke.color;
        ctx.lineWidth = run.textStroke.width;
      }
      let penX = curX;
      let segStart = 0;
      const drawSeg = (from: number, to: number): void => {
        if (to <= from) return;
        const segText = charEntries
          .slice(from, to)
          .map((e) => e.ch)
          .join("");
        ctx.fillText(segText, penX, runBaselineY);
        if (strokeRun) ctx.strokeText(segText, penX, runBaselineY);
      };
      const flushSeg = (to: number): void => {
        drawSeg(segStart, to);
        for (let k = segStart; k < to; k++) penX += charEntries[k].width;
        segStart = to;
      };
      for (let i = 0; i < charEntries.length; i++) {
        const ch = charEntries[i].ch;
        if (ch === "\t") {
          flushSeg(i);
          penX += charEntries[i].width;
          segStart = i + 1;
          continue;
        }
        if (PALT_OPEN_CHARS.includes(ch)) {
          flushSeg(i);
          const trimmedLeft = charEntries[i].width;
          ctx.fillText(ch, penX - trimmedLeft, runBaselineY);
          if (strokeRun) ctx.strokeText(ch, penX - trimmedLeft, runBaselineY);
          penX += trimmedLeft;
          segStart = i + 1;
          continue;
        }
        const mustBreak = tracking !== 0 || isPaltChar(ch);
        if (mustBreak || i === charEntries.length - 1) {
          drawSeg(segStart, i + 1);
          for (let k = segStart; k <= i; k++) penX += charEntries[k].width;
          segStart = i + 1;
        }
      }
    }
    if (run.textShadow) clearCanvasShadow(ctx);

    if (textLines && run.text.length > 0) {
      pdfRuns.push({
        text: run.text,
        fontSize: fs,
        isMono: isMonoFont(run.fontName),
        width: run.width,
        chars:
          charEntries ||
          collectCharEntries(
            ctx,
            run.font,
            runText,
            run.width,
            charCache,
            run,
            lineTabs,
            lineDefaultTab,
            runStartPos,
          ),
      });
    }

    if (run.underline) {
      drawTextDecorationLine(
        ctx,
        runBaselineY + Math.max(2, lineDescent * 0.45),
        run.underlineColor || fillColor,
        Number(run.underlineWidth) > 0 ? Number(run.underlineWidth) : Math.max(1, fs * 0.06),
        Boolean(run.wordUnderline),
        curX,
        run,
        charEntries,
        lineTabs,
        lineDefaultTab,
        runStartPos,
        charCache,
      );
    }
    if (run.strikethru) {
      drawTextDecorationLine(
        ctx,
        runBaselineY - lineAscent * 0.36,
        run.strikethruColor || fillColor,
        Number(run.strikethruWidth) > 0 ? Number(run.strikethruWidth) : Math.max(1.5, fs * 0.07),
        Boolean(run.wordStrikethru),
        curX,
        run,
        charEntries,
        lineTabs,
        lineDefaultTab,
        runStartPos,
        charCache,
      );
    }
    if (run.rubyText) {
      const rubyFs = Math.max(6, Math.round(fs * 0.5));
      ctx.save();
      ctx.font = buildFont({ ...run, fontSize: rubyFs, superscript: 0 });
      ctx.fillStyle = runFillStyle;
      const rubyW = Number(ctx.measureText(run.rubyText).width) || 0;
      const rubyX = curX + (run.width - rubyW) / 2;
      const rubyY = runBaselineY - lineAscent - Math.max(1, rubyFs * 0.15);
      ctx.fillText(run.rubyText, rubyX, rubyY);
      ctx.restore();
    }
    curX += run.width;
  }

  if (textLines && pdfRuns.some((r) => r.text.trim().length > 0)) {
    const entry: TextLineEntry & { fontSize: number } = {
      x: lineStartX,
      y: baselineY,
      fontSize: pdfRuns[0].fontSize,
      runs: pdfRuns,
    };
    if (lineTransform?.angleDeg) {
      const rotated = rotatePointAround(
        lineStartX,
        baselineY,
        lineTransform.cx,
        lineTransform.cy,
        lineTransform.angleDeg,
      );
      entry.x = rotated.x;
      entry.y = rotated.y;
      entry.angle = lineTransform.angleDeg;
    }
    textLines.push(entry);
  }
}

export function drawRichTextItem(
  ctx: Canvas2DContextLike,
  block: IwaData,
  sceneW: number,
  _sceneH: number,
  textLines: TextLineEntry[] | null = null,
  charCache: Map<string, number> = new Map(),
): void {
  const pad = block.padding || { top: 4, right: 4, bottom: 4, left: 4 };
  const align = block.align || "left";
  const blockFallbackFs = Math.max(10, Number(block.fontSize) || 24);
  const paragraphs: IwaData[] = block.paragraphs?.length
    ? block.paragraphs
    : [
        {
          align,
          lineHeight: block.lineHeight || 1.25,
          lineSpacing: block.lineSpacing || null,
          spaceBefore: 0,
          spaceAfter: 0,
          fontSize: blockFallbackFs,
          runs: [
            {
              text: String(block.plainText || block.text || ""),
              fontSize: blockFallbackFs,
              color: block.color || "#000000",
              bold: block.bold,
              italic: block.italic,
            },
          ],
        },
      ];

  const boxLeft = Number(block.resolvedX ?? block.x) || 0;
  const boxTop = Number(block.resolvedY ?? block.y) || 0;
  const rawW = Number(block.width) || 200;
  const rawH = Number(block.height) || 48;
  const isAutoWidthBox = Number(block.geomWidth || 0) === 0;
  const hasExplicitHeight = Number(block.geomHeight || 0) > 0 || Boolean(block.hasExplicitBox);

  let wrapWidth = isAutoWidthBox
    ? align === "left" &&
      Math.abs(Number(block.angle || 0)) < 0.01 &&
      boxLeft >= 0 &&
      boxLeft < sceneW - 100
      ? Math.max(200, Math.max(rawW, sceneW - boxLeft) - pad.left - pad.right)
      : Number.POSITIVE_INFINITY
    : Math.max(20, rawW - pad.left - pad.right);

  const columnGeom = isAutoWidthBox
    ? null
    : computeColumnGeometry(block.columns, boxLeft + pad.left, wrapWidth);
  if (columnGeom) {
    wrapWidth = Math.min(...columnGeom.columns.map((c) => c.width));
  }

  if (!columnGeom) {
    const isHeaderTitle =
      !String(block.plainText || "").includes("\n") &&
      boxTop < 90 &&
      align === "left" &&
      wrapWidth > 400;
    if (isHeaderTitle && paragraphs.length === 1) {
      const headerLimit = Math.max(400, sceneW - block.x - pad.left - 64);
      wrapWidth = Math.min(wrapWidth, headerLimit);
    }
  }

  const layoutParagraphs = (scaleFactor: number): IwaData[] => {
    const out: IwaData[] = [];
    let yOff = 0;
    let prevAfter = 0;
    let firstSeen = false;
    for (let paraIdx = 0; paraIdx < paragraphs.length; paraIdx++) {
      const para = paragraphs[paraIdx];
      const scaledPara =
        scaleFactor < 1
          ? {
              ...para,
              fontSize: Math.max(
                10,
                Math.round((Number(para.fontSize) || blockFallbackFs) * scaleFactor),
              ),
              runs: (para.runs || []).map((r: IwaData) => ({
                ...r,
                fontSize: Math.max(10, Math.round((Number(r.fontSize) || 24) * scaleFactor)),
              })),
            }
          : para;
      if (firstSeen) {
        yOff += Math.max(prevAfter, Math.max(0, Number(para.spaceBefore) || 0));
      }
      firstSeen = true;
      prevAfter = Math.max(0, Number(para.spaceAfter) || 0);

      const lines = wrapStyledParagraph(ctx, scaledPara, wrapWidth, blockFallbackFs, charCache);
      const firstIndent = Math.max(0, Number(para.firstLineIndent) || 0);
      const leftIndent = Math.max(0, Number(para.leftIndent) || 0);
      const rightIndent = Math.max(0, Number(para.rightIndent) || 0);
      for (const line of lines) {
        const metrics = resolveLineSpacingMetrics(ctx, scaledPara, line, blockFallbackFs);
        out.push({
          ...line,
          ...metrics,
          yOffset: yOff,
          align: para.align || align,
          paraIndex: paraIdx,
          paraFillColor: para.paraFillColor || null,
          paraBorders: Number(para.paraBorders || 0),
          paraBorderStroke: para.paraBorderStroke,
          ruleOffset: para.ruleOffset || null,
          ruleWidth: para.ruleWidth ?? null,
          indentLeft: line.lineIndexInPara === 0 ? firstIndent : leftIndent,
          indentRight: rightIndent,
        });
        yOff += metrics.lineHeightPx;
      }
    }
    return out;
  };

  let wrappedLines = layoutParagraphs(1);
  if (wrappedLines.length === 0) return;

  let columnInkHeights: number[] | null = null;
  if (block.shrinkToFit && hasExplicitHeight) {
    const contentH = Math.max(0, rawH - pad.top - pad.bottom);
    const calcInkH = (ls: IwaData[]): number => {
      const f = ls[0];
      const l = ls[ls.length - 1];
      return Math.max(
        0,
        l.yOffset + l.extraAboveBaseline + l.lineAscent + l.lineDescent - f.extraAboveBaseline,
      );
    };
    const overflows = (ls: IwaData[]): boolean => {
      if (columnGeom) {
        const ys = assignColumnsToLines(columnGeom.columns, ls, contentH);
        columnInkHeights = ys;
        return Math.max(0, ...ys) > contentH;
      }
      return calcInkH(ls) > contentH;
    };
    let s = 1;
    while (s > 0.4 && overflows(wrappedLines)) {
      s = Math.max(0.4, s - 0.1);
      wrappedLines = layoutParagraphs(s);
    }
    if (columnGeom) {
      columnInkHeights = assignColumnsToLines(columnGeom.columns, wrappedLines, contentH);
    }
  } else if (columnGeom) {
    const columnHeight = hasExplicitHeight ? Math.max(0, rawH - pad.top - pad.bottom) : null;
    columnInkHeights = assignColumnsToLines(columnGeom.columns, wrappedLines, columnHeight);
  }

  const firstLine = wrappedLines[0];
  const lastLine = wrappedLines[wrappedLines.length - 1];
  const inkTopOffset = firstLine.extraAboveBaseline;
  const inkBottom =
    lastLine.yOffset + lastLine.extraAboveBaseline + lastLine.lineAscent + lastLine.lineDescent;
  const inkHeight = Math.max(0, inkBottom - inkTopOffset);
  const maxLineW = Math.max(0, ...wrappedLines.map((l) => l.width));
  const effectiveW = isAutoWidthBox ? maxLineW + pad.left + pad.right : rawW;
  const effectiveLeft =
    isAutoWidthBox && align === "center"
      ? block.x - effectiveW / 2
      : isAutoWidthBox && align === "right"
        ? block.x - effectiveW
        : isAutoWidthBox
          ? block.x
          : boxLeft;

  let startY = boxTop + pad.top;
  if (hasExplicitHeight) {
    const contentH = Math.max(0, rawH - pad.top - pad.bottom);
    if (block.verticalAlign === "middle") {
      startY = boxTop + pad.top + Math.max(0, (contentH - inkHeight) / 2) - inkTopOffset;
    } else if (block.verticalAlign === "bottom") {
      startY = boxTop + pad.top + Math.max(0, contentH - inkBottom);
    }
  }

  let columnStartYs: number[] | null = null;
  if (columnGeom) {
    const contentH = hasExplicitHeight ? Math.max(0, rawH - pad.top - pad.bottom) : 0;
    columnStartYs = columnGeom.columns.map((_c, c) => {
      if (!hasExplicitHeight) return boxTop + pad.top;
      const colInkH = columnInkHeights?.[c] || 0;
      if (block.verticalAlign === "middle") {
        return boxTop + pad.top + Math.max(0, (contentH - colInkH) / 2);
      }
      if (block.verticalAlign === "bottom") {
        return boxTop + pad.top + Math.max(0, contentH - colInkH);
      }
      return boxTop + pad.top;
    });
  }

  const frameX = isAutoWidthBox ? effectiveLeft : boxLeft;
  const frameW = isAutoWidthBox ? effectiveW : rawW;

  withBoxFrame(
    ctx,
    {
      x: frameX,
      y: boxTop,
      width: frameW,
      height: rawH,
      angle: block.angle,
      ownOpacity: block.opacity,
      inheritedOpacity: block.inheritedOpacity,
      clipRect: block.hasExplicitBox ? { x: boxLeft, y: boxTop, width: rawW, height: rawH } : null,
    },
    ({ lineTransform }) => {
      if (block.boxShapeStyle) {
        const bs = block.boxShapeStyle;
        const boxW = isAutoWidthBox ? effectiveW : rawW;
        const boxH = Math.max(Number(block.naturalHeight) || 0, inkHeight + pad.top + pad.bottom);
        const shapeTop = startY - pad.top;
        const boxFill = buildCanvasFillStyle(ctx, bs, effectiveLeft, shapeTop, boxW, boxH);
        if (boxFill) {
          ctx.fillStyle = boxFill;
          ctx.fillRect(effectiveLeft, shapeTop, boxW, boxH);
        }
        if (Number(bs.strokeWidth) > 0 && bs.strokeColor) {
          ctx.strokeStyle = bs.strokeColor;
          ctx.lineWidth = Number(bs.strokeWidth);
          ctx.strokeRect(effectiveLeft, shapeTop, boxW, boxH);
        }
      }

      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";

      const borderGroups = new Map<
        string,
        {
          minX: number;
          maxX: number;
          minY: number;
          maxY: number;
          paraBorders: number;
          paraBorderStroke: IwaData;
          ruleOffset: IwaData | null;
          ruleWidth: number | null;
        }
      >();
      for (const line of wrappedLines) {
        const colIdx = columnGeom ? line.column || 0 : -1;
        const col = colIdx >= 0 && columnGeom ? columnGeom.columns[colIdx] : null;
        const curY =
          col && columnStartYs
            ? columnStartYs[colIdx] + (line.columnYOffset || 0)
            : startY + line.yOffset;
        const lineAlign = line.align || align;
        const baseLeft = col ? col.x : effectiveLeft + pad.left;
        const baseWidth = col ? col.width : effectiveW - pad.left - pad.right;
        const contentLeft = baseLeft + (line.indentLeft || 0);
        const contentW = Math.max(20, baseWidth - (line.indentLeft || 0) - (line.indentRight || 0));
        let curX = contentLeft;
        if (lineAlign === "center") {
          curX = contentLeft + (contentW - line.width) / 2;
        } else if (lineAlign === "right") {
          curX = contentLeft + contentW - line.width;
        }

        const lineStartX = curX;
        const { lineAscent, extraAboveBaseline } = line;
        const baselineY = curY + lineAscent + extraAboveBaseline;
        if (line.paraFillColor) {
          ctx.fillStyle = line.paraFillColor;
          ctx.fillRect(contentLeft, curY, contentW, line.lineHeightPx);
        }

        if (line.paraBorders > 0 && line.paraBorderStroke !== null) {
          const gKey = `${line.paraIndex}:${colIdx}`;
          const existing = borderGroups.get(gKey);
          if (!existing) {
            borderGroups.set(gKey, {
              minX: contentLeft,
              maxX: contentLeft + contentW,
              minY: curY,
              maxY: curY + line.lineHeightPx,
              paraBorders: line.paraBorders,
              paraBorderStroke: line.paraBorderStroke,
              ruleOffset: line.ruleOffset,
              ruleWidth: line.ruleWidth,
            });
          } else {
            existing.minX = Math.min(existing.minX, contentLeft);
            existing.maxX = Math.max(existing.maxX, contentLeft + contentW);
            existing.minY = Math.min(existing.minY, curY);
            existing.maxY = Math.max(existing.maxY, curY + line.lineHeightPx);
          }
        }

        drawStyledLineRuns(ctx, line, lineStartX, baselineY, textLines, charCache, lineTransform);
      }

      for (const grp of borderGroups.values()) {
        const bMode = grp.paraBorders;
        const st = grp.paraBorderStroke || {};
        const lw =
          Number(st.width) > 0
            ? Number(st.width)
            : Number(grp.ruleWidth) > 0
              ? Number(grp.ruleWidth)
              : 1;
        const ox = Number(grp.ruleOffset?.x || 0);
        const oy = Number(grp.ruleOffset?.y || 0);
        const bx1 = grp.minX + ox;
        const bx2 = Math.max(bx1, grp.maxX - ox);
        const by1 = grp.minY + oy;
        const by2 = grp.maxY + oy;
        const polylines: Array<Array<{ x: number; y: number }>> = [];
        ctx.beginPath();
        if (bMode === 1 || bMode === 3 || bMode === 4) {
          ctx.moveTo(bx1, by1);
          ctx.lineTo(bx2, by1);
          polylines.push([
            { x: bx1, y: by1 },
            { x: bx2, y: by1 },
          ]);
        }
        if (bMode === 2 || bMode === 3 || bMode === 4) {
          ctx.moveTo(bx1, by2);
          ctx.lineTo(bx2, by2);
          polylines.push([
            { x: bx1, y: by2 },
            { x: bx2, y: by2 },
          ]);
        }
        if (bMode === 4) {
          ctx.moveTo(bx1, by1);
          ctx.lineTo(bx1, by2);
          ctx.moveTo(bx2, by1);
          ctx.lineTo(bx2, by2);
          polylines.push([
            { x: bx1, y: by1 },
            { x: bx1, y: by2 },
          ]);
          polylines.push([
            { x: bx2, y: by1 },
            { x: bx2, y: by2 },
          ]);
        }
        strokeCurrentPath(ctx, st, () => polylines, lw, st.color || "#0f172a");
      }
    },
  );
}
