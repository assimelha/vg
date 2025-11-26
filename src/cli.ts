import { Command } from "commander";
import ora from "ora";
import chalk from "chalk";
import cliProgress from "cli-progress";
import { loadConfig, saveConfig, isInitialized, getVgDir } from "./config";
import { VectorStore } from "./db";
import { detectBackend, getBackendSetupInstructions } from "./embeddings";
import { IndexSyncer } from "./indexer";
import { search } from "./search";
import { FileWatcher } from "./watcher";
import {
  formatSearchResults,
  formatJson,
  formatStats,
  formatError,
  formatSuccess,
} from "./format";
import { existsSync, mkdirSync } from "fs";
import { join } from "path";
import { startServer, stopServer } from "./server";
import { downloadGrammars, grammarsExist, DEFAULT_GRAMMARS, getAllAvailableLanguages } from "./indexer/grammars";

const program = new Command();

program
  .name("vg")
  .description("Vector grep - semantic search for code")
  .version("0.0.1")
  .enablePositionalOptions();

// Default command: search
program
  .argument("[query]", "Search query")
  .option("-n, --limit <number>", "Maximum results", "10")
  .option("-t, --threshold <number>", "Minimum similarity score (0-1)", "0.1")
  .option("-p, --path <path>", "Filter results by path")
  .option("-c, --content", "Show content snippets", false)
  .option("--json", "Output as JSON", false)
  .option("--backend <backend>", "Force backend (ollama|lmstudio)")
  .option("--model <model>", "Embedding model to use")
  .action(async (query, options) => {
    if (!query) {
      program.help();
      return;
    }

    const cwd = process.cwd();

    if (!isInitialized(cwd)) {
      console.error(formatError("No index found. Run 'vg index' first."));
      process.exit(1);
    }

    const config = await loadConfig(cwd);

    if (options.backend) {
      config.backend = options.backend;
    }
    if (options.model) {
      config.model = options.model;
    }

    const spinner = ora("Connecting to backend...").start();

    try {
      const detection = await detectBackend(config);

      if (!detection) {
        spinner.fail("No embedding backend found");
        console.error("\n" + getBackendSetupInstructions());
        process.exit(1);
      }

      spinner.text = "Searching...";

      const store = new VectorStore(cwd);
      await store.connect();
      await store.ensureTable(config.embeddingDimensions || 768);

      const results = await search(store, detection.client, query, {
        limit: parseInt(options.limit),
        threshold: parseFloat(options.threshold),
        pathFilter: options.path,
      });

      spinner.stop();

      if (options.json) {
        console.log(formatJson(results));
      } else {
        console.log(formatSearchResults(results, { showContent: options.content }));
      }
    } catch (error) {
      spinner.fail("Search failed");
      console.error(formatError((error as Error).message));
      process.exit(1);
    }
  });

// Init command
program
  .command("init")
  .description("Initialize vg in current directory")
  .option("--backend <backend>", "Backend to use (ollama|lmstudio|auto)", "auto")
  .option("--model <model>", "Embedding model to use")
  .option("--langs <languages>", `Languages for Tree-Sitter (comma-separated). Available: ${getAllAvailableLanguages().join(", ")}`)
  .option("-i, --include <patterns>", "Only index files matching patterns (comma-separated globs)")
  .option("-e, --exclude <patterns>", "Exclude files matching patterns (comma-separated globs)")
  .option("--no-index", "Skip initial indexing")
  .action(async (options) => {
    const cwd = process.cwd();

    if (isInitialized(cwd)) {
      const config = await loadConfig(cwd);
      console.log(chalk.yellow("Already initialized"));
      console.log(`  ${chalk.dim("backend:")} ${config.backend}`);
      console.log(`  ${chalk.dim("model:")}   ${config.model}`);
      console.log("");
      console.log(chalk.dim("Run 'vg index' to update the index, or 'vg index -f' to rebuild."));
      return;
    }

    const spinner = ora("Detecting embedding backend...").start();

    try {
      // Create .vg directory
      const vgDir = getVgDir(cwd);
      mkdirSync(vgDir, { recursive: true });

      // Initial config
      const initialConfig: any = {
        backend: options.backend,
      };
      if (options.model) {
        initialConfig.model = options.model;
      }

      await saveConfig(initialConfig, cwd);
      const config = await loadConfig(cwd);

      const detection = await detectBackend(config);

      if (!detection) {
        spinner.fail("No embedding backend found");
        console.error("\n" + getBackendSetupInstructions());
        // Clean up
        const fs = await import("fs");
        fs.rmSync(vgDir, { recursive: true });
        process.exit(1);
      }

      // Get embedding dimensions
      spinner.text = "Testing embedding model...";
      const testEmbed = await detection.client.embedSingle("test");
      const dimensions = testEmbed.length;

      // Save full config
      await saveConfig({
        backend: detection.backend,
        model: detection.model,
        embeddingDimensions: dimensions,
      }, cwd);

      spinner.succeed(`Initialized with ${detection.backend} (model: ${detection.model}, ${dimensions}d)`);

      // Determine which grammars to download
      let languages: string[];

      if (options.langs) {
        // Explicit --langs takes precedence
        languages = options.langs.split(",").map((l: string) => l.trim().toLowerCase());
      } else if (options.include) {
        // Auto-detect from include patterns by scanning files
        const { FileWalker } = await import("./indexer/walker");
        const includePatterns = options.include.split(",").map((p: string) => p.trim());
        const excludePatterns = options.exclude ? options.exclude.split(",").map((p: string) => p.trim()) : undefined;

        const walker = new FileWalker(cwd, { include: includePatterns, exclude: excludePatterns });
        await walker.loadGitignore();
        await walker.loadVgignore();
        const files = await walker.collectFiles();

        // Map extensions to languages
        const extToLang: Record<string, string> = {
          ".ts": "typescript", ".tsx": "tsx", ".js": "javascript", ".jsx": "javascript", ".mjs": "javascript",
          ".py": "python", ".rs": "rust", ".go": "go", ".ex": "elixir", ".exs": "elixir",
          ".rb": "ruby", ".java": "java", ".kt": "kotlin", ".swift": "swift",
          ".c": "c", ".h": "c", ".cpp": "cpp", ".cc": "cpp", ".cxx": "cpp", ".hpp": "cpp",
        };

        const detectedLangs = new Set<string>();
        for (const file of files) {
          const ext = file.relativePath.slice(file.relativePath.lastIndexOf("."));
          const lang = extToLang[ext];
          if (lang && getAllAvailableLanguages().includes(lang)) {
            detectedLangs.add(lang);
          }
        }
        languages = [...detectedLangs];
        if (languages.length === 0) {
          languages = DEFAULT_GRAMMARS;
        }
      } else {
        languages = DEFAULT_GRAMMARS;
      }

      // Download Tree-Sitter grammars
      const grammarSpinner = ora(`Downloading Tree-Sitter grammars (${languages.join(", ")})...`).start();
      try {
        const result = await downloadGrammars(cwd, languages, (progress) => {
          grammarSpinner.text = `Downloading grammars... ${progress.current}/${progress.total}`;
        });
        if (result.failed.length > 0) {
          grammarSpinner.warn(`Downloaded ${result.downloaded} grammars (${result.failed.length} failed)`);
        } else {
          grammarSpinner.succeed(`Downloaded ${result.downloaded} Tree-Sitter grammars`);
        }
      } catch (error) {
        grammarSpinner.warn("Failed to download grammars (will use regex chunking)");
      }

      console.log("");
      console.log(`  ${chalk.dim("Config saved to:")} .vg/config.json`);
      console.log(`  ${chalk.dim("Index stored in:")} .vg/db/`);
      console.log(`  ${chalk.dim("Grammars in:")}     .vg/grammars/`);
      console.log("");

      // Add .vg to .gitignore if it exists and doesn't have it
      const gitignorePath = join(cwd, ".gitignore");
      if (existsSync(gitignorePath)) {
        const gitignore = await Bun.file(gitignorePath).text();
        if (!gitignore.includes(".vg")) {
          await Bun.write(gitignorePath, gitignore.trimEnd() + "\n.vg/\n");
          console.log(chalk.dim("  Added .vg/ to .gitignore"));
        }
      }

      if (options.index !== false) {
        console.log("");
        // Run indexing
        const store = new VectorStore(cwd);
        await store.connect();
        await store.ensureTable(dimensions);

        const includePatterns = options.include ? options.include.split(",").map((p: string) => p.trim()) : undefined;
        const excludePatterns = options.exclude ? options.exclude.split(",").map((p: string) => p.trim()) : undefined;

        const syncer = new IndexSyncer(store, detection.client, cwd, {
          include: includePatterns,
          exclude: excludePatterns,
        });

        let progressBar: cliProgress.SingleBar | null = null;
        const indexSpinner = ora("Scanning files...").start();

        const stats = await syncer.sync(false, (progress) => {
          switch (progress.phase) {
            case "scanning":
              indexSpinner.text = `Scanning... ${progress.total} files found`;
              break;
            case "indexing":
              if (!progressBar) {
                indexSpinner.stop();
                progressBar = new cliProgress.SingleBar({
                  format: `Indexing |${chalk.cyan("{bar}")}| {percentage}% | {value}/{total} files`,
                  barCompleteChar: "█",
                  barIncompleteChar: "░",
                  hideCursor: true,
                  clearOnComplete: true,
                  barsize: 30,
                });
                progressBar.start(progress.total, 0);
              }
              progressBar.update(progress.current);
              break;
          }
        });

        if (progressBar) {
          progressBar.stop();
        }

        await saveConfig({ lastIndexed: new Date().toISOString() }, cwd);

        console.log(chalk.green("✔") + ` Indexed ${stats.filesProcessed} files (${stats.chunksCreated} chunks)`);
      } else {
        console.log(chalk.dim("Run 'vg index' to build the search index."));
      }
    } catch (error) {
      spinner.fail("Initialization failed");
      console.error(formatError((error as Error).message));
      process.exit(1);
    }
  });

// Index command
program
  .command("index")
  .description("Build or update the search index")
  .option("-f, --force", "Force full reindex", false)
  .option("-i, --include <patterns>", "Only index files matching patterns (comma-separated globs)")
  .option("-e, --exclude <patterns>", "Exclude files matching patterns (comma-separated globs)")
  .option("--dry-run", "Show what would be indexed without actually indexing", false)
  .option("--backend <backend>", "Force backend (ollama|lmstudio)")
  .option("--model <model>", "Embedding model to use")
  .action(async (options) => {
    const cwd = process.cwd();

    // Check if vg is initialized
    if (!isInitialized(cwd)) {
      console.error(formatError("vg is not initialized in this directory."));
      console.error(chalk.dim("\nRun 'vg init' first to set up vg."));
      process.exit(1);
    }

    const config = await loadConfig(cwd);

    if (options.backend) {
      config.backend = options.backend;
    }
    if (options.model) {
      config.model = options.model;
    }

    const includePatterns = options.include ? options.include.split(",").map((p: string) => p.trim()) : undefined;
    const excludePatterns = options.exclude ? options.exclude.split(",").map((p: string) => p.trim()) : undefined;

    // Handle dry-run mode
    if (options.dryRun) {
      const { FileWalker } = await import("./indexer/walker");
      const { getInstalledGrammars, AVAILABLE_GRAMMARS } = await import("./indexer/grammars");
      const spinner = ora("Scanning files...").start();

      try {
        const walker = new FileWalker(cwd, {
          include: includePatterns,
          exclude: excludePatterns,
        });
        await walker.loadGitignore();
        await walker.loadVgignore();
        const files = await walker.collectFiles();

        spinner.succeed(`Found ${files.length} files to index`);

        // Group by extension
        const byExt: Record<string, string[]> = {};
        for (const file of files) {
          const ext = file.relativePath.slice(file.relativePath.lastIndexOf(".")) || "(no ext)";
          if (!byExt[ext]) byExt[ext] = [];
          byExt[ext].push(file.relativePath);
        }

        console.log("");
        console.log(chalk.bold("Files by type:"));
        const sortedExts = Object.entries(byExt).sort((a, b) => b[1].length - a[1].length);
        for (const [ext, extFiles] of sortedExts) {
          console.log(`  ${chalk.dim(ext.padEnd(10))} ${extFiles.length} files`);
        }

        // Check which grammars are needed vs installed
        const extToLang: Record<string, string> = {
          ".ts": "typescript",
          ".tsx": "tsx",
          ".js": "javascript",
          ".jsx": "javascript",
          ".mjs": "javascript",
          ".py": "python",
          ".rs": "rust",
          ".go": "go",
          ".ex": "elixir",
          ".exs": "elixir",
          ".rb": "ruby",
          ".java": "java",
          ".kt": "kotlin",
          ".swift": "swift",
          ".c": "c",
          ".h": "c",
          ".cpp": "cpp",
          ".cc": "cpp",
          ".cxx": "cpp",
          ".hpp": "cpp",
        };

        const neededLangs = new Set<string>();
        for (const ext of Object.keys(byExt)) {
          const lang = extToLang[ext];
          if (lang && AVAILABLE_GRAMMARS[lang]) {
            neededLangs.add(lang);
          }
        }

        const installedGrammars = new Set(getInstalledGrammars(cwd));
        const missingGrammars = [...neededLangs].filter(lang => !installedGrammars.has(lang));

        if (missingGrammars.length > 0) {
          console.log("");
          console.log(chalk.bold("Grammars to download:"));
          for (const lang of missingGrammars) {
            console.log(`  ${chalk.yellow("↓")} ${lang}`);
          }
        }

        if (neededLangs.size > 0) {
          const installed = [...neededLangs].filter(lang => installedGrammars.has(lang));
          if (installed.length > 0) {
            console.log("");
            console.log(chalk.bold("Grammars installed:"));
            for (const lang of installed) {
              console.log(`  ${chalk.green("✓")} ${lang}`);
            }
          }
        }

        console.log("");
        console.log(chalk.bold("Files:"));
        for (const file of files.slice(0, 50)) {
          console.log(`  ${chalk.dim(file.relativePath)}`);
        }
        if (files.length > 50) {
          console.log(chalk.dim(`  ... and ${files.length - 50} more`));
        }

        console.log("");
        console.log(chalk.dim("Run without --dry-run to index these files."));
      } catch (error) {
        spinner.fail("Scan failed");
        console.error(formatError((error as Error).message));
        process.exit(1);
      }
      return;
    }

    const spinner = ora("Connecting to embedding backend...").start();

    try {
      const detection = await detectBackend(config);

      if (!detection) {
        spinner.fail("No embedding backend found");
        console.error("\n" + getBackendSetupInstructions());
        process.exit(1);
      }

      spinner.succeed(`Connected to ${detection.backend} (model: ${detection.model})`);

      // Get embedding dimensions from a test embedding
      spinner.start("Detecting embedding dimensions...");
      const testEmbed = await detection.client.embedSingle("test");
      const dimensions = testEmbed.length;
      spinner.succeed(`Embedding dimensions: ${dimensions}`);

      // Save config
      await saveConfig({
        backend: detection.backend,
        model: detection.model,
        embeddingDimensions: dimensions,
      }, cwd);

      // Create store and syncer
      const store = new VectorStore(cwd);
      await store.connect();

      if (options.force) {
        spinner.start("Clearing existing index...");
        await store.deleteAll();
        spinner.succeed("Index cleared");
      }

      await store.ensureTable(dimensions);

      const syncer = new IndexSyncer(store, detection.client, cwd, {
        include: includePatterns,
        exclude: excludePatterns,
      });

      spinner.start("Scanning files...");

      let progressBar: cliProgress.SingleBar | null = null;

      const stats = await syncer.sync(options.force, (progress) => {
        switch (progress.phase) {
          case "scanning":
            spinner.text = `Scanning... ${progress.total} files found`;
            break;
          case "cleaning":
            spinner.text = `Cleaning old entries... ${progress.current}/${progress.total}`;
            break;
          case "indexing":
            if (!progressBar) {
              spinner.stop();
              progressBar = new cliProgress.SingleBar({
                format: `Indexing |${chalk.cyan("{bar}")}| {percentage}% | {value}/{total} files | {filename}`,
                barCompleteChar: "█",
                barIncompleteChar: "░",
                hideCursor: true,
                clearOnComplete: true,
                barsize: 30,
              });
              progressBar.start(progress.total, 0, { filename: "" });
            }
            const filename = progress.currentFile
              ? (progress.currentFile.length > 40
                  ? "..." + progress.currentFile.slice(-37)
                  : progress.currentFile)
              : "";
            progressBar.update(progress.current, { filename });
            break;
        }
      });

      if (progressBar) {
        progressBar.stop();
      }

      // Update last indexed time
      await saveConfig({ lastIndexed: new Date().toISOString() }, cwd);

      console.log(chalk.green("✔") + " Indexing complete");

      console.log("");
      console.log(`  ${chalk.dim("Files processed:")} ${stats.filesProcessed}`);
      console.log(`  ${chalk.dim("Files skipped:")}   ${stats.filesSkipped}`);
      console.log(`  ${chalk.dim("Files deleted:")}   ${stats.filesDeleted}`);
      console.log(`  ${chalk.dim("Chunks created:")}  ${stats.chunksCreated}`);
      if (stats.chunksDeduped > 0) {
        console.log(`  ${chalk.dim("Chunks deduped:")}  ${stats.chunksDeduped}`);
      }

      if (stats.errors.length > 0) {
        console.log("");
        console.log(chalk.yellow(`  ${stats.errors.length} errors occurred:`));
        for (const error of stats.errors.slice(0, 5)) {
          console.log(chalk.dim(`    - ${error}`));
        }
        if (stats.errors.length > 5) {
          console.log(chalk.dim(`    ... and ${stats.errors.length - 5} more`));
        }
      }
    } catch (error) {
      spinner.fail("Indexing failed");
      console.error(formatError((error as Error).message));
      process.exit(1);
    }
  });

// Watch command
program
  .command("watch")
  .description("Watch for file changes and update index")
  .option("--backend <backend>", "Force backend (ollama|lmstudio)")
  .option("--model <model>", "Embedding model to use")
  .action(async (options) => {
    const cwd = process.cwd();

    if (!isInitialized(cwd)) {
      console.error(formatError("No index found. Run 'vg index' first."));
      process.exit(1);
    }

    const config = await loadConfig(cwd);

    if (options.backend) {
      config.backend = options.backend;
    }
    if (options.model) {
      config.model = options.model;
    }

    const spinner = ora("Connecting to backend...").start();

    try {
      const detection = await detectBackend(config);

      if (!detection) {
        spinner.fail("No embedding backend found");
        console.error("\n" + getBackendSetupInstructions());
        process.exit(1);
      }

      spinner.succeed(`Connected to ${detection.backend}`);

      const store = new VectorStore(cwd);
      await store.connect();
      await store.ensureTable(config.embeddingDimensions || 768);

      const watcher = new FileWatcher(cwd, store, detection.client, {
        debounceMs: 500,
        onIndexStart: () => {
          process.stdout.write(chalk.dim("Indexing changes..."));
        },
        onIndexComplete: (count) => {
          console.log(chalk.dim(` ${count} files updated`));
        },
        onError: (error) => {
          console.error(chalk.red(`Error: ${error.message}`));
        },
      });

      await watcher.start();

      console.log(chalk.green("Watching for changes..."));
      console.log(chalk.dim("Press Ctrl+C to stop\n"));

      // Handle graceful shutdown
      process.on("SIGINT", () => {
        console.log("\n" + chalk.dim("Stopping watcher..."));
        watcher.stop();
        process.exit(0);
      });

      // Keep process alive
      await new Promise(() => {});
    } catch (error) {
      spinner.fail("Watch failed");
      console.error(formatError((error as Error).message));
      process.exit(1);
    }
  });

// Serve command
program
  .command("serve")
  .description("Start HTTP server with live file watching")
  .option("-p, --port <number>", "Server port", "3721")
  .option("-H, --host <host>", "Server host", "127.0.0.1")
  .option("--no-watch", "Disable file watching")
  .option("--backend <backend>", "Force backend (ollama|lmstudio)")
  .option("--model <model>", "Embedding model to use")
  .action(async (options) => {
    const cwd = process.cwd();

    if (!isInitialized(cwd)) {
      console.error(formatError("No index found. Run 'vg index' first."));
      process.exit(1);
    }

    const config = await loadConfig(cwd);

    if (options.backend) {
      config.backend = options.backend;
    }
    if (options.model) {
      config.model = options.model;
    }

    const spinner = ora("Connecting to backend...").start();

    try {
      const detection = await detectBackend(config);

      if (!detection) {
        spinner.fail("No embedding backend found");
        console.error("\n" + getBackendSetupInstructions());
        process.exit(1);
      }

      spinner.succeed(`Connected to ${detection.backend}`);

      const port = parseInt(options.port);
      const host = options.host;

      await startServer({
        port,
        host,
        cwd,
        detection,
        dimensions: config.embeddingDimensions || 768,
        enableWatch: options.watch !== false,
      });

      console.log(chalk.green(`✔ Server running at http://${host}:${port}`));
      if (options.watch !== false) {
        console.log(chalk.dim("  File watching enabled"));
      }
      console.log(chalk.dim("  Press Ctrl+C to stop\n"));

      console.log(chalk.bold("Endpoints:"));
      console.log(`  ${chalk.dim("POST")} /search   - Search the index`);
      console.log(`  ${chalk.dim("GET")}  /status   - Get index status`);
      console.log(`  ${chalk.dim("POST")} /index    - Trigger re-indexing`);
      console.log(`  ${chalk.dim("GET")}  /health   - Health check`);

      // Handle graceful shutdown
      process.on("SIGINT", () => {
        console.log("\n" + chalk.dim("Stopping server..."));
        stopServer();
        process.exit(0);
      });

      // Keep process alive
      await new Promise(() => {});
    } catch (error) {
      spinner.fail("Server failed to start");
      console.error(formatError((error as Error).message));
      process.exit(1);
    }
  });

// Status command
program
  .command("status")
  .description("Show index status")
  .action(async () => {
    const cwd = process.cwd();

    if (!isInitialized(cwd)) {
      console.error(formatError("No index found. Run 'vg index' first."));
      process.exit(1);
    }

    try {
      const config = await loadConfig(cwd);
      const store = new VectorStore(cwd);
      await store.connect();

      try {
        await store.ensureTable(config.embeddingDimensions || 768);
      } catch {
        // Table might not exist yet
      }

      const stats = await store.getStats();

      console.log(
        formatStats({
          fileCount: stats.fileCount,
          chunkCount: stats.chunkCount,
          backend: config.backend,
          model: config.model,
          lastIndexed: config.lastIndexed,
        })
      );
    } catch (error) {
      console.error(formatError((error as Error).message));
      process.exit(1);
    }
  });

// Config command
program
  .command("config")
  .description("Manage configuration")
  .argument("[action]", "Action: show, set, get")
  .argument("[key]", "Config key")
  .argument("[value]", "Config value")
  .action(async (action, key, value) => {
    const cwd = process.cwd();
    const config = await loadConfig(cwd);

    if (!action || action === "show") {
      console.log(chalk.bold("vg configuration\n"));
      console.log(`  ${chalk.dim("backend:")}     ${config.backend}`);
      console.log(`  ${chalk.dim("model:")}       ${config.model}`);
      console.log(`  ${chalk.dim("ollama_url:")}  ${config.ollamaUrl}`);
      console.log(`  ${chalk.dim("lmstudio_url:")} ${config.lmstudioUrl}`);
      if (config.embeddingDimensions) {
        console.log(`  ${chalk.dim("dimensions:")}  ${config.embeddingDimensions}`);
      }
      return;
    }

    if (action === "get" && key) {
      const val = (config as any)[key];
      if (val !== undefined) {
        console.log(val);
      } else {
        console.error(formatError(`Unknown config key: ${key}`));
        process.exit(1);
      }
      return;
    }

    if (action === "set" && key && value) {
      const validKeys = ["backend", "model", "ollamaUrl", "lmstudioUrl"];
      if (!validKeys.includes(key)) {
        console.error(formatError(`Invalid config key: ${key}`));
        console.error(`Valid keys: ${validKeys.join(", ")}`);
        process.exit(1);
      }

      await saveConfig({ [key]: value }, cwd);
      console.log(formatSuccess(`Set ${key} = ${value}`));
      return;
    }

    console.error(formatError("Invalid config command"));
    console.log("Usage:");
    console.log("  vg config show");
    console.log("  vg config get <key>");
    console.log("  vg config set <key> <value>");
  });

// Onboard command - instructions for AI agents
program
  .command("onboard")
  .description("Show instructions for AI agents on how to use vg")
  .action(async () => {
    const cwd = process.cwd();
    const initialized = isInitialized(cwd);

    let statusInfo = "";
    if (initialized) {
      const config = await loadConfig(cwd);
      const store = new VectorStore(cwd);
      await store.connect();
      try {
        await store.ensureTable(config.embeddingDimensions || 768);
        const stats = await store.getStats();
        statusInfo = `
## Current Index Status
- Files indexed: ${stats.fileCount}
- Chunks: ${stats.chunkCount}
- Model: ${config.model}
- Last indexed: ${config.lastIndexed || "never"}
`;
      } catch {
        statusInfo = "\n## Status: Index exists but may need rebuilding\n";
      }
    } else {
      statusInfo = `
## Status: Not initialized
Run \`vg init\` to set up vg in this project.
`;
    }

    console.log(`# vg - Vector Grep

You have access to \`vg\`, a semantic code search tool. Use it to find relevant code by meaning, not just keywords.

## When to use vg

- Finding code related to a concept: \`vg "user authentication"\`
- Locating implementations: \`vg "database connection pool"\`
- Understanding architecture: \`vg "API endpoint handlers"\`
- Finding similar patterns: \`vg "error handling middleware"\`

## Commands

### Search (default)
\`\`\`bash
vg "your query"           # Basic search
vg "query" -c             # Show code snippets
vg "query" -n 20          # More results (default: 10)
vg "query" -t 0.3         # Higher similarity threshold (default: 0.1)
vg "query" -p lib/        # Filter by path
vg "query" --json         # JSON output for parsing
\`\`\`

### Index
\`\`\`bash
vg index                          # Index codebase
vg index -f                       # Force full reindex
vg index -i "**/*.ex,**/*.exs"    # Only specific patterns
vg index -e "test/**,deps/**"     # Exclude patterns
vg index --dry-run                # Preview what would be indexed
vg index --dry-run -i "**/*.ex"   # Preview with patterns (shows needed grammars)
\`\`\`

### Server Mode
\`\`\`bash
vg serve                  # Start HTTP server (port 3721)
vg serve -p 8080          # Custom port
vg serve --no-watch       # Disable file watching
\`\`\`

### Other
\`\`\`bash
vg status                 # Show index stats
vg watch                  # Watch for file changes
vg config show            # Show configuration
\`\`\`

## Tips

1. **Start broad, then narrow**: Begin with conceptual queries, then use path filters
2. **Use natural language**: "function that validates email" works better than "validate_email"
3. **Check snippets**: Use \`-c\` flag to see code context without opening files
4. **Combine with grep**: Use vg to find relevant files, then grep for exact matches
5. **Use server mode**: For faster repeated queries, run \`vg serve\` in background

## Features

- **Smart chunking**: Tree-Sitter AST parsing (TS, JS, Python, Rust, Go, Elixir, etc.)
- **Structural boosting**: Functions and classes ranked higher than random code
- **Deduplication**: Identical code chunks indexed only once

## Initialization

\`\`\`bash
vg init                              # Auto-detect backend, download default grammars
vg init -i "**/*.ex,**/*.exs"        # Auto-detect grammars from file patterns
vg init --langs elixir,python        # Manually specify language grammars
vg init --no-index                   # Configure without indexing
\`\`\`

When using \`-i\` patterns, vg scans matching files and downloads only the needed grammars.

Available languages: typescript, tsx, javascript, python, rust, go, elixir, ruby, java, kotlin, swift, c, cpp
${statusInfo}`);
  });

export { program };
