// src/extractor/chart_extractor.ts — TSCH.ChartDrawableArchive (5021) と関連スタイル群の抽出

import { refId, toRgba, walkStyleChain } from "../shared/style_tri_state.ts";
import type { IwaData, IworkObjectMap } from "../types.ts";
import { buildCompactStrokeStyle, parseFillArchive, parseStrokeArchive } from "./style_resolver.ts";
import { extractRichText } from "./text_extractor.ts";

interface OffsetState {
  offset: number;
}

interface SparseRef {
  index: number | null;
  id: string | null;
}

export interface ParsedChartContext {
  chartType: number | null;
  legendFrame: { x: number; y: number; width: number; height: number } | null;
  chartStyleId: string | null;
  chartNonStyleId: string | null;
  legendStyleId: string | null;
  valueAxisStyleIds: Array<string | null>;
  valueAxisNonStyleIds: Array<string | null>;
  categoryAxisStyleIds: Array<string | null>;
  categoryAxisNonStyleIds: Array<string | null>;
  seriesThemeStyleIds: Array<string | null>;
  seriesPrivateStyles: SparseRef[];
  seriesNonStyles: SparseRef[];
}

/**
 * 可変長 varint を BigInt としてデコードする (TSP.Reference.identifier は uint64 のため)
 */
export function decodeVarintBig(bytes: Uint8Array, state: OffsetState): bigint {
  let val = 0n;
  let shift = 0n;
  while (state.offset < bytes.length && shift < 70n) {
    const b = bytes[state.offset++];
    val += BigInt(b & 0x7f) << shift;
    if (!(b & 0x80)) return val;
    shift += 7n;
  }
  return val;
}

/**
 * protobuf wire value をスキップする
 */
export function skipWireValue(bytes: Uint8Array, st: OffsetState, wireType: number): void {
  if (wireType === 0) decodeVarintBig(bytes, st);
  else if (wireType === 1) st.offset += 8;
  else if (wireType === 2) st.offset += Number(decodeVarintBig(bytes, st));
  else if (wireType === 5) st.offset += 4;
  else throw new Error(`unsupported wireType: ${wireType}`);
}

/**
 * TSP.Reference バイナリから identifier 文字列を取り出す (実スキーマ: #1 identifier uint64)
 */
export function parseReferenceId(bytes: Uint8Array): string | null {
  const st: OffsetState = { offset: 0 };
  while (st.offset < bytes.length) {
    const tag = decodeVarintBig(bytes, st);
    const fieldNo = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (fieldNo === 1 && wireType === 0) return String(decodeVarintBig(bytes, st));
    skipWireValue(bytes, st, wireType);
  }
  return null;
}

/**
 * TSP.SparseReferenceArray バイナリを [{ index, id }] へ展開する
 */
export function parseSparseReferences(bytes: Uint8Array): SparseRef[] {
  const result: SparseRef[] = [];
  const st: OffsetState = { offset: 0 };
  while (st.offset < bytes.length) {
    const tag = decodeVarintBig(bytes, st);
    const fieldNo = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (fieldNo === 2 && wireType === 2) {
      const len = Number(decodeVarintBig(bytes, st));
      const entry = bytes.subarray(st.offset, st.offset + len);
      st.offset += len;
      const es: OffsetState = { offset: 0 };
      let index = 0;
      let id: string | null = null;
      while (es.offset < entry.length) {
        const etag = decodeVarintBig(entry, es);
        const ef = Number(etag >> 3n);
        const ew = Number(etag & 7n);
        if (ef === 1 && ew === 0) index = Number(decodeVarintBig(entry, es));
        else if (ef === 2 && ew === 2) {
          const elen = Number(decodeVarintBig(entry, es));
          id = parseReferenceId(entry.subarray(es.offset, es.offset + elen));
          es.offset += elen;
        } else skipWireValue(entry, es, ew);
      }
      result.push({ index, id });
    } else skipWireValue(bytes, st, wireType);
  }
  return result;
}

/**
 * TSCH.RectArchive (または TSP.Point/TSP.Size) バイナリを手動デコードする
 */
export function parsePointOrSize(bytes: Uint8Array): { a: number; b: number } | null {
  const st: OffsetState = { offset: 0 };
  let a = Number.NaN;
  let b = Number.NaN;
  while (st.offset < bytes.length) {
    const tag = decodeVarintBig(bytes, st);
    const fieldNo = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if ((fieldNo === 1 || fieldNo === 2) && wireType === 1 && st.offset + 8 <= bytes.length) {
      const view = new DataView(bytes.buffer, bytes.byteOffset + st.offset, 8);
      st.offset += 8;
      if (fieldNo === 1) a = view.getFloat64(0, true);
      else b = view.getFloat64(0, true);
    } else if (
      (fieldNo === 1 || fieldNo === 2) &&
      wireType === 5 &&
      st.offset + 4 <= bytes.length
    ) {
      const view = new DataView(bytes.buffer, bytes.byteOffset + st.offset, 4);
      st.offset += 4;
      if (fieldNo === 1) a = view.getFloat32(0, true);
      else b = view.getFloat32(0, true);
    } else skipWireValue(bytes, st, wireType);
  }
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return { a, b };
}

/**
 * 5021 の unknown field #10000 から length-prefixed ChartArchive ペイロードを取り出す
 */
export function getChartArchivePayload(
  chartDrawableData: IwaData | null | undefined,
): Uint8Array | null {
  const unknownSym = Object.getOwnPropertySymbols(chartDrawableData || {}).find((s) =>
    String(s).includes("protobuf-ts/unknown"),
  );
  const unknownFields = unknownSym
    ? (chartDrawableData as Record<symbol, unknown>)[unknownSym]
    : null;
  const f10000 = Array.isArray(unknownFields)
    ? unknownFields.find((f) => f?.no === 10000 && f?.wireType === 2)
    : null;
  if (!(f10000?.data instanceof Uint8Array)) return null;
  const st: OffsetState = { offset: 0 };
  const len = Number(decodeVarintBig(f10000.data, st));
  return f10000.data.subarray(st.offset, st.offset + len);
}

/**
 * TSCH.ChartArchive バイナリ (5021 の unknown field #10000 内) を手動ウォークする
 */
export function parseChartArchive(payload: Uint8Array): ParsedChartContext {
  const out: ParsedChartContext = {
    chartType: null,
    legendFrame: null,
    chartStyleId: null,
    chartNonStyleId: null,
    legendStyleId: null,
    valueAxisStyleIds: [],
    valueAxisNonStyleIds: [],
    categoryAxisStyleIds: [],
    categoryAxisNonStyleIds: [],
    seriesThemeStyleIds: [],
    seriesPrivateStyles: [],
    seriesNonStyles: [],
  };
  const st: OffsetState = { offset: 0 };
  while (st.offset < payload.length) {
    const tag = decodeVarintBig(payload, st);
    const fieldNo = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (wireType === 0) {
      const v = decodeVarintBig(payload, st);
      if (fieldNo === 1) out.chartType = Number(v);
      continue;
    }
    if (wireType !== 2) {
      skipWireValue(payload, st, wireType);
      continue;
    }
    const len = Number(decodeVarintBig(payload, st));
    const sub = payload.subarray(st.offset, st.offset + len);
    st.offset += len;
    if (fieldNo === 3) {
      const rs: OffsetState = { offset: 0 };
      let origin: { a: number; b: number } | null = null;
      let size: { a: number; b: number } | null = null;
      while (rs.offset < sub.length) {
        const rtag = decodeVarintBig(sub, rs);
        const rf = Number(rtag >> 3n);
        const rw = Number(rtag & 7n);
        if (rw === 2) {
          const rlen = Number(decodeVarintBig(sub, rs));
          const rsub = sub.subarray(rs.offset, rs.offset + rlen);
          rs.offset += rlen;
          if (rf === 1) origin = parsePointOrSize(rsub);
          else if (rf === 2) size = parsePointOrSize(rsub);
        } else skipWireValue(sub, rs, rw);
      }
      if (origin && size) {
        out.legendFrame = { x: origin.a, y: origin.b, width: size.a, height: size.b };
      }
    } else if ([9, 10, 11, 12, 13, 14, 15, 16, 17].includes(fieldNo)) {
      const id = parseReferenceId(sub);
      if (fieldNo === 9) out.chartStyleId = id;
      else if (fieldNo === 10) out.chartNonStyleId = id;
      else if (fieldNo === 11) out.legendStyleId = id;
      else if (fieldNo === 13) out.valueAxisStyleIds.push(id);
      else if (fieldNo === 14) out.valueAxisNonStyleIds.push(id);
      else if (fieldNo === 15) out.categoryAxisStyleIds.push(id);
      else if (fieldNo === 16) out.categoryAxisNonStyleIds.push(id);
      else if (fieldNo === 17) out.seriesThemeStyleIds.push(id);
    } else if (fieldNo === 18) out.seriesPrivateStyles = parseSparseReferences(sub);
    else if (fieldNo === 19) out.seriesNonStyles = parseSparseReferences(sub);
  }
  return out;
}

/**
 * TSCH.ChartArchive.chartType 整数コードを描画チャート種別へ写像する
 */
export function mapChartTypeCode(ct: number | null | undefined): string | null {
  if (ct === 5 || ct === 16) return "pie";
  if (ct === 25 || ct === 26) return "donut";
  if (ct === 4 || ct === 8 || ct === 15 || ct === 19) return "area";
  if (ct === 6 || ct === 7 || ct === 17 || ct === 18) return "stackedBar";
  if (ct === 1 || ct === 2 || ct === 12 || ct === 13 || ct === 20 || ct === 21) return "bar";
  if (ct === 3 || ct === 14) return "line";
  return null;
}

/**
 * 5021 の unknown field #10000 からパース済み ChartArchive コンテキストを1度だけ取得する
 */
export function parseChartContext(
  chartDrawableData: IwaData | null | undefined,
): ParsedChartContext | null {
  try {
    const payload = getChartArchivePayload(chartDrawableData);
    return payload ? parseChartArchive(payload) : null;
  } catch {
    return null;
  }
}

/**
 * オブジェクト ID から TSS.StyleArchive.parent を辿りつつ指定型メッセージのデータを継承マージする
 */
export function resolveChartStyleChain(
  un: IworkObjectMap,
  id: string | null | undefined,
  types: Set<number>,
): IwaData | null {
  if (!id) return null;
  const res = walkStyleChain<IwaData>(
    un,
    String(id),
    (m) => Boolean(m?.data && m.info?.type !== undefined && types.has(m.info.type)),
    (state, msgs) => {
      state._found = true;
      for (const m of msgs) {
        for (const [k, v] of Object.entries(m.data || {})) {
          if (v !== undefined) state[k] = v;
        }
      }
    },
    () => ({ _found: false }),
  );
  if (!res._found) return null;
  delete res._found;
  return res;
}

/**
 * TSCH.ChartDrawableArchive (5021) の実スタイル情報を抽出する
 */
export function extractChartDetails(
  un: IworkObjectMap,
  chartDrawableData: IwaData,
  width: number,
  height: number,
  chartType: string | null,
  options: { parsed?: ParsedChartContext | null } = {},
): IwaData {
  const details: IwaData = {};
  const parsed =
    options.parsed !== undefined ? options.parsed : parseChartContext(chartDrawableData);
  if (!parsed) return details;

  // 凡例フレーム (ChartArchive #3 legendFrame) → 位置
  if (parsed.legendFrame) {
    details.legendFrame = parsed.legendFrame;
    const w = Number(width) || 0;
    const h = Number(height) || 0;
    const cx = parsed.legendFrame.x + parsed.legendFrame.width / 2;
    const cy = parsed.legendFrame.y + parsed.legendFrame.height / 2;
    if (w > 0 && h > 0) {
      details.legendPosition =
        cx >= w * 0.5 ? "right" : cx < w * 0.25 ? "left" : cy >= h * 0.5 ? "bottom" : "top";
    } else {
      details.legendPosition = "right";
    }
  }

  // チャートスタイル (5010/5022: 背景塗り・枠線・タイトル文字色)
  const chartStyle = resolveChartStyleChain(un, parsed.chartStyleId, new Set([5010, 5022]));
  if (chartStyle) {
    if (chartStyle.tschchartinfodefaultbackgroundfill) {
      const bg = parseFillArchive(chartStyle.tschchartinfodefaultbackgroundfill);
      if (bg.fillColor || bg.fillGradient) {
        details.backgroundFill = { fillColor: bg.fillColor, fillGradient: bg.fillGradient };
      }
    }
    if (chartStyle.tschchartinfodefaultshowborder !== false) {
      const bs = parseStrokeArchive(chartStyle.tschchartinfodefaultborderstroke);
      if (bs && Number(bs.width) > 0) {
        details.borderStroke = buildCompactStrokeStyle(bs, "#000000", bs.width);
      }
    }
    if (chartStyle.tschchartinfodefaulttitlecolor) {
      const tc = toRgba(chartStyle.tschchartinfodefaulttitlecolor);
      if (tc) details.titleColor = tc;
    }
  }

  // 凡例スタイル (5013/5024: 背景塗り・枠線)
  const legendStyle = resolveChartStyleChain(un, parsed.legendStyleId, new Set([5013, 5024]));
  if (legendStyle) {
    if (legendStyle.tschlegendmodeldefaultfill) {
      const lf = parseFillArchive(legendStyle.tschlegendmodeldefaultfill);
      if (lf.fillColor || lf.fillGradient) {
        details.legendFill = { fillColor: lf.fillColor, fillGradient: lf.fillGradient };
      }
    }
    if (legendStyle.tschlegendmodeldefaultstroke) {
      const ls = parseStrokeArchive(legendStyle.tschlegendmodeldefaultstroke);
      if (ls && Number(ls.width) > 0) {
        details.legendStroke = buildCompactStrokeStyle(ls, "#000000", ls.width);
      }
    }
  }

  // チャート非スタイル (5014/5023: title / showlegend / piestartangle / showtitle)
  const nonStyle = resolveChartStyleChain(un, parsed.chartNonStyleId, new Set([5014, 5023]));
  if (nonStyle) {
    const titleStr = nonStyle.tschchartinfodefaulttitle || nonStyle.title;
    if (typeof titleStr === "string" && titleStr) details.title = titleStr;
    const showLegend = nonStyle.tschchartinfodefaultshowlegend ?? nonStyle.showLegend;
    if (typeof showLegend === "boolean") details.showLegend = showLegend;
    const showTitle = nonStyle.tschchartinfodefaultshowtitle ?? nonStyle.showTitle;
    if (typeof showTitle === "boolean") details.showTitle = showTitle;
    if (Number.isFinite(Number(nonStyle.tschchartinfodefaultpiestartangle))) {
      details.pieStartAngle = Number(nonStyle.tschchartinfodefaultpiestartangle);
    }
  }

  // drawable の title (TSD.DrawableArchive #10 → TSWP storage) もタイトル候補にする
  const titleRefId = refId(chartDrawableData?.super?.title);
  if (!details.title && titleRefId) {
    const rich = extractRichText(un, titleRefId, {});
    if (rich?.plainText) details.title = rich.plainText;
  }
  if (details.title && details.showTitle === undefined) {
    details.showTitle = chartDrawableData?.super?.titleHidden !== true;
  }

  // 軸スタイル (5012/5026)
  for (const id of parsed.valueAxisStyleIds) {
    const sd = resolveChartStyleChain(un, id, new Set([5012, 5026]));
    if (!sd) continue;
    if (typeof sd.tschchartaxisvalueshowaxis === "boolean" && details.showValueAxis === undefined) {
      details.showValueAxis = sd.tschchartaxisvalueshowaxis;
    }
    if (
      typeof sd.tschchartaxisvalueshowmajorgridlines === "boolean" &&
      details.showValueMajorGridlines === undefined
    ) {
      details.showValueMajorGridlines = sd.tschchartaxisvalueshowmajorgridlines;
    }
  }
  for (const id of parsed.categoryAxisStyleIds) {
    const sd = resolveChartStyleChain(un, id, new Set([5012, 5026]));
    if (sd && typeof sd.tschchartaxiscategoryshowaxis === "boolean") {
      details.showCategoryAxis = sd.tschchartaxiscategoryshowaxis;
      break;
    }
  }

  // 値軸・カテゴリ軸の非スタイル (5016/5027)
  for (const id of parsed.valueAxisNonStyleIds) {
    const nd = resolveChartStyleChain(un, id, new Set([5016, 5027]));
    if (!nd) continue;
    if (Number.isFinite(nd.tschchartaxisdefaultusermin?.numberArchive)) {
      details.valueAxisMin = Number(nd.tschchartaxisdefaultusermin.numberArchive);
    }
    if (Number.isFinite(nd.tschchartaxisdefaultusermax?.numberArchive)) {
      details.valueAxisMax = Number(nd.tschchartaxisdefaultusermax.numberArchive);
    }
    if (typeof nd.tschchartaxisvalueshowlabels === "boolean") {
      details.showValueAxisLabels = nd.tschchartaxisvalueshowlabels;
    }
    if (typeof nd.tschchartaxiscategoryshowlabels === "boolean") {
      details.showCategoryAxisLabels = nd.tschchartaxiscategoryshowlabels;
    }
  }
  for (const id of parsed.categoryAxisNonStyleIds) {
    const nd = resolveChartStyleChain(un, id, new Set([5016, 5027]));
    if (!nd) continue;
    if (typeof nd.tschchartaxiscategoryshowlabels === "boolean") {
      details.showCategoryAxisLabels = nd.tschchartaxiscategoryshowlabels;
      break;
    }
  }

  // シリーズ実色: seriesPrivateStyles (#18) + seriesThemeStyles (#17) → 5011 fill
  const styleEntries: SparseRef[] = [...parsed.seriesPrivateStyles];
  parsed.seriesThemeStyleIds.forEach((id, idx) => {
    if (id && !styleEntries.some((e) => e.index === idx)) styleEntries.push({ index: idx, id });
  });
  const seriesColors: Array<string | undefined> = [];
  for (const e of styleEntries) {
    if (e?.id == null || e?.index == null) continue;
    const sd = resolveChartStyleChain(un, e.id, new Set([5011, 5028]));
    if (!sd) continue;
    let fill: IwaData | null = null;
    if (chartType === "area") fill = sd.tschchartseriesareafill;
    else if (chartType === "pie" || chartType === "donut") fill = sd.tschchartseriespiefill;
    else if (chartType === "bar" || chartType === "stackedBar") {
      fill = sd.tschchartseriesbarfill || sd.tschchartseriescolumnfill;
    }
    fill = fill || sd.tschchartseriesdefaultfill || sd.fill || null;
    let color = fill ? parseFillArchive(fill).fillColor : null;
    if (!color && chartType === "line" && sd.tschchartserieslinestroke?.color) {
      color = toRgba(sd.tschchartserieslinestroke.color) || null;
    }
    if (color) seriesColors[e.index] = color;
  }
  if (seriesColors.some(Boolean)) details.seriesColors = seriesColors;

  // データラベル: seriesNonStyles (#19) → 5015 の showvaluelabels 系フィールド
  const labelFieldByType: Record<string, string> = {
    bar: "tschchartseriesbarshowvaluelabels",
    stackedBar: "tschchartseriesbarshowvaluelabels",
    line: "tschchartserieslineshowvaluelabels",
    area: "tschchartseriesareashowvaluelabels",
    pie: "tschchartseriespieshowvaluelabels",
    donut: "tschchartseriespieshowvaluelabels",
  };
  const labelField =
    (chartType ? labelFieldByType[chartType] : undefined) ||
    "tschchartseriesdefaultshowvaluelabels";
  for (const e of parsed.seriesNonStyles) {
    if (e?.id == null) continue;
    const nd = resolveChartStyleChain(un, e.id, new Set([5015, 5029]));
    if (!nd) continue;
    const flag = nd[labelField] ?? nd.tschchartseriesdefaultshowvaluelabels;
    if (flag === true) {
      details.showValueLabels = true;
      break;
    }
  }
  return details;
}
