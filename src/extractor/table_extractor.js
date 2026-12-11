// src/extractor/table_extractor.js — TST テーブル (モデル・ヘッダ・結合・罫線3値・リッチセル) 抽出

(() => {
  const root = globalThis.Key2Pdf ?? (globalThis.Key2Pdf = {});
  const extractor = root._extractor ?? (root._extractor = {});
  const { refId, mergeTriStateObject, materializeBorders } = root._shared.style;
  const {
    resolveShapeStyle,
    resolveCellStyle,
    resolveCharParaStyle,
    resolveTableStyle,
    parseCellStroke,
  } = extractor.style;
  const { formatAppleSecondsDate, extractRichText } = extractor.text;

  /**
   * TST.HeaderStorageBucket (type 6006) から列幅/行高さ・非表示インデックス・ヘッダ個別スタイルを解決する
   * @param {Map<string, object>} un
   * @param {object | undefined} headerStorageOrRef
   * @param {number} count
   * @param {number} defaultSize
   * @param {number} targetTotal
   * @returns {{ sizes: number[], hiddenIndices: Set<number>, cellStyleIds: Array<string | undefined>, textStyleIds: Array<string | undefined> }}
   */
  function extractTableHeaderMeta(un, headerStorageOrRef, count, defaultSize, targetTotal) {
    const rawSizes = Array(count).fill(defaultSize);
    const hiddenIndices = new Set();
    const cellStyleIds = Array(count).fill(undefined);
    const textStyleIds = Array(count).fill(undefined);
    const bucketRefs = [];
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

    const visibleSizes = [];
    for (let i = 0; i < count; i++) {
      if (!hiddenIndices.has(i)) visibleSizes.push(rawSizes[i]);
    }
    const visCount = visibleSizes.length;
    let sizes = visibleSizes;
    if (targetTotal > 0 && visCount > 0) {
      if (!hasExplicitSizes) {
        sizes = Array(visCount).fill(targetTotal / visCount);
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

  function decodeCellId(cellIdObj) {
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

  /**
   * TST.MergeRegionMapArchive (type 6144) から結合セル範囲一覧を抽出する
   * @param {Map<string, object>} un
   * @param {object} modelData
   * @param {number} rowCount
   * @param {number} colCount
   * @returns {Array<{ row: number, col: number, rowSpan: number, colSpan: number }>}
   */
  function extractTableMerges(un, modelData, rowCount, colCount) {
    const mergeId = refId(modelData?.baseDataStore?.mergeRegionMap) || refId(modelData?.mergeOwner);
    if (!mergeId) return [];
    const mergeData = (un.get(mergeId)?.messages || []).find((m) => m?.info?.type === 6144)?.data;
    if (!mergeData?.cellRange?.length) return [];

    const merges = [];
    for (const cr of mergeData.cellRange) {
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
        merges.push({ row: origin.row, col: origin.col, rowSpan, colSpan });
      }
    }
    return merges;
  }

  /**
   * TST.TableModelArchive.tableStyle → TST.TableStyleArchive (6003) 継承チェーンからテーブル全体スタイルを解決する
   * @param {Map<string, object>} un
   * @param {object} modelData
   * @returns {{ alternatingRows: boolean, bandedFillColor: string | null, tableStyle: object | null }}
   */
  function extractTableBanding(un, modelData) {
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
   * @param {Map<string, object>} un
   * @param {object} modelData
   * @returns {Map<string, object> | null}
   */
  function extractStrokeSidecar(un, modelData) {
    const scId = refId(modelData?.strokeSidecar);
    const sc = scId
      ? (un.get(scId)?.messages || []).find((m) => m?.info?.type === 6305)?.data
      : null;
    if (!sc) return null;

    const sideMap = new Map();
    const recordEdge = (r, c, side, border, order) => {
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

    const layerGroups = [
      ["top", true, sc.topRowStrokeLayers],
      ["bottom", true, sc.bottomRowStrokeLayers],
      ["left", false, sc.leftColumnStrokeLayers],
      ["right", false, sc.rightColumnStrokeLayers],
    ];

    for (const [side, isRowLayer, refs] of layerGroups) {
      for (const layerRef of refs || []) {
        const layerId = refId(layerRef);
        const layer = layerId
          ? (un.get(layerId)?.messages || []).find((m) => m?.info?.type === 6306)?.data
          : layerRef?.strokeRuns
          ? layerRef
          : null;
        if (!layer) continue;
        const baseIdx = Number(layer.rowColumnIndex || 0);
        const runs = [...(layer.strokeRuns || [])].sort(
          (a, b) => Number(a?.order || 0) - Number(b?.order || 0),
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
    const out = new Map();
    for (const [key, entry] of sideMap.entries()) {
      out.set(key, entry.borders);
    }
    return out;
  }

  function pickFirstDefined(...vals) {
    for (const v of vals) {
      if (v !== undefined) return v;
    }
    return undefined;
  }

  /**
   * TST.TableStylePropertiesArchive のグリッド罫線・可視フラグからセル(top/right/bottom/left)境界を計算する
   * @returns {{ borders: object, hasExplicitBorders: boolean } | null}
   */
  function resolveTableGridCellBorders(
    tableStyle,
    vrTop,
    vcLeft,
    vrBottom,
    vcRight,
    visRowIdx,
    visColIdx,
    rowCount,
    hdrRows,
    hdrCols,
    footerRows,
  ) {
    if (!tableStyle?.hasGridSpec) return null;
    const gs = tableStyle.gridStrokes || {};
    const visRowCount = visRowIdx.length;
    const visColCount = visColIdx.length;

    const zoneForRow = (origR) => ({
      isHdrRow: origR < hdrRows,
      isFooter: footerRows > 0 && origR >= rowCount - footerRows,
    });
    const zoneForCol = (origC) => ({
      isHdrCol: origC < hdrCols,
    });

    const evalHStroke = (origR, origC, isOuter, isHrSep, isFooterSep) => {
      const { isHdrRow, isFooter } = zoneForRow(origR);
      const { isHdrCol } = zoneForCol(origC);
      if (isOuter) {
        const visible = (isHdrRow ? tableStyle.tableHeaderBorderVisible !== false : true) &&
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

    const evalVStroke = (origR, origC, isOuter, isHcSep) => {
      const { isHdrRow, isFooter } = zoneForRow(origR);
      const { isHdrCol } = zoneForCol(origC);
      if (isOuter) {
        const visible =
          ((isHdrRow || isHdrCol) ? tableStyle.tableHeaderBorderVisible !== false : true) &&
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

    const borders = {};
    let hasExplicitBorders = false;
    for (
      const [side, val] of [["top", top], ["right", right], ["bottom", bottom], ["left", left]]
    ) {
      if (val !== undefined) {
        borders[side] = val;
        hasExplicitBorders = true;
      }
    }
    return hasExplicitBorders ? { borders, hasExplicitBorders } : null;
  }

  /**
   * TST.RichTextPayloadArchive (6218) および日付セル (l === 5) を補完する
   * @param {Map<string, object>} un
   * @param {object} modelData
   * @param {Array<Array<string>>} rows
   * @returns {Map<string, object>}
   */
  function applyDateAndRichTextTableCells(un, modelData, rows) {
    const richCells = new Map();
    const rtTableId = refId(modelData?.baseDataStore?.richTextTable);
    const payloadByKey = new Map();
    if (rtTableId) {
      const rtList = (un.get(rtTableId)?.messages || []).find((m) =>
        m?.info?.type === 6005 || m?.info?.type === 6201
      )?.data;
      for (const entry of rtList?.entries || []) {
        const payloadId = refId(entry?.richTextPayload);
        const payload = payloadId
          ? (un.get(payloadId)?.messages || []).find((m) => m?.info?.type === 6218)?.data
          : null;
        if (!payload) continue;
        const rich = extractRichText(un, refId(payload.storage), {});
        if (!rich?.plainText) continue;
        if (payload.cellid) {
          const coord = decodeCellId(payload.cellid);
          if (coord && rows[coord.row]?.[coord.col] !== undefined && !rows[coord.row][coord.col]) {
            rows[coord.row][coord.col] = rich.plainText;
            richCells.set(`${coord.row},${coord.col}`, rich);
          }
        }
        if (Number.isFinite(entry?.key)) {
          payloadByKey.set(Number(entry.key), rich);
        }
      }
    }

    const tileSize = Math.max(1, Number(modelData?.baseDataStore?.tiles?.tileSize || 256));
    for (const tileRef of modelData?.baseDataStore?.tiles?.tiles || []) {
      const tileId = refId(tileRef?.tile);
      const tileData = tileId
        ? (un.get(tileId)?.messages || []).find((m) => m?.info?.type === 6002)?.data
        : null;
      const baseRow = Number(tileRef?.tileid || 0) * tileSize;
      for (const rInfo of tileData?.rowInfos || []) {
        const r = baseRow + Number(rInfo?.tileRowIndex || 0);
        const buf = rInfo?.cellStorageBuffer;
        const offs = rInfo?.cellOffsets;
        if (!rows[r] || !buf?.length || !offs?.length) continue;
        const dv = new DataView(offs.buffer, offs.byteOffset, offs.byteLength);
        const present = [];
        for (let c = 0; c < Math.min(rows[r].length, Math.floor(offs.length / 2)); c++) {
          const off = dv.getUint16(c * 2, true);
          if (off < 0xffff) present.push({ col: c, off });
        }
        for (let i = 0; i < present.length; i++) {
          const cur = present[i];
          const end = i + 1 < present.length ? present[i + 1].off : buf.length;
          if (cur.off + 16 > end || buf[cur.off] !== 5) continue;
          const cellType = buf[cur.off + 1];
          if (cellType !== 5 && cellType !== 9) continue;
          const cDv = new DataView(buf.buffer, buf.byteOffset + cur.off, end - cur.off);
          const flags = cDv.getUint32(8, true);
          let pos = 12;
          if (flags & 1) pos += 16;
          if (cellType === 5 && (flags & 2) && pos + 8 <= end - cur.off) {
            const formatted = formatAppleSecondsDate(cDv.getFloat64(pos, true));
            if (formatted && !rows[r][cur.col]) rows[r][cur.col] = formatted;
            continue;
          }
          if (flags & 2) pos += 8;
          if (flags & 4) pos += 8;
          if (cellType === 9 && (flags & 8) && pos + 4 <= end - cur.off) {
            const rich = payloadByKey.get(cDv.getUint32(pos, true));
            if (rich) {
              rows[r][cur.col] = rich.plainText;
              richCells.set(`${r},${cur.col}`, rich);
            }
          }
        }
      }
    }
    return richCells;
  }

  /**
   * TST.TableInfoArchive (type 6000) から描画用のテーブルアイテムを抽出する
   * @param {Map<string, object>} un
   * @param {object} helpers
   * @param {string} drawableId
   * @param {object} data
   * @param {object | undefined} geom
   * @param {{ x: number, y: number, angleDeg: number }} pos
   * @param {number} inheritedOpacity
   * @param {number} zIndex
   * @returns {object | null}
   */
  function extractTableItem(un, helpers, drawableId, data, geom, pos, inheritedOpacity, zIndex) {
    const modelId = refId(data?.tableModel);
    const modelData = modelId
      ? (un.get(modelId)?.messages || []).find((m) => m?.info?.type === 6001)?.data
      : null;
    const rowCount = Math.max(0, Number(modelData?.numberOfRows || 0));
    const colCount = Math.max(0, Number(modelData?.numberOfColumns || 0));
    if (!geom || rowCount <= 0 || colCount <= 0) return null;

    const geomW = Number(geom.size?.width || 0);
    const geomH = Number(geom.size?.height || 0);
    const rawRows = helpers.parseTableRows(un, modelData);
    const rawRichCells = applyDateAndRichTextTableCells(un, modelData, rawRows);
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
      ? (rawTitleH > 0
        ? rawTitleH
        : Math.max(24, Math.round(Number(tableNameTextStyle?.fontSize || 18) * 1.6)))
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

    const visibleRowIdx = [];
    for (let r = 0; r < rowCount; r++) {
      if (!rowMeta.hiddenIndices.has(r)) visibleRowIdx.push(r);
    }
    const visibleColIdx = [];
    for (let c = 0; c < colCount; c++) {
      if (!colMeta.hiddenIndices.has(c)) visibleColIdx.push(c);
    }
    const rows = visibleRowIdx.map((r) => visibleColIdx.map((c) => rawRows[r]?.[c] ?? ""));

    const rawMerges = extractTableMerges(un, modelData, rowCount, colCount);
    const rowMap = new Map(visibleRowIdx.map((origR, newR) => [origR, newR]));
    const colMap = new Map(visibleColIdx.map((origC, newC) => [origC, newC]));
    const merges = rawMerges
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
      .filter(Boolean);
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
        const rowTs = resolveCharParaStyle(un, rowMeta.textStyleIds[r]);
        const colTs = resolveCharParaStyle(un, colMeta.textStyleIds[c]);
        const merged = mergeTriStateObject(baseTs, rowTs, colTs, baseCs, rowCs, colCs);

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
        const sidecarSrc = scTop !== undefined || scLeft !== undefined || scBottom !== undefined ||
            scRight !== undefined
          ? {
            hasExplicitBorders: true,
            borders: { top: scTop, right: scRight, bottom: scBottom, left: scLeft },
          }
          : null;

        // 4辺別罫線は辺単位で3値継承する (tableStyleGrid → baseCs → rowCs → colCs → strokeSidecar)
        const mergedBorders = {};
        let hasExplicitBorders = false;
        for (const src of [gridEdge, baseCs, rowCs, colCs, sidecarSrc]) {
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
        return {
          fillColor: merged.fillColor || null,
          fillGradient: merged.fillGradient || null,
          transparentFill: Boolean(
            merged.hasExplicitFill && !merged.fillColor && !merged.fillGradient,
          ),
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
        };
      })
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
      })
    );
    const hasRichCells = richCells.some((row) => row.some(Boolean));

    const tableItem = {
      id: drawableId,
      kind: "table",
      zIndex,
      x: pos.x,
      y: pos.y,
      angle: pos.angleDeg,
      width: geomW || colMeta.sizes.reduce((s, w) => s + w, 0),
      height: geomH || (tableNameHeight + rowMeta.sizes.reduce((s, h) => s + h, 0)),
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

  extractor.table = {
    extractTableHeaderMeta,
    decodeCellId,
    extractTableMerges,
    extractTableBanding,
    applyDateAndRichTextTableCells,
    extractTableItem,
  };
})();
