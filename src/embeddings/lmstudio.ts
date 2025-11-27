export interface LMStudioEmbedResponse {
  data: Array<{
    embedding: number[];
    index: number;
  }>;
  model: string;
  usage: {
    prompt_tokens: number;
    total_tokens: number;
  };
}

export interface LMStudioEmbedRequest {
  model: string;
  input: string[];
}

export class LMStudioClient {
  private baseUrl: string;
  private model: string;

  constructor(baseUrl: string = "http://localhost:1234", model: string = "loaded-model") {
    this.baseUrl = baseUrl;
    this.model = model;
  }

  async isAvailable(): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/v1/models`, {
        signal: AbortSignal.timeout(2000),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  async listModels(): Promise<string[]> {
    try {
      const response = await fetch(`${this.baseUrl}/v1/models`);
      if (!response.ok) return [];
      const data = await response.json();
      return data.data?.map((m: { id: string }) => m.id) || [];
    } catch {
      return [];
    }
  }

  async getLoadedModel(): Promise<string | null> {
    const models = await this.listModels();
    return models.length > 0 ? models[0] : null;
  }

  async embed(texts: string[]): Promise<number[][]> {
    const response = await fetch(`${this.baseUrl}/v1/embeddings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: this.model,
        input: texts,
      } as LMStudioEmbedRequest),
      signal: AbortSignal.timeout(120000), // 2 minute timeout for large batches
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`LM Studio embed failed: ${error}`);
    }

    const data: LMStudioEmbedResponse = await response.json();

    // Sort by index to ensure correct order
    const sorted = data.data.sort((a, b) => a.index - b.index);
    return sorted.map((d) => d.embedding);
  }

  async embedSingle(text: string): Promise<number[]> {
    const embeddings = await this.embed([text]);
    return embeddings[0];
  }

  setModel(model: string): void {
    this.model = model;
  }

  getModel(): string {
    return this.model;
  }
}
