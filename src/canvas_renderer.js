// src/canvas_renderer.js — リッチ Keynote シーン（グループ・曲線矢印・文字ラン・透過枠・表）を 2D Canvas へ高精細描画

(() => {
  const root = globalThis.Key2Pdf ?? (globalThis.Key2Pdf = {});

  const DEFAULT_MAX_RENDER_WIDTH = 1920;
  const DEFAULT_JPEG_QUALITY = 0.92;
  const SANS_FONT_STACK =
    '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", "Noto Sans JP", system-ui, sans-serif';
  const SERIF_FONT_STACK =
    '"Hiragino Mincho ProN", "Yu Mincho", "MS PMincho", "Times New Roman", "Noto Serif JP", Georgia, serif';
  const ROUNDED_FONT_STACK =
    '"Hiragino Maru Gothic ProN", "Hiragino Sans", "Yu Gothic", "Meiryo", "Noto Sans JP", system-ui, sans-serif';
  const MONO_FONT_STACK =
    '"Menlo", "Monaco", "SFMono-Regular", "Consolas", "Noto Sans Mono CJK JP", monospace';

  const POSTSCRIPT_FAMILY_MAP = [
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

  function isMonoFont(fontName) {
    return /menlo|monaco|courier|consolas|sfmono|sourcecodepro|firacode|jetbrains|inconsolata|udevgothic|cica|ricty|hackgen|bizud.*gothic|mono/i
      .test(String(fontName || ""));
  }

  function isSerifFont(fontName) {
    return /mincho|minpron|times|georgia|palatino|baskerville|garamond|cochin|serif/i
      .test(String(fontName || ""));
  }

  function isRoundedFont(fontName) {
    return /maru|round/i.test(String(fontName || ""));
  }

  function isCjkFont(fontName) {
    return /hira|hiragino|yugo|yumin|noto.*(?:jp|cjk|sc|tc|kr)|meiryo|gothic|mincho|osaka|toppan|tsukushi/i
      .test(String(fontName || ""));
  }

  function hasCjkChars(text) {
    return /[\u3000-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(String(text || ""));
  }

  function resolveFontWeight(run) {
    if (run?.bold) return "700";
    const fn = String(run?.fontName || "");
    if (/(?:bold|heavy|black|extrab|ultrab|-w[7-9]\b)/i.test(fn)) return "700";
    if (/(?:semibold|demibold|-w[56]\b)/i.test(fn)) return "600";
    if (/(?:medium|-w4\b)/i.test(fn)) return "500";
    if (/(?:light|thin|ultralight|-w[12]\b)/i.test(fn)) return "300";
    return "";
  }

  function resolveCssFamilyStack(fontName) {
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
    const baseName = raw.replace(
      /[-_](?:Regular|Bold|Italic|Oblique|Medium|Light|Semibold|W\d+).*$/i,
      "",
    )
      .replace(/PS(?:MT|BoldMT|ItalicMT)?$/i, "")
      .replace(/[^A-Za-z0-9\s\-_]/g, "")
      .trim();
    return baseName ? `"${baseName}", ${fallback}` : fallback;
  }

  function buildFont(run) {
    const baseSize = Math.max(10, Number(run?.fontSize) || 22);
    const fontSize = run?.superscript === 1 || run?.superscript === 2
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

  /**
   * buildFont と同じ規則で、ランの実効フォントサイズを返す (上付き/下付きは縮小適用済み)
   * @param {object} run
   * @returns {number}
   */
  function effectiveRunFontSize(run) {
    const base = Math.max(10, Number(run?.fontSize) || 22);
    return run?.superscript === 1 || run?.superscript === 2
      ? Math.max(8, Math.round(base * 0.65))
      : base;
  }

  // プロポーショナル詰め (palt) 対象の全角括弧・句読点
  // 開き括弧は em の右半分、閉じ括弧・句読点は em の左半分に実インクがあるため、
  // アドバンスを半分に詰めても見た目の重なりが生じない
  const PALT_OPEN_CHARS = "（「『【〔〈《";
  const PALT_CLOSE_CHARS = "）」』】〕〉》、。";

  /**
   * 全角括弧・句読点 (palt 詰め対象) かどうか
   * @param {string} ch
   * @returns {boolean}
   */
  function isPaltChar(ch) {
    return PALT_OPEN_CHARS.includes(ch) || PALT_CLOSE_CHARS.includes(ch);
  }

  /**
   * 1 文字の自然幅を取得する (charCache があればキャッシュ経由)
   */
  function charWidthOf(ctx, font, ch, charCache) {
    if (!charCache) return Number(ctx.measureText(ch).width) || 0;
    const key = `${font}\0${ch}`;
    let w = charCache.get(key);
    if (w === undefined) {
      w = Number(ctx.measureText(ch).width) || 0;
      charCache.set(key, w);
    }
    return w;
  }

  /**
   * ラン文字列の描画幅を返す。tracking (フォントサイズに対する em 比率) の加算と
   * palt 対象文字の半詰めを measureText の自然幅に織り込む
   * @param {object} ctx
   * @param {object} run
   * @param {string} text
   * @param {Map<string, number>} [charCache]
   * @returns {number}
   */
  function measureRunText(ctx, run, text, charCache) {
    const str = String(text || "");
    if (!str) return 0;
    let w = Number(ctx.measureText(str).width) || 0;
    const chars = Array.from(str);
    const tracking = Number(run?.tracking) || 0;
    if (tracking !== 0) {
      // TSWP の tracking は fontSize に対する比率 (0.05 = +5% em) なので glyph ごとに加算する
      w += tracking * effectiveRunFontSize(run) * chars.length;
    }
    for (const ch of chars) {
      if (isPaltChar(ch)) w -= 0.5 * charWidthOf(ctx, ctx.font, ch, charCache);
    }
    return w;
  }

  /**
   * 現在位置 pos より大きい次のタブストップを返す (なければ null)
   * @param {number} pos
   * @param {Array<{ pos: number, alignment: number, leader: string }> | null} tabs
   * @returns {number | null}
   */
  function nextTabStop(pos, tabs) {
    if (Array.isArray(tabs)) {
      let best = null;
      for (const t of tabs) {
        const p = Number(t?.pos);
        if (Number.isFinite(p) && p > pos && (best === null || p < best)) best = p;
      }
      return best;
    }
    return null;
  }

  /**
   * タブのアドバンス幅を返す。次のタブストップ > pos、なければデフォルトタブ間隔にフォールバック
   * @param {number} pos 行頭からの現在位置
   * @param {Array<{ pos: number, alignment: number, leader: string }> | null} tabs
   * @param {number} defaultTabStops
   * @param {number} fontSize
   * @returns {number}
   */
  function tabAdvanceWidth(pos, tabs, defaultTabStops, fontSize) {
    const stop = nextTabStop(pos, tabs);
    if (stop !== null) return Math.max(0, stop - pos);
    const interval = Number.isFinite(defaultTabStops) && defaultTabStops > 0
      ? defaultTabStops
      : Math.max(24, (Number(fontSize) || 24) * 3);
    return (Math.floor(pos / interval) + 1) * interval - pos;
  }

  function toCanvasRadians(angleDegrees) {
    return (-(Number(angleDegrees) || 0) * Math.PI) / 180;
  }

  function clamp01(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return 1;
    return Math.min(1, Math.max(0, v));
  }

  /**
   * 描画アイテムの有効不透明度 = 自身の style opacity × グループ継承 opacity
   * @param {number} ownOpacity
   * @param {number} inheritedOpacity
   * @returns {number}
   */
  function effectiveOpacity(ownOpacity, inheritedOpacity) {
    return clamp01(ownOpacity ?? 1) * clamp01(inheritedOpacity ?? 1);
  }

  /**
   * テキスト 1 行のローカル座標 (lineStartX, baselineY) を、ブロック回転
   * (center 周りに toCanvasRadians(angleDeg)) 後のシーン座標へ変換する。
   * ctx.translate(cx,cy) → ctx.rotate(rad) → ctx.translate(-cx,-cy) と同じ写像
   */
  function rotatePointAround(x, y, cx, cy, angleDeg) {
    const rad = toCanvasRadians(angleDeg);
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const dx = x - cx;
    const dy = y - cy;
    return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
  }

  function resolveReadableColor(rawColor) {
    // 文字色はデータ通りの色をそのまま使う。背景なしの淡色文字を自動で暗転させない
    // (デザイン上意図された薄いグレー文字まで暗くなるのを防ぐ)
    return String(rawColor || "#000000");
  }

  function cubicAxisBounds(p0, p1, p2, p3) {
    const a = p3 - 3 * p2 + 3 * p1 - p0;
    const b = p2 - 2 * p1 + p0;
    const c = p1 - p0;
    const ts = [0, 1];
    if (Math.abs(a) < 1e-12) {
      if (Math.abs(b) > 1e-12) {
        const t = -c / (2 * b);
        if (t > 0 && t < 1) ts.push(t);
      }
    } else {
      const disc = b * b - a * c;
      if (disc >= 0) {
        const s = Math.sqrt(disc);
        const t1 = (-b + s) / a;
        const t2 = (-b - s) / a;
        if (t1 > 0 && t1 < 1) ts.push(t1);
        if (t2 > 0 && t2 < 1) ts.push(t2);
      }
    }
    let min = Infinity;
    let max = -Infinity;
    for (const t of ts) {
      const mt = 1 - t;
      const v = mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return [min, max];
  }

  function computeLineEndBounds(elements) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let cx = 0;
    let cy = 0;
    let sx = 0;
    let sy = 0;
    let pointCount = 0;

    const expand = (x, y) => {
      pointCount++;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    };

    for (const el of elements || []) {
      const t = Number(el.type);
      const pts = el.points || [];
      if (t === 1 && pts[0]) {
        cx = Number(pts[0].x || 0);
        cy = Number(pts[0].y || 0);
        sx = cx;
        sy = cy;
        expand(cx, cy);
      } else if (t === 2 && pts[0]) {
        cx = Number(pts[0].x || 0);
        cy = Number(pts[0].y || 0);
        expand(cx, cy);
      } else if (t === 3 && pts.length >= 2) {
        const x1 = Number(pts[0].x || 0);
        const y1 = Number(pts[0].y || 0);
        const x2 = Number(pts[1].x || 0);
        const y2 = Number(pts[1].y || 0);
        const [lx, hx] = cubicAxisBounds(
          cx,
          cx + (2 / 3) * (x1 - cx),
          x2 + (2 / 3) * (x1 - x2),
          x2,
        );
        const [ly, hy] = cubicAxisBounds(
          cy,
          cy + (2 / 3) * (y1 - cy),
          y2 + (2 / 3) * (y1 - y2),
          y2,
        );
        expand(lx, ly);
        expand(hx, hy);
        cx = x2;
        cy = y2;
      } else if (t === 4 && pts.length >= 3) {
        const x1 = Number(pts[0].x || 0);
        const y1 = Number(pts[0].y || 0);
        const x2 = Number(pts[1].x || 0);
        const y2 = Number(pts[1].y || 0);
        const x3 = Number(pts[2].x || 0);
        const y3 = Number(pts[2].y || 0);
        const [lx, hx] = cubicAxisBounds(cx, x1, x2, x3);
        const [ly, hy] = cubicAxisBounds(cy, y1, y2, y3);
        expand(lx, ly);
        expand(hx, hy);
        cx = x3;
        cy = y3;
      } else if (t === 5) {
        cx = sx;
        cy = sy;
      }
    }

    if (pointCount < 2) return null;
    const width = Math.max(0, maxX - minX);
    const height = Math.max(0, maxY - minY);
    if (width <= 1e-4 && height <= 1e-4) return null;
    return { minX, minY, maxX, maxY, width, height };
  }

  function resolveLineEndGeometry(lineEnd, strokeWidth) {
    if (!lineEnd) return null;
    const bounds = computeLineEndBounds(lineEnd.elements);
    if (bounds) {
      // TSD.LineEndArchive の path は +Y が進行方向、endPoint が軸線との接続基準点
      const maxDim = Math.max(bounds.width, bounds.height, 1);
      // 矢尻の長辺スパンは線幅に比例させ、極細線 (1-2px) でも視認できるよう下限 11px を設ける。
      // 太線 (6-12px) では線幅の 3.6 倍で頭が大きすぎず小さすぎない比率になる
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
      // セットバックは常に (tipY - endY) から導く。open arrow (endPoint が先端頂点) や
      // T バー (endPoint がバー上) は tipY - endY = 0 となり軸線は先端まで伸びる一方、
      // 中空の閉形状 (hollow circle / hollow diamond など isFilled: false, endPoint が基部)
      // では endPoint までセットバックし、軸線が中空内部を横切らないようにする
      const isFilled = lineEnd.isFilled !== false;
      const rawSetback = Math.max(0, (tipY - endY) * scale);
      // 塗りつぶし矢尻の接続境界でサブピクセル隙間が出ないよう最小限 (0.5px) の重なりを残す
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

  function drawArrowHead(ctx, tipX, tipY, dirAngleRad, lineEnd, strokeColor, strokeWidth) {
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
    ctx.fillStyle = strokeColor || "#000000";
    if (lineEnd.isFilled !== false) {
      ctx.fill();
    } else {
      ctx.strokeStyle = strokeColor || "#000000";
      ctx.lineWidth = Math.max(1.5, Number(strokeWidth) || 2);
      ctx.lineJoin = lineEnd.lineJoin === 1 ? "round" : lineEnd.lineJoin === 2 ? "bevel" : "miter";
      ctx.lineCap = "round";
      ctx.stroke();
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

  /**
   * 接続線パス要素を始点/終点図形 (fromBounds / toBounds) の移動へ追従させて再計算する。
   * 端点は移動後ボックス中心へスナップし、それ以外の全点 (ベジェ制御点・中間点) は
   * 旧弦 p0Old->pLastOld 上の along/perp 成分を新弦 p0New->pLastNew へ写像する
   * (recalibrateMovedHandle と同じ弦フレーム写像を全点に適用)。
   * along 成分は弦長比 L2/L1 でスケールされるため、ベジェの弧長比 (パラメータ比) と
   * 端点での接線方向が保持されたまま曲線全体が追従する。写像はアフィンなので
   * 曲線上の点 B(t) も点ごとに正しく写像される。
   * @param {Array<object>} elements パス要素 (相対座標)
   * @param {number} originX
   * @param {number} originY
   * @param {object | null} fromBounds
   * @param {object | null} toBounds
   * @returns {Array<object> | null} 移動が無い場合は null、追従ありの場合は再計算済み要素
   */
  function recalibrateConnectionElements(elements, originX, originY, fromBounds, toBounds) {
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
    const p0New = fromCenter && Math.hypot(fromCenter.x - p0Old.x, fromCenter.y - p0Old.y) > 5
      ? fromCenter
      : p0Old;
    const pLastNew = toCenter && Math.hypot(toCenter.x - pLastOld.x, toCenter.y - pLastOld.y) > 5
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
      // fromBounds/toBounds の追従再計算 (recalibrateConnectionElements) 済みの点を受け取る
      const p0 = { x: originX + points[0].x, y: originY + points[0].y };
      const p1 = { x: originX + points[1].x, y: originY + points[1].y };
      const p2 = { x: originX + points[2].x, y: originY + points[2].y };

      // Keynote の 3 点接続線では中央点 p1 が曲線上の t=0.5 通過点 B(0.5) を表すため、
      // 二次ベジェ制御点 C = 2*p1 - 0.5*(p0 + p2) へ変換して評価する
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

  // 接続線の曲線要素 (type 3 / type 4) をポリライン近似するときの 1 セグメントあたりの分割数
  const CONNECTION_CURVE_SAMPLES = 40;

  /**
   * 接続線パス要素 (TSP.Path 相当) をポリラインへサンプリングする。
   * type 1: moveTo, type 2: lineTo, type 3: quadCurveTo (制御点+終点),
   * type 4: curveTo (制御点x2+終点), type 5: closeSubpath (接続線では無視)
   */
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
        // 2次ベジェ (TSP.Path.ElementType quadCurveTo): 現在点 -> 制御点 pts[0] -> 終点 pts[1]
        // Canvas2D の quadraticCurveTo と同じ評価式 B(u) = (1-u)^2*p0 + 2(1-u)u*c + u^2*p1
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
        // 3次ベジェ (TSP.Path.ElementType curveTo): 現在点 -> 制御点 pts[0] -> 制御点 pts[1] -> 終点 pts[2]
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

  /**
   * サンプリング済み接続線ポリラインの端点における矢尻の向き (角度) を返す。
   * ベジェを密にサンプリングしているため端点直近の評価点対がほぼ接線方向をなすが、
   * 端点と一致する評価点 (距離 <= 1e-6) しか無いと角度が NaN になるため、
   * 端点と一致しない最初の評価点 q を採る。返り値は「内側の評価点 q -> 端点」の方向、
   * すなわち始点側ではパスの逆向き、終点側では進行方向 (どちらも端点から外向き)。
   * @param {Array<{x:number,y:number}>} points
   * @param {boolean} atStart true なら始点側、false なら終点側
   */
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

    // パス要素は naturalSize 座標系で保持されるため、実フレーム (item.width/height) へスケールする
    // (traceShapePath と同じ absW/natW スケール。接続線は通常 naturalSize==フレームサイズ)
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

    // 始点/終点図形 (fromBounds/toBounds) が移動していれば、端点スナップ + 制御点の弦フレーム追従で
    // 曲線 (type 3 / type 4) ・多点ポリラインをまとめて再計算する
    const recalibrated = recalibrateConnectionElements(
      elements,
      item.x,
      item.y,
      item.fromBounds,
      item.toBounds,
    );
    if (recalibrated) elements = recalibrated;

    const pts = elements.flatMap((el) => el.points || []);
    if (pts.length < 2) return;

    const style = item.shapeStyle || {};
    const strokeWidth = Math.max(1.5, Number(style.strokeWidth) || 3);
    const strokeColor = style.strokeColor || "#000000";
    const hasCubicOrMulti = elements.some((el) => Number(el.type) === 4 || Number(el.type) === 3) ||
      pts.length >= 4;

    let sampled = [];
    if (hasCubicOrMulti) {
      const raw = sampleConnectionElementPoints(elements, item.x, item.y);
      let s0 = 0;
      if (item.fromBounds) {
        while (
          s0 < raw.length - 1 && isPointInsideBox(raw[s0].x, raw[s0].y, item.fromBounds, 1.5)
        ) {
          s0++;
        }
      }
      let s1 = raw.length - 1;
      if (item.toBounds) {
        while (s1 > s0 && isPointInsideBox(raw[s1].x, raw[s1].y, item.toBounds, 1.5)) {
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
          if (!isPointInsideBox(pt.x, pt.y, item.fromBounds, 1.5)) break;
          startIdx++;
        }
      }
      let endIdx = steps;
      if (item.toBounds) {
        while (endIdx > startIdx) {
          const pt = evalPt(endIdx / steps);
          if (!isPointInsideBox(pt.x, pt.y, item.toBounds, 1.5)) break;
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

    ctx.save();
    const connOpacity = effectiveOpacity(style.opacity, item.inheritedOpacity);
    if (connOpacity < 1) {
      ctx.globalAlpha = connOpacity;
    }
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = style.headLineEnd || style.tailLineEnd ? "butt" : "round";
    ctx.lineJoin = "round";
    const connDash = resolveStrokeDash(style);
    if (connDash) {
      ctx.setLineDash(connDash);
    }
    if (strokePts.length >= 2) {
      ctx.beginPath();
      ctx.moveTo(strokePts[0].x, strokePts[0].y);
      for (let i = 1; i < strokePts.length; i++) {
        ctx.lineTo(strokePts[i].x, strokePts[i].y);
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);

    if (style.tailLineEnd) {
      const p0 = sampled[0];
      const angle = connectionEndTangentAngle(sampled, true);
      drawArrowHead(ctx, p0.x, p0.y, angle, style.tailLineEnd, strokeColor, strokeWidth);
    }
    if (style.headLineEnd) {
      const pEnd = sampled[sampled.length - 1];
      const angle = connectionEndTangentAngle(sampled, false);
      drawArrowHead(ctx, pEnd.x, pEnd.y, angle, style.headLineEnd, strokeColor, strokeWidth);
    }
    ctx.restore();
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
    if (!shadow) return;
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
   * smartStroke (TSD.SmartStrokeArchive) の strokeName から決定的な
   * かすれブラシ風 dash パターンを生成する (同名ストロークは同じパターンになる)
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
    const w = Math.max(1, Number(style.strokeWidth) || 1);
    const unit = Math.max(2, w * 0.8);
    const on = unit * (0.55 + (hash % 45) / 100); // 0.55..0.99
    const off = unit * (0.2 + ((hash >>> 7) % 55) / 100); // 0.20..0.74
    const seed = Number.isFinite(ss.randomSeed) ? Math.abs(Number(ss.randomSeed)) : 0;
    const phase = seed % 7;
    return [Number((on + phase).toFixed(3)), Number(off.toFixed(3))];
  }

  /**
   * 実効 dash パターンを解決する。明示 dashPattern があればそれを優先し、
   * 無ければ smartStroke のブラシ近似パターンを返す
   * @param {object} style
   * @returns {number[] | null}
   */
  function resolveStrokeDash(style) {
    if (Array.isArray(style?.dashPattern) && style.dashPattern.some((n) => Number(n) > 0)) {
      return style.dashPattern.filter((n) => Number(n) > 0).map(Number);
    }
    return smartStrokeDashPattern(style);
  }

  /**
   * 形状の下方に垂直反転・フェード付きの反射パスを描画する
   * (TSD.ReflectionArchive 由来の style.reflection が有効な場合のみ)
   */
  function drawShapeReflection(ctx, item, style, rx, ry, absW, absH) {
    const refl = style?.reflection;
    if (!refl || typeof refl !== "object") return;
    const reflOpacity = Math.min(1, Math.max(0, Number(refl.opacity ?? 1)));
    if (reflOpacity <= 0) return;
    const slices = 3;
    const sliceH = absH / slices;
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
      ctx.globalAlpha = (Number(ctx.globalAlpha) || 1) * reflOpacity * (0.45 - 0.13 * i);
      clearCanvasShadow(ctx);
      traceShapePath(ctx, item.pathInfo, rx, ry, absW, absH);
      const fillStyle = buildCanvasFillStyle(ctx, style, rx, ry, absW, absH);
      if (fillStyle) {
        ctx.fillStyle = fillStyle;
        ctx.fill();
      }
      if (Number(style.strokeWidth) > 0 && style.strokeColor) {
        ctx.strokeStyle = style.strokeColor;
        ctx.lineWidth = style.strokeWidth;
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  function drawBitmapWithTechnique(ctx, bitmap, fillImage, rx, ry, absW, absH) {
    if (!bitmap || absW <= 0 || absH <= 0) return;
    const tech = Number(fillImage?.technique ?? 3);
    const imgW = Number(bitmap.width || fillImage?.fillWidth || absW) || absW;
    const imgH = Number(bitmap.height || fillImage?.fillHeight || absH) || absH;
    if (tech === 1) {
      // Stretch
      ctx.drawImage(bitmap, rx, ry, absW, absH);
    } else if (tech === 2) {
      // Tile
      const tileW = Math.max(8, Number(fillImage?.fillWidth) || imgW);
      const tileH = Math.max(8, Number(fillImage?.fillHeight) || imgH);
      for (let ty = ry; ty < ry + absH; ty += tileH) {
        for (let tx = rx; tx < rx + absW; tx += tileW) {
          ctx.drawImage(bitmap, tx, ty, tileW, tileH);
        }
      }
    } else if (tech === 0) {
      // NaturalSize centered
      const dx = rx + (absW - imgW) / 2;
      const dy = ry + (absH - imgH) / 2;
      ctx.drawImage(bitmap, dx, dy, imgW, imgH);
    } else if (tech === 4) {
      // ScaleToFit
      const s = Math.min(absW / imgW, absH / imgH);
      const dw = imgW * s;
      const dh = imgH * s;
      ctx.drawImage(bitmap, rx + (absW - dw) / 2, ry + (absH - dh) / 2, dw, dh);
    } else {
      // ScaleToFill (default 3)
      const s = Math.max(absW / imgW, absH / imgH);
      const dw = imgW * s;
      const dh = imgH * s;
      ctx.drawImage(bitmap, rx + (absW - dw) / 2, ry + (absH - dh) / 2, dw, dh);
    }
  }

  /**
   * 放射グラデーションの start/end (TSD.TransformGradientArchive 由来) を
   * 描画ボックス (rx..rx+absW, ry..ry+absH) 上の絶対座標へ写像する
   * baseNaturalSize があれば自然サイズ座標としてスケールし、無ければ 0..1 正規化座標とみなす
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
        if (
          s && e &&
          [s.x, s.y, e.x, e.y].every((n) => Number.isFinite(n))
        ) {
          const p0 = mapGradientPoint(s, rx, ry, absW, absH, grad.baseNaturalSize);
          const p1 = mapGradientPoint(e, rx, ry, absW, absH, grad.baseNaturalSize);
          x0 = p0.x;
          y0 = p0.y;
          // TSD の end は外円周上の一点なので r1 は p0 との距離。
          // Canvas2D の (x1, y1) は外円の中心を指すため、内円と同じ (x0, y0) を渡す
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
        // 矢印の形状パラメータは pointPathSource.point (naturalSize 座標系の制御点) が運ぶ:
        // x = 矢頭の長さ (進行方向の先端から内側への距離), y = 軸の上下インセット。
        // naturalWidth/naturalHeight から absW/absH へスケールして使い、無い場合は固定比率にフォールバック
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
          // 右向き矢印
          ctx.moveTo(rx, ry + shaftInset);
          ctx.lineTo(rx + absW - headW, ry + shaftInset);
          ctx.lineTo(rx + absW - headW, ry);
          ctx.lineTo(rx + absW, ry + absH / 2);
          ctx.lineTo(rx + absW - headW, ry + absH);
          ctx.lineTo(rx + absW - headW, ry + absH - shaftInset);
          ctx.lineTo(rx, ry + absH - shaftInset);
        } else if (pathInfo.pointType === 0) {
          // 左向き矢印
          ctx.moveTo(rx, ry + absH / 2);
          ctx.lineTo(rx + headW, ry);
          ctx.lineTo(rx + headW, ry + shaftInset);
          ctx.lineTo(rx + absW, ry + shaftInset);
          ctx.lineTo(rx + absW, ry + absH - shaftInset);
          ctx.lineTo(rx + headW, ry + absH - shaftInset);
          ctx.lineTo(rx + headW, ry + absH);
        } else {
          // 双方向矢印 (10)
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
        // 5-point star
        const cx = rx + absW / 2;
        const cy = ry + absH / 2;
        // 星の内径比は pointPathSource.point と中心 (natW/2, natH/2) との距離から求める
        // (外周頂点は楕円上で正規化距離 1 なので、制御点の正規化距離がそのまま内径比になる)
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
        // Plus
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

  // maskPath / maskRect 共通のマスククリップ適用ヘルパ
  // マスク矩形 (mx, my, mw, mh) の中心で maskAngle 回転 → パス/矩形をクリップ →
  // 逆回転で座標系を元に戻す。clip() は既存クリップを現在の座標変換で切り取る
  // だけなので、逆回転しないと drawImage の画像本体まで maskAngle 分回転してしまう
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

    ctx.save();
    const shapeOpacity = effectiveOpacity(style.opacity, item.inheritedOpacity);
    if (shapeOpacity < 1) {
      ctx.globalAlpha = shapeOpacity;
    }
    if (item.angle) {
      const cx = x + w / 2;
      const cy = y + h / 2;
      ctx.translate(cx, cy);
      ctx.rotate(toCanvasRadians(item.angle));
      ctx.translate(-cx, -cy);
    }

    if (item.isLine || Math.abs(w) <= 1e-4 || Math.abs(h) <= 1e-4) {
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
        ctx.lineCap = "butt";
        const lineDash = resolveStrokeDash(style);
        if (lineDash) ctx.setLineDash(lineDash);
        if (lineLen > tailTrim + headTrim) {
          ctx.beginPath();
          ctx.moveTo(x + ux * tailTrim, y + uy * tailTrim);
          ctx.lineTo(x + lineW - ux * headTrim, y + lineH - uy * headTrim);
          ctx.stroke();
        }
        ctx.setLineDash([]);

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
          );
        }
      }
      ctx.restore();
      return;
    }

    const absW = Math.abs(w);
    const absH = Math.abs(h);
    const rx = w >= 0 ? x : x + w;
    const ry = h >= 0 ? y : y + h;

    if (item.pathInfo?.horizontalFlip || item.pathInfo?.verticalFlip) {
      const cx = rx + absW / 2;
      const cy = ry + absH / 2;
      ctx.translate(cx, cy);
      ctx.scale(item.pathInfo.horizontalFlip ? -1 : 1, item.pathInfo.verticalFlip ? -1 : 1);
      ctx.translate(-cx, -cy);
    }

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
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = strokeWidth;
      if (style.strokeCap) ctx.lineCap = style.strokeCap;
      if (style.strokeJoin) ctx.lineJoin = style.strokeJoin;
      if (Number.isFinite(style.miterLimit)) ctx.miterLimit = style.miterLimit;
      const shapeDash = resolveStrokeDash(style);
      if (shapeDash) ctx.setLineDash(shapeDash);
      ctx.stroke();
    }
    if (style.reflection && Number(style.reflection.opacity) > 0) {
      drawShapeReflection(ctx, item, style, rx, ry, absW, absH);
    }
    ctx.restore();
  }

  function measureFontMetrics(ctx, font, fontSize, hasCjk = true) {
    const prevBaseline = ctx.textBaseline;
    const sample = hasCjk ? "あMg" : "Mg";
    ctx.font = font;

    ctx.textBaseline = "top";
    const mTop = ctx.measureText(sample);

    ctx.textBaseline = "alphabetic";
    const mAlpha = ctx.measureText(sample);
    ctx.textBaseline = prevBaseline;

    const topToAlpha = Number.isFinite(mTop?.alphabeticBaseline) && mTop.alphabeticBaseline < 0
      ? -mTop.alphabeticBaseline
      : null;
    // 実フォントメトリクスをそのまま採用する。経験値範囲 (fontSize * 0.7..0.92 等) への
    // ハードクランプは行わず、メトリクスが取れない場合のみフォールバック値を使う
    const ascent = topToAlpha ?? (
      Number.isFinite(mAlpha?.fontBoundingBoxAscent) && mAlpha.fontBoundingBoxAscent > 0
        ? mAlpha.fontBoundingBoxAscent
        : Number.isFinite(mAlpha?.actualBoundingBoxAscent) && mAlpha.actualBoundingBoxAscent > 0
        ? mAlpha.actualBoundingBoxAscent
        : fontSize * 0.85
    );
    const descent =
      Number.isFinite(mAlpha?.fontBoundingBoxDescent) && mAlpha.fontBoundingBoxDescent >= 0
        ? mAlpha.fontBoundingBoxDescent
        : Number.isFinite(mAlpha?.actualBoundingBoxDescent) && mAlpha.actualBoundingBoxDescent >= 0
        ? mAlpha.actualBoundingBoxDescent
        : fontSize * 0.15;

    const actAsc = Number.isFinite(mAlpha?.actualBoundingBoxAscent) &&
        mAlpha.actualBoundingBoxAscent > 0
      ? mAlpha.actualBoundingBoxAscent
      : ascent;
    const actDesc = Number.isFinite(mAlpha?.actualBoundingBoxDescent) &&
        mAlpha.actualBoundingBoxDescent >= 0
      ? mAlpha.actualBoundingBoxDescent
      : descent;
    return {
      ascent,
      descent,
      actualRatio: fontSize > 0 ? (actAsc + actDesc) / fontSize : 1.0,
    };
  }

  function collectCharEntries(
    ctx,
    font,
    text,
    totalWidth,
    charCache,
    run,
    tabs,
    defaultTabStops,
    runStartPos = 0,
  ) {
    const chars = Array.from(String(text || ""));
    if (chars.length === 0) return [];
    ctx.font = font;
    const rawWidths = chars.map((ch) => charWidthOf(ctx, font, ch, charCache));
    // tracking (em 比率) を glyph ごとに加算し、palt 対象文字は半分に詰める
    const tracking = Number(run?.tracking) || 0;
    const trackExtra = tracking !== 0 ? tracking * effectiveRunFontSize(run) : 0;
    const adjWidths = chars.map((ch, i) => {
      if (ch === "\t") return 0;
      let w = rawWidths[i];
      if (run && isPaltChar(ch)) w *= 0.5;
      if (trackExtra !== 0) w += trackExtra;
      return w;
    });
    // タブのアドバンスは行頭からの累積位置 (runStartPos + ここまでの幅) で次のタブストップを求める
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

  function drawTableItem(ctx, table, textLines = null, charCache = new Map()) {
    const rows = table.rows || [];
    if (rows.length === 0) return;

    ctx.save();
    const tableOpacity = effectiveOpacity(1, table.inheritedOpacity);
    if (tableOpacity < 1) {
      ctx.globalAlpha = tableOpacity;
    }
    const colCount = Math.max(...rows.map((r) => r.length), 1);
    const totalW = table.width || 640;
    const colWidths = table.columnWidths?.length === colCount
      ? table.columnWidths
      : Array(colCount).fill(totalW / colCount);
    const defaultRowH = table.height ? table.height / rows.length : 36;
    const rowHeights = table.rowHeights?.length === rows.length
      ? table.rowHeights
      : Array(rows.length).fill(defaultRowH);

    const fontSize = table.fontSize || 24;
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

    let curY = table.y;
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
        const isZebra = alternating && !isHeader && r % 2 === 1;
        const cellFill = cellObj?.fillColor || customSt?.fillColor ||
          (isHeader ? "#e2e8f0" : isZebra ? table.bandedFillColor || "#e5e7eb" : "#ffffff");
        ctx.fillStyle = cellFill;
        ctx.fillRect(curX, curY, drawW, drawH);
        // 4辺別の独立した枠線 (borders: { top, right, bottom, left }) があれば辺ごとに描画する
        const cellBorders = customSt?.borders || cellObj?.borders || null;
        const hasSideBorders = Boolean(
          cellBorders &&
            (cellBorders.top || cellBorders.right || cellBorders.bottom || cellBorders.left),
        );
        if (hasSideBorders) {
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
          const padX = 8;
          const padY = 6;
          const contentW = Math.max(20, drawW - padX * 2);
          const contentH = Math.max(0, drawH - padY * 2);
          const laidOut = [];
          let yOff = 0;
          for (const para of paragraphs) {
            const lines = wrapStyledParagraph(ctx, para, contentW, cellFs, charCache);
            for (const line of lines) {
              const metrics = resolveLineSpacingMetrics(ctx, para, line, cellFs);
              laidOut.push({ ...line, ...metrics, yOffset: yOff, align: para.align || cellAlign });
              yOff += metrics.lineHeightPx;
            }
          }
          const firstLine = laidOut[0];
          const lastLine = laidOut[laidOut.length - 1];
          const inkTopOffset = firstLine.extraAboveBaseline;
          const inkBottom = lastLine.yOffset + lastLine.extraAboveBaseline + lastLine.lineAscent +
            lastLine.lineDescent;
          const inkHeight = Math.max(0, inkBottom - inkTopOffset);
          let startY = curY + padY;
          if (vAlign === "middle") {
            startY = curY + padY + Math.max(0, (contentH - inkHeight) / 2) - inkTopOffset;
          } else if (vAlign === "bottom") {
            startY = curY + padY + Math.max(0, contentH - inkBottom);
          }
          const contentLeft = curX + padX;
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
            drawStyledLineRuns(ctx, line, lineX, baselineY, textLines, charCache);
          }
        }
        curX += cw;
      }
      curY += rh;
    }
    ctx.restore();
  }

  const NO_LINE_START_RE =
    /^[、。，．・：；？！゛゜ゝゞヽヾー’”）〕］｝〉》」』】°′″℃％‰.,!?;:)\]}]/;
  const NO_LINE_END_RE = /^[（〔［｛〈《「『【‘“(\[{]/;

  function tokenizeRunText(text) {
    const tokens = [];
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
        while (j < str.length && /[A-Za-z0-9_'".,!?;:\-]/.test(str[j])) {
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

  /**
   * ラン配列をワードラップ・日本語禁則を考慮して描画行リストへ変換する
   */
  function wrapStyledParagraph(ctx, para, maxWidth, fallbackFontSize = 24, charCache = new Map()) {
    const baseRuns = para.runs || [];
    const defaultFs = Math.max(10, Number(para.fontSize) || Number(fallbackFontSize) || 24);
    if (baseRuns.length === 0) {
      return [{ runs: [], width: 0, maxFontSize: defaultFs, lineIndexInPara: 0 }];
    }

    const runs = para.listMarker
      ? [
        {
          ...baseRuns[0],
          text: para.listMarker,
          color: para.listMarkerColor || baseRuns[0].color,
          fontName: para.listMarkerFontName || baseRuns[0].fontName,
          underline: false,
          strikethru: false,
          backgroundColor: null,
          isListMarker: true,
        },
        ...baseRuns,
      ]
      : baseRuns;

    const firstLineIndent = Math.max(0, Number(para.firstLineIndent) || 0);
    const leftIndent = Math.max(0, Number(para.leftIndent) || 0);
    const rightIndent = Math.max(0, Number(para.rightIndent) || 0);
    const lineMaxWidth = (lineIdx) => {
      const indent = lineIdx === 0 ? firstLineIndent : leftIndent;
      return Math.max(20, maxWidth - indent - rightIndent);
    };

    const lines = [];
    let currentLineRuns = [];
    let currentLineWidth = 0;
    let currentMaxFs = 0;

    const paraTabs = Array.isArray(para.tabs) ? para.tabs : null;
    const paraDefaultTab = Number(para.defaultTabStops) || 0;

    const pushCurrentLine = () => {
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

    const appendPiece = (run, font, runFs, text, width) => {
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

    for (const run of runs) {
      const font = buildFont(run);
      ctx.font = font;
      const runFs = Math.max(10, Number(run.fontSize) || defaultFs);
      const tokens = tokenizeRunText(run.text);

      for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
        const tok = tokens[tIdx];
        if (tok.isBreak) {
          pushCurrentLine();
          continue;
        }

        // タブは次のタブストップ (行頭からの現在位置基準) まで進める
        if (tok.isTab) {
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

        const tokW = measureRunText(ctx, run, tok.text, charCache);
        const maxW = lineMaxWidth(lines.length);

        if (
          (currentLineWidth + tokW) > maxW &&
          currentLineRuns.length > 0
        ) {
          // 行頭スペースは折り返し時に捨てる
          if (tok.isSpace) {
            pushCurrentLine();
            continue;
          }

          // 日本語行頭禁則: 次トークンが行頭禁則文字なら直前1文字を追い出す
          let carriedText = "";
          let carriedRun = null;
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

        // 1単語だけで行幅を超える場合のみ文字単位で分割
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

        // 行末禁則: 現在の行末に開き括弧が来て次トークンが溢れそうな場合、次行へ送る
        if (
          NO_LINE_END_RE.test(tok.text) &&
          tIdx + 1 < tokens.length &&
          currentLineRuns.length > 0
        ) {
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

  function resolveLineSpacingMetrics(ctx, para, line, fallbackFontSize) {
    const runs = line.runs || [];
    const lineText = runs.map((r) => r.text || "").join("");
    const hasCjk = hasCjkChars(lineText);
    const hasMono = runs.length > 0
      ? runs.some((r) => isMonoFont(r?.fontName))
      : isMonoFont(para.fontName);
    const hasCjkFont = runs.length > 0
      ? runs.some((r) => isCjkFont(r?.fontName) && !isMonoFont(r?.fontName))
      : isCjkFont(para.fontName) && !isMonoFont(para.fontName);
    const hasCjkMono = runs.length > 0
      ? runs.some((r) => isCjkFont(r?.fontName) && isMonoFont(r?.fontName))
      : isCjkFont(para.fontName) && isMonoFont(para.fontName);
    const maxFs = Math.max(
      10,
      Number(line.maxFontSize) || Number(para.fontSize) || fallbackFontSize,
    );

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
      const fallbackFont = runs[0]?.font ||
        buildFont({ fontSize: maxFs, fontName: para.fontName });
      const m = measureFontMetrics(ctx, fallbackFont, maxFs, hasCjk || hasCjkFont);
      lineAscent = m.ascent > 0 ? m.ascent : maxFs * 0.85;
      lineDescent = m.descent >= 0 ? m.descent : maxFs * 0.15;
    }

    // CoreText / NSLayoutManager の基本行ボックス高さ (ascent + descent) と非スケール leading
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
      lineHeightPx = Math.max(maxFs * 0.5, scaledBase + leadingPx);
    }

    return {
      hasCjk,
      lineAscent,
      lineDescent,
      extraAboveBaseline,
      lineHeightPx,
    };
  }

  /**
   * ColumnStyle の段組情報から各段の X オフセットと段幅を計算する
   * - equal: count 段・段間 gap の等幅段組 (contentW から逆算)
   * - nonEqual: first + following[{gap, width}] の個別幅段組 (contentW 超過時は比例縮小)
   * @param {{ mode: string, count?: number, gap?: number, first?: number, following?: Array<{ gap: number, width: number }> } | null} columns
   * @param {number} contentLeft 段組領域の左端 X (パディング込み)
   * @param {number} contentW 段組領域の幅 (パディング込み)
   * @returns {{ columns: Array<{ x: number, width: number }> } | null}
   */
  function computeColumnGeometry(columns, contentLeft, contentW) {
    if (!columns || !Number.isFinite(contentW) || contentW <= 0) return null;
    let cols = null;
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
      const following = Array.isArray(columns.following) ? columns.following : [];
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

  /**
   * 折り返し済み行列を段へ流し込む。各行に column (段 index) と columnYOffset (段内 Y) を付与し、
   * 各段の使用インク高さを返す。段の先頭では段落間余白を落とす。
   * @param {Array<{ x: number, width: number }>} columns
   * @param {Array<object>} lines 折り返し済み行 (yOffset, lineHeightPx 付き)
   * @param {number | null} columnHeight 段の高さ (固定高ボックス)。null なら段数でバランスさせる
   * @returns {Array<number>} 各段の使用高さ
   */
  function assignColumnsToLines(columns, lines, columnHeight) {
    const colCount = columns.length;
    const colOf = new Array(lines.length).fill(0);
    // yOffset の差分から前行の行高を引いた分が段落間余白 (段の先頭では落とす)
    const paraGap = (line, prevY, prevLh) => Math.max(0, line.yOffset - prevY - prevLh);
    let prevY = 0;
    let prevLh = 0;
    if (columnHeight === null) {
      // 自動高さボックス: 行数を段数で割り、均等にバランスさせる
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
    const colYs = new Array(colCount).fill(0);
    prevY = 0;
    prevLh = 0;
    let lastCol = -1;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const c = colOf[i];
      const gap = paraGap(line, prevY, prevLh);
      line.column = c;
      if (c !== lastCol) {
        // 段の先頭: 段落間余白は引き継がない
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
   * 折り返し済み 1 行の文字ランを装飾 (背景・太字/斜体・上下付き・baselineShift・tracking・タブ・palt・下線/取り消し線) 付きで描画し、
   * 透明テキスト層 (textLines / pdfRuns) へも出力する。drawRichTextItem と表セル描画で共有する
   */
  function drawStyledLineRuns(
    ctx,
    line,
    lineStartX,
    baselineY,
    textLines,
    charCache,
    lineTransform = null,
  ) {
    const pdfRuns = [];
    let curX = lineStartX;
    const { lineAscent, lineDescent } = line;
    for (const run of line.runs || []) {
      if (!run.text) continue;
      if (run.backgroundColor) {
        ctx.fillStyle = run.backgroundColor;
        ctx.fillRect(
          curX,
          baselineY - lineAscent,
          run.width + 1,
          Math.max((line.maxFontSize || 24) * 1.15, lineAscent + lineDescent),
        );
      }
      ctx.font = run.font;
      const fillColor = resolveReadableColor(run.color);
      const baseFs = Math.max(10, Number(run.fontSize) || 20);
      const fs = run.superscript === 1 || run.superscript === 2
        ? Math.max(8, Math.round(baseFs * 0.65))
        : baseFs;
      // baselineShift は Y-down キャンバスで正値が上方向へのシフトを表す
      const baselineShift = Number(run.baselineShift) || 0;
      const runBaselineY = (run.superscript === 1
        ? baselineY - baseFs * 0.35
        : run.superscript === 2
        ? baselineY + baseFs * 0.2
        : baselineY) - baselineShift;
      ctx.fillStyle = fillColor;
      if (run.textShadow) {
        applyCanvasShadow(ctx, run.textShadow);
      }
      const tracking = Number(run.tracking) || 0;
      const runText = String(run.text);
      const hasTab = runText.indexOf("\t") >= 0;
      const hasPalt = Array.from(runText).some((ch) =>
        isPaltChar(ch)
      );
      const lineTabs = Array.isArray(line.tabs) ? line.tabs : null;
      const lineDefaultTab = Number(line.defaultTabStops) || 0;
      const runStartPos = curX - lineStartX;
      const charEntries = (tracking !== 0 || hasTab || hasPalt || textLines)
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
          run.textStroke?.color && run.textStroke?.width > 0 && typeof ctx.strokeText === "function"
        ) {
          ctx.strokeStyle = run.textStroke.color;
          ctx.lineWidth = run.textStroke.width;
          ctx.strokeText(runText, curX, runBaselineY);
        }
      } else {
        // tracking / タブ / palt があるランは文字単位で配置する
        // palt の開き括弧は詰めた半幅分だけ左にずらして単独描画し、閉じ括弧・句読点は
        // penX にそのまま描く (いずれもアドバンスは半分に詰める)
        const strokeRun = run.textStroke?.color && run.textStroke?.width > 0 &&
          typeof ctx.strokeText === "function";
        if (strokeRun) {
          ctx.strokeStyle = run.textStroke.color;
          ctx.lineWidth = run.textStroke.width;
        }
        let penX = curX;
        let segStart = 0;
        const drawSeg = (from, to) => {
          if (to <= from) return;
          const segText = charEntries.slice(from, to).map((e) => e.ch).join("");
          ctx.fillText(segText, penX, runBaselineY);
          if (strokeRun) ctx.strokeText(segText, penX, runBaselineY);
        };
        // segStart..to を penX に描画し、その分だけ penX を進める
        const flushSeg = (to) => {
          drawSeg(segStart, to);
          for (let k = segStart; k < to; k++) penX += charEntries[k].width;
          segStart = to;
        };
        for (let i = 0; i < charEntries.length; i++) {
          const ch = charEntries[i].ch;
          if (ch === "\t") {
            // タブ自体は描画せず、次のタブストップまでのアドバンスだけ進める
            flushSeg(i);
            penX += charEntries[i].width;
            segStart = i + 1;
            continue;
          }
          if (PALT_OPEN_CHARS.includes(ch)) {
            // 開き括弧は em の右半分 [0.5em..1em] に実インクがあるため、直前のセグメントを
            // 先に描画して penX を進めてから、詰めた半幅分だけ左にずらして単独で描く。
            // こうすると実インクは penX ちょうどから始まり、後続文字と重ならない
            flushSeg(i);
            const trimmedLeft = charEntries[i].width;
            ctx.fillText(ch, penX - trimmedLeft, runBaselineY);
            if (strokeRun) ctx.strokeText(ch, penX - trimmedLeft, runBaselineY);
            penX += trimmedLeft;
            segStart = i + 1;
            continue;
          }
          // 閉じ括弧・句読点は em の左半分 [0..0.5em] に実インクがあるため penX にそのまま描き、
          // アドバンスだけ半幅に詰める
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
          chars: charEntries ||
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
        ctx.strokeStyle = run.underlineColor || fillColor;
        ctx.lineWidth = Math.max(1, fs * 0.06);
        ctx.beginPath();
        ctx.moveTo(curX, runBaselineY + Math.max(2, lineDescent * 0.45));
        ctx.lineTo(curX + run.width, runBaselineY + Math.max(2, lineDescent * 0.45));
        ctx.stroke();
      }
      if (run.strikethru) {
        ctx.strokeStyle = run.strikethruColor || fillColor;
        ctx.lineWidth = Math.max(1.5, fs * 0.07);
        ctx.beginPath();
        ctx.moveTo(curX, runBaselineY - lineAscent * 0.36);
        ctx.lineTo(curX + run.width, runBaselineY - lineAscent * 0.36);
        ctx.stroke();
      }
      curX += run.width;
    }

    if (textLines && pdfRuns.some((r) => r.text.trim().length > 0)) {
      const entry = {
        x: lineStartX,
        y: baselineY,
        fontSize: pdfRuns[0].fontSize,
        runs: pdfRuns,
      };
      if (lineTransform && lineTransform.angleDeg) {
        // 回転テキスト: 透明テキスト層の起点は Canvas 上で回転された実座標にし、
        // angle (度, Keynote/PDF 符号) を添えて PDF 側で回転 Tm を発行させる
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

  function drawRichTextItem(
    ctx,
    block,
    sceneW,
    _sceneH,
    textLines = null,
    charCache = new Map(),
  ) {
    const pad = block.padding || { top: 4, right: 4, bottom: 4, left: 4 };
    const align = block.align || "left";
    const blockFallbackFs = Math.max(10, Number(block.fontSize) || 24);
    const paragraphs = block.paragraphs?.length ? block.paragraphs : [{
      align,
      lineHeight: block.lineHeight || 1.25,
      lineSpacing: block.lineSpacing || null,
      spaceBefore: 0,
      spaceAfter: 0,
      fontSize: blockFallbackFs,
      runs: [{
        text: String(block.plainText || block.text || ""),
        fontSize: blockFallbackFs,
        color: block.color || "#000000",
        bold: block.bold,
        italic: block.italic,
      }],
    }];

    const boxLeft = Number(block.resolvedX ?? block.x) || 0;
    const boxTop = Number(block.resolvedY ?? block.y) || 0;
    const rawW = Number(block.width) || 200;
    const rawH = Number(block.height) || 48;
    const isAutoWidthBox = Number(block.geomWidth || 0) === 0;
    const hasExplicitHeight = Number(block.geomHeight || 0) > 0 || Boolean(block.hasExplicitBox);

    // geomWidth===0 は Keynote の「幅自動フィット」テキストボックスのため、
    // 明示改行（\n / \u2028）のみで折り返し、スライド幅端での不要な途中改行を防ぐ
    let wrapWidth = isAutoWidthBox
      ? Number.POSITIVE_INFINITY
      : Math.max(20, rawW - pad.left - pad.right);

    // ColumnStyle 多段組: 段数・段間から各段の X オフセットと段幅を計算し、段幅で折り返す
    // (幅自動フィットのボックスは段組対象外)
    const columnGeom = isAutoWidthBox
      ? null
      : computeColumnGeometry(block.columns, boxLeft + pad.left, wrapWidth);
    if (columnGeom) {
      // 個別幅段組では最も狭い段幅で折り返し、全段で溢れないようにする
      wrapWidth = Math.min(...columnGeom.columns.map((c) => c.width));
    }

    // スライド上部の1行見出しは右上ページ番号と重ならないよう折り返し幅のみ調整する
    // (フォントサイズはデータ通りを維持し、自動縮小は行わない)
    if (!columnGeom) {
      const isHeaderTitle = !String(block.plainText || "").includes("\n") &&
        boxTop < 90 &&
        align === "left" &&
        wrapWidth > 400;
      if (isHeaderTitle && paragraphs.length === 1) {
        const headerLimit = Math.max(400, sceneW - block.x - pad.left - 64);
        wrapWidth = Math.min(wrapWidth, headerLimit);
      }
    }

    const layoutParagraphs = (scaleFactor) => {
      const out = [];
      let yOff = 0;
      let prevAfter = 0;
      let firstSeen = false;
      for (const para of paragraphs) {
        const scaledPara = scaleFactor < 1
          ? {
            ...para,
            fontSize: Math.max(
              10,
              Math.round((Number(para.fontSize) || blockFallbackFs) * scaleFactor),
            ),
            runs: (para.runs || []).map((r) => ({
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
            paraFillColor: para.paraFillColor || null,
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

    if (block.shrinkToFit && hasExplicitHeight) {
      const contentH = Math.max(0, rawH - pad.top - pad.bottom);
      const calcInkH = (ls) => {
        const f = ls[0];
        const l = ls[ls.length - 1];
        return Math.max(
          0,
          l.yOffset + l.extraAboveBaseline + l.lineAscent + l.lineDescent - f.extraAboveBaseline,
        );
      };
      let s = 1;
      while (s > 0.4 && calcInkH(wrappedLines) > contentH) {
        s = Math.max(0.4, s - 0.1);
        wrappedLines = layoutParagraphs(s);
      }
    }

    // 多段組: 折り返し済み行を段へ流し込み、各段の使用高さを得る
    let columnInkHeights = null;
    if (columnGeom) {
      const columnHeight = hasExplicitHeight ? Math.max(0, rawH - pad.top - pad.bottom) : null;
      columnInkHeights = assignColumnsToLines(columnGeom.columns, wrappedLines, columnHeight);
    }

    const firstLine = wrappedLines[0];
    const lastLine = wrappedLines[wrappedLines.length - 1];
    const inkTopOffset = firstLine.extraAboveBaseline;
    const inkBottom = lastLine.yOffset + lastLine.extraAboveBaseline + lastLine.lineAscent +
      lastLine.lineDescent;
    const inkHeight = Math.max(0, inkBottom - inkTopOffset);
    const maxLineW = Math.max(0, ...wrappedLines.map((l) => l.width));
    const effectiveW = isAutoWidthBox ? maxLineW + pad.left + pad.right : rawW;
    const effectiveLeft = isAutoWidthBox && align === "center"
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
    // 自動高さ (!hasExplicitHeight) の場合、boxTop は extractor でアンカー計算済み
    // (resolvedY) のため、startY = boxTop + pad.top で統一し、
    // テキストが必ず背景 (boxShapeStyle) 内に収まるようにする

    // 多段組時の各段の開始 Y。垂直揃えは段ごとのインク高さに対して適用する
    let columnStartYs = null;
    if (columnGeom) {
      const contentH = hasExplicitHeight ? Math.max(0, rawH - pad.top - pad.bottom) : 0;
      columnStartYs = columnGeom.columns.map((_c, c) => {
        if (!hasExplicitHeight) return boxTop + pad.top;
        const colInkH = columnInkHeights[c] || 0;
        if (block.verticalAlign === "middle") {
          return boxTop + pad.top + Math.max(0, (contentH - colInkH) / 2);
        }
        if (block.verticalAlign === "bottom") {
          return boxTop + pad.top + Math.max(0, contentH - colInkH);
        }
        return boxTop + pad.top;
      });
    }

    const rotAngleDeg = Number(block.angle) || 0;
    let rotCx = 0;
    let rotCy = 0;
    if (rotAngleDeg) {
      rotCx = (isAutoWidthBox ? effectiveLeft : boxLeft) +
        (isAutoWidthBox ? effectiveW : rawW) / 2;
      rotCy = boxTop + rawH / 2;
    }
    const lineTransform = rotAngleDeg ? { angleDeg: rotAngleDeg, cx: rotCx, cy: rotCy } : null;

    ctx.save();
    // グループ継承を含むブロック全体の不透明度 (自身の style opacity × inheritedOpacity)
    const blockOpacity = effectiveOpacity(block.opacity, block.inheritedOpacity);
    if (blockOpacity < 1) {
      ctx.globalAlpha = blockOpacity;
    }
    if (rotAngleDeg) {
      ctx.translate(rotCx, rotCy);
      ctx.rotate(toCanvasRadians(rotAngleDeg));
      ctx.translate(-rotCx, -rotCy);
    }
    if (block.hasExplicitBox) {
      ctx.beginPath();
      ctx.rect(boxLeft, boxTop, rawW, rawH);
      ctx.clip();
    }

    // 自動幅/自動高さテキストボックス自体の背景塗り/枠線 (薄紫・薄緑ラベル等) を文字実寸に合わせて描画
    if (block.boxShapeStyle) {
      const bs = block.boxShapeStyle;
      const boxW = isAutoWidthBox ? effectiveW : rawW;
      const boxH = Number(block.geomHeight) === 0
        ? Math.max(Number(block.naturalHeight) || 0, inkHeight + pad.top + pad.bottom)
        : Math.max(Number(block.naturalHeight) || 0, inkHeight + pad.top + pad.bottom);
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

    for (const line of wrappedLines) {
      // 多段組時は行が流し込まれた段の X オフセット・段幅・開始 Y を使う
      const colIdx = columnGeom ? line.column || 0 : -1;
      const col = colIdx >= 0 ? columnGeom.columns[colIdx] : null;
      const curY = col ? columnStartYs[colIdx] + (line.columnYOffset || 0) : startY + line.yOffset;
      const lineAlign = line.align || align;
      const baseLeft = col ? col.x : effectiveLeft + pad.left;
      const baseWidth = col ? col.width : effectiveW - pad.left - pad.right;
      const contentLeft = baseLeft + (line.indentLeft || 0);
      const contentW = Math.max(
        20,
        baseWidth - (line.indentLeft || 0) - (line.indentRight || 0),
      );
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

      drawStyledLineRuns(
        ctx,
        line,
        lineStartX,
        baselineY,
        textLines,
        charCache,
        lineTransform,
      );
    }
    ctx.restore();
  }

  class CanvasRenderer {
    /**
     * 抽出済みシーン群をマルチページ PDF バイト列へ描画する
     * @param {{ scenes: Array<object> }} doc
     * @param {{ keyBytes?: Uint8Array, maxRenderWidth?: number, jpegQuality?: number }} [options]
     * @returns {Promise<{ ok: boolean, pdfBytes?: Uint8Array, pageCount?: number, reason?: string }>}
     */
    static async renderDocumentToPdf(doc, options = {}) {
      const PdfBuilder = root.PdfBuilder || globalThis.ManabaExt?.PdfBuilder;
      if (!PdfBuilder) {
        return { ok: false, reason: "pdf_builder_unavailable" };
      }

      const scenes = doc?.scenes || [];
      if (scenes.length === 0) {
        return { ok: false, reason: "no_slides_decoded" };
      }

      const ZipReaderClass = root.ZipReader || globalThis.ManabaExt?.ZipReader;
      let zipReader = null;
      if (options.keyBytes && ZipReaderClass) {
        try {
          zipReader = new ZipReaderClass(options.keyBytes);
        } catch {
          zipReader = null;
        }
      }

      const maxRenderWidth = options.maxRenderWidth || DEFAULT_MAX_RENDER_WIDTH;
      const jpegQuality = options.jpegQuality || DEFAULT_JPEG_QUALITY;
      const pages = [];

      for (const scene of scenes) {
        const sceneW = Math.max(320, Number(scene.width) || 1920);
        const sceneH = Math.max(240, Number(scene.height) || 1080);
        const scale = Math.min(1, maxRenderWidth / sceneW);
        const pixelWidth = Math.max(1, Math.round(sceneW * scale));
        const pixelHeight = Math.max(1, Math.round(sceneH * scale));

        const rendered = await CanvasRenderer.#renderScene(
          scene,
          sceneW,
          sceneH,
          scale,
          pixelWidth,
          pixelHeight,
          zipReader,
          jpegQuality,
        );
        if (!rendered.ok) return rendered;
        pages.push(rendered.page);
      }

      const pdfBytes = PdfBuilder.buildFromJpegPages(pages);
      return {
        ok: true,
        pdfBytes,
        pageCount: pages.length,
      };
    }

    static async #renderScene(
      scene,
      sceneW,
      sceneH,
      scale,
      pixelWidth,
      pixelHeight,
      zipReader,
      jpegQuality,
    ) {
      const candidates = [];
      if (typeof OffscreenCanvas === "function") {
        candidates.push(() => {
          const canvas = new OffscreenCanvas(pixelWidth, pixelHeight);
          return { canvas, ctx: canvas.getContext("2d") };
        });
      }
      if (typeof document !== "undefined") {
        candidates.push(() => {
          const canvas = document.createElement("canvas");
          canvas.width = pixelWidth;
          canvas.height = pixelHeight;
          return { canvas, ctx: canvas.getContext("2d") };
        });
      }
      if (candidates.length === 0) {
        return { ok: false, reason: "canvas_unavailable" };
      }

      let lastErr = null;
      for (const makeCanvas of candidates) {
        try {
          const { canvas, ctx } = makeCanvas();
          if (!canvas || !ctx) continue;

          ctx.save();
          ctx.scale(scale, scale);
          const textLines = await CanvasRenderer.#drawScene(ctx, scene, sceneW, sceneH, zipReader);
          ctx.restore();

          const jpegBytes = await CanvasRenderer.#encodeJpeg(canvas, jpegQuality);
          return {
            ok: true,
            page: {
              jpegBytes,
              pixelWidth,
              pixelHeight,
              pageWidthPt: sceneW * 0.5,
              pageHeightPt: sceneH * 0.5,
              sceneWidth: sceneW,
              sceneHeight: sceneH,
              textLines,
            },
          };
        } catch (err) {
          lastErr = err;
        }
      }

      return {
        ok: false,
        reason: lastErr
          ? `canvas_render_failed:${lastErr instanceof Error ? lastErr.message : String(lastErr)}`
          : "canvas_unavailable",
      };
    }

    static async #drawScene(ctx, scene, sceneW, sceneH, zipReader) {
      const bgStyle = buildCanvasFillStyle(ctx, scene.background, 0, 0, sceneW, sceneH);
      ctx.fillStyle = bgStyle || "#ffffff";
      ctx.fillRect(0, 0, sceneW, sceneH);

      if (scene.background?.fillImage?.bytes?.length) {
        try {
          const bgBlob = new Blob([scene.background.fillImage.bytes], {
            type: scene.background.fillImage.mimeType || "image/png",
          });
          const bgBitmap = await CanvasRenderer.#decodeImageBitmap(bgBlob);
          try {
            drawBitmapWithTechnique(
              ctx,
              bgBitmap,
              scene.background.fillImage,
              0,
              0,
              sceneW,
              sceneH,
            );
          } finally {
            bgBitmap.close?.();
          }
        } catch {
          // 背景画像デコード失敗時も単色背景を維持して継続
        }
      }

      const textLines = [];
      const charCache = new Map();
      const items = [...(scene.items || [])].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
      for (const item of items) {
        try {
          if (item.kind === "image") {
            await CanvasRenderer.#drawImage(ctx, item, zipReader);
          } else if (item.kind === "chart") {
            CanvasRenderer.#drawChart(ctx, item);
          } else if (item.kind === "table") {
            drawTableItem(ctx, item, textLines, charCache);
          } else if (item.kind === "connection") {
            drawConnectionItem(ctx, item);
          } else if (item.kind === "shape") {
            const fillImg = item.shapeStyle?.fillImage;
            if (fillImg?.bytes?.length) {
              const blob = new Blob([fillImg.bytes], { type: fillImg.mimeType || "image/png" });
              const bmp = await CanvasRenderer.#decodeImageBitmap(blob);
              fillImg._bitmap = bmp;
              try {
                drawShapeItem(ctx, item);
              } finally {
                delete fillImg._bitmap;
                bmp.close?.();
              }
            } else {
              drawShapeItem(ctx, item);
            }
          } else if (item.kind === "text") {
            drawRichTextItem(ctx, item, sceneW, sceneH, textLines, charCache);
          }
        } catch {
          // 個別要素のエラーでページ全体の描画を中断しない
        }
      }
      return textLines;
    }

    static async #drawImage(ctx, obj, zipReader) {
      const resolved = await CanvasRenderer.#resolveImageBytes(obj, zipReader);
      const x = Number(obj.x) || 0;
      const y = Number(obj.y) || 0;
      const w = Math.abs(Number(obj.width) || 0);
      const h = Math.abs(Number(obj.height) || 0);
      if (w <= 0 || h <= 0 || !resolved) return;

      const blob = new Blob([resolved.bytes], { type: resolved.mimeType });
      const bitmap = await CanvasRenderer.#decodeImageBitmap(blob);
      ctx.save();
      const imgOpacity = effectiveOpacity(obj.opacity, obj.inheritedOpacity);
      if (imgOpacity < 1) {
        ctx.globalAlpha = imgOpacity;
      }
      // 回転は画像中心 (x + w/2, y + h/2) を軸に行い、MaskArchive のクリップも
      // 回転フレーム内で適用する (maskRect / maskPath は画像ローカル座標)
      if (obj.angle) {
        const cx = x + w / 2;
        const cy = y + h / 2;
        ctx.translate(cx, cy);
        ctx.rotate(toCanvasRadians(obj.angle));
        ctx.translate(-cx, -cy);
      }
      if (obj.maskPath || obj.maskRect) {
        // maskAngle 回転 → クリップ → 逆回転を共通ヘルパで適用し、
        // drawImage は画像回転フレームのまま (マスク回転の影響を受けずに) 描画する
        applyMaskClip(ctx, obj, x, y, w, h);
      }
      ctx.drawImage(bitmap, x, y, w, h);
      ctx.restore();
      bitmap.close?.();
    }

    static async #resolveImageBytes(obj, zipReader) {
      const bytes = obj?.bytes;
      const isPdfBytes = bytes instanceof Uint8Array && bytes.length >= 5 &&
        bytes[0] === 0x25 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x44 &&
        bytes[3] === 0x46;
      // 非 PDF のプライマリメディアはそのまま使用する
      if (bytes instanceof Uint8Array && bytes.length > 0 && !isPdfBytes) {
        return { bytes, mimeType: obj.mimeType || "image/png" };
      }
      // ImageArchive.thumbnailData / databaseThumbnailData 由来のサムネイルを最優先で使う
      const thumbBytes = obj?.thumbnailBytes || obj?.fallbackBytes;
      const thumbIsPdf = thumbBytes instanceof Uint8Array && thumbBytes.length >= 5 &&
        thumbBytes[0] === 0x25 &&
        thumbBytes[1] === 0x50 &&
        thumbBytes[2] === 0x44 &&
        thumbBytes[3] === 0x46;
      if (thumbBytes instanceof Uint8Array && thumbBytes.length > 0 && !thumbIsPdf) {
        return {
          bytes: thumbBytes,
          mimeType: obj?.thumbnailMimeType || obj?.fallbackMimeType || "image/png",
        };
      }
      if (!isPdfBytes) return null;
      // 従来の pasted-image-{n}.pdf → pasted-image-small-{n+1}.png ヒューリスティック
      if (zipReader) {
        const entries = zipReader.listEntries();
        const pdfEntry = entries.find((e) =>
          /\.pdf$/i.test(e.name) && e.uncompressedSize === bytes.length
        );
        const match = pdfEntry?.name?.match(/pasted-image-(\d+)\.pdf$/i);
        if (match?.[1]) {
          const idNum = Number(match[1]);
          for (
            const cand of [
              `Data/pasted-image-small-${idNum + 1}.png`,
              `Data/pasted-image-small-${idNum}.png`,
            ]
          ) {
            const pngBytes = await zipReader.readEntry(cand);
            if (pngBytes?.length) return { bytes: pngBytes, mimeType: "image/png" };
          }
        }
      }
      // PDF 内の JPEG (/DCTDecode XObject) を直接抽出する
      const jpeg = await CanvasRenderer.#extractDctJpegFromPdf(bytes);
      if (jpeg) return { bytes: jpeg, mimeType: "image/jpeg" };
      return null;
    }

    /**
     * PDF バイト列から /DCTDecode の XObject stream (生 JPEG、または FlateDecode 併用) を抽出する
     * @param {Uint8Array} pdfBytes
     * @returns {Promise<Uint8Array | null>}
     */
    static async #extractDctJpegFromPdf(pdfBytes) {
      if (!(pdfBytes instanceof Uint8Array) || pdfBytes.length < 16) return null;
      const text = new TextDecoder("latin1").decode(pdfBytes);
      const isJpeg = (b) =>
        b instanceof Uint8Array && b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
      let idx = 0;
      while ((idx = text.indexOf("/DCTDecode", idx)) !== -1) {
        const streamIdx = text.indexOf("stream", idx + 10);
        // "endstream" に誤マッチしないよう、直前が "end" でないことを確認する
        if (
          streamIdx === -1 || streamIdx - idx > 4096 ||
          text.slice(streamIdx - 3, streamIdx) === "end"
        ) {
          idx += 10;
          continue;
        }
        let dataStart = streamIdx + 6;
        if (pdfBytes[dataStart] === 0x0d && pdfBytes[dataStart + 1] === 0x0a) dataStart += 2;
        else if (pdfBytes[dataStart] === 0x0a || pdfBytes[dataStart] === 0x0d) dataStart += 1;
        const endIdx = text.indexOf("endstream", dataStart);
        if (endIdx === -1) {
          idx += 10;
          continue;
        }
        let raw = pdfBytes.subarray(dataStart, endIdx);
        while (raw.length > 0 && (raw[raw.length - 1] === 0x0a || raw[raw.length - 1] === 0x0d)) {
          raw = raw.subarray(0, raw.length - 1);
        }
        if (isJpeg(raw)) return new Uint8Array(raw);
        const dictWindow = text.slice(Math.max(0, idx - 2048), streamIdx);
        if (/FlateDecode/.test(dictWindow) && typeof DecompressionStream === "function") {
          for (const mode of ["deflate", "deflate-raw"]) {
            try {
              const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream(mode));
              const out = new Uint8Array(await new Response(stream).arrayBuffer());
              if (isJpeg(out)) return out;
            } catch {
              // 次のモードを試す
            }
          }
        }
        idx = endIdx + 9;
      }
      return null;
    }

    static async #decodeImageBitmap(blob) {
      if (typeof createImageBitmap === "function") {
        return await createImageBitmap(blob);
      }
      if (typeof document !== "undefined") {
        const url = URL.createObjectURL(blob);
        try {
          const img = new Image();
          await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = reject;
            img.src = url;
          });
          return img;
        } finally {
          URL.revokeObjectURL(url);
        }
      }
      throw new Error("Image decoding unavailable");
    }

    static #drawChart(ctx, obj) {
      const chart = obj.chart;
      if (!chart?.series?.length || !chart.categories?.length) return;
      ctx.save();
      const chartOpacity = effectiveOpacity(1, obj.inheritedOpacity);
      if (chartOpacity < 1) {
        ctx.globalAlpha = chartOpacity;
      }
      const colors = ["#0b9fe8", "#58d52f", "#f5a623", "#9b59b6", "#ef4444", "#14b8a6"];
      // 実シリーズ色 (抽出時に series[].color へ設定) を優先し、無ければパレットにフォールバック
      const seriesColor = (idx) => chart.series[idx]?.color || colors[idx % colors.length];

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
        ctx.fillStyle = "#0f172a";
        ctx.font = `600 ${titleFs}px ${SANS_FONT_STACK}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.fillText(chart.title, obj.x + obj.width / 2, obj.y + 4, Math.max(8, obj.width - 8));
      };

      const drawLegend = () => {
        if (legendSeries.length === 0) return;
        const swatch = 10;
        const lineH = Math.max(14, Math.min(18, Math.round(obj.height * 0.06)));
        const legendW = Math.min(120, Math.max(56, Math.round(obj.width * 0.24)));
        const totalH = legendSeries.length * lineH;
        let lx;
        let ly;
        if (legendPosition === "bottom") {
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
          let startAngle = -Math.PI / 2;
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
        ctx.restore();
        return;
      }

      const values = chart.series.flatMap((s) => s.values).filter(Number.isFinite);
      const stackedTotals = chart.type === "stackedBar"
        ? chart.categories.map((_c, cIdx) =>
          chart.series.reduce((sum, s) => sum + Math.max(0, Number(s.values[cIdx] || 0)), 0)
        )
        : [];
      const rawMax = Math.max(...values, ...stackedTotals, 0);
      // 値軸の実 min/max (抽出時 valueAxisMin/valueAxisMax) があればそれを使い、無ければ自動レンジ
      const axisMin = Number.isFinite(chart.valueAxisMin) ? Number(chart.valueAxisMin) : 0;
      let maxVal = Number.isFinite(chart.valueAxisMax) ? Number(chart.valueAxisMax) : 0;
      if (!(maxVal > axisMin)) maxVal = Math.max(25, Math.ceil(rawMax / 25) * 25);
      const axisRange = maxVal - axisMin;
      const yOf = (val) =>
        obj.y + obj.height -
        Math.max(0, Math.min(obj.height, ((Number(val || 0) - axisMin) / axisRange) * obj.height));

      if (chart.showCategoryAxis !== false) {
        ctx.strokeStyle = "#334155";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(obj.x, obj.y + obj.height);
        ctx.lineTo(obj.x + obj.width, obj.y + obj.height);
        ctx.stroke();
      }

      // Y軸: 縦軸ライン + 目盛 + スケールラベル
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
        ctx.fillStyle = "#475569";
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        for (let i = 0; i <= tickCount; i++) {
          const tv = axisMin + (axisRange * i) / tickCount;
          const ty = yOf(tv);
          ctx.beginPath();
          ctx.moveTo(obj.x - 4, ty);
          ctx.lineTo(obj.x, ty);
          ctx.stroke();
          if (chart.showValueAxisLabels !== false) ctx.fillText(fmtNum(tv), obj.x - 6, ty);
        }
      }

      const groupW = obj.width / chart.categories.length;
      const usableW = groupW * 0.8;
      const barW = usableW / chart.series.length;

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
            ctx.fillRect(
              bx,
              obj.y + obj.height - bh,
              Math.max(2, barW - 2),
              bh,
            );
            if (showValueLabels) drawValueLabel(fmtNum(val), bx + barW / 2, yOf(val));
          });
        });
      } else if (chart.type === "stackedBar") {
        chart.categories.forEach((_c, cIdx) => {
          let curBottom = obj.y + obj.height;
          const bx = obj.x + cIdx * groupW + (groupW - usableW) / 2;
          chart.series.forEach((series, sIdx) => {
            const val = Math.max(0, Number(series.values[cIdx] || 0));
            const bh = Math.max(
              0,
              Math.min(obj.height, ((val - axisMin) / axisRange) * obj.height),
            );
            ctx.fillStyle = seriesColor(sIdx);
            ctx.fillRect(bx, curBottom - bh, Math.max(4, usableW), bh);
            if (showValueLabels) drawValueLabel(fmtNum(val), bx + usableW / 2, curBottom - bh);
            curBottom -= bh;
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
      ctx.restore();
    }

    static async #encodeJpeg(canvas, quality) {
      if (typeof canvas.convertToBlob === "function") {
        const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
        return new Uint8Array(await blob.arrayBuffer());
      }
      if (typeof canvas.toBlob === "function") {
        const blob = await new Promise((resolve, reject) => {
          canvas.toBlob(
            (b) => (b ? resolve(b) : reject(new Error("canvas.toBlob returned null"))),
            "image/jpeg",
            quality,
          );
        });
        return new Uint8Array(await blob.arrayBuffer());
      }
      if (typeof canvas.toDataURL === "function") {
        const dataUrl = canvas.toDataURL("image/jpeg", quality);
        const comma = dataUrl.indexOf(",");
        if (comma >= 0) {
          const bin = atob(dataUrl.slice(comma + 1));
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          return bytes;
        }
      }
      throw new Error("Canvas JPEG encoding is not supported");
    }
  }

  root.CanvasRenderer = CanvasRenderer;
})();
