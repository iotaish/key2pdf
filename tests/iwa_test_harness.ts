// tests/iwa_test_harness.ts — 実 .iwa / .key バイナリ合成・実バンドルロード・PDF 自己検証ハーネス

import { readFile } from "node:fs/promises";
import type {
  IwaData,
  IworkObjectEntry,
  IworkObjectMap,
  IworkParserGlobal,
  IworkRawDecodeResult,
  SceneItem,
} from "../src/types.ts";

// biome-ignore lint/suspicious/noExplicitAny: Dynamic test harness wrapping generated protobuf runtime schemas
type AnyProto = any;

export interface RealIworkRuntime {
  parser: IworkParserGlobal & { __decodeRaw: NonNullable<IworkParserGlobal["__decodeRaw"]> };
  KeynoteArchives: Record<number, AnyProto>;
  TSPArchiveMessages: Record<string, AnyProto>;
  TSCHArchives: Record<string, AnyProto>;
  JSZip: AnyProto;
  deflateRaw: AnyProto;
}

let cachedRuntimePromise: Promise<RealIworkRuntime> | null = null;

/**
 * vendor/iwork_parser_base.js へ scripts/build.ts と同等の __decodeRaw フックおよび
 * テスト用 Protobuf スキーマフックを注入して読み込む
 */
export function loadRealIworkRuntime(): Promise<RealIworkRuntime> {
  if (cachedRuntimePromise) return cachedRuntimePromise;
  cachedRuntimePromise = (async () => {
    const vendorUrl = new URL("../vendor/iwork_parser_base.js", import.meta.url);
    const baseCode = await readFile(vendorUrl, "utf8");
    const marker = "return zs(G7);})();";
    const markerIdx = baseCode.lastIndexOf(marker);
    if (markerIdx < 0) {
      throw new Error("Could not find export marker in vendor/iwork_parser_base.js");
    }

    const rawBridgeHook =
      `G7.__decodeRaw=async(d,e={})=>{let n=await A5(d,e),t=await A7(n.zip,n.limits),a=Yx(t,n.limits);` +
      `return{zip:n.zip,limits:n.limits,objects:a.objects,decodedMessages:a.decodedMessages,skippedFrames:a.skippedFrames,` +
      `helpers:{findDataFile:_5,readZipBytes:m5,detectMime:w5,parseChart:E7,parseTableRows:v5}}};` +
      `G7.__testProto={KeynoteArchives:o7,TSPArchiveMessages:d7,TSCHArchives:c7,JSZip:Gx.default,deflateRaw:Z7};`;

    const patchedCode = baseCode.slice(0, markerIdx) + rawBridgeHook + baseCode.slice(markerIdx);
    const blobUrl = URL.createObjectURL(new Blob([patchedCode], { type: "text/javascript" }));
    try {
      await import(blobUrl);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }

    const parser = globalThis.ManabaExtIworkParser as
      (RealIworkRuntime["parser"] & { __testProto?: Omit<RealIworkRuntime, "parser"> }) | undefined;
    if (!parser?.__decodeRaw || !parser?.__testProto) {
      throw new Error("Failed to initialize real ManabaExtIworkParser test runtime");
    }
    return {
      parser,
      ...parser.__testProto,
    };
  })();
  return cachedRuntimePromise;
}

/**
 * Unsigned LEB128 varint エンコード
 */
export function encodeVarint(value: number): Uint8Array {
  let n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 0) {
    throw new RangeError(`encodeVarint requires non-negative number, got ${value}`);
  }
  const out: number[] = [];
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n & 0x7f);
  return new Uint8Array(out);
}

/**
 * 複数 Uint8Array を連結する
 */
export function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export interface SnappyOptions {
  maxChunkBytes?: number;
  useBackrefs?: boolean;
  chunkType?: number;
}

/**
 * Snappy 生ブロックエンコーダ（リテラル + 4バイト一致時の copy-1 / copy-2 バックリファレンス対応）
 */
export function encodeSnappyBlock(raw: Uint8Array, options: SnappyOptions = {}): Uint8Array {
  const useBackrefs = options.useBackrefs !== false;
  const parts: Uint8Array[] = [encodeVarint(raw.length)];
  const len = raw.length;
  let i = 0;
  let litStart = 0;
  const seen = new Map<number, number>();

  const flushLiterals = (end: number): void => {
    while (litStart < end) {
      const runLen = Math.min(end - litStart, 65536);
      if (runLen <= 60) {
        parts.push(new Uint8Array([(runLen - 1) << 2]));
      } else {
        const lenMinus1 = runLen - 1;
        let byteCount = 1;
        if (lenMinus1 > 0xff) byteCount = 2;
        if (lenMinus1 > 0xffff) byteCount = 3;
        const header = new Uint8Array(1 + byteCount);
        header[0] = (59 + byteCount) << 2;
        for (let b = 0; b < byteCount; b++) {
          header[1 + b] = (lenMinus1 >>> (8 * b)) & 0xff;
        }
        parts.push(header);
      }
      parts.push(raw.subarray(litStart, litStart + runLen));
      litStart += runLen;
    }
  };

  while (i < len) {
    if (useBackrefs && i + 4 <= len) {
      const key = ((raw[i] << 24) | (raw[i + 1] << 16) | (raw[i + 2] << 8) | raw[i + 3]) >>> 0;
      const prev = seen.get(key);
      seen.set(key, i);
      if (prev !== undefined && i - prev > 0 && i - prev <= 65535) {
        let matchLen = 4;
        const maxMatch = Math.min(64, len - i);
        while (matchLen < maxMatch && raw[prev + matchLen] === raw[i + matchLen]) {
          matchLen++;
        }
        flushLiterals(i);
        const dist = i - prev;
        if (matchLen <= 11 && dist < 2048) {
          const tag = 1 | ((matchLen - 4) << 2) | ((dist >>> 3) & 0xe0);
          parts.push(new Uint8Array([tag, dist & 0xff]));
        } else {
          const tag = 2 | ((matchLen - 1) << 2);
          parts.push(new Uint8Array([tag, dist & 0xff, (dist >>> 8) & 0xff]));
        }
        i += matchLen;
        litStart = i;
        continue;
      }
    }
    i++;
  }
  flushLiterals(len);
  return concatBytes(parts);
}

/**
 * 非圧縮バイト列を iWork Snappy フレーム列（1フレーム最大 maxChunkBytes）へ変換する
 */
export function buildSnappyFramedIwa(
  rawStream: Uint8Array,
  options: SnappyOptions = {},
): Uint8Array {
  const maxChunkBytes = options.maxChunkBytes || 65536;
  const chunkType = options.chunkType ?? 0x00;
  const frames: Uint8Array[] = [];
  if (rawStream.length === 0) {
    const emptyBlock = encodeSnappyBlock(new Uint8Array(0), options);
    frames.push(
      new Uint8Array([
        chunkType,
        emptyBlock.length & 0xff,
        (emptyBlock.length >>> 8) & 0xff,
        (emptyBlock.length >>> 16) & 0xff,
      ]),
      emptyBlock,
    );
    return concatBytes(frames);
  }
  for (let off = 0; off < rawStream.length; off += maxChunkBytes) {
    const slice = rawStream.subarray(off, Math.min(rawStream.length, off + maxChunkBytes));
    const compressed = encodeSnappyBlock(slice, options);
    frames.push(
      new Uint8Array([
        chunkType,
        compressed.length & 0xff,
        (compressed.length >>> 8) & 0xff,
        (compressed.length >>> 16) & 0xff,
      ]),
      compressed,
    );
  }
  return concatBytes(frames);
}

export interface IwaMessageSpec {
  type: number;
  data?: IwaData;
  binary?: Uint8Array;
}

export interface IwaObjectSpec {
  id: number | bigint;
  messages: IwaMessageSpec[];
}

/**
 * 1 オブジェクト (identifier + 複数メッセージ) を IWA バイナリレコードへシリアライズする
 */
export function encodeIwaObjectRecord(
  TSPArchiveMessages: Record<string, AnyProto>,
  KeynoteArchives: Record<number, AnyProto>,
  identifier: number | bigint,
  messages: IwaMessageSpec[],
): Uint8Array {
  const payloads: Uint8Array[] = [];
  const messageInfos: Array<{ type: number; version: number[]; length: number }> = [];

  for (const m of messages) {
    let bin: Uint8Array;
    if (m.binary instanceof Uint8Array) {
      bin = m.binary;
    } else {
      const schema = KeynoteArchives[m.type];
      if (!schema) {
        throw new Error(`Unknown KeynoteArchives type: ${m.type}`);
      }
      bin = schema.toBinary(schema.create(m.data || {}));
    }
    payloads.push(bin);
    messageInfos.push({
      type: m.type,
      version: [1],
      length: bin.length,
    });
  }

  const archiveInfo = TSPArchiveMessages.ArchiveInfo.create({
    identifier: BigInt(identifier),
    messageInfos,
  });
  const infoBytes = TSPArchiveMessages.ArchiveInfo.toBinary(archiveInfo);
  return concatBytes([encodeVarint(infoBytes.length), infoBytes, ...payloads]);
}

/**
 * オブジェクトレコード列から .iwa バイト列を構築する
 */
export function buildIwaBytes(
  runtime: RealIworkRuntime,
  objects: IwaObjectSpec[],
  snappyOptions: SnappyOptions = {},
): Uint8Array {
  const rawRecords = objects.map((obj) =>
    encodeIwaObjectRecord(
      runtime.TSPArchiveMessages,
      runtime.KeynoteArchives,
      obj.id,
      obj.messages,
    ),
  );
  return buildSnappyFramedIwa(concatBytes(rawRecords), snappyOptions);
}

export interface KeyContainerSpec {
  iwaFiles?: Record<string, Uint8Array>;
  extraFiles?: Record<string, Uint8Array | string>;
  useIndexZip?: boolean;
  compression?: "STORE" | "DEFLATE";
}

/**
 * .iwa ファイル群および Data/・QuickLook/ 等を本物の .key ZIP コンテナに梱包する
 */
export async function buildKeyContainer(
  runtime: RealIworkRuntime,
  spec: KeyContainerSpec = {},
): Promise<Uint8Array> {
  const { JSZip } = runtime;
  const compression = spec.compression || "DEFLATE";
  const zip = new JSZip();

  const iwaFiles = spec.iwaFiles || {};
  if (spec.useIndexZip) {
    const inner = new JSZip();
    for (const [name, bytes] of Object.entries(iwaFiles)) {
      const cleanName = name.replace(/^Index\//i, "");
      inner.file(cleanName, bytes, { compression });
    }
    const innerBytes = await inner.generateAsync({ type: "uint8array", compression });
    zip.file("Index.zip", innerBytes, { compression });
  } else {
    for (const [name, bytes] of Object.entries(iwaFiles)) {
      const path = /^Index\//i.test(name) ? name : `Index/${name}`;
      zip.file(path, bytes, { compression });
    }
  }

  for (const [path, content] of Object.entries(spec.extraFiles || {})) {
    zip.file(path, content, { compression });
  }

  return await zip.generateAsync({ type: "uint8array", compression });
}

export interface ChartDrawableSpec {
  chartType?: number;
  categories: string[];
  series: Array<{ name?: string; values: number[] }>;
  chartExtra?: IwaData;
  drawableData?: IwaData;
}

/**
 * TSCH.ChartDrawableArchive (type 5021) 用の unknown field #10000 バイナリを組み立てる
 */
export function encodeChartDrawableBinary(
  runtime: RealIworkRuntime,
  spec: ChartDrawableSpec,
): Uint8Array {
  const { KeynoteArchives, TSCHArchives } = runtime;
  const chartMsg = TSCHArchives.ChartArchive.create({
    chartType: spec.chartType ?? 1,
    grid: {
      columnName: spec.categories,
      rowName: spec.series.map((s, idx) => s.name || `Series ${idx + 1}`),
      gridRow: spec.series.map((s) => ({
        value: s.values.map((v) => ({ numericValue: Number(v) })),
      })),
    },
    ...(spec.chartExtra || {}),
  });
  const chartBytes = TSCHArchives.ChartArchive.toBinary(chartMsg);
  const unknownField = concatBytes([
    encodeVarint((10000 << 3) | 2),
    encodeVarint(chartBytes.length),
    chartBytes,
  ]);
  const drawableSchema = KeynoteArchives[5021];
  const baseBytes = drawableSchema.toBinary(drawableSchema.create(spec.drawableData || {}));
  return concatBytes([baseBytes, unknownField]);
}

function encodeSimpleDecimal128(intValue: number): Uint8Array {
  const buf = new Uint8Array(16);
  const neg = intValue < 0;
  let mag = Math.abs(Math.trunc(intValue));
  for (let i = 0; i < 14; i++) {
    buf[i] = mag & 0xff;
    mag = Math.floor(mag / 256);
  }
  const exp = 6176; // 10^0
  buf[14] = ((exp & 0x7f) << 1) | (mag & 0x01);
  buf[15] = ((exp >>> 7) & 0x7f) | (neg ? 0x80 : 0);
  return buf;
}

export type TstCellSpec =
  | { kind: "string"; stringId: number }
  | { kind: "number"; value: number }
  | { kind: "duration"; seconds: number }
  | { kind: "boolean"; value: boolean }
  | { kind: "date"; seconds: number }
  | { kind: "richText"; richTextId: number }
  | null;

/**
 * TST.TileRowInfo (version 5) 用の cellStorageBuffer と cellOffsets を生成する
 */
export function encodeTstTileRowCells(cells: TstCellSpec[]): {
  cellStorageBuffer: Uint8Array;
  cellOffsets: Uint8Array;
} {
  const chunks: Uint8Array[] = [];
  const offsets = new Uint16Array(cells.length);
  let cursor = 0;

  for (let col = 0; col < cells.length; col++) {
    const cell = cells[col];
    if (!cell) {
      offsets[col] = 0xffff;
      continue;
    }
    offsets[col] = cursor;
    let rec: Uint8Array;
    if (cell.kind === "string") {
      rec = new Uint8Array(16);
      const dv = new DataView(rec.buffer);
      rec[0] = 5;
      rec[1] = 3;
      dv.setUint32(8, 8, true);
      dv.setUint32(12, cell.stringId >>> 0, true);
    } else if (cell.kind === "number") {
      rec = new Uint8Array(28);
      const dv = new DataView(rec.buffer);
      rec[0] = 5;
      rec[1] = 2;
      dv.setUint32(8, 1, true);
      rec.set(encodeSimpleDecimal128(cell.value), 12);
    } else if (cell.kind === "duration") {
      rec = new Uint8Array(20);
      const dv = new DataView(rec.buffer);
      rec[0] = 5;
      rec[1] = 7;
      dv.setUint32(8, 2, true);
      dv.setFloat64(12, Number(cell.seconds), true);
    } else if (cell.kind === "boolean") {
      rec = new Uint8Array(20);
      const dv = new DataView(rec.buffer);
      rec[0] = 5;
      rec[1] = 6;
      dv.setUint32(8, 2, true);
      dv.setFloat64(12, cell.value ? 1 : 0, true);
    } else if (cell.kind === "date") {
      rec = new Uint8Array(20);
      const dv = new DataView(rec.buffer);
      rec[0] = 5;
      rec[1] = 5;
      dv.setUint32(8, 2, true);
      dv.setFloat64(12, Number(cell.seconds), true);
    } else if (cell.kind === "richText") {
      rec = new Uint8Array(16);
      const dv = new DataView(rec.buffer);
      rec[0] = 5;
      rec[1] = 9;
      dv.setUint32(8, 8, true);
      dv.setUint32(12, cell.richTextId >>> 0, true);
    } else {
      const unreachable: never = cell;
      throw new Error(`Unsupported cell kind: ${String((unreachable as { kind?: unknown }).kind)}`);
    }
    chunks.push(rec);
    cursor += rec.length;
  }

  return {
    cellStorageBuffer: concatBytes(chunks),
    cellOffsets: new Uint8Array(offsets.buffer, offsets.byteOffset, offsets.byteLength),
  };
}

/**
 * 1x1 の最小有効 PNG バイト列を返す
 */
export function makeMinimalPngBytes(): Uint8Array {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0x00,
    0x00, 0x00, 0x05, 0x00, 0x01, 0xa5, 0xf6, 0x45, 0x40, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
    0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
}

export interface PdfStructureInfo {
  pageCount: number;
  objectCount: number;
  hasTextLayer: boolean;
  tmLines: Array<{ x: number; y: number }>;
  toUnicodeCount: number;
}

/**
 * 生成された PDF 1.4 バイト列の構造整合性を自己検証する
 */
export function verifyPdfStructure(pdfBytes: Uint8Array | undefined): PdfStructureInfo {
  if (!(pdfBytes instanceof Uint8Array) || pdfBytes.length < 32) {
    throw new Error("PDF bytes too short");
  }
  const latin1 = new TextDecoder("latin1").decode(pdfBytes);
  if (!latin1.startsWith("%PDF-1.4\n")) {
    throw new Error("Missing %PDF-1.4 header");
  }
  if (!latin1.endsWith("%%EOF\n")) {
    throw new Error("Missing %%EOF trailer");
  }

  const startXrefMatch = latin1.match(/startxref\n(\d+)\n%%EOF\n$/);
  if (!startXrefMatch) {
    throw new Error("Missing startxref offset");
  }
  const xrefOffset = Number(startXrefMatch[1]);
  if (!latin1.slice(xrefOffset).startsWith("xref\n")) {
    throw new Error(`Invalid startxref offset ${xrefOffset}`);
  }

  const xrefHeaderMatch = latin1.slice(xrefOffset).match(/^xref\n0 (\d+)\n/);
  if (!xrefHeaderMatch) {
    throw new Error("Malformed xref header");
  }
  const objectCount = Number(xrefHeaderMatch[1]);
  const xrefLines = latin1
    .slice(xrefOffset)
    .split("\n")
    .slice(2, 2 + objectCount);
  if (xrefLines.length !== objectCount) {
    throw new Error(`Expected ${objectCount} xref entries, got ${xrefLines.length}`);
  }

  for (let id = 1; id < objectCount; id++) {
    const line = xrefLines[id];
    const m = line.match(/^(\d{10}) 00000 n $/);
    if (!m) {
      throw new Error(`Invalid xref entry at object ${id}: ${line}`);
    }
    const off = Number(m[1]);
    const prefix = `${id} 0 obj\n`;
    if (latin1.slice(off, off + prefix.length) !== prefix) {
      throw new Error(`Object ${id} offset mismatch at ${off}`);
    }
  }

  const pagesCountMatch = latin1.match(/\/Type \/Pages \/Kids \[[^\]]+\] \/Count (\d+)/);
  if (!pagesCountMatch) {
    throw new Error("Missing /Pages /Count dictionary");
  }
  const pageCount = Number(pagesCountMatch[1]);

  const streamRe = /\/Length (\d+)(?:\s+\/Length1 (\d+))?\s*>>\nstream\n/g;
  let streamCount = 0;
  while (true) {
    const sm = streamRe.exec(latin1);
    if (sm === null) break;
    streamCount++;
    const declaredLen = Number(sm[1]);
    const bodyStart = sm.index + sm[0].length;
    const bodyEnd = bodyStart + declaredLen;
    if (bodyEnd > latin1.length) {
      throw new Error(`Stream truncated (declared ${declaredLen})`);
    }
    const afterStream = latin1.slice(bodyEnd, bodyEnd + 16);
    if (!afterStream.startsWith("endstream") && !afterStream.startsWith("\nendstream")) {
      throw new Error(`Stream /Length ${declaredLen} does not align with endstream`);
    }
  }
  if (streamCount < pageCount * 2) {
    throw new Error(`Expected at least ${pageCount * 2} streams, got ${streamCount}`);
  }

  const hasTextLayer = latin1.includes("\n3 Tr\n");
  const tmLines: Array<{ x: number; y: number }> = [];
  const tmRe = /1 0 0 1 (-?[\d.]+) (-?[\d.]+) Tm\n/g;
  while (true) {
    const tm = tmRe.exec(latin1);
    if (tm === null) break;
    tmLines.push({ x: Number(tm[1]), y: Number(tm[2]) });
  }

  const bfCharMatches = [...latin1.matchAll(/^<([0-9A-F]{4})> <([0-9A-F]{4,8})>$/gm)];
  const toUnicodeCount = bfCharMatches.length;
  if (hasTextLayer && toUnicodeCount === 0) {
    throw new Error("Text layer present without /ToUnicode bfchar entries");
  }

  return {
    pageCount,
    objectCount,
    hasTextLayer,
    tmLines,
    toUnicodeCount,
  };
}

export interface SpyOp {
  type: string;
  [key: string]: AnyProto;
}

/**
 * 描画コマンド・フォントメトリクスを記録する SpyCanvas ファクトリ
 */
export function createSpyCanvasClass(options: { fixedCharWidth?: number } = {}): {
  SpyCanvas: new (width: number, height: number) => AnyProto;
  ops: SpyOp[];
} {
  const ops: SpyOp[] = [];
  const fixedCharW = Number(options?.fixedCharWidth);
  const useFixedCharW = Number.isFinite(fixedCharW) && fixedCharW > 0;
  class SpyCanvas {
    width: number;
    height: number;

    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }

    getContext(): AnyProto {
      const ctx: AnyProto = {
        fillStyle: "#000000",
        strokeStyle: "#000000",
        lineWidth: 1,
        lineCap: "butt",
        lineJoin: "miter",
        miterLimit: 10,
        lineDashOffset: 0,
        shadowColor: "transparent",
        shadowBlur: 0,
        font: "16px sans-serif",
        textAlign: "left",
        textBaseline: "top",
        globalAlpha: 1,
        save() {},
        restore() {},
        scale(sx: number, sy: number) {
          ops.push({ type: "scale", sx, sy });
        },
        translate(x: number, y: number) {
          ops.push({ type: "translate", x, y });
        },
        rotate(rad: number) {
          ops.push({ type: "rotate", rad });
        },
        setLineDash(dash: number[]) {
          ops.push({ type: "setLineDash", dash: [...(dash || [])] });
        },
        beginPath() {},
        closePath() {},
        moveTo(x: number, y: number) {
          ops.push({ type: "moveTo", x, y });
        },
        lineTo(x: number, y: number) {
          ops.push({ type: "lineTo", x, y });
        },
        quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
          ops.push({ type: "quadraticCurveTo", cpx, cpy, x, y });
        },
        bezierCurveTo(
          cp1x: number,
          cp1y: number,
          cp2x: number,
          cp2y: number,
          x: number,
          y: number,
        ) {
          ops.push({ type: "bezierCurveTo", cp1x, cp1y, cp2x, cp2y, x, y });
        },
        createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
          const stops: Array<{ offset: number; color: string }> = [];
          const grad = {
            _type: "linear",
            x0,
            y0,
            x1,
            y1,
            stops,
            addColorStop(offset: number, color: string) {
              stops.push({ offset, color });
            },
          };
          ops.push({ type: "createLinearGradient", x0, y0, x1, y1 });
          return grad;
        },
        createRadialGradient(
          x0: number,
          y0: number,
          r0: number,
          x1: number,
          y1: number,
          r1: number,
        ) {
          const stops: Array<{ offset: number; color: string }> = [];
          const grad = {
            _type: "radial",
            x0,
            y0,
            r0,
            x1,
            y1,
            r1,
            stops,
            addColorStop(offset: number, color: string) {
              stops.push({ offset, color });
            },
          };
          ops.push({ type: "createRadialGradient", x0, y0, r0, x1, y1, r1 });
          return grad;
        },
        rect(x: number, y: number, w: number, h: number) {
          ops.push({ type: "rect", x, y, w, h });
        },
        arc(x: number, y: number, r: number, s: number, e: number) {
          ops.push({ type: "arc", x, y, r, s, e });
        },
        ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
          ops.push({ type: "ellipse", x, y, rx, ry, rot, s, e });
        },
        clip() {
          ops.push({ type: "clip" });
        },
        fill() {
          ops.push({ type: "fill", fillStyle: ctx.fillStyle, globalAlpha: ctx.globalAlpha });
        },
        stroke() {
          ops.push({
            type: "stroke",
            strokeStyle: ctx.strokeStyle,
            lineWidth: ctx.lineWidth,
            lineCap: ctx.lineCap,
            lineJoin: ctx.lineJoin,
            miterLimit: ctx.miterLimit,
            lineDashOffset: ctx.lineDashOffset,
            shadowColor: ctx.shadowColor,
            shadowBlur: ctx.shadowBlur,
            globalAlpha: ctx.globalAlpha,
          });
        },
        fillRect(x: number, y: number, w: number, h: number) {
          ops.push({
            type: "fillRect",
            x,
            y,
            w,
            h,
            fillStyle: ctx.fillStyle,
            globalAlpha: ctx.globalAlpha,
          });
        },
        strokeRect(x: number, y: number, w: number, h: number) {
          ops.push({
            type: "strokeRect",
            x,
            y,
            w,
            h,
            strokeStyle: ctx.strokeStyle,
            lineWidth: ctx.lineWidth,
            lineCap: ctx.lineCap,
            lineJoin: ctx.lineJoin,
            shadowColor: ctx.shadowColor,
            shadowBlur: ctx.shadowBlur,
            globalAlpha: ctx.globalAlpha,
          });
        },
        drawImage(_img: unknown, x: number, y: number, w: number, h: number) {
          ops.push({
            type: "drawImage",
            x,
            y,
            w,
            h,
            shadowColor: ctx.shadowColor,
            shadowBlur: ctx.shadowBlur,
            globalAlpha: ctx.globalAlpha,
          });
        },
        fillText(text: string, x: number, y: number) {
          ops.push({
            type: "fillText",
            text,
            x,
            y,
            textBaseline: ctx.textBaseline,
            fillStyle: ctx.fillStyle,
            font: ctx.font,
            shadowColor: ctx.shadowColor,
            shadowBlur: ctx.shadowBlur,
            globalAlpha: ctx.globalAlpha,
          });
        },
        strokeText(text: string, x: number, y: number) {
          ops.push({
            type: "strokeText",
            text,
            x,
            y,
            textBaseline: ctx.textBaseline,
            strokeStyle: ctx.strokeStyle,
            lineWidth: ctx.lineWidth,
            font: ctx.font,
            globalAlpha: ctx.globalAlpha,
          });
        },
        measureText(text: string) {
          const fsMatch = String(ctx.font || "").match(/(\d+(?:\.\d+)?)px/);
          const fs = fsMatch ? Number(fsMatch[1]) : 16;
          const isTop = ctx.textBaseline === "top";
          return {
            width: useFixedCharW
              ? String(text).length * fixedCharW
              : Array.from(String(text)).length * Math.max(8, fs * 0.5),
            fontBoundingBoxAscent: isTop ? 2 : fs * 0.85,
            fontBoundingBoxDescent: isTop ? fs : fs * 0.15,
          };
        },
      };
      return ctx;
    }

    convertToBlob(): Promise<Blob> {
      const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
      return Promise.resolve(new Blob([fakeJpeg], { type: "image/jpeg" }));
    }
  }
  return { SpyCanvas, ops };
}

export type SceneItemByKind<K extends SceneItem["kind"]> = Extract<SceneItem, { kind: K }>;

/**
 * シーン項目配列から指定 kind（および任意条件）に一致する要素を取得し、見つからなければ例外を送出する
 */
export function requireItem<K extends SceneItem["kind"]>(
  items: SceneItem[],
  kind: K,
  predicate?: (item: SceneItemByKind<K>) => boolean,
): SceneItemByKind<K> {
  const found = items.find(
    (it): it is SceneItemByKind<K> =>
      it.kind === kind && (!predicate || predicate(it as SceneItemByKind<K>)),
  );
  if (!found) {
    throw new Error(`Expected scene item of kind "${kind}"`);
  }
  return found;
}

/**
 * null / undefined でないことを検証して値を返すテストヘルパー
 */
export function requireValue<T>(value: T | null | undefined, label = "value"): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

/**
 * モック IWA オブジェクトマップを構築するテストヘルパー
 */
export function createMockObjects(entries: Array<[string, IworkObjectEntry]>): IworkObjectMap {
  return new Map<string, IworkObjectEntry>(entries);
}

/**
 * テスト用 ManabaExtIworkParser モックを構築する
 */
export function createMockParser(
  objects: IworkObjectMap,
  overrides: Partial<Omit<IworkRawDecodeResult, "objects">> = {},
): IworkParserGlobal {
  return {
    __decodeRaw: () =>
      Promise.resolve({
        zip: overrides.zip ?? { files: {}, file: () => null },
        limits: overrides.limits ?? {},
        objects,
        decodedMessages: overrides.decodedMessages ?? objects.size,
        skippedFrames: overrides.skippedFrames ?? 0,
        helpers: overrides.helpers ?? {
          findDataFile: () => null,
          readZipBytes: () => Promise.resolve(new Uint8Array()),
          detectMime: () => "application/octet-stream",
          parseChart: () => null,
          parseTableRows: () => [],
        },
      }),
  };
}
