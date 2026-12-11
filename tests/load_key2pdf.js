// tests/load_key2pdf.js — MODULE_FILES と同一順序で src/ モジュールを読み込むテスト共通ローダ

import "../src/zip_reader.js";
import "../src/pdf_builder.js";
import "../src/shared/geometry.js";
import "../src/shared/style_tri_state.js";
import "../src/extractor/style_resolver.js";
import "../src/extractor/path_extractor.js";
import "../src/extractor/text_extractor.js";
import "../src/extractor/table_extractor.js";
import "../src/extractor/chart_extractor.js";
import "../src/rich_keynote_extractor.js";
import "../src/renderer/box_context.js";
import "../src/renderer/text_layout.js";
import "../src/renderer/shape_renderer.js";
import "../src/renderer/table_renderer.js";
import "../src/renderer/chart_renderer.js";
import "../src/canvas_renderer.js";
import "../src/index.js";
