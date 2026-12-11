// src/rich_keynote_extractor.js — Keynote (.key / .iwa) からグループ・接続線・スタイル・文字ランを含むリッチシーンを抽出

(() => {
  const root = globalThis.Key2Pdf ?? (globalThis.Key2Pdf = {});

  const DEFAULT_SCENE_WIDTH = 1920;
  const DEFAULT_SCENE_HEIGHT = 1080;

  /**
   * 参照オブジェクトから文字列 ID を取り出す
   * @param {{ identifier?: string | number | bigint } | null | undefined} ref
   * @returns {string | undefined}
   */
  function refId(ref) {
    return ref?.identifier == null ? undefined : String(ref.identifier);
  }

  /**
   * Keynote カラー構造体を rgba() 文字列へ変換する
   * @param {{ r?: number, g?: number, b?: number, a?: number } | null | undefined} color
   * @returns {string | undefined}
   */
  function toRgba(color) {
    if (!color || ![color.r, color.g, color.b].every(Number.isFinite)) {
      return undefined;
    }
    const ch = (v) => Math.round(Math.min(1, Math.max(0, Number(v))) * 255);
    const alpha = Number.isFinite(color.a) ? Math.min(1, Math.max(0, Number(color.a))) : 1;
    return `rgba(${ch(color.r)}, ${ch(color.g)}, ${ch(color.b)}, ${alpha})`;
  }

  /**
   * オブジェクトの Geometry を取得する
   * @param {object} data
   * @returns {object | undefined}
   */
  function getGeometry(data) {
    return data?.super?.geometry || data?.super?.super?.geometry ||
      data?.super?.super?.super?.geometry;
  }

  /**
   * PathSource を取得する (2011 ShapeInfo や 3009 ConnectionLine は data.super.pathsource に格納される)
   * @param {object} data
   * @returns {object | undefined}
   */
  function getPathSource(data) {
    return data?.pathsource || data?.super?.pathsource || data?.super?.super?.pathsource;
  }

  /**
   * Storage 参照 ID を取得する
   * @param {object} data
   * @returns {string | undefined}
   */
  function getStorageId(data) {
    return (
      refId(data?.ownedStorage) ||
      refId(data?.deprecatedStorage) ||
      refId(data?.super?.ownedStorage) ||
      refId(data?.super?.deprecatedStorage)
    );
  }

  /**
   * Style 参照 ID を取得する
   * @param {object} data
   * @returns {string | undefined}
   */
  function getStyleId(data) {
    return (
      refId(data?.style) ||
      refId(data?.super?.style) ||
      refId(data?.super?.super?.style) ||
      refId(data?.super?.super?.super?.style)
    );
  }

  /**
   * 描画オブジェクトの style 参照 ID をオブジェクト単位で解決する
   * 実スキーマ確認結果: TSD.GroupArchive (3008) は style フィールドを持たず、
   * その super である TSD.DrawableArchive にも style は無い (opacity は style 参照経由
   * TSD.ShapeStylePropertiesArchive #3 のみ)。 そのためグループのスタイルは
   * 同一オブジェクトに同居する style 参照を持つ別メッセージから探す
   * @param {object | undefined} objEntry
   * @param {object} primaryData
   * @returns {string | undefined}
   */
  function getObjectStyleId(objEntry, primaryData) {
    const direct = getStyleId(primaryData);
    if (direct) return direct;
    for (const m of objEntry?.messages || []) {
      const id = getStyleId(m?.data);
      if (id) return id;
    }
    return undefined;
  }

  /**
   * スタイル継承親 ID を取得する
   * @param {object} data
   * @returns {string | undefined}
   */
  function getParentStyleId(data) {
    return (
      refId(data?.super?.parent) ||
      refId(data?.super?.super?.parent) ||
      refId(data?.super?.super?.super?.parent)
    );
  }

  /**
   * Alignment 数値を CSS 揃えへ正規化する
   * Keynote alignment: 0=left, 1=right, 2=center, 3=justify, 4=natural(left)
   * @param {number} val
   * @returns {"left" | "center" | "right"}
   */
  function normalizeAlignment(val) {
    if (val === 2) return "center";
    if (val === 1) return "right";
    return "left";
  }

  /**
   * TSP.Point を正規化する (実スキーマ: #1 x / #2 y の double)
   * @param {object} pt
   * @returns {{ x: number, y: number } | null}
   */
  function parsePoint(pt) {
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
    return { x: Number(pt.x), y: Number(pt.y) };
  }

  /**
   * TSD.TransformGradientArchive を正規化する
   * 実スキーマ: #1 start (TSP.Point) / #2 end (TSP.Point) / #3 baseNaturalSize (TSP.Size)
   * @param {object} tg
   * @returns {{ start: { x: number, y: number } | null, end: { x: number, y: number } | null, baseNaturalSize: { width: number, height: number } | null } | null}
   */
  function parseTransformGradient(tg) {
    if (!tg || typeof tg !== "object") return null;
    const start = parsePoint(tg.start);
    const end = parsePoint(tg.end);
    let baseNaturalSize = null;
    const bns = tg.baseNaturalSize;
    if (
      bns && Number.isFinite(bns.width) && Number.isFinite(bns.height) &&
      Number(bns.width) > 0 && Number(bns.height) > 0
    ) {
      baseNaturalSize = { width: Number(bns.width), height: Number(bns.height) };
    }
    if (!start && !end && !baseNaturalSize) return null;
    return { start, end, baseNaturalSize };
  }

  /**
   * GradientArchive を正規化する
   * 実スキーマ: #1 type / #2 stops / #3 opacity / #5 anglegradient / #6 transformgradient
   * @param {object} grad
   * @returns {object | null}
   */
  function parseGradient(grad) {
    if (!grad || !Array.isArray(grad.stops) || grad.stops.length === 0) return null;
    const stops = grad.stops
      .map((st) => ({
        fraction: Number.isFinite(st?.fraction) ? Math.min(1, Math.max(0, Number(st.fraction))) : 0,
        color: toRgba(st?.color) || "rgba(0, 0, 0, 1)",
      }))
      .sort((a, b) => a.fraction - b.fraction);
    if (stops.length === 0) return null;
    const out = {
      type: Number(grad.type || 0) === 1 ? "radial" : "linear",
      angle: Number(grad.anglegradient?.gradientangle || 0),
      opacity: Number.isFinite(grad.opacity) ? Number(grad.opacity) : 1,
      stops,
    };
    const tg = parseTransformGradient(grad.transformgradient);
    if (tg) {
      if (tg.start) out.start = tg.start;
      if (tg.end) out.end = tg.end;
      if (tg.baseNaturalSize) out.baseNaturalSize = tg.baseNaturalSize;
    }
    return out;
  }

  /**
   * FillArchive (color / gradient / image) を共通解析する
   * @param {object} fillObj
   * @returns {{ fillColor: string | null, fillGradient: object | null, fillImage: object | null }}
   */
  function parseFillArchive(fillObj) {
    if (!fillObj || typeof fillObj !== "object") {
      return { fillColor: null, fillGradient: null, fillImage: null };
    }
    if (fillObj.gradient) {
      return {
        fillColor: null,
        fillGradient: parseGradient(fillObj.gradient),
        fillImage: null,
      };
    }
    if (fillObj.image) {
      const mediaId = refId(fillObj.image.imagedata) || refId(fillObj.image.databaseImagedata);
      return {
        fillColor: null,
        fillGradient: null,
        fillImage: mediaId
          ? {
            mediaId,
            technique: Number(fillObj.image.technique ?? 3),
            fillWidth: Number(fillObj.image.fillsize?.width || 0),
            fillHeight: Number(fillObj.image.fillsize?.height || 0),
          }
          : null,
      };
    }
    if (fillObj.color) {
      return {
        fillColor: toRgba(fillObj.color) || null,
        fillGradient: null,
        fillImage: null,
      };
    }
    return { fillColor: null, fillGradient: null, fillImage: null };
  }

  /**
   * ShadowArchive を正規化する
   * @param {object | undefined} shadowObj
   * @returns {object | null}
   */
  function parseShadowArchive(shadowObj) {
    if (!shadowObj || shadowObj.isEnabled === false) return null;
    if (
      shadowObj.isEnabled !== true &&
      !shadowObj.color &&
      !Number.isFinite(shadowObj.offset) &&
      !Number.isFinite(shadowObj.radius)
    ) {
      return null;
    }
    const baseColor = toRgba(shadowObj.color) || "rgba(0, 0, 0, 0.35)";
    const opacity = Number.isFinite(shadowObj.opacity)
      ? Math.min(1, Math.max(0, Number(shadowObj.opacity)))
      : null;
    let color = baseColor;
    if (opacity !== null) {
      const m = baseColor.match(
        /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i,
      );
      if (m) {
        const baseA = m[4] !== undefined ? Number(m[4]) : 1;
        color = `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${Number((baseA * opacity).toFixed(3))})`;
      }
    }
    return {
      color,
      angle: Number(shadowObj.angle || 315),
      offset: Number.isFinite(shadowObj.offset) ? Number(shadowObj.offset) : 4,
      radius: Number.isFinite(shadowObj.radius) ? Math.max(0, Number(shadowObj.radius)) : 4,
    };
  }

  /**
   * ShapeStyleArchive (type 2025 / 3015) の継承チェーンを解決する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveShapeStyle(un, styleId, visited = new Set()) {
    if (!styleId || visited.has(styleId)) {
      return {
        fillColor: null,
        fillGradient: null,
        fillImage: null,
        strokeColor: null,
        strokeWidth: 0,
        strokeCap: null,
        strokeJoin: null,
        miterLimit: null,
        dashPattern: null,
        smartStroke: null,
        shadow: null,
        reflection: null,
        headLineEnd: null,
        tailLineEnd: null,
        verticalAlign: "top",
        padding: { top: 4, right: 4, bottom: 4, left: 4 },
        opacity: 1,
      };
    }
    visited.add(styleId);

    const entry = un.get(styleId);
    const msgs = (entry?.messages || []).filter((m) =>
      m?.info?.type === 2025 || m?.info?.type === 3015
    );
    if (msgs.length === 0) {
      return resolveShapeStyle(un, undefined, visited);
    }

    const parentId = msgs.map((m) => getParentStyleId(m.data)).find(Boolean);
    const resolved = resolveShapeStyle(un, parentId, visited);

    for (const msg of msgs) {
      const propsList = [msg.data?.super?.shapeProperties, msg.data?.shapeProperties].filter(
        Boolean,
      );
      for (const sp of propsList) {
        if (sp.fill && typeof sp.fill === "object") {
          // fill: {} は親の fill を明示的に透過で上書きする意味
          const parsedFill = parseFillArchive(sp.fill);
          resolved.fillColor = parsedFill.fillColor;
          resolved.fillGradient = parsedFill.fillGradient;
          resolved.fillImage = parsedFill.fillImage;
        }
        if (sp.stroke && typeof sp.stroke === "object") {
          const patternType = sp.stroke.pattern?.type;
          if (patternType === 2) {
            resolved.strokeWidth = 0;
            resolved.strokeColor = null;
          } else {
            if (sp.stroke.color) {
              resolved.strokeColor = toRgba(sp.stroke.color) || "#000000";
            }
            if (Number.isFinite(sp.stroke.width)) {
              resolved.strokeWidth = Number(sp.stroke.width);
            }
            if (Number.isFinite(sp.stroke.cap)) {
              const caps = ["butt", "round", "square"];
              resolved.strokeCap = caps[Number(sp.stroke.cap)] || null;
            }
            if (Number.isFinite(sp.stroke.join)) {
              const joins = ["miter", "round", "bevel"];
              resolved.strokeJoin = joins[Number(sp.stroke.join)] || null;
            }
            if (Number.isFinite(sp.stroke.miterLimit) && Number(sp.stroke.miterLimit) > 0) {
              resolved.miterLimit = Number(sp.stroke.miterLimit);
            }
            const rawDash = sp.stroke.pattern?.pattern;
            if (
              patternType !== 1 &&
              Array.isArray(rawDash) &&
              rawDash.some((n) => Number(n) > 0)
            ) {
              resolved.dashPattern = rawDash.filter((n) => Number(n) > 0).map(Number);
            } else if (patternType === 1) {
              resolved.dashPattern = null;
            }
            // 実スキーマ TSD.SmartStrokeArchive: #2 stroke_name / #3 random_seed /
            // #4 parameterValues / #5 pattern_offset_distance
            if (sp.stroke.smartStroke && typeof sp.stroke.smartStroke === "object") {
              const ss = sp.stroke.smartStroke;
              resolved.smartStroke = {
                strokeName: typeof ss.strokeName === "string" && ss.strokeName
                  ? ss.strokeName
                  : null,
                randomSeed: Number.isFinite(ss.randomSeed) ? Number(ss.randomSeed) : null,
                patternOffsetDistance: Number.isFinite(ss.patternOffsetDistance)
                  ? Number(ss.patternOffsetDistance)
                  : null,
              };
            }
          }
        }
        // 実スキーマ TSD.ReflectionArchive: #1 opacity (反射の不透明度)
        if (sp.reflection && typeof sp.reflection === "object") {
          const ro = sp.reflection;
          const opacity = Number.isFinite(ro.opacity)
            ? Math.min(1, Math.max(0, Number(ro.opacity)))
            : 1;
          resolved.reflection = {
            opacity,
            transparency: Number((1 - opacity).toFixed(3)),
          };
        }
        if (sp.shadow && typeof sp.shadow === "object") {
          resolved.shadow = parseShadowArchive(sp.shadow);
        }
        if (sp.headLineEnd && typeof sp.headLineEnd === "object") {
          resolved.headLineEnd = parseLineEnd(sp.headLineEnd);
        }
        if (sp.tailLineEnd && typeof sp.tailLineEnd === "object") {
          resolved.tailLineEnd = parseLineEnd(sp.tailLineEnd);
        }
        if (Number.isFinite(sp.verticalAlignment)) {
          resolved.verticalAlign = sp.verticalAlignment === 1
            ? "middle"
            : sp.verticalAlignment === 2
            ? "bottom"
            : "top";
        }
        if (sp.paddingNull === true) {
          resolved.padding = { top: 0, right: 0, bottom: 0, left: 0 };
        } else if (sp.padding) {
          resolved.padding = {
            top: Number(sp.padding.top || 0),
            right: Number(sp.padding.right || 0),
            bottom: Number(sp.padding.bottom || 0),
            left: Number(sp.padding.left || 0),
          };
        }
        if (Number.isFinite(sp.opacity)) {
          resolved.opacity = Number(sp.opacity);
        }
        if (sp.paragraphStyleNull === true) {
          delete resolved.paragraphStyle;
        } else if (sp.paragraphStyle) {
          resolved.paragraphStyle = refId(sp.paragraphStyle);
        }
      }
    }
    return resolved;
  }

  /**
   * TSWP.ColumnsArchive を描画用の段組情報へ正規化する
   * - equalColumns: { count, gap } の等幅段組
   * - nonEqualColumns: { first, following: [{ gap, width }] } の個別幅段組
   * @param {object} columnsArchive
   * @returns {{ mode: "equal", count: number, gap: number } | { mode: "nonEqual", first: number, following: Array<{ gap: number, width: number }> } | null}
   */
  function normalizeColumnsArchive(columnsArchive) {
    const ec = columnsArchive?.equalColumns;
    if (ec) {
      return {
        mode: "equal",
        count: Math.max(1, Math.round(Number(ec.count) || 1)),
        gap: Math.max(0, Number(ec.gap) || 0),
      };
    }
    const nec = columnsArchive?.nonEqualColumns;
    if (nec) {
      return {
        mode: "nonEqual",
        first: Math.max(0, Number(nec.first) || 0),
        following: (Array.isArray(nec.following) ? nec.following : []).map((f) => ({
          gap: Math.max(0, Number(f?.gap) || 0),
          width: Math.max(0, Number(f?.width) || 0),
        })),
      };
    }
    return null;
  }

  /**
   * ColumnStyleArchive (type 2024) の継承チェーンを解決する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveColumnStyle(un, styleId, visited = new Set()) {
    if (!styleId || visited.has(styleId)) return {};
    visited.add(styleId);

    const entry = un.get(styleId);
    const msg = (entry?.messages || []).find((m) => m?.info?.type === 2024);
    if (!msg) return {};

    const next = resolveColumnStyle(un, getParentStyleId(msg.data), visited);
    const cp = msg.data?.columnProperties;
    if (!cp) return next;

    if (Number.isFinite(cp.verticalAlignment)) {
      next.verticalAlign = cp.verticalAlignment === 1
        ? "middle"
        : cp.verticalAlignment === 2
        ? "bottom"
        : "top";
    }
    if (cp.paddingNull === true) {
      next.padding = { top: 0, right: 0, bottom: 0, left: 0 };
    } else if (cp.padding) {
      next.padding = {
        top: Number(cp.padding.top || 0),
        right: Number(cp.padding.right || 0),
        bottom: Number(cp.padding.bottom || 0),
        left: Number(cp.padding.left || 0),
      };
    } else if (cp.margins && !next.padding) {
      next.padding = {
        top: Number(cp.margins.top || 0),
        right: Number(cp.margins.right || 0),
        bottom: Number(cp.margins.bottom || 0),
        left: Number(cp.margins.left || 0),
      };
    }
    if (typeof cp.shrinkToFit === "boolean") {
      next.shrinkToFit = cp.shrinkToFit;
    }
    // 多段組 (columns): columnsNull は明示的な「段組なし」、columns は等幅/個別幅の段組設定
    if (cp.columnsNull === true) {
      next.columns = null;
    } else if (cp.columns) {
      next.columns = normalizeColumnsArchive(cp.columns);
    }
    if (typeof cp.continuous === "boolean") {
      next.continuous = cp.continuous;
    }
    if (Number.isFinite(cp.minHorizontalInset)) {
      next.minHorizontalInset = Number(cp.minHorizontalInset);
    }
    if (typeof cp.verticalText === "boolean") {
      next.verticalText = cp.verticalText;
    }
    if (Number.isFinite(cp.writingDirection)) {
      next.writingDirection = Number(cp.writingDirection);
    }
    return next;
  }

  /**
   * SlideStyleArchive (type 9) の継承チェーンを解決し背景塗り・プレースホルダ可視性を取得する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveSlideStyle(un, styleId, visited = new Set()) {
    if (!styleId || visited.has(styleId)) {
      return {
        fillColor: null,
        fillGradient: null,
        fillImage: null,
        titlePlaceholderVisibility: true,
        bodyPlaceholderVisibility: true,
        objectPlaceholderVisibility: true,
        slideNumberPlaceholderVisibility: true,
      };
    }
    visited.add(styleId);

    const entry = un.get(styleId);
    const msg = (entry?.messages || []).find((m) => m?.info?.type === 9);
    if (!msg) {
      return resolveSlideStyle(un, undefined, visited);
    }

    const parentId = getParentStyleId(msg.data);
    const resolved = resolveSlideStyle(un, parentId, visited);
    const sp = msg.data?.slideProperties || msg.data?.super?.slideProperties;
    if (sp?.fill && typeof sp.fill === "object") {
      const parsedFill = parseFillArchive(sp.fill);
      resolved.fillColor = parsedFill.fillColor;
      resolved.fillGradient = parsedFill.fillGradient;
      resolved.fillImage = parsedFill.fillImage;
    }
    if (typeof sp?.titlePlaceholderVisibility === "boolean") {
      resolved.titlePlaceholderVisibility = sp.titlePlaceholderVisibility;
    }
    if (typeof sp?.bodyPlaceholderVisibility === "boolean") {
      resolved.bodyPlaceholderVisibility = sp.bodyPlaceholderVisibility;
    }
    if (typeof sp?.objectPlaceholderVisibility === "boolean") {
      resolved.objectPlaceholderVisibility = sp.objectPlaceholderVisibility;
    }
    if (typeof sp?.slideNumberPlaceholderVisibility === "boolean") {
      resolved.slideNumberPlaceholderVisibility = sp.slideNumberPlaceholderVisibility;
    }
    return resolved;
  }

  /**
   * 矢尻定義を正規化する
   * @param {object} endObj
   * @returns {object | null}
   */
  function parseLineEnd(endObj) {
    if (!endObj || endObj.identifier === "none") return null;
    const rawElements = endObj.path?.elements || [];
    if (rawElements.length === 0 && !endObj.identifier) return null;
    const elements = rawElements.map((el) => ({
      type: Number(el.type),
      points: (el.points || []).map((pt) => ({ x: Number(pt.x || 0), y: Number(pt.y || 0) })),
    }));
    const endPoint = endObj.endPoint &&
        Number.isFinite(Number(endObj.endPoint.x)) &&
        Number.isFinite(Number(endObj.endPoint.y))
      ? { x: Number(endObj.endPoint.x), y: Number(endObj.endPoint.y) }
      : null;
    return {
      identifier: endObj.identifier || "arrow",
      isFilled: endObj.isFilled !== false,
      lineJoin: Number.isFinite(Number(endObj.lineJoin)) ? Number(endObj.lineJoin) : 0,
      endPoint,
      elements,
    };
  }

  /**
   * 文字・段落スタイル (type 2021 / 2022) の継承チェーンを解決する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveCharParaStyle(un, styleId, visited = new Set()) {
    if (!styleId || visited.has(styleId)) return {};
    visited.add(styleId);

    const entry = un.get(styleId);
    const msg = (entry?.messages || []).find((m) =>
      m?.info?.type === 2021 || m?.info?.type === 2022
    );
    if (!msg) return {};

    const parent = resolveCharParaStyle(un, getParentStyleId(msg.data), visited);
    const cp = msg.data?.charProperties || {};
    const pp = msg.data?.paraProperties || {};

    const next = { ...parent };
    if (Number.isFinite(cp.fontSize) && Number(cp.fontSize) > 0) {
      next.fontSize = Number(cp.fontSize);
    }
    if (cp.fontNameNull === true) {
      delete next.fontName;
    } else if (cp.fontName) {
      next.fontName = String(cp.fontName);
    }
    if (cp.fontColorNull === true) {
      delete next.color;
    } else {
      const fg = toRgba(cp.fontColor || cp.tsdFill?.color);
      if (fg) next.color = fg;
    }
    if (cp.backgroundColorNull === true) {
      next.backgroundColor = null;
    } else if (cp.backgroundColor) {
      next.backgroundColor = toRgba(cp.backgroundColor) || next.backgroundColor;
    }
    if (typeof cp.bold === "boolean") next.bold = cp.bold;
    if (typeof cp.italic === "boolean") next.italic = cp.italic;
    if (Number.isFinite(cp.underline)) next.underline = Number(cp.underline) > 0;
    if (Number.isFinite(cp.strikethru)) next.strikethru = Number(cp.strikethru) > 0;
    if (cp.underlineColorNull === true) {
      delete next.underlineColor;
    } else if (cp.underlineColor) {
      next.underlineColor = toRgba(cp.underlineColor) || next.underlineColor;
    }
    if (cp.strikethruColorNull === true) {
      delete next.strikethruColor;
    } else if (cp.strikethruColor) {
      next.strikethruColor = toRgba(cp.strikethruColor) || next.strikethruColor;
    }
    if (Number.isFinite(cp.superscript)) next.superscript = Number(cp.superscript);
    if (Number.isFinite(cp.capitalization)) next.capitalization = Number(cp.capitalization);
    if (Number.isFinite(cp.tracking)) next.tracking = Number(cp.tracking);
    if (Number.isFinite(cp.baselineShift)) next.baselineShift = Number(cp.baselineShift);
    if (cp.tsdStrokeNull === true) {
      delete next.textStroke;
    } else if (cp.tsdStroke && cp.tsdStroke.pattern?.type !== 2) {
      const sc = toRgba(cp.tsdStroke.color);
      const sw = Number(cp.tsdStroke.width || 0);
      if (sc && sw > 0) next.textStroke = { color: sc, width: sw };
    } else if (Number.isFinite(cp.outline) && Number(cp.outline) > 0) {
      const oc = toRgba(cp.outlineColor) || next.color || "#000000";
      next.textStroke = { color: oc, width: Number(cp.outline) };
    }
    if (cp.shadowNull === true) {
      delete next.textShadow;
    } else if (cp.shadow) {
      const sh = parseShadowArchive(cp.shadow);
      if (sh) next.textShadow = sh;
    }

    if (pp.fillNull === true) {
      delete next.paraFillColor;
    } else if (pp.fill) {
      const direct = toRgba(pp.fill);
      const pf = direct ? { fillColor: direct } : parseFillArchive(pp.fill);
      if (pf.fillColor) next.paraFillColor = pf.fillColor;
    }
    if (pp.listStyleNull === true) {
      delete next.listStyleId;
    } else if (pp.listStyle) {
      next.listStyleId = refId(pp.listStyle);
    }

    if (Number.isFinite(pp.alignment)) {
      next.align = normalizeAlignment(Number(pp.alignment));
    }
    if (pp.lineSpacingNull === true) {
      delete next.lineHeight;
      delete next.lineSpacing;
    } else if (pp.lineSpacing && typeof pp.lineSpacing === "object") {
      if (Number.isFinite(pp.lineSpacing.amount)) {
        const mode = Number.isFinite(pp.lineSpacing.mode) ? Number(pp.lineSpacing.mode) : 0;
        const amount = Number(pp.lineSpacing.amount);
        if (mode === 0) {
          if (amount > 0) {
            next.lineHeight = amount;
            next.lineSpacing = { mode: 0, amount };
          }
        } else if (mode >= 1 && mode <= 4 && amount >= 0) {
          next.lineSpacing = { mode, amount };
          if (mode === 2 && amount > 0) {
            delete next.lineHeight;
          }
        }
      } else {
        // Keynote のデフォルト lineSpacing: {} は倍率 1.0 を意味する
        next.lineHeight = 1.0;
        next.lineSpacing = { mode: 0, amount: 1.0 };
      }
    }
    if (Number.isFinite(pp.spaceBefore)) next.spaceBefore = Number(pp.spaceBefore);
    if (Number.isFinite(pp.spaceAfter)) next.spaceAfter = Number(pp.spaceAfter);
    if (Number.isFinite(pp.leftIndent)) next.leftIndent = Number(pp.leftIndent);
    if (Number.isFinite(pp.firstLineIndent)) next.firstLineIndent = Number(pp.firstLineIndent);
    if (Number.isFinite(pp.rightIndent)) next.rightIndent = Number(pp.rightIndent);
    if (Number.isFinite(pp.defaultTabStops)) next.defaultTabStops = Number(pp.defaultTabStops);
    if (pp.tabsNull === true) {
      delete next.tabs;
    } else if (pp.tabs && Array.isArray(pp.tabs.tabs)) {
      // TSWP.TabsArchive.tabs: [{ position, alignment, leader }] を正規化する
      // alignment は TabArchive.TabAlignmentType (0=left, 1=center, 2=right, 3=decimal)
      next.tabs = pp.tabs.tabs
        .map((t) => ({
          pos: Number.isFinite(Number(t?.position)) ? Number(t.position) : 0,
          alignment: Number.isFinite(Number(t?.alignment)) ? Number(t.alignment) : 0,
          leader: typeof t?.leader === "string" ? t.leader : "",
        }))
        .filter((t) => t.pos > 0)
        .sort((a, b) => a.pos - b.pos);
    }

    return next;
  }

  /**
   * ListStyleArchive (type 2023) の継承チェーンを解決する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveListStyle(un, styleId, visited = new Set()) {
    if (!styleId || visited.has(styleId)) {
      return {
        labelTypes: [],
        strings: [],
        numberTypes: [],
        indents: [],
        textIndents: [],
        tieredNumbers: [],
        fontColor: null,
        fontName: null,
      };
    }
    visited.add(styleId);

    const entry = un.get(styleId);
    const msg = (entry?.messages || []).find((m) => m?.info?.type === 2023);
    if (!msg) {
      return resolveListStyle(un, undefined, visited);
    }

    const parent = resolveListStyle(un, getParentStyleId(msg.data), visited);
    const d = msg.data || {};
    const mergeArr = (base, over) => {
      if (!Array.isArray(over) || over.length === 0) return base;
      const out = [...base];
      for (let i = 0; i < over.length; i++) {
        if (over[i] !== undefined && over[i] !== null) out[i] = over[i];
      }
      return out;
    };
    let fontColor = parent.fontColor;
    if (d.fontColorNull === true) fontColor = null;
    else if (d.fontColor) fontColor = toRgba(d.fontColor) || fontColor;

    let fontName = parent.fontName;
    if (d.fontNameNull === true) fontName = null;
    else if (d.fontName) fontName = String(d.fontName);

    return {
      labelTypes: mergeArr(parent.labelTypes, d.labelTypes),
      strings: mergeArr(parent.strings, d.strings),
      numberTypes: mergeArr(parent.numberTypes, d.numberTypes),
      indents: mergeArr(parent.indents, d.indents),
      textIndents: mergeArr(parent.textIndents, d.textIndents),
      tieredNumbers: mergeArr(parent.tieredNumbers, d.tieredNumbers),
      fontColor,
      fontName,
    };
  }

  function toRoman(num, upper = true) {
    const map = [
      [1000, "M"],
      [900, "CM"],
      [500, "D"],
      [400, "CD"],
      [100, "C"],
      [90, "XC"],
      [50, "L"],
      [40, "XL"],
      [10, "X"],
      [9, "IX"],
      [5, "V"],
      [4, "IV"],
      [1, "I"],
    ];
    let n = Math.max(1, Math.floor(num));
    let res = "";
    for (const [val, sym] of map) {
      while (n >= val) {
        res += sym;
        n -= val;
      }
    }
    return upper ? res : res.toLowerCase();
  }

  function toAlpha(num, upper = true) {
    let n = Math.max(1, Math.floor(num));
    let res = "";
    while (n > 0) {
      n--;
      res = String.fromCharCode((upper ? 65 : 97) + (n % 26)) + res;
      n = Math.floor(n / 26);
    }
    return res;
  }

  function formatListNumber(numType, count) {
    switch (Number(numType || 0)) {
      case 1:
        return `(${count})`;
      case 2:
        return `${count})`;
      case 3:
        return `${toRoman(count, true)}.`;
      case 4:
        return `(${toRoman(count, true)})`;
      case 5:
        return `${toRoman(count, true)})`;
      case 6:
        return `${toRoman(count, false)}.`;
      case 7:
        return `(${toRoman(count, false)})`;
      case 8:
        return `${toRoman(count, false)})`;
      case 9:
        return `${toAlpha(count, true)}.`;
      case 10:
        return `(${toAlpha(count, true)})`;
      case 11:
        return `${toAlpha(count, true)})`;
      case 12:
        return `${toAlpha(count, false)}.`;
      case 13:
        return `(${toAlpha(count, false)})`;
      case 14:
        return `${toAlpha(count, false)})`;
      default:
        return `${count}.`;
    }
  }

  function applyCapitalization(text, capType) {
    const t = String(text || "");
    if (capType === 1 || capType === 2) return t.toUpperCase();
    if (capType === 3) {
      return t.replace(/\b\p{L}/gu, (ch) => ch.toLocaleUpperCase());
    }
    return t;
  }

  const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1);

  // ICU Date Format のロケール別リソース (Keynote で頻出する en / ja / zh、不明ロケールは en 扱い)
  const DATE_LOCALE_DATA = {
    en: {
      monthsFull: [
        "January",
        "February",
        "March",
        "April",
        "May",
        "June",
        "July",
        "August",
        "September",
        "October",
        "November",
        "December",
      ],
      monthsShort: [
        "Jan",
        "Feb",
        "Mar",
        "Apr",
        "May",
        "Jun",
        "Jul",
        "Aug",
        "Sep",
        "Oct",
        "Nov",
        "Dec",
      ],
      weekdaysFull: [
        "Sunday",
        "Monday",
        "Tuesday",
        "Wednesday",
        "Thursday",
        "Friday",
        "Saturday",
      ],
      weekdaysShort: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
      ampm: ["AM", "PM"],
      dateTimeSep: ", ",
      datePatterns: { 1: "M/d/yy", 2: "MMM d, y", 3: "MMMM d, y", 4: "EEEE, MMMM d, y" },
      timePatterns: { 1: "h:mm a", 2: "h:mm:ss a", 3: "h:mm:ss a", 4: "h:mm:ss a" },
    },
    ja: {
      monthsFull: [
        "1月",
        "2月",
        "3月",
        "4月",
        "5月",
        "6月",
        "7月",
        "8月",
        "9月",
        "10月",
        "11月",
        "12月",
      ],
      monthsShort: [
        "1月",
        "2月",
        "3月",
        "4月",
        "5月",
        "6月",
        "7月",
        "8月",
        "9月",
        "10月",
        "11月",
        "12月",
      ],
      weekdaysFull: ["日曜日", "月曜日", "火曜日", "水曜日", "木曜日", "金曜日", "土曜日"],
      weekdaysShort: ["日", "月", "火", "水", "木", "金", "土"],
      ampm: ["午前", "午後"],
      dateTimeSep: " ",
      datePatterns: { 1: "yy/MM/dd", 2: "yyyy/MM/dd", 3: "yyyy年M月d日", 4: "yyyy年M月d日EEEE" },
      timePatterns: { 1: "H:mm", 2: "H:mm:ss", 3: "H:mm:ss", 4: "H:mm:ss" },
    },
    zh: {
      monthsFull: [
        "1月",
        "2月",
        "3月",
        "4月",
        "5月",
        "6月",
        "7月",
        "8月",
        "9月",
        "10月",
        "11月",
        "12月",
      ],
      monthsShort: [
        "1月",
        "2月",
        "3月",
        "4月",
        "5月",
        "6月",
        "7月",
        "8月",
        "9月",
        "10月",
        "11月",
        "12月",
      ],
      weekdaysFull: ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"],
      weekdaysShort: ["周日", "周一", "周二", "周三", "周四", "周五", "周六"],
      ampm: ["上午", "下午"],
      dateTimeSep: " ",
      datePatterns: { 1: "yy/MM/dd", 2: "yyyy/MM/dd", 3: "yyyy年M月d日", 4: "yyyy年M月d日EEEE" },
      timePatterns: { 1: "H:mm", 2: "H:mm:ss", 3: "H:mm:ss", 4: "H:mm:ss" },
    },
  };

  /**
   * localeIdentifier ("ja_JP" / "en-US" 等) からロケールキーを正規化する
   * @param {string | undefined} localeIdentifier
   * @returns {"en" | "ja" | "zh"}
   */
  function normalizeDateLocale(localeIdentifier) {
    const lang = String(localeIdentifier || "").toLowerCase().split(/[_\-@;]/)[0];
    return Object.prototype.hasOwnProperty.call(DATE_LOCALE_DATA, lang)
      ? /** @type {"en" | "ja" | "zh"} */ (lang)
      : "en";
  }

  /**
   * ICU / Unicode Date Format の単一トークンを描画する (日付成分は UTC で評価し既存デフォルトと一貫させる)
   * @param {string} ch トークン文字
   * @param {number} len 連続回数
   * @param {Date} date
   * @param {"en" | "ja" | "zh"} loc
   * @returns {string}
   */
  function renderIcuDateToken(ch, len, date, loc) {
    const L = DATE_LOCALE_DATA[loc];
    const pad2 = (v) => String(v).padStart(2, "0");
    switch (ch) {
      case "y":
        return len === 2
          ? pad2(date.getUTCFullYear() % 100)
          : String(date.getUTCFullYear()).padStart(len, "0");
      case "M": {
        const m = date.getUTCMonth();
        if (len >= 4) return L.monthsFull[m];
        if (len === 3) return L.monthsShort[m];
        return len >= 2 ? pad2(m + 1) : String(m + 1);
      }
      case "d":
        return len >= 2 ? pad2(date.getUTCDate()) : String(date.getUTCDate());
      case "E":
        return len >= 4 ? L.weekdaysFull[date.getUTCDay()] : L.weekdaysShort[date.getUTCDay()];
      case "H":
        return len >= 2 ? pad2(date.getUTCHours()) : String(date.getUTCHours());
      case "h": {
        const h12 = date.getUTCHours() % 12 === 0 ? 12 : date.getUTCHours() % 12;
        return len >= 2 ? pad2(h12) : String(h12);
      }
      case "m":
        return len >= 2 ? pad2(date.getUTCMinutes()) : String(date.getUTCMinutes());
      case "s":
        return len >= 2 ? pad2(date.getUTCSeconds()) : String(date.getUTCSeconds());
      case "a":
        return L.ampm[date.getUTCHours() < 12 ? 0 : 1];
      default:
        // 未対応トークンはリテラルとしてそのまま出力する
        return ch.repeat(len);
    }
  }

  /**
   * ICU / Unicode Date Format パターン (yyyy/MM/dd, M月d日, EEEE, '...' リテラル等) で日付をフォーマットする
   * @param {string} pattern
   * @param {Date} date
   * @param {string | undefined} localeIdentifier
   * @returns {string}
   */
  function formatIcuDateTimePattern(pattern, date, localeIdentifier) {
    const loc = normalizeDateLocale(localeIdentifier);
    let out = "";
    let i = 0;
    const n = pattern.length;
    while (i < n) {
      const ch = pattern[i];
      if (ch === "'") {
        // '...' はリテラル、'' は単一クォートのエスケープ
        if (pattern[i + 1] === "'") {
          out += "'";
          i += 2;
          continue;
        }
        let j = i + 1;
        let lit = "";
        while (j < n) {
          if (pattern[j] === "'") {
            if (pattern[j + 1] === "'") {
              lit += "'";
              j += 2;
              continue;
            }
            break;
          }
          lit += pattern[j];
          j++;
        }
        out += lit;
        i = j + 1;
        continue;
      }
      if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z")) {
        let j = i;
        while (j < n && pattern[j] === ch) j++;
        out += renderIcuDateToken(ch, j - i, date, loc);
        i = j;
        continue;
      }
      out += ch;
      i++;
    }
    return out;
  }

  /**
   * DateTimeFormatterStyle (0=None, 1=Short, 2=Medium, 3=Long, 4=Full) の組合せから
   * ロケール別の ICU パターンを組み立てる
   * @param {number} dateStyle
   * @param {number} timeStyle
   * @param {string | undefined} localeIdentifier
   * @returns {string}
   */
  function dateTimeStylePattern(dateStyle, timeStyle, localeIdentifier) {
    const loc = normalizeDateLocale(localeIdentifier);
    const L = DATE_LOCALE_DATA[loc];
    const d = Number(dateStyle) > 0 ? L.datePatterns[Number(dateStyle)] || "" : "";
    const t = Number(timeStyle) > 0 ? L.timePatterns[Number(timeStyle)] || "" : "";
    if (d && t) return d + L.dateTimeSep + t;
    return d || t;
  }

  /**
   * Apple epoch 秒 (2001-01-01 UTC 基準) をフォーマットする
   * DateTimeSmartFieldArchive (2034) の field を渡すと format (ICU) / dateStyle・timeStyle / localeIdentifier
   * を解釈し、無い場合やフォールバック時は従来のデフォルト (yyyy-MM-dd, UTC) を維持する
   * @param {number} seconds
   * @param {{ format?: string, localeIdentifier?: string, dateStyle?: number, timeStyle?: number } | undefined} [field]
   * @returns {string}
   */
  function formatAppleSecondsDate(seconds, field) {
    if (!Number.isFinite(seconds)) return "";
    const d = new Date(APPLE_EPOCH_MS + Number(seconds) * 1000);
    if (Number.isNaN(d.getTime())) return "";
    const format = field && typeof field.format === "string" ? field.format.trim() : "";
    if (format) return formatIcuDateTimePattern(format, d, field.localeIdentifier);
    const dateStyle = Number(field?.dateStyle || 0);
    const timeStyle = Number(field?.timeStyle || 0);
    if (dateStyle > 0 || timeStyle > 0) {
      const pattern = dateTimeStylePattern(dateStyle, timeStyle, field?.localeIdentifier);
      if (pattern) return formatIcuDateTimePattern(pattern, d, field?.localeIdentifier);
    }
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(d.getUTCDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  /**
   * アタッチメント / スマートフィールドオブジェクトから表示テキストを解決する
   * @param {Map<string, object>} un
   * @param {string | undefined} objId
   * @param {number | undefined} slideNumber
   * @param {{ rawText?: string, index?: number }} [ctx] ストレージ text とエントリ位置 (表示テキスト優先判定用)
   * @returns {string}
   */
  function resolveAttachmentOrFieldText(un, objId, slideNumber, ctx = {}) {
    if (!objId) return "";
    const msgs = un.get(objId)?.messages || [];
    for (const m of msgs) {
      const t = m?.info?.type;
      const d = m?.data;
      if (!d) continue;
      if (t === 22) return slideNumber ? String(slideNumber) : "";
      if (t === 2043) return String(d.stringValue || d.super?.stringEquivalent || "");
      if (t === 2008) return String(d.customMarkString || d.super?.stringEquivalent || "*");
      if (t === 14 || t === 2004 || t === 2007 || t === 2009) {
        return String(d.stringEquivalent || "");
      }
      if (t === 2034) {
        if (Number.isFinite(d.date?.seconds)) return formatAppleSecondsDate(d.date.seconds, d);
        return String(d.format || "");
      }
      if (t === 2031 || t === 2032 || t === 2033) {
        // ストレージ text 内に実際の表示文字列がある場合はそれを優先し、urlRef で上書きしない
        const stored = ctx.rawText?.[ctx.index];
        if (stored !== undefined && stored !== "\uFFFC") return "";
        if (t === 2032) return String(d.urlRef || "");
        return "";
      }
    }
    return "";
  }

  /**
   * TSWP Storage (type 2001 / 2005) から段落・文字ラン単位の装飾済みテキスト配列を抽出する
   * @param {Map<string, object>} un
   * @param {string | undefined} storageId
   * @param {{ slideNumber?: number, isPlaceholder?: boolean, defaultFontSize?: number, defaultBold?: boolean, defaultParaStyleId?: string }} options
   * @returns {{ plainText: string, paragraphs: Array<object>, align: string, lineHeight: number, fontSize: number, color: string } | null}
   */
  function extractRichText(un, storageId, options = {}) {
    if (!storageId) return null;
    const storageMsg = (un.get(storageId)?.messages || []).find((m) =>
      m?.info?.type === 2001 || m?.info?.type === 2005
    )?.data;
    if (!storageMsg) return null;

    let rawText = Array.isArray(storageMsg.text)
      ? storageMsg.text.join("")
      : String(storageMsg.text || "");
    if (!rawText) return null;

    const attachmentEntries = normalizeStyleEntries(storageMsg.tableAttachment?.entries);
    const smartfieldEntries = normalizeStyleEntries(storageMsg.tableSmartfield?.entries);
    const highlightEntries = normalizeStyleEntries(storageMsg.tableHighlight?.entries);

    const inlineMap = new Map();
    const fieldIndexSet = new Set();
    for (const e of [...attachmentEntries, ...smartfieldEntries]) {
      if (!e.id) continue;
      fieldIndexSet.add(e.index);
      const resolved = resolveAttachmentOrFieldText(un, e.id, options.slideNumber, {
        rawText,
        index: e.index,
      });
      if (resolved) inlineMap.set(e.index, resolved);
    }

    // Keynote スライド番号プレースホルダ (\uFFFC のみのストレージ) を実際のページ番号に置換。
    // index 0 にアタッチメント/スマートフィールドが存在する場合はフィールド解決を優先し、
    // 日時・ハイパーリンク等のフィールドがスライド番号で上書きされないようにする。
    // 本文中に \uFFFC が混在する場合はスタイル境界インデックスをずらさないようスライス後に除去/置換する
    const isSlideNumOnly = rawText === "\uFFFC" && Boolean(options.slideNumber) &&
      !fieldIndexSet.has(0);
    if (isSlideNumOnly) {
      rawText = String(options.slideNumber);
    }
    const previewResolved = rawText.replace(/\uFFFC/g, (_ch, idx) => inlineMap.get(idx) || "");
    if (!previewResolved.trim()) return null;

    const paraEntries = normalizeStyleEntries(storageMsg.tableParaStyle?.entries);
    const charEntries = normalizeStyleEntries(storageMsg.tableCharStyle?.entries);
    const layoutEntries = normalizeStyleEntries(storageMsg.tableLayoutStyle?.entries);
    const listEntries = normalizeStyleEntries(storageMsg.tableListStyle?.entries);
    const paraDataEntries = Array.isArray(storageMsg.tableParaData?.entries)
      ? storageMsg.tableParaData.entries
        .map((e) => ({
          index: Number(e?.characterIndex || 0),
          level: Number(e?.first || 0),
        }))
        .sort((a, b) => a.index - b.index)
      : [];
    const layoutStyleId = findParaStyleIdAt(layoutEntries, 0);
    const layoutStyle = layoutStyleId ? resolveColumnStyle(un, layoutStyleId) : {};

    const findParaLevelAt = (charIndex) => {
      let lv = 0;
      for (const e of paraDataEntries) {
        if (e.index <= charIndex) lv = e.level;
        else break;
      }
      return Math.max(0, lv);
    };

    const splitPoints = new Set([0, rawText.length]);
    for (const e of [...paraEntries, ...charEntries, ...highlightEntries]) {
      if (e.index > 0 && e.index < rawText.length) splitPoints.add(e.index);
    }
    for (let i = 0; i < rawText.length; i++) {
      if (rawText[i] === "\n" || (!isSlideNumOnly && rawText[i] === "\uFFFC")) {
        splitPoints.add(i);
        if (i + 1 <= rawText.length) splitPoints.add(i + 1);
      }
    }

    const sortedPoints = [...splitPoints].sort((a, b) => a - b);
    const paragraphs = [];
    let currentRuns = [];
    let currentParaStyle = null;
    let lastFontSize;
    let lastFontName;

    const baseParaId = findParaStyleIdAt(paraEntries, 0) || options.defaultParaStyleId;
    const baseStyle = resolveCharParaStyle(un, baseParaId);
    const listCounters = new Map();
    let paraStartCharIndex = 0;

    const buildParagraph = (pStyle, runs, charStyleAtBreak = {}, paraIndex = 0) => {
      const listId = findParaStyleIdAt(listEntries, paraIndex) || pStyle.listStyleId ||
        baseStyle.listStyleId;
      const listLevel = findParaLevelAt(paraIndex);
      let listMarker = "";
      let listIndent = 0;
      let listMarkerColor = null;
      let listMarkerFontName = null;
      if (listId) {
        const ls = resolveListStyle(un, listId);
        const lType = Number(ls.labelTypes?.[listLevel] ?? 0);
        if (lType === 2) {
          const str = ls.strings?.[listLevel];
          listMarker = str ? `${str} ` : "• ";
        } else if (lType === 3) {
          const prev = listCounters.get(listLevel) || 0;
          const nextCount = prev + 1;
          listCounters.set(listLevel, nextCount);
          // より深いレベルのカウンタをリセット
          for (const k of [...listCounters.keys()]) {
            if (k > listLevel) listCounters.delete(k);
          }
          if (ls.tieredNumbers?.[listLevel]) {
            const segs = [];
            for (let lv = 0; lv <= listLevel; lv++) {
              const cnt = listCounters.get(lv) || 1;
              segs.push(formatListNumber(ls.numberTypes?.[lv] ?? 0, cnt).replace(/[.)]+$/, ""));
            }
            listMarker = `${segs.join(".")}. `;
          } else {
            listMarker = `${formatListNumber(ls.numberTypes?.[listLevel] ?? 0, nextCount)} `;
          }
        } else if (lType === 1) {
          listMarker = "• ";
        }
        if (listMarker) {
          const textInd = Number(ls.textIndents?.[listLevel] || 0);
          const ind = Number(ls.indents?.[listLevel] || 0);
          listIndent = Math.max(textInd, ind);
          listMarkerColor = ls.fontColor || null;
          listMarkerFontName = ls.fontName || null;
        }
      }

      return {
        align: pStyle.align || baseStyle.align || "left",
        lineHeight: pStyle.lineHeight || baseStyle.lineHeight || 1.0,
        lineSpacing: pStyle.lineSpacing || baseStyle.lineSpacing || null,
        spaceBefore: Number(pStyle.spaceBefore || 0),
        spaceAfter: Number(pStyle.spaceAfter || 0),
        leftIndent: Math.max(Number(pStyle.leftIndent || 0), listIndent),
        firstLineIndent: Number(pStyle.firstLineIndent || 0),
        rightIndent: Number(pStyle.rightIndent || 0),
        tabs: Array.isArray(pStyle.tabs)
          ? pStyle.tabs
          : Array.isArray(baseStyle.tabs)
          ? baseStyle.tabs
          : null,
        defaultTabStops: Number.isFinite(pStyle.defaultTabStops)
          ? Number(pStyle.defaultTabStops)
          : Number.isFinite(baseStyle.defaultTabStops)
          ? Number(baseStyle.defaultTabStops)
          : 0,
        paraFillColor: pStyle.paraFillColor || null,
        listMarker,
        listMarkerColor,
        listMarkerFontName,
        fontSize: charStyleAtBreak.fontSize || pStyle.fontSize || lastFontSize ||
          baseStyle.fontSize || options.defaultFontSize || 24,
        fontName: charStyleAtBreak.fontName || pStyle.fontName || lastFontName ||
          baseStyle.fontName,
        runs,
      };
    };

    for (let p = 0; p < sortedPoints.length - 1; p++) {
      const start = sortedPoints[p];
      const end = sortedPoints[p + 1];
      if (start >= end) continue;
      const slice = rawText.slice(start, end);

      if (slice === "\n") {
        const pStyle = currentParaStyle ||
          resolveCharParaStyle(un, findParaStyleIdAt(paraEntries, start) || baseParaId);
        const cId = currentRuns.length === 0 ? findStyleIdAt(charEntries, start) : undefined;
        const cStyle = cId ? resolveCharParaStyle(un, cId) : {};
        paragraphs.push(buildParagraph(pStyle, currentRuns, cStyle, paraStartCharIndex));
        currentRuns = [];
        currentParaStyle = null;
        paraStartCharIndex = end;
        continue;
      }

      const cleanSlice = isSlideNumOnly
        ? slice
        : slice === "\uFFFC"
        ? (inlineMap.get(start) || "")
        : slice.replace(/\uFFFC/g, "");
      if (!cleanSlice) continue;

      const pId = findParaStyleIdAt(paraEntries, start) || baseParaId;
      const cId = findStyleIdAt(charEntries, start);
      const hlId = findStyleIdAt(highlightEntries, start);
      const pResolved = resolveCharParaStyle(un, pId);
      const cResolved = cId ? resolveCharParaStyle(un, cId) : {};
      currentParaStyle = pResolved;

      const merged = {
        ...pResolved,
        ...cResolved,
      };
      const fontSize = merged.fontSize || options.defaultFontSize || 24;
      const bold = Boolean(merged.bold ?? options.defaultBold);
      const italic = Boolean(merged.italic);
      const color = merged.color || "#000000";
      const bg = merged.backgroundColor || (hlId ? "rgba(255, 243, 161, 0.75)" : null);
      lastFontSize = fontSize;
      if (merged.fontName) lastFontName = merged.fontName;

      currentRuns.push({
        text: applyCapitalization(cleanSlice, merged.capitalization),
        fontSize: merged.capitalization === 2 ? Math.max(10, fontSize * 0.85) : fontSize,
        fontName: merged.fontName,
        color,
        backgroundColor: bg,
        bold,
        italic,
        underline: Boolean(merged.underline),
        underlineColor: merged.underlineColor || null,
        strikethru: Boolean(merged.strikethru),
        strikethruColor: merged.strikethruColor || null,
        superscript: Number(merged.superscript || 0),
        tracking: Number.isFinite(merged.tracking) ? Number(merged.tracking) : 0,
        baselineShift: Number.isFinite(merged.baselineShift) ? Number(merged.baselineShift) : 0,
        textStroke: merged.textStroke || null,
        textShadow: merged.textShadow || null,
      });
    }

    if (currentRuns.length > 0 || paragraphs.length === 0) {
      const pStyle = currentParaStyle || baseStyle;
      paragraphs.push(buildParagraph(pStyle, currentRuns, {}, paraStartCharIndex));
    } else if (rawText.endsWith("\n")) {
      // 末尾の改行の後ろは Keynote では空段落として 1 行分の高さを持つ。
      // 落とすと中央/下揃えの自動高さボックスが半行/1行ずれる
      const lastIdx = rawText.length - 1;
      const pStyle = resolveCharParaStyle(
        un,
        findParaStyleIdAt(paraEntries, lastIdx) || baseParaId,
      );
      const cId = findStyleIdAt(charEntries, lastIdx);
      const cStyle = cId ? resolveCharParaStyle(un, cId) : {};
      paragraphs.push(buildParagraph(pStyle, [], cStyle, rawText.length));
    }

    return {
      plainText: previewResolved,
      paragraphs,
      align: baseStyle.align || "left",
      lineHeight: baseStyle.lineHeight || 1.0,
      lineSpacing: baseStyle.lineSpacing || null,
      fontSize: baseStyle.fontSize || options.defaultFontSize || 24,
      color: baseStyle.color || "#000000",
      layoutStyle,
    };
  }

  function normalizeStyleEntries(entries) {
    if (!Array.isArray(entries)) return [];
    return entries
      .map((e) => ({
        index: Number(e?.characterIndex || 0),
        id: refId(e?.object),
      }))
      .sort((a, b) => a.index - b.index);
  }

  function findStyleIdAt(sortedEntries, charIndex) {
    let found;
    for (const entry of sortedEntries) {
      if (entry.index <= charIndex) {
        // object 未設定エントリは「文字ラン修飾をデフォルトに戻す」境界を表すため undefined のまま上書きする
        found = entry.id;
      } else {
        break;
      }
    }
    return found;
  }

  function findParaStyleIdAt(sortedEntries, charIndex) {
    let found;
    for (const entry of sortedEntries) {
      if (entry.index <= charIndex) {
        // 段落テーブルで object 未設定のエントリは直前の段落スタイルを引き継ぐ
        if (entry.id !== undefined) found = entry.id;
      } else {
        break;
      }
    }
    return found;
  }

  /**
   * ローカル座標をグループの親座標＋回転へ変換する
   * @param {number} x
   * @param {number} y
   * @param {number} angleDeg
   * @param {number} childW
   * @param {number} childH
   * @param {{ offsetX: number, offsetY: number, width?: number, height?: number, angleDeg: number, opacity?: number }} parentTransform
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
   * TSP.Path 要素列からベジェ曲線外接矩形の厳密な [minX, minY, width, height] を算出する
   * @param {Array<object>} elements
   * @returns {{ minX: number, minY: number, width: number, height: number } | null}
   */
  function computeExactPathBBox(elements) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let cx = 0;
    let cy = 0;
    let sx = 0;
    let sy = 0;
    let hasPoint = false;

    const expand = (x, y) => {
      hasPoint = true;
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

    if (!hasPoint) return null;
    return {
      minX,
      minY,
      width: Math.max(0, maxX - minX),
      height: Math.max(0, maxY - minY),
    };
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
    const clps = pathsource.connectionLinePathSource?.super;
    const ebps = pathsource.editableBezierPathSource;
    const cps = pathsource.calloutPathSource;
    const sps = pathsource.scalarPathSource;
    const pps = pathsource.pointPathSource;
    // 接続線 (3009) では connectionLinePathSource.super が実パス (type/outset 含む) を運ぶため clps を優先する。
    // bezierPathSource が同時に存在しても shape 用の正規化 (bbox 基準化) は適用しない
    const src = clps || bps;

    if (src?.path?.elements?.length) {
      let elements = src.path.elements.map((el) => ({
        type: Number(el.type),
        points: (el.points || []).map((pt) => ({ x: Number(pt.x || 0), y: Number(pt.y || 0) })),
      }));
      let natW = Number(src.naturalSize?.width || 0);
      let natH = Number(src.naturalSize?.height || 0);
      if (!clps) {
        // Keynote の BezierPathSource は elements を図形プロトタイプ固有座標 (例: 0..100 や 0..279.25) で保持し、
        // naturalSize のみリサイズ後寸法へ更新するため、実際の曲線バウンディングボックスを基準座標とする
        const bbox = computeExactPathBBox(elements);
        if (bbox) {
          if (Math.abs(bbox.minX) > 1e-4 || Math.abs(bbox.minY) > 1e-4) {
            elements = elements.map((el) => ({
              ...el,
              points: el.points.map((pt) => ({ x: pt.x - bbox.minX, y: pt.y - bbox.minY })),
            }));
          }
          if (bbox.width > 1e-4) natW = bbox.width;
          if (bbox.height > 1e-4) natH = bbox.height;
        }
      }
      return {
        isConnection: Boolean(clps),
        elements,
        naturalWidth: natW,
        naturalHeight: natH,
        targetWidth: targetW,
        targetHeight: targetH,
        horizontalFlip: Boolean(pathsource.horizontalFlip),
        verticalFlip: Boolean(pathsource.verticalFlip),
      };
    }

    if (ebps?.subpaths?.length) {
      let elements = convertEditableSubpaths(ebps.subpaths);
      if (elements.length > 0) {
        let natW = Number(ebps.naturalSize?.width || targetW);
        let natH = Number(ebps.naturalSize?.height || targetH);
        // bezierPathSource と同様に、実曲線外接矩形を基準座標とする
        // (editableBezier のノード座標が naturalSize と異なる座標系で保持される場合があるため)
        const bbox = computeExactPathBBox(elements);
        if (bbox) {
          if (Math.abs(bbox.minX) > 1e-4 || Math.abs(bbox.minY) > 1e-4) {
            elements = elements.map((el) => ({
              ...el,
              points: el.points.map((pt) => ({ x: pt.x - bbox.minX, y: pt.y - bbox.minY })),
            }));
          }
          if (bbox.width > 1e-4) natW = bbox.width;
          if (bbox.height > 1e-4) natH = bbox.height;
        }
        return {
          isConnection: false,
          elements,
          naturalWidth: natW,
          naturalHeight: natH,
          targetWidth: targetW,
          targetHeight: targetH,
          horizontalFlip: Boolean(pathsource.horizontalFlip),
          verticalFlip: Boolean(pathsource.verticalFlip),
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
        horizontalFlip: Boolean(pathsource.horizontalFlip),
        verticalFlip: Boolean(pathsource.verticalFlip),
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
        horizontalFlip: Boolean(pathsource.horizontalFlip),
        verticalFlip: Boolean(pathsource.verticalFlip),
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
        horizontalFlip: Boolean(pathsource.horizontalFlip),
        verticalFlip: Boolean(pathsource.verticalFlip),
      };
    }

    return null;
  }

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

  /**
   * TST.CellStyleArchive (type 6004) の継承チェーンを解決する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveCellStyle(un, styleId, visited = new Set()) {
    if (!styleId || visited.has(styleId)) return {};
    visited.add(styleId);
    const entry = un.get(styleId);
    const msg = (entry?.messages || []).find((m) => m?.info?.type === 6004);
    if (!msg) return {};
    const next = resolveCellStyle(un, getParentStyleId(msg.data), visited);
    const cp = msg.data?.cellProperties;
    if (!cp) return next;
    if (cp.cellFill && typeof cp.cellFill === "object") {
      const parsed = parseFillArchive(cp.cellFill);
      next.fillColor = parsed.fillColor;
    }
    if (Number.isFinite(cp.verticalAlignment)) {
      next.verticalAlign = cp.verticalAlignment === 1
        ? "middle"
        : cp.verticalAlignment === 2
        ? "bottom"
        : "top";
    }
    const strokeBorder = cp.topStroke || cp.bottomStroke || cp.leftStroke || cp.rightStroke;
    if (strokeBorder?.color) {
      next.borderColor = toRgba(strokeBorder.color) || next.borderColor;
    }
    // 4辺別の罫線 (実スキーマ: #10 topStroke / #11 rightStroke / #12 bottomStroke / #13 leftStroke,
    // 旧形式 #4-#7 deprecated*Stroke は .stroke をフォールバックで読む)
    const sideStrokes = {
      top: cp.topStroke || cp.deprecatedTopStroke?.stroke,
      right: cp.rightStroke || cp.deprecatedRightStroke?.stroke,
      bottom: cp.bottomStroke || cp.deprecatedBottomStroke?.stroke,
      left: cp.leftStroke || cp.deprecatedLeftStroke?.stroke,
    };
    const borders = { ...(next.borders || {}) };
    for (const [side, stroke] of Object.entries(sideStrokes)) {
      const parsedBorder = parseCellStroke(stroke);
      if (parsedBorder) borders[side] = parsedBorder;
    }
    if (Object.keys(borders).length > 0) next.borders = borders;
    return next;
  }

  function decodeVarintFrom(bytes, state) {
    let val = 0;
    let shift = 0;
    while (state.offset < bytes.length && shift < 35) {
      const b = bytes[state.offset++];
      val += (b & 0x7f) * (2 ** shift);
      if (!(b & 0x80)) return val;
      shift += 7;
    }
    return val;
  }

  /**
   * TSCH.ChartDrawableArchive (5021) の unknown field #10000 から詳細 ChartType を読み取る
   * @param {object} chartDrawableData
   * @returns {string | null}
   */
  function detectDetailedChartType(chartDrawableData) {
    const unknownSym = Object.getOwnPropertySymbols(chartDrawableData || {}).find((s) =>
      String(s).includes("protobuf-ts/unknown")
    );
    const unknownFields = unknownSym ? chartDrawableData[unknownSym] : null;
    const f10000 = Array.isArray(unknownFields)
      ? unknownFields.find((f) => f?.no === 10000 && f?.wireType === 2)
      : null;
    if (!(f10000?.data instanceof Uint8Array)) return null;
    const st = { offset: 0 };
    const len = decodeVarintFrom(f10000.data, st);
    const payload = f10000.data.subarray(st.offset, st.offset + len);
    const ps = { offset: 0 };
    while (ps.offset < payload.length) {
      const tag = decodeVarintFrom(payload, ps);
      const fn = tag >>> 3;
      const wt = tag & 7;
      if (fn === 1 && wt === 0) {
        const ct = decodeVarintFrom(payload, ps);
        if (ct === 5 || ct === 16) return "pie";
        if (ct === 25 || ct === 26) return "donut";
        if (ct === 4 || ct === 8 || ct === 15 || ct === 19) return "area";
        if (ct === 6 || ct === 7 || ct === 17 || ct === 18) return "stackedBar";
        if (ct === 1 || ct === 2 || ct === 12 || ct === 13 || ct === 20 || ct === 21) return "bar";
        if (ct === 3 || ct === 14) return "line";
        return null;
      }
      if (wt === 0) decodeVarintFrom(payload, ps);
      else if (wt === 1) ps.offset += 8;
      else if (wt === 2) ps.offset += decodeVarintFrom(payload, ps);
      else if (wt === 5) ps.offset += 4;
      else break;
    }
    return null;
  }

  /**
   * 可変長 varint を BigInt としてデコードする (TSP.Reference.identifier は uint64 のため)
   * @param {Uint8Array} bytes
   * @param {{ offset: number }} state
   * @returns {bigint}
   */
  function decodeVarintBig(bytes, state) {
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
   * @param {Uint8Array} bytes
   * @param {{ offset: number }} st
   * @param {number} wireType
   */
  function skipWireValue(bytes, st, wireType) {
    if (wireType === 0) decodeVarintBig(bytes, st);
    else if (wireType === 1) st.offset += 8;
    else if (wireType === 2) st.offset += Number(decodeVarintBig(bytes, st));
    else if (wireType === 5) st.offset += 4;
    else throw new Error(`unsupported wireType: ${wireType}`);
  }

  /**
   * TSP.Reference バイナリから identifier 文字列を取り出す (実スキーマ: #1 identifier uint64)
   * @param {Uint8Array} bytes
   * @returns {string | null}
   */
  function parseReferenceId(bytes) {
    const st = { offset: 0 };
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
   * (実スキーマ: #2 entries[] { #1 index uint32, #2 reference TSP.Reference })
   * @param {Uint8Array} bytes
   * @returns {Array<{ index: number | null, id: string | null }>}
   */
  function parseSparseReferences(bytes) {
    const result = [];
    const st = { offset: 0 };
    while (st.offset < bytes.length) {
      const tag = decodeVarintBig(bytes, st);
      const fieldNo = Number(tag >> 3n);
      const wireType = Number(tag & 7n);
      if (fieldNo === 2 && wireType === 2) {
        const len = Number(decodeVarintBig(bytes, st));
        const entry = bytes.subarray(st.offset, st.offset + len);
        st.offset += len;
        const es = { offset: 0 };
        let index = 0; // proto3 の暗黙デフォルト (index=0 は省略されうる)
        let id = null;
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
   * (実スキーマ: #1 origin/size { #1 x-or-width double, #2 y-or-height double })
   * @param {Uint8Array} bytes
   * @returns {{ a: number, b: number } | null}
   */
  function parsePointOrSize(bytes) {
    const st = { offset: 0 };
    let a = NaN;
    let b = NaN;
    while (st.offset < bytes.length) {
      const tag = decodeVarintBig(bytes, st);
      const fieldNo = Number(tag >> 3n);
      const wireType = Number(tag & 7n);
      // TSP.Point/TSP.Size は float (wireType 5) だが double (wireType 1) も許容する
      if ((fieldNo === 1 || fieldNo === 2) && wireType === 1 && st.offset + 8 <= bytes.length) {
        const view = new DataView(bytes.buffer, bytes.byteOffset + st.offset, 8);
        st.offset += 8;
        if (fieldNo === 1) a = view.getFloat64(0, true);
        else b = view.getFloat64(0, true);
      } else if (
        (fieldNo === 1 || fieldNo === 2) && wireType === 5 && st.offset + 4 <= bytes.length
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
   * TSCH.ChartArchive バイナリ (5021 の unknown field #10000 内) を手動ウォークする
   * 実スキーマ: #1 chartType / #3 legendFrame (TSCH.RectArchive) / #9 chartStyle / #10 chartNonStyle /
   * #11 legendStyle / #12 legendNonStyle / #13-#16 axis style+nonstyle refs[] /
   * #17 seriesThemeStyles refs[] / #18 seriesPrivateStyles / #19 seriesNonStyles (SparseReferenceArray)
   * @param {Uint8Array} payload
   * @returns {object}
   */
  function parseChartArchive(payload) {
    const out = {
      chartType: null,
      legendFrame: null,
      chartNonStyleId: null,
      valueAxisStyleIds: [],
      valueAxisNonStyleIds: [],
      categoryAxisStyleIds: [],
      categoryAxisNonStyleIds: [],
      seriesThemeStyleIds: [],
      seriesPrivateStyles: [],
      seriesNonStyles: [],
    };
    const st = { offset: 0 };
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
        // TSCH.RectArchive: #1 origin (TSP.Point), #2 size (TSP.Size)
        const rs = { offset: 0 };
        let origin = null;
        let size = null;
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
        if (fieldNo === 10) out.chartNonStyleId = id;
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
   * 5021 の unknown field #10000 から length-prefixed ChartArchive ペイロードを取り出す
   * @param {object} chartDrawableData
   * @returns {Uint8Array | null}
   */
  function getChartArchivePayload(chartDrawableData) {
    const unknownSym = Object.getOwnPropertySymbols(chartDrawableData || {}).find((s) =>
      String(s).includes("protobuf-ts/unknown")
    );
    const unknownFields = unknownSym ? chartDrawableData[unknownSym] : null;
    const f10000 = Array.isArray(unknownFields)
      ? unknownFields.find((f) => f?.no === 10000 && f?.wireType === 2)
      : null;
    if (!(f10000?.data instanceof Uint8Array)) return null;
    const st = { offset: 0 };
    const len = decodeVarintFrom(f10000.data, st);
    return f10000.data.subarray(st.offset, st.offset + len);
  }

  /**
   * オブジェクト ID から指定型のメッセージ data を解決する
   * @param {Map<string, object>} un
   * @param {string | null | undefined} id
   * @param {Set<number>} types
   * @returns {object | null}
   */
  function resolveArchiveData(un, id, types) {
    if (!id) return null;
    const entry = un.get(String(id));
    if (!entry) return null;
    for (const m of entry.messages || []) {
      if (m?.data && types.has(m?.info?.type)) return m.data;
    }
    return null;
  }

  /**
   * TSCH.ChartDrawableArchive (5021) の実スタイル情報を抽出する
   * helpers.parseChart が返すのは { type, categories, series } のみなので、
   * unknown field #10000 内の TSCH.ChartArchive とそこから参照される
   * PreUFF style/nonstyle アーカイブ (5011/5012/5014/5015/5016) を別途解決する
   * @param {Map<string, object>} un
   * @param {object} chartDrawableData復号済み 5021 data (decoded 5021 message)
   * @param {number} width
   * @param {number} height
   * @param {string | null} chartType
   * @returns {object}
   */
  function extractChartDetails(un, chartDrawableData, width, height, chartType) {
    const details = {};
    let parsed = null;
    try {
      const payload = getChartArchivePayload(chartDrawableData);
      parsed = payload ? parseChartArchive(payload) : null;
    } catch {
      parsed = null;
    }
    if (!parsed) return details;

    // 凡例フレーム (ChartArchive #3 legendFrame) → 位置
    if (parsed.legendFrame) {
      details.legendFrame = parsed.legendFrame;
      const w = Number(width) || 0;
      const h = Number(height) || 0;
      const cx = parsed.legendFrame.x + parsed.legendFrame.width / 2;
      const cy = parsed.legendFrame.y + parsed.legendFrame.height / 2;
      if (w > 0 && h > 0) {
        details.legendPosition = cx >= w * 0.5
          ? "right"
          : cx < w * 0.25
          ? "left"
          : cy >= h * 0.5
          ? "bottom"
          : "top";
      } else {
        details.legendPosition = "right";
      }
    }

    // チャート非スタイル (5014: tschchartinfodefaulttitle #10 / showlegend #11 / showtitle #13)
    const nonStyle = resolveArchiveData(un, parsed.chartNonStyleId, new Set([5014, 5023]));
    if (nonStyle) {
      const titleStr = nonStyle.tschchartinfodefaulttitle || nonStyle.title;
      if (typeof titleStr === "string" && titleStr) details.title = titleStr;
      const showLegend = nonStyle.tschchartinfodefaultshowlegend ?? nonStyle.showLegend;
      if (typeof showLegend === "boolean") details.showLegend = showLegend;
      const showTitle = nonStyle.tschchartinfodefaultshowtitle ?? nonStyle.showTitle;
      if (typeof showTitle === "boolean") details.showTitle = showTitle;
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

    // 軸: valueAxisStyles (5012 tschchartaxisvalueshowaxis #25) / categoryAxisStyles (#67)
    for (const id of parsed.valueAxisStyleIds) {
      const sd = resolveArchiveData(un, id, new Set([5012, 5026]));
      if (sd && typeof sd.tschchartaxisvalueshowaxis === "boolean") {
        details.showValueAxis = sd.tschchartaxisvalueshowaxis;
        break;
      }
    }
    for (const id of parsed.categoryAxisStyleIds) {
      const sd = resolveArchiveData(un, id, new Set([5012, 5026]));
      if (sd && typeof sd.tschchartaxiscategoryshowaxis === "boolean") {
        details.showCategoryAxis = sd.tschchartaxiscategoryshowaxis;
        break;
      }
    }
    // 値軸の user min/max (5016 tschchartaxisdefaultusermin #11 / usermax #12 → ChartsNSNumberDoubleArchive #1)
    for (const id of parsed.valueAxisNonStyleIds) {
      const nd = resolveArchiveData(un, id, new Set([5016, 5027]));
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

    // シリーズ実色: seriesPrivateStyles (#18) + seriesThemeStyles (#17) → 5011 fill
    const styleEntries = [...parsed.seriesPrivateStyles];
    parsed.seriesThemeStyleIds.forEach((id, idx) => {
      if (id && !styleEntries.some((e) => e.index === idx)) styleEntries.push({ index: idx, id });
    });
    const seriesColors = [];
    for (const e of styleEntries) {
      if (e?.id == null || e?.index == null) continue;
      const sd = resolveArchiveData(un, e.id, new Set([5011, 5028]));
      if (!sd) continue;
      let fill = null;
      if (chartType === "area") fill = sd.tschchartseriesareafill;
      else if (chartType === "pie" || chartType === "donut") fill = sd.tschchartseriespiefill;
      else if (chartType === "bar" || chartType === "stackedBar") {
        fill = sd.tschchartseriesbarfill || sd.tschchartseriescolumnfill;
      }
      fill = fill || sd.tschchartseriesdefaultfill || sd.fill || null;
      let color = fill ? parseFillArchive(fill).fillColor : null;
      if (!color && chartType === "line" && sd.tschchartserieslinestroke?.color) {
        color = toRgba(sd.tschchartserieslinestroke.color);
      }
      if (color) seriesColors[e.index] = color;
    }
    if (seriesColors.some(Boolean)) details.seriesColors = seriesColors;

    // データラベル: seriesNonStyles (#19) → 5015 の showvaluelabels 系フィールド
    const labelFieldByType = {
      bar: "tschchartseriesbarshowvaluelabels",
      stackedBar: "tschchartseriesbarshowvaluelabels",
      line: "tschchartserieslineshowvaluelabels",
      area: "tschchartseriesareashowvaluelabels",
      pie: "tschchartseriespieshowvaluelabels",
      donut: "tschchartseriespieshowvaluelabels",
    };
    const labelField = labelFieldByType[chartType] || "tschchartseriesdefaultshowvaluelabels";
    for (const e of parsed.seriesNonStyles) {
      if (e?.id == null) continue;
      const nd = resolveArchiveData(un, e.id, new Set([5015, 5029]));
      if (!nd) continue;
      const flag = nd[labelField] ?? nd.tschchartseriesdefaultshowvaluelabels;
      if (flag === true) {
        details.showValueLabels = true;
        break;
      }
    }
    return details;
  }

  /**
   * TSD.StrokeArchive をセル罫線として正規化する
   * 実スキーマ: #1 color (TSP.Color) / #2 width (double) / #6 pattern (TSD.StrokePatternArchive)
   * pattern.type: 0=TSDPattern(dash) / 1=TSDSolidPattern / 2=TSDEmptyPattern(非表示)
   * @param {object | null | undefined} stroke
   * @returns {{ color: string, width: number, dashPattern: number[] | null } | null}
   */
  function parseCellStroke(stroke) {
    if (!stroke || typeof stroke !== "object") return null;
    const patternType = Number(stroke.pattern?.type ?? 1);
    if (patternType === 2) return null; // TSDEmptyPattern は罫線なし
    const width = Number(stroke.width || 0);
    if (!(width > 0)) return null;
    const color = toRgba(stroke.color) || "#000000";
    let dashPattern = null;
    if (patternType !== 1 && Array.isArray(stroke.pattern?.pattern)) {
      const arr = stroke.pattern.pattern.map(Number).filter((n) => n > 0);
      if (arr.length > 0) dashPattern = arr;
    }
    return { color, width, dashPattern };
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
   * TST.TableModelArchive.tableStyle (TSP.Reference) → TST.TableStyleArchive (6003) の
   * tableProperties (TST.TableStylePropertiesArchive) から交互行設定を読み取る
   * - bandedRows (field 1, optional bool): 交互行背景の有無
   * - bandedFill (field 2, TSD.FillArchive): 交互行の塗り色
   * tableStyle / tableProperties が存在しない場合は従来の交互行あり挙動を維持する
   * @param {Map<string, object>} un
   * @param {object} modelData
   * @returns {{ alternatingRows: boolean, bandedFillColor: string | null }}
   */
  function extractTableBanding(un, modelData) {
    const fallback = { alternatingRows: true, bandedFillColor: null };
    const styleId = refId(modelData?.tableStyle);
    if (!styleId) return fallback;
    const styleData = (un.get(styleId)?.messages || []).find((m) => m?.info?.type === 6003)?.data;
    const props = styleData?.tableProperties;
    if (!props) return fallback;
    return {
      alternatingRows: props.bandedRows === undefined ? true : props.bandedRows === true,
      bandedFillColor: props.bandedFill ? parseFillArchive(props.bandedFill).fillColor : null,
    };
  }

  /**
   * TST.RichTextPayloadArchive (6218) および日付セル (l === 5) を補完する
   * リッチテキストセル (type 9) は plainText を rows へ、段落・文字ラン構造を
   * richCells ("row,col" キー) へ格納して返す
   * @param {Map<string, object>} un
   * @param {object} modelData
   * @param {Array<Array<string>>} rows
   * @returns {Map<string, object>} "row,col" → extractRichText の結果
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

  class RichKeynoteExtractor {
    /**
     * .key ファイルバイト列からリッチ描画用シーンを構築する
     * @param {ArrayBuffer | Uint8Array} inputBytes
     * @returns {Promise<{ scenes: Array<object>, decodedMessages: number, skippedFrames: number }>}
     */
    static async extractDocument(inputBytes) {
      const parser = globalThis.ManabaExtIworkParser || root.__rawIworkParser;
      if (!parser?.__decodeRaw) {
        throw new Error("iwork_parser_raw_bridge_unavailable");
      }

      const buffer = inputBytes instanceof Uint8Array
        ? inputBytes.buffer.slice(
          inputBytes.byteOffset,
          inputBytes.byteOffset + inputBytes.byteLength,
        )
        : inputBytes;

      const decoded = await parser.__decodeRaw(buffer);
      const { zip, limits, objects: un, decodedMessages, skippedFrames, helpers } = decoded;

      const docMsg = [...un.values()]
        .flatMap((entry) => entry.messages || [])
        .find((m) => m?.info?.type === 2)?.data;

      const slideNodeIds = [];
      const visitedNodes = new Set();
      const collectSlideNodes = (nodeId) => {
        if (!nodeId || visitedNodes.has(nodeId)) return;
        visitedNodes.add(nodeId);
        const nodeMsg = (un.get(nodeId)?.messages || []).find((m) => m?.info?.type === 4)?.data;
        if (!nodeMsg) return;
        if (refId(nodeMsg.slide) && nodeMsg.isHidden !== true) slideNodeIds.push(nodeId);
        for (const childRef of nodeMsg.children || []) {
          collectSlideNodes(refId(childRef));
        }
      };

      for (const sRef of docMsg?.slideTree?.slides || []) {
        collectSlideNodes(refId(sRef));
      }
      collectSlideNodes(refId(docMsg?.slideTree?.rootSlideNode));

      const sceneW = Math.max(320, Number(docMsg?.size?.width) || DEFAULT_SCENE_WIDTH);
      const sceneH = Math.max(240, Number(docMsg?.size?.height) || DEFAULT_SCENE_HEIGHT);
      const dataFiles = Object.keys(zip.files).filter((f) => /(?:^|\/)data\//i.test(f));

      const mediaCache = new Map();
      const loadMediaById = async (mediaId) => {
        if (!mediaId) return null;
        if (mediaCache.has(mediaId)) return mediaCache.get(mediaId);
        const mediaPath = helpers.findDataFile(dataFiles, mediaId);
        let loaded = null;
        if (mediaPath) {
          const fileObj = zip.file(mediaPath);
          if (fileObj) {
            const bytes = await helpers.readZipBytes(fileObj, mediaPath, limits);
            const mimeType = helpers.detectMime(mediaPath);
            loaded = { bytes, mimeType };
          }
        }
        mediaCache.set(mediaId, loaded);
        return loaded;
      };

      const KNOWN_DRAWABLE_TYPES = new Set([
        7,
        12,
        2011,
        3004,
        3005,
        3007,
        3008,
        3009,
        5021,
        6000,
      ]);

      const scenes = [];
      for (const [slideIdx, nodeId] of slideNodeIds.entries()) {
        const nodeData = (un.get(nodeId)?.messages || []).find((m) => m?.info?.type === 4)?.data;
        const slideId = refId(nodeData?.slide);
        const slideData = slideId
          ? (un.get(slideId)?.messages || []).find((m) => m?.info?.type === 5)?.data
          : null;
        if (!slideData) continue;

        const masterId = refId(slideData.templateSlide) || refId(slideData.master);
        const masterData = masterId
          ? (un.get(masterId)?.messages || []).find((m) =>
            m?.info?.type === 5 || m?.info?.type === 6
          )?.data
          : null;
        const slideStyleId = refId(slideData.style) || refId(masterData?.style);
        const background = resolveSlideStyle(un, slideStyleId);
        if (background.fillImage?.mediaId) {
          const bgMedia = await loadMediaById(background.fillImage.mediaId);
          background.fillImage = bgMedia ? { ...background.fillImage, ...bgMedia } : null;
        }

        const items = [];
        const itemBoundsById = new Map();
        const zState = { value: 0 };

        const masterPlaceholderIds = new Set(
          [
            refId(masterData?.titlePlaceholder),
            refId(masterData?.bodyPlaceholder),
            refId(masterData?.objectPlaceholder),
            refId(masterData?.slideNumberPlaceholder),
          ].filter(Boolean),
        );
        const slideNumPhId = refId(slideData.slideNumberPlaceholder);

        const isPlaceholderHidden = (drawableId, type, data) => {
          if (type !== 7 && type !== 12) return false;
          const kind = Number(data?.kind || 0);
          if (kind === 1 || (slideNumPhId && drawableId === slideNumPhId)) {
            if (nodeData?.isSlideNumberVisible === false) return true;
            if (docMsg?.slideNumbersVisible === false) return true;
            if (background.slideNumberPlaceholderVisibility === false) return true;
          }
          if (kind === 2 && background.titlePlaceholderVisibility === false) return true;
          if (kind === 3 && background.bodyPlaceholderVisibility === false) return true;
          if (kind === 4 && background.objectPlaceholderVisibility === false) return true;
          return false;
        };

        const walkDrawable = async (drawableId, parentTransform) => {
          if (!drawableId) return;
          const objEntry = un.get(drawableId);
          const primary = (objEntry?.messages || []).find((m) =>
            KNOWN_DRAWABLE_TYPES.has(m?.info?.type)
          ) ||
            objEntry?.messages?.[0];
          if (!primary) return;

          const type = primary.info?.type;
          const data = primary.data || {};
          if (isPlaceholderHidden(drawableId, type, data)) return;

          const geom = getGeometry(data);
          const rawX = Number(geom?.position?.x || 0);
          const rawY = Number(geom?.position?.y || 0);
          const rawAngle = Number(geom?.angle || 0);
          const geomW = Number(geom?.size?.width || 0);
          const geomH = Number(geom?.size?.height || 0);
          const pathsource = getPathSource(data);
          const natSize = pathsource?.bezierPathSource?.naturalSize ||
            pathsource?.connectionLinePathSource?.super?.naturalSize ||
            pathsource?.editableBezierPathSource?.naturalSize ||
            pathsource?.calloutPathSource?.naturalSize ||
            pathsource?.scalarPathSource?.naturalSize ||
            pathsource?.pointPathSource?.naturalSize ||
            // 3005 ImageArchive は geometry.size が無い場合 naturalSize / originalSize に実寸を持つ
            ((type === 3005 || type === 3007)
              ? (data.naturalSize || data.originalSize)
              : undefined);
          const natW = Number(natSize?.width || 0);
          const natH = Number(natSize?.height || 0);

          const isTextBox = Boolean(data.isTextBox) || type === 7 || type === 12;
          const shapeStyle = resolveShapeStyle(un, getObjectStyleId(objEntry, data));
          // グループから乗算継承された不透明度 (ルートでは 1)。グループ自身の
          // style opacity もここで子へ伝播するために保持する
          const inheritedOpacity = Math.min(
            1,
            Math.max(0, Number(parentTransform?.opacity ?? 1)),
          );
          const ownOpacity = Number.isFinite(shapeStyle.opacity)
            ? Math.min(1, Math.max(0, Number(shapeStyle.opacity)))
            : 1;
          if (shapeStyle.fillImage?.mediaId) {
            const fillMedia = await loadMediaById(shapeStyle.fillImage.mediaId);
            shapeStyle.fillImage = fillMedia ? { ...shapeStyle.fillImage, ...fillMedia } : null;
          }

          // テキストボックスは geometry.size が (0,0) でも naturalSize に実寸が入っている
          const lineEps = 1e-4;
          const hasExplicitZeroLine = !isTextBox && geom?.size &&
            ((geomW > lineEps && Math.abs(geomH) <= lineEps) ||
              (Math.abs(geomW) <= lineEps && geomH > lineEps));
          const resolvedW = hasExplicitZeroLine && Math.abs(geomW) <= lineEps
            ? 0
            : geomW > 0
            ? geomW
            : natW > 0
            ? natW
            : sceneW;
          const resolvedH = hasExplicitZeroLine && Math.abs(geomH) <= lineEps
            ? 0
            : geomH > 0
            ? geomH
            : natH > 0
            ? natH
            : 48;

          const pos = applyParentTransform(
            rawX,
            rawY,
            rawAngle,
            geomW || natW,
            geomH || natH,
            parentTransform,
          );

          // 3008: TSD.GroupArchive (グループを再帰展開)
          // 実スキーマでは GroupArchive 自体に opacity は無く style 参照経由のため、
          // getObjectStyleId で解決したグループの style opacity を子の parentTransform へ乗算する
          if (type === 3008) {
            const nextTransform = {
              offsetX: pos.x,
              offsetY: pos.y,
              width: geomW,
              height: geomH,
              angleDeg: pos.angleDeg,
              opacity: inheritedOpacity * ownOpacity,
            };
            for (const childRef of data.children || []) {
              await walkDrawable(refId(childRef), nextTransform);
            }
            return;
          }

          const itemBounds = {
            x: pos.x,
            y: pos.y,
            width: resolvedW,
            height: resolvedH,
            angle: pos.angleDeg,
          };
          itemBoundsById.set(drawableId, itemBounds);

          // 3005: ImageArchive / 3007: MovieArchive (ポスター画像フォールバック)
          if (type === 3005 || type === 3007) {
            const mediaId = type === 3007
              ? (refId(data.posterImageData) || refId(data.databasePosterImageData))
              : (refId(data.data) || refId(data.databaseData));
            const media = await loadMediaById(mediaId);
            // 3005: thumbnailData / databaseThumbnailData はプライマリメディアが
            // %PDF- 等でレンダリング不能な場合の代替画像 (レンダラ側で優先解決される)
            let thumbnailMedia = null;
            if (type === 3005) {
              const thumbId = refId(data.thumbnailData) || refId(data.databaseThumbnailData);
              if (thumbId) thumbnailMedia = await loadMediaById(thumbId);
            }
            let maskRect = null;
            let maskPath = null;
            let maskAngle = 0;
            if (type === 3005) {
              const maskId = refId(data.mask);
              if (maskId) {
                const maskMsg = (un.get(maskId)?.messages || []).find((m) => m?.info?.type === 3006)
                  ?.data;
                const maskGeom = getGeometry(maskMsg);
                // MaskArchive.geometry は画像ローカル座標で保持され、angle は画像に対する相対回転
                maskAngle = Number(maskGeom?.angle || 0);
                if (maskGeom?.size?.width > 0 && maskGeom?.size?.height > 0) {
                  maskRect = {
                    x: Number(maskGeom.position?.x || 0),
                    y: Number(maskGeom.position?.y || 0),
                    width: Number(maskGeom.size.width),
                    height: Number(maskGeom.size.height),
                  };
                }
                const mp = maskMsg?.pathsource || getPathSource(maskMsg);
                if (mp) {
                  const mw = maskRect?.width || resolvedW;
                  const mh = maskRect?.height || resolvedH;
                  maskPath = extractPathElements(mp, mw, mh);
                }
              }
            }
            const thumbnailBytes = thumbnailMedia?.bytes || null;
            const thumbnailMimeType = thumbnailMedia?.mimeType || "image/png";
            items.push({
              id: drawableId,
              kind: "image",
              zIndex: zState.value++,
              x: pos.x,
              y: pos.y,
              width: resolvedW,
              height: resolvedH,
              angle: pos.angleDeg,
              opacity: Number.isFinite(shapeStyle.opacity) ? shapeStyle.opacity : 1,
              inheritedOpacity,
              maskRect,
              maskPath,
              maskAngle,
              bytes: media?.bytes || null,
              mimeType: media?.mimeType || "image/png",
              thumbnailBytes,
              thumbnailMimeType,
              fallbackBytes: thumbnailBytes,
              fallbackMimeType: thumbnailMimeType,
            });
            return;
          }

          // 5021: Chart
          if (type === 5021) {
            const chart = helpers.parseChart(data);
            if (chart) {
              const detailedType = detectDetailedChartType(data);
              const baseChart = detailedType ? { ...chart, type: detailedType } : chart;
              const details = extractChartDetails(un, data, resolvedW, resolvedH, baseChart.type);
              const { seriesColors, ...chartExtra } = details;
              if (Array.isArray(seriesColors) && seriesColors.some(Boolean)) {
                baseChart.series = baseChart.series.map((s, i) =>
                  seriesColors[i] ? { ...s, color: seriesColors[i] } : s
                );
              }
              items.push({
                id: drawableId,
                kind: "chart",
                zIndex: zState.value++,
                x: pos.x,
                y: pos.y,
                width: resolvedW,
                height: resolvedH,
                angle: pos.angleDeg,
                inheritedOpacity,
                chart: { ...baseChart, ...chartExtra },
              });
            }
            return;
          }

          // 6000: Table
          if (type === 6000) {
            const modelId = refId(data.tableModel);
            const modelData = modelId
              ? (un.get(modelId)?.messages || []).find((m) => m?.info?.type === 6001)?.data
              : null;
            const rowCount = Math.max(0, Number(modelData?.numberOfRows || 0));
            const colCount = Math.max(0, Number(modelData?.numberOfColumns || 0));
            if (geom && rowCount > 0 && colCount > 0) {
              const rawRows = helpers.parseTableRows(un, modelData);
              const rawRichCells = applyDateAndRichTextTableCells(un, modelData, rawRows);
              const banding = extractTableBanding(un, modelData);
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
                geomH,
              );

              const visibleRowIdx = [];
              for (let r = 0; r < rowCount; r++) {
                if (!rowMeta.hiddenIndices.has(r)) visibleRowIdx.push(r);
              }
              const visibleColIdx = [];
              for (let c = 0; c < colCount; c++) {
                if (!colMeta.hiddenIndices.has(c)) visibleColIdx.push(c);
              }
              const rows = visibleRowIdx.map((r) =>
                visibleColIdx.map((c) => rawRows[r]?.[c] ?? "")
              );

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
              const cellStyles = visibleRowIdx.map((r) =>
                visibleColIdx.map((c) => {
                  const isFooter = footerRows > 0 && r >= rowCount - footerRows;
                  const isHdrRow = r < hdrRows;
                  const isHdrCol = c < hdrCols;
                  const baseCs = isFooter
                    ? ftrRowCs
                    : isHdrRow
                    ? hdrRowCs
                    : isHdrCol
                    ? hdrColCs
                    : bodyCs;
                  const baseTs = isFooter
                    ? ftrRowTs
                    : isHdrRow
                    ? hdrRowTs
                    : isHdrCol
                    ? hdrColTs
                    : bodyTs;
                  const rowCs = resolveCellStyle(un, rowMeta.cellStyleIds[r]);
                  const colCs = resolveCellStyle(un, colMeta.cellStyleIds[c]);
                  const rowTs = resolveCharParaStyle(un, rowMeta.textStyleIds[r]);
                  const colTs = resolveCharParaStyle(un, colMeta.textStyleIds[c]);
                  const merged = {
                    ...baseTs,
                    ...rowTs,
                    ...colTs,
                    ...baseCs,
                    ...rowCs,
                    ...colCs,
                  };
                  // 4辺別罫線は辺単位で継承マージする (base → row → col の順に上書き)
                  const mergedBorders = {};
                  for (const src of [baseCs, rowCs, colCs]) {
                    if (src?.borders && typeof src.borders === "object") {
                      Object.assign(mergedBorders, src.borders);
                    }
                  }
                  if (Object.keys(mergedBorders).length > 0) merged.borders = mergedBorders;
                  else delete merged.borders;
                  if (Object.keys(merged).length === 0) return null;
                  hasAnyCustomStyle = true;
                  return {
                    fillColor: merged.fillColor || null,
                    borderColor: merged.borderColor || null,
                    borders: merged.borders || null,
                    color: merged.color || null,
                    fontSize: merged.fontSize || null,
                    fontName: merged.fontName || null,
                    bold: typeof merged.bold === "boolean" ? merged.bold : undefined,
                    italic: typeof merged.italic === "boolean" ? merged.italic : undefined,
                    align: merged.align || null,
                    verticalAlign: merged.verticalAlign || null,
                  };
                })
              );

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

              items.push({
                id: drawableId,
                kind: "table",
                zIndex: zState.value++,
                x: pos.x,
                y: pos.y,
                width: geomW || colMeta.sizes.reduce((s, w) => s + w, 0),
                height: geomH || rowMeta.sizes.reduce((s, h) => s + h, 0),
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
              });
            }
            return;
          }

          // 3009: ConnectionLineArchive (遷移図の曲線・直線矢印等)
          if (type === 3009) {
            const pathInfo = extractPathElements(pathsource, resolvedW, resolvedH);
            if (pathInfo) {
              items.push({
                id: drawableId,
                kind: "connection",
                zIndex: zState.value++,
                x: pos.x,
                y: pos.y,
                width: resolvedW,
                height: resolvedH,
                angle: pos.angleDeg,
                connectedFromId: refId(data.connectedFrom),
                connectedToId: refId(data.connectedTo),
                pathInfo,
                shapeStyle,
                inheritedOpacity,
              });
            }
            return;
          }

          // 2011 / 3004 / 7 / 12: Shape / TextBox / Placeholder
          const storageId = getStorageId(data);
          const defaultParaStyleId = shapeStyle?.paragraphStyle;

          const richText = extractRichText(un, storageId, {
            slideNumber: slideIdx + 1,
            isPlaceholder: type === 7 || type === 12,
            defaultFontSize: data.kind === 2 ? 48 : data.kind === 3 ? 28 : 24,
            defaultBold: data.kind === 2,
            defaultParaStyleId,
          });
          const effectiveVerticalAlign = richText?.layoutStyle?.verticalAlign ||
            shapeStyle.verticalAlign;
          const effectivePadding = richText?.layoutStyle?.padding || shapeStyle.padding;

          const hasVisibleShape = Boolean(shapeStyle.fillColor) ||
            Boolean(shapeStyle.fillGradient) ||
            Boolean(shapeStyle.fillImage?.bytes) ||
            Boolean(shapeStyle.shadow) ||
            shapeStyle.strokeWidth > 0 ||
            Boolean(shapeStyle.headLineEnd) ||
            Boolean(shapeStyle.tailLineEnd);

          const pathInfo = hasVisibleShape
            ? extractPathElements(pathsource, resolvedW, resolvedH)
            : null;

          // 自動サイズテキストボックス (geomW===0 / geomH===0) の実際の左上座標を計算
          let resolvedX = pos.x;
          let resolvedY = pos.y;
          if (richText) {
            if (geomW === 0 && natW > 0) {
              if (richText.align === "center") resolvedX = pos.x - natW / 2;
              else if (richText.align === "right") resolvedX = pos.x - natW;
            }
            if (geomH === 0 && natH > 0) {
              if (effectiveVerticalAlign === "middle") resolvedY = pos.y - natH / 2;
              else if (effectiveVerticalAlign === "bottom") resolvedY = pos.y - natH;
            }
            itemBoundsById.set(drawableId, {
              x: resolvedX,
              y: resolvedY,
              width: resolvedW,
              height: resolvedH,
              angle: pos.angleDeg,
            });
          }

          const hasExplicitBox = geomW > 1e-4 && geomH > 1e-4;
          const isAutoSizedShapeText = Boolean(richText) &&
            (geomW <= 1e-4 || geomH <= 1e-4) &&
            !hasExplicitZeroLine;

          if (hasVisibleShape && !isAutoSizedShapeText) {
            items.push({
              id: drawableId,
              kind: "shape",
              zIndex: zState.value++,
              x: resolvedX,
              y: resolvedY,
              width: resolvedW,
              height: resolvedH,
              angle: pos.angleDeg,
              shapeStyle,
              pathInfo,
              isLine: hasExplicitZeroLine,
              inheritedOpacity,
            });
          }

          if (richText) {
            const { layoutStyle: layoutSt, ...richTextFields } = richText;
            items.push({
              id: `text-${drawableId}`,
              kind: "text",
              zIndex: zState.value++,
              x: pos.x,
              y: pos.y,
              resolvedX,
              resolvedY,
              width: resolvedW,
              height: resolvedH,
              geomWidth: geomW,
              geomHeight: geomH,
              hasExplicitBox,
              naturalWidth: natW,
              naturalHeight: natH,
              angle: pos.angleDeg,
              opacity: ownOpacity,
              inheritedOpacity,
              padding: effectivePadding,
              verticalAlign: effectiveVerticalAlign,
              shrinkToFit: Boolean(layoutSt?.shrinkToFit),
              columns: layoutSt?.columns ?? null,
              columnContinuous: Boolean(layoutSt?.continuous),
              boxShapeStyle: isAutoSizedShapeText && hasVisibleShape ? shapeStyle : null,
              shapeFillColor: shapeStyle.fillColor || null,
              shapeFillGradient: shapeStyle.fillGradient || null,
              ...richTextFields,
            });
          }
        };

        const rootTransform = { offsetX: 0, offsetY: 0, angleDeg: 0, opacity: 1 };
        if (masterData) {
          for (const dRef of masterData.drawablesZOrder || masterData.ownedDrawables || []) {
            const dId = refId(dRef);
            if (!dId || masterPlaceholderIds.has(dId)) continue;
            await walkDrawable(dId, rootTransform);
          }
        }
        for (const dRef of slideData.drawablesZOrder || slideData.ownedDrawables || []) {
          await walkDrawable(refId(dRef), rootTransform);
        }

        // 接続線へ接続先ボックスの座標を紐づける
        for (const item of items) {
          if (item.kind === "connection") {
            item.fromBounds = item.connectedFromId
              ? itemBoundsById.get(item.connectedFromId) || null
              : null;
            item.toBounds = item.connectedToId
              ? itemBoundsById.get(item.connectedToId) || null
              : null;
          }
        }

        const noteId = refId(slideData.note);
        const noteData = noteId
          ? (un.get(noteId)?.messages || []).find((m) => m?.info?.type === 15)?.data
          : null;
        const noteRich = extractRichText(un, refId(noteData?.containedStorage), {});
        const notes = noteRich?.plainText ? [noteRich.plainText] : [];

        scenes.push({
          id: `slide-${slideIdx + 1}`,
          slideNumber: slideIdx + 1,
          width: sceneW,
          height: sceneH,
          background,
          items,
          notes,
        });
      }

      return { scenes, decodedMessages, skippedFrames };
    }
  }

  root.RichKeynoteExtractor = RichKeynoteExtractor;
})();
