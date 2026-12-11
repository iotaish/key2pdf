// src/renderer/shape_renderer.js — 図形・矢尻・マスク・接続線の描画

(() => {
  const root = globalThis.Key2Pdf ?? (globalThis.Key2Pdf = {});
  const renderer = root._renderer ?? (root._renderer = {});
  const { toCanvasRadians, computePathBounds } = root._shared.geometry;
  const {
    withBoxFrame,
    applyCanvasShadow,
    clearCanvasShadow,
    drawBoxShadowUnderlay,
    hasActiveSmartStroke,
    drawSmartStrokeBrush,
    drawSmartStrokeFilledRegion,
    resolveStrokeDash,
    applyStrokeStyle,
    clearStrokeDash,
    buildCanvasFillStyle,
    drawBitmapWithTechnique,
    drawBoxReflection,
  } = renderer.box;

  function resolveLineEndGeometry(lineEnd, strokeWidth) {
    if (!lineEnd) return null;
    const rawBounds = computePathBounds(lineEnd.elements, 2);
    const bounds = rawBounds && (rawBounds.width > 1e-4 || rawBounds.height > 1e-4)
      ? rawBounds
      : null;
    if (bounds) {
      const maxDim = Math.max(bounds.width, bounds.height, 1);
      const strokeW = Number(strokeWidth) > 0 ? Number(strokeWidth) : 3;
      const targetSpan = Math.max(11, strokeW * 3.6);
      const scale = targetSpan / maxDim;
      const anchorX = Number.isFinite(Number(lineEnd.endPoint?.x))
        ? Number(lineEnd.endPoint.x)
        : bounds.minX + bounds.width / 2;
      const tipY = bounds.maxY;
      const endY = Number.isFinite(Number(lineEnd.endPoint?.y))
        ? Number(lineEnd.endPoint.y)
        : bounds.minY;
      const isFilled = lineEnd.isFilled !== false;
      const rawSetback = Math.max(0, (tipY - endY) * scale);
      const seamOverlap = isFilled && rawSetback > 1 ? Math.min(0.5, rawSetback * 0.1) : 0;
      return {
        hasPath: true,
        elements: lineEnd.elements,
        scale,
        anchorX,
        tipY,
        setback: Math.max(0, rawSetback - seamOverlap),
      };
    }

    const size = Math.max(13, (Number(strokeWidth) || 3) * 4.2);
    return {
      hasPath: false,
      size,
      halfWidth: size * 0.42,
      setback: lineEnd.isFilled !== false ? size * 0.75 : 0,
    };
  }

  function getArrowShaftSetback(lineEnd, strokeWidth) {
    return resolveLineEndGeometry(lineEnd, strokeWidth)?.setback || 0;
  }

  function trimPolylineEnds(points, tailTrim, headTrim) {
    if (points.length < 2 || (tailTrim <= 0 && headTrim <= 0)) return points;
    let totalLen = 0;
    for (let i = 1; i < points.length; i++) {
      totalLen += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    }
    if (totalLen <= 1e-6) return points;
    const sum = tailTrim + headTrim;
    const scale = sum >= totalLen ? (totalLen * 0.9) / sum : 1;
    const startDist = tailTrim * scale;
    const endDist = totalLen - headTrim * scale;
    if (endDist <= startDist) return [];

    const out = [];
    let acc = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const segLen = Math.hypot(b.x - a.x, b.y - a.y);
      const nextAcc = acc + segLen;
      if (segLen > 1e-6) {
        if (out.length === 0 && nextAcc >= startDist) {
          const t = Math.max(0, Math.min(1, (startDist - acc) / segLen));
          out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
        }
        if (nextAcc >= endDist) {
          const t = Math.max(0, Math.min(1, (endDist - acc) / segLen));
          out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
          break;
        }
        if (out.length > 0 && nextAcc > startDist) {
          out.push(b);
        }
      }
      acc = nextAcc;
    }
    return out;
  }

  function samplePathElementsPolylines(elements, mapPoint) {
    if (!Array.isArray(elements) || elements.length === 0) return [];
    const polylines = [];
    let current = [];
    let curPt = mapPoint({ x: 0, y: 0 });
    const pushCurrent = () => {
      if (current.length >= 2) polylines.push(current);
      current = [];
    };
    for (const el of elements) {
      const pts = el.points || [];
      const t = Number(el.type);
      if (t === 1 && pts[0]) {
        pushCurrent();
        curPt = mapPoint(pts[0]);
        current = [curPt];
      } else if (t === 2 && pts[0]) {
        curPt = mapPoint(pts[0]);
        if (current.length === 0) current = [curPt];
        else current.push(curPt);
      } else if (t === 3 && pts.length >= 2) {
        const p0 = curPt;
        const c = mapPoint(pts[0]);
        const p1 = mapPoint(pts[1]);
        if (current.length === 0) current = [p0];
        for (let i = 1; i <= 12; i++) {
          const u = i / 12;
          const omu = 1 - u;
          current.push({
            x: omu * omu * p0.x + 2 * omu * u * c.x + u * u * p1.x,
            y: omu * omu * p0.y + 2 * omu * u * c.y + u * u * p1.y,
          });
        }
        curPt = p1;
      } else if (t === 4 && pts.length >= 3) {
        const p0 = curPt;
        const p1 = mapPoint(pts[0]);
        const p2 = mapPoint(pts[1]);
        const p3 = mapPoint(pts[2]);
        if (current.length === 0) current = [p0];
        for (let i = 1; i <= 16; i++) {
          const u = i / 16;
          const omu = 1 - u;
          current.push({
            x: omu ** 3 * p0.x + 3 * omu ** 2 * u * p1.x + 3 * omu * u ** 2 * p2.x +
              u ** 3 * p3.x,
            y: omu ** 3 * p0.y + 3 * omu ** 2 * u * p1.y + 3 * omu * u ** 2 * p2.y +
              u ** 3 * p3.y,
          });
        }
        curPt = p3;
      } else if (t === 5 && current.length > 0) {
        current.push(current[0]);
        curPt = current[0];
        pushCurrent();
      }
    }
    pushCurrent();
    return polylines;
  }

  function sampleArrowHeadPolylines(geom) {
    if (geom.hasPath) {
      const { elements, scale, anchorX, tipY: pathTipY } = geom;
      return samplePathElementsPolylines(elements, (pt) => ({
        x: (Number(pt?.y || 0) - pathTipY) * scale,
        y: (Number(pt?.x || 0) - anchorX) * scale,
      }));
    }
    return [[
      { x: 0, y: 0 },
      { x: -geom.size, y: -geom.halfWidth },
      { x: -geom.size, y: geom.halfWidth },
      { x: 0, y: 0 },
    ]];
  }

  function strokePathWithStyle(ctx, getPolylinesFn, style, strokeColor) {
    if (hasActiveSmartStroke(style)) {
      const prevAlpha = Number.isFinite(Number(ctx.globalAlpha)) ? Number(ctx.globalAlpha) : 1;
      ctx.save();
      ctx.globalAlpha = prevAlpha * 0.2;
      ctx.stroke();
      ctx.restore();
      ctx.globalAlpha = prevAlpha;
      clearStrokeDash(ctx);
      drawSmartStrokeBrush(ctx, getPolylinesFn(), style, strokeColor);
    } else {
      ctx.stroke();
      clearStrokeDash(ctx);
    }
  }

  function drawArrowHead(
    ctx,
    tipX,
    tipY,
    dirAngleRad,
    lineEnd,
    strokeColor,
    strokeWidth,
    style = null,
  ) {
    const geom = resolveLineEndGeometry(lineEnd, strokeWidth);
    if (!geom) return;
    ctx.save();
    ctx.translate(tipX, tipY);
    ctx.rotate(dirAngleRad);
    ctx.beginPath();
    if (geom.hasPath) {
      const { elements, scale, anchorX, tipY: pathTipY } = geom;
      const mapPt = (pt) => ({
        x: (Number(pt?.y || 0) - pathTipY) * scale,
        y: (Number(pt?.x || 0) - anchorX) * scale,
      });
      let hasStarted = false;
      for (const el of elements) {
        const t = Number(el.type);
        const pts = el.points || [];
        if (t === 1 && pts[0]) {
          const p = mapPt(pts[0]);
          ctx.moveTo(p.x, p.y);
          hasStarted = true;
        } else if (t === 2 && pts[0]) {
          const p = mapPt(pts[0]);
          if (!hasStarted) {
            ctx.moveTo(p.x, p.y);
            hasStarted = true;
          } else {
            ctx.lineTo(p.x, p.y);
          }
        } else if (t === 3 && pts.length >= 2 && typeof ctx.quadraticCurveTo === "function") {
          const p1 = mapPt(pts[0]);
          const p2 = mapPt(pts[1]);
          ctx.quadraticCurveTo(p1.x, p1.y, p2.x, p2.y);
          hasStarted = true;
        } else if (t === 4 && pts.length >= 3 && typeof ctx.bezierCurveTo === "function") {
          const p1 = mapPt(pts[0]);
          const p2 = mapPt(pts[1]);
          const p3 = mapPt(pts[2]);
          ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
          hasStarted = true;
        } else if (t === 5) {
          ctx.closePath();
        }
      }
    } else {
      ctx.moveTo(0, 0);
      ctx.lineTo(-geom.size, -geom.halfWidth);
      ctx.lineTo(-geom.size, geom.halfWidth);
      ctx.closePath();
    }
    const color = strokeColor || "#000000";
    if (lineEnd.isFilled !== false) {
      if (hasActiveSmartStroke(style)) {
        drawSmartStrokeFilledRegion(ctx, sampleArrowHeadPolylines(geom), style, color);
      } else {
        ctx.fillStyle = color;
        ctx.fill();
      }
    } else {
      const effWidth = Math.max(1.5, Number(strokeWidth) || 2);
      const effStyle = style ? { ...style, strokeWidth: effWidth } : null;
      ctx.strokeStyle = color;
      ctx.lineWidth = effWidth;
      ctx.lineJoin = lineEnd.lineJoin === 1
        ? "round"
        : lineEnd.lineJoin === 2
        ? "bevel"
        : (style?.strokeJoin || "miter");
      ctx.lineCap = style?.strokeCap || "round";
      if (Number.isFinite(style?.miterLimit)) ctx.miterLimit = style.miterLimit;
      if (hasActiveSmartStroke(effStyle)) {
        const dash = resolveStrokeDash(effStyle);
        if (dash) {
          ctx.setLineDash(dash);
          if (Number.isFinite(effStyle.dashOffset) && effStyle.dashOffset !== 0) {
            ctx.lineDashOffset = Number(effStyle.dashOffset);
          }
        }
        strokePathWithStyle(ctx, () => sampleArrowHeadPolylines(geom), effStyle, color);
      } else {
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function isPointInsideBox(px, py, box, margin = 1.5) {
    if (!box) return false;
    return (
      px >= box.x - margin &&
      px <= box.x + box.width + margin &&
      py >= box.y - margin &&
      py <= box.y + box.height + margin
    );
  }

  function getBoxCenter(box) {
    return box
      ? {
        x: Number(box.x || 0) + Number(box.width || 0) / 2,
        y: Number(box.y || 0) + Number(box.height || 0) / 2,
      }
      : null;
  }

  function recalibrateMovedHandle(p0Old, p1Old, p2Old, p0New, p2New) {
    const v1x = p2Old.x - p0Old.x;
    const v1y = p2Old.y - p0Old.y;
    const L1 = Math.hypot(v1x, v1y);
    const v2x = p2New.x - p0New.x;
    const v2y = p2New.y - p0New.y;
    const L2 = Math.hypot(v2x, v2y);
    if (L1 < 1e-3 || L2 < 1e-3) return p1Old;

    const u1x = v1x / L1;
    const u1y = v1y / L1;
    const n1x = -u1y;
    const n1y = u1x;
    const m1x = (p0Old.x + p2Old.x) / 2;
    const m1y = (p0Old.y + p2Old.y) / 2;
    const dx = p1Old.x - m1x;
    const dy = p1Old.y - m1y;
    const along = dx * u1x + dy * u1y;
    const perp = dx * n1x + dy * n1y;

    const u2x = v2x / L2;
    const u2y = v2y / L2;
    const n2x = -u2y;
    const n2y = u2x;
    const m2x = (p0New.x + p2New.x) / 2;
    const m2y = (p0New.y + p2New.y) / 2;
    const scaledAlong = (along / L1) * L2;
    return {
      x: m2x + scaledAlong * u2x + perp * n2x,
      y: m2y + scaledAlong * u2y + perp * n2y,
    };
  }

  function recalibrateConnectionElements(
    elements,
    originX,
    originY,
    fromBounds,
    toBounds,
    anchorMarginFrom = 5,
    anchorMarginTo = 5,
  ) {
    const list = elements || [];
    const absOf = (p) => ({ x: originX + Number(p?.x || 0), y: originY + Number(p?.y || 0) });
    let total = 0;
    for (const el of list) total += (el.points || []).length;
    if (total < 2) return null;

    let p0Old = null;
    let pLastOld = null;
    for (const el of list) {
      for (const p of el.points || []) {
        const a = absOf(p);
        if (!p0Old) p0Old = a;
        pLastOld = a;
      }
    }

    const fromCenter = getBoxCenter(fromBounds);
    const toCenter = getBoxCenter(toBounds);
    const fromAlreadyAnchored = Boolean(
      fromBounds && isPointInsideBox(p0Old.x, p0Old.y, fromBounds, anchorMarginFrom),
    );
    const toAlreadyAnchored = Boolean(
      toBounds && isPointInsideBox(pLastOld.x, pLastOld.y, toBounds, anchorMarginTo),
    );
    const p0New = fromCenter && !fromAlreadyAnchored &&
        Math.hypot(fromCenter.x - p0Old.x, fromCenter.y - p0Old.y) > 5
      ? fromCenter
      : p0Old;
    const pLastNew = toCenter && !toAlreadyAnchored &&
        Math.hypot(toCenter.x - pLastOld.x, toCenter.y - pLastOld.y) > 5
      ? toCenter
      : pLastOld;
    if (p0New === p0Old && pLastNew === pLastOld) return null;

    let idx = 0;
    return list.map((el) => ({
      ...el,
      points: (el.points || []).map((p) => {
        const a = absOf(p);
        let mapped;
        if (idx === 0) mapped = p0New;
        else if (idx === total - 1) mapped = pLastNew;
        else mapped = recalibrateMovedHandle(p0Old, a, pLastOld, p0New, pLastNew);
        idx++;
        return { x: mapped.x - originX, y: mapped.y - originY };
      }),
    }));
  }

  function evaluatePolylineOrQuad(points, originX, originY) {
    if (points.length === 3) {
      const p0 = { x: originX + points[0].x, y: originY + points[0].y };
      const p1 = { x: originX + points[1].x, y: originY + points[1].y };
      const p2 = { x: originX + points[2].x, y: originY + points[2].y };
      const ctrl = {
        x: 2 * p1.x - 0.5 * (p0.x + p2.x),
        y: 2 * p1.y - 0.5 * (p0.y + p2.y),
      };
      return (t) => {
        const omt = 1 - t;
        return {
          x: omt * omt * p0.x + 2 * omt * t * ctrl.x + t * t * p2.x,
          y: omt * omt * p0.y + 2 * omt * t * ctrl.y + t * t * p2.y,
        };
      };
    }
    const abs = points.map((p) => ({ x: originX + p.x, y: originY + p.y }));
    const first = abs[0];
    const last = abs[abs.length - 1];
    return (t) => ({
      x: first.x + (last.x - first.x) * t,
      y: first.y + (last.y - first.y) * t,
    });
  }

  const CONNECTION_CURVE_SAMPLES = 40;

  function sampleConnectionElementPoints(elements, originX, originY) {
    const sampled = [];
    let cur = { x: originX, y: originY };
    for (const el of elements || []) {
      const t = Number(el.type);
      const pts = el.points || [];
      if (t === 1 && pts[0]) {
        cur = { x: originX + pts[0].x, y: originY + pts[0].y };
        sampled.push(cur);
      } else if (t === 2 && pts[0]) {
        cur = { x: originX + pts[0].x, y: originY + pts[0].y };
        sampled.push(cur);
      } else if (t === 3 && pts.length >= 2) {
        const p0 = cur;
        const c = { x: originX + pts[0].x, y: originY + pts[0].y };
        const p1 = { x: originX + pts[1].x, y: originY + pts[1].y };
        for (let i = 1; i <= CONNECTION_CURVE_SAMPLES; i++) {
          const u = i / CONNECTION_CURVE_SAMPLES;
          const omu = 1 - u;
          sampled.push({
            x: omu * omu * p0.x + 2 * omu * u * c.x + u * u * p1.x,
            y: omu * omu * p0.y + 2 * omu * u * c.y + u * u * p1.y,
          });
        }
        cur = p1;
      } else if (t === 4 && pts.length >= 3) {
        const p0 = cur;
        const p1 = { x: originX + pts[0].x, y: originY + pts[0].y };
        const p2 = { x: originX + pts[1].x, y: originY + pts[1].y };
        const p3 = { x: originX + pts[2].x, y: originY + pts[2].y };
        for (let i = 1; i <= CONNECTION_CURVE_SAMPLES; i++) {
          const u = i / CONNECTION_CURVE_SAMPLES;
          const omu = 1 - u;
          sampled.push({
            x: omu ** 3 * p0.x + 3 * omu ** 2 * u * p1.x + 3 * omu * u ** 2 * p2.x + u ** 3 * p3.x,
            y: omu ** 3 * p0.y + 3 * omu ** 2 * u * p1.y + 3 * omu * u ** 2 * p2.y + u ** 3 * p3.y,
          });
        }
        cur = p3;
      }
    }
    return sampled;
  }

  function connectionEndTangentAngle(points, atStart) {
    if (points.length < 2) return 0;
    const endIdx = atStart ? 0 : points.length - 1;
    const end = points[endIdx];
    for (let k = 1; k < points.length; k++) {
      const q = points[atStart ? k : endIdx - k];
      const dx = end.x - q.x;
      const dy = end.y - q.y;
      if (Math.hypot(dx, dy) > 1e-6) {
        return Math.atan2(dy, dx);
      }
    }
    return 0;
  }

  function drawConnectionItem(ctx, item) {
    let elements = item.pathInfo?.elements || [];
    if (elements.length === 0) return;

    const natW = Number(item.pathInfo?.naturalWidth) || 0;
    const natH = Number(item.pathInfo?.naturalHeight) || 0;
    const frameW = Number(item.width) || 0;
    const frameH = Number(item.height) || 0;
    const sx = natW > 0 && frameW > 0 ? frameW / natW : 1;
    const sy = natH > 0 && frameH > 0 ? frameH / natH : 1;
    if (Math.abs(sx - 1) > 1e-9 || Math.abs(sy - 1) > 1e-9) {
      elements = elements.map((el) => ({
        ...el,
        points: (el.points || []).map((p) => ({
          x: Number(p.x || 0) * sx,
          y: Number(p.y || 0) * sy,
        })),
      }));
    }

    const fromAnchorMargin = Math.max(5, (Number(item.pathInfo?.outsetFrom) || 0) + 2);
    const toAnchorMargin = Math.max(5, (Number(item.pathInfo?.outsetTo) || 0) + 2);
    const recalibrated = recalibrateConnectionElements(
      elements,
      item.x,
      item.y,
      item.fromBounds,
      item.toBounds,
      fromAnchorMargin,
      toAnchorMargin,
    );
    if (recalibrated) elements = recalibrated;

    const pts = elements.flatMap((el) => el.points || []);
    if (pts.length < 2) return;

    const style = item.shapeStyle || {};
    const strokeWidth = Math.max(1.5, Number(style.strokeWidth) || 3);
    const strokeColor = style.strokeColor || "#000000";
    const fromMargin = Math.max(1.5, Number(item.pathInfo?.outsetFrom) || 0);
    const toMargin = Math.max(1.5, Number(item.pathInfo?.outsetTo) || 0);
    const hasCubicOrMulti = elements.some((el) => Number(el.type) === 4 || Number(el.type) === 3) ||
      pts.length >= 4;

    let sampled = [];
    if (hasCubicOrMulti) {
      const raw = sampleConnectionElementPoints(elements, item.x, item.y);
      let s0 = 0;
      if (item.fromBounds) {
        while (
          s0 < raw.length - 1 && isPointInsideBox(raw[s0].x, raw[s0].y, item.fromBounds, fromMargin)
        ) {
          s0++;
        }
      }
      let s1 = raw.length - 1;
      if (item.toBounds) {
        while (
          s1 > s0 && isPointInsideBox(raw[s1].x, raw[s1].y, item.toBounds, toMargin)
        ) {
          s1--;
        }
      }
      sampled = s1 > s0 ? raw.slice(s0, s1 + 1) : raw;
    } else {
      const evalPt = evaluatePolylineOrQuad(pts, item.x, item.y);
      const steps = 240;
      let startIdx = 0;
      if (item.fromBounds) {
        while (startIdx < steps) {
          const pt = evalPt(startIdx / steps);
          if (!isPointInsideBox(pt.x, pt.y, item.fromBounds, fromMargin)) break;
          startIdx++;
        }
      }
      let endIdx = steps;
      if (item.toBounds) {
        while (endIdx > startIdx) {
          const pt = evalPt(endIdx / steps);
          if (!isPointInsideBox(pt.x, pt.y, item.toBounds, toMargin)) break;
          endIdx--;
        }
      }
      if (endIdx <= startIdx) {
        startIdx = 0;
        endIdx = steps;
      }
      for (let i = startIdx; i <= endIdx; i++) {
        sampled.push(evalPt(i / steps));
      }
    }
    if (sampled.length < 2) return;

    const tailTrim = getArrowShaftSetback(style.tailLineEnd, strokeWidth);
    const headTrim = getArrowShaftSetback(style.headLineEnd, strokeWidth);
    const strokePts = trimPolylineEnds(sampled, tailTrim, headTrim);

    withBoxFrame(
      ctx,
      {
        x: item.x,
        y: item.y,
        width: frameW,
        height: frameH,
        angle: 0,
        ownOpacity: style.opacity,
        inheritedOpacity: item.inheritedOpacity,
      },
      () => {
        applyCanvasShadow(ctx, style.shadow);
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = strokeWidth;
        ctx.lineCap = style.strokeCap ||
          (style.headLineEnd || style.tailLineEnd ? "butt" : "round");
        ctx.lineJoin = style.strokeJoin || "round";
        if (Number.isFinite(style.miterLimit)) ctx.miterLimit = style.miterLimit;
        const connDash = resolveStrokeDash(style);
        if (connDash) {
          ctx.setLineDash(connDash);
          if (Number.isFinite(style.dashOffset) && style.dashOffset !== 0) {
            ctx.lineDashOffset = Number(style.dashOffset);
          }
        }
        if (strokePts.length >= 2) {
          ctx.beginPath();
          ctx.moveTo(strokePts[0].x, strokePts[0].y);
          for (let i = 1; i < strokePts.length; i++) {
            ctx.lineTo(strokePts[i].x, strokePts[i].y);
          }
          strokePathWithStyle(ctx, () => [strokePts], style, strokeColor);
        } else {
          clearStrokeDash(ctx);
        }
        if (style.shadow) clearCanvasShadow(ctx);

        if (style.tailLineEnd) {
          const p0 = sampled[0];
          const angle = connectionEndTangentAngle(sampled, true);
          drawArrowHead(
            ctx,
            p0.x,
            p0.y,
            angle,
            style.tailLineEnd,
            strokeColor,
            strokeWidth,
            style,
          );
        }
        if (style.headLineEnd) {
          const pEnd = sampled[sampled.length - 1];
          const angle = connectionEndTangentAngle(sampled, false);
          drawArrowHead(
            ctx,
            pEnd.x,
            pEnd.y,
            angle,
            style.headLineEnd,
            strokeColor,
            strokeWidth,
            style,
          );
        }
      },
    );
  }

  function traceRoundedRectPath(ctx, x, y, w, h, radius) {
    const r = Math.max(0, Math.min(Number(radius) || 0, w / 2, h / 2));
    if (r <= 0) {
      ctx.rect(x, y, w, h);
      return;
    }
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function sampleShapePolylines(pathInfo, rx, ry, absW, absH) {
    if (pathInfo?.elements?.length > 0) {
      const natW = Number(pathInfo.naturalWidth) || 0;
      const natH = Number(pathInfo.naturalHeight) || 0;
      const sx = natW > 0 ? absW / natW : 1;
      const sy = natH > 0 ? absH / natH : 1;
      const polylines = samplePathElementsPolylines(pathInfo.elements, (pt) => ({
        x: rx + pt.x * sx,
        y: ry + pt.y * sy,
      }));
      if (polylines.length > 0) return polylines;
    }

    if (pathInfo?.scalarType === 0) {
      const natW = Number(pathInfo.naturalWidth) || absW;
      const scale = natW > 0 ? absW / natW : 1;
      const r = Math.max(0, Math.min((pathInfo.scalarValue || 12) * scale, absW / 2, absH / 2));
      if (r > 0) {
        const pts = [];
        const corners = [
          { cx: rx + absW - r, cy: ry + r, a0: -Math.PI / 2 },
          { cx: rx + absW - r, cy: ry + absH - r, a0: 0 },
          { cx: rx + r, cy: ry + absH - r, a0: Math.PI / 2 },
          { cx: rx + r, cy: ry + r, a0: Math.PI },
        ];
        for (const c of corners) {
          for (let i = 0; i <= 4; i++) {
            const a = c.a0 + (i * Math.PI) / 8;
            pts.push({ x: c.cx + r * Math.cos(a), y: c.cy + r * Math.sin(a) });
          }
        }
        pts.push(pts[0]);
        return [pts];
      }
    }

    if (pathInfo?.scalarType === 1) {
      const sides = Math.max(3, Math.round(pathInfo.scalarValue || 5));
      const cx = rx + absW / 2;
      const cy = ry + absH / 2;
      const pts = [];
      for (let i = 0; i <= sides; i++) {
        const a = -Math.PI / 2 + ((i % sides) * 2 * Math.PI) / sides;
        pts.push({ x: cx + (absW / 2) * Math.cos(a), y: cy + (absH / 2) * Math.sin(a) });
      }
      return [pts];
    }

    return [[
      { x: rx, y: ry },
      { x: rx + absW, y: ry },
      { x: rx + absW, y: ry + absH },
      { x: rx, y: ry + absH },
      { x: rx, y: ry },
    ]];
  }

  function traceShapePath(ctx, pathInfo, rx, ry, absW, absH) {
    ctx.beginPath();
    if (pathInfo?.elements?.length > 0) {
      const natW = Number(pathInfo.naturalWidth) || 0;
      const natH = Number(pathInfo.naturalHeight) || 0;
      const sx = natW > 0 ? absW / natW : 1;
      const sy = natH > 0 ? absH / natH : 1;
      let hasStarted = false;
      for (const el of pathInfo.elements) {
        const pts = el.points || [];
        const t = Number(el.type);
        if (t === 1 && pts[0]) {
          ctx.moveTo(rx + pts[0].x * sx, ry + pts[0].y * sy);
          hasStarted = true;
        } else if (t === 2 && pts[0]) {
          if (!hasStarted) {
            ctx.moveTo(rx + pts[0].x * sx, ry + pts[0].y * sy);
            hasStarted = true;
          } else {
            ctx.lineTo(rx + pts[0].x * sx, ry + pts[0].y * sy);
          }
        } else if (t === 3 && pts.length >= 2 && typeof ctx.quadraticCurveTo === "function") {
          ctx.quadraticCurveTo(
            rx + pts[0].x * sx,
            ry + pts[0].y * sy,
            rx + pts[1].x * sx,
            ry + pts[1].y * sy,
          );
          hasStarted = true;
        } else if (t === 4 && pts.length >= 3 && typeof ctx.bezierCurveTo === "function") {
          ctx.bezierCurveTo(
            rx + pts[0].x * sx,
            ry + pts[0].y * sy,
            rx + pts[1].x * sx,
            ry + pts[1].y * sy,
            rx + pts[2].x * sx,
            ry + pts[2].y * sy,
          );
          hasStarted = true;
        } else if (t === 5) {
          ctx.closePath();
        }
      }
      if (hasStarted) return;
    }

    if (pathInfo?.scalarType !== undefined) {
      if (pathInfo.scalarType === 0) {
        const natW = Number(pathInfo.naturalWidth) || absW;
        const scale = natW > 0 ? absW / natW : 1;
        traceRoundedRectPath(ctx, rx, ry, absW, absH, (pathInfo.scalarValue || 12) * scale);
        return;
      }
      if (pathInfo.scalarType === 1) {
        const sides = Math.max(3, Math.round(pathInfo.scalarValue || 5));
        const cx = rx + absW / 2;
        const cy = ry + absH / 2;
        for (let i = 0; i < sides; i++) {
          const a = -Math.PI / 2 + (i * 2 * Math.PI) / sides;
          const px = cx + (absW / 2) * Math.cos(a);
          const py = cy + (absH / 2) * Math.sin(a);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        return;
      }
      if (pathInfo.scalarType === 2) {
        const tip = Math.min(
          absW * 0.45,
          Math.max(absW * 0.15, Number(pathInfo.scalarValue) || absW * 0.25),
        );
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx + absW - tip, ry);
        ctx.lineTo(rx + absW, ry + absH / 2);
        ctx.lineTo(rx + absW - tip, ry + absH);
        ctx.lineTo(rx, ry + absH);
        ctx.lineTo(rx + tip, ry + absH / 2);
        ctx.closePath();
        return;
      }
    }

    if (pathInfo?.callout) {
      const natW = Number(pathInfo.naturalWidth) || absW;
      const natH = Number(pathInfo.naturalHeight) || absH;
      const sx = natW > 0 ? absW / natW : 1;
      const sy = natH > 0 ? absH / natH : 1;
      const c = pathInfo.callout;
      const r = Math.max(
        0,
        Math.min((c.cornerRadius || 12) * Math.min(sx, sy), absW / 3, absH / 3),
      );
      const tailTipX = rx + (c.tailPosition?.x ?? natW * 0.3) * sx;
      const tailTipY = ry + (c.tailPosition?.y ?? natH + 20) * sy;
      const halfBase = Math.max(6, Math.min(absW * 0.2, ((c.tailSize || 24) * sx) / 2));
      const baseCenterX = Math.max(rx + r + halfBase, Math.min(rx + absW - r - halfBase, tailTipX));
      ctx.moveTo(rx + r, ry);
      ctx.lineTo(rx + absW - r, ry);
      ctx.quadraticCurveTo(rx + absW, ry, rx + absW, ry + r);
      ctx.lineTo(rx + absW, ry + absH - r);
      ctx.quadraticCurveTo(rx + absW, ry + absH, rx + absW - r, ry + absH);
      ctx.lineTo(baseCenterX + halfBase, ry + absH);
      ctx.lineTo(tailTipX, tailTipY);
      ctx.lineTo(baseCenterX - halfBase, ry + absH);
      ctx.lineTo(rx + r, ry + absH);
      ctx.quadraticCurveTo(rx, ry + absH, rx, ry + absH - r);
      ctx.lineTo(rx, ry + r);
      ctx.quadraticCurveTo(rx, ry, rx + r, ry);
      ctx.closePath();
      return;
    }

    if (pathInfo?.pointType !== undefined) {
      if (pathInfo.pointType === 0 || pathInfo.pointType === 1 || pathInfo.pointType === 10) {
        const natW = Number(pathInfo.naturalWidth) || 0;
        const natH = Number(pathInfo.naturalHeight) || 0;
        const cp = pathInfo.controlPoint;
        let headW = Math.min(absW * 0.45, Math.max(absW * 0.25, absH * 0.55));
        let shaftInset = absH * 0.25;
        if (
          cp && Number.isFinite(Number(cp.x)) && Number.isFinite(Number(cp.y)) && natW > 0 &&
          natH > 0
        ) {
          headW = Math.min(absW, Math.max(0, Number(cp.x) * (absW / natW)));
          shaftInset = Math.min(absH / 2, Math.max(0, Number(cp.y) * (absH / natH)));
        }
        if (pathInfo.pointType === 1) {
          ctx.moveTo(rx, ry + shaftInset);
          ctx.lineTo(rx + absW - headW, ry + shaftInset);
          ctx.lineTo(rx + absW - headW, ry);
          ctx.lineTo(rx + absW, ry + absH / 2);
          ctx.lineTo(rx + absW - headW, ry + absH);
          ctx.lineTo(rx + absW - headW, ry + absH - shaftInset);
          ctx.lineTo(rx, ry + absH - shaftInset);
        } else if (pathInfo.pointType === 0) {
          ctx.moveTo(rx, ry + absH / 2);
          ctx.lineTo(rx + headW, ry);
          ctx.lineTo(rx + headW, ry + shaftInset);
          ctx.lineTo(rx + absW, ry + shaftInset);
          ctx.lineTo(rx + absW, ry + absH - shaftInset);
          ctx.lineTo(rx + headW, ry + absH - shaftInset);
          ctx.lineTo(rx + headW, ry + absH);
        } else {
          ctx.moveTo(rx, ry + absH / 2);
          ctx.lineTo(rx + headW, ry);
          ctx.lineTo(rx + headW, ry + shaftInset);
          ctx.lineTo(rx + absW - headW, ry + shaftInset);
          ctx.lineTo(rx + absW - headW, ry);
          ctx.lineTo(rx + absW, ry + absH / 2);
          ctx.lineTo(rx + absW - headW, ry + absH);
          ctx.lineTo(rx + absW - headW, ry + absH - shaftInset);
          ctx.lineTo(rx + headW, ry + absH - shaftInset);
          ctx.lineTo(rx + headW, ry + absH);
        }
        ctx.closePath();
        return;
      }
      if (pathInfo.pointType === 100) {
        const cx = rx + absW / 2;
        const cy = ry + absH / 2;
        const natW = Number(pathInfo.naturalWidth) || 0;
        const natH = Number(pathInfo.naturalHeight) || 0;
        const cp = pathInfo.controlPoint;
        let innerRatio = 0.4;
        if (
          cp && Number.isFinite(Number(cp.x)) && Number.isFinite(Number(cp.y)) && natW > 0 &&
          natH > 0
        ) {
          const nx = (Number(cp.x) - natW / 2) / (natW / 2);
          const ny = (Number(cp.y) - natH / 2) / (natH / 2);
          innerRatio = Math.min(1, Math.max(0, Math.hypot(nx, ny)));
        }
        for (let i = 0; i < 10; i++) {
          const rRatio = i % 2 === 0 ? 1 : innerRatio;
          const a = -Math.PI / 2 + (i * Math.PI) / 5;
          const px = cx + (absW / 2) * rRatio * Math.cos(a);
          const py = cy + (absH / 2) * rRatio * Math.sin(a);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        return;
      }
      if (pathInfo.pointType === 200) {
        const t = Math.min(absW, absH) / 3;
        const x1 = rx + (absW - t) / 2;
        const x2 = x1 + t;
        const y1 = ry + (absH - t) / 2;
        const y2 = y1 + t;
        ctx.moveTo(x1, ry);
        ctx.lineTo(x2, ry);
        ctx.lineTo(x2, y1);
        ctx.lineTo(rx + absW, y1);
        ctx.lineTo(rx + absW, y2);
        ctx.lineTo(x2, y2);
        ctx.lineTo(x2, ry + absH);
        ctx.lineTo(x1, ry + absH);
        ctx.lineTo(x1, y2);
        ctx.lineTo(rx, y2);
        ctx.lineTo(rx, y1);
        ctx.lineTo(x1, y1);
        ctx.closePath();
        return;
      }
    }

    ctx.rect(rx, ry, absW, absH);
  }

  function applyMaskClip(ctx, obj, x, y, w, h) {
    const mx = x + (obj.maskRect?.x || 0);
    const my = y + (obj.maskRect?.y || 0);
    const mw = obj.maskRect?.width || w;
    const mh = obj.maskRect?.height || h;
    const maskAngle = Number(obj.maskAngle) || 0;
    const mcx = mx + mw / 2;
    const mcy = my + mh / 2;
    if (maskAngle) {
      ctx.translate(mcx, mcy);
      ctx.rotate(toCanvasRadians(maskAngle));
      ctx.translate(-mcx, -mcy);
    }
    if (obj.maskPath) {
      traceShapePath(ctx, obj.maskPath, mx, my, mw, mh);
    } else {
      ctx.beginPath();
      ctx.rect(mx, my, mw, mh);
    }
    ctx.clip();
    if (maskAngle) {
      ctx.translate(mcx, mcy);
      ctx.rotate(-toCanvasRadians(maskAngle));
      ctx.translate(-mcx, -mcy);
    }
  }

  function drawShapeItem(ctx, item) {
    const x = Number(item.x) || 0;
    const y = Number(item.y) || 0;
    const w = Number(item.width) || 0;
    const h = Number(item.height) || 0;
    if (Math.abs(w) <= 0 && Math.abs(h) <= 0) return;

    const style = item.shapeStyle || {};
    const strokeWidth = Number(style.strokeWidth) || 0;
    const strokeColor = style.strokeColor;
    const isLine = item.isLine || Math.abs(w) <= 1e-4 || Math.abs(h) <= 1e-4;

    withBoxFrame(
      ctx,
      {
        x,
        y,
        width: w,
        height: h,
        angle: item.angle,
        ownOpacity: style.opacity,
        inheritedOpacity: item.inheritedOpacity,
        flipX: !isLine && Boolean(item.pathInfo?.horizontalFlip),
        flipY: !isLine && Boolean(item.pathInfo?.verticalFlip),
      },
      () => {
        if (isLine) {
          const lineW = Math.abs(w) <= 1e-4 ? 0 : w;
          const lineH = Math.abs(h) <= 1e-4 ? 0 : h;
          if (strokeWidth > 0 && strokeColor) {
            const lineLen = Math.hypot(lineW, lineH);
            const ux = lineLen > 1e-6 ? lineW / lineLen : 1;
            const uy = lineLen > 1e-6 ? lineH / lineLen : 0;
            const rawTailTrim = getArrowShaftSetback(style.tailLineEnd, strokeWidth);
            const rawHeadTrim = getArrowShaftSetback(style.headLineEnd, strokeWidth);
            const sumTrim = rawTailTrim + rawHeadTrim;
            const trimScale = lineLen > 1e-6 && sumTrim >= lineLen ? (lineLen * 0.9) / sumTrim : 1;
            const tailTrim = rawTailTrim * trimScale;
            const headTrim = rawHeadTrim * trimScale;

            ctx.strokeStyle = strokeColor;
            ctx.lineWidth = strokeWidth;
            ctx.lineCap = style.strokeCap || "butt";
            if (Number.isFinite(style.miterLimit)) ctx.miterLimit = style.miterLimit;
            const lineDash = resolveStrokeDash(style);
            if (lineDash) {
              ctx.setLineDash(lineDash);
              if (Number.isFinite(style.dashOffset) && style.dashOffset !== 0) {
                ctx.lineDashOffset = Number(style.dashOffset);
              }
            }
            if (lineLen > tailTrim + headTrim) {
              const pStart = { x: x + ux * tailTrim, y: y + uy * tailTrim };
              const pEnd = { x: x + lineW - ux * headTrim, y: y + lineH - uy * headTrim };
              ctx.beginPath();
              ctx.moveTo(pStart.x, pStart.y);
              ctx.lineTo(pEnd.x, pEnd.y);
              strokePathWithStyle(ctx, () => [[pStart, pEnd]], style, strokeColor);
            } else {
              clearStrokeDash(ctx);
            }

            const forwardAngle = Math.atan2(lineH, lineW);
            if (style.tailLineEnd) {
              drawArrowHead(
                ctx,
                x,
                y,
                forwardAngle + Math.PI,
                style.tailLineEnd,
                strokeColor,
                strokeWidth,
                style,
              );
            }
            if (style.headLineEnd) {
              drawArrowHead(
                ctx,
                x + lineW,
                y + lineH,
                forwardAngle,
                style.headLineEnd,
                strokeColor,
                strokeWidth,
                style,
              );
            }
          }
          return;
        }

        const absW = Math.abs(w);
        const absH = Math.abs(h);
        const rx = w >= 0 ? x : x + w;
        const ry = h >= 0 ? y : y + h;

        drawBoxShadowUnderlay(ctx, style.shadow, rx, ry, absW, absH);
        traceShapePath(ctx, item.pathInfo, rx, ry, absW, absH);
        const fillStyle = buildCanvasFillStyle(ctx, style, rx, ry, absW, absH);
        const fillBitmap = style.fillImage?._bitmap || null;
        applyCanvasShadow(ctx, style.shadow);
        if (fillStyle) {
          ctx.fillStyle = fillStyle;
          ctx.fill();
          clearCanvasShadow(ctx);
        }
        if (fillBitmap) {
          ctx.save();
          ctx.clip();
          clearCanvasShadow(ctx);
          drawBitmapWithTechnique(ctx, fillBitmap, style.fillImage, rx, ry, absW, absH);
          ctx.restore();
        }
        if (strokeWidth > 0 && strokeColor) {
          applyStrokeStyle(ctx, style, strokeWidth, strokeColor);
          strokePathWithStyle(
            ctx,
            () => sampleShapePolylines(item.pathInfo, rx, ry, absW, absH),
            style,
            strokeColor,
          );
        }
        if (style.reflection && Number(style.reflection.opacity) > 0) {
          drawBoxReflection(ctx, style.reflection, rx, ry, absW, absH, () => {
            traceShapePath(ctx, item.pathInfo, rx, ry, absW, absH);
            const rFill = buildCanvasFillStyle(ctx, style, rx, ry, absW, absH);
            if (rFill) {
              ctx.fillStyle = rFill;
              ctx.fill();
            }
            if (strokeWidth > 0 && strokeColor) {
              ctx.strokeStyle = strokeColor;
              ctx.lineWidth = strokeWidth;
              ctx.stroke();
            }
          });
        }
      },
    );
  }

  renderer.shape = {
    resolveLineEndGeometry,
    getArrowShaftSetback,
    trimPolylineEnds,
    drawArrowHead,
    drawConnectionItem,
    traceRoundedRectPath,
    traceShapePath,
    applyMaskClip,
    drawShapeItem,
  };
})();
