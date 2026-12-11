// src/renderer/box_context.js — 共通ボックスモデル (不透明度/回転/反転/クリップ)・塗りと線スタイル・反射ペイント

(() => {
  const root = globalThis.Key2Pdf ?? (globalThis.Key2Pdf = {});
  const renderer = root._renderer ?? (root._renderer = {});
  const { effectiveOpacity, toCanvasRadians } = root._shared.geometry;

  /**
   * 描画要素の共通座標変換・不透明度・クリップフレームを適用し、完了時に復元する
   * @param {object} ctx
   * @param {{
   *   x?: number,
   *   y?: number,
   *   width?: number,
   *   height?: number,
   *   angle?: number,
   *   ownOpacity?: number,
   *   inheritedOpacity?: number,
   *   flipX?: boolean,
   *   flipY?: boolean,
   *   clipRect?: { x: number, y: number, width: number, height: number } | null,
   *   pivotX?: number,
   *   pivotY?: number,
   * }} opts
   * @param {(frame: { opacity: number, angleDeg: number, cx: number, cy: number, lineTransform: { angleDeg: number, cx: number, cy: number } | null }) => unknown} fn
   */
  function withBoxFrame(ctx, opts, fn) {
    const x = Number(opts?.x) || 0;
    const y = Number(opts?.y) || 0;
    const width = Number(opts?.width) || 0;
    const height = Number(opts?.height) || 0;
    const angleDeg = Number(opts?.angle) || 0;
    const cx = opts?.pivotX ?? (x + width / 2);
    const cy = opts?.pivotY ?? (y + height / 2);
    const opacity = effectiveOpacity(opts?.ownOpacity ?? 1, opts?.inheritedOpacity ?? 1);
    const lineTransform = angleDeg ? { angleDeg, cx, cy } : null;
    const prevAlpha = ctx.globalAlpha;

    ctx.save();
    if (opacity < 1) {
      ctx.globalAlpha = opacity;
    }
    if (angleDeg) {
      ctx.translate(cx, cy);
      ctx.rotate(toCanvasRadians(angleDeg));
      ctx.translate(-cx, -cy);
    }
    if (opts?.flipX || opts?.flipY) {
      ctx.translate(cx, cy);
      ctx.scale(opts.flipX ? -1 : 1, opts.flipY ? -1 : 1);
      ctx.translate(-cx, -cy);
    }
    if (opts?.clipRect) {
      const cr = opts.clipRect;
      ctx.beginPath();
      ctx.rect(cr.x, cr.y, cr.width, cr.height);
      ctx.clip();
    }
    try {
      return fn({ opacity, angleDeg, cx, cy, lineTransform });
    } finally {
      ctx.globalAlpha = prevAlpha;
      ctx.restore();
    }
  }

  function multiplyColorAlpha(color, factor) {
    if (!Number.isFinite(factor) || factor >= 1) return color;
    const m = String(color || "").match(
      /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i,
    );
    if (!m) return color;
    const a = (m[4] !== undefined ? Number(m[4]) : 1) * Math.max(0, factor);
    return `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${Number(a.toFixed(3))})`;
  }

  function applyCanvasShadow(ctx, shadow) {
    if (!shadow || shadow.type === "contact" || shadow.type === "curved") return;
    const rad = (-(Number(shadow.angle) || 0) * Math.PI) / 180;
    const off = Number(shadow.offset) || 0;
    ctx.shadowColor = shadow.color || "rgba(0, 0, 0, 0.35)";
    ctx.shadowBlur = Math.max(0, Number(shadow.radius) || 0);
    ctx.shadowOffsetX = Math.cos(rad) * off;
    ctx.shadowOffsetY = Math.sin(rad) * off;
  }

  function clearCanvasShadow(ctx) {
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
  }

  /**
   * ContactShadow (type === "contact") および CurvedShadow (type === "curved") をボックス下端に描画する
   * @param {object} ctx
   * @param {object | null | undefined} shadow
   * @param {number} rx
   * @param {number} ry
   * @param {number} absW
   * @param {number} absH
   */
  function drawBoxShadowUnderlay(ctx, shadow, rx, ry, absW, absH) {
    if (!shadow || (shadow.type !== "contact" && shadow.type !== "curved")) return;
    if (absW <= 0 || absH <= 0) return;
    ctx.save();
    ctx.fillStyle = shadow.color || "rgba(0, 0, 0, 0.35)";
    if (Number(shadow.radius) > 0) {
      ctx.shadowColor = shadow.color || "rgba(0, 0, 0, 0.35)";
      ctx.shadowBlur = Math.max(0, Number(shadow.radius) || 0);
    }
    ctx.beginPath();
    if (shadow.type === "contact") {
      const cHeight = Number(shadow.contactHeight);
      const ellH = Number.isFinite(cHeight) && cHeight > 0
        ? (cHeight <= 2 ? Math.max(4, Math.min(absH * 0.25, 24) * cHeight) : cHeight)
        : Math.max(6, Math.min(absH * 0.15, 16));
      const cOff = Number.isFinite(shadow.contactOffset)
        ? Number(shadow.contactOffset)
        : Number(shadow.offset ?? 6);
      const cx = rx + absW / 2;
      const cy = ry + absH + cOff;
      const rxEll = Math.max(4, absW * 0.45);
      const ryEll = Math.max(2, ellH / 2);
      if (typeof ctx.ellipse === "function") {
        ctx.ellipse(cx, cy, rxEll, ryEll, 0, 0, Math.PI * 2);
      } else {
        const kx = rxEll * 0.5522848;
        const ky = ryEll * 0.5522848;
        ctx.moveTo(cx - rxEll, cy);
        ctx.bezierCurveTo(cx - rxEll, cy - ky, cx - kx, cy - ryEll, cx, cy - ryEll);
        ctx.bezierCurveTo(cx + kx, cy - ryEll, cx + rxEll, cy - ky, cx + rxEll, cy);
        ctx.bezierCurveTo(cx + rxEll, cy + ky, cx + kx, cy + ryEll, cx, cy + ryEll);
        ctx.bezierCurveTo(cx - kx, cy + ryEll, cx - rxEll, cy + ky, cx - rxEll, cy);
        ctx.closePath();
      }
    } else {
      const curveVal = Number.isFinite(shadow.curve) ? Number(shadow.curve) : 0.3;
      const baseOff = Number.isFinite(shadow.offset) ? Number(shadow.offset) : 6;
      const endDrop = Math.max(3, baseOff + Math.abs(curveVal) * 14);
      const midDrop = Math.max(1, baseOff * 0.4 - curveVal * 6);
      ctx.moveTo(rx + 4, ry + absH);
      ctx.quadraticCurveTo(rx + absW / 2, ry + absH + midDrop, rx + absW - 4, ry + absH);
      ctx.quadraticCurveTo(
        rx + absW / 2,
        ry + absH + endDrop,
        rx + 4,
        ry + absH,
      );
      ctx.closePath();
    }
    ctx.fill();
    clearCanvasShadow(ctx);
    ctx.restore();
  }

  /**
   * 異なる命名系（shapeStyle と border/cell/paraBorder ストローク）を共通表現へ正規化する
   * @param {object | null | undefined} style
   * @param {number} [overrideWidth]
   * @param {string} [overrideColor]
   * @returns {object}
   */
  function normalizeStrokeStyle(style, overrideWidth, overrideColor) {
    const s = style || {};
    const strokeWidth = overrideWidth !== undefined
      ? Number(overrideWidth)
      : Number(s.strokeWidth ?? s.width ?? 0);
    return {
      strokeColor: overrideColor || s.strokeColor || s.color || "#000000",
      strokeWidth,
      strokeCap: s.strokeCap || s.cap || null,
      strokeJoin: s.strokeJoin || s.join || null,
      miterLimit: Number.isFinite(s.miterLimit) ? Number(s.miterLimit) : null,
      dashPattern: s.dashPattern || null,
      dashOffset: Number.isFinite(s.dashOffset) ? Number(s.dashOffset) : null,
      smartStroke: s.smartStroke || null,
      frame: s.frame || null,
      patternedStroke: s.patternedStroke || null,
    };
  }

  /**
   * TSD.PatternedStrokeArchive の patternName から決定的な破線パターンを解決する
   * @param {object} style
   * @returns {number[] | null}
   */
  function patternedStrokeDashPattern(style) {
    const ps = style?.patternedStroke;
    if (!ps || typeof ps !== "object") return null;
    const name = typeof ps.patternName === "string" ? ps.patternName.trim().toLowerCase() : "";
    if (!name) return null;
    const w = Math.max(1, Number(style?.strokeWidth ?? style?.width) || 2);
    if (/dot/.test(name) && !/dash/.test(name)) {
      return [Number(w.toFixed(3)), Number((w * 1.4).toFixed(3))];
    }
    if (/dash.*dot|dot.*dash/.test(name)) {
      return [
        Number((w * 4).toFixed(3)),
        Number((w * 1.5).toFixed(3)),
        Number(w.toFixed(3)),
        Number((w * 1.5).toFixed(3)),
      ];
    }
    if (/short/.test(name)) {
      return [Number((w * 2).toFixed(3)), Number((w * 1.5).toFixed(3))];
    }
    if (/long/.test(name)) {
      return [Number((w * 5).toFixed(3)), Number((w * 2).toFixed(3))];
    }
    let hash = 2166136261 >>> 0;
    for (let i = 0; i < name.length; i++) {
      hash ^= name.charCodeAt(i);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    return [
      Number((w * (1.8 + (hash % 30) / 10)).toFixed(3)),
      Number((w * (1.0 + ((hash >>> 6) % 20) / 10)).toFixed(3)),
    ];
  }

  /**
   * smartStroke (TSD.SmartStrokeArchive) の strokeName から決定的なブラシ風 dash パターンを生成する
   * @param {object} style
   * @returns {number[] | null}
   */
  function smartStrokeDashPattern(style) {
    const ss = style?.smartStroke;
    if (!ss || typeof ss !== "object") return null;
    const name = typeof ss.strokeName === "string" ? ss.strokeName : "";
    if (!name) return null;
    let hash = 2166136261 >>> 0;
    for (let i = 0; i < name.length; i++) {
      hash ^= name.charCodeAt(i);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    const w = Math.max(1, Number(style?.strokeWidth ?? style?.width) || 1);
    const unit = Math.max(2, w * 0.8);
    const on = unit * (0.55 + (hash % 45) / 100);
    const off = unit * (0.2 + ((hash >>> 7) % 55) / 100);
    const seed = Number.isFinite(ss.randomSeed) ? Math.abs(Number(ss.randomSeed)) : 0;
    const phase = seed % 7;
    return [Number((on + phase).toFixed(3)), Number(off.toFixed(3))];
  }

  /**
   * 実効 dash パターンを解決する (明示 dashPattern を優先、無ければ smartStroke ブラシ)
   * @param {object} style
   * @returns {number[] | null}
   */
  function resolveStrokeDash(style) {
    if (Array.isArray(style?.dashPattern) && style.dashPattern.some((n) => Number(n) > 0)) {
      return style.dashPattern.filter((n) => Number(n) > 0).map(Number);
    }
    return smartStrokeDashPattern(style) || patternedStrokeDashPattern(style);
  }

  /**
   * ストロークスタイル (色・太さ・キャップ・ジョイン・マイターリミット・破線) を ctx へ適用する
   * @param {object} ctx
   * @param {object} style
   * @param {number} [overrideWidth]
   * @param {string} [overrideColor]
   */
  function applyStrokeStyle(ctx, style, overrideWidth, overrideColor) {
    const norm = normalizeStrokeStyle(style, overrideWidth, overrideColor);
    ctx.strokeStyle = norm.strokeColor;
    ctx.lineWidth = norm.strokeWidth;
    if (norm.strokeCap) ctx.lineCap = norm.strokeCap;
    if (norm.strokeJoin) ctx.lineJoin = norm.strokeJoin;
    if (Number.isFinite(norm.miterLimit)) ctx.miterLimit = norm.miterLimit;
    const dash = resolveStrokeDash(norm);
    if (dash) {
      ctx.setLineDash(dash);
      if (Number.isFinite(norm.dashOffset) && norm.dashOffset !== 0) {
        ctx.lineDashOffset = norm.dashOffset;
      }
    }
  }

  function clearStrokeDash(ctx) {
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  }

  /**
   * 明示的な dashPattern による上書きが無い有効な smartStroke か判定する
   * @param {object} style
   * @returns {boolean}
   */
  function hasActiveSmartStroke(style) {
    const name = style?.smartStroke?.strokeName;
    if (typeof name !== "string" || !name) return false;
    if (Array.isArray(style?.dashPattern) && style.dashPattern.some((n) => Number(n) > 0)) {
      return false;
    }
    return true;
  }

  function hashSmartStrokeSeed(strokeName, randomSeed, patternOffsetDistance = null) {
    let hash = 2166136261 >>> 0;
    for (let i = 0; i < strokeName.length; i++) {
      hash ^= strokeName.charCodeAt(i);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    const seedVal = Number.isFinite(Number(randomSeed))
      ? Math.abs(Math.round(Number(randomSeed)))
      : 0;
    const offsetVal = Number.isFinite(Number(patternOffsetDistance))
      ? Math.abs(Math.round(Number(patternOffsetDistance) * 100))
      : 0;
    return (hash ^ Math.imul(seedVal + 1, 2654435761) ^ Math.imul(offsetVal + 1, 1597334677)) >>>
      0;
  }

  function createSmartStrokeRng(seed) {
    let state = (seed >>> 0) || 1;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function clampUnit(n, min = 0, max = 1) {
    return Math.min(max, Math.max(min, n));
  }

  function resolveSmartStrokeProfile(strokeName, parameterValues = null) {
    const name = String(strokeName || "").toLowerCase();
    let base;
    if (/chalk|pastel|crayon/.test(name)) {
      base = {
        passes: 3,
        jitterRatio: 0.28,
        gapProb: 0.14,
        grainDensity: 0.75,
        passAlpha: 0.44,
        widthSpread: 1,
        angleBias: 0,
      };
    } else if (/charcoal|pencil|graphite/.test(name)) {
      base = {
        passes: 3,
        jitterRatio: 0.2,
        gapProb: 0.08,
        grainDensity: 0.48,
        passAlpha: 0.52,
        widthSpread: 0.95,
        angleBias: 0,
      };
    } else if (/watercolor|wash|aquarelle/.test(name)) {
      base = {
        passes: 4,
        jitterRatio: 0.24,
        gapProb: 0.03,
        grainDensity: 0.18,
        passAlpha: 0.30,
        widthSpread: 1.25,
        angleBias: 0,
      };
    } else if (/calligraphy|nib|fountain|ink/.test(name)) {
      base = {
        passes: 2,
        jitterRatio: 0.06,
        gapProb: 0.01,
        grainDensity: 0.08,
        passAlpha: 0.72,
        widthSpread: 0.9,
        angleBias: 0.65,
      };
    } else if (/brush|paint|sumi|dry/.test(name)) {
      base = {
        passes: 4,
        jitterRatio: 0.22,
        gapProb: 0.11,
        grainDensity: 0.35,
        passAlpha: 0.42,
        widthSpread: 1.1,
        angleBias: 0.2,
      };
    } else if (/marker|felt|highlighter/.test(name)) {
      base = {
        passes: 2,
        jitterRatio: 0.08,
        gapProb: 0.02,
        grainDensity: 0.12,
        passAlpha: 0.64,
        widthSpread: 1.05,
        angleBias: 0,
      };
    } else {
      base = {
        passes: 2,
        jitterRatio: 0.14,
        gapProb: 0.04,
        grainDensity: 0.25,
        passAlpha: 0.58,
        widthSpread: 1,
        angleBias: 0,
      };
    }

    if (parameterValues && typeof parameterValues === "object") {
      for (const [rawKey, rawVal] of Object.entries(parameterValues)) {
        const val = Number(rawVal);
        if (!Number.isFinite(val) || val < 0) continue;
        const k = rawKey.toLowerCase();
        const factor = val > 2 ? Math.min(2.5, val / 100) : Math.max(0.1, val);
        if (/rough|jitter|noise|wobble/.test(k)) {
          base.jitterRatio = clampUnit(base.jitterRatio * factor, 0.02, 0.65);
        } else if (/grain|density|texture|speckle/.test(k)) {
          base.grainDensity = clampUnit(base.grainDensity * factor, 0, 1);
        } else if (/gap|break|skip|dry/.test(k)) {
          base.gapProb = clampUnit(base.gapProb * factor, 0, 0.5);
        } else if (/alpha|opacity|pressure|flow/.test(k)) {
          base.passAlpha = clampUnit(base.passAlpha * factor, 0.15, 0.95);
        } else if (/width|scale|spread/.test(k)) {
          base.widthSpread = clampUnit(base.widthSpread * factor, 0.5, 2.5);
        }
      }
    }
    return base;
  }

  function subdivideSmartPolyline(pts, step, maxPoints = 400) {
    if (!Array.isArray(pts) || pts.length < 2) return [];
    let totalLen = 0;
    for (let i = 1; i < pts.length; i++) {
      totalLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    if (totalLen <= 1e-6) return [];
    const effStep = Math.max(step, totalLen / maxPoints);
    const out = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const segLen = Math.hypot(b.x - a.x, b.y - a.y);
      if (segLen <= 1e-6) continue;
      const count = Math.max(1, Math.ceil(segLen / effStep));
      for (let k = 1; k <= count; k++) {
        const t = k / count;
        out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
    return out;
  }

  /**
   * smartStroke 向けのプロシージャルブラシ質感（ジッター多重芯線 + 粒状かすれ）を描画する
   * @param {object} ctx
   * @param {Array<Array<{ x: number, y: number }>>} polylines
   * @param {object} style
   * @param {string} [overrideColor]
   */
  function drawSmartStrokeBrush(ctx, polylines, style, overrideColor) {
    if (!hasActiveSmartStroke(style) || !Array.isArray(polylines) || polylines.length === 0) {
      return;
    }
    const norm = normalizeStrokeStyle(style, undefined, overrideColor);
    const w = Math.max(1, Number(norm.strokeWidth) || 1);
    const color = norm.strokeColor;
    const profile = resolveSmartStrokeProfile(
      norm.smartStroke.strokeName,
      norm.smartStroke.parameterValues,
    );
    const rng = createSmartStrokeRng(
      hashSmartStrokeSeed(
        norm.smartStroke.strokeName,
        norm.smartStroke.randomSeed,
        norm.smartStroke.patternOffsetDistance,
      ),
    );
    const step = Math.max(2.5, Math.min(6, w * 0.55));
    const sampledLines = polylines
      .map((pl) => subdivideSmartPolyline(pl, step))
      .filter((pl) => pl.length >= 2);
    if (sampledLines.length === 0) return;

    const baseAlpha = Number.isFinite(Number(ctx.globalAlpha)) ? Number(ctx.globalAlpha) : 1;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    for (let pass = 0; pass < profile.passes; pass++) {
      const passScale = (pass === 0 ? 0.56 : 0.32) * (profile.widthSpread || 1);
      const passWidth = Math.max(1, w * passScale);
      ctx.lineWidth = passWidth;
      ctx.globalAlpha = baseAlpha * (pass === 0 ? profile.passAlpha : profile.passAlpha * 0.72);
      const maxJitter = w * profile.jitterRatio;

      for (const pl of sampledLines) {
        ctx.beginPath();
        let penDown = false;
        for (let i = 0; i < pl.length; i++) {
          const prev = pl[Math.max(0, i - 1)];
          const next = pl[Math.min(pl.length - 1, i + 1)];
          const tx = next.x - prev.x;
          const ty = next.y - prev.y;
          const tLen = Math.hypot(tx, ty) || 1;
          const nx = -ty / tLen;
          const ny = tx / tLen;
          const biasScale = profile.angleBias
            ? 1 + profile.angleBias * Math.abs((tx * 0.707 + ty * 0.707) / tLen)
            : 1;
          const jitter = (rng() * 2 - 1) * maxJitter * biasScale;
          const px = pl[i].x + nx * jitter;
          const py = pl[i].y + ny * jitter;

          if (!penDown) {
            ctx.moveTo(px, py);
            penDown = true;
          } else if (i < pl.length - 1 && rng() < profile.gapProb) {
            // 紙目の引っかかりによる微細な途切れ
            ctx.moveTo(px, py);
          } else {
            ctx.lineTo(px, py);
          }
        }
        ctx.stroke();
      }
    }

    if (profile.grainDensity > 0 && typeof ctx.rect === "function") {
      ctx.globalAlpha = baseAlpha * 0.3;
      ctx.beginPath();
      for (const pl of sampledLines) {
        for (let i = 0; i < pl.length; i++) {
          if (rng() > profile.grainDensity) continue;
          const prev = pl[Math.max(0, i - 1)];
          const next = pl[Math.min(pl.length - 1, i + 1)];
          const tx = next.x - prev.x;
          const ty = next.y - prev.y;
          const tLen = Math.hypot(tx, ty) || 1;
          const nx = -ty / tLen;
          const ny = tx / tLen;
          const spread = (rng() * 2 - 1) * w * 0.45;
          const r = Math.max(0.6, w * (0.1 + rng() * 0.14));
          const px = pl[i].x + nx * spread;
          const py = pl[i].y + ny * spread;
          ctx.rect(px - r, py - r, r * 2, r * 2);
        }
      }
      ctx.fill();
    }

    ctx.globalAlpha = baseAlpha;
    ctx.restore();
  }

  /**
   * ポリライン群の外接矩形を算出する
   * @param {Array<Array<{ x: number, y: number }>>} polylines
   * @returns {{ minX: number, minY: number, maxX: number, maxY: number } | null}
   */
  function computePolylinesBounds(polylines) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const pl of polylines || []) {
      for (const pt of pl || []) {
        if (!Number.isFinite(pt?.x) || !Number.isFinite(pt?.y)) continue;
        if (pt.x < minX) minX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y > maxY) maxY = pt.y;
      }
    }
    if (!Number.isFinite(minX)) return null;
    return { minX, minY, maxX, maxY };
  }

  /**
   * 塗りつぶし矢尻等の閉領域に smartStroke（チョーク等の粒状かすれと輪郭ブラシ）を描画する
   * 呼び出し前に ctx 上で対象パスがトレース済みである前提
   * @param {object} ctx
   * @param {Array<Array<{ x: number, y: number }>>} polylines
   * @param {object} style
   * @param {string} [overrideColor]
   * @returns {boolean}
   */
  function drawSmartStrokeFilledRegion(ctx, polylines, style, overrideColor) {
    if (!hasActiveSmartStroke(style) || !Array.isArray(polylines) || polylines.length === 0) {
      return false;
    }
    const bounds = computePolylinesBounds(polylines);
    if (!bounds) return false;
    const bw = Math.max(0, bounds.maxX - bounds.minX);
    const bh = Math.max(0, bounds.maxY - bounds.minY);
    if (bw <= 1e-6 && bh <= 1e-6) return false;

    const norm = normalizeStrokeStyle(style, undefined, overrideColor);
    const w = Math.max(1.5, Number(norm.strokeWidth) || 2);
    const color = norm.strokeColor;
    const profile = resolveSmartStrokeProfile(
      norm.smartStroke.strokeName,
      norm.smartStroke.parameterValues,
    );
    const rng = createSmartStrokeRng(
      hashSmartStrokeSeed(
        norm.smartStroke.strokeName,
        norm.smartStroke.randomSeed,
        norm.smartStroke.patternOffsetDistance,
      ) ^ 0x9e3779b9,
    );
    const baseAlpha = Number.isFinite(Number(ctx.globalAlpha)) ? Number(ctx.globalAlpha) : 1;

    ctx.save();
    if (typeof ctx.clip === "function") {
      ctx.clip();
    }
    ctx.fillStyle = color;
    ctx.globalAlpha = baseAlpha * Math.max(0.28, 0.56 - profile.gapProb * 1.4);
    ctx.fill();

    if (typeof ctx.rect === "function") {
      const cell = Math.max(1.3, Math.min(2.2, w * 0.25), Math.max(bw, bh) / 36);
      const skipProb = Math.min(0.45, profile.gapProb * 1.4);
      ctx.globalAlpha = baseAlpha * 0.88;
      ctx.beginPath();
      for (let gy = bounds.minY; gy <= bounds.maxY; gy += cell) {
        for (let gx = bounds.minX; gx <= bounds.maxX; gx += cell) {
          if (rng() < skipProb) continue;
          const jx = (rng() * 2 - 1) * cell * 0.35;
          const jy = (rng() * 2 - 1) * cell * 0.35;
          const rw = cell * (0.65 + rng() * 0.5);
          const rh = cell * (0.65 + rng() * 0.5);
          ctx.rect(gx + jx, gy + jy, rw, rh);
        }
      }
      ctx.fill();
    }
    ctx.restore();
    ctx.globalAlpha = baseAlpha;

    const edgeWidth = Math.max(1.5, Math.min(w * 0.45, 4));
    drawSmartStrokeBrush(
      ctx,
      polylines,
      { ...norm, strokeWidth: edgeWidth, strokeColor: color },
      color,
    );
    return true;
  }

  /**
   * ctx 上でトレース済みの現行パスに対し、通常線・破線・smartStroke ブラシを一貫して描画する
   * @param {object} ctx
   * @param {object | null | undefined} style
   * @param {() => Array<Array<{ x: number, y: number }>>} [getPolylinesFn]
   * @param {number} [overrideWidth]
   * @param {string} [overrideColor]
   */
  function strokeCurrentPath(ctx, style, getPolylinesFn, overrideWidth, overrideColor) {
    const norm = normalizeStrokeStyle(style, overrideWidth, overrideColor);
    const hasDash = Boolean(resolveStrokeDash(norm));
    applyStrokeStyle(ctx, norm);
    if (hasActiveSmartStroke(norm) && typeof getPolylinesFn === "function") {
      const prevAlpha = Number.isFinite(Number(ctx.globalAlpha)) ? Number(ctx.globalAlpha) : 1;
      ctx.save();
      ctx.globalAlpha = prevAlpha * 0.2;
      ctx.stroke();
      ctx.restore();
      ctx.globalAlpha = prevAlpha;
      if (hasDash) clearStrokeDash(ctx);
      drawSmartStrokeBrush(ctx, getPolylinesFn(), norm, norm.strokeColor);
    } else {
      ctx.stroke();
      if (hasDash) clearStrokeDash(ctx);
    }
  }

  /**
   * 矩形枠に対して通常線・破線・smartStroke ブラシを一貫して描画する
   * @param {object} ctx
   * @param {number} x
   * @param {number} y
   * @param {number} w
   * @param {number} h
   * @param {object | null | undefined} style
   * @param {number} [overrideWidth]
   * @param {string} [overrideColor]
   */
  function drawFrameBorder(
    ctx,
    rx,
    ry,
    absW,
    absH,
    frame,
    strokeColor,
    strokeWidth,
    tracePathFn = null,
  ) {
    if (!frame?.frameName || absW <= 0 || absH <= 0) return false;
    const scale = Number.isFinite(Number(frame.assetScale)) && Number(frame.assetScale) > 0
      ? Number(frame.assetScale)
      : 1;
    const w = Math.max(2, (Number(strokeWidth) || 3) * scale * 1.5);
    const color = strokeColor || "#1f2937";
    const name = String(frame.frameName).toLowerCase();
    const baseAlpha = Number.isFinite(Number(ctx.globalAlpha)) ? Number(ctx.globalAlpha) : 1;
    const cx = rx + absW / 2;
    const cy = ry + absH / 2;

    const strokeContour = (inset = 0) => {
      if (inset > 0 && (absW <= inset * 2 || absH <= inset * 2)) return;
      if (typeof tracePathFn === "function") {
        if (inset > 0) {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.scale((absW - inset * 2) / absW, (absH - inset * 2) / absH);
          ctx.translate(-cx, -cy);
          tracePathFn();
          ctx.restore();
        } else {
          tracePathFn();
        }
        ctx.stroke();
      } else {
        ctx.strokeRect(rx + inset, ry + inset, absW - inset * 2, absH - inset * 2);
      }
    };

    ctx.save();
    if (/shadow|formal|drop/.test(name)) {
      ctx.shadowColor = "rgba(0, 0, 0, 0.28)";
      ctx.shadowBlur = Math.max(3, w * 1.2);
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = Math.max(2, w * 0.45);
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = w;
      strokeContour(0);
      clearCanvasShadow(ctx);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, w * 0.25);
      strokeContour(0);
    } else if (/double|headline|ruled|classic/.test(name)) {
      ctx.strokeStyle = color;
      ctx.lineWidth = w;
      strokeContour(0);
      const inset = Math.max(2, w * 1.3);
      ctx.lineWidth = Math.max(1, w * 0.45);
      strokeContour(inset);
    } else {
      ctx.strokeStyle = color;
      ctx.lineWidth = w;
      strokeContour(0);
      const inset = Math.max(1.5, w * 0.8);
      ctx.globalAlpha = baseAlpha * 0.45;
      ctx.lineWidth = Math.max(1, w * 0.35);
      strokeContour(inset);
    }
    ctx.globalAlpha = baseAlpha;
    ctx.restore();
    return true;
  }

  function strokeRectWithStyle(ctx, x, y, w, h, style, overrideWidth, overrideColor) {
    const norm = normalizeStrokeStyle(style, overrideWidth, overrideColor);
    if (norm.frame?.frameName) {
      drawFrameBorder(ctx, x, y, w, h, norm.frame, norm.strokeColor, norm.strokeWidth);
      return;
    }
    if (hasActiveSmartStroke(norm)) {
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      strokeCurrentPath(
        ctx,
        norm,
        () => [[
          { x, y },
          { x: x + w, y },
          { x: x + w, y: y + h },
          { x, y: y + h },
          { x, y },
        ]],
      );
      return;
    }
    const hasDash = Boolean(resolveStrokeDash(norm));
    applyStrokeStyle(ctx, norm);
    ctx.strokeRect(x, y, w, h);
    if (hasDash) clearStrokeDash(ctx);
  }

  /**
   * 放射グラデーションの start/end (TSD.TransformGradientArchive) を描画ボックスへ写像する
   */
  function mapGradientPoint(pt, rx, ry, absW, absH, baseNaturalSize) {
    const natW = Number(baseNaturalSize?.width);
    const natH = Number(baseNaturalSize?.height);
    const sx = Number.isFinite(natW) && natW > 0 ? absW / natW : absW;
    const sy = Number.isFinite(natH) && natH > 0 ? absH / natH : absH;
    return { x: rx + Number(pt.x) * sx, y: ry + Number(pt.y) * sy };
  }

  function buildCanvasFillStyle(ctx, style, rx, ry, absW, absH) {
    const grad = style?.fillGradient;
    if (grad && Array.isArray(grad.stops) && grad.stops.length > 0) {
      const cx = rx + absW / 2;
      const cy = ry + absH / 2;
      let canvasGrad = null;
      if (grad.type === "radial" && typeof ctx.createRadialGradient === "function") {
        let x0 = cx;
        let y0 = cy;
        let r1 = Math.max(absW, absH) / 2;
        const s = grad.start;
        const e = grad.end;
        if (s && e && [s.x, s.y, e.x, e.y].every((n) => Number.isFinite(n))) {
          const p0 = mapGradientPoint(s, rx, ry, absW, absH, grad.baseNaturalSize);
          const p1 = mapGradientPoint(e, rx, ry, absW, absH, grad.baseNaturalSize);
          x0 = p0.x;
          y0 = p0.y;
          r1 = Math.hypot(p1.x - x0, p1.y - y0);
          if (!(r1 > 0)) r1 = Math.max(absW, absH) / 2;
        }
        canvasGrad = ctx.createRadialGradient(x0, y0, 0, x0, y0, r1);
      } else if (typeof ctx.createLinearGradient === "function") {
        const rawAngle = Number(grad.angle || 0);
        const rad = Math.abs(rawAngle) > Math.PI * 2 + 0.01 ? (rawAngle * Math.PI) / 180 : rawAngle;
        const r = Math.hypot(absW, absH) / 2;
        const dx = Math.cos(rad) * r;
        const dy = Math.sin(rad) * r;
        canvasGrad = ctx.createLinearGradient(cx - dx, cy + dy, cx + dx, cy - dy);
      }
      const gOpacity = Number.isFinite(grad.opacity) ? grad.opacity : 1;
      if (canvasGrad) {
        for (const st of grad.stops) {
          canvasGrad.addColorStop(st.fraction, multiplyColorAlpha(st.color, gOpacity));
        }
        return canvasGrad;
      }
      return multiplyColorAlpha(grad.stops[0].color, gOpacity);
    }
    return style?.fillColor || null;
  }

  function drawBitmapWithTechnique(ctx, bitmap, fillImage, rx, ry, absW, absH) {
    if (!bitmap || absW <= 0 || absH <= 0) return;
    const tech = Number(fillImage?.technique ?? 3);
    const imgW = Number(bitmap.width || fillImage?.fillWidth || absW) || absW;
    const imgH = Number(bitmap.height || fillImage?.fillHeight || absH) || absH;
    if (tech === 1) {
      ctx.drawImage(bitmap, rx, ry, absW, absH);
    } else if (tech === 2) {
      const tileW = Math.max(8, Number(fillImage?.fillWidth) || imgW);
      const tileH = Math.max(8, Number(fillImage?.fillHeight) || imgH);
      for (let ty = ry; ty < ry + absH; ty += tileH) {
        for (let tx = rx; tx < rx + absW; tx += tileW) {
          ctx.drawImage(bitmap, tx, ty, tileW, tileH);
        }
      }
    } else if (tech === 0) {
      const dx = rx + (absW - imgW) / 2;
      const dy = ry + (absH - imgH) / 2;
      ctx.drawImage(bitmap, dx, dy, imgW, imgH);
    } else if (tech === 4) {
      const s = Math.min(absW / imgW, absH / imgH);
      const dw = imgW * s;
      const dh = imgH * s;
      ctx.drawImage(bitmap, rx + (absW - dw) / 2, ry + (absH - dh) / 2, dw, dh);
    } else {
      const s = Math.max(absW / imgW, absH / imgH);
      const dw = imgW * s;
      const dh = imgH * s;
      ctx.drawImage(bitmap, rx + (absW - dw) / 2, ry + (absH - dh) / 2, dw, dh);
    }
    if (fillImage?.tint) {
      ctx.save();
      ctx.fillStyle = fillImage.tint;
      ctx.fillRect(rx, ry, absW, absH);
      ctx.restore();
    }
  }

  /**
   * 要素の下方に3スライス垂直反転・フェード付きの反射パスを描画する (図形・画像で共通利用)
   * @param {object} ctx
   * @param {object | null | undefined} reflection
   * @param {number} rx
   * @param {number} ry
   * @param {number} absW
   * @param {number} absH
   * @param {() => void} drawContentFn
   */
  function drawBoxReflection(ctx, reflection, rx, ry, absW, absH, drawContentFn) {
    if (!reflection || typeof reflection !== "object") return;
    const rawOpacity = Number(reflection.opacity);
    const reflOpacity = Number.isFinite(rawOpacity) ? Math.min(1, Math.max(0, rawOpacity)) : 0;
    if (reflOpacity <= 0) return;
    const slices = 3;
    const sliceH = absH / slices;
    const baseAlpha = Number(ctx.globalAlpha) || 1;
    ctx.save();
    ctx.beginPath();
    ctx.rect(rx, ry + absH, absW, absH);
    ctx.clip();
    for (let i = 0; i < slices; i++) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(rx, ry + absH + i * sliceH, absW, sliceH + 0.5);
      ctx.clip();
      ctx.translate(0, 2 * (ry + absH));
      ctx.scale(1, -1);
      ctx.globalAlpha = baseAlpha * reflOpacity * (0.45 - 0.13 * i);
      clearCanvasShadow(ctx);
      drawContentFn();
      ctx.restore();
    }
    ctx.globalAlpha = baseAlpha;
    ctx.restore();
  }

  renderer.box = {
    withBoxFrame,
    multiplyColorAlpha,
    applyCanvasShadow,
    clearCanvasShadow,
    drawBoxShadowUnderlay,
    normalizeStrokeStyle,
    smartStrokeDashPattern,
    patternedStrokeDashPattern,
    hasActiveSmartStroke,
    drawSmartStrokeBrush,
    drawSmartStrokeFilledRegion,
    drawFrameBorder,
    resolveStrokeDash,
    applyStrokeStyle,
    clearStrokeDash,
    strokeCurrentPath,
    strokeRectWithStyle,
    mapGradientPoint,
    buildCanvasFillStyle,
    drawBitmapWithTechnique,
    drawBoxReflection,
  };
})();
