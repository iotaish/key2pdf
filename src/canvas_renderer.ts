// src/canvas_renderer.ts — リッチ Keynote シーンの統合 2D Canvas レンダリングと JPEG→PDF 出力

import { PdfBuilder } from "./pdf_builder.ts";
import {
  applyCanvasShadow,
  buildCanvasFillStyle,
  clearCanvasShadow,
  drawBitmapWithTechnique,
  drawBoxReflection,
  drawBoxShadowUnderlay,
  drawFrameBorder,
  strokeCurrentPath,
  strokeRectWithStyle,
  withBoxFrame,
} from "./renderer/box_context.ts";
import { drawChartItem } from "./renderer/chart_renderer.ts";
import {
  applyMaskClip,
  drawConnectionItem,
  drawShapeItem,
  sampleShapePolylines,
  traceShapePath,
} from "./renderer/shape_renderer.ts";
import { drawTableItem } from "./renderer/table_renderer.ts";
import { drawRichTextItem } from "./renderer/text_layout.ts";
import { toArrayBufferBytes, toCanvasRadians } from "./shared/geometry.ts";
import type {
  BoxLinkInput,
  Canvas2DContextLike,
  CanvasLike,
  ExtractedDocument,
  ImageBitmapLike,
  IwaData,
  PdfPageInput,
  RenderResult,
  SlideScene,
  TextLineEntry,
} from "./types.ts";
import { ZipReader } from "./zip_reader.ts";

const DEFAULT_MAX_RENDER_WIDTH = 1920;
const DEFAULT_JPEG_QUALITY = 0.92;

export interface RenderDocumentOptions {
  keyBytes?: Uint8Array;
  maxRenderWidth?: number;
  jpegQuality?: number;
}

export class CanvasRenderer {
  /**
   * 抽出済みシーン群をマルチページ PDF バイト列へ描画する
   */
  static async renderDocumentToPdf(
    doc: ExtractedDocument,
    options: RenderDocumentOptions = {},
  ): Promise<RenderResult> {
    const scenes = doc?.scenes || [];
    if (scenes.length === 0) {
      return { ok: false, reason: "no_slides_decoded" };
    }

    let zipReader: ZipReader | null = null;
    if (options.keyBytes) {
      try {
        zipReader = new ZipReader(options.keyBytes);
      } catch {
        zipReader = null;
      }
    }

    const maxRenderWidth = options.maxRenderWidth || DEFAULT_MAX_RENDER_WIDTH;
    const jpegQuality = options.jpegQuality || DEFAULT_JPEG_QUALITY;
    const pages: PdfPageInput[] = [];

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
    scene: SlideScene,
    sceneW: number,
    sceneH: number,
    scale: number,
    pixelWidth: number,
    pixelHeight: number,
    zipReader: ZipReader | null,
    jpegQuality: number,
  ): Promise<{ ok: true; page: PdfPageInput } | { ok: false; reason: string }> {
    const candidates: Array<() => { canvas: CanvasLike; ctx: Canvas2DContextLike | null }> = [];
    if (typeof OffscreenCanvas === "function") {
      candidates.push(() => {
        const canvas = new OffscreenCanvas(pixelWidth, pixelHeight);
        return { canvas: canvas as unknown as CanvasLike, ctx: canvas.getContext("2d") };
      });
    }
    if (typeof document !== "undefined") {
      candidates.push(() => {
        const canvas = document.createElement("canvas");
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
        return { canvas: canvas as unknown as CanvasLike, ctx: canvas.getContext("2d") };
      });
    }
    if (candidates.length === 0) {
      return { ok: false, reason: "canvas_unavailable" };
    }

    let lastErr: unknown = null;
    for (const makeCanvas of candidates) {
      try {
        const { canvas, ctx } = makeCanvas();
        if (!canvas || !ctx) continue;

        ctx.save();
        ctx.scale(scale, scale);
        const { textLines, boxLinks } = await CanvasRenderer.#drawScene(
          ctx,
          scene,
          sceneW,
          sceneH,
          zipReader,
        );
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
            boxLinks,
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

  static async #drawScene(
    ctx: Canvas2DContextLike,
    scene: SlideScene,
    sceneW: number,
    sceneH: number,
    zipReader: ZipReader | null,
  ): Promise<{ textLines: TextLineEntry[]; boxLinks: BoxLinkInput[] }> {
    const bgStyle = buildCanvasFillStyle(ctx, scene.background, 0, 0, sceneW, sceneH);
    ctx.fillStyle = bgStyle || "#ffffff";
    ctx.fillRect(0, 0, sceneW, sceneH);

    if (scene.background?.fillImage?.bytes?.length) {
      try {
        const bgBlob = new Blob([toArrayBufferBytes(scene.background.fillImage.bytes)], {
          type: scene.background.fillImage.mimeType || "image/png",
        });
        const bgBitmap = await CanvasRenderer.#decodeImageBitmap(bgBlob);
        try {
          drawBitmapWithTechnique(ctx, bgBitmap, scene.background.fillImage, 0, 0, sceneW, sceneH);
        } finally {
          bgBitmap.close?.();
        }
      } catch {
        // 背景画像デコード失敗時も単色背景を維持して継続
      }
    }

    const textLines: TextLineEntry[] = [];
    const boxLinks: BoxLinkInput[] = [];
    const charCache = new Map<string, number>();
    const items = [...(scene.items || [])].sort(
      (a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0),
    ) as IwaData[];
    for (const item of items) {
      try {
        if (item.kind === "image") {
          await CanvasRenderer.#drawImage(ctx, item, zipReader);
        } else if (item.kind === "chart") {
          drawChartItem(ctx, item);
        } else if (item.kind === "table") {
          drawTableItem(ctx, item, textLines, charCache);
        } else if (item.kind === "connection") {
          drawConnectionItem(ctx, item);
        } else if (item.kind === "shape") {
          const fillImg = item.shapeStyle?.fillImage;
          if (fillImg?.bytes?.length) {
            const blob = new Blob([toArrayBufferBytes(fillImg.bytes)], {
              type: fillImg.mimeType || "image/png",
            });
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
        if (typeof item.hyperlinkUrl === "string" && item.hyperlinkUrl.trim()) {
          const lx =
            item.kind === "text" && Number.isFinite(item.resolvedX)
              ? Number(item.resolvedX)
              : Number(item.x) || 0;
          const ly =
            item.kind === "text" && Number.isFinite(item.resolvedY)
              ? Number(item.resolvedY)
              : Number(item.y) || 0;
          const lw = Math.abs(Number(item.width) || 0);
          const lh = Math.abs(Number(item.height) || 0);
          if (lw > 0 && lh > 0) {
            boxLinks.push({
              x: lx,
              y: ly,
              width: lw,
              height: lh,
              angle: Number(item.angle) || 0,
              url: item.hyperlinkUrl.trim(),
            });
          }
        }
      } catch {
        // 個別要素のエラーでページ全体の描画を中断しない
      }
    }
    return { textLines, boxLinks };
  }

  static async #drawImage(
    ctx: Canvas2DContextLike,
    obj: IwaData,
    zipReader: ZipReader | null,
  ): Promise<void> {
    const resolved = await CanvasRenderer.#resolveImageBytes(obj, zipReader);
    const x = Number(obj.x) || 0;
    const y = Number(obj.y) || 0;
    const w = Math.abs(Number(obj.width) || 0);
    const h = Math.abs(Number(obj.height) || 0);
    if (w <= 0 || h <= 0 || !resolved) return;

    const blob = new Blob([toArrayBufferBytes(resolved.bytes)], { type: resolved.mimeType });
    const bitmap = await CanvasRenderer.#decodeImageBitmap(blob);
    try {
      const ms = obj.mediaStyle || null;
      withBoxFrame(
        ctx,
        {
          x,
          y,
          width: w,
          height: h,
          angle: obj.angle,
          ownOpacity: obj.opacity,
          inheritedOpacity: obj.inheritedOpacity,
        },
        () => {
          drawBoxShadowUnderlay(ctx, ms?.shadow, x, y, w, h);
          if (ms?.shadow) applyCanvasShadow(ctx, ms.shadow);
          if (obj.maskPath || obj.maskRect || obj.instantAlphaPath) {
            ctx.save();
            if (obj.maskPath || obj.maskRect) {
              applyMaskClip(ctx, obj, x, y, w, h);
            }
            if (obj.instantAlphaPath) {
              traceShapePath(ctx, obj.instantAlphaPath, x, y, w, h);
              ctx.clip();
            }
            ctx.drawImage(bitmap, x, y, w, h);
            if (ms?.shadow) clearCanvasShadow(ctx);
            ctx.restore();
          } else {
            ctx.drawImage(bitmap, x, y, w, h);
            if (ms?.shadow) clearCanvasShadow(ctx);
          }

          if (ms && ((Number(ms.strokeWidth) > 0 && ms.strokeColor) || ms.frame?.frameName)) {
            if (obj.maskPath || obj.maskRect) {
              const mx = x + (obj.maskRect?.x || 0);
              const my = y + (obj.maskRect?.y || 0);
              const mw = obj.maskRect?.width || w;
              const mh = obj.maskRect?.height || h;
              const maskAngle = Number(obj.maskAngle) || 0;
              const mcx = mx + mw / 2;
              const mcy = my + mh / 2;
              ctx.save();
              if (maskAngle) {
                ctx.translate(mcx, mcy);
                ctx.rotate(toCanvasRadians(maskAngle));
                ctx.translate(-mcx, -mcy);
              }
              const traceMaskPath = obj.maskPath
                ? () => traceShapePath(ctx, obj.maskPath, mx, my, mw, mh)
                : null;
              if (ms.frame?.frameName) {
                drawFrameBorder(
                  ctx,
                  mx,
                  my,
                  mw,
                  mh,
                  ms.frame,
                  ms.strokeColor,
                  ms.strokeWidth,
                  traceMaskPath,
                );
              } else {
                if (traceMaskPath) {
                  traceMaskPath();
                } else {
                  ctx.beginPath();
                  ctx.rect(mx, my, mw, mh);
                }
                strokeCurrentPath(ctx, ms, () =>
                  obj.maskPath
                    ? sampleShapePolylines(obj.maskPath, mx, my, mw, mh)
                    : [
                        [
                          { x: mx, y: my },
                          { x: mx + mw, y: my },
                          { x: mx + mw, y: my + mh },
                          { x: mx, y: my + mh },
                          { x: mx, y: my },
                        ],
                      ],
                );
              }
              ctx.restore();
            } else {
              strokeRectWithStyle(ctx, x, y, w, h, ms);
            }
          }

          if (ms?.reflection && Number(ms.reflection.opacity) > 0) {
            drawBoxReflection(ctx, ms.reflection, x, y, w, h, () => {
              ctx.drawImage(bitmap, x, y, w, h);
            });
          }
        },
      );
    } finally {
      bitmap.close?.();
    }
  }

  static async #resolveImageBytes(
    obj: IwaData | null | undefined,
    zipReader: ZipReader | null,
  ): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
    const bytes = obj?.bytes;
    const isPdfBytes =
      bytes instanceof Uint8Array &&
      bytes.length >= 5 &&
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46;
    if (bytes instanceof Uint8Array && bytes.length > 0 && !isPdfBytes) {
      return { bytes, mimeType: obj?.mimeType || "image/png" };
    }
    const thumbBytes = obj?.thumbnailBytes || obj?.fallbackBytes;
    const thumbIsPdf =
      thumbBytes instanceof Uint8Array &&
      thumbBytes.length >= 5 &&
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
    if (zipReader) {
      const entries = zipReader.listEntries();
      const pdfEntry = entries.find(
        (e) => /\.pdf$/i.test(e.name) && e.uncompressedSize === bytes.length,
      );
      const match = pdfEntry?.name?.match(/pasted-image-(\d+)\.pdf$/i);
      if (match?.[1]) {
        const idNum = Number(match[1]);
        for (const cand of [
          `Data/pasted-image-small-${idNum + 1}.png`,
          `Data/pasted-image-small-${idNum}.png`,
        ]) {
          const pngBytes = await zipReader.readEntry(cand);
          if (pngBytes?.length) return { bytes: pngBytes, mimeType: "image/png" };
        }
      }
    }
    const jpeg = await CanvasRenderer.#extractDctJpegFromPdf(bytes);
    if (jpeg) return { bytes: jpeg, mimeType: "image/jpeg" };
    return null;
  }

  static async #extractDctJpegFromPdf(pdfBytes: Uint8Array): Promise<Uint8Array | null> {
    if (!(pdfBytes instanceof Uint8Array) || pdfBytes.length < 16) return null;
    const text = new TextDecoder("latin1").decode(pdfBytes);
    const isJpeg = (b: Uint8Array): boolean =>
      b instanceof Uint8Array && b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    let idx = 0;
    while (true) {
      idx = text.indexOf("/DCTDecode", idx);
      if (idx === -1) break;
      const streamIdx = text.indexOf("stream", idx + 10);
      if (
        streamIdx === -1 ||
        streamIdx - idx > 4096 ||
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
        for (const mode of ["deflate", "deflate-raw"] as const) {
          try {
            const stream = new Blob([toArrayBufferBytes(raw)])
              .stream()
              .pipeThrough(new DecompressionStream(mode));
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

  static async #decodeImageBitmap(blob: Blob): Promise<ImageBitmapLike> {
    if (typeof createImageBitmap === "function") {
      return await createImageBitmap(blob);
    }
    if (typeof document !== "undefined") {
      const url = URL.createObjectURL(blob);
      try {
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = (ev) => reject(ev);
          img.src = url;
        });
        return img;
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    throw new Error("Image decoding unavailable");
  }

  static async #encodeJpeg(canvas: CanvasLike, quality: number): Promise<Uint8Array> {
    if (typeof canvas.convertToBlob === "function") {
      const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
      return new Uint8Array(await blob.arrayBuffer());
    }
    if (typeof canvas.toBlob === "function") {
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob?.(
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
