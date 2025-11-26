/**
 * Grammar file management for Tree-Sitter.
 * Downloads WASM grammar files to .vg/grammars/ on init.
 */

import { join } from "path";
import { existsSync, mkdirSync } from "fs";
import { getVgDir } from "../config";

// Grammar files from tree-sitter-wasms package on unpkg
const GRAMMAR_BASE_URL = "https://unpkg.com/tree-sitter-wasms@latest/out";

// Core tree-sitter.wasm from web-tree-sitter package
const CORE_WASM_URL = "https://unpkg.com/web-tree-sitter@latest/tree-sitter.wasm";

// All available grammars with their local and remote names
export const AVAILABLE_GRAMMARS: Record<string, { localName: string; remoteName: string }> = {
  typescript: { localName: "typescript.wasm", remoteName: "tree-sitter-typescript.wasm" },
  tsx: { localName: "tsx.wasm", remoteName: "tree-sitter-tsx.wasm" },
  javascript: { localName: "javascript.wasm", remoteName: "tree-sitter-javascript.wasm" },
  python: { localName: "python.wasm", remoteName: "tree-sitter-python.wasm" },
  rust: { localName: "rust.wasm", remoteName: "tree-sitter-rust.wasm" },
  go: { localName: "go.wasm", remoteName: "tree-sitter-go.wasm" },
  elixir: { localName: "elixir.wasm", remoteName: "tree-sitter-elixir.wasm" },
  ruby: { localName: "ruby.wasm", remoteName: "tree-sitter-ruby.wasm" },
  java: { localName: "java.wasm", remoteName: "tree-sitter-java.wasm" },
  kotlin: { localName: "kotlin.wasm", remoteName: "tree-sitter-kotlin.wasm" },
  swift: { localName: "swift.wasm", remoteName: "tree-sitter-swift.wasm" },
  c: { localName: "c.wasm", remoteName: "tree-sitter-c.wasm" },
  cpp: { localName: "cpp.wasm", remoteName: "tree-sitter-cpp.wasm" },
};

// Default languages to download if none specified
export const DEFAULT_GRAMMARS = ["typescript", "tsx", "javascript", "python", "rust", "go"];

export function getGrammarsPath(cwd: string = process.cwd()): string {
  return join(getVgDir(cwd), "grammars");
}

export function grammarsExist(cwd: string = process.cwd()): boolean {
  const grammarsDir = getGrammarsPath(cwd);
  if (!existsSync(grammarsDir)) return false;

  // Check if core wasm exists
  return existsSync(join(grammarsDir, "tree-sitter.wasm"));
}

export interface DownloadProgress {
  current: number;
  total: number;
  file: string;
}

export async function downloadGrammars(
  cwd: string = process.cwd(),
  languages: string[] = DEFAULT_GRAMMARS,
  onProgress?: (progress: DownloadProgress) => void
): Promise<{ downloaded: number; failed: string[] }> {
  const grammarsDir = getGrammarsPath(cwd);

  // Create grammars directory
  if (!existsSync(grammarsDir)) {
    mkdirSync(grammarsDir, { recursive: true });
  }

  const failed: string[] = [];
  let downloaded = 0;

  // Filter to valid languages
  const validLanguages = languages.filter(lang => AVAILABLE_GRAMMARS[lang]);

  // +1 for core tree-sitter.wasm
  const total = validLanguages.length + 1;

  // Download core tree-sitter.wasm first
  const coreWasmPath = join(grammarsDir, "tree-sitter.wasm");
  onProgress?.({ current: 1, total, file: "tree-sitter.wasm" });

  if (!existsSync(coreWasmPath)) {
    try {
      const response = await fetch(CORE_WASM_URL);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const buffer = await response.arrayBuffer();
      await Bun.write(coreWasmPath, buffer);
      downloaded++;
    } catch (error) {
      failed.push(`tree-sitter.wasm: ${(error as Error).message}`);
    }
  } else {
    downloaded++;
  }

  // Download language grammars
  for (const lang of validLanguages) {
    const { localName, remoteName } = AVAILABLE_GRAMMARS[lang];
    const localPath = join(grammarsDir, localName);

    onProgress?.({ current: downloaded + 1, total, file: localName });

    // Skip if already exists
    if (existsSync(localPath)) {
      downloaded++;
      continue;
    }

    const url = `${GRAMMAR_BASE_URL}/${remoteName}`;

    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const buffer = await response.arrayBuffer();
      await Bun.write(localPath, buffer);
      downloaded++;
    } catch (error) {
      failed.push(`${lang}: ${(error as Error).message}`);
    }
  }

  return { downloaded, failed };
}

export function getInstalledGrammars(cwd: string = process.cwd()): string[] {
  const grammarsDir = getGrammarsPath(cwd);
  const installed: string[] = [];

  for (const [lang, { localName }] of Object.entries(AVAILABLE_GRAMMARS)) {
    if (existsSync(join(grammarsDir, localName))) {
      installed.push(lang);
    }
  }

  return installed;
}

export function getAllAvailableLanguages(): string[] {
  return Object.keys(AVAILABLE_GRAMMARS);
}
