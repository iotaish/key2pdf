// src/renderer/chart_renderer.js — TSCH グラフ (棒/積上棒/折れ線/面/円/ドーナツ・背景・凡例・軸) 描画

(() => {
  const root = globalThis.Key2Pdf ?? (globalThis.Key2Pdf = {});
  const renderer = root._renderer ?? (root._renderer = {});
  const { withBoxFrame, buildCanvasFillStyle, strokeRectWithStyle } = renderer.box;
  const { SANS_FONT_STACK } = renderer.text;

  function drawChartItem(ctx, obj) {
    const chart = obj.chart;
    if (!chart?.series?.length || !chart.categories?.length) return;

    withBoxFrame(
      ctx,
      {
        x: obj.x,
        y: obj.y,
        width: obj.width,
        height: obj.height,
        angle: obj.angle,
        ownOpacity: 1,
        inheritedOpacity: obj.inheritedOpacity,
      },
      ({ opacity: chartOpacity }) => {
        const colors = ["#0b9fe8", "#58d52f", "#f5a623", "#9b59b6", "#ef4444", "#14b8a6"];
        const seriesColor = (idx) => chart.series[idx]?.color || colors[idx % colors.length];

        // チャート背景・枠線 (5010 ChartStyleArchive由来)
        if (chart.backgroundFill) {
          const bgFill = buildCanvasFillStyle(
            ctx,
            chart.backgroundFill,
            obj.x,
            obj.y,
            obj.width,
            obj.height,
          );
          if (bgFill) {
            ctx.fillStyle = bgFill;
            ctx.fillRect(obj.x, obj.y, obj.width, obj.height);
          }
        }
        if (chart.borderStroke && Number(chart.borderStroke.width) > 0) {
          strokeRectWithStyle(
            ctx,
            obj.x,
            obj.y,
            obj.width,
            obj.height,
            chart.borderStroke,
            Number(chart.borderStroke.width),
            chart.borderStroke.color || "#000000",
          );
        }

        const showTitle = typeof chart.title === "string" && chart.title !== "" &&
          chart.showTitle !== false;
        const legendSeries = chart.showLegend !== false
          ? chart.series
            .map((s, i) => ({ name: s?.name, color: seriesColor(i) }))
            .filter((s) => s.name)
          : [];
        const legendPosition = chart.legendPosition || "right";
        const showValueLabels = chart.showValueLabels === true;
        const fmtNum = (v) => String(Math.round(Number(v || 0) * 100) / 100);

        const drawTitle = () => {
          if (!showTitle) return;
          const titleFs = Math.max(10, Math.min(20, Math.round(obj.height * 0.07)));
          ctx.fillStyle = chart.titleColor || "#0f172a";
          ctx.font = `600 ${titleFs}px ${SANS_FONT_STACK}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          ctx.fillText(chart.title, obj.x + obj.width / 2, obj.y + 4, Math.max(8, obj.width - 8));
        };

        const drawLegend = () => {
          if (legendSeries.length === 0) return;
          const swatch = 10;
          const lineH = Math.max(14, Math.min(18, Math.round(obj.height * 0.06)));
          const totalH = legendSeries.length * lineH;
          const lf = chart.legendFrame;
          const hasExplicitFrame = lf &&
            [lf.x, lf.y, lf.width, lf.height].every(Number.isFinite) &&
            lf.width > 0 && lf.height > 0;
          let legendW = Math.min(120, Math.max(56, Math.round(obj.width * 0.24)));
          let lx;
          let ly;
          let boxH = totalH;
          if (hasExplicitFrame) {
            lx = obj.x + lf.x;
            ly = obj.y + lf.y;
            legendW = Math.max(40, lf.width);
            boxH = Math.max(totalH, lf.height);
          } else if (legendPosition === "bottom") {
            lx = obj.x + 8;
            ly = obj.y + obj.height - totalH - 4;
          } else if (legendPosition === "left") {
            lx = obj.x + 6;
            ly = obj.y + (obj.height - totalH) / 2;
          } else if (legendPosition === "top") {
            lx = obj.x + 8;
            ly = obj.y + (showTitle ? 20 : 4);
          } else {
            lx = obj.x + obj.width - legendW;
            ly = obj.y + (obj.height - totalH) / 2;
          }

          if (chart.legendFill) {
            const lfStyle = buildCanvasFillStyle(ctx, chart.legendFill, lx, ly, legendW, boxH);
            if (lfStyle) {
              ctx.fillStyle = lfStyle;
              ctx.fillRect(lx, ly, legendW, boxH);
            }
          }
          if (chart.legendStroke && Number(chart.legendStroke.width) > 0) {
            strokeRectWithStyle(
              ctx,
              lx,
              ly,
              legendW,
              boxH,
              chart.legendStroke,
              Number(chart.legendStroke.width),
              chart.legendStroke.color || "#000000",
            );
          }

          ctx.font = `${Math.max(9, lineH - 4)}px ${SANS_FONT_STACK}`;
          ctx.textBaseline = "middle";
          ctx.textAlign = "left";
          legendSeries.forEach((item, i) => {
            const y = ly + i * lineH;
            ctx.fillStyle = item.color;
            ctx.fillRect(lx + 4, y + (lineH - swatch) / 2, swatch, swatch);
            ctx.fillStyle = "#0f172a";
            ctx.fillText(
              String(item.name),
              lx + 4 + swatch + 4,
              y + lineH / 2,
              Math.max(8, legendW - swatch - 12),
            );
          });
        };

        const drawValueLabel = (text, x, y) => {
          const labelFs = Math.max(8, Math.min(12, Math.round(obj.height * 0.045)));
          ctx.fillStyle = "#0f172a";
          ctx.font = `${labelFs}px ${SANS_FONT_STACK}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "bottom";
          ctx.fillText(text, x, y - 2);
        };

        if (chart.type === "pie" || chart.type === "donut") {
          const vals = (chart.series[0]?.values || []).map((v) => Math.max(0, Number(v) || 0));
          const total = vals.reduce((s, v) => s + v, 0);
          if (total > 0) {
            const cx = obj.x + obj.width / 2;
            const cy = obj.y + obj.height / 2;
            const r = Math.max(10, Math.min(obj.width, obj.height) * 0.44);
            let startAngle = Number.isFinite(chart.pieStartAngle)
              ? (-chart.pieStartAngle * Math.PI) / 180 - Math.PI / 2
              : -Math.PI / 2;
            vals.forEach((v, idx) => {
              const sweep = (v / total) * Math.PI * 2;
              const endAngle = startAngle + sweep;
              ctx.beginPath();
              ctx.moveTo(cx, cy);
              if (typeof ctx.arc === "function") {
                ctx.arc(cx, cy, r, startAngle, endAngle);
              } else {
                for (let step = 0; step <= 16; step++) {
                  const a = startAngle + (sweep * step) / 16;
                  ctx.lineTo(cx + r * Math.cos(a), cy + r * Math.sin(a));
                }
              }
              ctx.closePath();
              ctx.fillStyle = seriesColor(idx);
              ctx.fill();
              if (showValueLabels) {
                const midAngle = (startAngle + endAngle) / 2;
                drawValueLabel(
                  fmtNum(v),
                  cx + r * 0.65 * Math.cos(midAngle),
                  cy + r * 0.65 * Math.sin(midAngle),
                );
              }
              startAngle = endAngle;
            });
            if (chart.type === "donut") {
              const innerR = r * 0.52;
              ctx.beginPath();
              if (typeof ctx.arc === "function") {
                ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
              } else {
                for (let step = 0; step <= 24; step++) {
                  const a = (Math.PI * 2 * step) / 24;
                  if (step === 0) ctx.moveTo(cx + innerR, cy);
                  else ctx.lineTo(cx + innerR * Math.cos(a), cy + innerR * Math.sin(a));
                }
              }
              ctx.closePath();
              ctx.fillStyle = "#ffffff";
              ctx.fill();
            }
          }
          drawTitle();
          drawLegend();
          return;
        }

        const values = chart.series.flatMap((s) => s.values).filter(Number.isFinite);
        const stackedTotals = chart.type === "stackedBar"
          ? chart.categories.map((_c, cIdx) =>
            chart.series.reduce((sum, s) => sum + Math.max(0, Number(s.values[cIdx] || 0)), 0)
          )
          : [];
        const rawMax = Math.max(...values, ...stackedTotals, 0);
        const axisMin = Number.isFinite(chart.valueAxisMin) ? Number(chart.valueAxisMin) : 0;
        let maxVal = Number.isFinite(chart.valueAxisMax) ? Number(chart.valueAxisMax) : 0;
        if (!(maxVal > axisMin)) maxVal = Math.max(25, Math.ceil(rawMax / 25) * 25);
        const axisRange = maxVal - axisMin;
        const yOf = (val) =>
          obj.y + obj.height -
          Math.max(
            0,
            Math.min(obj.height, ((Number(val || 0) - axisMin) / axisRange) * obj.height),
          );

        const groupW = obj.width / chart.categories.length;
        const usableW = groupW * 0.8;
        const barW = usableW / chart.series.length;

        if (chart.showCategoryAxis !== false) {
          ctx.strokeStyle = "#334155";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(obj.x, obj.y + obj.height);
          ctx.lineTo(obj.x + obj.width, obj.y + obj.height);
          ctx.stroke();

          if (chart.showCategoryAxisLabels !== false) {
            const catFs = Math.max(8, Math.min(12, Math.round(obj.height * 0.045)));
            ctx.font = `${catFs}px ${SANS_FONT_STACK}`;
            ctx.fillStyle = "#475569";
            ctx.textAlign = "center";
            ctx.textBaseline = "top";
            chart.categories.forEach((cat, cIdx) => {
              if (cat == null || cat === "") return;
              ctx.fillText(
                String(cat),
                obj.x + cIdx * groupW + groupW / 2,
                obj.y + obj.height + 4,
                Math.max(8, groupW - 4),
              );
            });
          }
        }

        if (chart.showValueAxis !== false) {
          ctx.strokeStyle = "#94a3b8";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(obj.x, obj.y);
          ctx.lineTo(obj.x, obj.y + obj.height);
          ctx.stroke();
          const tickCount = 4;
          const axisLabelFs = Math.max(8, Math.min(12, Math.round(obj.height * 0.045)));
          ctx.font = `${axisLabelFs}px ${SANS_FONT_STACK}`;
          ctx.textAlign = "right";
          ctx.textBaseline = "middle";
          for (let i = 0; i <= tickCount; i++) {
            const tv = axisMin + (axisRange * i) / tickCount;
            const ty = yOf(tv);
            if (chart.showValueMajorGridlines === true && i > 0) {
              ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
              ctx.beginPath();
              ctx.moveTo(obj.x, ty);
              ctx.lineTo(obj.x + obj.width, ty);
              ctx.stroke();
            }
            ctx.strokeStyle = "#94a3b8";
            ctx.beginPath();
            ctx.moveTo(obj.x - 4, ty);
            ctx.lineTo(obj.x, ty);
            ctx.stroke();
            if (chart.showValueAxisLabels !== false) {
              ctx.fillStyle = "#475569";
              ctx.fillText(fmtNum(tv), obj.x - 6, ty);
            }
          }
        }

        if (chart.type === "bar") {
          chart.categories.forEach((_c, cIdx) => {
            chart.series.forEach((series, sIdx) => {
              const val = Number(series.values[cIdx] || 0);
              const bh = Math.max(
                0,
                Math.min(obj.height, ((val - axisMin) / axisRange) * obj.height),
              );
              const bx = obj.x + cIdx * groupW + (groupW - usableW) / 2 + sIdx * barW;
              ctx.fillStyle = seriesColor(sIdx);
              ctx.fillRect(bx, obj.y + obj.height - bh, Math.max(2, barW - 2), bh);
              if (showValueLabels) drawValueLabel(fmtNum(val), bx + barW / 2, yOf(val));
            });
          });
        } else if (chart.type === "stackedBar") {
          chart.categories.forEach((_c, cIdx) => {
            let cum = 0;
            const bx = obj.x + cIdx * groupW + (groupW - usableW) / 2;
            chart.series.forEach((series, sIdx) => {
              const val = Math.max(0, Number(series.values[cIdx] || 0));
              const nextCum = cum + val;
              const yBottom = yOf(Math.max(axisMin, cum));
              const yTop = yOf(Math.max(axisMin, nextCum));
              const bh = Math.max(0, yBottom - yTop);
              ctx.fillStyle = seriesColor(sIdx);
              ctx.fillRect(bx, yTop, Math.max(4, usableW), bh);
              if (showValueLabels) drawValueLabel(fmtNum(val), bx + usableW / 2, yTop);
              cum = nextCum;
            });
          });
        } else if (chart.type === "area") {
          chart.series.forEach((series, sIdx) => {
            const baseCol = seriesColor(sIdx);
            ctx.fillStyle = baseCol;
            ctx.globalAlpha = 0.35 * chartOpacity;
            ctx.beginPath();
            const firstX = obj.x + groupW / 2;
            const lastX = obj.x + (series.values.length - 1) * groupW + groupW / 2;
            ctx.moveTo(firstX, obj.y + obj.height);
            series.values.forEach((val, idx) => {
              const px = obj.x + idx * groupW + groupW / 2;
              ctx.lineTo(px, yOf(val));
            });
            ctx.lineTo(lastX, obj.y + obj.height);
            ctx.closePath();
            ctx.fill();
            ctx.globalAlpha = chartOpacity;
            ctx.strokeStyle = baseCol;
            ctx.lineWidth = 3;
            ctx.beginPath();
            series.values.forEach((val, idx) => {
              const px = obj.x + idx * groupW + groupW / 2;
              const py = yOf(val);
              if (idx === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
              if (showValueLabels) drawValueLabel(fmtNum(val), px, py);
            });
            ctx.stroke();
          });
        } else {
          chart.series.forEach((series, sIdx) => {
            ctx.strokeStyle = seriesColor(sIdx);
            ctx.lineWidth = 3;
            ctx.beginPath();
            series.values.forEach((val, idx) => {
              const px = obj.x + idx * groupW + groupW / 2;
              const py = yOf(val);
              if (idx === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
              if (showValueLabels) drawValueLabel(fmtNum(val), px, py);
            });
            ctx.stroke();
          });
        }
        drawTitle();
        drawLegend();
      },
    );
  }

  renderer.chart = {
    drawChartItem,
  };
})();
