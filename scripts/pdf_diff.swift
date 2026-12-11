// scripts/pdf_diff.swift — PDFKit + CoreGraphics によるページ描画・画素比較・リンク/テキスト抽出 CLI

import CoreGraphics
import Foundation
import ImageIO
import PDFKit
import UniformTypeIdentifiers

struct ExtractedLink: Codable {
  let url: String
  let bounds: [Double]?
}

struct PageSideInfo: Codable {
  let text: String
  let explicitLinks: [ExtractedLink]
  let detectedLinks: [String]
  let rawUrlTokens: [String]
  let widthPt: Double
  let heightPt: Double
}

struct PageDiffResult: Codable {
  let pageNumber: Int
  let widthPx: Int
  let heightPx: Int
  let mae: Double
  let rmse: Double
  let diffPixelRatio: Double
  let maxChannelDiff: Int
  let ssim: Double
  let oracleImage: String?
  let actualImage: String?
  let diffImage: String?
  let oracleMissing: Bool
  let actualMissing: Bool
  let oracle: PageSideInfo
  let actual: PageSideInfo
}

struct DiffReportOutput: Codable {
  let oraclePageCount: Int
  let actualPageCount: Int
  let pages: [PageDiffResult]
}

enum PdfDiffError: Error, CustomStringConvertible {
  case invalidArguments
  case failedToOpenPdf(String)
  case failedToCreateContext(String)
  case failedToWritePng(String)

  var description: String {
    switch self {
    case .invalidArguments:
      return "Usage: pdf_diff <oracle.pdf> <actual.pdf> <pages_out_dir> <target_width_px>"
    case .failedToOpenPdf(let path):
      return "Failed to open PDF: \(path)"
    case .failedToCreateContext(let detail):
      return "Failed to create CGContext: \(detail)"
    case .failedToWritePng(let path):
      return "Failed to write PNG: \(path)"
    }
  }
}

func displaySizePt(of page: PDFPage) -> CGSize {
  let box = page.bounds(for: .mediaBox)
  let rot = ((page.rotation % 360) + 360) % 360
  if rot == 90 || rot == 270 {
    return CGSize(width: max(1, abs(box.height)), height: max(1, abs(box.width)))
  }
  return CGSize(width: max(1, abs(box.width)), height: max(1, abs(box.height)))
}

func renderPageToRgba(
  page: PDFPage,
  targetW: Int,
  targetH: Int
) throws -> [UInt8] {
  let bytesPerRow = targetW * 4
  var buffer = [UInt8](repeating: 255, count: bytesPerRow * targetH)
  let colorSpace = CGColorSpaceCreateDeviceRGB()
  let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue

  try buffer.withUnsafeMutableBytes { rawPtr in
    guard let baseAddr = rawPtr.baseAddress,
      let ctx = CGContext(
        data: baseAddr,
        width: targetW,
        height: targetH,
        bitsPerComponent: 8,
        bytesPerRow: bytesPerRow,
        space: colorSpace,
        bitmapInfo: bitmapInfo
      )
    else {
      throw PdfDiffError.failedToCreateContext("\(targetW)x\(targetH)")
    }

    ctx.interpolationQuality = .high
    ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: targetW, height: targetH))

    let pageSize = displaySizePt(of: page)
    let sx = CGFloat(targetW) / pageSize.width
    let sy = CGFloat(targetH) / pageSize.height
    let pageRatio = pageSize.width / pageSize.height
    let targetRatio = CGFloat(targetW) / CGFloat(targetH)

    ctx.saveGState()
    if abs(pageRatio - targetRatio) <= 0.01 {
      ctx.scaleBy(x: sx, y: sy)
    } else {
      let s = min(sx, sy)
      let drawW = pageSize.width * s
      let drawH = pageSize.height * s
      ctx.translateBy(x: (CGFloat(targetW) - drawW) / 2.0, y: (CGFloat(targetH) - drawH) / 2.0)
      ctx.scaleBy(x: s, y: s)
    }
    // PDFPage.draw(with:to:) applies mediaBox origin and page.rotation internally
    page.draw(with: .mediaBox, to: ctx)
    ctx.restoreGState()
  }

  return buffer
}

func writeRgbaPng(buffer: [UInt8], width: Int, height: Int, to url: URL) throws {
  let bytesPerRow = width * 4
  let colorSpace = CGColorSpaceCreateDeviceRGB()
  let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
  let data = Data(buffer)
  guard let provider = CGDataProvider(data: data as CFData),
    let cgImage = CGImage(
      width: width,
      height: height,
      bitsPerComponent: 8,
      bitsPerPixel: 32,
      bytesPerRow: bytesPerRow,
      space: colorSpace,
      bitmapInfo: CGBitmapInfo(rawValue: bitmapInfo),
      provider: provider,
      decode: nil,
      shouldInterpolate: false,
      intent: .defaultIntent
    )
  else {
    throw PdfDiffError.failedToWritePng(url.path)
  }

  guard let dest = CGImageDestinationCreateWithURL(
    url as CFURL,
    UTType.png.identifier as CFString,
    1,
    nil
  ) else {
    throw PdfDiffError.failedToWritePng(url.path)
  }
  CGImageDestinationAddImage(dest, cgImage, nil)
  if !CGImageDestinationFinalize(dest) {
    throw PdfDiffError.failedToWritePng(url.path)
  }
}

func extractSideInfo(page: PDFPage?) -> PageSideInfo {
  guard let page = page else {
    return PageSideInfo(
      text: "",
      explicitLinks: [],
      detectedLinks: [],
      rawUrlTokens: [],
      widthPt: 0,
      heightPt: 0
    )
  }

  let size = displaySizePt(of: page)
  let text = page.string ?? ""

  var explicitLinks: [ExtractedLink] = []
  for ann in page.annotations {
    let url = ann.url ?? (ann.action as? PDFActionURL)?.url
    if let resolved = url?.absoluteString, !resolved.isEmpty {
      let b = ann.bounds
      explicitLinks.append(
        ExtractedLink(
          url: resolved,
          bounds: [
            Double(b.origin.x),
            Double(b.origin.y),
            Double(b.size.width),
            Double(b.size.height),
          ]
        )
      )
    }
  }

  var detectedLinks: [String] = []
  if !text.isEmpty,
    let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
  {
    let nsText = text as NSString
    let matches = detector.matches(
      in: text,
      options: [],
      range: NSRange(location: 0, length: nsText.length)
    )
    for m in matches {
      if let u = m.url, let scheme = u.scheme?.lowercased(), scheme == "http" || scheme == "https" {
        detectedLinks.append(u.absoluteString)
      }
    }
  }

  var rawUrlTokens: [String] = []
  if !text.isEmpty,
    let regex = try? NSRegularExpression(pattern: #"https?://[^\s<>"]+"#, options: [])
  {
    let nsText = text as NSString
    let matches = regex.matches(
      in: text,
      options: [],
      range: NSRange(location: 0, length: nsText.length)
    )
    for m in matches {
      rawUrlTokens.append(nsText.substring(with: m.range))
    }
  }

  return PageSideInfo(
    text: text,
    explicitLinks: explicitLinks,
    detectedLinks: detectedLinks,
    rawUrlTokens: rawUrlTokens,
    widthPt: Double(size.width),
    heightPt: Double(size.height)
  )
}

func computeBlockSsim(
  lum1: [Double],
  lum2: [Double],
  width: Int,
  height: Int
) -> Double {
  let c1 = 6.5025
  let c2 = 58.5225
  let blockSize = 8

  func blockStats(x0: Int, y0: Int, bw: Int, bh: Int) -> Double {
    let n = Double(bw * bh)
    var s1 = 0.0
    var s2 = 0.0
    for y in y0..<(y0 + bh) {
      let row = y * width
      for x in x0..<(x0 + bw) {
        let idx = row + x
        s1 += lum1[idx]
        s2 += lum2[idx]
      }
    }
    let m1 = s1 / n
    let m2 = s2 / n
    var v1 = 0.0
    var v2 = 0.0
    var cov = 0.0
    for y in y0..<(y0 + bh) {
      let row = y * width
      for x in x0..<(x0 + bw) {
        let idx = row + x
        let d1 = lum1[idx] - m1
        let d2 = lum2[idx] - m2
        v1 += d1 * d1
        v2 += d2 * d2
        cov += d1 * d2
      }
    }
    v1 /= n
    v2 /= n
    cov /= n
    let num = (2.0 * m1 * m2 + c1) * (2.0 * cov + c2)
    let den = (m1 * m1 + m2 * m2 + c1) * (v1 + v2 + c2)
    return den > 0 ? num / den : 1.0
  }

  if width < blockSize || height < blockSize {
    return blockStats(x0: 0, y0: 0, bw: width, bh: height)
  }

  var sumSsim = 0.0
  var blockCount = 0
  var y = 0
  while y + blockSize <= height {
    var x = 0
    while x + blockSize <= width {
      sumSsim += blockStats(x0: x, y0: y, bw: blockSize, bh: blockSize)
      blockCount += 1
      x += blockSize
    }
    y += blockSize
  }
  return blockCount > 0 ? sumSsim / Double(blockCount) : 1.0
}

struct PixelComparison {
  let mae: Double
  let rmse: Double
  let diffPixelRatio: Double
  let maxChannelDiff: Int
  let ssim: Double
  let diffRgba: [UInt8]
}

func compareBuffers(
  oracleRgba: [UInt8],
  actualRgba: [UInt8],
  width: Int,
  height: Int
) -> PixelComparison {
  let pixelCount = width * height
  var lum1 = [Double](repeating: 0, count: pixelCount)
  var lum2 = [Double](repeating: 0, count: pixelCount)
  var diffRgba = [UInt8](repeating: 255, count: pixelCount * 4)

  var maeSum = 0.0
  var sqSum = 0.0
  var diffPixels = 0
  var maxChannelDiff = 0
  let threshold = 12

  for i in 0..<pixelCount {
    let base = i * 4
    let r1 = Int(oracleRgba[base])
    let g1 = Int(oracleRgba[base + 1])
    let b1 = Int(oracleRgba[base + 2])
    let r2 = Int(actualRgba[base])
    let g2 = Int(actualRgba[base + 1])
    let b2 = Int(actualRgba[base + 2])

    let y1 = 0.299 * Double(r1) + 0.587 * Double(g1) + 0.114 * Double(b1)
    let y2 = 0.299 * Double(r2) + 0.587 * Double(g2) + 0.114 * Double(b2)
    lum1[i] = y1
    lum2[i] = y2

    let dr = abs(r1 - r2)
    let dg = abs(g1 - g2)
    let db = abs(b1 - b2)
    maeSum += Double(dr + dg + db) / (3.0 * 255.0)
    sqSum += Double(dr * dr + dg * dg + db * db) / (3.0 * 255.0 * 255.0)

    let maxC = max(dr, max(dg, db))
    if maxC > maxChannelDiff {
      maxChannelDiff = maxC
    }

    if maxC > threshold {
      diffPixels += 1
      let t = min(1.0, Double(maxC - threshold) / 243.0)
      diffRgba[base] = 255
      diffRgba[base + 1] = UInt8(max(0, Int((1.0 - t) * 72.0)))
      diffRgba[base + 2] = UInt8(min(255, Int(t * 170.0)))
      diffRgba[base + 3] = 255
    } else {
      let muted = UInt8(min(255, Int(y1 * 0.35 + 165.0)))
      diffRgba[base] = muted
      diffRgba[base + 1] = muted
      diffRgba[base + 2] = muted
      diffRgba[base + 3] = 255
    }
  }

  let denom = Double(max(1, pixelCount))
  let ssim = computeBlockSsim(lum1: lum1, lum2: lum2, width: width, height: height)

  return PixelComparison(
    mae: maeSum / denom,
    rmse: sqrt(sqSum / denom),
    diffPixelRatio: Double(diffPixels) / denom,
    maxChannelDiff: maxChannelDiff,
    ssim: ssim,
    diffRgba: diffRgba
  )
}

func run() throws {
  let args = CommandLine.arguments
  guard args.count == 5, let requestedWidth = Int(args[4]), requestedWidth >= 160 else {
    throw PdfDiffError.invalidArguments
  }

  let oracleUrl = URL(fileURLWithPath: args[1])
  let actualUrl = URL(fileURLWithPath: args[2])
  let outDirUrl = URL(fileURLWithPath: args[3], isDirectory: true)

  guard let oracleDoc = PDFDocument(url: oracleUrl) else {
    throw PdfDiffError.failedToOpenPdf(oracleUrl.path)
  }
  guard let actualDoc = PDFDocument(url: actualUrl) else {
    throw PdfDiffError.failedToOpenPdf(actualUrl.path)
  }

  try FileManager.default.createDirectory(at: outDirUrl, withIntermediateDirectories: true)

  let oracleCount = oracleDoc.pageCount
  let actualCount = actualDoc.pageCount
  let maxPages = max(oracleCount, actualCount)
  var pages: [PageDiffResult] = []

  for idx in 0..<maxPages {
    let pageNum = idx + 1
    let pad = String(format: "%02d", pageNum)
    let oraclePage = idx < oracleCount ? oracleDoc.page(at: idx) : nil
    let actualPage = idx < actualCount ? actualDoc.page(at: idx) : nil

    let refPage = oraclePage ?? actualPage
    let refSize = refPage.map { displaySizePt(of: $0) } ?? CGSize(width: 1920, height: 1080)
    let targetW = max(160, requestedWidth)
    let targetH = max(90, Int((Double(targetW) * Double(refSize.height) / Double(refSize.width)).rounded()))

    var oracleImageName: String? = nil
    var actualImageName: String? = nil
    var diffImageName: String? = nil

    var oracleRgba: [UInt8]? = nil
    var actualRgba: [UInt8]? = nil

    if let oPage = oraclePage {
      let rgba = try renderPageToRgba(page: oPage, targetW: targetW, targetH: targetH)
      let fileName = "p\(pad)_oracle.png"
      try writeRgbaPng(
        buffer: rgba,
        width: targetW,
        height: targetH,
        to: outDirUrl.appendingPathComponent(fileName)
      )
      oracleImageName = fileName
      oracleRgba = rgba
    }

    if let aPage = actualPage {
      let rgba = try renderPageToRgba(page: aPage, targetW: targetW, targetH: targetH)
      let fileName = "p\(pad)_actual.png"
      try writeRgbaPng(
        buffer: rgba,
        width: targetW,
        height: targetH,
        to: outDirUrl.appendingPathComponent(fileName)
      )
      actualImageName = fileName
      actualRgba = rgba
    }

    let oracleInfo = extractSideInfo(page: oraclePage)
    let actualInfo = extractSideInfo(page: actualPage)

    if let oRgba = oracleRgba, let aRgba = actualRgba {
      let cmp = compareBuffers(oracleRgba: oRgba, actualRgba: aRgba, width: targetW, height: targetH)
      let diffName = "p\(pad)_diff.png"
      try writeRgbaPng(
        buffer: cmp.diffRgba,
        width: targetW,
        height: targetH,
        to: outDirUrl.appendingPathComponent(diffName)
      )
      diffImageName = diffName

      pages.append(
        PageDiffResult(
          pageNumber: pageNum,
          widthPx: targetW,
          heightPx: targetH,
          mae: cmp.mae,
          rmse: cmp.rmse,
          diffPixelRatio: cmp.diffPixelRatio,
          maxChannelDiff: cmp.maxChannelDiff,
          ssim: cmp.ssim,
          oracleImage: oracleImageName,
          actualImage: actualImageName,
          diffImage: diffImageName,
          oracleMissing: false,
          actualMissing: false,
          oracle: oracleInfo,
          actual: actualInfo
        )
      )
    } else {
      pages.append(
        PageDiffResult(
          pageNumber: pageNum,
          widthPx: targetW,
          heightPx: targetH,
          mae: 1.0,
          rmse: 1.0,
          diffPixelRatio: 1.0,
          maxChannelDiff: 255,
          ssim: 0.0,
          oracleImage: oracleImageName,
          actualImage: actualImageName,
          diffImage: nil,
          oracleMissing: oraclePage == nil,
          actualMissing: actualPage == nil,
          oracle: oracleInfo,
          actual: actualInfo
        )
      )
    }
  }

  let output = DiffReportOutput(
    oraclePageCount: oracleCount,
    actualPageCount: actualCount,
    pages: pages
  )
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.sortedKeys]
  let jsonData = try encoder.encode(output)
  if let jsonStr = String(data: jsonData, encoding: .utf8) {
    print(jsonStr)
  }
}

do {
  try run()
} catch {
  FileHandle.standardError.write(Data("pdf_diff error: \(error)\n".utf8))
  exit(1)
}
