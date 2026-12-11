// src/pdf_builder.js — 外部依存ゼロのマルチページ JPEG + 選択可能透明テキスト層 PDF 1.4 ビルダー

(() => {
  const root = globalThis.Key2Pdf ?? (globalThis.Key2Pdf = {});

  function writeU16(buf, offset, val) {
    buf[offset] = (val >>> 8) & 0xff;
    buf[offset + 1] = val & 0xff;
  }

  function writeI16(buf, offset, val) {
    writeU16(buf, offset, val < 0 ? val + 0x10000 : val);
  }

  function writeU32(buf, offset, val) {
    buf[offset] = (val >>> 24) & 0xff;
    buf[offset + 1] = (val >>> 16) & 0xff;
    buf[offset + 2] = (val >>> 8) & 0xff;
    buf[offset + 3] = val & 0xff;
  }

  /**
   * 透明テキスト層 (3 Tr) のグリフ境界・選択高さを正しく定義するための最小 TrueType フォントを生成する
   * @returns {Uint8Array}
   */
  function buildMinimalTrueTypeFont() {
    // 1 グリフ (GID 0: [0, -150]..[500, 850]) を持つ最小 SFNT
    const glyf = new Uint8Array(36); // 34 バイト本体 + 4 バイト境界パディング
    const gdv = new DataView(glyf.buffer);
    gdv.setInt16(0, 1, false); // numberOfContours
    gdv.setInt16(2, 0, false); // xMin
    gdv.setInt16(4, -150, false); // yMin
    gdv.setInt16(6, 500, false); // xMax
    gdv.setInt16(8, 850, false); // yMax
    gdv.setUint16(10, 3, false); // endPtsOfContours[0]
    gdv.setUint16(12, 0, false); // instructionLength
    // flags: 4 頂点すべて on-curve (0x01) + 2 バイト符号付き delta
    glyf[14] = 1;
    glyf[15] = 1;
    glyf[16] = 1;
    glyf[17] = 1;
    // dx: 0, 500, 0, -500
    gdv.setInt16(18, 0, false);
    gdv.setInt16(20, 500, false);
    gdv.setInt16(22, 0, false);
    gdv.setInt16(24, -500, false);
    // dy: -150, 0, 1000, 0
    gdv.setInt16(26, -150, false);
    gdv.setInt16(28, 0, false);
    gdv.setInt16(30, 1000, false);
    gdv.setInt16(32, 0, false);

    const loca = new Uint8Array(4);
    writeU16(loca, 0, 0);
    writeU16(loca, 2, 17); // 34 bytes / 2

    const head = new Uint8Array(54);
    writeU32(head, 0, 0x00010000);
    writeU32(head, 4, 0x00010000);
    writeU32(head, 12, 0x5f0f3cf5); // magicNumber
    writeU16(head, 18, 1000); // unitsPerEm
    writeI16(head, 36, 0); // xMin
    writeI16(head, 38, -150); // yMin
    writeI16(head, 40, 500); // xMax
    writeI16(head, 42, 850); // yMax
    writeU16(head, 46, 8); // lowestRecPPEM
    writeI16(head, 48, 2); // fontDirectionHint

    const hhea = new Uint8Array(36);
    writeU32(hhea, 0, 0x00010000);
    writeI16(hhea, 4, 850); // Ascender
    writeI16(hhea, 6, -150); // Descender
    writeU16(hhea, 10, 1000); // advanceWidthMax
    writeI16(hhea, 18, 1); // caretSlopeRise
    writeU16(hhea, 34, 1); // numberOfHMetrics

    const maxp = new Uint8Array(32);
    writeU32(maxp, 0, 0x00010000);
    writeU16(maxp, 4, 1); // numGlyphs
    writeU16(maxp, 6, 4); // maxPoints
    writeU16(maxp, 8, 1); // maxContours
    writeU16(maxp, 16, 1); // maxZones

    const hmtx = new Uint8Array(4);
    writeU16(hmtx, 0, 1000);
    writeI16(hmtx, 2, 0);

    const tables = [
      ["glyf", glyf, 34],
      ["head", head, 54],
      ["hhea", hhea, 36],
      ["hmtx", hmtx, 4],
      ["loca", loca, 4],
      ["maxp", maxp, 32],
    ];
    const numTables = tables.length;
    const headerSize = 12 + numTables * 16;
    const totalBody = tables.reduce((s, [, b]) => s + b.length, 0);
    const out = new Uint8Array(headerSize + totalBody);

    writeU32(out, 0, 0x00010000);
    writeU16(out, 4, numTables);
    writeU16(out, 6, 64); // searchRange
    writeU16(out, 8, 2); // entrySelector
    writeU16(out, 10, numTables * 16 - 64); // rangeShift

    let dirOff = 12;
    let bodyOff = headerSize;
    for (const [tag, padded, rawLen] of tables) {
      let cs = 0;
      for (let i = 0; i < padded.length; i += 4) {
        const w = ((padded[i] << 24) | (padded[i + 1] << 16) | (padded[i + 2] << 8) |
          padded[i + 3]) >>> 0;
        cs = (cs + w) >>> 0;
      }
      for (let k = 0; k < 4; k++) out[dirOff + k] = tag.charCodeAt(k);
      writeU32(out, dirOff + 4, cs);
      writeU32(out, dirOff + 8, bodyOff);
      writeU32(out, dirOff + 12, rawLen);
      out.set(padded, bodyOff);
      dirOff += 16;
      bodyOff += padded.length;
    }
    return out;
  }

  function formatHex4(n) {
    return n.toString(16).toUpperCase().padStart(4, "0");
  }

  function encodeUnicodeHex(ch) {
    const cp = ch.codePointAt(0);
    if (cp == null) return "0020";
    if (cp <= 0xffff) return formatHex4(cp);
    const hi = 0xd800 + ((cp - 0x10000) >> 10);
    const lo = 0xdc00 + ((cp - 0x10000) & 0x3ff);
    return `${formatHex4(hi)}${formatHex4(lo)}`;
  }

  function buildToUnicodeCMap(cidEntries) {
    const lines = [
      "/CIDInit /ProcSet findresource begin",
      "12 dict begin",
      "begincmap",
      "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
      "/CMapName /Adobe-Identity-UCS def",
      "/CMapType 2 def",
      "1 begincodespacerange",
      "<0001> <FFFF>",
      "endcodespacerange",
    ];
    for (let i = 0; i < cidEntries.length; i += 100) {
      const chunk = cidEntries.slice(i, i + 100);
      lines.push(`${chunk.length} beginbfchar`);
      for (const entry of chunk) {
        lines.push(`<${formatHex4(entry.cid)}> <${encodeUnicodeHex(entry.ch)}>`);
      }
      lines.push("endbfchar");
    }
    lines.push("endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end", "");
    return lines.join("\n");
  }

  function buildFontRegistry(pages) {
    const keyToEntry = new Map();
    const entries = [];

    for (const page of pages) {
      for (const line of page.textLines || []) {
        for (const run of line.runs || []) {
          const fs = Math.max(1, Number(run.fontSize) || 20);
          for (const ce of run.chars || []) {
            const cp = ce.ch?.codePointAt(0);
            if (cp == null || cp < 0x20) continue;
            const key = `${run.isMono ? 1 : 0}\0${ce.ch}`;
            if (!keyToEntry.has(key) && entries.length < 65000) {
              const cid = entries.length + 1;
              const unitWidth = Math.max(
                0,
                Math.min(2000, Math.round((Number(ce.width || 0) / fs) * 1000)),
              );
              const entry = { cid, ch: ce.ch, unitWidth };
              keyToEntry.set(key, entry);
              entries.push(entry);
            }
          }
        }
      }
    }
    return { keyToEntry, entries };
  }

  function buildPageTextStream(page, wPt, hPt, keyToEntry) {
    const textLines = page.textLines || [];
    if (textLines.length === 0 || keyToEntry.size === 0) return "";

    const sceneW = page.sceneWidth || page.pixelWidth || wPt;
    const sceneH = page.sceneHeight || page.pixelHeight || hPt;
    const scaleX = wPt / sceneW;
    const scaleY = hPt / sceneH;
    const fmt = (n) => Number(n).toFixed(2).replace(/\.00$/, "");

    const ops = ["BT", "3 Tr"];
    let activeFs = -1;

    for (const line of textLines) {
      const runs = (line.runs || []).filter((r) => r.chars?.length > 0);
      if (runs.length === 0) continue;

      const lineX = (Number(line.x) || 0) * scaleX;
      const lineY = hPt - (Number(line.y) || 0) * scaleY;
      const angleDeg = Number(line.angle) || 0;
      if (Math.abs(angleDeg) > 1e-9) {
        // 回転テキスト: Canvas 側は ctx.rotate(toCanvasRadians(angleDeg)) (= -θ) で
        // 描画されるため、PDF (Y軸上向き) では θ = angleDeg·π/180 として
        // [cosθ sinθ -sinθ cosθ x y] Tm を出力すると両者の回転が厳密に一致する。
        // (x, y) は Canvas 上で回転済みのベースライン左端点の PDF 座標
        const theta = (angleDeg * Math.PI) / 180;
        const cos = Math.cos(theta);
        const sin = Math.sin(theta);
        ops.push(`${fmt(cos)} ${fmt(sin)} ${fmt(-sin)} ${fmt(cos)} ${fmt(lineX)} ${fmt(lineY)} Tm`);
      } else {
        ops.push(`1 0 0 1 ${fmt(lineX)} ${fmt(lineY)} Tm`);
      }

      let pdfCursorX = Number(line.x) || 0;
      let actualCursorX = pdfCursorX;

      for (const run of runs) {
        const fs = Math.max(1, Number(run.fontSize) || 20);
        const pdfFs = fs * scaleY;
        if (Math.abs(pdfFs - activeFs) > 0.01) {
          ops.push(`/F0 ${fmt(pdfFs)} Tf`);
          activeFs = pdfFs;
        }

        const tjParts = [];
        let hexBuf = "";
        const flushHex = () => {
          if (hexBuf) {
            tjParts.push(`<${hexBuf}>`);
            hexBuf = "";
          }
        };

        for (const ce of run.chars) {
          const entry = keyToEntry.get(`${run.isMono ? 1 : 0}\0${ce.ch}`);
          if (!entry) continue;
          hexBuf += formatHex4(entry.cid);

          const advScene = (entry.unitWidth / 1000) * fs;
          const targetX = actualCursorX + (Number(ce.width) || 0);
          const driftThousandths = Math.round(((pdfCursorX + advScene - targetX) / fs) * 1000);

          if (Math.abs(driftThousandths) >= 2) {
            flushHex();
            tjParts.push(String(driftThousandths));
            pdfCursorX += advScene - (driftThousandths / 1000) * fs;
          } else {
            pdfCursorX += advScene;
          }
          actualCursorX = targetX;
        }
        flushHex();
        if (tjParts.length > 0) {
          ops.push(`[${tjParts.join("")}] TJ`);
        }
      }
    }

    ops.push("ET");
    return `${ops.join("\n")}\n`;
  }

  /**
   * 複数ページの JPEG 画像と透明テキスト層を標準 PDF 1.4 ドキュメントに組み立てるクラス
   */
  class PdfBuilder {
    /**
     * @param {Array<{
     *   jpegBytes: Uint8Array,
     *   pixelWidth: number,
     *   pixelHeight: number,
     *   pageWidthPt?: number,
     *   pageHeightPt?: number,
     *   sceneWidth?: number,
     *   sceneHeight?: number,
     *   textLines?: Array<object>
     * }>} pages
     * @returns {Uint8Array}
     */
    static buildFromJpegPages(pages) {
      if (!Array.isArray(pages) || pages.length === 0) {
        throw new Error("PdfBuilder requires at least one page");
      }

      const encoder = new TextEncoder();
      const chunks = [];
      const offsets = [];
      let totalLength = 0;

      const pushBytes = (bytes) => {
        chunks.push(bytes);
        totalLength += bytes.length;
      };
      const pushAscii = (text) => {
        pushBytes(encoder.encode(text));
      };
      const startObj = (objId) => {
        offsets[objId] = totalLength;
        pushAscii(`${objId} 0 obj\n`);
      };

      const { keyToEntry, entries } = buildFontRegistry(pages);
      const hasTextLayer = entries.length > 0;

      pushAscii("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

      // 1: Catalog, 2: Pages
      const objectsPerPage = 3; // Page + Content + Image
      const firstPageId = 3;
      const fontBaseId = firstPageId + pages.length * objectsPerPage;
      const pageObjIds = [];
      for (let i = 0; i < pages.length; i++) {
        pageObjIds.push(firstPageId + i * objectsPerPage);
      }

      startObj(1);
      pushAscii("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

      startObj(2);
      const kids = pageObjIds.map((id) => `${id} 0 R`).join(" ");
      pushAscii(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>\nendobj\n`);

      const fontResource = hasTextLayer ? ` /Font << /F0 ${fontBaseId} 0 R >>` : "";

      for (let i = 0; i < pages.length; i++) {
        const page = pages[i];
        const pageId = pageObjIds[i];
        const contentId = pageId + 1;
        const imageId = pageId + 2;

        const wPtNum = page.pageWidthPt || page.pixelWidth * 0.5;
        const hPtNum = page.pageHeightPt || page.pixelHeight * 0.5;
        const wPt = PdfBuilder.#formatNum(wPtNum);
        const hPt = PdfBuilder.#formatNum(hPtNum);

        startObj(pageId);
        pushAscii(
          `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wPt} ${hPt}] ` +
            `/Resources << /XObject << /Im0 ${imageId} 0 R >>${fontResource} >> ` +
            `/Contents ${contentId} 0 R >>\nendobj\n`,
        );

        const textStream = hasTextLayer
          ? buildPageTextStream(page, wPtNum, hPtNum, keyToEntry)
          : "";
        const contentStream = `q\n${wPt} 0 0 ${hPt} 0 0 cm\n/Im0 Do\nQ\n${textStream}`;
        startObj(contentId);
        pushAscii(
          `<< /Length ${contentStream.length} >>\nstream\n${contentStream}endstream\nendobj\n`,
        );

        startObj(imageId);
        pushAscii(
          `<< /Type /XObject /Subtype /Image /Width ${Math.round(page.pixelWidth)} ` +
            `/Height ${Math.round(page.pixelHeight)} /ColorSpace /DeviceRGB ` +
            `/BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpegBytes.length} >>\nstream\n`,
        );
        pushBytes(page.jpegBytes);
        pushAscii("\nendstream\nendobj\n");
      }

      let nextObjId = fontBaseId;
      if (hasTextLayer) {
        const type0Id = nextObjId++;
        const cidFontId = nextObjId++;
        const descriptorId = nextObjId++;
        const toUnicodeId = nextObjId++;
        const fontFileId = nextObjId++;
        const cidToGidId = nextObjId++;

        const widthsStr = entries.map((e) => e.unitWidth).join(" ");
        const cmapStr = buildToUnicodeCMap(entries);
        const ttfBytes = buildMinimalTrueTypeFont();
        const cidToGidBytes = new Uint8Array((entries.length + 1) * 2);

        startObj(type0Id);
        pushAscii(
          `<< /Type /Font /Subtype /Type0 /BaseFont /Key2PdfHidden /Encoding /Identity-H ` +
            `/DescendantFonts [${cidFontId} 0 R] /ToUnicode ${toUnicodeId} 0 R >>\nendobj\n`,
        );

        startObj(cidFontId);
        pushAscii(
          `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Key2PdfHidden ` +
            `/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ` +
            `/FontDescriptor ${descriptorId} 0 R /CIDToGIDMap ${cidToGidId} 0 R ` +
            `/DW 1000 /W [1 [${widthsStr}]] >>\nendobj\n`,
        );

        startObj(descriptorId);
        pushAscii(
          `<< /Type /FontDescriptor /FontName /Key2PdfHidden /Flags 4 ` +
            `/FontBBox [0 -150 500 850] /ItalicAngle 0 /Ascent 850 /Descent -150 ` +
            `/CapHeight 700 /StemV 80 /FontFile2 ${fontFileId} 0 R >>\nendobj\n`,
        );

        startObj(toUnicodeId);
        pushAscii(`<< /Length ${cmapStr.length} >>\nstream\n${cmapStr}endstream\nendobj\n`);

        startObj(fontFileId);
        pushAscii(
          `<< /Length ${ttfBytes.length} /Length1 ${ttfBytes.length} >>\nstream\n`,
        );
        pushBytes(ttfBytes);
        pushAscii("\nendstream\nendobj\n");

        startObj(cidToGidId);
        pushAscii(`<< /Length ${cidToGidBytes.length} >>\nstream\n`);
        pushBytes(cidToGidBytes);
        pushAscii("\nendstream\nendobj\n");
      }

      const xrefOffset = totalLength;
      const objCount = nextObjId;
      pushAscii(`xref\n0 ${objCount}\n`);
      pushAscii("0000000000 65535 f \n");
      for (let id = 1; id < objCount; id++) {
        const off = String(offsets[id] || 0).padStart(10, "0");
        pushAscii(`${off} 00000 n \n`);
      }
      pushAscii(
        `trailer\n<< /Size ${objCount} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
      );

      const output = new Uint8Array(totalLength);
      let cursor = 0;
      for (const chunk of chunks) {
        output.set(chunk, cursor);
        cursor += chunk.length;
      }
      return output;
    }

    static #formatNum(n) {
      return Number(n).toFixed(2).replace(/\.00$/, "");
    }
  }

  root.PdfBuilder = PdfBuilder;
  if (globalThis.ManabaExt) {
    globalThis.ManabaExt.PdfBuilder = PdfBuilder;
  }
})();
