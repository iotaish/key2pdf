// src/rich_keynote_extractor.js — Keynote (.key / .iwa) からグループ・接続線・スタイル・文字ランを含むリッチシーンを抽出

(() => {
  const root = globalThis.Key2Pdf ?? (globalThis.Key2Pdf = {});

  const DEFAULT_SCENE_WIDTH = 1920;
  const DEFAULT_SCENE_HEIGHT = 1080;
  const KNOWN_DRAWABLE_TYPES = new Set([7, 12, 2011, 3004, 3005, 3007, 3008, 3009, 5021, 6000]);

  const { applyParentTransform } = root._shared.geometry;
  const {
    refId,
    getGeometry,
    getPathSource,
    getStorageId,
    getObjectStyleId,
  } = root._shared.style;
  const { resolveShapeStyle, resolveSlideStyle, parseLineEnd } = root._extractor.style;
  const { extractPathElements } = root._extractor.path;
  const { extractRichText } = root._extractor.text;
  const { extractTableItem } = root._extractor.table;
  const { parseChartContext, mapChartTypeCode, extractChartDetails } = root._extractor.chart;

  function pickNaturalSize(pathsource, type, data) {
    return pathsource?.bezierPathSource?.naturalSize ||
      pathsource?.connectionLinePathSource?.super?.naturalSize ||
      pathsource?.editableBezierPathSource?.naturalSize ||
      pathsource?.calloutPathSource?.naturalSize ||
      pathsource?.scalarPathSource?.naturalSize ||
      pathsource?.pointPathSource?.naturalSize ||
      ((type === 3005 || type === 3007) ? (data.naturalSize || data.originalSize) : undefined);
  }

  function applyDirectLineEndOverrides(shapeStyle, data) {
    const directHead = data?.headLineEnd || data?.super?.headLineEnd ||
      data?.super?.super?.headLineEnd;
    if (directHead && typeof directHead === "object") {
      shapeStyle.headLineEnd = parseLineEnd(directHead);
    }
    const directTail = data?.tailLineEnd || data?.super?.tailLineEnd ||
      data?.super?.super?.tailLineEnd;
    if (directTail && typeof directTail === "object") {
      shapeStyle.tailLineEnd = parseLineEnd(directTail);
    }
  }

  function extractDrawableHyperlink(data) {
    let cur = data;
    for (let depth = 0; depth < 6 && cur && typeof cur === "object"; depth++) {
      if (typeof cur.hyperlinkUrl === "string") {
        const trimmed = cur.hyperlinkUrl.trim();
        if (trimmed) return trimmed;
      }
      cur = cur.super;
    }
    return null;
  }

  function buildMediaStyle(shapeStyle) {
    const hasMediaDecoration = shapeStyle.strokeWidth > 0 ||
      Boolean(shapeStyle.frame?.frameName) ||
      Boolean(shapeStyle.patternedStroke?.patternName) ||
      Boolean(shapeStyle.shadow) ||
      Boolean(shapeStyle.reflection);
    if (!hasMediaDecoration) return null;
    const out = {
      strokeColor: shapeStyle.strokeColor || null,
      strokeWidth: shapeStyle.strokeWidth || 0,
      strokeCap: shapeStyle.strokeCap || null,
      strokeJoin: shapeStyle.strokeJoin || null,
      miterLimit: shapeStyle.miterLimit || null,
      dashPattern: shapeStyle.dashPattern || null,
      smartStroke: shapeStyle.smartStroke || null,
      shadow: shapeStyle.shadow || null,
      reflection: shapeStyle.reflection || null,
    };
    if (shapeStyle.frame?.frameName) out.frame = shapeStyle.frame;
    if (shapeStyle.patternedStroke?.patternName) out.patternedStroke = shapeStyle.patternedStroke;
    return out;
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

        const masterNumPhId = refId(masterData?.slideNumberPlaceholder);
        const masterPlaceholderIds = new Set(
          [
            refId(masterData?.titlePlaceholder),
            refId(masterData?.bodyPlaceholder),
            refId(masterData?.objectPlaceholder),
            masterNumPhId,
          ].filter(Boolean),
        );
        const slideNumPhId = refId(slideData.slideNumberPlaceholder);
        const masterNumPhEntry = masterNumPhId ? un.get(masterNumPhId) : null;
        const masterNumPhData = masterNumPhEntry
          ? ((masterNumPhEntry.messages || []).find((m) =>
            m?.info?.type === 7 || m?.info?.type === 12
          )?.data || null)
          : null;
        const walkedDrawableIds = new Set();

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
          walkedDrawableIds.add(drawableId);
          const objEntry = un.get(drawableId);
          const primary = (objEntry?.messages || []).find((m) =>
            KNOWN_DRAWABLE_TYPES.has(m?.info?.type)
          ) || objEntry?.messages?.[0];
          if (!primary) return;

          const type = primary.info?.type;
          const data = primary.data || {};
          if (isPlaceholderHidden(drawableId, type, data)) return;

          const isSlideNumPh = (type === 7 || type === 12) &&
            (Number(data?.kind || 0) === 1 ||
              Boolean(slideNumPhId && drawableId === slideNumPhId) ||
              Boolean(masterNumPhId && drawableId === masterNumPhId));
          const geom = getGeometry(data) ||
            (isSlideNumPh && masterNumPhData ? getGeometry(masterNumPhData) : undefined);
          const rawX = Number(geom?.position?.x || 0);
          const rawY = Number(geom?.position?.y || 0);
          const rawAngle = Number(geom?.angle || 0);
          const geomW = Number(geom?.size?.width || 0);
          const geomH = Number(geom?.size?.height || 0);
          const pathsource = getPathSource(data) ||
            (isSlideNumPh && masterNumPhData ? getPathSource(masterNumPhData) : undefined);
          const natSize = pickNaturalSize(pathsource, type, data) ||
            (isSlideNumPh && masterNumPhData
              ? pickNaturalSize(pathsource, type, masterNumPhData)
              : undefined);
          const natW = Number(natSize?.width || 0);
          const natH = Number(natSize?.height || 0);

          const isTextBox = Boolean(data.isTextBox) || type === 7 || type === 12;
          const hyperlinkUrl = extractDrawableHyperlink(data) || parentTransform?.hyperlinkUrl ||
            null;
          const styleObjId = getObjectStyleId(objEntry, data) ||
            (isSlideNumPh && masterNumPhEntry
              ? getObjectStyleId(masterNumPhEntry, masterNumPhData)
              : undefined);
          const shapeStyle = resolveShapeStyle(un, styleObjId);
          applyDirectLineEndOverrides(shapeStyle, data);
          if (Number.isFinite(data?.strokePatternOffsetDistance)) {
            shapeStyle.dashOffset = Number(data.strokePatternOffsetDistance);
          }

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

          // 3008: TSD.GroupArchive (グループを再帰展開し不透明度・座標・回転角を伝播)
          if (type === 3008) {
            const hasGroupLinkBox = Boolean(hyperlinkUrl) && geomW > 1e-4 && geomH > 1e-4;
            if (hasGroupLinkBox) {
              items.push({
                id: `link-${drawableId}`,
                kind: "link",
                zIndex: zState.value++,
                x: pos.x,
                y: pos.y,
                width: resolvedW,
                height: resolvedH,
                angle: pos.angleDeg,
                hyperlinkUrl,
              });
            }
            const nextTransform = {
              offsetX: pos.x,
              offsetY: pos.y,
              width: geomW,
              height: geomH,
              angleDeg: pos.angleDeg,
              opacity: inheritedOpacity * ownOpacity,
              hyperlinkUrl: hasGroupLinkBox ? null : hyperlinkUrl,
            };
            for (const childRef of data.children || []) {
              await walkDrawable(refId(childRef), nextTransform);
            }
            return;
          }

          itemBoundsById.set(drawableId, {
            x: pos.x,
            y: pos.y,
            width: resolvedW,
            height: resolvedH,
            angle: pos.angleDeg,
          });

          // 3005: ImageArchive / 3007: MovieArchive
          if (type === 3005 || type === 3007) {
            const mediaId = type === 3007
              ? (data.audioOnly
                ? (refId(data.audioOnlyImageData) || refId(data.databaseAudioOnlyImageData) ||
                  refId(data.posterImageData) || refId(data.databasePosterImageData))
                : (refId(data.posterImageData) || refId(data.databasePosterImageData) ||
                  refId(data.audioOnlyImageData) || refId(data.databaseAudioOnlyImageData)))
              : (refId(data.adjustedImageData) || refId(data.enhancedImageData) ||
                refId(data.data) || refId(data.databaseData));
            const media = await loadMediaById(mediaId);
            let thumbnailMedia = null;
            if (type === 3005) {
              const thumbId = refId(data.thumbnailAdjustedImageData) ||
                refId(data.thumbnailData) || refId(data.databaseThumbnailData);
              if (thumbId) thumbnailMedia = await loadMediaById(thumbId);
            }
            let maskRect = null;
            let maskPath = null;
            let maskAngle = 0;
            let instantAlphaPath = null;
            if (type === 3005) {
              const maskId = refId(data.mask);
              if (maskId) {
                const maskMsg = (un.get(maskId)?.messages || []).find((m) => m?.info?.type === 3006)
                  ?.data;
                const maskGeom = getGeometry(maskMsg);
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
              if (data.instantAlphaPath?.elements?.length) {
                const iaNatW = Number(data.naturalSize?.width || resolvedW) || resolvedW;
                const iaNatH = Number(data.naturalSize?.height || resolvedH) || resolvedH;
                instantAlphaPath = {
                  isConnection: false,
                  elements: data.instantAlphaPath.elements.map((el) => ({
                    type: Number(el.type),
                    points: (el.points || []).map((pt) => ({
                      x: Number(pt.x || 0),
                      y: Number(pt.y || 0),
                    })),
                  })),
                  naturalWidth: iaNatW,
                  naturalHeight: iaNatH,
                  targetWidth: resolvedW,
                  targetHeight: resolvedH,
                  horizontalFlip: false,
                  verticalFlip: false,
                };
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
              mediaStyle: buildMediaStyle(shapeStyle),
              maskRect,
              maskPath,
              maskAngle,
              instantAlphaPath,
              bytes: media?.bytes || null,
              mimeType: media?.mimeType || "image/png",
              thumbnailBytes,
              thumbnailMimeType,
              fallbackBytes: thumbnailBytes,
              fallbackMimeType: thumbnailMimeType,
              hyperlinkUrl,
            });
            return;
          }

          // 5021: Chart
          if (type === 5021) {
            const chart = helpers.parseChart(data);
            if (chart) {
              const chartCtx = parseChartContext(data);
              const detailedType = mapChartTypeCode(chartCtx?.chartType);
              const baseChart = detailedType ? { ...chart, type: detailedType } : chart;
              const details = extractChartDetails(un, data, resolvedW, resolvedH, baseChart.type, {
                parsed: chartCtx,
              });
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
                hyperlinkUrl,
              });
            }
            return;
          }

          // 6000: Table
          if (type === 6000) {
            const tableItem = extractTableItem(
              un,
              helpers,
              drawableId,
              data,
              geom,
              pos,
              inheritedOpacity,
              zState.value,
            );
            if (tableItem) {
              if (hyperlinkUrl) tableItem.hyperlinkUrl = hyperlinkUrl;
              zState.value++;
              items.push(tableItem);
            }
            return;
          }

          // 3009: ConnectionLineArchive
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
                hyperlinkUrl,
              });
            }
            return;
          }

          // 2011 / 3004 / 7 / 12: Shape / TextBox / Placeholder
          const storageId = getStorageId(data) ||
            (isSlideNumPh && masterNumPhData ? getStorageId(masterNumPhData) : undefined);
          const defaultParaStyleId = shapeStyle?.paragraphStyle || undefined;

          const richText = extractRichText(un, storageId, {
            slideNumber: slideIdx + 1,
            isPlaceholder: type === 7 || type === 12,
            isSlideNumberPlaceholder: isSlideNumPh,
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
            Boolean(shapeStyle.frame?.frameName) ||
            Boolean(shapeStyle.patternedStroke?.patternName) ||
            shapeStyle.strokeWidth > 0 ||
            Boolean(shapeStyle.headLineEnd) ||
            Boolean(shapeStyle.tailLineEnd);

          const pathInfo = hasVisibleShape
            ? extractPathElements(pathsource, resolvedW, resolvedH)
            : null;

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

          const emittedShape = hasVisibleShape && !isAutoSizedShapeText;
          if (emittedShape) {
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
              hyperlinkUrl,
            });
          }

          if (richText) {
            const { layoutStyle: layoutSt, ...richTextFields } = richText;
            const columns = layoutSt?.columns !== undefined
              ? layoutSt.columns
              : (shapeStyle.columns ?? null);
            const shrinkToFit = layoutSt?.shrinkToFit ?? Boolean(shapeStyle.shrinkToFit);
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
              shrinkToFit,
              columns,
              columnContinuous: Boolean(layoutSt?.continuous),
              boxShapeStyle: isAutoSizedShapeText && hasVisibleShape ? shapeStyle : null,
              shapeFillColor: shapeStyle.fillColor || null,
              shapeFillGradient: shapeStyle.fillGradient || null,
              hyperlinkUrl: emittedShape ? null : hyperlinkUrl,
              ...richTextFields,
            });
          } else if (!emittedShape && hyperlinkUrl && resolvedW > 0 && resolvedH > 0) {
            items.push({
              id: `link-${drawableId}`,
              kind: "link",
              zIndex: zState.value++,
              x: resolvedX,
              y: resolvedY,
              width: resolvedW,
              height: resolvedH,
              angle: pos.angleDeg,
              hyperlinkUrl,
            });
          }
        };

        const rootTransform = { offsetX: 0, offsetY: 0, angleDeg: 0, opacity: 1 };
        const masterDrawableSet = new Set();
        if (masterData) {
          for (const dRef of masterData.drawablesZOrder || masterData.ownedDrawables || []) {
            const dId = refId(dRef);
            if (!dId) continue;
            masterDrawableSet.add(dId);
            if (masterPlaceholderIds.has(dId)) continue;
            await walkDrawable(dId, rootTransform);
          }
        }
        for (const dRef of slideData.drawablesZOrder || slideData.ownedDrawables || []) {
          await walkDrawable(refId(dRef), rootTransform);
        }
        if (slideNumPhId && !walkedDrawableIds.has(slideNumPhId)) {
          await walkDrawable(slideNumPhId, rootTransform);
        } else if (
          !slideNumPhId &&
          masterNumPhId &&
          !walkedDrawableIds.has(masterNumPhId) &&
          (nodeData?.isSlideNumberVisible === true || masterDrawableSet.has(masterNumPhId))
        ) {
          await walkDrawable(masterNumPhId, rootTransform);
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
