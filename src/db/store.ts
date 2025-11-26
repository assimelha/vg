import * as lancedb from "@lancedb/lancedb";
import type { Table } from "@lancedb/lancedb";
import type { ChunkRecord, SearchResult } from "./schema";
import { getDbPath } from "../config";

const TABLE_NAME = "chunks";

export class VectorStore {
  private db: lancedb.Connection | null = null;
  private table: Table | null = null;
  private dbPath: string;
  private dimensions: number | null = null;

  constructor(cwd: string = process.cwd()) {
    this.dbPath = getDbPath(cwd);
  }

  async connect(): Promise<void> {
    this.db = await lancedb.connect(this.dbPath);
  }

  async ensureTable(embeddingDimensions: number): Promise<void> {
    if (!this.db) await this.connect();

    this.dimensions = embeddingDimensions;

    const tables = await this.db!.tableNames();

    if (tables.includes(TABLE_NAME)) {
      this.table = await this.db!.openTable(TABLE_NAME);

      // Check if dimensions match
      const schema = await this.table.schema();
      const vectorField = schema.fields.find((f: any) => f.name === "vector");
      if (vectorField) {
        const existingDims = (vectorField.type as any).listSize;
        if (existingDims && existingDims !== embeddingDimensions) {
          throw new Error(
            `Embedding dimensions mismatch: index has ${existingDims}, model produces ${embeddingDimensions}. Run 'vg index --force' to rebuild.`
          );
        }
      }
    }
  }

  async insert(records: Array<ChunkRecord & { embedding: number[] }>): Promise<void> {
    if (!this.db) await this.connect();

    const data = records.map((r) => ({
      id: r.id,
      file_path: r.file_path,
      content: r.content,
      content_hash: r.content_hash,
      line_start: r.line_start,
      line_end: r.line_end,
      chunk_type: r.chunk_type,
      indexed_at: r.indexed_at,
      vector: r.embedding,
    }));

    if (!this.table) {
      // Create table with first batch
      this.table = await this.db!.createTable(TABLE_NAME, data, { mode: "overwrite" });
    } else {
      await this.table.add(data);
    }
  }

  async search(queryEmbedding: number[], limit: number = 10, threshold: number = 0.0): Promise<SearchResult[]> {
    if (!this.table) {
      return [];
    }

    const results = await this.table
      .vectorSearch(queryEmbedding)
      .limit(limit * 2) // Fetch more for re-ranking
      .toArray();

    return results
      .map((r) => {
        let score = 1 - (r._distance || 0); // Convert distance to similarity
        const chunkType = (r.chunk_type as string) || "other";
        const filePath = r.file_path as string;

        // Structural boosting: functions and classes get a slight boost
        if (chunkType === "function" || chunkType === "class") {
          score *= 1.05; // 5% boost
        } else if (chunkType === "interface" || chunkType === "type") {
          score *= 1.02; // 2% boost
        }

        // Test file downweighting
        if (filePath.includes("test") || filePath.includes("spec") || filePath.includes("__test__")) {
          score *= 0.95; // 5% penalty
        }

        return {
          id: r.id as string,
          file_path: filePath,
          content: r.content as string,
          line_start: r.line_start as number,
          line_end: r.line_end as number,
          chunk_type: chunkType as any,
          score,
        };
      })
      .filter((r) => r.score >= threshold)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  async deleteByFilePath(filePath: string): Promise<void> {
    if (!this.table) return;
    await this.table.delete(`file_path = '${filePath.replace(/'/g, "''")}'`);
  }

  async deleteAll(): Promise<void> {
    if (!this.db) await this.connect();

    const tables = await this.db!.tableNames();
    if (tables.includes(TABLE_NAME)) {
      await this.db!.dropTable(TABLE_NAME);
    }
    this.table = null;
  }

  async getIndexedFiles(): Promise<Map<string, string>> {
    if (!this.table) {
      return new Map();
    }

    const results = await this.table
      .query()
      .select(["file_path", "content_hash"])
      .toArray();

    const fileHashes = new Map<string, string>();
    for (const r of results) {
      fileHashes.set(r.file_path as string, r.content_hash as string);
    }

    return fileHashes;
  }

  async getStats(): Promise<{ fileCount: number; chunkCount: number }> {
    if (!this.table) {
      return { fileCount: 0, chunkCount: 0 };
    }

    const results = await this.table.query().select(["file_path"]).toArray();

    const uniqueFiles = new Set(results.map((r) => r.file_path as string));

    return {
      fileCount: uniqueFiles.size,
      chunkCount: results.length,
    };
  }

  async close(): Promise<void> {
    // LanceDB connections don't need explicit closing
    this.db = null;
    this.table = null;
  }
}
