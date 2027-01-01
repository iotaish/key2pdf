// src/global.d.ts — ブラウザ / 拡張機能 / テストランタイム連携用グローバル型拡張

import type {
  IworkParserGlobal,
  Key2PdfGlobalNamespace,
  ManabaExtGlobalNamespace,
} from "./types.ts";

declare global {
  var ManabaExtIworkParser: IworkParserGlobal | undefined;
  var Key2Pdf: Key2PdfGlobalNamespace | undefined;
  var Key2PdfEngine: typeof import("./index.ts").Key2Pdf | undefined;
  var ManabaExt: ManabaExtGlobalNamespace | undefined;
}
