// src/extractor/path_extractor.js — ベジェ・パラメトリックパスおよび接続線パス抽出

(() => {
  const root = globalThis.Key2Pdf ?? (globalThis.Key2Pdf = {});
  const extractor = root._extractor ?? (root._extractor = {});
  const { computePathBounds } = root._shared.geometry;

  /**
   * EditableBezierPathSourceArchive.subpaths を TSP.Path 相当の elements 配列へ変換する
   * @param {Array<object>} subpaths
   * @returns {Array<object>}
   */
  function convertEditableSubpaths(subpaths) {
    const elements = [];
    for (const sp of subpaths || []) {
      const nodes = sp?.nodes || [];
      if (nodes.length === 0) continue;
      const ptOf = (p) => ({ x: Number(p?.x || 0), y: Number(p?.y || 0) });
      const firstPt = ptOf(nodes[0].nodePoint);
      elements.push({ type: 1, points: [firstPt] });
      const segCount = sp.closed ? nodes.length : nodes.length - 1;
      for (let i = 0; i < segCount; i++) {
        const cur = nodes[i];
        const nxt = nodes[(i + 1) % nodes.length];
        const p0 = ptOf(cur.nodePoint);
        const p1 = ptOf(nxt.nodePoint);
        const outCp = cur.outControlPoint ? ptOf(cur.outControlPoint) : p0;
        const inCp = nxt.inControlPoint ? ptOf(nxt.inControlPoint) : p1;
        const isStraight = outCp.x === p0.x && outCp.y === p0.y && inCp.x === p1.x &&
          inCp.y === p1.y;
        if (isStraight) {
          elements.push({ type: 2, points: [p1] });
        } else {
          elements.push({ type: 4, points: [outCp, inCp, p1] });
        }
      }
      if (sp.closed) {
        elements.push({ type: 5, points: [] });
      }
    }
    return elements;
  }

  /**
   * パス要素列を外接矩形 (0,0) 基準へシフトし naturalSize を実寸へ補正する
   * @param {Array<object>} elements
   * @param {number} initW
   * @param {number} initH
   * @returns {{ elements: Array<object>, natW: number, natH: number }}
   */
  function normalizeElementsToBBox(elements, initW, initH) {
    let normalized = elements;
    let natW = initW;
    let natH = initH;
    const bbox = computePathBounds(normalized, 1);
    if (bbox) {
      if (Math.abs(bbox.minX) > 1e-4 || Math.abs(bbox.minY) > 1e-4) {
        normalized = normalized.map((el) => ({
          ...el,
          points: el.points.map((pt) => ({ x: pt.x - bbox.minX, y: pt.y - bbox.minY })),
        }));
      }
      if (bbox.width > 1e-4) natW = bbox.width;
      if (bbox.height > 1e-4) natH = bbox.height;
    }
    return { elements: normalized, natW, natH };
  }

  /**
   * 抽出したベジェ・パラメトリックパス要素を正規化する
   * @param {object} pathsource
   * @param {number} targetW
   * @param {number} targetH
   */
  function extractPathElements(pathsource, targetW, targetH) {
    if (!pathsource) return null;
    const bps = pathsource.bezierPathSource;
    const connSrc = pathsource.connectionLinePathSource;
    const clps = connSrc?.super;
    const ebps = pathsource.editableBezierPathSource;
    const cps = pathsource.calloutPathSource;
    const sps = pathsource.scalarPathSource;
    const pps = pathsource.pointPathSource;
    const hFlip = Boolean(pathsource.horizontalFlip);
    const vFlip = Boolean(pathsource.verticalFlip);
    // 接続線 (3009) では connectionLinePathSource.super が実パス (type/outset 含む) を運ぶため clps を優先する
    const src = clps || bps;

    if (src?.path?.elements?.length) {
      let elements = src.path.elements.map((el) => ({
        type: Number(el.type),
        points: (el.points || []).map((pt) => ({ x: Number(pt.x || 0), y: Number(pt.y || 0) })),
      }));
      let natW = Number(src.naturalSize?.width || 0);
      let natH = Number(src.naturalSize?.height || 0);
      if (!clps) {
        const normed = normalizeElementsToBBox(elements, natW, natH);
        elements = normed.elements;
        natW = normed.natW;
        natH = normed.natH;
      } else {
        // 接続線でも要素座標が naturalSize 枠から平行移動して保存されている場合は原点へ戻す
        const rawBbox = computePathBounds(elements, 1);
        if (rawBbox) {
          const shiftX = rawBbox.minX > 1e-4 && rawBbox.maxX > natW + 1e-4 ? rawBbox.minX : 0;
          const shiftY = rawBbox.minY > 1e-4 && rawBbox.maxY > natH + 1e-4 ? rawBbox.minY : 0;
          if (shiftX > 0 || shiftY > 0) {
            elements = elements.map((el) => ({
              ...el,
              points: el.points.map((pt) => ({ x: pt.x - shiftX, y: pt.y - shiftY })),
            }));
          }
        }
      }
      const out = {
        isConnection: Boolean(clps),
        elements,
        naturalWidth: natW,
        naturalHeight: natH,
        targetWidth: targetW,
        targetHeight: targetH,
        horizontalFlip: hFlip,
        verticalFlip: vFlip,
      };
      if (connSrc) {
        out.connectionType = Number(connSrc.type || 0);
        out.outsetFrom = Number.isFinite(connSrc.outsetFrom)
          ? Math.max(0, Number(connSrc.outsetFrom))
          : 0;
        out.outsetTo = Number.isFinite(connSrc.outsetTo)
          ? Math.max(0, Number(connSrc.outsetTo))
          : 0;
      }
      return out;
    }

    if (ebps?.subpaths?.length) {
      const rawElements = convertEditableSubpaths(ebps.subpaths);
      if (rawElements.length > 0) {
        const normed = normalizeElementsToBBox(
          rawElements,
          Number(ebps.naturalSize?.width || targetW),
          Number(ebps.naturalSize?.height || targetH),
        );
        return {
          isConnection: false,
          elements: normed.elements,
          naturalWidth: normed.natW,
          naturalHeight: normed.natH,
          targetWidth: targetW,
          targetHeight: targetH,
          horizontalFlip: hFlip,
          verticalFlip: vFlip,
        };
      }
    }

    if (cps) {
      return {
        isConnection: false,
        elements: [],
        callout: {
          tailPosition: cps.tailPosition
            ? { x: Number(cps.tailPosition.x || 0), y: Number(cps.tailPosition.y || 0) }
            : { x: 20, y: (Number(cps.naturalSize?.height) || targetH) + 20 },
          tailSize: Number(cps.tailSize || 24),
          cornerRadius: Number(cps.cornerRadius || 12),
          centerTail: Boolean(cps.centerTail),
        },
        naturalWidth: Number(cps.naturalSize?.width || targetW),
        naturalHeight: Number(cps.naturalSize?.height || targetH),
        targetWidth: targetW,
        targetHeight: targetH,
        horizontalFlip: hFlip,
        verticalFlip: vFlip,
      };
    }

    if (sps) {
      return {
        isConnection: false,
        elements: [],
        scalarType: Number(sps.type || 0),
        scalarValue: Number(sps.scalar || 0),
        naturalWidth: Number(sps.naturalSize?.width || targetW),
        naturalHeight: Number(sps.naturalSize?.height || targetH),
        targetWidth: targetW,
        targetHeight: targetH,
        horizontalFlip: hFlip,
        verticalFlip: vFlip,
      };
    }

    if (pps) {
      return {
        isConnection: false,
        elements: [],
        pointType: Number(pps.type || 0),
        controlPoint: pps.point
          ? { x: Number(pps.point.x || 0), y: Number(pps.point.y || 0) }
          : null,
        naturalWidth: Number(pps.naturalSize?.width || targetW),
        naturalHeight: Number(pps.naturalSize?.height || targetH),
        targetWidth: targetW,
        targetHeight: targetH,
        horizontalFlip: hFlip,
        verticalFlip: vFlip,
      };
    }

    return null;
  }

  extractor.path = {
    convertEditableSubpaths,
    extractPathElements,
  };
})();
