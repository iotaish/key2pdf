// src/index.ts — Key2Pdf 公開 ESM エントリポイント（副作用なし）

import { CanvasRenderer } from "./canvas_renderer.ts";
import { PdfBuilder } from "./pdf_builder.ts";
import { RichKeynoteExtractor } from "./rich_keynote_extractor.ts";
import type { RenderOptions, RenderResult } from "./types.ts";
import { ZipReader } from "./zip_reader.ts";

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const;

function isValidPdfBytes(bytes: Uint8Array | null | undefined): bytes is Uint8Array {
  if (!(bytes instanceof Uint8Array) || bytes.length < PDF_MAGIC.length) {
    return false;
  }
  return PDF_MAGIC.every((b, idx) => bytes[idx] === b);
}

/**
 * Apple Keynote (.key / .iwa) をマルチページ PDF へ変換する公開ファサードクラス
 */
export class Key2Pdf {
  /**
   * .key バイト列をブラウザ内で直接レンダリングしマルチページ PDF を返す
   */
  static async renderKeyToPdf(
    keyBytes: Uint8Array,
    options: RenderOptions = {},
  ): Promise<RenderResult> {
    if (!(keyBytes instanceof Uint8Array) || keyBytes.length === 0) {
      return { ok: false, reason: "empty_input" };
    }

    if (options.extractEmbeddedPreview) {
      const embedded = await Key2Pdf.tryExtractEmbeddedPreview(keyBytes);
      if (embedded.ok) return embedded;
    }

    let doc: Awaited<ReturnType<typeof RichKeynoteExtractor.extractDocument>>;
    try {
      doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    } catch (err) {
      return {
        ok: false,
        reason: `iwork_parse_failed:${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const rendered = await CanvasRenderer.renderDocumentToPdf(doc, {
      keyBytes,
      maxRenderWidth: options.maxRenderWidth,
      jpegQuality: options.jpegQuality,
    });
    if (!rendered.ok) return rendered;
    return {
      ...rendered,
      source: "key2pdf-renderer",
    };
  }

  /**
   * .key 内の同梱 QuickLook/Preview.pdf を抽出する（存在しない場合は ok: false）
   */
  static async tryExtractEmbeddedPreview(keyBytes: Uint8Array): Promise<RenderResult> {
    let reader: ZipReader;
    try {
      reader = new ZipReader(keyBytes);
    } catch {
      return { ok: false, reason: "invalid_key_archive" };
    }

    for (const cand of ["QuickLook/Preview.pdf", "Preview.pdf"]) {
      const bytes = await reader.readEntry(cand);
      if (isValidPdfBytes(bytes)) {
        return { ok: true, pdfBytes: bytes, source: "embedded-preview" };
      }
    }
    const suffix = reader.listEntries().find((e) => /(?:^|\/)preview\.pdf$/i.test(e.name));
    if (suffix) {
      const bytes = await reader.extractEntry(suffix);
      if (isValidPdfBytes(bytes)) {
        return { ok: true, pdfBytes: bytes, source: "embedded-preview" };
      }
    }
    return { ok: false, reason: "embedded_preview_not_found" };
  }
}

export const convert = Key2Pdf.renderKeyToPdf;
export { CanvasRenderer, PdfBuilder, RichKeynoteExtractor, ZipReader };
export type * from "./types.ts";
