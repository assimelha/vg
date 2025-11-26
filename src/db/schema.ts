import {
  Field,
  Float32,
  Int32,
  Utf8,
  FixedSizeList,
  Schema,
} from "apache-arrow";

export type ChunkType = "function" | "class" | "interface" | "type" | "other";

export interface ChunkRecord {
  id: string;
  file_path: string;
  content: string;
  content_hash: string;
  line_start: number;
  line_end: number;
  chunk_type: ChunkType;
  indexed_at: string;
  embedding?: number[];
}

export interface SearchResult {
  id: string;
  file_path: string;
  content: string;
  line_start: number;
  line_end: number;
  chunk_type: ChunkType;
  score: number;
}

export function createSchema(embeddingDimensions: number): Schema {
  return new Schema([
    new Field("id", new Utf8(), false),
    new Field("file_path", new Utf8(), false),
    new Field("content", new Utf8(), false),
    new Field("content_hash", new Utf8(), false),
    new Field("line_start", new Int32(), false),
    new Field("line_end", new Int32(), false),
    new Field("chunk_type", new Utf8(), false),
    new Field("indexed_at", new Utf8(), false),
    new Field(
      "vector",
      new FixedSizeList(embeddingDimensions, new Field("item", new Float32(), true)),
      false
    ),
  ]);
}
