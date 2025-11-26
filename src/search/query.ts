import type { VectorStore, SearchResult } from "../db";
import type { EmbeddingClient } from "../embeddings";

export interface SearchOptions {
  limit: number;
  threshold: number;
  pathFilter?: string;
}

export async function search(
  store: VectorStore,
  client: EmbeddingClient,
  query: string,
  options: SearchOptions
): Promise<SearchResult[]> {
  // Generate query embedding
  const queryEmbedding = await client.embedSingle(query);

  // Search the store
  let results = await store.search(queryEmbedding, options.limit * 2, options.threshold);

  // Apply path filter if specified
  if (options.pathFilter) {
    const filterPath = options.pathFilter.toLowerCase();
    results = results.filter((r) =>
      r.file_path.toLowerCase().startsWith(filterPath) ||
      r.file_path.toLowerCase().includes(`/${filterPath}`)
    );
  }

  // Limit results
  return results.slice(0, options.limit);
}
