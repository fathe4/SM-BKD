import type { LlmClient } from "./llmClient.interface";
import { GroqAdapter } from "./groq.adapter";

/** Everything the bots ask a language model for. All of it goes to Groq. */
export type LlmTask =
  | "comment" // a comment on a post
  | "comment_critique" // checks a comment before it is used
  | "post_generate" // a bot's own post
  | "chat" // replies in private messages
  | "memory" // remembers facts from a chat
  | "scrape_moderate" // these three belong to the browser scraper, which is off by default
  | "scrape_variations"
  | "topic_extract";

interface TaskConfig {
  provider: "groq";
  model: string;
}
// Open models hosted by Groq. The "openai/" in the name only says who published the model: nothing is sent to OpenAI.
const SMALL: TaskConfig = { provider: "groq", model: "openai/gpt-oss-20b" };
const LARGE: TaskConfig = { provider: "groq", model: "openai/gpt-oss-120b" };

/** Change the model for a task here; nothing else needs to change. */
const TASK_CONFIG: Record<LlmTask, TaskConfig> = {
  comment: SMALL,
  comment_critique: SMALL,
  post_generate: LARGE,
  chat: LARGE,
  memory: SMALL,
  scrape_moderate: SMALL,
  scrape_variations: SMALL,
  topic_extract: SMALL,
};

export class LlmProvider {
  static for(task: LlmTask): LlmClient {
    return new GroqAdapter(TASK_CONFIG[task].model);
  }

  /** Expose config for logging / debugging. */
  static getConfig(task: LlmTask): TaskConfig {
    return TASK_CONFIG[task];
  }
}
