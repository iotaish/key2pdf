// src/renderer/table_renderer.js — TST テーブル (背景・グラデーション・3値4辺枠線・回転・セルクリップ・リッチセル) の描画

(() => {
  const root = globalThis.Key2Pdf ?? (globalThis.Key2Pdf = {});
  const renderer = root._renderer ?? (root._renderer = {});
  const { withBoxFrame, buildCanvasFillStyle } = renderer.box;
  const {
    wrapStyledParagraph,
    resolveLineSpacingMetrics,
    drawStyledLineRuns,
  } = renderer.text;

  function drawTableItem(ctx, table, textLines = null, charCache = new Map()) {
    const rows = table.rows || [];
    if (rows.length === 0) return;

    const titleH = table.tableNameEnabled && table.tableName
      ? Math.max(0, Number(table.tableNameHeight || 28))
      : 0;
    const colCount = Math.max(...rows.map((r) => r.length), 1);
    const totalW = table.width || 640;
    const colWidths = table.columnWidths?.length === colCount
      ? table.columnWidths
      : Array(colCount).fill(totalW / colCount);
    const bodyHeight = table.height ? Math.max(0, table.height - titleH) : 0;
    const defaultRowH = bodyHeight ? bodyHeight / rows.length : 36;
    const rowHeights = table.rowHeights?.length === rows.length
      ? table.rowHeights
      : Array(rows.length).fill(defaultRowH);
    const totalH = table.height ||
      (titleH + rowHeights.reduce((s, h) => s + (Number(h) || defaultRowH), 0));

    withBoxFrame(
      ctx,
      {
        x: table.x,
        y: table.y,
        width: totalW,
        height: totalH,
        angle: table.angle,
        ownOpacity: 1,
        inheritedOpacity: table.inheritedOpacity,
      },
      ({ lineTransform }) => {
        const fontSize = table.fontSize || 24;

        if (titleH > 0) {
          const titleStyle = table.tableNameShapeStyle || {};
          if (titleStyle.fillGradient || titleStyle.fillColor) {
            ctx.fillStyle = buildCanvasFillStyle(ctx, titleStyle, table.x, table.y, totalW, titleH);
            ctx.fillRect(table.x, table.y, totalW, titleH);
          }
          if (
            table.tableNameBorderEnabled === true ||
            (table.tableNameBorderEnabled !== false && Number(titleStyle.strokeWidth) > 0 &&
              Boolean(titleStyle.strokeColor))
          ) {
            ctx.strokeStyle = titleStyle.strokeColor || table.borderColor || "#334155";
            ctx.lineWidth = Number(titleStyle.strokeWidth || 1.5);
            ctx.strokeRect(table.x, table.y, totalW, titleH);
          }
          const tStyle = table.tableNameTextStyle || {};
          const tFs = Number(tStyle.fontSize || 18);
          const tAlign = tStyle.align || "center";
          const tPadX = 8;
          const tContentW = Math.max(20, totalW - tPadX * 2);
          const titlePara = {
            align: tAlign,
            lineHeight: 1.2,
            fontSize: tFs,
            runs: [{
              text: String(table.tableName),
              fontSize: tFs,
              fontName: tStyle.fontName || null,
              color: tStyle.color || tStyle.tsdFillColor || "#0f172a",
              bold: typeof tStyle.bold === "boolean" ? tStyle.bold : true,
              italic: Boolean(tStyle.italic),
              underline: Boolean(tStyle.underline),
              strikethru: Boolean(tStyle.strikethru || tStyle.strikethrough),
            }],
          };
          const titleLines = wrapStyledParagraph(ctx, titlePara, tContentW, tFs, charCache);
          if (titleLines.length > 0) {
            const laidOutTitle = [];
            let ty = 0;
            for (const line of titleLines) {
              const metrics = resolveLineSpacingMetrics(ctx, titlePara, line, tFs);
              laidOutTitle.push({ ...line, ...metrics, yOffset: ty });
              ty += metrics.lineHeightPx;
            }
            const firstT = laidOutTitle[0];
            const lastT = laidOutTitle[laidOutTitle.length - 1];
            const inkTop = firstT.extraAboveBaseline;
            const inkBot = lastT.yOffset + lastT.extraAboveBaseline + lastT.lineAscent +
              lastT.lineDescent;
            const titleStartY = table.y + Math.max(0, (titleH - (inkBot - inkTop)) / 2) - inkTop;
            ctx.save();
            ctx.beginPath();
            ctx.rect(table.x, table.y, totalW, titleH);
            ctx.clip();
            ctx.textAlign = "left";
            ctx.textBaseline = "alphabetic";
            for (const line of laidOutTitle) {
              let lineX = table.x + tPadX;
              if (tAlign === "center") lineX = table.x + tPadX + (tContentW - line.width) / 2;
              else if (tAlign === "right") lineX = table.x + tPadX + tContentW - line.width;
              const baselineY = titleStartY + line.yOffset + line.lineAscent +
                line.extraAboveBaseline;
              drawStyledLineRuns(ctx, line, lineX, baselineY, textLines, charCache, lineTransform);
            }
            ctx.restore();
          }
        }

        const mergeHeadMap = new Map();
        const coveredCells = new Set();
        for (const m of table.merges || []) {
          const r0 = Number(m?.row);
          const c0 = Number(m?.col);
          const rSpan = Math.max(1, Number(m?.rowSpan) || 1);
          const cSpan = Math.max(1, Number(m?.colSpan) || 1);
          if (r0 >= 0 && c0 >= 0 && r0 < rows.length && c0 < colCount) {
            mergeHeadMap.set(`${r0},${c0}`, { rowSpan: rSpan, colSpan: cSpan });
            for (let rr = r0; rr < Math.min(rows.length, r0 + rSpan); rr++) {
              for (let cc = c0; cc < Math.min(colCount, c0 + cSpan); cc++) {
                if (rr !== r0 || cc !== c0) coveredCells.add(`${rr},${cc}`);
              }
            }
          }
        }

        let curY = table.y + titleH;
        for (let r = 0; r < rows.length; r++) {
          const rh = rowHeights[r] || defaultRowH;
          let curX = table.x;
          for (let c = 0; c < colCount; c++) {
            const cw = colWidths[c] || totalW / colCount;
            const cellKey = `${r},${c}`;
            if (coveredCells.has(cellKey)) {
              curX += cw;
              continue;
            }
            const merge = mergeHeadMap.get(cellKey);
            let drawW = cw;
            let drawH = rh;
            if (merge) {
              drawW = 0;
              for (let cc = c; cc < Math.min(colCount, c + merge.colSpan); cc++) {
                drawW += colWidths[cc] || totalW / colCount;
              }
              drawH = 0;
              for (let rr = r; rr < Math.min(rows.length, r + merge.rowSpan); rr++) {
                drawH += rowHeights[rr] || defaultRowH;
              }
            }

            const rawCell = rows[r]?.[c];
            const cellObj = typeof rawCell === "object" && rawCell !== null ? rawCell : null;
            const customSt = table.cellStyles?.[r]?.[c] || null;
            const isHeader = r < (table.headerRows || 0) || c < (table.headerColumns || 0);
            const alternating = table.alternatingRows !== false;
            const bodyRowIndex = r - (table.headerRows || 0);
            const isZebra = alternating && !isHeader && bodyRowIndex >= 0 && bodyRowIndex % 2 === 1;

            const hasExplicitFill = Boolean(
              customSt?.fillGradient || cellObj?.fillColor || customSt?.fillColor,
            );
            // bodyCellStyle が空 cellFill ({}) を持つ場合でも、交互行有効時は奇数本文行に bandedFillColor を適用する
            const skipZebraFallback = customSt?.cellTransparentFill === true ||
              (customSt?.transparentFill === true && !isZebra);
            if (hasExplicitFill || !skipZebraFallback) {
              const gradFill = customSt?.fillGradient
                ? buildCanvasFillStyle(ctx, customSt, curX, curY, drawW, drawH)
                : null;
              const cellFill = gradFill || cellObj?.fillColor || customSt?.fillColor ||
                (isHeader ? "#e2e8f0" : isZebra ? table.bandedFillColor || "#e5e7eb" : "#ffffff");
              ctx.fillStyle = cellFill;
              ctx.fillRect(curX, curY, drawW, drawH);
            }

            // 4辺別枠線: borders がオブジェクト (空オブジェクト {} を含む) の場合は辺ごとの設定のみを描き、
            // null/undefined (罫線スタイル未設定) のときのみ既定の strokeRect へフォールバックする
            const cellBorders = cellObj?.borders ?? customSt?.borders ?? null;
            if (cellBorders && typeof cellBorders === "object") {
              const edges = [
                ["top", curX, curY, curX + drawW, curY],
                ["right", curX + drawW, curY, curX + drawW, curY + drawH],
                ["bottom", curX, curY + drawH, curX + drawW, curY + drawH],
                ["left", curX, curY, curX, curY + drawH],
              ];
              for (const [side, x1, y1, x2, y2] of edges) {
                const b = cellBorders[side];
                if (!b || !(Number(b.width) > 0)) continue;
                ctx.strokeStyle = b.color || "#334155";
                ctx.lineWidth = Number(b.width);
                if (Array.isArray(b.dashPattern) && b.dashPattern.length > 0) {
                  ctx.setLineDash(b.dashPattern.map(Number));
                } else {
                  ctx.setLineDash([]);
                }
                ctx.beginPath();
                ctx.moveTo(x1, y1);
                ctx.lineTo(x2, y2);
                ctx.stroke();
              }
              ctx.setLineDash([]);
            } else {
              ctx.strokeStyle = customSt?.borderColor || table.borderColor || "#334155";
              ctx.lineWidth = 1.5;
              ctx.strokeRect(curX, curY, drawW, drawH);
            }

            const rich = table.richCells?.[r]?.[c] || null;
            const cellFs = Number(cellObj?.fontSize || customSt?.fontSize) || fontSize;
            const cellAlign = cellObj?.align || customSt?.align || "center";
            const vAlign = cellObj?.verticalAlign || customSt?.verticalAlign || "middle";
            let paragraphs;
            if (rich?.paragraphs?.length) {
              paragraphs = rich.paragraphs.map((p) => ({ ...p, align: p.align || cellAlign }));
            } else {
              const cellText = String(cellObj ? cellObj.text || "" : rawCell || "")
                .replace(/\uFFFC/g, "");
              if (!cellText.trim()) {
                paragraphs = [];
              } else {
                paragraphs = cellText.split(/\r\n|\r|\n/).map((lineText) => ({
                  align: cellAlign,
                  lineHeight: 1.2,
                  fontSize: cellFs,
                  tabs: customSt?.tabs || null,
                  defaultTabStops: Number(customSt?.defaultTabStops || 0),
                  decimalTab: customSt?.decimalTab || null,
                  runs: [{
                    text: lineText,
                    fontSize: cellFs,
                    fontName: cellObj?.fontName || customSt?.fontName || null,
                    color: cellObj?.color || customSt?.color || "#0f172a",
                    bold: cellObj?.bold ?? customSt?.bold ?? isHeader,
                    italic: cellObj?.italic ?? customSt?.italic,
                    underline: Boolean(cellObj?.underline ?? customSt?.underline),
                    strikethru: Boolean(
                      cellObj?.strikethrough ?? cellObj?.strikethru ?? customSt?.strikethrough,
                    ),
                    backgroundColor: cellObj?.highlightColor || cellObj?.backgroundColor || null,
                  }],
                }));
              }
            }

            if (paragraphs.length > 0) {
              const padLeft = Number.isFinite(customSt?.padding?.left)
                ? Number(customSt.padding.left)
                : 8;
              const padRight = Number.isFinite(customSt?.padding?.right)
                ? Number(customSt.padding.right)
                : 8;
              const padTop = Number.isFinite(customSt?.padding?.top)
                ? Number(customSt.padding.top)
                : 6;
              const padBottom = Number.isFinite(customSt?.padding?.bottom)
                ? Number(customSt.padding.bottom)
                : 6;
              const contentW = Math.max(20, drawW - padLeft - padRight);
              const contentH = Math.max(0, drawH - padTop - padBottom);
              const noWrap = customSt?.textWrap === false || cellObj?.textWrap === false;
              const wrapW = noWrap ? Number.POSITIVE_INFINITY : contentW;

              const laidOut = [];
              let yOff = 0;
              for (const para of paragraphs) {
                const lines = wrapStyledParagraph(ctx, para, wrapW, cellFs, charCache);
                for (const line of lines) {
                  const metrics = resolveLineSpacingMetrics(ctx, para, line, cellFs);
                  laidOut.push({
                    ...line,
                    ...metrics,
                    yOffset: yOff,
                    align: para.align || cellAlign,
                  });
                  yOff += metrics.lineHeightPx;
                }
              }
              const firstLine = laidOut[0];
              const lastLine = laidOut[laidOut.length - 1];
              const inkTopOffset = firstLine.extraAboveBaseline;
              const inkBottom = lastLine.yOffset + lastLine.extraAboveBaseline +
                lastLine.lineAscent + lastLine.lineDescent;
              const inkHeight = Math.max(0, inkBottom - inkTopOffset);
              let startY = curY + padTop;
              if (vAlign === "middle") {
                startY = curY + padTop + Math.max(0, (contentH - inkHeight) / 2) - inkTopOffset;
              } else if (vAlign === "bottom") {
                startY = curY + padTop + Math.max(0, contentH - inkBottom);
              }
              const contentLeft = curX + padLeft;

              ctx.save();
              ctx.beginPath();
              ctx.rect(curX, curY, drawW, drawH);
              ctx.clip();
              ctx.textAlign = "left";
              ctx.textBaseline = "alphabetic";
              for (const line of laidOut) {
                const lineAlign = line.align || cellAlign;
                let lineX = contentLeft;
                if (lineAlign === "center") {
                  lineX = contentLeft + (contentW - line.width) / 2;
                } else if (lineAlign === "right") {
                  lineX = contentLeft + contentW - line.width;
                }
                const baselineY = startY + line.yOffset + line.lineAscent + line.extraAboveBaseline;
                drawStyledLineRuns(
                  ctx,
                  line,
                  lineX,
                  baselineY,
                  textLines,
                  charCache,
                  lineTransform,
                );
              }
              ctx.restore();
            }
            curX += cw;
          }
          curY += rh;
        }
      },
    );
  }

  renderer.table = {
    drawTableItem,
  };
})();
