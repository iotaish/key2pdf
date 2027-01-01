# key2pdf

ブラウザ・拡張機能・JS ランタイム上で、外部サーバーや macOS / Keynote.app を使わずに Apple Keynote (`.key` / `.iwa`) を高再現度 PDF へ変換するモダン ESM TypeScript ライブラリです（開発・検証ランタイムは Bun）。

## 特徴
- **QuickLook/Preview.pdf 優先抽出**: `.key` 内に内蔵プレビュー PDF が含まれている場合は無変換で高速抽出
- **リッチ `.iwa` 抽出 (`src/rich_keynote_extractor.ts`)**:
  - `TSD.GroupArchive` (`3008`) の再帰展開
  - `TSD.ConnectionLineArchive` (`3009`) の接続線・曲線矢印と接続境界クリップ
  - `bezierPathSource` / `ShapeStyleArchive` (`fill` / `stroke` / `pattern` / `headLineEnd` / `tailLineEnd`)
  - 段落・文字ラン単位の装飾（色分け・背景網掛け・斜体・太字・下線・取り消し線 `strikethru`）
  - スライド番号プレースホルダ (`type: 7`) および表セルのスタイル再現
- **Canvas → マルチページ PDF 1.4 出力 (`src/canvas_renderer.ts`, `src/pdf_builder.ts`)**
- **`dist/key2pdf.bundle.js`**: ブラウザ拡張機能や `<script>` で単一ファイル読込できる自己完結 IIFE バンドル（Git 管理外、`bun run build` または利用側の取り込みスクリプトで `node_modules` 不要で生成可能）

## 開発コマンド
```sh
bun install       # devDependencies (@types/bun, @biomejs/biome) を導入（lint/typecheck 用）
bun run check     # fmt:check + lint + typecheck + test
bun run build     # dist/key2pdf.bundle.js を生成（node_modules 不要、.gitignore 対象）
bun run diff <file.key>  # macOS ローカル専用: Keynote.app 純正 PDF との差分検収（要 Playwright Chromium）
bun run diff --recursive <dir> --save-baseline .diff-cache/baseline.json  # ディレクトリ配下を再帰検証しベースライン保存
bun run diff --recursive <dir> --baseline .diff-cache/baseline.json --strict  # ベースライン比の回帰悪化を検出
```
