# vg - Vector Grep

A fully local semantic search CLI for code. No cloud, no API keys, single binary.

## Overview

`vg` is a semantic grep alternative that understands what you mean, not just what you type. It runs entirely locally using Ollama or LM Studio for embeddings.

```bash
vg "where are database connections handled"
vg "authentication bugs"
vg "error handling for API calls"
```

## Tech Stack

| Component | Choice | Rationale |
|-----------|--------|-----------|
| Runtime | Bun | Fast, single binary compilation, TypeScript native |
| Language | TypeScript | Developer productivity, large ecosystem |
| Vector DB | LanceDB | Embedded, no server process, great TS support |
| Embeddings | Ollama / LM Studio | Users already have it, any model, GPU support |
| CLI | Commander.js | Standard Node.js CLI library |
| File watching | Bun.watch / chokidar | Built-in or battle-tested |
| Ignore patterns | ignore | Same patterns as .gitignore |

## Embedding Backend

vg requires **Ollama** or **LM Studio** for embeddings. Most AI/ML users already have one installed.

### Supported Backends

| Backend | API Endpoint | Auto-detect |
|---------|--------------|-------------|
| Ollama | `localhost:11434` | Yes |
| LM Studio | `localhost:1234` | Yes |

### Setup

```bash
# Option 1: Ollama
ollama pull nomic-embed-text
vg index

# Option 2: LM Studio
# Load any embedding model in LM Studio GUI
# Start local server (localhost:1234)
vg index
```

vg auto-detects which backend is running. Override with `--backend ollama` or `--backend lmstudio`.

### Why External Backend?
- **Already installed** - Most AI/ML users have Ollama or LM Studio
- **Model freedom** - Use any embedding model you want
- **GPU acceleration** - Metal/CUDA handled by backend
- **Smaller binary** - No ML runtime bundled in vg
- **Easy updates** - New models without updating vg

## Recommended Models

| Model (Ollama) | Size | Dims | Best For |
|----------------|------|------|----------|
| `nomic-embed-text` | 274MB | 768 | Good default |
| `mxbai-embed-large` | 670MB | 1024 | Higher quality |
| `qwen3-embedding:8b` | 8B | 4096 | Best quality (M1+/GPU) |
| `all-minilm` | 46MB | 384 | Minimal footprint |

For LM Studio, search "embedding" in the model browser and load any GGUF embedding model.

## Architecture

```
vg/
├── src/
│   ├── index.ts          # CLI entry point
│   ├── cli.ts            # Command definitions (Commander.js)
│   ├── config.ts         # Configuration management
│   ├── db/
│   │   ├── index.ts
│   │   ├── store.ts      # LanceDB vector store operations
│   │   └── schema.ts     # Table schema definitions
│   ├── embeddings/
│   │   ├── index.ts      # Backend auto-detection
│   │   ├── ollama.ts     # Ollama API client
│   │   └── lmstudio.ts   # LM Studio API client (OpenAI-compatible)
│   ├── indexer/
│   │   ├── index.ts
│   │   ├── walker.ts     # File discovery with .gitignore support
│   │   ├── chunker.ts    # Text chunking logic
│   │   └── sync.ts       # Incremental sync (hash-based)
│   ├── search/
│   │   ├── index.ts
│   │   └── query.ts      # Search & ranking logic
│   └── watcher/
│       └── index.ts      # File system watching
├── package.json
├── tsconfig.json
├── bunfig.toml
└── README.md
```

## Commands

### `vg <query>` - Search (default)
```bash
vg "authentication logic"
vg "database connection pooling" --limit 20
vg "error handling" --path src/
```

Options:
- `--limit, -n` - Max results (default: 10)
- `--path, -p` - Restrict search to path
- `--threshold, -t` - Minimum similarity score (default: 0.5)
- `--content, -c` - Show matching content snippets
- `--json` - Output as JSON

### `vg index` - Build/rebuild index
```bash
vg index                  # Index current directory
vg index --path ./src     # Index specific path
vg index --force          # Force full reindex
```

### `vg watch` - Watch for changes
```bash
vg watch                  # Watch and keep index updated
```

### `vg status` - Show index status
```bash
vg status                 # Show indexed files, model info, last sync
```

### `vg config` - Configuration
```bash
vg config show            # Show current config
vg config set model nomic-embed-text
vg config set backend ollama
```

## Index Storage

Index stored in `.vg/` directory:
```
.vg/
├── db/                   # LanceDB data
└── config.json           # Index configuration (model, backend, settings)
```

Add `.vg/` to `.gitignore`.

## Implementation Phases

### Phase 1: Core Search (MVP)
1. [ ] Project scaffolding with Bun + TypeScript
2. [ ] Ollama embedding client
3. [ ] LM Studio embedding client (OpenAI-compatible)
4. [ ] Backend auto-detection
5. [ ] LanceDB integration for vector storage
6. [ ] Basic file indexing (text files only)
7. [ ] Search command with similarity ranking
8. [ ] Respect `.gitignore` patterns

### Phase 2: Incremental Sync
1. [ ] SHA256 hash-based change detection
2. [ ] Incremental index updates (only changed files)
3. [ ] File deletion handling
4. [ ] `vg index` command with progress output

### Phase 3: Watch Mode
1. [ ] File system watcher
2. [ ] Debounced updates (batch rapid changes)
3. [ ] Background indexing

### Phase 4: Polish
1. [ ] Better output formatting (colors, line numbers)
2. [ ] Content snippet extraction
3. [ ] Path-based filtering
4. [ ] Custom ignore patterns (`.vgignore`)
5. [ ] First-run setup wizard

### Phase 5: Advanced (Future)
1. [ ] MCP server for AI agent integration
2. [ ] PDF/document support
3. [ ] Code-aware chunking (by function/class)

## Dependencies (package.json)

```json
{
  "name": "vg",
  "version": "0.1.0",
  "type": "module",
  "bin": {
    "vg": "./dist/vg"
  },
  "scripts": {
    "dev": "bun run src/index.ts",
    "build": "bun build src/index.ts --compile --outfile dist/vg",
    "test": "bun test"
  },
  "dependencies": {
    "@lancedb/lancedb": "^0.13.0",
    "commander": "^12.0.0",
    "ignore": "^5.3.0",
    "chalk": "^5.3.0",
    "ora": "^8.0.0"
  },
  "devDependencies": {
    "@types/bun": "latest",
    "typescript": "^5.0.0"
  }
}
```

## Build & Distribution

```bash
# Development
bun run dev "search query"

# Build single binary
bun build src/index.ts --compile --outfile dist/vg

# The binary is self-contained, no runtime needed
./dist/vg "search query"
```

Binary size: ~50-80MB (includes Bun runtime + LanceDB native bindings)

## API Details

### Ollama API
- **Endpoint**: `POST http://localhost:11434/api/embed`
- **Request**: `{"model": "nomic-embed-text", "input": ["text1", "text2"]}`
- **Response**: `{"embeddings": [[0.1, 0.2, ...], [0.3, 0.4, ...]]}`
- **Docs**: https://github.com/ollama/ollama/blob/main/docs/api.md

### LM Studio API (OpenAI-compatible)
- **Endpoint**: `POST http://localhost:1234/v1/embeddings`
- **Request**: `{"model": "loaded-model", "input": ["text1", "text2"]}`
- **Response**: `{"data": [{"embedding": [0.1, 0.2, ...]}, ...]}`
- **Docs**: https://lmstudio.ai/docs

## Comparison with mgrep

| Feature | vg | mgrep |
|---------|-----|-------|
| Local/Offline | Yes | No (cloud API) |
| Single binary | Yes | No (Node.js) |
| Auth required | No | Yes (OAuth) |
| Privacy | Code stays local | Uploaded to cloud |
| Setup | Just run it | Login + API key |
| Dependencies | Ollama/LM Studio | Node.js runtime |

## Success Criteria

- [ ] Index 10k files in < 60 seconds
- [ ] Search latency < 100ms
- [ ] Binary size < 100MB
- [ ] Memory usage < 500MB during indexing
- [ ] Works offline (after embedding backend setup)
- [ ] Auto-detect Ollama/LM Studio
