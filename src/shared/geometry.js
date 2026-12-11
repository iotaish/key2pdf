// src/shared/geometry.js — 座標変換・不透明度・ベジェ外接矩形の共通幾何ヘルパ

(() => {
  const root = globalThis.Key2Pdf ?? (globalThis.Key2Pdf = {});
  const shared = root._shared ?? (root._shared = {});

  /**
   * 数値を [0, 1] へクランプする（非有限数は 1 にフォールバック）
   * @param {unknown} n
   * @returns {number}
   */
  function clamp01(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return 1;
    return Math.min(1, Math.max(0, v));
  }

  /**
   * 描画アイテムの有効不透明度 = 自身の style opacity × グループ継承 opacity
   * @param {number | undefined} ownOpacity
   * @param {number | undefined} inheritedOpacity
   * @returns {number}
   */
  function effectiveOpacity(ownOpacity, inheritedOpacity) {
    return clamp01(ownOpacity ?? 1) * clamp01(inheritedOpacity ?? 1);
  }

  /**
   * Keynote 角度（度・反時計回り基準）を Canvas 2D のラジアンへ変換する
   * @param {number} angleDegrees
   * @returns {number}
   */
  function toCanvasRadians(angleDegrees) {
    return (-(Number(angleDegrees) || 0) * Math.PI) / 180;
  }

  /**
   * 座標 (x, y) を中心 (cx, cy) 周りに angleDeg 回転した座標を返す
   * @param {number} x
   * @param {number} y
   * @param {number} cx
   * @param {number} cy
   * @param {number} angleDeg
   * @returns {{ x: number, y: number }}
   */
  function rotatePointAround(x, y, cx, cy, angleDeg) {
    const rad = toCanvasRadians(angleDeg);
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const dx = x - cx;
    const dy = y - cy;
    return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
  }

  /**
   * 3次ベジェ曲線の 1 軸方向の厳密な [min, max] を求める
   * @param {number} p0
   * @param {number} p1
   * @param {number} p2
   * @param {number} p3
   * @returns {[number, number]}
   */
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

  /**
   * TSP.Path 要素列からベジェ曲線外接矩形の厳密な [minX, minY, maxX, maxY, width, height] を算出する
   * @param {Array<object>} elements
   * @param {number} [minPoints]
   * @returns {{ minX: number, minY: number, maxX: number, maxY: number, width: number, height: number } | null}
   */
  function computePathBounds(elements, minPoints = 1) {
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

    if (pointCount < minPoints) return null;
    return {
      minX,
      minY,
      maxX,
      maxY,
      width: Math.max(0, maxX - minX),
      height: Math.max(0, maxY - minY),
    };
  }

  /**
   * ローカル座標をグループの親座標＋回転へ変換する
   * @param {number} x
   * @param {number} y
   * @param {number} angleDeg
   * @param {number} childW
   * @param {number} childH
   * @param {{ offsetX: number, offsetY: number, width?: number, height?: number, angleDeg: number, opacity?: number }} parentTransform
   * @returns {{ x: number, y: number, angleDeg: number }}
   */
  function applyParentTransform(x, y, angleDeg, childW, childH, parentTransform) {
    if (
      !parentTransform ||
      (parentTransform.offsetX === 0 && parentTransform.offsetY === 0 &&
        parentTransform.angleDeg === 0)
    ) {
      return { x, y, angleDeg };
    }
    if (parentTransform.angleDeg === 0) {
      return {
        x: parentTransform.offsetX + x,
        y: parentTransform.offsetY + y,
        angleDeg,
      };
    }
    const rad = (-parentTransform.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const pivotX = Number(parentTransform.width || 0) / 2;
    const pivotY = Number(parentTransform.height || 0) / 2;
    const halfW = Number(childW || 0) / 2;
    const halfH = Number(childH || 0) / 2;
    const dx = x + halfW - pivotX;
    const dy = y + halfH - pivotY;
    return {
      x: parentTransform.offsetX + pivotX + dx * cos - dy * sin - halfW,
      y: parentTransform.offsetY + pivotY + dx * sin + dy * cos - halfH,
      angleDeg: angleDeg + parentTransform.angleDeg,
    };
  }

  shared.geometry = {
    clamp01,
    effectiveOpacity,
    toCanvasRadians,
    rotatePointAround,
    cubicAxisBounds,
    computePathBounds,
    applyParentTransform,
  };
})();
