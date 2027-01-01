// src/extractor/text_extractor.ts — TSWP テキストストレージ・スマートフィールド・リスト装飾抽出

import { mergeTriStateObject, refId } from "../shared/style_tri_state.ts";
import type { IwaData, IworkObjectMap } from "../types.ts";
import { resolveCharParaStyle, resolveColumnStyle, resolveListStyle } from "./style_resolver.ts";

export function toRoman(num: number, upper = true): string {
  const map: ReadonlyArray<[number, string]> = [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ];
  let n = Math.max(1, Math.floor(num));
  let res = "";
  for (const [val, sym] of map) {
    while (n >= val) {
      res += sym;
      n -= val;
    }
  }
  return upper ? res : res.toLowerCase();
}

export function toAlpha(num: number, upper = true): string {
  let n = Math.max(1, Math.floor(num));
  let res = "";
  while (n > 0) {
    n--;
    res = String.fromCharCode((upper ? 65 : 97) + (n % 26)) + res;
    n = Math.floor(n / 26);
  }
  return res;
}

export function formatListNumber(numType: number | undefined, count: number): string {
  switch (Number(numType || 0)) {
    case 1:
      return `(${count})`;
    case 2:
      return `${count})`;
    case 3:
      return `${toRoman(count, true)}.`;
    case 4:
      return `(${toRoman(count, true)})`;
    case 5:
      return `${toRoman(count, true)})`;
    case 6:
      return `${toRoman(count, false)}.`;
    case 7:
      return `(${toRoman(count, false)})`;
    case 8:
      return `${toRoman(count, false)})`;
    case 9:
      return `${toAlpha(count, true)}.`;
    case 10:
      return `(${toAlpha(count, true)})`;
    case 11:
      return `${toAlpha(count, true)})`;
    case 12:
      return `${toAlpha(count, false)}.`;
    case 13:
      return `(${toAlpha(count, false)})`;
    case 14:
      return `${toAlpha(count, false)})`;
    default:
      return `${count}.`;
  }
}

export function applyCapitalization(text: string, capType: number | undefined): string {
  const t = String(text || "");
  if (capType === 1 || capType === 2) return t.toUpperCase();
  if (capType === 3) {
    return t.replace(/\b\p{L}/gu, (ch) => ch.toLocaleUpperCase());
  }
  return t;
}

const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1);

interface DateLocaleEntry {
  monthsFull: string[];
  monthsShort: string[];
  weekdaysFull: string[];
  weekdaysShort: string[];
  ampm: [string, string];
  dateTimeSep: string;
  datePatterns: Record<number, string>;
  timePatterns: Record<number, string>;
}

// ICU Date Format のロケール別リソース (Keynote で頻出する en / ja / zh、不明ロケールは en 扱い)
const DATE_LOCALE_DATA: Record<"en" | "ja" | "zh", DateLocaleEntry> = {
  en: {
    monthsFull: [
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December",
    ],
    monthsShort: [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ],
    weekdaysFull: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
    weekdaysShort: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
    ampm: ["AM", "PM"],
    dateTimeSep: ", ",
    datePatterns: { 1: "M/d/yy", 2: "MMM d, y", 3: "MMMM d, y", 4: "EEEE, MMMM d, y" },
    timePatterns: { 1: "h:mm a", 2: "h:mm:ss a", 3: "h:mm:ss a", 4: "h:mm:ss a" },
  },
  ja: {
    monthsFull: [
      "1月",
      "2月",
      "3月",
      "4月",
      "5月",
      "6月",
      "7月",
      "8月",
      "9月",
      "10月",
      "11月",
      "12月",
    ],
    monthsShort: [
      "1月",
      "2月",
      "3月",
      "4月",
      "5月",
      "6月",
      "7月",
      "8月",
      "9月",
      "10月",
      "11月",
      "12月",
    ],
    weekdaysFull: ["日曜日", "月曜日", "火曜日", "水曜日", "木曜日", "金曜日", "土曜日"],
    weekdaysShort: ["日", "月", "火", "水", "木", "金", "土"],
    ampm: ["午前", "午後"],
    dateTimeSep: " ",
    datePatterns: { 1: "yy/MM/dd", 2: "yyyy/MM/dd", 3: "yyyy年M月d日", 4: "yyyy年M月d日EEEE" },
    timePatterns: { 1: "H:mm", 2: "H:mm:ss", 3: "H:mm:ss", 4: "H:mm:ss" },
  },
  zh: {
    monthsFull: [
      "1月",
      "2月",
      "3月",
      "4月",
      "5月",
      "6月",
      "7月",
      "8月",
      "9月",
      "10月",
      "11月",
      "12月",
    ],
    monthsShort: [
      "1月",
      "2月",
      "3月",
      "4月",
      "5月",
      "6月",
      "7月",
      "8月",
      "9月",
      "10月",
      "11月",
      "12月",
    ],
    weekdaysFull: ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"],
    weekdaysShort: ["周日", "周一", "周二", "周三", "周四", "周五", "周六"],
    ampm: ["上午", "下午"],
    dateTimeSep: " ",
    datePatterns: { 1: "yy/MM/dd", 2: "yyyy/MM/dd", 3: "yyyy年M月d日", 4: "yyyy年M月d日EEEE" },
    timePatterns: { 1: "H:mm", 2: "H:mm:ss", 3: "H:mm:ss", 4: "H:mm:ss" },
  },
};

/**
 * localeIdentifier ("ja_JP" / "en-US" 等) からロケールキーを正規化する
 */
export function normalizeDateLocale(localeIdentifier: string | undefined): "en" | "ja" | "zh" {
  const lang = String(localeIdentifier || "")
    .toLowerCase()
    .split(/[_\-@;]/)[0];
  return Object.hasOwn(DATE_LOCALE_DATA, lang) ? (lang as "en" | "ja" | "zh") : "en";
}

/**
 * ICU / Unicode Date Format の単一トークンを描画する
 */
export function renderIcuDateToken(
  ch: string,
  len: number,
  date: Date,
  loc: "en" | "ja" | "zh",
): string {
  const L = DATE_LOCALE_DATA[loc];
  const pad2 = (v: number): string => String(v).padStart(2, "0");
  switch (ch) {
    case "y":
      return len === 2
        ? pad2(date.getUTCFullYear() % 100)
        : String(date.getUTCFullYear()).padStart(len, "0");
    case "M": {
      const m = date.getUTCMonth();
      if (len >= 4) return L.monthsFull[m];
      if (len === 3) return L.monthsShort[m];
      return len >= 2 ? pad2(m + 1) : String(m + 1);
    }
    case "d":
      return len >= 2 ? pad2(date.getUTCDate()) : String(date.getUTCDate());
    case "E":
      return len >= 4 ? L.weekdaysFull[date.getUTCDay()] : L.weekdaysShort[date.getUTCDay()];
    case "H":
      return len >= 2 ? pad2(date.getUTCHours()) : String(date.getUTCHours());
    case "h": {
      const h12 = date.getUTCHours() % 12 === 0 ? 12 : date.getUTCHours() % 12;
      return len >= 2 ? pad2(h12) : String(h12);
    }
    case "m":
      return len >= 2 ? pad2(date.getUTCMinutes()) : String(date.getUTCMinutes());
    case "s":
      return len >= 2 ? pad2(date.getUTCSeconds()) : String(date.getUTCSeconds());
    case "a":
      return L.ampm[date.getUTCHours() < 12 ? 0 : 1];
    default:
      return ch.repeat(len);
  }
}

/**
 * ICU / Unicode Date Format パターンで日付をフォーマットする
 */
export function formatIcuDateTimePattern(
  pattern: string,
  date: Date,
  localeIdentifier: string | undefined,
): string {
  const loc = normalizeDateLocale(localeIdentifier);
  let out = "";
  let i = 0;
  const n = pattern.length;
  while (i < n) {
    const ch = pattern[i];
    if (ch === "'") {
      if (pattern[i + 1] === "'") {
        out += "'";
        i += 2;
        continue;
      }
      let j = i + 1;
      let lit = "";
      while (j < n) {
        if (pattern[j] === "'") {
          if (pattern[j + 1] === "'") {
            lit += "'";
            j += 2;
            continue;
          }
          break;
        }
        lit += pattern[j];
        j++;
      }
      out += lit;
      i = j + 1;
      continue;
    }
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z")) {
      let j = i;
      while (j < n && pattern[j] === ch) j++;
      out += renderIcuDateToken(ch, j - i, date, loc);
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * DateTimeFormatterStyle からロケール別 ICU パターンを組み立てる
 */
export function dateTimeStylePattern(
  dateStyle: number,
  timeStyle: number,
  localeIdentifier: string | undefined,
): string {
  const loc = normalizeDateLocale(localeIdentifier);
  const L = DATE_LOCALE_DATA[loc];
  const d = Number(dateStyle) > 0 ? L.datePatterns[Number(dateStyle)] || "" : "";
  const t = Number(timeStyle) > 0 ? L.timePatterns[Number(timeStyle)] || "" : "";
  if (d && t) return d + L.dateTimeSep + t;
  return d || t;
}

/**
 * Apple epoch 秒 (2001-01-01 UTC 基準) をフォーマットする
 */
export function formatAppleSecondsDate(
  seconds: number,
  field?: {
    format?: string;
    localeIdentifier?: string;
    dateStyle?: number;
    timeStyle?: number;
  },
): string {
  if (!Number.isFinite(seconds)) return "";
  const d = new Date(APPLE_EPOCH_MS + Number(seconds) * 1000);
  if (Number.isNaN(d.getTime())) return "";
  const format = field && typeof field.format === "string" ? field.format.trim() : "";
  if (format) return formatIcuDateTimePattern(format, d, field?.localeIdentifier);
  const dateStyle = Number(field?.dateStyle || 0);
  const timeStyle = Number(field?.timeStyle || 0);
  if (dateStyle > 0 || timeStyle > 0) {
    const pattern = dateTimeStylePattern(dateStyle, timeStyle, field?.localeIdentifier);
    if (pattern) return formatIcuDateTimePattern(pattern, d, field?.localeIdentifier);
  }
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export interface StyleEntry {
  index: number;
  id: string | undefined;
}

export function normalizeStyleEntries(entries: unknown): StyleEntry[] {
  if (!Array.isArray(entries)) return [];
  return entries
    .map((e: IwaData) => ({
      index: Number(e?.characterIndex || 0),
      id: refId(e?.object),
    }))
    .sort((a, b) => a.index - b.index);
}

export function findStyleIdAt(sortedEntries: StyleEntry[], charIndex: number): string | undefined {
  let found: string | undefined;
  for (const entry of sortedEntries) {
    if (entry.index <= charIndex) {
      // object 未設定エントリは「文字ラン修飾をデフォルトに戻す」境界を表すため undefined のまま上書きする
      found = entry.id;
    } else {
      break;
    }
  }
  return found;
}

export function findParaStyleIdAt(
  sortedEntries: StyleEntry[],
  charIndex: number,
): string | undefined {
  let found: string | undefined;
  for (const entry of sortedEntries) {
    if (entry.index <= charIndex) {
      // 段落テーブルで object 未設定のエントリは直前の段落スタイルを引き継ぐ
      if (entry.id !== undefined) found = entry.id;
    } else {
      break;
    }
  }
  return found;
}

/**
 * TSWP.NumberAttachmentArchive (type 2043) の numberFormat に応じて数値をフォーマットする
 */
function formatNumberAttachment(num: number, field: IwaData | undefined): string {
  const fmtName = String(field?.numberFormatName || "").toLowerCase();
  const fmtCode = Number(field?.numberFormat || 0);
  if (fmtName.includes("roman") || fmtCode === 1 || fmtCode === 2) {
    return toRoman(num, fmtName.includes("upper") || fmtCode === 1);
  }
  if (fmtName.includes("alpha") || fmtCode === 3 || fmtCode === 4) {
    return toAlpha(num, fmtName.includes("upper") || fmtCode === 3);
  }
  return String(num);
}

/**
 * アタッチメント / スマートフィールドオブジェクトから表示テキストを解決する
 */
export function resolveAttachmentOrFieldText(
  un: IworkObjectMap,
  objId: string | undefined,
  slideNumber: number | undefined,
  ctx: { rawText?: string; index?: number; isSlideNumberPlaceholder?: boolean } = {},
): string {
  if (!objId) return "";
  const msgs = un.get(objId)?.messages || [];
  for (const m of msgs) {
    const t = m?.info?.type;
    const d = m?.data;
    if (!d) continue;
    if (t === 22) return slideNumber ? String(slideNumber) : "";
    if (t === 2043) {
      const explicit = d.stringValue || d.super?.stringEquivalent || "";
      if (explicit) return String(explicit);
      if (slideNumber && (ctx.isSlideNumberPlaceholder || Number(d.super?.kind || 0) === 0)) {
        return formatNumberAttachment(slideNumber, d);
      }
      return "";
    }
    if (t === 2008) return String(d.customMarkString || d.super?.stringEquivalent || "*");
    if (t === 14 || t === 2004 || t === 2007 || t === 2009) {
      return String(d.stringEquivalent || "");
    }
    if (t === 2034) {
      if (Number.isFinite(d.date?.seconds)) return formatAppleSecondsDate(d.date.seconds, d);
      return String(d.format || "");
    }
    if (t === 2031 || t === 2032 || t === 2033) {
      // ストレージ text 内に実際の表示文字列がある場合はそれを優先し、urlRef で上書きしない
      const stored = ctx.index !== undefined ? ctx.rawText?.[ctx.index] : undefined;
      if (stored !== undefined && stored !== "\uFFFC") return "";
      if (t === 2032) return String(d.urlRef || "");
      return "";
    }
  }
  return "";
}

/**
 * TSWP.RubyFieldArchive (type 2042) からルビ文字列を解決する
 */
function resolveRubyText(un: IworkObjectMap, rubyId: string | undefined): string | null {
  if (!rubyId) return null;
  const msgs = un.get(rubyId)?.messages || [];
  for (const m of msgs) {
    if (m?.info?.type === 2042 && typeof m.data?.rubyText === "string" && m.data.rubyText) {
      return m.data.rubyText;
    }
  }
  return null;
}

export interface ExtractRichTextOptions {
  slideNumber?: number;
  isPlaceholder?: boolean;
  isSlideNumberPlaceholder?: boolean;
  defaultFontSize?: number;
  defaultBold?: boolean;
  defaultParaStyleId?: string;
}

/**
 * TSWP Storage (type 2001 / 2005) から段落・文字ラン単位の装飾済みテキスト配列を抽出する
 */
export function extractRichText(
  un: IworkObjectMap,
  storageId: string | undefined,
  options: ExtractRichTextOptions = {},
): IwaData | null {
  if (!storageId) return null;
  const storageMsg = (un.get(storageId)?.messages || []).find(
    (m) => m?.info?.type === 2001 || m?.info?.type === 2005,
  )?.data;
  if (!storageMsg) return null;

  let rawText = Array.isArray(storageMsg.text)
    ? storageMsg.text.join("")
    : String(storageMsg.text || "");
  if (!rawText) return null;

  const attachmentEntries = normalizeStyleEntries(storageMsg.tableAttachment?.entries);
  const smartfieldEntries = normalizeStyleEntries(storageMsg.tableSmartfield?.entries);
  const highlightEntries = normalizeStyleEntries(storageMsg.tableHighlight?.entries);

  const inlineMap = new Map<number, string>();
  const fieldIndexSet = new Set<number>();
  for (const e of [...attachmentEntries, ...smartfieldEntries]) {
    if (!e.id) continue;
    fieldIndexSet.add(e.index);
    const resolved = resolveAttachmentOrFieldText(un, e.id, options.slideNumber, {
      rawText,
      index: e.index,
      isSlideNumberPlaceholder: Boolean(options.isSlideNumberPlaceholder),
    });
    if (resolved) inlineMap.set(e.index, resolved);
  }

  const isSlideNumOnly =
    rawText === "\uFFFC" && Boolean(options.slideNumber) && !fieldIndexSet.has(0);
  if (isSlideNumOnly) {
    rawText = String(options.slideNumber);
  }
  const previewResolved = rawText.replace(
    /\uFFFC/g,
    (_ch, idx: number) => inlineMap.get(idx) || "",
  );
  if (!previewResolved.trim()) return null;

  const paraEntries = normalizeStyleEntries(storageMsg.tableParaStyle?.entries);
  const charEntries = normalizeStyleEntries(storageMsg.tableCharStyle?.entries);
  const layoutEntries = normalizeStyleEntries(storageMsg.tableLayoutStyle?.entries);
  const listEntries = normalizeStyleEntries(storageMsg.tableListStyle?.entries);
  const rubyEntries = normalizeStyleEntries(storageMsg.tableRubyfield?.entries);
  const paraDataEntries: Array<{ index: number; level: number }> = Array.isArray(
    storageMsg.tableParaData?.entries,
  )
    ? storageMsg.tableParaData.entries
        .map((e: IwaData) => ({
          index: Number(e?.characterIndex || 0),
          level: Number(e?.first || 0),
        }))
        .sort((a: { index: number }, b: { index: number }) => a.index - b.index)
    : [];
  const layoutStyleId = findParaStyleIdAt(layoutEntries, 0);
  const layoutStyle = layoutStyleId ? resolveColumnStyle(un, layoutStyleId) : {};

  const findParaLevelAt = (charIndex: number): number => {
    let lv = 0;
    for (const e of paraDataEntries) {
      if (e.index <= charIndex) lv = e.level;
      else break;
    }
    return Math.max(0, lv);
  };

  const splitPoints = new Set<number>([0, rawText.length]);
  for (const e of [...paraEntries, ...charEntries, ...highlightEntries, ...rubyEntries]) {
    if (e.index > 0 && e.index < rawText.length) splitPoints.add(e.index);
  }
  for (let i = 0; i < rawText.length; i++) {
    if (rawText[i] === "\n" || (!isSlideNumOnly && rawText[i] === "\uFFFC")) {
      splitPoints.add(i);
      if (i + 1 <= rawText.length) splitPoints.add(i + 1);
    }
  }

  const sortedPoints = [...splitPoints].sort((a, b) => a - b);
  const paragraphs: IwaData[] = [];
  let currentRuns: IwaData[] = [];
  let currentParaStyle: IwaData | null = null;
  let lastFontSize: number | undefined;
  let lastFontName: string | undefined;

  const baseParaId = findParaStyleIdAt(paraEntries, 0) || options.defaultParaStyleId || undefined;
  const baseStyle = resolveCharParaStyle(un, baseParaId);
  const listCounters = new Map<number, number>();
  let paraStartCharIndex = 0;
  let lastEmittedRubyId: string | undefined;

  const buildParagraph = (
    pStyle: IwaData,
    runs: IwaData[],
    charStyleAtBreak: IwaData = {},
    paraIndex = 0,
  ): IwaData => {
    const listId =
      findParaStyleIdAt(listEntries, paraIndex) ||
      (pStyle.listStyleId !== undefined ? pStyle.listStyleId : baseStyle.listStyleId);
    const listLevel = findParaLevelAt(paraIndex);
    let listMarker = "";
    let listIndent = 0;
    let listMarkerColor: string | null = null;
    let listMarkerFontName: string | null = null;
    let listMarkerGeometry: IwaData | null = null;
    let listMarkerShadow: IwaData | null = null;
    if (listId) {
      const ls = resolveListStyle(un, listId);
      const lType = Number(ls.labelTypes?.[listLevel] ?? 0);
      if (lType === 2) {
        const str = ls.strings?.[listLevel];
        listMarker = str ? `${str} ` : "• ";
      } else if (lType === 3) {
        const prev = listCounters.get(listLevel) || 0;
        const nextCount = prev + 1;
        listCounters.set(listLevel, nextCount);
        for (const k of [...listCounters.keys()]) {
          if (k > listLevel) listCounters.delete(k);
        }
        if (ls.tieredNumbers?.[listLevel]) {
          const segs: string[] = [];
          for (let lv = 0; lv <= listLevel; lv++) {
            const cnt = listCounters.get(lv) || 1;
            segs.push(formatListNumber(ls.numberTypes?.[lv] ?? 0, cnt).replace(/[.)]+$/, ""));
          }
          listMarker = `${segs.join(".")}. `;
        } else {
          listMarker = `${formatListNumber(ls.numberTypes?.[listLevel] ?? 0, nextCount)} `;
        }
      } else if (lType === 1) {
        listMarker = "• ";
      }
      if (listMarker) {
        const textInd = Number(ls.textIndents?.[listLevel] || 0);
        const ind = Number(ls.indents?.[listLevel] || 0);
        listIndent = Math.max(textInd, ind);
        listMarkerColor = ls.fontColor || null;
        listMarkerFontName = ls.fontName || null;
        listMarkerGeometry = ls.geometries?.[listLevel] || null;
        listMarkerShadow = ls.shadow || null;
      }
    }

    const resolvedTabs =
      pStyle.tabs !== undefined
        ? pStyle.tabs
        : Array.isArray(baseStyle.tabs)
          ? baseStyle.tabs
          : null;
    const resolvedLineSpacing =
      pStyle.lineSpacing !== undefined ? pStyle.lineSpacing : baseStyle.lineSpacing || null;
    const resolvedLineHeight =
      pStyle.lineHeight === null ? 1.0 : pStyle.lineHeight || baseStyle.lineHeight || 1.0;
    const resolvedFontName =
      charStyleAtBreak.fontName !== undefined
        ? charStyleAtBreak.fontName || undefined
        : pStyle.fontName !== undefined
          ? pStyle.fontName || undefined
          : lastFontName || baseStyle.fontName || undefined;

    return {
      align: pStyle.align || baseStyle.align || "left",
      lineHeight: resolvedLineHeight,
      lineSpacing: resolvedLineSpacing,
      spaceBefore: Number(pStyle.spaceBefore || 0),
      spaceAfter: Number(pStyle.spaceAfter || 0),
      leftIndent: Math.max(Number(pStyle.leftIndent || 0), listIndent),
      firstLineIndent: Number(pStyle.firstLineIndent || 0),
      rightIndent: Number(pStyle.rightIndent || 0),
      tabs: resolvedTabs,
      defaultTabStops: Number.isFinite(pStyle.defaultTabStops)
        ? Number(pStyle.defaultTabStops)
        : Number.isFinite(baseStyle.defaultTabStops)
          ? Number(baseStyle.defaultTabStops)
          : 0,
      decimalTab:
        pStyle.decimalTab !== undefined ? pStyle.decimalTab : baseStyle.decimalTab || null,
      paraBorders:
        pStyle.paraBorders !== undefined ? pStyle.paraBorders : baseStyle.paraBorders || 0,
      paraBorderStroke:
        pStyle.paraBorderStroke !== undefined
          ? pStyle.paraBorderStroke
          : baseStyle.paraBorderStroke,
      ruleOffset:
        pStyle.ruleOffset !== undefined ? pStyle.ruleOffset : baseStyle.ruleOffset || null,
      ruleWidth: pStyle.ruleWidth !== undefined ? pStyle.ruleWidth : (baseStyle.ruleWidth ?? null),
      paraFillColor: pStyle.paraFillColor || null,
      listMarker,
      listMarkerColor,
      listMarkerFontName,
      listMarkerGeometry,
      listMarkerShadow,
      fontSize:
        charStyleAtBreak.fontSize ||
        pStyle.fontSize ||
        lastFontSize ||
        baseStyle.fontSize ||
        options.defaultFontSize ||
        24,
      fontName: resolvedFontName,
      runs,
    };
  };

  for (let p = 0; p < sortedPoints.length - 1; p++) {
    const start = sortedPoints[p];
    const end = sortedPoints[p + 1];
    if (start >= end) continue;
    const slice = rawText.slice(start, end);

    if (slice === "\n") {
      const pStyle =
        currentParaStyle ||
        resolveCharParaStyle(un, findParaStyleIdAt(paraEntries, start) || baseParaId);
      const cId = currentRuns.length === 0 ? findStyleIdAt(charEntries, start) : undefined;
      const cStyle = cId ? resolveCharParaStyle(un, cId) : {};
      paragraphs.push(buildParagraph(pStyle, currentRuns, cStyle, paraStartCharIndex));
      currentRuns = [];
      currentParaStyle = null;
      paraStartCharIndex = end;
      lastEmittedRubyId = undefined;
      continue;
    }

    const cleanSlice = isSlideNumOnly
      ? slice
      : slice === "\uFFFC"
        ? inlineMap.get(start) || ""
        : slice.replace(/\uFFFC/g, "");
    if (!cleanSlice) continue;

    const pId = findParaStyleIdAt(paraEntries, start) || baseParaId;
    const cId = findStyleIdAt(charEntries, start);
    const hlId = findStyleIdAt(highlightEntries, start);
    const rubyId = findStyleIdAt(rubyEntries, start);
    let rubyText: string | null = null;
    if (rubyId) {
      if (rubyId !== lastEmittedRubyId) {
        rubyText = resolveRubyText(un, rubyId);
        lastEmittedRubyId = rubyId;
      }
    } else {
      lastEmittedRubyId = undefined;
    }
    const pResolved = resolveCharParaStyle(un, pId);
    const cResolved = cId ? resolveCharParaStyle(un, cId) : {};
    currentParaStyle = pResolved;

    // 3値マージ: CharacterStyle 側の null クリア (*Null) が ParagraphStyle 側の値を上書きする
    const merged = mergeTriStateObject(pResolved, cResolved);
    const fontSize = merged.fontSize || options.defaultFontSize || 24;
    const bold = Boolean(merged.bold ?? options.defaultBold);
    const italic = Boolean(merged.italic);
    const color = merged.color || merged.tsdFillColor || "#000000";
    const bg =
      merged.backgroundColor !== undefined
        ? merged.backgroundColor || (hlId ? "rgba(255, 243, 161, 0.75)" : null)
        : hlId
          ? "rgba(255, 243, 161, 0.75)"
          : null;
    lastFontSize = fontSize;
    if (merged.fontName) lastFontName = merged.fontName;
    else if (merged.fontName === null) lastFontName = undefined;

    currentRuns.push({
      text: applyCapitalization(cleanSlice, merged.capitalization),
      fontSize: merged.capitalization === 2 ? Math.max(10, fontSize * 0.85) : fontSize,
      fontName: merged.fontName || undefined,
      color,
      textFillGradient: merged.textFillGradient || null,
      backgroundColor: bg,
      bold,
      italic,
      underline: Boolean(merged.underline),
      wordUnderline: Boolean(merged.wordUnderline),
      underlineColor: merged.underlineColor || null,
      underlineWidth: Number(merged.underlineWidth) > 0 ? Number(merged.underlineWidth) : null,
      strikethru: Boolean(merged.strikethru),
      wordStrikethru: Boolean(merged.wordStrikethru),
      strikethruColor: merged.strikethruColor || null,
      strikethruWidth: Number(merged.strikethruWidth) > 0 ? Number(merged.strikethruWidth) : null,
      superscript: Number(merged.superscript || 0),
      tracking: Number.isFinite(merged.tracking) ? Number(merged.tracking) : 0,
      baselineShift: Number.isFinite(merged.baselineShift) ? Number(merged.baselineShift) : 0,
      textStroke: merged.textStroke || null,
      textShadow: merged.textShadow || null,
      rubyText,
    });
  }

  if (currentRuns.length > 0 || paragraphs.length === 0) {
    const pStyle = currentParaStyle || baseStyle;
    paragraphs.push(buildParagraph(pStyle, currentRuns, {}, paraStartCharIndex));
  } else if (rawText.endsWith("\n")) {
    const lastIdx = rawText.length - 1;
    const pStyle = resolveCharParaStyle(un, findParaStyleIdAt(paraEntries, lastIdx) || baseParaId);
    const cId = findStyleIdAt(charEntries, lastIdx);
    const cStyle = cId ? resolveCharParaStyle(un, cId) : {};
    paragraphs.push(buildParagraph(pStyle, [], cStyle, rawText.length));
  }

  return {
    plainText: previewResolved,
    paragraphs,
    align: baseStyle.align || "left",
    lineHeight: baseStyle.lineHeight || 1.0,
    lineSpacing: baseStyle.lineSpacing || null,
    fontSize: baseStyle.fontSize || options.defaultFontSize || 24,
    color: baseStyle.color || baseStyle.tsdFillColor || "#000000",
    layoutStyle,
  };
}
