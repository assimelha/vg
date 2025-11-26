# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build and Run Commands

```bash
# Run development mode
bun run src/index.ts <query>

# Build single binary
bun run build

# Run tests
bun test
```

## Architecture Overview

vg is a semantic code search CLI that runs entirely locally using Ollama or LM Studio for embeddings. It uses LanceDB as an embedded vector database.

### Data Flow

1. **Indexing**: `FileWalker` (walker.ts) discovers files respecting .gitignore/.vgignore → `chunkTextAsync` (chunker.ts) splits content using Tree-Sitter or regex fallback → `EmbeddingClient` generates vectors → `VectorStore` (store.ts) persists to LanceDB in `.vg/db/`

2. **Search**: Query embedded via `EmbeddingClient` → `VectorStore.search()` performs vector similarity search → Results boosted/penalized by chunk type (functions +5%, tests -5%) → Optional AI answer generation via `generateAnswer()`

### Key Components

- **embeddings/**: Backend clients (`OllamaClient`, `LMStudioClient`) with shared `EmbeddingClient` interface. `detectBackend()` auto-detects available backend.

- **indexer/**: `IndexSyncer` orchestrates incremental sync with hash-based change detection. `chunkTextAsync()` tries Tree-Sitter first (tree-sitter-chunker.ts), falls back to regex patterns. Chunk deduplication via SHA256 hashes.

- **db/**: `VectorStore` wraps LanceDB operations. Schema defines `ChunkRecord` with `chunk_type` field for structural boosting.

- **server/**: HTTP server mode with file watching. Endpoints: `/search`, `/status`, `/index`, `/health`.

### Configuration

Config stored in `.vg/config.json`. Backend detection priority: explicit config → auto-detect (Ollama first, then LM Studio).

Environment variables:
- `VG_USE_TREE_SITTER=false` - Disable AST-based chunking

### Tree-Sitter Integration

WASM grammar files in `/grammars/` for TypeScript, JavaScript, Python, Rust, Go, Elixir. Tree-sitter-chunker.ts extracts semantic chunks (functions, classes, interfaces) with type metadata.

### CLI Structure

cli.ts defines all commands via Commander.js. Default command is search. Entry point is index.ts which just calls `program.parse()`.
