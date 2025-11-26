import { OllamaClient } from "./ollama";
import { LMStudioClient } from "./lmstudio";
import type { VgConfig } from "../config";

export interface EmbeddingClient {
  embed(texts: string[]): Promise<number[][]>;
  embedSingle(text: string): Promise<number[]>;
  isAvailable(): Promise<boolean>;
  getModel(): string;
  setModel(model: string): void;
}

export type BackendType = "ollama" | "lmstudio";

export interface DetectionResult {
  backend: BackendType;
  client: EmbeddingClient;
  model: string;
}

export async function detectBackend(config: VgConfig): Promise<DetectionResult | null> {
  // If backend is explicitly set, try that first
  if (config.backend !== "auto") {
    if (config.backend === "ollama") {
      const client = new OllamaClient(config.ollamaUrl, config.model);
      if (await client.isAvailable()) {
        return { backend: "ollama", client, model: client.getModel() };
      }
    } else if (config.backend === "lmstudio") {
      const client = new LMStudioClient(config.lmstudioUrl, config.model);
      if (await client.isAvailable()) {
        // Use explicit model if provided, otherwise use first loaded model
        let model = config.model;
        if (!model || model === "nomic-embed-text") {
          const loadedModel = await client.getLoadedModel();
          if (loadedModel) {
            model = loadedModel;
            client.setModel(model);
          }
        }
        return { backend: "lmstudio", client, model };
      }
    }
    return null;
  }

  // Auto-detect: try Ollama first, then LM Studio
  const ollamaClient = new OllamaClient(config.ollamaUrl, config.model);
  if (await ollamaClient.isAvailable()) {
    return { backend: "ollama", client: ollamaClient, model: ollamaClient.getModel() };
  }

  const lmstudioClient = new LMStudioClient(config.lmstudioUrl);
  if (await lmstudioClient.isAvailable()) {
    const loadedModel = await lmstudioClient.getLoadedModel();
    if (loadedModel) {
      lmstudioClient.setModel(loadedModel);
      return { backend: "lmstudio", client: lmstudioClient, model: loadedModel };
    }
  }

  return null;
}

export function getBackendSetupInstructions(): string {
  return `
No embedding backend found.

Option 1: Ollama (recommended)
  brew install ollama
  ollama pull nomic-embed-text
  ollama serve

Option 2: LM Studio
  Download from https://lmstudio.ai
  Load an embedding model
  Start local server (port 1234)

Then run 'vg index' again.
`.trim();
}

export { OllamaClient } from "./ollama";
export { LMStudioClient } from "./lmstudio";
