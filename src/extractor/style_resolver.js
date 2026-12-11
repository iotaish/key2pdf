// src/extractor/style_resolver.js — Shape/Column/Slide/CharPara/List/Cell/Table の3値スタイル継承リゾルバ

(() => {
  const root = globalThis.Key2Pdf ?? (globalThis.Key2Pdf = {});
  const extractor = root._extractor ?? (root._extractor = {});
  const {
    toRgba,
    refId,
    walkStyleChain,
    applyNullableProp,
  } = root._shared.style;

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
      const tint = fillObj.image.tint ? (toRgba(fillObj.image.tint) || null) : null;
      return {
        fillColor: null,
        fillGradient: null,
        fillImage: mediaId
          ? {
            mediaId,
            technique: Number(fillObj.image.technique ?? 3),
            fillWidth: Number(fillObj.image.fillsize?.width || 0),
            fillHeight: Number(fillObj.image.fillsize?.height || 0),
            ...(tint ? { tint } : {}),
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
      !Number.isFinite(shadowObj.radius) &&
      !shadowObj.contactShadow &&
      !shadowObj.curvedShadow &&
      !shadowObj.dropShadow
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
    const rawType = Number(shadowObj.type);
    const type = rawType === 1 || (shadowObj.contactShadow && rawType !== 0 && rawType !== 2)
      ? "contact"
      : rawType === 2 || (shadowObj.curvedShadow && rawType !== 0 && rawType !== 1)
      ? "curved"
      : "drop";
    const out = {
      type,
      color,
      angle: Number(shadowObj.angle || 315),
      offset: Number.isFinite(shadowObj.offset) ? Number(shadowObj.offset) : 4,
      radius: Number.isFinite(shadowObj.radius) ? Math.max(0, Number(shadowObj.radius)) : 4,
    };
    if (type === "contact" && shadowObj.contactShadow) {
      if (Number.isFinite(shadowObj.contactShadow.height)) {
        out.contactHeight = Number(shadowObj.contactShadow.height);
      }
      if (Number.isFinite(shadowObj.contactShadow.offset)) {
        out.contactOffset = Number(shadowObj.contactShadow.offset);
      }
    } else if (type === "curved" && shadowObj.curvedShadow) {
      if (Number.isFinite(shadowObj.curvedShadow.curve)) {
        out.curve = Number(shadowObj.curvedShadow.curve);
      }
    }
    return out;
  }

  /**
   * 矢尻定義 (TSD.LineEndArchive) を正規化する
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
   * TSWP.ColumnsArchive を描画用の段組情報へ正規化する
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

  function resolveArchiveScalarValue(nodeOrVal, un) {
    if (nodeOrVal === null || nodeOrVal === undefined) return undefined;
    if (
      typeof nodeOrVal === "number" || typeof nodeOrVal === "string" ||
      typeof nodeOrVal === "boolean"
    ) {
      return nodeOrVal;
    }
    const id = refId(nodeOrVal);
    const target = id && un?.get ? un.get(id)?.messages?.[0]?.data : nodeOrVal;
    if (!target || typeof target !== "object") return undefined;
    for (
      const k of [
        "string",
        "text",
        "name",
        "key",
        "doubleValue",
        "floatValue",
        "intValue",
        "boolValue",
        "value",
      ]
    ) {
      const v = target[k];
      if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") {
        return v;
      }
    }
    return undefined;
  }

  function resolveSmartStrokeParameters(pv, un) {
    if (!pv || typeof pv !== "object") return null;
    const out = {};
    if (Array.isArray(pv.entries)) {
      for (const entry of pv.entries) {
        const k = resolveArchiveScalarValue(entry?.key, un);
        const v = resolveArchiveScalarValue(entry?.value, un);
        if (typeof k === "string" && k && v !== undefined) {
          out[k] = v;
        }
      }
    } else {
      for (const [k, rawV] of Object.entries(pv)) {
        const v = resolveArchiveScalarValue(rawV, un);
        if (k && v !== undefined) out[k] = v;
      }
    }
    return Object.keys(out).length > 0 ? out : null;
  }

  /**
   * TSD.StrokeArchive を3値正規化する (undefined=未設定/継承, null=TSDEmptyPattern 明示クリア, obj=有効)
   * @param {object | null | undefined} stroke
   * @param {Map<string, object> | null} [un]
   * @returns {object | null | undefined}
   */
  function parseStrokeArchive(stroke, un = null) {
    if (!stroke || typeof stroke !== "object") return undefined;
    const patternType = stroke.pattern?.type;
    if (patternType === 2) return null;

    const caps = ["butt", "round", "square"];
    const joins = ["miter", "round", "bevel"];
    const rawDash = stroke.pattern?.pattern;
    const rawCount = stroke.pattern?.count;
    const patternCount = Number.isFinite(rawCount)
      ? Math.max(0, Math.round(Number(rawCount)))
      : null;
    const effectiveDashSource = Array.isArray(rawDash)
      ? (patternCount !== null && patternCount > 0
        ? rawDash.slice(0, patternCount)
        : patternCount === 0
        ? []
        : rawDash)
      : null;
    let dashPattern;
    if (
      patternType !== 1 && Array.isArray(effectiveDashSource) &&
      effectiveDashSource.some((n) => Number(n) > 0)
    ) {
      dashPattern = effectiveDashSource.filter((n) => Number(n) > 0).map(Number);
    } else if (patternType === 1 || patternCount === 0) {
      dashPattern = null;
    }

    let smartStroke;
    if (stroke.smartStroke && typeof stroke.smartStroke === "object") {
      const ss = stroke.smartStroke;
      const paramValues = resolveSmartStrokeParameters(ss.parameterValues, un);
      smartStroke = {
        strokeName: typeof ss.strokeName === "string" && ss.strokeName ? ss.strokeName : null,
        randomSeed: Number.isFinite(ss.randomSeed) ? Number(ss.randomSeed) : null,
        patternOffsetDistance: Number.isFinite(ss.patternOffsetDistance)
          ? Number(ss.patternOffsetDistance)
          : null,
      };
      if (paramValues) {
        smartStroke.parameterValues = paramValues;
      }
    }

    let frame;
    if (stroke.frame && typeof stroke.frame === "object") {
      const fr = stroke.frame;
      const frameName = typeof fr.frameName === "string" && fr.frameName ? fr.frameName : null;
      if (frameName) {
        frame = {
          frameName,
          assetScale: Number.isFinite(fr.assetScale) && Number(fr.assetScale) > 0
            ? Number(fr.assetScale)
            : 1,
        };
      } else {
        frame = null;
      }
    }

    let patternedStroke;
    if (stroke.patternedStroke && typeof stroke.patternedStroke === "object") {
      const ps = stroke.patternedStroke;
      const patternName = typeof ps.patternName === "string" && ps.patternName
        ? ps.patternName
        : null;
      patternedStroke = patternName ? { patternName } : null;
    }

    return {
      color: stroke.color ? (toRgba(stroke.color) || "#000000") : undefined,
      width: Number.isFinite(stroke.width) ? Number(stroke.width) : undefined,
      cap: Number.isFinite(stroke.cap) ? (caps[Number(stroke.cap)] || null) : undefined,
      join: Number.isFinite(stroke.join) ? (joins[Number(stroke.join)] || null) : undefined,
      miterLimit: Number.isFinite(stroke.miterLimit) && Number(stroke.miterLimit) > 0
        ? Number(stroke.miterLimit)
        : undefined,
      dashPattern,
      dashOffset: Number.isFinite(stroke.pattern?.phase) ? Number(stroke.pattern.phase) : undefined,
      smartStroke,
      frame,
      patternedStroke,
    };
  }

  /**
   * parseStrokeArchive() の結果をコンパクトな描画用ストロークオブジェクトへ正規化する
   * (既存スナップショット互換のため付加属性は有効時のみ付与する)
   * @param {object | null | undefined} parsed
   * @param {string} [fallbackColor]
   * @param {number} [fallbackWidth]
   * @returns {object | null | undefined}
   */
  function buildCompactStrokeStyle(parsed, fallbackColor = "#000000", fallbackWidth = undefined) {
    if (!parsed || typeof parsed !== "object") return undefined;
    const out = {
      color: parsed.color || fallbackColor,
      width: Number.isFinite(parsed.width) ? parsed.width : fallbackWidth,
      dashPattern: parsed.dashPattern ?? null,
    };
    if (Number.isFinite(parsed.dashOffset) && parsed.dashOffset !== 0) {
      out.dashOffset = parsed.dashOffset;
    }
    if (parsed.cap) out.strokeCap = parsed.cap;
    if (parsed.join) out.strokeJoin = parsed.join;
    if (Number.isFinite(parsed.miterLimit) && parsed.miterLimit > 0) {
      out.miterLimit = parsed.miterLimit;
    }
    if (parsed.smartStroke?.strokeName) out.smartStroke = parsed.smartStroke;
    if (parsed.frame?.frameName) out.frame = parsed.frame;
    if (parsed.patternedStroke?.patternName) out.patternedStroke = parsed.patternedStroke;
    return out;
  }

  /**
   * TSD.StrokeArchive をセル罫線用に正規化する (undefined=未設定, null=TSDEmptyPattern/width<=0 明示クリア)
   * @param {object | null | undefined} stroke
   * @returns {object | null | undefined}
   */
  function parseCellStroke(stroke) {
    if (!stroke || typeof stroke !== "object") return undefined;
    const parsed = parseStrokeArchive(stroke);
    if (parsed === null) return null;
    const width = Number(stroke.width || 0);
    if (!(width > 0)) return null;
    return buildCompactStrokeStyle({ ...parsed, width }, "#000000", width);
  }

  /**
   * ShapeStyle / MediaStyle (type 2025 / 3015 / 3016) の継承チェーンを解決する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveShapeStyle(un, styleId, visited = new Set()) {
    const createDefault = () => ({
      fillColor: null,
      fillGradient: null,
      fillImage: null,
      strokeColor: null,
      strokeWidth: 0,
      strokeCap: null,
      strokeJoin: null,
      miterLimit: null,
      dashPattern: null,
      dashOffset: null,
      smartStroke: null,
      frame: null,
      patternedStroke: null,
      shadow: null,
      reflection: null,
      headLineEnd: null,
      tailLineEnd: null,
      verticalAlign: "top",
      padding: { top: 4, right: 4, bottom: 4, left: 4 },
      opacity: 1,
    });

    return walkStyleChain(
      un,
      styleId,
      (m) => m?.info?.type === 2025 || m?.info?.type === 3015 || m?.info?.type === 3016,
      (resolved, msgs) => {
        for (const msg of msgs) {
          const propsList = [
            msg.data?.super?.shapeProperties,
            msg.data?.shapeProperties,
            msg.data?.mediaProperties,
          ].filter(Boolean);
          for (const sp of propsList) {
            if (sp.fill && typeof sp.fill === "object") {
              // fill: {} は親の fill を明示的に透過で上書きする意味
              const parsedFill = parseFillArchive(sp.fill);
              resolved.fillColor = parsedFill.fillColor;
              resolved.fillGradient = parsedFill.fillGradient;
              resolved.fillImage = parsedFill.fillImage;
            }
            if (sp.stroke && typeof sp.stroke === "object") {
              const parsedStroke = parseStrokeArchive(sp.stroke, un);
              if (parsedStroke === null) {
                resolved.strokeWidth = 0;
                resolved.strokeColor = null;
                resolved.strokeCap = null;
                resolved.strokeJoin = null;
                resolved.miterLimit = null;
                resolved.dashPattern = null;
                resolved.dashOffset = null;
                resolved.smartStroke = null;
                resolved.frame = null;
                resolved.patternedStroke = null;
              } else if (parsedStroke) {
                if (parsedStroke.color !== undefined) resolved.strokeColor = parsedStroke.color;
                if (parsedStroke.width !== undefined) resolved.strokeWidth = parsedStroke.width;
                if (parsedStroke.cap !== undefined) resolved.strokeCap = parsedStroke.cap;
                if (parsedStroke.join !== undefined) resolved.strokeJoin = parsedStroke.join;
                if (parsedStroke.miterLimit !== undefined) {
                  resolved.miterLimit = parsedStroke.miterLimit;
                }
                if (parsedStroke.dashPattern !== undefined) {
                  resolved.dashPattern = parsedStroke.dashPattern;
                }
                if (parsedStroke.dashOffset !== undefined) {
                  resolved.dashOffset = parsedStroke.dashOffset;
                }
                if (parsedStroke.smartStroke !== undefined) {
                  resolved.smartStroke = parsedStroke.smartStroke;
                }
                if (parsedStroke.frame !== undefined) {
                  resolved.frame = parsedStroke.frame;
                }
                if (parsedStroke.patternedStroke !== undefined) {
                  resolved.patternedStroke = parsedStroke.patternedStroke;
                }
              }
            }
            if (sp.reflection && typeof sp.reflection === "object") {
              const ro = sp.reflection;
              if (Number.isFinite(ro.opacity) && Number(ro.opacity) > 0) {
                const opacity = Math.min(1, Number(ro.opacity));
                resolved.reflection = {
                  opacity,
                  transparency: Number((1 - opacity).toFixed(3)),
                };
              } else {
                resolved.reflection = null;
              }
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
              resolved.paragraphStyle = null;
            } else if (sp.paragraphStyle) {
              resolved.paragraphStyle = refId(sp.paragraphStyle);
            }
            if (typeof sp.shrinkToFit === "boolean") {
              resolved.shrinkToFit = sp.shrinkToFit;
            }
            applyNullableProp(
              resolved,
              "columns",
              sp.columnsNull,
              sp.columns,
              normalizeColumnsArchive,
            );
            if (typeof sp.verticalText === "boolean") {
              resolved.verticalText = sp.verticalText;
            } else if (typeof sp.verticalText40 === "boolean") {
              resolved.verticalText = sp.verticalText40;
            }
          }
        }
      },
      createDefault,
      visited,
    );
  }

  /**
   * ColumnStyleArchive (type 2024) の継承チェーンを解決する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveColumnStyle(un, styleId, visited = new Set()) {
    return walkStyleChain(
      un,
      styleId,
      (m) => m?.info?.type === 2024,
      (next, msgs) => {
        const cp = msgs[0]?.data?.columnProperties;
        if (!cp) return;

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
        } else if (cp.marginsNull === true) {
          next.padding = { top: 0, right: 0, bottom: 0, left: 0 };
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
        applyNullableProp(next, "columns", cp.columnsNull, cp.columns, normalizeColumnsArchive);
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
      },
      () => ({}),
      visited,
    );
  }

  /**
   * SlideStyleArchive (type 9) の継承チェーンを解決し背景塗り・プレースホルダ可視性を取得する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveSlideStyle(un, styleId, visited = new Set()) {
    return walkStyleChain(
      un,
      styleId,
      (m) => m?.info?.type === 9,
      (resolved, msgs) => {
        const sp = msgs[0]?.data?.slideProperties || msgs[0]?.data?.super?.slideProperties;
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
      },
      () => ({
        fillColor: null,
        fillGradient: null,
        fillImage: null,
        titlePlaceholderVisibility: true,
        bodyPlaceholderVisibility: true,
        objectPlaceholderVisibility: true,
        slideNumberPlaceholderVisibility: true,
      }),
      visited,
    );
  }

  /**
   * 文字・段落スタイル (type 2021 / 2022) の継承チェーンを3値で解決する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveCharParaStyle(un, styleId, visited = new Set()) {
    return walkStyleChain(
      un,
      styleId,
      (m) => m?.info?.type === 2021 || m?.info?.type === 2022,
      (next, msgs) => {
        const msg = msgs[0];
        const cp = msg?.data?.charProperties || {};
        const pp = msg?.data?.paraProperties || {};

        if (Number.isFinite(cp.fontSize) && Number(cp.fontSize) > 0) {
          next.fontSize = Number(cp.fontSize);
        }
        applyNullableProp(next, "fontName", cp.fontNameNull, cp.fontName, String);
        if (cp.fontColorNull === true) {
          next.color = null;
        } else if (cp.fontColor) {
          const fg = toRgba(cp.fontColor);
          if (fg) next.color = fg;
        }
        if (cp.tsdFillNull === true) {
          next.textFillGradient = null;
          next.tsdFillColor = null;
        } else if (cp.tsdFill && typeof cp.tsdFill === "object") {
          const pf = parseFillArchive(cp.tsdFill);
          next.textFillGradient = pf.fillGradient || null;
          next.tsdFillColor = pf.fillColor || null;
        }

        applyNullableProp(
          next,
          "backgroundColor",
          cp.backgroundColorNull,
          cp.backgroundColor,
          toRgba,
        );
        if (typeof cp.bold === "boolean") next.bold = cp.bold;
        if (typeof cp.italic === "boolean") next.italic = cp.italic;
        if (Number.isFinite(cp.underline)) next.underline = Number(cp.underline) > 0;
        if (Number.isFinite(cp.strikethru)) next.strikethru = Number(cp.strikethru) > 0;
        if (typeof cp.wordUnderline === "boolean") next.wordUnderline = cp.wordUnderline;
        if (typeof cp.wordStrikethru === "boolean") next.wordStrikethru = cp.wordStrikethru;
        if (Number.isFinite(cp.underlineWidth) && Number(cp.underlineWidth) > 0) {
          next.underlineWidth = Number(cp.underlineWidth);
        }
        if (Number.isFinite(cp.strikethruWidth) && Number(cp.strikethruWidth) > 0) {
          next.strikethruWidth = Number(cp.strikethruWidth);
        }
        applyNullableProp(next, "underlineColor", cp.underlineColorNull, cp.underlineColor, toRgba);
        applyNullableProp(
          next,
          "strikethruColor",
          cp.strikethruColorNull,
          cp.strikethruColor,
          toRgba,
        );
        if (Number.isFinite(cp.superscript)) next.superscript = Number(cp.superscript);
        if (Number.isFinite(cp.capitalization)) next.capitalization = Number(cp.capitalization);
        if (Number.isFinite(cp.tracking)) next.tracking = Number(cp.tracking);
        if (Number.isFinite(cp.baselineShift)) next.baselineShift = Number(cp.baselineShift);
        applyNullableProp(next, "outlineColor", cp.outlineColorNull, cp.outlineColor, toRgba);

        if (cp.tsdStrokeNull === true || cp.tsdStroke?.pattern?.type === 2) {
          next.textStroke = null;
        } else if (cp.tsdStroke) {
          const sc = toRgba(cp.tsdStroke.color);
          const sw = Number(cp.tsdStroke.width || 0);
          if (sc && sw > 0) next.textStroke = { color: sc, width: sw };
        } else if (Number.isFinite(cp.outline)) {
          if (Number(cp.outline) > 0) {
            const oc = (cp.outlineColorNull === true ? null : toRgba(cp.outlineColor)) ||
              next.outlineColor || next.color || "#000000";
            next.textStroke = { color: oc, width: Number(cp.outline) };
          } else if (Number(cp.outline) === 0) {
            next.textStroke = null;
          }
        }

        if (cp.shadowNull === true) {
          next.textShadow = null;
        } else if (cp.shadow && typeof cp.shadow === "object") {
          const sh = parseShadowArchive(cp.shadow);
          next.textShadow = sh;
        }

        if (pp.fillNull === true) {
          next.paraFillColor = null;
        } else if (pp.fill) {
          const direct = toRgba(pp.fill);
          const pf = direct ? { fillColor: direct } : parseFillArchive(pp.fill);
          if (pf.fillColor) next.paraFillColor = pf.fillColor;
        }
        applyNullableProp(next, "listStyleId", pp.listStyleNull, pp.listStyle, refId);

        if (Number.isFinite(pp.alignment)) {
          next.align = normalizeAlignment(Number(pp.alignment));
        }
        if (pp.lineSpacingNull === true) {
          next.lineHeight = null;
          next.lineSpacing = null;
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
        applyNullableProp(next, "decimalTab", pp.decimalTabNull, pp.decimalTab, String);
        if (Number.isFinite(pp.borders)) next.paraBorders = Number(pp.borders);
        if (pp.strokeNull === true) {
          next.paraBorderStroke = null;
        } else if (pp.stroke && typeof pp.stroke === "object") {
          const parsedStroke = parseStrokeArchive(pp.stroke);
          if (parsedStroke === null) {
            next.paraBorderStroke = null;
          } else if (parsedStroke) {
            next.paraBorderStroke = buildCompactStrokeStyle(parsedStroke, "#000000", undefined);
          }
        }
        applyNullableProp(next, "ruleOffset", pp.ruleOffsetNull, pp.ruleOffset, parsePoint);
        if (Number.isFinite(pp.ruleWidth) && Number(pp.ruleWidth) >= 0) {
          next.ruleWidth = Number(pp.ruleWidth);
        }
        if (pp.tabsNull === true) {
          next.tabs = null;
        } else if (pp.tabs && Array.isArray(pp.tabs.tabs)) {
          next.tabs = pp.tabs.tabs
            .map((t) => ({
              pos: Number.isFinite(Number(t?.position)) ? Number(t.position) : 0,
              alignment: Number.isFinite(Number(t?.alignment)) ? Number(t.alignment) : 0,
              leader: typeof t?.leader === "string" ? t.leader : "",
            }))
            .filter((t) => t.pos > 0)
            .sort((a, b) => a.pos - b.pos);
        }
      },
      () => ({}),
      visited,
    );
  }

  /**
   * ListStyleArchive (type 2023) の継承チェーンを解決する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveListStyle(un, styleId, visited = new Set()) {
    const mergeArr = (base, over) => {
      if (!Array.isArray(over) || over.length === 0) return base;
      const out = [...base];
      for (let i = 0; i < over.length; i++) {
        if (over[i] !== undefined && over[i] !== null) out[i] = over[i];
      }
      return out;
    };

    return walkStyleChain(
      un,
      styleId,
      (m) => m?.info?.type === 2023,
      (state, msgs) => {
        const d = msgs[0]?.data || {};
        state.labelTypes = mergeArr(state.labelTypes, d.labelTypes);
        state.strings = mergeArr(state.strings, d.strings);
        state.numberTypes = mergeArr(state.numberTypes, d.numberTypes);
        state.indents = mergeArr(state.indents, d.indents);
        state.textIndents = mergeArr(state.textIndents, d.textIndents);
        state.tieredNumbers = mergeArr(state.tieredNumbers, d.tieredNumbers);
        if (Array.isArray(d.geometries) && d.geometries.length > 0) {
          state.geometries = mergeArr(
            state.geometries,
            d.geometries.map((g) =>
              g && typeof g === "object"
                ? {
                  scale: Number.isFinite(g.scale) ? Number(g.scale) : 1,
                  baselineOffset: Number.isFinite(g.baselineOffset) ? Number(g.baselineOffset) : 0,
                  scaleWithText: g.scaleWithText !== false,
                }
                : null
            ),
          );
        }
        applyNullableProp(state, "fontColor", d.fontColorNull, d.fontColor, toRgba);
        applyNullableProp(state, "fontName", d.fontNameNull, d.fontName, String);
        applyNullableProp(state, "shadow", d.shadowNull, d.shadow, parseShadowArchive);
      },
      () => ({
        labelTypes: [],
        strings: [],
        numberTypes: [],
        indents: [],
        textIndents: [],
        tieredNumbers: [],
        geometries: [],
        fontColor: null,
        fontName: null,
        shadow: null,
      }),
      visited,
    );
  }

  /**
   * TST.CellStyleArchive (type 6004) の継承チェーンを3値で解決する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveCellStyle(un, styleId, visited = new Set()) {
    return walkStyleChain(
      un,
      styleId,
      (m) => m?.info?.type === 6004,
      (next, msgs) => {
        const cp = msgs[0]?.data?.cellProperties;
        if (!cp) return;
        if (cp.cellFill && typeof cp.cellFill === "object") {
          const parsed = parseFillArchive(cp.cellFill);
          next.fillColor = parsed.fillColor;
          next.fillGradient = parsed.fillGradient;
          next.hasExplicitFill = true;
        }
        if (Number.isFinite(cp.verticalAlignment)) {
          next.verticalAlign = cp.verticalAlignment === 1
            ? "middle"
            : cp.verticalAlignment === 2
            ? "bottom"
            : "top";
        }
        if (cp.padding && typeof cp.padding === "object") {
          next.padding = {
            top: Number(cp.padding.top || 0),
            right: Number(cp.padding.right || 0),
            bottom: Number(cp.padding.bottom || 0),
            left: Number(cp.padding.left || 0),
          };
        }
        if (typeof cp.textWrap === "boolean") {
          next.textWrap = cp.textWrap;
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
        let hasExplicitBorders = Boolean(next.hasExplicitBorders);
        for (const [side, stroke] of Object.entries(sideStrokes)) {
          if (!stroke || typeof stroke !== "object") continue;
          hasExplicitBorders = true;
          const parsedBorder = parseCellStroke(stroke);
          // TSDEmptyPattern / width<=0 の明示クリアは null を記録して親罫線を上書きする
          borders[side] = parsedBorder === undefined ? null : parsedBorder;
        }
        if (hasExplicitBorders) {
          next.hasExplicitBorders = true;
          next.borders = borders;
        }
      },
      () => ({}),
      visited,
    );
  }

  const TABLE_GRID_STROKE_FIELDS = [
    ["headerRowSeparatorStroke", "deprecatedHeaderRowSeparatorStroke"],
    ["headerRowBorderStroke", "deprecatedHeaderRowBorderStroke"],
    ["headerRowHorizontalStroke", "deprecatedHeaderRowHorizontalStroke"],
    ["headerRowVerticalStroke", "deprecatedHeaderRowVerticalStroke"],
    ["headerColumnBorderStroke", "deprecatedHeaderColumnBorderStroke"],
    ["headerColumnSeparatorStroke", "deprecatedHeaderColumnSeparatorStroke"],
    ["headerColumnHorizontalStroke", "deprecatedHeaderColumnHorizontalStroke"],
    ["headerColumnVerticalStroke", "deprecatedHeaderColumnVerticalStroke"],
    ["footerRowSeparatorStroke", "deprecatedFooterRowSeparatorStroke"],
    ["footerRowBorderStroke", "deprecatedFooterRowBorderStroke"],
    ["footerRowHorizontalStroke", "deprecatedFooterRowHorizontalStroke"],
    ["footerRowVerticalStroke", "deprecatedFooterRowVerticalStroke"],
    ["tableBodyHorizontalBorderStroke", "deprecatedTableBodyHorizontalBorderStroke"],
    ["tableBodyVerticalBorderStroke", "deprecatedTableBodyVerticalBorderStroke"],
    ["tableBodyHorizontalStroke", "deprecatedTableBodyHorizontalStroke"],
    ["tableBodyVerticalStroke", "deprecatedTableBodyVerticalStroke"],
  ];

  const TABLE_VISIBILITY_FIELDS = [
    "vStrokesVisible",
    "hStrokesVisible",
    "hrSeparatorVisible",
    "hcSeparatorVisible",
    "footerSeparatorVisible",
    "tableBorderVisible",
    "tableHeaderBorderVisible",
  ];

  /**
   * TST.TableStylePropertiesArchive の新旧グリッド罫線フィールドを解決する
   * @param {object | undefined} modernStroke
   * @param {object | undefined} deprecatedStroke
   * @returns {object | null | undefined}
   */
  function parseTableGridStroke(modernStroke, deprecatedStroke) {
    if (modernStroke && typeof modernStroke === "object") {
      return parseCellStroke(modernStroke);
    }
    if (deprecatedStroke && typeof deprecatedStroke === "object") {
      if (deprecatedStroke.empty === true) return null;
      if (deprecatedStroke.stroke && typeof deprecatedStroke.stroke === "object") {
        return parseCellStroke(deprecatedStroke.stroke);
      }
    }
    return undefined;
  }

  /**
   * TST.TableStyleArchive (type 6003) の継承チェーンを解決する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveTableStyle(un, styleId, visited = new Set()) {
    return walkStyleChain(
      un,
      styleId,
      (m) => m?.info?.type === 6003,
      (state, msgs) => {
        for (const msg of msgs) {
          const tp = msg.data?.tableProperties;
          if (!tp) continue;
          state.hasTableProperties = true;
          if (typeof tp.bandedRows === "boolean") state.bandedRows = tp.bandedRows;
          if (tp.bandedFill && typeof tp.bandedFill === "object") {
            state.bandedFillColor = parseFillArchive(tp.bandedFill).fillColor;
          }
          for (const visKey of TABLE_VISIBILITY_FIELDS) {
            if (typeof tp[visKey] === "boolean") {
              state[visKey] = tp[visKey];
              state.hasGridSpec = true;
            }
          }
          for (const [modernKey, depKey] of TABLE_GRID_STROKE_FIELDS) {
            const parsed = parseTableGridStroke(tp[modernKey], tp[depKey]);
            if (parsed !== undefined) {
              state.gridStrokes[modernKey] = parsed;
              state.hasGridSpec = true;
            }
          }
        }
      },
      () => ({ hasTableProperties: false, hasGridSpec: false, gridStrokes: {} }),
      visited,
    );
  }

  extractor.style = {
    normalizeAlignment,
    parsePoint,
    parseTransformGradient,
    parseGradient,
    parseFillArchive,
    parseShadowArchive,
    parseLineEnd,
    normalizeColumnsArchive,
    parseStrokeArchive,
    buildCompactStrokeStyle,
    parseCellStroke,
    resolveShapeStyle,
    resolveColumnStyle,
    resolveSlideStyle,
    resolveCharParaStyle,
    resolveListStyle,
    resolveCellStyle,
    resolveTableStyle,
  };
})();
