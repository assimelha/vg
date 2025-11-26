import { readdir, stat } from "fs/promises";
import { join, relative } from "path";
import ignore, { type Ignore } from "ignore";
import { existsSync } from "fs";
import micromatch from "micromatch";

const TEXT_EXTENSIONS = new Set([
  // Code
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".pyw",
  ".rs",
  ".go",
  ".java", ".kt", ".kts",
  ".c", ".h", ".cpp", ".hpp", ".cc", ".hh", ".cxx",
  ".cs",
  ".rb",
  ".php",
  ".swift",
  ".scala",
  ".clj", ".cljs",
  ".ex", ".exs",
  ".hs",
  ".lua",
  ".r", ".R",
  ".jl",
  ".pl", ".pm",
  ".sh", ".bash", ".zsh", ".fish",
  ".ps1",
  ".vim",
  ".el",
  // Config
  ".json", ".jsonc",
  ".yaml", ".yml",
  ".toml",
  ".ini", ".cfg",
  ".env",
  ".xml",
  ".plist",
  // Docs
  ".md", ".mdx",
  ".txt",
  ".rst",
  ".adoc",
  ".org",
  // Web
  ".html", ".htm",
  ".css", ".scss", ".sass", ".less",
  // Data
  ".csv",
  ".sql",
  ".graphql", ".gql",
  // Other
  ".dockerfile",
  ".makefile",
  ".cmake",
  ".gradle",
  ".proto",
]);

const ALWAYS_IGNORE = [
  ".git",
  ".vg",
  "node_modules",
  ".next",
  ".nuxt",
  "dist",
  "build",
  "target",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  "venv",
  ".venv",
  "env",
  ".env",
  "vendor",
  ".idea",
  ".vscode",
  "*.min.js",
  "*.min.css",
  "*.map",
  "*.lock",
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
];

export interface FileInfo {
  path: string;
  relativePath: string;
  size: number;
}

export interface WalkerOptions {
  include?: string[];  // Glob patterns to include
  exclude?: string[];  // Glob patterns to exclude
}

export class FileWalker {
  private rootDir: string;
  private ig: Ignore;
  private vgIgnore: Ignore;
  private includePatterns: string[];
  private excludePatterns: string[];

  constructor(rootDir: string, options: WalkerOptions = {}) {
    this.rootDir = rootDir;
    this.ig = ignore();
    this.vgIgnore = ignore();
    this.includePatterns = options.include || [];
    this.excludePatterns = options.exclude || [];

    // Add always-ignore patterns
    this.ig.add(ALWAYS_IGNORE);

    // Add exclude patterns
    if (this.excludePatterns.length > 0) {
      this.ig.add(this.excludePatterns);
    }
  }

  async loadGitignore(): Promise<void> {
    const gitignorePath = join(this.rootDir, ".gitignore");
    if (existsSync(gitignorePath)) {
      const content = await Bun.file(gitignorePath).text();
      this.ig.add(content);
    }
  }

  async loadVgignore(): Promise<void> {
    const vgignorePath = join(this.rootDir, ".vgignore");
    if (existsSync(vgignorePath)) {
      const content = await Bun.file(vgignorePath).text();
      this.vgIgnore.add(content);
    }
  }

  isTextFile(filePath: string): boolean {
    const ext = filePath.toLowerCase().slice(filePath.lastIndexOf("."));
    if (TEXT_EXTENSIONS.has(ext)) return true;

    // Check for common text files without extensions
    const basename = filePath.split("/").pop() || "";
    const noExtTextFiles = [
      "Makefile",
      "Dockerfile",
      "Jenkinsfile",
      "Vagrantfile",
      "Gemfile",
      "Rakefile",
      "README",
      "LICENSE",
      "CHANGELOG",
      "AUTHORS",
      "CONTRIBUTING",
      "TODO",
    ];
    return noExtTextFiles.some((f) => basename === f || basename.startsWith(f + "."));
  }

  shouldIgnore(relativePath: string): boolean {
    // Normalize path for ignore matching
    const normalized = relativePath.replace(/\\/g, "/");
    return this.ig.ignores(normalized) || this.vgIgnore.ignores(normalized);
  }

  matchesInclude(relativePath: string): boolean {
    // If no include patterns, include everything
    if (this.includePatterns.length === 0) return true;

    const normalized = relativePath.replace(/\\/g, "/");
    return micromatch.isMatch(normalized, this.includePatterns);
  }

  async *walk(dir?: string): AsyncGenerator<FileInfo> {
    const currentDir = dir || this.rootDir;
    const entries = await readdir(currentDir, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name);
      const relativePath = relative(this.rootDir, fullPath);

      if (this.shouldIgnore(relativePath)) {
        continue;
      }

      if (entry.isDirectory()) {
        yield* this.walk(fullPath);
      } else if (entry.isFile()) {
        // Check include patterns first (if specified)
        if (!this.matchesInclude(relativePath)) {
          continue;
        }

        if (this.isTextFile(entry.name)) {
          const stats = await stat(fullPath);
          // Skip files larger than 1MB
          if (stats.size <= 1024 * 1024) {
            yield {
              path: fullPath,
              relativePath,
              size: stats.size,
            };
          }
        }
      }
    }
  }

  async collectFiles(): Promise<FileInfo[]> {
    await this.loadGitignore();
    await this.loadVgignore();

    const files: FileInfo[] = [];
    for await (const file of this.walk()) {
      files.push(file);
    }
    return files;
  }
}
