// scripts/diff_keynote.ts — macOS Keynote.app 純正 PDF × Playwright × Swift Differential Testing CLI

import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assignUniqueDeckSlugs,
  type CorpusDeckInput,
  type CorpusDiffReport,
  CorpusReportBuilder,
  type DeckDiffReport,
  DIFF_CLI_USAGE,
  type DiffCliOptions,
  DiffReportBuilder,
  formatCorpusTerminalSummary,
  formatTerminalSummary,
  parseDiffCliArgs,
  renderCorpusReportHtml,
  renderDiffReportHtml,
  type SwiftDiffOutput,
} from "./diff_keynote_lib.ts";

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS_DIR = join(ROOT_DIR, "scripts");
const DIST_BUNDLE_PATH = join(ROOT_DIR, "dist", "key2pdf.bundle.js");
const SWIFT_SOURCE_PATH = join(SCRIPTS_DIR, "pdf_diff.swift");
const REPORT_TEMPLATE_PATH = join(SCRIPTS_DIR, "diff_report_template.html");
const CORPUS_TEMPLATE_PATH = join(SCRIPTS_DIR, "diff_corpus_template.html");

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const;

interface CommandOutput {
  success: boolean;
  exitCode: number;
  stdout: Uint8Array;
  stderr: Uint8Array;
}

async function runCommand(
  cmd: string,
  args: string[],
  options: {
    cwd?: string;
    stdout?: "pipe" | "ignore";
    stderr?: "pipe" | "ignore";
  } = {},
): Promise<CommandOutput> {
  const proc = Bun.spawn([cmd, ...args], {
    cwd: options.cwd,
    stdout: options.stdout ?? "pipe",
    stderr: options.stderr ?? "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    options.stdout === "ignore" || !proc.stdout
      ? Promise.resolve(new Uint8Array(0))
      : new Response(proc.stdout).bytes(),
    options.stderr === "ignore" || !proc.stderr
      ? Promise.resolve(new Uint8Array(0))
      : new Response(proc.stderr).bytes(),
    proc.exited,
  ]);
  return {
    success: exitCode === 0,
    exitCode,
    stdout,
    stderr,
  };
}

function toArrayBufferBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  return new Uint8Array(bytes);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return toHex(new Uint8Array(digest));
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

function sanitizeSlug(name: string): string {
  const base = name.replace(/\.key$/i, "");
  const cleaned = base.replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^_+|_+$/g, "");
  return cleaned || "deck";
}

async function collectFilesSorted(dirPath: string, prefix = ""): Promise<string[]> {
  const relPaths: string[] = [];
  for (const entry of await readdir(dirPath, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      relPaths.push(...(await collectFilesSorted(full, rel)));
    } else if (entry.isFile()) {
      relPaths.push(rel);
    }
  }
  relPaths.sort();
  return relPaths;
}

interface KeyInputData {
  absPath: string;
  name: string;
  sha256: string;
  zipBytes: Uint8Array<ArrayBuffer>;
}

async function loadKeyInputData(inputPath: string): Promise<KeyInputData> {
  const absPath = resolve(inputPath);
  const info = await stat(absPath);
  const name = basename(absPath);

  if (info.isFile()) {
    const zipBytes = toArrayBufferBytes(new Uint8Array(await readFile(absPath)));
    const sha256 = await sha256Hex(zipBytes);
    return { absPath, name, sha256, zipBytes };
  }

  if (info.isDirectory()) {
    const files = await collectFilesSorted(absPath);
    const encoder = new TextEncoder();
    const chunks: Uint8Array[] = [];
    for (const rel of files) {
      chunks.push(encoder.encode(`${rel}\0`));
      chunks.push(new Uint8Array(await readFile(join(absPath, rel))));
      chunks.push(new Uint8Array([0]));
    }
    const totalLen = chunks.reduce((acc, c) => acc + c.byteLength, 0);
    const combined = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      combined.set(c, offset);
      offset += c.byteLength;
    }
    const sha256 = await sha256Hex(combined);

    const tmpDir = await mkdtemp(join(tmpdir(), "key2pdf_zip_"));
    const tmpZip = join(tmpDir, "package.key");
    try {
      const out = await runCommand("/usr/bin/zip", ["-r", "-q", "-X", tmpZip, "."], {
        cwd: absPath,
      });
      if (!out.success) {
        const stderr = new TextDecoder().decode(out.stderr);
        throw new Error(`Failed to zip directory .key package (${absPath}): ${stderr}`);
      }
      const zipBytes = toArrayBufferBytes(new Uint8Array(await readFile(tmpZip)));
      return { absPath, name, sha256, zipBytes };
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  throw new Error(`Unsupported .key input type: ${absPath}`);
}

async function walkDirForKeyFiles(dirPath: string, recursive: boolean): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dirPath, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = join(dirPath, entry.name);
    if (/\.key$/i.test(entry.name) && (entry.isFile() || entry.isDirectory())) {
      found.push(full);
      continue;
    }
    if (recursive && entry.isDirectory()) {
      found.push(...(await walkDirForKeyFiles(full, true)));
    }
  }
  found.sort();
  return found;
}

interface ResolvedInputDecks {
  absPaths: string[];
  hasDirectoryInput: boolean;
  singleDirName?: string;
}

async function resolveInputDecks(
  inputs: string[],
  recursive: boolean,
): Promise<ResolvedInputDecks> {
  const resolved: string[] = [];
  const seen = new Set<string>();
  let hasDirectoryInput = false;
  let dirCount = 0;
  let singleDirName: string | undefined;

  for (const raw of inputs) {
    const abs = resolve(raw);
    const info = await stat(abs);
    if (info.isFile() || (info.isDirectory() && /\.key$/i.test(abs))) {
      if (!seen.has(abs)) {
        seen.add(abs);
        resolved.push(abs);
      }
      continue;
    }
    if (info.isDirectory()) {
      hasDirectoryInput = true;
      dirCount += 1;
      singleDirName = basename(abs);
      const found = await walkDirForKeyFiles(abs, recursive);
      if (found.length === 0) {
        throw new Error(`No .key files found in directory: ${abs}`);
      }
      for (const f of found) {
        if (!seen.has(f)) {
          seen.add(f);
          resolved.push(f);
        }
      }
    }
  }

  return {
    absPaths: resolved,
    hasDirectoryInput,
    singleDirName: dirCount === 1 && inputs.length === 1 ? singleDirName : undefined,
  };
}

function isValidPdfBytes(bytes: Uint8Array): boolean {
  return bytes.length >= PDF_MAGIC.length && PDF_MAGIC.every((b, idx) => bytes[idx] === b);
}

async function copyOrMoveFile(src: string, dest: string): Promise<void> {
  try {
    await rename(src, dest);
  } catch {
    await copyFile(src, dest);
    await rm(src, { force: true }).catch(() => {});
  }
}

const KEYNOTE_EXPORT_APPLESCRIPT = `on run argv
  set inFile to POSIX file (item 1 of argv)
  set outFile to POSIX file (item 2 of argv)
  tell application "Keynote"
    set openedDoc to open inFile
    try
      export openedDoc to outFile as PDF with properties {export style:IndividualSlides, all stages:false, skipped slides:false, borders:false, slide numbers:false, include comments:false, PDF image quality:Best}
    on error errMsg number errNum
      try
        close openedDoc saving no
      end try
      error errMsg number errNum
    end try
    try
      close openedDoc saving no
    end try
  end tell
end run
`;

class KeynoteOracleExporter {
  readonly cacheDir: string;
  readonly noCache: boolean;
  readonly timeoutSec: number;
  private checkedInitialState = false;
  private initiallyRunning = false;
  private openedAnyDocument = false;

  constructor(cacheDir: string, noCache: boolean, timeoutSec = 90) {
    this.cacheDir = resolve(cacheDir);
    this.noCache = noCache;
    this.timeoutSec = timeoutSec;
  }

  private async ensureInitialRunningChecked(): Promise<void> {
    if (this.checkedInitialState) return;
    this.checkedInitialState = true;
    try {
      const res = await runCommand("/usr/bin/pgrep", ["-x", "Keynote"], {
        stdout: "ignore",
        stderr: "ignore",
      });
      this.initiallyRunning = res.success;
    } catch {
      this.initiallyRunning = true;
    }
  }

  private async runOsascriptWithTimeout(args: string[]): Promise<CommandOutput> {
    const proc = Bun.spawn(["/usr/bin/osascript", ...args], {
      stdout: "pipe",
      stderr: "pipe",
    });
    let timedOut = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill("SIGTERM");
      } catch {
        // ignore if already exited
      }
      killTimer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 2000);
    }, this.timeoutSec * 1000);

    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        proc.stdout ? new Response(proc.stdout).bytes() : Promise.resolve(new Uint8Array(0)),
        proc.stderr ? new Response(proc.stderr).bytes() : Promise.resolve(new Uint8Array(0)),
        proc.exited,
      ]);
      if (timedOut) {
        throw new Error(`Keynote AppleScript timed out after ${this.timeoutSec}s`);
      }
      return { success: exitCode === 0, exitCode, stdout, stderr };
    } finally {
      clearTimeout(timeoutId);
      if (killTimer !== undefined) clearTimeout(killTimer);
    }
  }

  async finish(): Promise<void> {
    if (process.platform !== "darwin") return;
    if (!this.openedAnyDocument || this.initiallyRunning) return;
    try {
      const quitScript =
        'tell application "Keynote" to if running and (count of documents) is 0 then quit';
      await runCommand("/usr/bin/osascript", ["-e", quitScript], {
        stdout: "ignore",
        stderr: "ignore",
      });
    } catch {
      // ignore cleanup error
    }
  }

  async resolveOraclePdf(
    input: KeyInputData,
    overrideOraclePdf?: string,
  ): Promise<{ pdfPath: string; cacheHit: boolean }> {
    if (overrideOraclePdf) {
      const absOracle = resolve(overrideOraclePdf);
      const bytes = new Uint8Array(await readFile(absOracle));
      if (!isValidPdfBytes(bytes)) {
        throw new Error(`--oracle-pdf is not a valid PDF file: ${absOracle}`);
      }
      return { pdfPath: absOracle, cacheHit: false };
    }

    if (process.platform !== "darwin") {
      throw new Error(
        "Keynote.app Oracle export requires macOS. On non-macOS hosts, pass --oracle-pdf <path>.",
      );
    }

    const oracleCacheDir = join(this.cacheDir, "oracle");
    await mkdir(oracleCacheDir, { recursive: true });
    const cachedPath = join(oracleCacheDir, `${input.sha256}.pdf`);

    if (!this.noCache && (await pathExists(cachedPath))) {
      const info = await stat(cachedPath);
      if (info.isFile() && info.size > 0) {
        console.error(`[oracle] cache hit: ${cachedPath}`);
        return { pdfPath: cachedPath, cacheHit: true };
      }
    }

    await this.ensureInitialRunningChecked();
    this.openedAnyDocument = true;

    console.error(`[oracle] exporting via Keynote.app: ${input.name}`);
    const tmpDir = await mkdtemp(join(tmpdir(), "key2pdf_oracle_"));
    const tmpPdf = join(tmpDir, "oracle.pdf");
    try {
      const out = await this.runOsascriptWithTimeout([
        "-e",
        KEYNOTE_EXPORT_APPLESCRIPT,
        input.absPath,
        tmpPdf,
      ]);
      if (!out.success) {
        const stderr = new TextDecoder().decode(out.stderr).trim();
        throw new Error(
          `Keynote.app AppleScript export failed for "${input.absPath}".\n` +
            `Details: ${stderr}\n` +
            `Hint: 「システム設定 > プライバシーとセキュリティ > オートメーション」で実行元からの Keynote 制御を許可するか、` +
            `Keynote から書き出した PDF を --oracle-pdf <path> で指定してください。`,
        );
      }

      if (!(await pathExists(tmpPdf))) {
        throw new Error(`Keynote.app export finished without creating PDF: ${tmpPdf}`);
      }
      const pdfBytes = new Uint8Array(await readFile(tmpPdf));
      if (!isValidPdfBytes(pdfBytes)) {
        throw new Error(`Keynote.app exported invalid PDF bytes: ${tmpPdf}`);
      }
      await copyOrMoveFile(tmpPdf, cachedPath);
      return { pdfPath: cachedPath, cacheHit: false };
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

interface BrowserRunResult {
  pdfBytes: Uint8Array;
  consoleErrors: string[];
  pageErrors: string[];
}

interface PlaywrightModuleLike {
  chromium: {
    executablePath(): string;
    launch(options: { headless: boolean; executablePath: string }): Promise<PlaywrightBrowserLike>;
  };
}

interface PlaywrightBrowserLike {
  newContext(): Promise<PlaywrightContextLike>;
  close(): Promise<void>;
}

interface PlaywrightContextLike {
  newPage(): Promise<PlaywrightPageLike>;
  close(): Promise<void>;
}

interface PlaywrightPageLike {
  on(event: string, listener: (arg: unknown) => void): void;
  goto(url: string, opts?: { waitUntil?: string }): Promise<unknown>;
  evaluate<T>(fn: () => Promise<T>): Promise<T>;
}

class PlaywrightKey2PdfRunner {
  private browser: PlaywrightBrowserLike | null = null;
  private bundleBytes: Uint8Array<ArrayBuffer> | null = null;
  readonly explicitExecutablePath?: string;
  readonly noBuild: boolean;

  constructor(options: { executablePath?: string; noBuild: boolean }) {
    this.explicitExecutablePath = options.executablePath;
    this.noBuild = options.noBuild;
  }

  async prepare(): Promise<void> {
    if (!this.noBuild) {
      console.error("[build] building dist/key2pdf.bundle.js ...");
      const out = await runCommand(process.execPath, ["run", join(SCRIPTS_DIR, "build.ts")], {
        cwd: ROOT_DIR,
      });
      if (!out.success) {
        const stderr = new TextDecoder().decode(out.stderr);
        throw new Error(`Bundle build failed:\n${stderr}`);
      }
    }

    if (!(await pathExists(DIST_BUNDLE_PATH))) {
      throw new Error(`Bundle not found: ${DIST_BUNDLE_PATH}. Run without --no-build.`);
    }
    this.bundleBytes = toArrayBufferBytes(new Uint8Array(await readFile(DIST_BUNDLE_PATH)));

    const pwPkg = "playwright-core";
    let pw: PlaywrightModuleLike;
    try {
      pw = (await import(pwPkg)) as PlaywrightModuleLike;
    } catch (err) {
      throw new Error(
        `playwright-core is required for diff testing. Install it locally (e.g. \`bun add -d playwright-core\`) or provide it in node_modules.\nOriginal error: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    const execPath = await this.resolveChromiumExecutable(pw.chromium);
    console.error(`[playwright] launching Chromium: ${execPath}`);
    this.browser = await pw.chromium.launch({
      headless: true,
      executablePath: execPath,
    });
  }

  private async resolveChromiumExecutable(chromium: { executablePath(): string }): Promise<string> {
    const candidates: string[] = [];
    const envExec = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
    if (this.explicitExecutablePath) candidates.push(resolve(this.explicitExecutablePath));
    if (envExec) candidates.push(resolve(envExec));

    try {
      const defaultPath = chromium.executablePath();
      if (defaultPath) candidates.push(defaultPath);
    } catch {
      // ignore missing default browser path
    }

    for (const cand of candidates) {
      if (await pathExists(cand)) return cand;
    }

    const browsersRoots = [
      process.env.PLAYWRIGHT_BROWSERS_PATH,
      process.platform === "darwin"
        ? join(homedir(), "Library", "Caches", "ms-playwright")
        : join(homedir(), ".cache", "ms-playwright"),
    ].filter((x): x is string => Boolean(x));

    for (const root of browsersRoots) {
      if (!(await pathExists(root))) continue;
      const dirs: { name: string; rev: number; kindRank: number }[] = [];
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const m = /^(chromium|chromium_headless_shell)-(\d+)$/.exec(entry.name);
        if (!m) continue;
        dirs.push({
          name: entry.name,
          rev: Number(m[2]),
          kindRank: m[1] === "chromium" ? 1 : 0,
        });
      }
      dirs.sort((a, b) => b.rev - a.rev || b.kindRank - a.kindRank);
      for (const d of dirs) {
        const base = join(root, d.name);
        const relBins = [
          "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
          "chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
          "chrome-headless-shell-mac-arm64/chrome-headless-shell",
          "chrome-headless-shell-mac-x64/chrome-headless-shell",
          "chrome-linux/chrome",
          "chrome-linux64/chrome",
          "chrome-headless-shell-linux64/chrome-headless-shell",
        ];
        for (const rel of relBins) {
          const full = join(base, rel);
          if (await pathExists(full)) return full;
        }
      }
    }

    throw new Error(
      "Playwright Chromium executable was not found. Run `bunx playwright install chromium` or pass --executable-path <path>.",
    );
  }

  async convert(input: KeyInputData): Promise<BrowserRunResult> {
    if (!this.browser || !this.bundleBytes) {
      throw new Error("PlaywrightKey2PdfRunner is not prepared");
    }

    const bundleBytes = this.bundleBytes;
    const keyBytes = input.zipBytes;
    let uploadedPdf: Uint8Array | null = null;

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (req.method === "GET" && url.pathname === "/") {
          return new Response(
            '<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="icon" href="data:,"><script src="/bundle.js"></script></head><body></body></html>',
            { headers: { "content-type": "text/html; charset=utf-8" } },
          );
        }
        if (req.method === "GET" && url.pathname === "/favicon.ico") {
          return new Response(null, { status: 204 });
        }
        if (req.method === "GET" && url.pathname === "/bundle.js") {
          return new Response(bundleBytes, {
            headers: { "content-type": "application/javascript; charset=utf-8" },
          });
        }
        if (req.method === "GET" && url.pathname === "/input.key") {
          return new Response(keyBytes, {
            headers: { "content-type": "application/octet-stream" },
          });
        }
        if (req.method === "POST" && url.pathname === "/actual.pdf") {
          uploadedPdf = new Uint8Array(await req.arrayBuffer());
          return new Response("ok", { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const baseUrl = `http://127.0.0.1:${server.port}`;
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const context = await this.browser.newContext();

    try {
      const page = await context.newPage();
      page.on("console", (msg) => {
        const m = msg as { type?: () => string; text?: () => string };
        if (m.type?.() === "error") {
          consoleErrors.push(m.text?.() || "console.error");
        }
      });
      page.on("pageerror", (err) => {
        pageErrors.push(err instanceof Error ? err.message : String(err));
      });

      await page.goto(baseUrl, { waitUntil: "load" });
      const evalResult = await page.evaluate(async () => {
        const k2p = (globalThis as Record<string, unknown>).Key2Pdf as
          | {
              convert?: (
                bytes: Uint8Array,
                opts: Record<string, unknown>,
              ) => Promise<{ ok: boolean; pdfBytes?: Uint8Array<ArrayBuffer>; reason?: string }>;
            }
          | undefined;
        if (!k2p?.convert) {
          return { ok: false, reason: "Key2Pdf.convert is unavailable on window" };
        }
        const keyResp = await fetch("/input.key");
        if (!keyResp.ok) {
          return { ok: false, reason: `fetch /input.key failed: ${keyResp.status}` };
        }
        const buf = new Uint8Array(await keyResp.arrayBuffer());
        const res = await k2p.convert(buf, { extractEmbeddedPreview: false });
        if (!res?.ok || !(res.pdfBytes instanceof Uint8Array)) {
          return { ok: false, reason: res?.reason || "Key2Pdf.convert failed" };
        }
        const uploadResp = await fetch("/actual.pdf", {
          method: "POST",
          headers: { "content-type": "application/pdf" },
          body: new Uint8Array(res.pdfBytes),
        });
        if (!uploadResp.ok) {
          return { ok: false, reason: `POST /actual.pdf failed: ${uploadResp.status}` };
        }
        return { ok: true };
      });

      if (!evalResult.ok || !uploadedPdf) {
        throw new Error(
          `Key2Pdf browser conversion failed for "${input.name}": ${
            evalResult.reason || "missing PDF upload"
          }`,
        );
      }

      if (!isValidPdfBytes(uploadedPdf)) {
        throw new Error(`Browser produced invalid PDF bytes for "${input.name}"`);
      }

      return { pdfBytes: uploadedPdf, consoleErrors, pageErrors };
    } finally {
      await context.close().catch(() => {});
      server.stop(true);
    }
  }

  async close(): Promise<void> {
    if (this.browser) {
      await this.browser.close().catch(() => {});
      this.browser = null;
    }
  }
}

class SwiftPdfComparator {
  readonly cacheDir: string;
  private binaryPath: string | null = null;

  constructor(cacheDir: string) {
    this.cacheDir = resolve(cacheDir);
  }

  async ensureBinary(): Promise<string> {
    if (this.binaryPath && (await pathExists(this.binaryPath))) {
      return this.binaryPath;
    }
    if (process.platform !== "darwin") {
      throw new Error("pdf_diff.swift requires macOS (PDFKit / CoreGraphics)");
    }

    const swiftBytes = new Uint8Array(await readFile(SWIFT_SOURCE_PATH));
    const hash = (await sha256Hex(swiftBytes)).slice(0, 16);
    const binDir = join(this.cacheDir, "bin");
    await mkdir(binDir, { recursive: true });
    const binPath = join(binDir, `pdf_diff_${hash}`);

    if (await pathExists(binPath)) {
      this.binaryPath = binPath;
      return binPath;
    }

    console.error(`[swift] compiling ${basename(SWIFT_SOURCE_PATH)} ...`);
    const tmpBin = join(binDir, `pdf_diff_${hash}.tmp_${crypto.randomUUID()}`);
    const out = await runCommand("/usr/bin/swiftc", ["-O", SWIFT_SOURCE_PATH, "-o", tmpBin]);
    if (!out.success) {
      const stderr = new TextDecoder().decode(out.stderr);
      await rm(tmpBin, { force: true }).catch(() => {});
      throw new Error(`swiftc compilation failed:\n${stderr}`);
    }
    await copyOrMoveFile(tmpBin, binPath);
    this.binaryPath = binPath;
    return binPath;
  }

  async compare(
    oraclePdfPath: string,
    actualPdfPath: string,
    pagesOutDir: string,
    widthPx: number,
  ): Promise<SwiftDiffOutput> {
    const binPath = await this.ensureBinary();
    const out = await runCommand(binPath, [
      oraclePdfPath,
      actualPdfPath,
      pagesOutDir,
      String(widthPx),
    ]);
    if (!out.success) {
      const stderr = new TextDecoder().decode(out.stderr);
      throw new Error(`pdf_diff execution failed:\n${stderr}`);
    }
    const stdout = new TextDecoder().decode(out.stdout);
    return JSON.parse(stdout) as SwiftDiffOutput;
  }
}

class DiffRunner {
  readonly opts: DiffCliOptions;

  constructor(opts: DiffCliOptions) {
    this.opts = opts;
  }

  private async processDeck(
    deckPath: string,
    outDir: string,
    oracleExporter: KeynoteOracleExporter,
    browserRunner: PlaywrightKey2PdfRunner,
    swiftComparator: SwiftPdfComparator,
    templateHtml: string,
  ): Promise<{ report: DeckDiffReport; reportHtmlPath: string; reportJsonPath: string }> {
    const input = await loadKeyInputData(deckPath);
    const pagesDir = join(outDir, "pages");
    await mkdir(pagesDir, { recursive: true });

    const { pdfPath: oracleSrcPdf } = await oracleExporter.resolveOraclePdf(
      input,
      this.opts.oraclePdf,
    );
    const oracleOutPdf = join(outDir, "oracle.pdf");
    await copyFile(oracleSrcPdf, oracleOutPdf);

    console.error(`[browser] converting via Key2Pdf: ${input.name}`);
    const actualRes = await browserRunner.convert(input);
    const actualOutPdf = join(outDir, "actual.pdf");
    await writeFile(actualOutPdf, actualRes.pdfBytes);

    console.error(`[diff] comparing PDFs at width=${this.opts.width}px ...`);
    const rawSwiftDiff = await swiftComparator.compare(
      oracleOutPdf,
      actualOutPdf,
      pagesDir,
      this.opts.width,
    );

    const swiftDiff: SwiftDiffOutput = {
      ...rawSwiftDiff,
      pages: rawSwiftDiff.pages.map((p) => ({
        ...p,
        oracleImage: p.oracleImage ? `pages/${p.oracleImage}` : undefined,
        actualImage: p.actualImage ? `pages/${p.actualImage}` : undefined,
        diffImage: p.diffImage ? `pages/${p.diffImage}` : undefined,
      })),
    };

    const report = DiffReportBuilder.build({
      inputName: input.name,
      inputPath: input.absPath,
      generatedAt: new Date().toISOString(),
      widthPx: this.opts.width,
      swiftDiff,
      consoleErrors: actualRes.consoleErrors,
      pageErrors: actualRes.pageErrors,
      maxDiffRatio: this.opts.maxDiffRatio,
    });

    const reportJsonPath = join(outDir, "report.json");
    const reportHtmlPath = join(outDir, "index.html");
    await writeFile(reportJsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    await writeFile(reportHtmlPath, renderDiffReportHtml(templateHtml, report), "utf8");
    return { report, reportHtmlPath, reportJsonPath };
  }

  async run(): Promise<number> {
    const resolved = await resolveInputDecks(this.opts.inputs, this.opts.recursive);
    if (resolved.absPaths.length === 0) {
      throw new Error("No input .key files specified");
    }

    const allSlugs = assignUniqueDeckSlugs(resolved.absPaths.map((absPath) => ({ absPath })));
    let selectedDecks = allSlugs;
    if (this.opts.filterPattern) {
      const re = new RegExp(this.opts.filterPattern, "i");
      selectedDecks = selectedDecks.filter((d) => re.test(d.displayPath));
      if (selectedDecks.length === 0) {
        throw new Error(`No .key files matched --filter "${this.opts.filterPattern}"`);
      }
    }
    if (this.opts.limit !== undefined) {
      selectedDecks = selectedDecks.slice(0, this.opts.limit);
    }

    if (this.opts.oraclePdf && selectedDecks.length > 1) {
      throw new Error("--oracle-pdf can only be used with a single input .key file");
    }

    let baselineReport: CorpusDiffReport | DeckDiffReport | undefined;
    if (this.opts.baselinePath) {
      const absBaseline = resolve(this.opts.baselinePath);
      const raw = await readFile(absBaseline, "utf8");
      baselineReport = JSON.parse(raw) as CorpusDiffReport | DeckDiffReport;
    }

    const isSuiteMode =
      resolved.hasDirectoryInput ||
      selectedDecks.length > 1 ||
      Boolean(this.opts.baselinePath) ||
      Boolean(this.opts.saveBaselinePath) ||
      this.opts.recursive;

    const templateHtml = await readFile(REPORT_TEMPLATE_PATH, "utf8");
    const corpusTemplateHtml = isSuiteMode ? await readFile(CORPUS_TEMPLATE_PATH, "utf8") : "";

    const oracleExporter = new KeynoteOracleExporter(
      this.opts.cacheDir,
      this.opts.noOracleCache,
      this.opts.timeoutSec,
    );
    const swiftComparator = new SwiftPdfComparator(this.opts.cacheDir);
    const browserRunner = new PlaywrightKey2PdfRunner({
      executablePath: this.opts.executablePath,
      noBuild: this.opts.noBuild,
    });

    await browserRunner.prepare();

    try {
      if (!isSuiteMode) {
        const deck = selectedDecks[0];
        const outDir = this.opts.outDir
          ? resolve(this.opts.outDir)
          : join(ROOT_DIR, ".diff-report", deck.slug);
        const { report, reportHtmlPath } = await this.processDeck(
          deck.absPath,
          outDir,
          oracleExporter,
          browserRunner,
          swiftComparator,
          templateHtml,
        );
        console.log(formatTerminalSummary(report, reportHtmlPath));
        if (this.opts.openReport && process.platform === "darwin") {
          await runCommand("/usr/bin/open", [reportHtmlPath]);
        }
        return this.opts.strict && !report.passed ? 1 : 0;
      }

      const suiteName =
        resolved.singleDirName ||
        (selectedDecks.length === 1
          ? selectedDecks[0].displayPath
          : `${selectedDecks.length} decks`);
      const suiteRoot = this.opts.outDir
        ? resolve(this.opts.outDir)
        : join(
            ROOT_DIR,
            ".diff-report",
            resolved.singleDirName ? sanitizeSlug(resolved.singleDirName) : "suite",
          );
      await mkdir(suiteRoot, { recursive: true });

      const corpusDecks: CorpusDeckInput[] = [];
      for (const [idx, item] of selectedDecks.entries()) {
        const deckOutDir = join(suiteRoot, "decks", item.slug);
        const inputName = basename(item.absPath);
        console.error(`[${idx + 1}/${selectedDecks.length}] === ${item.displayPath} ===`);
        try {
          const { report } = await this.processDeck(
            item.absPath,
            deckOutDir,
            oracleExporter,
            browserRunner,
            swiftComparator,
            templateHtml,
          );
          corpusDecks.push({
            deckId: item.deckId,
            slug: item.slug,
            inputName,
            inputPath: item.absPath,
            report,
            reportHtmlRelPath: `decks/${item.slug}/index.html`,
            reportJsonRelPath: `decks/${item.slug}/report.json`,
            pagesBaseRelPath: `decks/${item.slug}`,
          });
        } catch (err) {
          if (this.opts.failFast) throw err;
          const message = err instanceof Error ? err.message : String(err);
          console.error(`[error] ${item.displayPath}: ${message}`);
          corpusDecks.push({
            deckId: item.deckId,
            slug: item.slug,
            inputName,
            inputPath: item.absPath,
            errorMessage: message,
          });
        }
      }

      const corpusReport = CorpusReportBuilder.build({
        suiteName,
        generatedAt: new Date().toISOString(),
        widthPx: this.opts.width,
        decks: corpusDecks,
        baselineReport,
        maxRegression: this.opts.maxRegression,
      });

      const corpusJsonText = `${JSON.stringify(corpusReport, null, 2)}\n`;
      const corpusJsonPath = join(suiteRoot, "corpus_report.json");
      const dashboardHtmlPath = join(suiteRoot, "index.html");
      await writeFile(corpusJsonPath, corpusJsonText, "utf8");
      await writeFile(
        dashboardHtmlPath,
        renderCorpusReportHtml(corpusTemplateHtml, corpusReport),
        "utf8",
      );

      if (this.opts.saveBaselinePath) {
        const absSave = resolve(this.opts.saveBaselinePath);
        await mkdir(dirname(absSave), { recursive: true });
        await writeFile(absSave, corpusJsonText, "utf8");
        console.error(`[baseline] saved: ${absSave}`);
      }

      console.log(formatCorpusTerminalSummary(corpusReport, dashboardHtmlPath));
      if (this.opts.openReport && process.platform === "darwin") {
        await runCommand("/usr/bin/open", [dashboardHtmlPath]);
      }
      return this.opts.strict && !corpusReport.passed ? 1 : 0;
    } finally {
      await browserRunner.close();
      await oracleExporter.finish();
    }
  }
}

if (import.meta.main) {
  let opts: DiffCliOptions;
  try {
    opts = parseDiffCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    console.error(DIFF_CLI_USAGE);
    process.exit(2);
  }

  if (opts.help || opts.inputs.length === 0) {
    console.log(DIFF_CLI_USAGE);
    process.exit(opts.help ? 0 : 2);
  }

  try {
    const code = await new DiffRunner(opts).run();
    process.exit(code);
  } catch (err) {
    console.error(`diff_keynote failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
