import { VectorStore } from "../db";
import type { ChunkRecord } from "../db";
import type { EmbeddingClient } from "../embeddings";
import { FileWalker, type FileInfo, type WalkerOptions } from "./walker";
import { chunkText, chunkTextAsync, computeHash, type Chunk } from "./chunker";

// Compute hash for chunk content to detect duplicates
function computeChunkHash(content: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(content);
  return hasher.digest("hex").slice(0, 16); // Use short hash
}

export interface SyncStats {
  filesProcessed: number;
  filesSkipped: number;
  filesDeleted: number;
  chunksCreated: number;
  chunksDeduped: number;
  errors: string[];
}

export interface SyncProgress {
  phase: "scanning" | "indexing" | "cleaning";
  current: number;
  total: number;
  currentFile?: string;
}

export type ProgressCallback = (progress: SyncProgress) => void;

export class IndexSyncer {
  private store: VectorStore;
  private client: EmbeddingClient;
  private rootDir: string;
  private batchSize: number;
  private walkerOptions: WalkerOptions;
  private seenChunkHashes: Set<string>;

  constructor(
    store: VectorStore,
    client: EmbeddingClient,
    rootDir: string,
    options: { batchSize?: number; include?: string[]; exclude?: string[] } = {}
  ) {
    this.store = store;
    this.client = client;
    this.rootDir = rootDir;
    this.batchSize = options.batchSize || 10;
    this.walkerOptions = {
      include: options.include,
      exclude: options.exclude,
    };
    this.seenChunkHashes = new Set();
  }

  async sync(
    force: boolean = false,
    onProgress?: ProgressCallback
  ): Promise<SyncStats> {
    // Reset deduplication set for each sync
    this.seenChunkHashes.clear();

    const stats: SyncStats = {
      filesProcessed: 0,
      filesSkipped: 0,
      filesDeleted: 0,
      chunksCreated: 0,
      chunksDeduped: 0,
      errors: [],
    };

    // Get existing indexed files
    const existingFiles = force ? new Map() : await this.store.getIndexedFiles();

    // Walk directory and collect files
    const walker = new FileWalker(this.rootDir, this.walkerOptions);
    await walker.loadGitignore();
    await walker.loadVgignore();

    onProgress?.({ phase: "scanning", current: 0, total: 0 });

    const files = await walker.collectFiles();

    onProgress?.({ phase: "scanning", current: files.length, total: files.length });

    // Determine which files need indexing
    const filesToIndex: FileInfo[] = [];
    const currentFilePaths = new Set<string>();

    for (const file of files) {
      currentFilePaths.add(file.relativePath);

      const content = await Bun.file(file.path).text();
      const hash = computeHash(content);

      if (existingFiles.get(file.relativePath) === hash) {
        stats.filesSkipped++;
      } else {
        filesToIndex.push(file);
      }
    }

    // Delete files that no longer exist
    onProgress?.({ phase: "cleaning", current: 0, total: existingFiles.size });

    let cleanCount = 0;
    for (const [filePath] of existingFiles) {
      if (!currentFilePaths.has(filePath)) {
        await this.store.deleteByFilePath(filePath);
        stats.filesDeleted++;
      }
      cleanCount++;
      onProgress?.({ phase: "cleaning", current: cleanCount, total: existingFiles.size });
    }

    // Index new/changed files
    const totalToIndex = filesToIndex.length;

    for (let i = 0; i < filesToIndex.length; i += this.batchSize) {
      const batch = filesToIndex.slice(i, i + this.batchSize);

      for (const file of batch) {
        onProgress?.({
          phase: "indexing",
          current: i + batch.indexOf(file) + 1,
          total: totalToIndex,
          currentFile: file.relativePath,
        });

        try {
          await this.indexFile(file, stats);
          stats.filesProcessed++;
        } catch (error) {
          stats.errors.push(`${file.relativePath}: ${error}`);
        }
      }
    }

    return stats;
  }

  private async indexFile(file: FileInfo, stats: SyncStats): Promise<void> {
    const content = await Bun.file(file.path).text();
    const fileHash = computeHash(content);

    // Delete existing chunks for this file (for updates)
    await this.store.deleteByFilePath(file.relativePath);

    // Chunk the content (try async Tree-Sitter first, fall back to sync regex)
    const allChunks = await chunkTextAsync(content, file.path);

    if (allChunks.length === 0) {
      return;
    }

    // Deduplicate chunks by content hash
    const uniqueChunks: Chunk[] = [];
    for (const chunk of allChunks) {
      const chunkHash = computeChunkHash(chunk.content);
      if (!this.seenChunkHashes.has(chunkHash)) {
        this.seenChunkHashes.add(chunkHash);
        uniqueChunks.push(chunk);
      } else {
        stats.chunksDeduped++;
      }
    }

    if (uniqueChunks.length === 0) {
      return;
    }

    // Generate embeddings for unique chunks only
    const texts = uniqueChunks.map((c) => c.content);
    const embeddings = await this.client.embed(texts);

    // Prepare records
    const records = uniqueChunks.map((chunk, idx) => ({
      id: `${file.relativePath}:${chunk.lineStart}-${chunk.lineEnd}`,
      file_path: file.relativePath,
      content: chunk.content,
      content_hash: fileHash,
      line_start: chunk.lineStart,
      line_end: chunk.lineEnd,
      chunk_type: chunk.chunkType,
      indexed_at: new Date().toISOString(),
      embedding: embeddings[idx],
    }));

    // Insert into store
    await this.store.insert(records);
    stats.chunksCreated += records.length;
  }

  async fullReindex(onProgress?: ProgressCallback): Promise<SyncStats> {
    // Delete all existing data
    await this.store.deleteAll();

    // Run sync
    return this.sync(true, onProgress);
  }
}
