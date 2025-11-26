# vg - Vector Grep

A fully local semantic search CLI for code. No cloud, no API keys.

```bash
vg "where are database connections handled"
vg "authentication bugs" -c               # Show code snippets
vg serve                                  # Run as HTTP server
```

## Features

- **Semantic search** - Find code by meaning, not just keywords
- **Fully local** - Runs entirely on your machine with Ollama or LM Studio
- **Server mode** - HTTP API with file watching for editor/agent integration
- **Smart chunking** - Tree-Sitter AST parsing for intelligent code splitting
- **Structural boosting** - Functions and classes ranked higher than comments
- **Deduplication** - Hash-based chunk deduplication during indexing

## Installation

```bash
# Clone and build
git clone https://github.com/yourusername/vg
cd vg
bun install
bun run build

# Or run directly
bun run src/index.ts <query>
```

## Prerequisites

vg requires **Ollama** or **LM Studio** for embeddings.

```bash
# Option 1: Ollama (recommended)
brew install ollama
ollama pull nomic-embed-text
ollama serve

# Option 2: LM Studio
# Download from https://lmstudio.ai
# Load an embedding model
# Start local server (port 1234)
```

## Usage

### Initialize

```bash
vg init                                   # Auto-detect backend, download default grammars, index
vg init --backend ollama --model mxbai-embed-large  # Specific model
vg init -i "**/*.ex,**/*.exs"             # Auto-detect grammars from file patterns
vg init --langs typescript,python,rust    # Manually specify language grammars
vg init --no-index                        # Just configure, skip indexing
```

When using `-i` (include patterns), vg automatically detects which languages are present and downloads only the needed grammars.

Available languages for `--langs`: typescript, tsx, javascript, python, rust, go, elixir, ruby, java, kotlin, swift, c, cpp

Default (without `-i` or `--langs`): typescript, tsx, javascript, python, rust, go

### Search

```bash
vg "authentication logic"                 # Basic search
vg "database connection" -n 20            # More results
vg "error handling" -p src/               # Restrict to path
vg "api endpoints" -c                     # Show content snippets
vg "user validation" --json               # JSON output
```

### Indexing

```bash
vg index                                  # Index current directory
vg index --force                          # Force full reindex
vg index -i "**/*.ts" -e "test/**"        # Include/exclude patterns
vg index --dry-run                        # Preview what would be indexed
vg index --dry-run -i "**/*.ex"           # Preview with patterns (shows needed grammars)
```

The `--dry-run` flag shows files by type and which grammars need to be downloaded.

### Server Mode

```bash
vg serve                                  # Start HTTP server (port 3721)
vg serve -p 8080                          # Custom port
vg serve --no-watch                       # Disable file watching
```

Server endpoints:
- `GET /health` - Health check
- `POST /search` - Search (body: `{query, limit, threshold, pathFilter}`)
- `GET /status` - Index status
- `POST /index` - Trigger reindex

### Other Commands

```bash
vg watch                                  # Watch for file changes
vg status                                 # Show index status
vg config show                            # Show configuration
vg config set model nomic-embed-text      # Set embedding model
vg onboard                                # Show setup guide
```

## Search Options

| Option | Description |
|--------|-------------|
| `-n, --limit <n>` | Max results (default: 10) |
| `-p, --path <path>` | Restrict search to path |
| `-t, --threshold <n>` | Minimum similarity (default: 0.1) |
| `-c, --content` | Show matching content |
| `--json` | Output as JSON |

## Configuration

Config stored in `.vg/config.json`:

```json
{
  "backend": "auto",
  "model": "nomic-embed-text",
  "ollamaUrl": "http://localhost:11434",
  "lmstudioUrl": "http://localhost:1234"
}
```

Environment variables:
- `VG_USE_TREE_SITTER=false` - Disable Tree-Sitter chunking

## How It Works

1. **Init**: Downloads Tree-Sitter WASM grammars to `.vg/grammars/`
2. **Indexing**: Walks codebase, chunks files using Tree-Sitter AST parsing, generates embeddings
3. **Storage**: Embeddings stored in LanceDB (embedded vector database in `.vg/db/`)
4. **Search**: Query is embedded and compared against stored chunks using cosine similarity
5. **Ranking**: Results boosted/penalized based on chunk type (functions +5%, test files -5%)

## Supported Languages (Tree-Sitter)

Tree-Sitter grammars are downloaded on `vg init`:
- TypeScript / TSX
- JavaScript / JSX
- Python
- Rust
- Go
- Elixir
- Ruby
- Java / Kotlin
- Swift
- C / C++

Other files fall back to regex-based chunking.

## Recommended Models

| Model | Size | Best For |
|-------|------|----------|
| `nomic-embed-text` | 274MB | Good default |
| `mxbai-embed-large` | 670MB | Higher quality |
| `all-minilm` | 46MB | Minimal footprint |

## Architecture

```
vg/
├── src/
│   ├── cli.ts              # Command definitions
│   ├── config.ts           # Configuration management
│   ├── db/                 # LanceDB vector store
│   ├── embeddings/         # Ollama/LM Studio clients
│   ├── indexer/            # File walking, chunking, sync
│   ├── search/             # Query logic
│   └── server/             # HTTP server mode
└── .vg/                    # Per-project storage (gitignored)
    ├── config.json         # Project config
    ├── db/                 # Vector database
    └── grammars/           # Tree-Sitter WASM files
```

## License

MIT
