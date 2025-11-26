import type { ChunkType } from "../db/schema";
import { chunkWithTreeSitter } from "./tree-sitter-chunker";

export interface Chunk {
  content: string;
  lineStart: number;
  lineEnd: number;
  chunkType: ChunkType;
}

// Flag to enable/disable Tree-Sitter (can be controlled via env var)
const USE_TREE_SITTER = process.env.VG_USE_TREE_SITTER !== "false";

const MAX_CHUNK_SIZE = 2000; // characters
const MIN_CHUNK_SIZE = 50;
const OVERLAP = 100;

// Code block patterns for different languages with chunk type
interface PatternWithType {
  pattern: RegExp;
  type: ChunkType;
}

const CODE_BLOCK_PATTERNS: Record<string, PatternWithType[]> = {
  typescript: [
    { pattern: /^(export\s+)?(async\s+)?function\s+\w+/m, type: "function" },
    { pattern: /^(export\s+)?(const|let|var)\s+\w+\s*=\s*(async\s+)?\(/m, type: "function" },
    { pattern: /^(export\s+)?class\s+\w+/m, type: "class" },
    { pattern: /^(export\s+)?interface\s+\w+/m, type: "interface" },
    { pattern: /^(export\s+)?type\s+\w+/m, type: "type" },
  ],
  python: [
    { pattern: /^(async\s+)?def\s+\w+/m, type: "function" },
    { pattern: /^class\s+\w+/m, type: "class" },
  ],
  rust: [
    { pattern: /^(pub\s+)?(async\s+)?fn\s+\w+/m, type: "function" },
    { pattern: /^(pub\s+)?struct\s+\w+/m, type: "class" },
    { pattern: /^(pub\s+)?enum\s+\w+/m, type: "type" },
    { pattern: /^(pub\s+)?impl(\s+\w+)?/m, type: "class" },
    { pattern: /^(pub\s+)?trait\s+\w+/m, type: "interface" },
  ],
  go: [
    { pattern: /^func\s+(\(\w+\s+\*?\w+\)\s+)?\w+/m, type: "function" },
    { pattern: /^type\s+\w+\s+(struct|interface)/m, type: "type" },
  ],
  java: [
    { pattern: /^(public|private|protected)?\s*(static\s+)?(class|interface|enum)\s+\w+/m, type: "class" },
    { pattern: /^(public|private|protected)?\s*(static\s+)?[\w<>\[\]]+\s+\w+\s*\(/m, type: "function" },
  ],
};

function getLanguage(filePath: string): string | null {
  const ext = filePath.toLowerCase().slice(filePath.lastIndexOf("."));
  const langMap: Record<string, string> = {
    ".ts": "typescript",
    ".tsx": "typescript",
    ".js": "typescript",
    ".jsx": "typescript",
    ".mjs": "typescript",
    ".py": "python",
    ".rs": "rust",
    ".go": "go",
    ".java": "java",
    ".kt": "java",
  };
  return langMap[ext] || null;
}

export async function chunkTextAsync(content: string, filePath: string): Promise<Chunk[]> {
  const lines = content.split("\n");

  if (lines.length === 0) return [];

  // Try Tree-Sitter first if enabled
  if (USE_TREE_SITTER) {
    try {
      const treeSitterChunks = await chunkWithTreeSitter(content, filePath);
      if (treeSitterChunks && treeSitterChunks.length > 0) {
        // Split large chunks
        const result: Chunk[] = [];
        for (const chunk of treeSitterChunks) {
          if (chunk.content.length > MAX_CHUNK_SIZE) {
            const subChunks = chunkBySize(chunk.content.split("\n"), chunk.lineStart - 1, chunk.chunkType);
            result.push(...subChunks);
          } else {
            result.push(chunk);
          }
        }
        return result;
      }
    } catch {
      // Fall through to regex-based chunking
    }
  }

  // Fallback to regex-based chunking
  return chunkText(content, filePath);
}

export function chunkText(content: string, filePath: string): Chunk[] {
  const lines = content.split("\n");
  const chunks: Chunk[] = [];

  if (lines.length === 0) return chunks;

  const language = getLanguage(filePath);

  // For code files, try to chunk by semantic blocks
  if (language && CODE_BLOCK_PATTERNS[language]) {
    const codeChunks = chunkByCodeBlocks(content, lines, language);
    if (codeChunks.length > 0) {
      return codeChunks;
    }
  }

  // Fallback: chunk by size with overlap
  return chunkBySize(lines);
}

interface BlockStart {
  line: number;
  type: ChunkType;
}

function chunkByCodeBlocks(content: string, lines: string[], language: string): Chunk[] {
  const patterns = CODE_BLOCK_PATTERNS[language];
  const chunks: Chunk[] = [];

  // Find all block starts with their types
  const blockStarts: BlockStart[] = [];
  for (let i = 0; i < lines.length; i++) {
    for (const { pattern, type } of patterns) {
      if (pattern.test(lines[i])) {
        blockStarts.push({ line: i, type });
        break;
      }
    }
  }

  if (blockStarts.length === 0) {
    return [];
  }

  // Create chunks from blocks
  for (let i = 0; i < blockStarts.length; i++) {
    const start = blockStarts[i].line;
    const chunkType = blockStarts[i].type;
    const end = i < blockStarts.length - 1 ? blockStarts[i + 1].line - 1 : lines.length - 1;

    const chunkLines = lines.slice(start, end + 1);
    const chunkContent = chunkLines.join("\n").trim();

    if (chunkContent.length >= MIN_CHUNK_SIZE) {
      // If chunk is too large, split it
      if (chunkContent.length > MAX_CHUNK_SIZE) {
        const subChunks = chunkBySize(chunkLines, start, chunkType);
        chunks.push(...subChunks);
      } else {
        chunks.push({
          content: chunkContent,
          lineStart: start + 1,
          lineEnd: end + 1,
          chunkType,
        });
      }
    }
  }

  // Handle content before first block
  if (blockStarts[0].line > 0) {
    const preambleLines = lines.slice(0, blockStarts[0].line);
    const preambleContent = preambleLines.join("\n").trim();
    if (preambleContent.length >= MIN_CHUNK_SIZE) {
      chunks.unshift({
        content: preambleContent,
        lineStart: 1,
        lineEnd: blockStarts[0].line,
        chunkType: "other",
      });
    }
  }

  return chunks;
}

function chunkBySize(lines: string[], startLineOffset: number = 0, chunkType: ChunkType = "other"): Chunk[] {
  const chunks: Chunk[] = [];
  let currentChunk: string[] = [];
  let chunkStart = 0;
  let currentSize = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineSize = line.length + 1; // +1 for newline

    if (currentSize + lineSize > MAX_CHUNK_SIZE && currentChunk.length > 0) {
      // Save current chunk
      const content = currentChunk.join("\n").trim();
      if (content.length >= MIN_CHUNK_SIZE) {
        chunks.push({
          content,
          lineStart: startLineOffset + chunkStart + 1,
          lineEnd: startLineOffset + i,
          chunkType,
        });
      }

      // Start new chunk with overlap
      const overlapLines = Math.min(3, currentChunk.length);
      currentChunk = currentChunk.slice(-overlapLines);
      chunkStart = i - overlapLines;
      currentSize = currentChunk.join("\n").length;
    }

    currentChunk.push(line);
    currentSize += lineSize;
  }

  // Don't forget the last chunk
  if (currentChunk.length > 0) {
    const content = currentChunk.join("\n").trim();
    if (content.length >= MIN_CHUNK_SIZE) {
      chunks.push({
        content,
        lineStart: startLineOffset + chunkStart + 1,
        lineEnd: startLineOffset + lines.length,
        chunkType,
      });
    }
  }

  return chunks;
}

export function computeHash(content: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(content);
  return hasher.digest("hex");
}
