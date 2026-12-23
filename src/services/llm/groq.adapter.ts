import { logger } from "../../utils/logger";
import type { LlmClient, LlmCallParams, LlmResponse } from "./llmClient.interface";

const URL = "https://api.groq.com/openai/v1/chat/completions"; // Groq's own address; "openai" is only the request format
/** Rough prices per million tokens, for the cost records only. */
const COST: Record<string, { input: number; output: number }> = {
  "openai/gpt-oss-20b": { input: 0.1, output: 0.1 },
  "openai/gpt-oss-120b": { input: 0.25, output: 0.25 },
};

/** Each model has its own daily limit at Groq, so when one is used up the next can still answer. */
const MODELS = ["openai/gpt-oss-20b", "openai/gpt-oss-120b", "qwen/qwen3.8-27b"];
const restingUntil = new Map<string, number>();

export class GroqAdapter implements LlmClient {
  constructor(private model: string) {}

  async complete(params: LlmCallParams): Promise<LlmResponse> {
    if (!process.env.GROQ_API_KEY) throw new Error("GROQ_API_KEY is not set");
    for (const model of [this.model, ...MODELS.filter((m) => m !== this.model)]) {
      if ((restingUntil.get(model) ?? 0) > Date.now()) continue;
      const answer = await this.ask(model, params);
      if (answer) return answer;
    }
    throw new Error("Groq: every model has reached its limit for now");
  }

  /** Null when this model has reached its limit. */
  private async ask(model: string, params: LlmCallParams): Promise<LlmResponse | null> {
    const res = await fetch(URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      // Little thinking: enough for a short text, and it leaves room for the answer under max_tokens.
      body: JSON.stringify({ reasoning_effort: "low", ...(model.startsWith("qwen/") && { reasoning_format: "hidden" }), ...params, model }),
      signal: AbortSignal.timeout(30_000),
    });
    const body: any = await res.json().catch(() => null);
    if (res.status === 429) {
      const seconds = Number(res.headers.get("retry-after")) || 5;
      restingUntil.set(model, Date.now() + seconds * 1000);
      logger.warn(`[Groq] ${model} has reached its limit for ${seconds}s.`);
      return null;
    }
    if (!res.ok) throw new Error(`Groq ${res.status}: ${body?.error?.message ?? "no answer"}`);

    const prompt_tokens = body?.usage?.prompt_tokens ?? 0;
    const completion_tokens = body?.usage?.completion_tokens ?? 0;
    const price = COST[model] ?? { input: 0, output: 0 };
    return {
      content: body?.choices?.[0]?.message?.content ?? "",
      usage: { prompt_tokens, completion_tokens, estimated_cost_usd: (prompt_tokens * price.input + completion_tokens * price.output) / 1_000_000 },
    };
  }
}
