import { watch, statSync } from "fs";
import { relative, join } from "path";
import ignore, { type Ignore } from "ignore";
import { existsSync } from "fs";
import { VectorStore } from "../db";
import type { EmbeddingClient } from "../embeddings";
import { chunkText, computeHash } from "../indexer/chunker";

export interface WatcherOptions {
  debounceMs: number;
  onIndexStart?: () => void;
  onIndexComplete?: (filesProcessed: number) => void;
  onError?: (error: Error) => void;
}

const DEFAULT_OPTIONS: WatcherOptions = {
  debounceMs: 500,
};

export class FileWatcher {
  private rootDir: string;
  private store: VectorStore;
  private client: EmbeddingClient;
  private options: WatcherOptions;
  private ig: Ignore;
  private pendingFiles: Set<string> = new Set();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private watcher: ReturnType<typeof watch> | null = null;
  private isIndexing: boolean = false;

  constructor(
    rootDir: string,
    store: VectorStore,
    client: EmbeddingClient,
    options: Partial<WatcherOptions> = {}
  ) {
    this.rootDir = rootDir;
    this.store = store;
    this.client = client;
    this.options = { ...DEFAULT_OPTIONS, ...options };
    this.ig = ignore();
  }

  async start(): Promise<void> {
    // Load ignore patterns
    await this.loadIgnorePatterns();

    // Start watching
    this.watcher = watch(
      this.rootDir,
      { recursive: true },
      (event, filename) => {
        if (filename) {
          this.handleFileChange(filename);
        }
      }
    );
  }

  stop(): void {
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private async loadIgnorePatterns(): Promise<void> {
    const alwaysIgnore = [
      ".git",
      ".vg",
      "node_modules",
      "dist",
      "build",
      "*.lock",
    ];
    this.ig.add(alwaysIgnore);

    const gitignorePath = join(this.rootDir, ".gitignore");
    if (existsSync(gitignorePath)) {
      const content = await Bun.file(gitignorePath).text();
      this.ig.add(content);
    }

    const vgignorePath = join(this.rootDir, ".vgignore");
    if (existsSync(vgignorePath)) {
      const content = await Bun.file(vgignorePath).text();
      this.ig.add(content);
    }
  }

  private handleFileChange(filename: string): void {
    // Normalize path
    const relativePath = filename.replace(/\\/g, "/");

    // Check if should ignore
    if (this.ig.ignores(relativePath)) {
      return;
    }

    // Add to pending files
    this.pendingFiles.add(relativePath);

    // Debounce processing
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }

    this.debounceTimer = setTimeout(() => {
      this.processPendingFiles();
    }, this.options.debounceMs);
  }

  private async processPendingFiles(): Promise<void> {
    if (this.isIndexing || this.pendingFiles.size === 0) {
      return;
    }

    this.isIndexing = true;
    const filesToProcess = new Set(this.pendingFiles);
    this.pendingFiles.clear();

    this.options.onIndexStart?.();

    let filesProcessed = 0;

    for (const relativePath of filesToProcess) {
      const fullPath = join(this.rootDir, relativePath);

      try {
        if (existsSync(fullPath)) {
          // Check if it's a file (not a directory)
          const stats = statSync(fullPath);
          if (stats.isFile()) {
            // File was created or modified
            await this.indexFile(fullPath, relativePath);
            filesProcessed++;
          }
          // Skip directories silently
        } else {
          // File was deleted
          await this.store.deleteByFilePath(relativePath);
          filesProcessed++;
        }
      } catch (error) {
        this.options.onError?.(error as Error);
      }
    }

    this.isIndexing = false;
    this.options.onIndexComplete?.(filesProcessed);

    // Process any files that came in while we were indexing
    if (this.pendingFiles.size > 0) {
      this.processPendingFiles();
    }
  }

  private async indexFile(fullPath: string, relativePath: string): Promise<void> {
    const content = await Bun.file(fullPath).text();
    const fileHash = computeHash(content);

    // Delete existing chunks
    await this.store.deleteByFilePath(relativePath);

    // Chunk and embed
    const chunks = chunkText(content, fullPath);
    if (chunks.length === 0) return;

    const texts = chunks.map((c) => c.content);
    const embeddings = await this.client.embed(texts);

    const records = chunks.map((chunk, idx) => ({
      id: `${relativePath}:${chunk.lineStart}-${chunk.lineEnd}`,
      file_path: relativePath,
      content: chunk.content,
      content_hash: fileHash,
      line_start: chunk.lineStart,
      line_end: chunk.lineEnd,
      indexed_at: new Date().toISOString(),
      embedding: embeddings[idx],
    }));

    await this.store.insert(records);
  }
}
