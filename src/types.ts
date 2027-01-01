// src/types.ts — key2pdf 共通ドメイン型・中間シーン型・公開 API 型定義

// ── Public API & Container Types ─────────────────────────────────────────────

export interface RenderOptions {
  maxRenderWidth?: number;
  jpegQuality?: number;
  extractEmbeddedPreview?: boolean;
}

export interface RenderResult {
  ok: boolean;
  pdfBytes?: Uint8Array;
  pageCount?: number;
  source?: string;
  reason?: string;
}

export interface ZipEntryInfo {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

// ── Raw iWork / Protobuf Boundary Types ──────────────────────────────────────

// biome-ignore lint/suspicious/noExplicitAny: Dynamic decoded Protobuf message bag covering 629 iWork archive types
export type IwaData = Record<string, any>;

export interface IwaRef {
  identifier?: string | number | bigint;
}

export interface IworkMessage {
  info?: { type?: number };
  data?: IwaData;
}

export interface IworkObjectEntry {
  id?: string;
  messages?: IworkMessage[];
}

export type IworkObjectMap = Map<string, IworkObjectEntry>;

export interface IworkZipLike {
  files: Record<string, unknown>;
  file?(name: string): unknown;
}

export interface IworkParserHelpers {
  findDataFile(dataFiles: string[], mediaId: string): string | null | undefined;
  readZipBytes(fileObj: unknown, mediaPath: string, limits: unknown): Promise<Uint8Array>;
  detectMime(mediaPath: string): string;
  parseChart(data: IwaData): ChartData | null;
  parseTableRows(
    un: IworkObjectMap,
    modelData: IwaData,
    tableInfo: IwaData,
  ): Array<Array<string | TableCell | null>>;
}

export interface IworkRawDecodeResult {
  zip: IworkZipLike;
  limits: unknown;
  objects: IworkObjectMap;
  decodedMessages: number;
  skippedFrames: number;
  helpers: IworkParserHelpers;
}

export interface IworkParserGlobal {
  __decodeRaw?(
    buffer: ArrayBufferLike,
    options?: Record<string, unknown>,
  ): Promise<IworkRawDecodeResult>;
}

// ── Geometry & Layout Primitives ─────────────────────────────────────────────

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Padding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface PathBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface ParentTransform {
  offsetX: number;
  offsetY: number;
  width?: number;
  height?: number;
  angleDeg: number;
  opacity?: number;
  hyperlinkUrl?: string | null;
}

export interface ItemBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
}

export interface BoxFrameOptions {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  angle?: number;
  ownOpacity?: number;
  inheritedOpacity?: number;
  flipX?: boolean;
  flipY?: boolean;
  clipRect?: Rect | null;
  pivotX?: number;
  pivotY?: number;
}

export interface LineTransform {
  angleDeg: number;
  cx: number;
  cy: number;
}

export interface BoxFrameResult {
  opacity: number;
  angleDeg: number;
  cx: number;
  cy: number;
  lineTransform: LineTransform | null;
}

// ── Style & Paint Types ──────────────────────────────────────────────────────

export interface RgbColor {
  r?: number;
  g?: number;
  b?: number;
  a?: number;
}

export interface GradientStop {
  fraction: number;
  color: string;
}

export interface GradientFill {
  type?: number | string;
  angle?: number;
  startPoint?: Point | null;
  endPoint?: Point | null;
  start?: Point | null;
  end?: Point | null;
  baseNaturalSize?: { width: number; height: number } | null;
  scale?: number;
  stops: GradientStop[];
  isAdvanced?: boolean;
  opacity?: number;
}

export interface ImageFill {
  mediaId?: string;
  technique?: number;
  scale?: number;
  opacity?: number;
  tintColor?: string | null;
  tint?: string | null;
  bytes?: Uint8Array | null;
  mimeType?: string;
  _bitmap?: ImageBitmapLike;
}

export interface FillStyle {
  fillColor?: string | null;
  fillGradient?: GradientFill | null;
  fillImage?: ImageFill | null;
}

export interface ShadowStyle {
  type?: "drop" | "contact" | "curved" | string;
  color: string;
  offsetX?: number;
  offsetY?: number;
  radius: number;
  opacity?: number;
  angle?: number;
  offset?: number;
  height?: number;
  contactHeight?: number;
  contactOffset?: number;
  perspective?: number;
  curve?: number;
}

export interface ReflectionStyle {
  opacity: number;
  transparency?: number;
  fadeAcceleration?: number;
}

export interface SmartStroke {
  strokeName?: string | null;
  randomSeed?: number | null;
  patternOffsetDistance?: number | null;
  parameterValues?: Record<string, number | string | boolean> | number[] | null;
}

export interface StrokePattern {
  type?: number;
  pattern?: number[] | null;
  phase?: number;
  count?: number;
  style?: number;
}

export interface StrokeFrame {
  frameName?: string | null;
  assetScale?: number;
  frameWidth?: number;
  adornmentSize?: number;
  frameColor?: string | null;
}

export interface PatternedStroke {
  patternName?: string | null;
  count?: number;
  scale?: number;
}

export interface LineEndStyle {
  elements?: PathElement[];
  endPoint?: Point | null;
  isFilled?: boolean;
  lineJoin?: number;
  path?: PathInfo | null;
  identifier?: string | null;
  width?: number;
  length?: number;
}

export interface StrokeStyle {
  strokeColor?: string | null;
  strokeWidth?: number;
  strokeCap?: CanvasLineCap | string | null;
  strokeJoin?: CanvasLineJoin | string | null;
  miterLimit?: number | null;
  dashPattern?: number[] | null;
  dashOffset?: number | null;
  strokePattern?: StrokePattern | null;
  smartStroke?: SmartStroke | null;
  patternedStroke?: PatternedStroke | null;
  frame?: StrokeFrame | null;
  headLineEnd?: LineEndStyle | null;
  tailLineEnd?: LineEndStyle | null;
  shadow?: ShadowStyle | null;
  reflection?: ReflectionStyle | null;
}

export interface ColumnLayout {
  mode?: "equal" | "nonEqual";
  count?: number;
  equalWidth?: boolean;
  widths?: number[];
  gaps?: number[];
  spacing?: number;
  gap?: number;
  first?: number;
  following?: Array<{ gap: number; width: number }>;
}

export interface ShapeStyle extends FillStyle, StrokeStyle {
  opacity?: number;
  verticalAlign?: "top" | "middle" | "bottom" | null;
  padding?: Padding | null;
  paragraphStyle?: string | null;
  shrinkToFit?: boolean | null;
  columns?: ColumnLayout | null;
}

export interface MediaStyle extends StrokeStyle {
  strokeColor?: string | null;
  strokeWidth?: number;
  strokeCap?: CanvasLineCap | string | null;
  strokeJoin?: CanvasLineJoin | string | null;
  miterLimit?: number | null;
  dashPattern?: number[] | null;
  smartStroke?: SmartStroke | null;
  shadow?: ShadowStyle | null;
  reflection?: ReflectionStyle | null;
  frame?: StrokeFrame | null;
  patternedStroke?: PatternedStroke | null;
}

export interface ResolvedCharParaStyle {
  fontSize?: number;
  fontName?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: number | boolean;
  strikethru?: number | boolean;
  color?: string;
  tsdFillColor?: string;
  textBackground?: string | null;
  outlineColor?: string | null;
  outlineWidth?: number | null;
  shadow?: ShadowStyle | null;
  align?: "left" | "center" | "right" | "justify";
  lineHeight?: number;
  lineSpacing?: { mode?: number; amount?: number; atLeast?: number } | null;
  spaceBefore?: number;
  spaceAfter?: number;
  firstLineIndent?: number;
  leftIndent?: number;
  rightIndent?: number;
  tracking?: number;
  baseline?: number;
  superscript?: number;
  capitalization?: number;
  ligatures?: number;
  kerning?: number;
  tabStops?: Array<{ pos: number; alignment?: number }>;
  paragraphFill?: string | null;
  paragraphStroke?: StrokeStyle | null;
  listStyle?: ListStyle | null;
  listLevel?: number;
  keepWithNext?: boolean;
  [key: string]: unknown;
}

export interface ListStyle {
  labelTypes?: number[];
  textIndents?: number[];
  listLabelIndents?: number[];
  labelGeometries?: Array<{ scale?: number; baselineOffset?: number; align?: number }>;
  strings?: string[];
  numberTypes?: number[];
  numberPrefixes?: string[];
  numberSuffixes?: string[];
  tieredNumbers?: boolean[];
  writingDirections?: number[];
  imageMediaIds?: Array<string | null>;
  [key: string]: unknown;
}

export interface CellStyle {
  fillColor?: string | null;
  fillGradient?: GradientFill | null;
  verticalAlign?: "top" | "middle" | "bottom" | null;
  padding?: Padding | null;
  borders?: TableBorders | null;
  [key: string]: unknown;
}

export interface TableStyle {
  alternatingRowFill?: string | null;
  alternatingRowEnabled?: boolean;
  bandingFill?: string | null;
  borderColor?: string | null;
  [key: string]: unknown;
}

// ── Path Types ───────────────────────────────────────────────────────────────

export interface PathElement {
  type: number;
  points: Point[];
}

export interface PathInfo {
  isConnection?: boolean;
  connectionType?: number;
  outsetFrom?: number;
  outsetTo?: number;
  elements: PathElement[];
  pointType?: number;
  controlPoint?: Point | null;
  naturalWidth?: number;
  naturalHeight?: number;
  targetWidth?: number;
  targetHeight?: number;
  horizontalFlip?: boolean;
  verticalFlip?: boolean;
  cornerRadius?: number;
  scalar?: number;
  polygonSides?: number;
  starPoints?: number;
  starInnerRadius?: number;
  pathKind?: string;
}

// ── Rich Text Types ──────────────────────────────────────────────────────────

export interface TextRun extends ResolvedCharParaStyle {
  text: string;
  isRubyBase?: boolean;
  rubyText?: string;
  rubyFontSize?: number;
  rubyOffset?: number;
  hyperlinkUrl?: string | null;
  isAttachment?: boolean;
  attachmentKind?: string;
  isSmartField?: boolean;
}

export interface TextParagraph extends ResolvedCharParaStyle {
  runs: TextRun[];
  bullet?: boolean;
  listLabel?: string | null;
  listLabelStyle?: ResolvedCharParaStyle | null;
  listIndent?: number;
  textIndent?: number;
  paraBorders?: number;
  paraBorderStroke?: TableBorderSide | StrokeStyle | null;
  listMarkerGeometry?: {
    scale?: number;
    baselineOffset?: number;
    align?: number;
    [key: string]: unknown;
  } | null;
}

export interface TextLayoutStyle {
  verticalAlign?: "top" | "middle" | "bottom" | null;
  padding?: Padding | null;
  columns?: ColumnLayout | null;
  shrinkToFit?: boolean | null;
  continuous?: boolean;
}

export interface RichText {
  plainText: string;
  paragraphs: TextParagraph[];
  align: "left" | "center" | "right" | "justify";
  lineHeight: number;
  lineSpacing: { mode?: number; amount?: number; atLeast?: number } | null;
  fontSize: number;
  color: string;
  layoutStyle?: TextLayoutStyle | null;
}

export interface TextLineGlyph {
  ch: string;
  width: number;
}

export interface TextLineRun {
  fontSize: number;
  chars: TextLineGlyph[];
}

export interface TextLineEntry {
  x: number;
  y: number;
  angle?: number;
  runs: TextLineRun[];
}

// ── Table Types ──────────────────────────────────────────────────────────────

export interface TableBorderSide extends StrokeStyle {
  color?: string | null;
  width?: number;
  dashPattern?: number[] | null;
}

export interface TableBorders {
  top?: TableBorderSide;
  right?: TableBorderSide;
  bottom?: TableBorderSide;
  left?: TableBorderSide;
}

export interface TableCell {
  text?: string;
  richText?: RichText | null;
  cellStyle?: CellStyle | null;
  textStyle?: ResolvedCharParaStyle | null;
  rowSpan?: number;
  colSpan?: number;
  hidden?: boolean;
  isMergedSlave?: boolean;
  horizontalAlign?: "left" | "center" | "right" | "justify" | null;
  verticalAlign?: "top" | "middle" | "bottom" | null;
  padding?: Padding | null;
  borders?: TableBorders | null;
  fillColor?: string | null;
  fillGradient?: GradientFill | null;
  background?: FillStyle | null;
  rotation?: number;
  [key: string]: unknown;
}

export interface TableItem {
  id: string;
  kind: "table";
  zIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  inheritedOpacity?: number;
  rows: Array<Array<TableCell | string | null>>;
  cellStyles?: Array<Array<CellStyle | null>>;
  richCells?: Array<Array<RichText | null>>;
  columnWidths?: number[];
  rowHeights?: number[];
  headerRows?: number;
  headerColumns?: number;
  footerRows?: number;
  hiddenRows?: number[];
  hiddenColumns?: number[];
  merges?: Array<{ row: number; col: number; rowSpan: number; colSpan: number }>;
  banding?: Record<string, unknown> | null;
  tableStyle?: TableStyle | null;
  gridStyle?: StrokeStyle | null;
  borderColor?: string | null;
  tableName?: string;
  tableNameEnabled?: boolean;
  tableNameHeight?: number;
  tableNameBorderEnabled?: boolean;
  tableNameTextStyle?: ResolvedCharParaStyle;
  tableNameShapeStyle?: ShapeStyle;
  hyperlinkUrl?: string | null;
  [key: string]: unknown;
}

// ── Chart Types ──────────────────────────────────────────────────────────────

export interface ChartSeries {
  name?: string;
  values: number[];
  color?: string;
}

export interface ChartData {
  type: string;
  categories: string[];
  series: ChartSeries[];
  [key: string]: unknown;
}

export interface ChartDetails {
  seriesColors?: Array<string | undefined>;
  [key: string]: unknown;
}

export interface ChartItem {
  id: string;
  kind: "chart";
  zIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  inheritedOpacity?: number;
  chart: ChartData;
  hyperlinkUrl?: string | null;
}

// ── Scene Item & Slide Types ─────────────────────────────────────────────────

export interface LinkItem {
  id: string;
  kind: "link";
  zIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  hyperlinkUrl: string | null;
}

export interface ImageItem {
  id: string;
  kind: "image";
  zIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  opacity?: number;
  inheritedOpacity?: number;
  mediaStyle?: MediaStyle | null;
  maskRect?: Rect | null;
  maskPath?: PathInfo | null;
  maskAngle?: number;
  instantAlphaPath?: PathInfo | null;
  bytes?: Uint8Array | null;
  mimeType?: string;
  thumbnailBytes?: Uint8Array | null;
  thumbnailMimeType?: string;
  fallbackBytes?: Uint8Array | null;
  fallbackMimeType?: string;
  hyperlinkUrl?: string | null;
}

export interface ConnectionItem {
  id: string;
  kind: "connection";
  zIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  connectedFromId?: string;
  connectedToId?: string;
  fromBounds?: ItemBounds | null;
  toBounds?: ItemBounds | null;
  pathInfo: PathInfo;
  shapeStyle: ShapeStyle;
  inheritedOpacity?: number;
  hyperlinkUrl?: string | null;
}

export interface ShapeItem {
  id: string;
  kind: "shape";
  zIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  shapeStyle: ShapeStyle;
  pathInfo?: PathInfo | null;
  isLine?: boolean;
  inheritedOpacity?: number;
  hyperlinkUrl?: string | null;
}

export interface TextItem extends Partial<Omit<RichText, "layoutStyle" | "paragraphs">> {
  paragraphs: TextParagraph[];
  id: string;
  kind: "text";
  zIndex: number;
  x: number;
  y: number;
  resolvedX?: number;
  resolvedY?: number;
  width: number;
  height: number;
  geomWidth?: number;
  geomHeight?: number;
  hasExplicitBox?: boolean;
  naturalWidth?: number;
  naturalHeight?: number;
  angle?: number;
  opacity?: number;
  inheritedOpacity?: number;
  padding?: Padding | null;
  verticalAlign?: "top" | "middle" | "bottom" | null;
  shrinkToFit?: boolean;
  columns?: ColumnLayout | null;
  columnContinuous?: boolean;
  boxShapeStyle?: ShapeStyle | null;
  shapeFillColor?: string | null;
  shapeFillGradient?: GradientFill | null;
  hyperlinkUrl?: string | null;
}

export type SceneItem =
  LinkItem | ImageItem | ChartItem | TableItem | ConnectionItem | ShapeItem | TextItem;

export interface SlideBackground extends FillStyle {
  titlePlaceholderVisibility?: boolean;
  bodyPlaceholderVisibility?: boolean;
  objectPlaceholderVisibility?: boolean;
  slideNumberPlaceholderVisibility?: boolean;
  [key: string]: unknown;
}

export interface SlideScene {
  id?: string;
  slideNumber?: number;
  width: number;
  height: number;
  background?: SlideBackground | null;
  items: SceneItem[];
  notes?: string[];
}

export interface ExtractedDocument {
  scenes: SlideScene[];
  decodedMessages?: number;
  skippedFrames?: number;
}

// ── PDF Builder Types ────────────────────────────────────────────────────────

export interface BoxLinkInput {
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  url: string;
}

export interface PdfPageInput {
  jpegBytes: Uint8Array;
  pixelWidth: number;
  pixelHeight: number;
  pageWidthPt?: number;
  pageHeightPt?: number;
  sceneWidth?: number;
  sceneHeight?: number;
  textLines?: TextLineEntry[];
  boxLinks?: BoxLinkInput[];
}

// ── Canvas Abstraction (compatible with DOM Canvas2D & SpyCanvas) ────────────

// biome-ignore lint/suspicious/noExplicitAny: Supports both native Canvas2D contexts and lightweight SpyCanvas test doubles
export type Canvas2DContextLike = any;

export interface ImageBitmapLike {
  width?: number;
  height?: number;
  close?(): void;
}

export interface CanvasLike {
  width: number;
  height: number;
  getContext(contextId: "2d"): Canvas2DContextLike | null;
  convertToBlob?(options?: { type?: string; quality?: number }): Promise<Blob>;
  toBlob?(callback: (blob: Blob | null) => void, type?: string, quality?: number): void;
  toDataURL?(type?: string, quality?: number): string;
}

// ── Global Namespace Compatibility Types ─────────────────────────────────────

export interface Key2PdfGlobalNamespace {
  ZipReader?: typeof import("./zip_reader.ts").ZipReader;
  PdfBuilder?: typeof import("./pdf_builder.ts").PdfBuilder;
  RichKeynoteExtractor?: typeof import("./rich_keynote_extractor.ts").RichKeynoteExtractor;
  CanvasRenderer?: typeof import("./canvas_renderer.ts").CanvasRenderer;
  Key2Pdf?: typeof import("./index.ts").Key2Pdf;
  convert?: typeof import("./index.ts").convert;
  __rawIworkParser?: IworkParserGlobal;
}

export interface ManabaExtGlobalNamespace {
  ZipReader?: typeof import("./zip_reader.ts").ZipReader;
  PdfBuilder?: typeof import("./pdf_builder.ts").PdfBuilder;
  [key: string]: unknown;
}
