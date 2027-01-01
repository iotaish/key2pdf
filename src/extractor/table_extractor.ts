// src/extractor/table_extractor.ts — TST テーブル (モデル・ヘッダ・結合・罫線3値・リッチセル) 抽出

import { materializeBorders, mergeTriStateObject, refId } from "../shared/style_tri_state.ts";
import type { IwaData, IworkObjectMap, IworkParserHelpers } from "../types.ts";
import {
  parseCellStroke,
  resolveCellStyle,
  resolveCharParaStyle,
  resolveShapeStyle,
  resolveTableStyle,
} from "./style_resolver.ts";
import { extractRichText, formatAppleSecondsDate } from "./text_extractor.ts";

export interface TableHeaderMeta {
  sizes: number[];
  hiddenIndices: Set<number>;
  cellStyleIds: Array<string | undefined>;
  textStyleIds: Array<string | undefined>;
}

export interface TableMergeRange {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
}

/**
 * TST.HeaderStorageBucket (type 6006) から列幅/行高さ・非表示インデックス・ヘッダ個別スタイルを解決する
 */
export function extractTableHeaderMeta(
  un: IworkObjectMap,
  headerStorageOrRef: IwaData | null | undefined,
  count: number,
  defaultSize: number,
  targetTotal: number,
): TableHeaderMeta {
  const rawSizes = Array<number>(count).fill(defaultSize);
  const hiddenIndices = new Set<number>();
  const cellStyleIds = Array<string | undefined>(count).fill(undefined);
  const textStyleIds = Array<string | undefined>(count).fill(undefined);
  const bucketRefs: string[] = [];
  const directId = refId(headerStorageOrRef);
  if (directId) {
    bucketRefs.push(directId);
  } else if (Array.isArray(headerStorageOrRef?.buckets)) {
    for (const bRef of headerStorageOrRef.buckets) {
      const bId = refId(bRef);
      if (bId) bucketRefs.push(bId);
    }
  }

  let hasExplicitSizes = false;
  for (const bId of bucketRefs) {
    const bucket = (un.get(bId)?.messages || []).find((m) => m?.info?.type === 6006)?.data;
    for (const hdr of bucket?.headers || []) {
      const idx = Number(hdr?.index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= count) continue;
      const sz = Number(hdr?.size);
      if (Number.isFinite(sz) && sz > 0) {
        rawSizes[idx] = sz;
        hasExplicitSizes = true;
      }
      if (Number(hdr?.hidingState || 0) > 0) {
        hiddenIndices.add(idx);
      }
      const csId = refId(hdr?.cellStyle);
      if (csId) cellStyleIds[idx] = csId;
      const tsId = refId(hdr?.textStyle);
      if (tsId) textStyleIds[idx] = tsId;
    }
  }

  const visibleSizes: number[] = [];
  for (let i = 0; i < count; i++) {
    if (!hiddenIndices.has(i)) visibleSizes.push(rawSizes[i]);
  }
  const visCount = visibleSizes.length;
  let sizes = visibleSizes;
  if (targetTotal > 0 && visCount > 0) {
    if (!hasExplicitSizes) {
      sizes = Array<number>(visCount).fill(targetTotal / visCount);
    } else {
      const sum = visibleSizes.reduce((acc, v) => acc + v, 0);
      if (sum > 0 && Math.abs(sum - targetTotal) > 0.5) {
        const factor = targetTotal / sum;
        sizes = visibleSizes.map((v) => v * factor);
      }
    }
  }
  return { sizes, hiddenIndices, cellStyleIds, textStyleIds };
}

export function decodeCellId(
  cellIdObj: IwaData | null | undefined,
): { row: number; col: number } | null {
  if (!cellIdObj) return null;
  if (cellIdObj.expandedCoord) {
    return {
      row: Number(cellIdObj.expandedCoord.row || 0),
      col: Number(cellIdObj.expandedCoord.column || 0),
    };
  }
  if (Number.isFinite(cellIdObj.packedData)) {
    const p = Number(cellIdObj.packedData) >>> 0;
    return {
      row: p & 0xffff,
      col: (p >>> 16) & 0xff,
    };
  }
  return null;
}

function decodeAstMergeRanges(
  modelData: IwaData,
  rowCount: number,
  colCount: number,
): TableMergeRange[] {
  const formulas = modelData?.mergeOwner?.formulaStore?.formulas;
  if (!Array.isArray(formulas) || formulas.length === 0) return [];
  const merges: TableMergeRange[] = [];
  for (const f of formulas) {
    const nodes = f?.formula?.aSTNodeArray?.aSTNode || [];
    for (const node of nodes) {
      const tract = node?.aSTColonTract;
      if (!tract) continue;
      const absRows = Array.isArray(tract.absoluteRow) ? tract.absoluteRow : [];
      const absCols = Array.isArray(tract.absoluteColumn) ? tract.absoluteColumn : [];
      if (absRows.length === 0 || absCols.length === 0) continue;
      const rRange = absRows[0];
      const cRange = absCols[0];
      const r0 = Number(rRange?.rangeBegin);
      const r1 = Number.isFinite(rRange?.rangeEnd) ? Number(rRange.rangeEnd) : r0;
      const c0 = Number(cRange?.rangeBegin);
      const c1 = Number.isFinite(cRange?.rangeEnd) ? Number(cRange.rangeEnd) : c0;
      const rowSpan = r1 - r0 + 1;
      const colSpan = c1 - c0 + 1;
      if (
        Number.isInteger(r0) &&
        Number.isInteger(c0) &&
        r0 >= 0 &&
        c0 >= 0 &&
        r0 < rowCount &&
        c0 < colCount &&
        rowSpan >= 1 &&
        colSpan >= 1 &&
        (rowSpan > 1 || colSpan > 1)
      ) {
        merges.push({ row: r0, col: c0, rowSpan, colSpan });
      }
    }
  }
  return merges;
}

/**
 * TST.MergeRegionMapArchive (type 6144) および mergeOwner.formulaStore から結合セル範囲一覧を抽出する
 */
export function extractTableMerges(
  un: IworkObjectMap,
  modelData: IwaData,
  rowCount: number,
  colCount: number,
): TableMergeRange[] {
  const merges: TableMergeRange[] = [];
  const seen = new Set<string>();
  const pushMerge = (m: TableMergeRange): void => {
    const key = `${m.row},${m.col}`;
    if (seen.has(key)) return;
    seen.add(key);
    merges.push(m);
  };

  const mergeId = refId(modelData?.baseDataStore?.mergeRegionMap) || refId(modelData?.mergeOwner);
  if (mergeId) {
    const mergeData = (un.get(mergeId)?.messages || []).find((m) => m?.info?.type === 6144)?.data;
    for (const cr of mergeData?.cellRange || []) {
      const origin = decodeCellId(cr?.origin);
      const sz = cr?.size;
      if (!origin || !sz) continue;
      const colSpan = Number.isFinite(sz.numColumns)
        ? Number(sz.numColumns)
        : (Number(sz.packedData || 0) >>> 0) & 0xffff;
      const rowSpan = Number.isFinite(sz.numRows)
        ? Number(sz.numRows)
        : (Number(sz.packedData || 0) >>> 16) & 0xffff;
      if (
        origin.row >= 0 &&
        origin.col >= 0 &&
        origin.row < rowCount &&
        origin.col < colCount &&
        rowSpan >= 1 &&
        colSpan >= 1 &&
        (rowSpan > 1 || colSpan > 1)
      ) {
        pushMerge({ row: origin.row, col: origin.col, rowSpan, colSpan });
      }
    }
  }

  for (const m of decodeAstMergeRanges(modelData, rowCount, colCount)) {
    pushMerge(m);
  }
  return merges;
}

/**
 * TST.TableModelArchive.tableStyle → TST.TableStyleArchive (6003) 継承チェーンからテーブル全体スタイルを解決する
 */
export function extractTableBanding(
  un: IworkObjectMap,
  modelData: IwaData,
): { alternatingRows: boolean; bandedFillColor: string | null; tableStyle: IwaData | null } {
  const fallback = { alternatingRows: true, bandedFillColor: null, tableStyle: null };
  const styleId = refId(modelData?.tableStyle);
  if (!styleId) return fallback;
  const style = resolveTableStyle(un, styleId);
  if (!style?.hasTableProperties) return fallback;
  return {
    alternatingRows: style.bandedRows === undefined ? true : style.bandedRows === true,
    bandedFillColor: style.bandedFillColor || null,
    tableStyle: style,
  };
}

/**
 * TST.StrokeSidecarArchive (6305) / TST.StrokeLayerArchive (6306) からセル辺ごとの明示罫線を抽出する
 */
function extractStrokeSidecar(
  un: IworkObjectMap,
  modelData: IwaData,
): Map<string, Record<string, IwaData | null>> | null {
  const scId = refId(modelData?.strokeSidecar);
  const sc = scId ? (un.get(scId)?.messages || []).find((m) => m?.info?.type === 6305)?.data : null;
  if (!sc) return null;

  const sideMap = new Map<
    string,
    { borders: Record<string, IwaData | null>; orders: Record<string, number> }
  >();
  const recordEdge = (
    r: number,
    c: number,
    side: string,
    border: IwaData | null,
    order: number,
  ): void => {
    const key = `${r},${c}`;
    let entry = sideMap.get(key);
    if (!entry) {
      entry = { borders: {}, orders: {} };
      sideMap.set(key, entry);
    }
    const prevOrder = entry.orders[side] ?? -1;
    if (order >= prevOrder) {
      entry.borders[side] = border;
      entry.orders[side] = order;
    }
  };

  const layerGroups: ReadonlyArray<[string, boolean, unknown]> = [
    ["top", true, sc.topRowStrokeLayers],
    ["bottom", true, sc.bottomRowStrokeLayers],
    ["left", false, sc.leftColumnStrokeLayers],
    ["right", false, sc.rightColumnStrokeLayers],
  ];

  for (const [side, isRowLayer, refs] of layerGroups) {
    for (const layerRef of (Array.isArray(refs) ? refs : []) as IwaData[]) {
      const layerId = refId(layerRef);
      const layer = layerId
        ? (un.get(layerId)?.messages || []).find((m) => m?.info?.type === 6306)?.data
        : layerRef?.strokeRuns
          ? layerRef
          : null;
      if (!layer) continue;
      const baseIdx = Number(layer.rowColumnIndex || 0);
      const runs = [...(layer.strokeRuns || [])].sort(
        (a: IwaData, b: IwaData) => Number(a?.order || 0) - Number(b?.order || 0),
      );
      for (const run of runs) {
        const parsed = parseCellStroke(run?.stroke);
        if (parsed === undefined) continue;
        const origin = Number(run?.origin || 0);
        const len = Math.max(0, Number(run?.length || 0));
        const order = Number(run?.order || 0);
        for (let offset = 0; offset < len; offset++) {
          const idx = origin + offset;
          if (idx < 0) continue;
          if (isRowLayer) {
            recordEdge(baseIdx, idx, side, parsed, order);
          } else {
            recordEdge(idx, baseIdx, side, parsed, order);
          }
        }
      }
    }
  }

  if (sideMap.size === 0) return null;
  const out = new Map<string, Record<string, IwaData | null>>();
  for (const [key, entry] of sideMap.entries()) {
    out.set(key, entry.borders);
  }
  return out;
}

function pickFirstDefined<T>(...vals: T[]): T | undefined {
  for (const v of vals) {
    if (v !== undefined) return v;
  }
  return undefined;
}

/**
 * TST.TableStylePropertiesArchive のグリッド罫線・可視フラグからセル(top/right/bottom/left)境界を計算する
 */
function resolveTableGridCellBorders(
  tableStyle: IwaData | null,
  vrTop: number,
  vcLeft: number,
  vrBottom: number,
  vcRight: number,
  visRowIdx: number[],
  visColIdx: number[],
  rowCount: number,
  hdrRows: number,
  hdrCols: number,
  footerRows: number,
): { borders: Record<string, IwaData | null>; hasExplicitBorders: boolean } | null {
  if (!tableStyle?.hasGridSpec) return null;
  const gs: Record<string, IwaData | null | undefined> = tableStyle.gridStrokes || {};
  const visRowCount = visRowIdx.length;
  const visColCount = visColIdx.length;

  const zoneForRow = (origR: number): { isHdrRow: boolean; isFooter: boolean } => ({
    isHdrRow: origR < hdrRows,
    isFooter: footerRows > 0 && origR >= rowCount - footerRows,
  });
  const zoneForCol = (origC: number): { isHdrCol: boolean } => ({
    isHdrCol: origC < hdrCols,
  });

  const evalHStroke = (
    origR: number,
    origC: number,
    isOuter: boolean,
    isHrSep: boolean,
    isFooterSep: boolean,
  ): IwaData | null | undefined => {
    const { isHdrRow, isFooter } = zoneForRow(origR);
    const { isHdrCol } = zoneForCol(origC);
    if (isOuter) {
      const visible =
        (isHdrRow ? tableStyle.tableHeaderBorderVisible !== false : true) &&
        tableStyle.tableBorderVisible !== false;
      if (!visible) return null;
      return isHdrRow
        ? pickFirstDefined(gs.headerRowBorderStroke, gs.tableBodyHorizontalBorderStroke)
        : isFooter
          ? pickFirstDefined(gs.footerRowBorderStroke, gs.tableBodyHorizontalBorderStroke)
          : isHdrCol
            ? pickFirstDefined(gs.headerColumnBorderStroke, gs.tableBodyHorizontalBorderStroke)
            : gs.tableBodyHorizontalBorderStroke;
    }
    if (isFooterSep) {
      if (tableStyle.footerSeparatorVisible === false) return null;
      return pickFirstDefined(
        gs.footerRowSeparatorStroke,
        tableStyle.hStrokesVisible === false ? null : gs.tableBodyHorizontalStroke,
      );
    }
    if (isHrSep) {
      if (tableStyle.hrSeparatorVisible === false) return null;
      return pickFirstDefined(
        gs.headerRowSeparatorStroke,
        tableStyle.hStrokesVisible === false ? null : gs.tableBodyHorizontalStroke,
      );
    }
    if (tableStyle.hStrokesVisible === false) return null;
    return isHdrRow
      ? pickFirstDefined(gs.headerRowHorizontalStroke, gs.tableBodyHorizontalStroke)
      : isFooter
        ? pickFirstDefined(gs.footerRowHorizontalStroke, gs.tableBodyHorizontalStroke)
        : isHdrCol
          ? pickFirstDefined(gs.headerColumnHorizontalStroke, gs.tableBodyHorizontalStroke)
          : gs.tableBodyHorizontalStroke;
  };

  const evalVStroke = (
    origR: number,
    origC: number,
    isOuter: boolean,
    isHcSep: boolean,
  ): IwaData | null | undefined => {
    const { isHdrRow, isFooter } = zoneForRow(origR);
    const { isHdrCol } = zoneForCol(origC);
    if (isOuter) {
      const visible =
        (isHdrRow || isHdrCol ? tableStyle.tableHeaderBorderVisible !== false : true) &&
        tableStyle.tableBorderVisible !== false;
      if (!visible) return null;
      return isHdrCol
        ? pickFirstDefined(gs.headerColumnBorderStroke, gs.tableBodyVerticalBorderStroke)
        : isHdrRow
          ? pickFirstDefined(gs.headerRowBorderStroke, gs.tableBodyVerticalBorderStroke)
          : isFooter
            ? pickFirstDefined(gs.footerRowBorderStroke, gs.tableBodyVerticalBorderStroke)
            : gs.tableBodyVerticalBorderStroke;
    }
    if (isHcSep) {
      if (tableStyle.hcSeparatorVisible === false) return null;
      return pickFirstDefined(
        gs.headerColumnSeparatorStroke,
        tableStyle.vStrokesVisible === false ? null : gs.tableBodyVerticalStroke,
      );
    }
    if (tableStyle.vStrokesVisible === false) return null;
    return isHdrRow
      ? pickFirstDefined(gs.headerRowVerticalStroke, gs.tableBodyVerticalStroke)
      : isFooter
        ? pickFirstDefined(gs.footerRowVerticalStroke, gs.tableBodyVerticalStroke)
        : isHdrCol
          ? pickFirstDefined(gs.headerColumnVerticalStroke, gs.tableBodyVerticalStroke)
          : gs.tableBodyVerticalStroke;
  };

  const rTop = visRowIdx[vrTop];
  const rBot = visRowIdx[vrBottom];
  const cLeft = visColIdx[vcLeft];
  const cRight = visColIdx[vcRight];
  const topZone = zoneForRow(rTop);
  const botZone = zoneForRow(rBot);
  const leftZone = zoneForCol(cLeft);
  const rightZone = zoneForCol(cRight);

  const prevRZone = vrTop > 0 ? zoneForRow(visRowIdx[vrTop - 1]) : null;
  const nextRZone = vrBottom < visRowCount - 1 ? zoneForRow(visRowIdx[vrBottom + 1]) : null;
  const prevCZone = vcLeft > 0 ? zoneForCol(visColIdx[vcLeft - 1]) : null;
  const nextCZone = vcRight < visColCount - 1 ? zoneForCol(visColIdx[vcRight + 1]) : null;

  const top = evalHStroke(
    rTop,
    cLeft,
    vrTop === 0,
    Boolean(prevRZone?.isHdrRow && !topZone.isHdrRow),
    Boolean(topZone.isFooter && !prevRZone?.isFooter),
  );
  const bottom = evalHStroke(
    rBot,
    cLeft,
    vrBottom === visRowCount - 1,
    Boolean(botZone.isHdrRow && nextRZone && !nextRZone.isHdrRow),
    Boolean(!botZone.isFooter && nextRZone?.isFooter),
  );
  const left = evalVStroke(
    rTop,
    cLeft,
    vcLeft === 0,
    Boolean(prevCZone?.isHdrCol && !leftZone.isHdrCol),
  );
  const right = evalVStroke(
    rTop,
    cRight,
    vcRight === visColCount - 1,
    Boolean(rightZone.isHdrCol && nextCZone && !nextCZone.isHdrCol),
  );

  const borders: Record<string, IwaData | null> = {};
  let hasExplicitBorders = false;
  for (const [side, val] of [
    ["top", top],
    ["right", right],
    ["bottom", bottom],
    ["left", left],
  ] as const) {
    if (val !== undefined) {
      borders[side] = val;
      hasExplicitBorders = true;
    }
  }
  return hasExplicitBorders ? { borders, hasExplicitBorders } : null;
}

function formatTableNumberCell(rawStr: unknown, fmt: IwaData | null | undefined): unknown {
  if (!fmt || Number(fmt.formatType) !== 256) return rawStr;
  const str = String(rawStr ?? "").trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(str)) return rawStr;
  let formatted = str;
  const dec = Number(fmt.decimalPlaces);
  if (Number.isInteger(dec) && dec >= 0 && dec <= 20) {
    const num = Number(str);
    if (Number.isFinite(num) && Math.abs(num) < 1e15) {
      formatted = num.toFixed(dec);
    }
  }
  if (fmt.showThousandsSeparator === true) {
    const [intPart, fracPart] = formatted.split(".");
    const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    formatted = fracPart !== undefined ? `${withCommas}.${fracPart}` : withCommas;
  }
  return formatted;
}

/**
 * TST.RichTextPayloadArchive (6218)・styleTable・formatTable・日付セル (l === 5) を補完する
 */
function extractTableCellsMeta(
  un: IworkObjectMap,
  modelData: IwaData,
  rows: Array<Array<string | IwaData>>,
  zoneTextStyleIds: Record<string, string | undefined> = {},
): {
  richCells: Map<string, IwaData>;
  cellStyleRefIds: Map<string, string>;
  textStyleRefIds: Map<string, string>;
} {
  const richCells = new Map<string, IwaData>();
  const cellStyleRefIds = new Map<string, string>();
  const textStyleRefIds = new Map<string, string>();

  const styleTableId = refId(modelData?.baseDataStore?.styleTable);
  const styleRefByKey = new Map<number, string>();
  if (styleTableId) {
    const styleList = (un.get(styleTableId)?.messages || []).find(
      (m) => m?.info?.type === 6005 || m?.info?.type === 6201,
    )?.data;
    for (const entry of styleList?.entries || []) {
      const sRef = refId(entry?.reference);
      if (Number.isFinite(entry?.key) && sRef) {
        styleRefByKey.set(Number(entry.key), sRef);
      }
    }
  }

  const fmtTableId = refId(modelData?.baseDataStore?.formatTable);
  const formatByKey = new Map<number, IwaData>();
  if (fmtTableId) {
    const fmtList = (un.get(fmtTableId)?.messages || []).find(
      (m) => m?.info?.type === 6005 || m?.info?.type === 6201,
    )?.data;
    for (const entry of fmtList?.entries || []) {
      if (Number.isFinite(entry?.key) && entry?.format) {
        formatByKey.set(Number(entry.key), entry.format);
      }
    }
  }

  const rtTableId = refId(modelData?.baseDataStore?.richTextTable);
  const payloadStorageByKey = new Map<number, string>();
  const directPayloads: Array<{ row: number; col: number; storageId: string }> = [];
  if (rtTableId) {
    const rtList = (un.get(rtTableId)?.messages || []).find(
      (m) => m?.info?.type === 6005 || m?.info?.type === 6201,
    )?.data;
    for (const entry of rtList?.entries || []) {
      const payloadId = refId(entry?.richTextPayload);
      const payload = payloadId
        ? (un.get(payloadId)?.messages || []).find((m) => m?.info?.type === 6218)?.data
        : null;
      const storageId = refId(payload?.storage);
      if (!payload || !storageId) continue;
      if (payload.cellid) {
        const coord = decodeCellId(payload.cellid);
        if (coord && rows[coord.row]?.[coord.col] !== undefined) {
          directPayloads.push({ row: coord.row, col: coord.col, storageId });
        }
      }
      if (Number.isFinite(entry?.key)) {
        payloadStorageByKey.set(Number(entry.key), storageId);
      }
    }
  }

  const rowCount = Number(modelData?.numberOfRows || rows.length);
  const hdrRows = Number(modelData?.numberOfHeaderRows || 0);
  const hdrCols = Number(modelData?.numberOfHeaderColumns || 0);
  const footerRows = Number(modelData?.numberOfFooterRows || 0);
  const defaultTsForCell = (r: number, c: number): string | undefined => {
    if (footerRows > 0 && r >= rowCount - footerRows) return zoneTextStyleIds.footer;
    if (r < hdrRows) return zoneTextStyleIds.headerRow;
    if (c < hdrCols) return zoneTextStyleIds.headerCol;
    return zoneTextStyleIds.body;
  };

  const tileSize = Math.max(1, Number(modelData?.baseDataStore?.tiles?.tileSize || 256));
  for (const tileRef of modelData?.baseDataStore?.tiles?.tiles || []) {
    const tileId = refId(tileRef?.tile);
    const tileData = tileId
      ? (un.get(tileId)?.messages || []).find((m) => m?.info?.type === 6002)?.data
      : null;
    const baseRow = Number(tileRef?.tileid || 0) * tileSize;
    for (const rInfo of tileData?.rowInfos || []) {
      const r = baseRow + Number(rInfo?.tileRowIndex || 0);
      const buf: Uint8Array | undefined = rInfo?.cellStorageBuffer;
      const offs: Uint8Array | undefined = rInfo?.cellOffsets;
      if (!rows[r] || !buf?.length || !offs?.length) continue;
      const wide = Boolean(rInfo?.hasWideOffsets);
      const stride = wide ? 4 : 2;
      const sentinel = wide ? 0xffffffff : 0xffff;
      const dv = new DataView(offs.buffer, offs.byteOffset, offs.byteLength);
      const present: Array<{ col: number; off: number }> = [];
      for (let c = 0; c < Math.min(rows[r].length, Math.floor(offs.length / stride)); c++) {
        const off = wide ? dv.getUint32(c * 4, true) : dv.getUint16(c * 2, true);
        if (off < sentinel) present.push({ col: c, off });
      }
      for (let i = 0; i < present.length; i++) {
        const cur = present[i];
        const end = i + 1 < present.length ? present[i + 1].off : buf.length;
        const cellLen = end - cur.off;
        if (cellLen < 12 || buf[cur.off] !== 5) continue;
        const cellType = buf[cur.off + 1];
        const cDv = new DataView(buf.buffer, buf.byteOffset + cur.off, cellLen);
        const flags = cDv.getUint32(8, true);
        let pos = 12;
        if (flags & 1) pos += 16;
        if (flags & 2) {
          if (cellType === 5 && pos + 8 <= cellLen) {
            const formatted = formatAppleSecondsDate(cDv.getFloat64(pos, true));
            if (formatted && !rows[r][cur.col]) rows[r][cur.col] = formatted;
          }
          pos += 8;
        }
        if (flags & 4) pos += 8;
        let stringOrLegacyRtId: number | null = null;
        if (flags & 8) {
          if (pos + 4 <= cellLen) stringOrLegacyRtId = cDv.getUint32(pos, true);
          pos += 4;
        }
        let richTextId: number | null = null;
        if (flags & 16) {
          if (pos + 4 <= cellLen) richTextId = cDv.getUint32(pos, true);
          pos += 4;
        }
        if (flags & 32) {
          if (pos + 4 <= cellLen) {
            const csId = styleRefByKey.get(cDv.getUint32(pos, true));
            if (csId) cellStyleRefIds.set(`${r},${cur.col}`, csId);
          }
          pos += 4;
        }
        let cellTsId: string | undefined;
        if (flags & 64) {
          if (pos + 4 <= cellLen) {
            cellTsId = styleRefByKey.get(cDv.getUint32(pos, true));
            if (cellTsId) textStyleRefIds.set(`${r},${cur.col}`, cellTsId);
          }
          pos += 4;
        }
        for (const skipBit of [128, 256, 512, 1024, 2048]) {
          if (flags & skipBit) pos += 4;
        }
        let baseFmtId: number | null = null;
        if (flags & 4096) {
          if (pos + 4 <= cellLen) baseFmtId = cDv.getUint32(pos, true);
          pos += 4;
        }
        let numberFmtId: number | null = null;
        if (flags & 8192) {
          if (pos + 4 <= cellLen) numberFmtId = cDv.getUint32(pos, true);
          pos += 4;
        }
        if ((cellType === 2 || cellType === 10) && rows[r][cur.col]) {
          const numFmt = numberFmtId !== null ? formatByKey.get(numberFmtId) : null;
          const baseFmt = baseFmtId !== null ? formatByKey.get(baseFmtId) : null;
          const fmt = numFmt && Number(numFmt.formatType) === 256 ? numFmt : baseFmt;
          if (fmt)
            rows[r][cur.col] = formatTableNumberCell(rows[r][cur.col], fmt) as string | IwaData;
        }

        if (cellType === 9) {
          const rtKey = richTextId ?? stringOrLegacyRtId;
          const storageId = rtKey !== null ? payloadStorageByKey.get(rtKey) : undefined;
          if (storageId) {
            const rich = extractRichText(un, storageId, {
              defaultParaStyleId: cellTsId || defaultTsForCell(r, cur.col),
            });
            if (rich?.plainText) {
              rows[r][cur.col] = rich.plainText;
              richCells.set(`${r},${cur.col}`, rich);
            }
          }
        }
      }
    }
  }

  for (const dp of directPayloads) {
    const cellKey = `${dp.row},${dp.col}`;
    if (richCells.has(cellKey)) continue;
    const rich = extractRichText(un, dp.storageId, {
      defaultParaStyleId: textStyleRefIds.get(cellKey) || defaultTsForCell(dp.row, dp.col),
    });
    if (rich?.plainText && !rows[dp.row][dp.col]) {
      rows[dp.row][dp.col] = rich.plainText;
      richCells.set(cellKey, rich);
    }
  }

  return { richCells, cellStyleRefIds, textStyleRefIds };
}

/**
 * 旧互換エクスポート用ラッパ
 */
export function applyDateAndRichTextTableCells(
  un: IworkObjectMap,
  modelData: IwaData,
  rows: Array<Array<string | IwaData>>,
): Map<string, IwaData> {
  return extractTableCellsMeta(un, modelData, rows).richCells;
}

/**
 * TST.TableInfoArchive (type 6000) から描画用のテーブルアイテムを抽出する
 */
export function extractTableItem(
  un: IworkObjectMap,
  helpers: Pick<IworkParserHelpers, "parseTableRows">,
  drawableId: string,
  data: IwaData,
  geom: IwaData | undefined,
  pos: { x: number; y: number; angleDeg: number },
  inheritedOpacity: number,
  zIndex: number,
): IwaData | null {
  const modelId = refId(data?.tableModel);
  const modelData = modelId
    ? (un.get(modelId)?.messages || []).find((m) => m?.info?.type === 6001)?.data
    : null;
  const rowCount = Math.max(0, Number(modelData?.numberOfRows || 0));
  const colCount = Math.max(0, Number(modelData?.numberOfColumns || 0));
  if (!geom || !modelData || rowCount <= 0 || colCount <= 0) return null;

  const geomW = Number(geom.size?.width || 0);
  const geomH = Number(geom.size?.height || 0);
  const rawRows = (
    helpers.parseTableRows as (u: IworkObjectMap, m: IwaData) => Array<Array<string | IwaData>>
  )(un, modelData);
  const cellsMeta = extractTableCellsMeta(un, modelData, rawRows, {
    body: refId(modelData.bodyTextStyle),
    headerRow: refId(modelData.headerRowTextStyle),
    headerCol: refId(modelData.headerColumnTextStyle),
    footer: refId(modelData.footerRowTextStyle),
  });
  const rawRichCells = cellsMeta.richCells;
  const banding = extractTableBanding(un, modelData);
  const sidecarBorders = extractStrokeSidecar(un, modelData);

  const tableNameEnabled = modelData.tableNameEnabled === true;
  const tableName = typeof modelData.tableName === "string" ? modelData.tableName : "";
  const hasTableName = tableNameEnabled && tableName.length > 0;
  const tableNameTextStyle = hasTableName
    ? resolveCharParaStyle(un, refId(modelData.tableNameStyle))
    : null;
  const tableNameShapeStyle = hasTableName
    ? resolveShapeStyle(un, refId(modelData.tableNameShapeStyle))
    : null;
  const rawTitleH = Number(modelData.tableNameHeight || 0);
  const tableNameHeight = hasTableName
    ? rawTitleH > 0
      ? rawTitleH
      : Math.max(24, Math.round(Number(tableNameTextStyle?.fontSize || 18) * 1.6))
    : 0;
  const bodyTargetH = geomH > 0 ? Math.max(0, geomH - tableNameHeight) : 0;

  const colMeta = extractTableHeaderMeta(
    un,
    modelData?.baseDataStore?.columnHeaders,
    colCount,
    Number(modelData.defaultColumnWidth || 98),
    geomW,
  );
  const rowMeta = extractTableHeaderMeta(
    un,
    modelData?.baseDataStore?.rowHeaders,
    rowCount,
    Number(modelData.defaultRowHeight || 22),
    bodyTargetH,
  );

  const visibleRowIdx: number[] = [];
  for (let r = 0; r < rowCount; r++) {
    if (!rowMeta.hiddenIndices.has(r)) visibleRowIdx.push(r);
  }
  const visibleColIdx: number[] = [];
  for (let c = 0; c < colCount; c++) {
    if (!colMeta.hiddenIndices.has(c)) visibleColIdx.push(c);
  }
  const rows = visibleRowIdx.map((r) => visibleColIdx.map((c) => rawRows[r]?.[c] ?? ""));

  const rawMerges = extractTableMerges(un, modelData, rowCount, colCount);
  const rowMap = new Map(visibleRowIdx.map((origR, newR) => [origR, newR]));
  const colMap = new Map(visibleColIdx.map((origC, newC) => [origC, newC]));
  const merges: TableMergeRange[] = rawMerges
    .map((m) => {
      const nr = rowMap.get(m.row);
      const nc = colMap.get(m.col);
      if (nr === undefined || nc === undefined) return null;
      let nrSpan = 0;
      for (let rr = m.row; rr < m.row + m.rowSpan; rr++) {
        if (rowMap.has(rr)) nrSpan++;
      }
      let ncSpan = 0;
      for (let cc = m.col; cc < m.col + m.colSpan; cc++) {
        if (colMap.has(cc)) ncSpan++;
      }
      return nrSpan > 0 && ncSpan > 0
        ? { row: nr, col: nc, rowSpan: nrSpan, colSpan: ncSpan }
        : null;
    })
    .filter((m): m is TableMergeRange => m !== null);
  const mergeSpanByHead = new Map(merges.map((m) => [`${m.row},${m.col}`, m]));

  const hdrRows = Number(modelData.numberOfHeaderRows || 0);
  const hdrCols = Number(modelData.numberOfHeaderColumns || 0);
  const footerRows = Number(modelData.numberOfFooterRows || 0);
  const bodyCs = resolveCellStyle(un, refId(modelData.bodyCellStyle));
  const hdrRowCs = resolveCellStyle(un, refId(modelData.headerRowStyle));
  const hdrColCs = resolveCellStyle(un, refId(modelData.headerColumnStyle));
  const ftrRowCs = resolveCellStyle(un, refId(modelData.footerRowStyle));
  const bodyTs = resolveCharParaStyle(un, refId(modelData.bodyTextStyle));
  const hdrRowTs = resolveCharParaStyle(un, refId(modelData.headerRowTextStyle));
  const hdrColTs = resolveCharParaStyle(un, refId(modelData.headerColumnTextStyle));
  const ftrRowTs = resolveCharParaStyle(un, refId(modelData.footerRowTextStyle));

  let hasAnyCustomStyle = false;
  const cellStyles = visibleRowIdx.map((r, vr) =>
    visibleColIdx.map((c, vc) => {
      const isFooter = footerRows > 0 && r >= rowCount - footerRows;
      const isHdrRow = r < hdrRows;
      const isHdrCol = c < hdrCols;
      const baseCs = isFooter ? ftrRowCs : isHdrRow ? hdrRowCs : isHdrCol ? hdrColCs : bodyCs;
      const baseTs = isFooter ? ftrRowTs : isHdrRow ? hdrRowTs : isHdrCol ? hdrColTs : bodyTs;
      const rowCs = resolveCellStyle(un, rowMeta.cellStyleIds[r]);
      const colCs = resolveCellStyle(un, colMeta.cellStyleIds[c]);
      const cellCs = resolveCellStyle(un, cellsMeta.cellStyleRefIds.get(`${r},${c}`));
      const rowTs = resolveCharParaStyle(un, rowMeta.textStyleIds[r]);
      const colTs = resolveCharParaStyle(un, colMeta.textStyleIds[c]);
      const cellTs = resolveCharParaStyle(un, cellsMeta.textStyleRefIds.get(`${r},${c}`));
      const merged = mergeTriStateObject(
        baseTs,
        rowTs,
        colTs,
        cellTs,
        baseCs,
        rowCs,
        colCs,
        cellCs,
      );

      const mergeHead = mergeSpanByHead.get(`${vr},${vc}`);
      const vrBottom = mergeHead
        ? Math.min(visibleRowIdx.length - 1, vr + mergeHead.rowSpan - 1)
        : vr;
      const vcRight = mergeHead
        ? Math.min(visibleColIdx.length - 1, vc + mergeHead.colSpan - 1)
        : vc;
      const gridEdge = resolveTableGridCellBorders(
        banding.tableStyle,
        vr,
        vc,
        vrBottom,
        vcRight,
        visibleRowIdx,
        visibleColIdx,
        rowCount,
        hdrRows,
        hdrCols,
        footerRows,
      );

      const rBot = visibleRowIdx[vrBottom];
      const cRight = visibleColIdx[vcRight];
      const scTop = sidecarBorders?.get(`${r},${c}`)?.top;
      const scLeft = sidecarBorders?.get(`${r},${c}`)?.left;
      const scBottom = sidecarBorders?.get(`${rBot},${c}`)?.bottom;
      const scRight = sidecarBorders?.get(`${r},${cRight}`)?.right;
      const sidecarSrc =
        scTop !== undefined ||
        scLeft !== undefined ||
        scBottom !== undefined ||
        scRight !== undefined
          ? {
              hasExplicitBorders: true,
              borders: { top: scTop, right: scRight, bottom: scBottom, left: scLeft },
            }
          : null;

      // 4辺別罫線は辺単位で3値継承する (tableStyleGrid → baseCs → rowCs → colCs → cellCs → strokeSidecar)
      const mergedBorders: Record<string, IwaData | null | undefined> = {};
      let hasExplicitBorders = false;
      for (const src of [gridEdge, baseCs, rowCs, colCs, cellCs, sidecarSrc]) {
        if (src?.hasExplicitBorders) hasExplicitBorders = true;
        if (src?.borders && typeof src.borders === "object") {
          for (const side of ["top", "right", "bottom", "left"]) {
            if (src.borders[side] !== undefined) {
              mergedBorders[side] = src.borders[side];
            }
          }
        }
      }
      const borders = materializeBorders(mergedBorders, hasExplicitBorders);
      if (Object.keys(merged).length === 0 && !hasExplicitBorders) return null;

      hasAnyCustomStyle = true;
      const hasFillValue = Boolean(merged.fillColor || merged.fillGradient);
      const explicitCellTransparent = Boolean(
        !hasFillValue &&
        (cellCs?.hasExplicitFill || rowCs?.hasExplicitFill || colCs?.hasExplicitFill),
      );
      return {
        fillColor: merged.fillColor || null,
        fillGradient: merged.fillGradient || null,
        transparentFill: Boolean(merged.hasExplicitFill && !hasFillValue),
        cellTransparentFill: explicitCellTransparent,
        borderColor: merged.borderColor || null,
        borders,
        color: merged.color || merged.tsdFillColor || null,
        fontSize: merged.fontSize || null,
        fontName: merged.fontName || null,
        bold: typeof merged.bold === "boolean" ? merged.bold : undefined,
        italic: typeof merged.italic === "boolean" ? merged.italic : undefined,
        align: merged.align || null,
        verticalAlign: merged.verticalAlign || null,
        padding: merged.padding || null,
        textWrap: typeof merged.textWrap === "boolean" ? merged.textWrap : undefined,
        tabs: Array.isArray(merged.tabs) ? merged.tabs : null,
        defaultTabStops: Number.isFinite(merged.defaultTabStops)
          ? Number(merged.defaultTabStops)
          : 0,
        decimalTab: typeof merged.decimalTab === "string" ? merged.decimalTab : null,
      };
    }),
  );

  const richCells = visibleRowIdx.map((origR) =>
    visibleColIdx.map((origC) => {
      const rich = rawRichCells.get(`${origR},${origC}`);
      if (!rich) return null;
      return {
        plainText: rich.plainText,
        paragraphs: rich.paragraphs,
        align: rich.align,
        lineHeight: rich.lineHeight,
        lineSpacing: rich.lineSpacing,
        fontSize: rich.fontSize,
        color: rich.color,
      };
    }),
  );
  const hasRichCells = richCells.some((row) => row.some(Boolean));

  const tableItem: IwaData = {
    id: drawableId,
    kind: "table",
    zIndex,
    x: pos.x,
    y: pos.y,
    angle: pos.angleDeg,
    width: geomW || colMeta.sizes.reduce((s, w) => s + w, 0),
    height: geomH || tableNameHeight + rowMeta.sizes.reduce((s, h) => s + h, 0),
    rows,
    cellStyles: hasAnyCustomStyle ? cellStyles : undefined,
    richCells: hasRichCells ? richCells : undefined,
    columnWidths: colMeta.sizes,
    rowHeights: rowMeta.sizes,
    merges,
    headerRows: visibleRowIdx.filter((r) => r < hdrRows).length,
    headerColumns: visibleColIdx.filter((c) => c < hdrCols).length,
    alternatingRows: banding.alternatingRows,
    bandedFillColor: banding.bandedFillColor,
    fontSize: 28,
    inheritedOpacity,
  };
  if (hasTableName) {
    tableItem.tableName = tableName;
    tableItem.tableNameEnabled = true;
    tableItem.tableNameHeight = tableNameHeight;
    tableItem.tableNameBorderEnabled = modelData.tableNameBorderEnabled === true;
    if (tableNameTextStyle && Object.keys(tableNameTextStyle).length > 0) {
      tableItem.tableNameTextStyle = tableNameTextStyle;
    }
    if (tableNameShapeStyle && Object.keys(tableNameShapeStyle).length > 0) {
      tableItem.tableNameShapeStyle = tableNameShapeStyle;
    }
  }
  return tableItem;
}
