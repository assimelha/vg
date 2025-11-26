import { existsSync } from "fs";
import { join } from "path";

export interface VgConfig {
  backend: "ollama" | "lmstudio" | "auto";
  model: string;
  ollamaUrl: string;
  lmstudioUrl: string;
  embeddingDimensions?: number;
  lastIndexed?: string;
  fileCount?: number;
}

const DEFAULT_CONFIG: VgConfig = {
  backend: "auto",
  model: "nomic-embed-text",
  ollamaUrl: "http://localhost:11434",
  lmstudioUrl: "http://localhost:1234",
};

export function getVgDir(cwd: string = process.cwd()): string {
  return join(cwd, ".vg");
}

export function getConfigPath(cwd: string = process.cwd()): string {
  return join(getVgDir(cwd), "config.json");
}

export function getDbPath(cwd: string = process.cwd()): string {
  return join(getVgDir(cwd), "db");
}

export async function loadConfig(cwd: string = process.cwd()): Promise<VgConfig> {
  const configPath = getConfigPath(cwd);

  if (existsSync(configPath)) {
    try {
      const content = await Bun.file(configPath).text();
      const saved = JSON.parse(content);
      return { ...DEFAULT_CONFIG, ...saved };
    } catch {
      return DEFAULT_CONFIG;
    }
  }

  return DEFAULT_CONFIG;
}

export async function saveConfig(config: Partial<VgConfig>, cwd: string = process.cwd()): Promise<void> {
  const vgDir = getVgDir(cwd);
  const configPath = getConfigPath(cwd);

  // Ensure .vg directory exists
  if (!existsSync(vgDir)) {
    await Bun.write(join(vgDir, ".gitkeep"), "");
  }

  const current = await loadConfig(cwd);
  const updated = { ...current, ...config };

  await Bun.write(configPath, JSON.stringify(updated, null, 2));
}

export function isInitialized(cwd: string = process.cwd()): boolean {
  // Check for both .vg directory and config.json (created during init)
  return existsSync(getConfigPath(cwd));
}
