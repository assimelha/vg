/**
 * Tree-Sitter based semantic chunking for code files.
 * Uses WASM grammar files for accurate AST-based parsing.
 */

import { Parser, Language } from "web-tree-sitter";
import { join, dirname } from "path";
import { existsSync, mkdirSync } from "fs";
import type { ChunkType } from "../db/schema";
import type { Chunk } from "./chunker";
import { AVAILABLE_GRAMMARS, getGrammarsPath } from "./grammars";

// Language configuration for node types
interface LanguageConfig {
  wasmFile: string;
  nodeTypes: {
    functions: string[];
    classes: string[];
    interfaces: string[];
    types: string[];
  };
}

const LANGUAGE_CONFIGS: Record<string, LanguageConfig> = {
  typescript: {
    wasmFile: "typescript.wasm",
    nodeTypes: {
      functions: ["function_declaration", "method_definition", "arrow_function", "function_expression"],
      classes: ["class_declaration", "class"],
      interfaces: ["interface_declaration"],
      types: ["type_alias_declaration"],
    },
  },
  tsx: {
    wasmFile: "tsx.wasm",
    nodeTypes: {
      functions: ["function_declaration", "method_definition", "arrow_function", "function_expression"],
      classes: ["class_declaration", "class"],
      interfaces: ["interface_declaration"],
      types: ["type_alias_declaration"],
    },
  },
  javascript: {
    wasmFile: "javascript.wasm",
    nodeTypes: {
      functions: ["function_declaration", "method_definition", "arrow_function", "function_expression"],
      classes: ["class_declaration", "class"],
      interfaces: [],
      types: [],
    },
  },
  python: {
    wasmFile: "python.wasm",
    nodeTypes: {
      functions: ["function_definition"],
      classes: ["class_definition"],
      interfaces: [],
      types: [],
    },
  },
  rust: {
    wasmFile: "rust.wasm",
    nodeTypes: {
      functions: ["function_item", "impl_item"],
      classes: ["struct_item", "enum_item"],
      interfaces: ["trait_item"],
      types: ["type_item"],
    },
  },
  go: {
    wasmFile: "go.wasm",
    nodeTypes: {
      functions: ["function_declaration", "method_declaration"],
      classes: ["type_spec"],
      interfaces: ["type_spec"],
      types: ["type_spec"],
    },
  },
  elixir: {
    wasmFile: "elixir.wasm",
    nodeTypes: {
      functions: ["call"], // defp, def, defmacro are all calls in Elixir AST
      classes: ["call"], // defmodule is a call
      interfaces: [],
      types: [],
    },
  },
};

const MAX_CHUNK_SIZE = 2000;
const MIN_CHUNK_SIZE = 50;

let parserInitialized = false;
let treeSitterParser: Parser | null = null;
const loadedLanguages: Map<string, Language> = new Map();

// Track which grammars we've already tried to download (to avoid repeated attempts)
const downloadAttempted: Set<string> = new Set();

// Grammar download URLs
const GRAMMAR_BASE_URL = "https://unpkg.com/tree-sitter-wasms@latest/out";
const CORE_WASM_URL = "https://unpkg.com/web-tree-sitter@latest/tree-sitter.wasm";

/**
 * Download a single grammar file on-demand
 */
async function downloadGrammarOnDemand(langName: string, grammarsDir: string): Promise<boolean> {
  const grammarInfo = AVAILABLE_GRAMMARS[langName];
  if (!grammarInfo) return false;

  // Create grammars directory if needed
  if (!existsSync(grammarsDir)) {
    mkdirSync(grammarsDir, { recursive: true });
  }

  // Download core tree-sitter.wasm if needed
  const coreWasmPath = join(grammarsDir, "tree-sitter.wasm");
  if (!existsSync(coreWasmPath)) {
    try {
      const response = await fetch(CORE_WASM_URL);
      if (!response.ok) return false;
      const buffer = await response.arrayBuffer();
      await Bun.write(coreWasmPath, buffer);
    } catch {
      return false;
    }
  }

  // Download language grammar
  const localPath = join(grammarsDir, grammarInfo.localName);
  if (existsSync(localPath)) return true;

  const url = `${GRAMMAR_BASE_URL}/${grammarInfo.remoteName}`;
  try {
    const response = await fetch(url);
    if (!response.ok) return false;
    const buffer = await response.arrayBuffer();
    await Bun.write(localPath, buffer);
    return true;
  } catch {
    return false;
  }
}

// Find the grammars directory - prefer .vg/grammars/ for per-project storage
function getGrammarsDir(): string {
  // Primary location: .vg/grammars/ (downloaded on init)
  const vgGrammars = join(process.cwd(), ".vg", "grammars");
  if (existsSync(vgGrammars)) {
    return vgGrammars;
  }

  // Fallback locations for development
  const fallbackPaths = [
    join(process.cwd(), "grammars"),
    join(dirname(import.meta.path), "..", "..", "grammars"),
  ];

  for (const p of fallbackPaths) {
    if (existsSync(p)) {
      return p;
    }
  }

  return vgGrammars; // Default to .vg/grammars even if it doesn't exist
}

async function initializeParser(): Promise<boolean> {
  if (parserInitialized) return true;

  try {
    const grammarsDir = getGrammarsDir();

    // Configure web-tree-sitter to find its core wasm file in our grammars dir
    await Parser.init({
      locateFile: (path: string) => {
        if (path === "tree-sitter.wasm") {
          return join(grammarsDir, "tree-sitter.wasm");
        }
        return path;
      },
    });

    treeSitterParser = new Parser();
    parserInitialized = true;
    return true;
  } catch (error) {
    console.warn("Tree-sitter initialization failed:", error);
    return false;
  }
}

function getLanguageFromPath(filePath: string): string | null {
  const ext = filePath.toLowerCase().slice(filePath.lastIndexOf("."));
  const langMap: Record<string, string> = {
    ".ts": "typescript",
    ".tsx": "tsx",
    ".js": "javascript",
    ".jsx": "javascript", // JSX uses javascript grammar (handles JSX syntax)
    ".mjs": "javascript",
    ".py": "python",
    ".rs": "rust",
    ".go": "go",
    ".ex": "elixir",
    ".exs": "elixir",
  };
  return langMap[ext] || null;
}

async function loadLanguage(langName: string): Promise<Language | null> {
  if (loadedLanguages.has(langName)) {
    return loadedLanguages.get(langName)!;
  }

  const config = LANGUAGE_CONFIGS[langName];
  if (!config) return null;

  const grammarsDir = getGrammarsDir();
  const wasmPath = join(grammarsDir, config.wasmFile);

  // If grammar doesn't exist and we haven't tried downloading it yet, try now
  if (!existsSync(wasmPath) && !downloadAttempted.has(langName)) {
    downloadAttempted.add(langName);
    const downloaded = await downloadGrammarOnDemand(langName, grammarsDir);
    if (!downloaded) {
      return null;
    }
    // Re-initialize parser if we just downloaded core wasm
    if (!parserInitialized) {
      const initialized = await initializeParser();
      if (!initialized) return null;
    }
  }

  if (!existsSync(wasmPath)) {
    return null;
  }

  try {
    const lang = await Language.load(wasmPath);
    loadedLanguages.set(langName, lang);
    return lang;
  } catch (error) {
    console.warn(`Failed to load ${langName} grammar:`, error);
    return null;
  }
}

function getChunkType(nodeType: string, config: LanguageConfig): ChunkType {
  if (config.nodeTypes.functions.includes(nodeType)) return "function";
  if (config.nodeTypes.classes.includes(nodeType)) return "class";
  if (config.nodeTypes.interfaces.includes(nodeType)) return "interface";
  if (config.nodeTypes.types.includes(nodeType)) return "type";
  return "other";
}

function isElixirDefinition(node: Parser.SyntaxNode): { isDefinition: boolean; type: ChunkType } {
  // In Elixir, def/defp/defmodule/defmacro are all "call" nodes
  // We need to check the first child to determine the type
  if (node.type !== "call") {
    return { isDefinition: false, type: "other" };
  }

  const firstChild = node.firstChild;
  if (!firstChild) return { isDefinition: false, type: "other" };

  const text = firstChild.text;
  if (text === "def" || text === "defp" || text === "defmacro" || text === "defmacrop") {
    return { isDefinition: true, type: "function" };
  }
  if (text === "defmodule") {
    return { isDefinition: true, type: "class" };
  }

  return { isDefinition: false, type: "other" };
}

function extractChunksFromNode(
  node: Parser.SyntaxNode,
  sourceLines: string[],
  config: LanguageConfig,
  language: string,
  chunks: Chunk[],
  visitedRanges: Set<string>,
  parentNode?: Parser.SyntaxNode
): void {
  const allTypes = [
    ...config.nodeTypes.functions,
    ...config.nodeTypes.classes,
    ...config.nodeTypes.interfaces,
    ...config.nodeTypes.types,
  ];

  let shouldExtract = false;
  let chunkType: ChunkType = "other";

  // Special handling for Elixir
  if (language === "elixir") {
    const elixirResult = isElixirDefinition(node);
    shouldExtract = elixirResult.isDefinition;
    chunkType = elixirResult.type;
  } else if (allTypes.includes(node.type)) {
    shouldExtract = true;
    chunkType = getChunkType(node.type, config);
  }

  if (shouldExtract) {
    // Use parent export_statement if present (to include 'export' keyword)
    const extractNode = (parentNode?.type === "export_statement") ? parentNode : node;
    const startLine = extractNode.startPosition.row;
    const endLine = extractNode.endPosition.row;
    const rangeKey = `${startLine}-${endLine}`;

    // Skip if we've already extracted this range
    if (visitedRanges.has(rangeKey)) {
      return;
    }
    visitedRanges.add(rangeKey);

    const content = sourceLines.slice(startLine, endLine + 1).join("\n").trim();

    if (content.length >= MIN_CHUNK_SIZE) {
      chunks.push({
        content,
        lineStart: startLine + 1,
        lineEnd: endLine + 1,
        chunkType,
      });
    }
    return; // Don't recurse into matched nodes
  }

  // Recurse into children
  for (const child of node.children) {
    extractChunksFromNode(child, sourceLines, config, language, chunks, visitedRanges, node);
  }
}

/**
 * Chunks code using Tree-Sitter AST parsing.
 * Returns null if Tree-Sitter is not available or fails, allowing fallback to regex.
 */
export async function chunkWithTreeSitter(
  content: string,
  filePath: string
): Promise<Chunk[] | null> {
  const language = getLanguageFromPath(filePath);
  if (!language) return null;

  const config = LANGUAGE_CONFIGS[language];
  if (!config) return null;

  try {
    const initialized = await initializeParser();
    if (!initialized || !treeSitterParser) return null;

    const lang = await loadLanguage(language);
    if (!lang) return null;

    treeSitterParser.setLanguage(lang);
    const tree = treeSitterParser.parse(content);
    const sourceLines = content.split("\n");
    const chunks: Chunk[] = [];
    const visitedRanges = new Set<string>();

    extractChunksFromNode(tree.rootNode, sourceLines, config, language, chunks, visitedRanges);

    // Sort chunks by line number
    chunks.sort((a, b) => a.lineStart - b.lineStart);

    // If we found meaningful chunks, return them
    if (chunks.length > 0) {
      return chunks;
    }

    return null; // Fall back to regex-based chunking
  } catch (error) {
    // Tree-sitter failed, return null to fall back
    return null;
  }
}

export function isTreeSitterAvailable(): boolean {
  return parserInitialized;
}

export { LANGUAGE_CONFIGS, getLanguageFromPath };
