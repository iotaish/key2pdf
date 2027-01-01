// src/browser.ts — ブラウザ <script> / 拡張機能向け IIFE バンドルエントリポイント

import {
  CanvasRenderer,
  convert,
  Key2Pdf,
  PdfBuilder,
  RichKeynoteExtractor,
  ZipReader,
} from "./index.ts";
import type { Key2PdfGlobalNamespace } from "./types.ts";

const root: Key2PdfGlobalNamespace = globalThis.Key2Pdf ?? {};
globalThis.Key2Pdf = root;
root.ZipReader = ZipReader;
root.PdfBuilder = PdfBuilder;
root.RichKeynoteExtractor = RichKeynoteExtractor;
root.CanvasRenderer = CanvasRenderer;
root.Key2Pdf = Key2Pdf;
root.convert = convert;
globalThis.Key2PdfEngine = Key2Pdf;

if (globalThis.ManabaExt) {
  globalThis.ManabaExt.ZipReader = ZipReader;
  globalThis.ManabaExt.PdfBuilder = PdfBuilder;
}
