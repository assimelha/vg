import { VectorStore } from "../db";
import type { DetectionResult } from "../embeddings";
import { search } from "../search";
import { IndexSyncer } from "../indexer";
import { watch } from "fs";
import { join, relative } from "path";
import { FileWalker } from "../indexer/walker";

export interface ServerConfig {
  port: number;
  host: string;
  cwd: string;
  detection: DetectionResult;
  dimensions: number;
  enableWatch?: boolean;
  debounceMs?: number;
}

export interface ServerState {
  server: ReturnType<typeof Bun.serve> | null;
  store: VectorStore | null;
  watcher: ReturnType<typeof watch> | null;
  pendingFiles: Set<string>;
  isIndexing: boolean;
  debounceTimer: ReturnType<typeof setTimeout> | null;
}

const state: ServerState = {
  server: null,
  store: null,
  watcher: null,
  pendingFiles: new Set(),
  isIndexing: false,
  debounceTimer: null,
};

export async function startServer(config: ServerConfig): Promise<void> {
  const { port, host, cwd, detection, dimensions, enableWatch = true, debounceMs = 500 } = config;

  // Initialize store
  state.store = new VectorStore(cwd);
  await state.store.connect();
  await state.store.ensureTable(dimensions);

  // Start HTTP server
  state.server = Bun.serve({
    port,
    hostname: host,
    fetch: async (req) => {
      const url = new URL(req.url);

      // Health check
      if (url.pathname === "/health" && req.method === "GET") {
        return Response.json({ status: "ok", indexed: true });
      }

      // Search endpoint
      if (url.pathname === "/search" && req.method === "POST") {
        try {
          const body = await req.json();
          const { query, limit = 10, threshold = 0.3, pathFilter } = body;

          if (!query || typeof query !== "string") {
            return Response.json({ error: "Missing query" }, { status: 400 });
          }

          const results = await search(state.store!, detection.client, query, {
            limit,
            threshold,
            pathFilter,
          });

          return Response.json({ results });
        } catch (error) {
          return Response.json({ error: (error as Error).message }, { status: 500 });
        }
      }

      // Status endpoint
      if (url.pathname === "/status" && req.method === "GET") {
        const stats = await state.store!.getStats();
        return Response.json({
          fileCount: stats.fileCount,
          chunkCount: stats.chunkCount,
          backend: detection.backend,
          model: detection.model,
          watching: enableWatch,
        });
      }

      // Index endpoint (trigger manual sync)
      if (url.pathname === "/index" && req.method === "POST") {
        try {
          const body = await req.json().catch(() => ({}));
          const force = body.force === true;

          const syncer = new IndexSyncer(state.store!, detection.client, cwd);
          const stats = await syncer.sync(force);

          return Response.json({
            success: true,
            filesProcessed: stats.filesProcessed,
            filesSkipped: stats.filesSkipped,
            filesDeleted: stats.filesDeleted,
            chunksCreated: stats.chunksCreated,
          });
        } catch (error) {
          return Response.json({ error: (error as Error).message }, { status: 500 });
        }
      }

      return Response.json({ error: "Not found" }, { status: 404 });
    },
  });

  // Start file watcher if enabled
  if (enableWatch) {
    const walker = new FileWalker(cwd);
    await walker.loadGitignore();
    await walker.loadVgignore();

    state.watcher = watch(cwd, { recursive: true }, async (event, filename) => {
      if (!filename) return;

      // Skip .vg directory and common ignored paths
      if (filename.startsWith(".vg/") ||
          filename.startsWith(".git/") ||
          filename.startsWith("node_modules/") ||
          filename.includes("/.vg/") ||
          filename.includes("/.git/") ||
          filename.includes("/node_modules/")) {
        return;
      }

      // Check if file should be ignored
      const fullPath = join(cwd, filename);
      if (!walker.shouldInclude(filename, fullPath)) {
        return;
      }

      // Add to pending files
      state.pendingFiles.add(filename);

      // Debounce the indexing
      if (state.debounceTimer) {
        clearTimeout(state.debounceTimer);
      }

      state.debounceTimer = setTimeout(async () => {
        if (state.isIndexing || state.pendingFiles.size === 0) return;

        state.isIndexing = true;
        const filesToProcess = [...state.pendingFiles];
        state.pendingFiles.clear();

        try {
          const syncer = new IndexSyncer(state.store!, detection.client, cwd);
          await syncer.sync(false);
        } catch (error) {
          console.error("Watch sync error:", error);
        } finally {
          state.isIndexing = false;
        }
      }, debounceMs);
    });
  }

  console.log(`Server listening on http://${host}:${port}`);
}

export function stopServer(): void {
  if (state.debounceTimer) {
    clearTimeout(state.debounceTimer);
    state.debounceTimer = null;
  }

  if (state.watcher) {
    state.watcher.close();
    state.watcher = null;
  }

  if (state.server) {
    state.server.stop();
    state.server = null;
  }

  state.store = null;
  state.pendingFiles.clear();
  state.isIndexing = false;
}
