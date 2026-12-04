import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface LlmOptions {
  model: string;
  effort: Effort;
}

export const DEFAULT_LLM: LlmOptions = {
  model: process.env.QA_MODEL ?? "claude-opus-5-5",
  effort: (process.env.QA_EFFORT as Effort) ?? "high",
};

/**
 * True when the SDK is likely to find credentials. The SDK also reads an
 * `ant auth login` profile, so `--mode llm` forces LLM mode even without env vars.
 */
export function credentialsLikelyAvailable(): boolean {
  return Boolean(
    process.env.ANTHROPIC_API_KEY ||
      process.env.ANTHROPIC_AUTH_TOKEN ||
      process.env.ANTHROPIC_PROFILE,
  );
}

let client: Anthropic | null = null;
function getClient(): Anthropic {
  client ??= new Anthropic();
  return client;
}

/**
 * One structured-output call to Claude. The Zod schema is enforced by the API
 * (structured outputs) and validated again by the SDK.
 */
export async function structuredCall<S extends z.ZodType>(args: {
  schema: S;
  system: string;
  user: string;
  options?: Partial<LlmOptions>;
}): Promise<z.infer<S>> {
  const opts = { ...DEFAULT_LLM, ...args.options };
  try {
    const response = await getClient().beta.messages.parse({
      model: opts.model,
      max_tokens: 16000,
      thinking: { type: "adaptive" },
      output_config: { effort: opts.effort, format: betaZodOutputFormat(args.schema) },
      // Server-side fallback: if a safety classifier declines (e.g. on security
      // test payloads), the API retries on a suitable model in the same call.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: args.system,
      messages: [{ role: "user", content: args.user }],
    });

    if (response.stop_reason === "refusal") {
      const why = response.stop_details?.explanation ?? "no explanation";
      throw new Error(`Claude declined the request (${why})`);
    }
    if (response.stop_reason === "max_tokens") {
      throw new Error("Claude hit max_tokens; reduce scope (fewer pages/forms) and retry");
    }
    if (!response.parsed_output) {
      throw new Error("Claude returned no parseable output");
    }
    return response.parsed_output as z.infer<S>;
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      throw new Error("Anthropic authentication failed: run `ant auth login` or set ANTHROPIC_API_KEY");
    } else if (error instanceof Anthropic.RateLimitError) {
      throw new Error("Rate limited by the Anthropic API after retries; try again later");
    } else if (error instanceof Anthropic.APIError) {
      throw new Error(`Anthropic API error ${error.status}: ${error.message}`);
    }
    throw error;
  }
}
