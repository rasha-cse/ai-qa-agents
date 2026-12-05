import { ExplorerAgent } from "./agents/explorer.js";
import { TestCaseGeneratorAgent } from "./agents/testCaseGenerator.js";
import { TestDataFactoryAgent } from "./agents/testDataFactory.js";
import type { RunResult } from "./exporters.js";
import type { LlmOptions } from "./llm.js";
import type { AppKnowledge, TestCase, TestDataRecord } from "./types.js";

export interface OrchestratorOptions {
  url: string;
  maxPages: number;
  probe: boolean;
  useLlm: boolean;
  llm?: Partial<LlmOptions>;
  focus?: string;
  validCount: number;
  seed?: number;
  /**
   * Downstream agents to run after exploring (the Explorer always runs, or its
   * knowledge is loaded). Default: both. Use ["test-data"] for data only.
   */
  agents?: Array<"test-cases" | "test-data">;
  /** Only these form ids. With `flows` and no `forms`, single forms are skipped. */
  forms?: string[];
  /** Only these multi-page flow ids. With `forms` and no `flows`, flows are skipped. */
  flows?: string[];
  /** Multi-page flows to explore, e.g. { name: "Checkout", startUrl: "/checkout/shipping" }. */
  declaredFlows?: Array<{ name?: string; startUrl: string }>;
  /** Detect multi-page flows automatically while crawling (default true). */
  autoDetectFlows?: boolean;
  maxSteps?: number;
  /** Only these test data categories (default: all). */
  categories?: TestDataRecord["category"][];
  headless?: boolean;
  /** Reuse a previous exploration instead of crawling again. */
  knowledge?: AppKnowledge;
  log?: (msg: string) => void;
}

/**
 * Orchestrator: runs the agents as a pipeline.
 *
 * Either downstream agent can be skipped (see `agents`).
 *
 *   Explorer ──► AppKnowledge ──┬──► Test Case Generator ──► test cases ──┐
 *                               └───────────────────────────────────────┴──► Test Data Factory ──► test data
 *
 * Both downstream agents consume the Explorer's knowledge; the Data Factory also
 * receives the test cases so every record is traceable to the cases it serves.
 */
export async function runPipeline(o: OrchestratorOptions): Promise<RunResult> {
  const log = o.log ?? console.log;

  let knowledge =
    o.knowledge ??
    (await new ExplorerAgent({
      startUrl: o.url, maxPages: o.maxPages, probe: o.probe, useLlm: o.useLlm, llm: o.llm, headless: o.headless, log,
      flows: o.declaredFlows, autoDetectFlows: o.autoDetectFlows, maxSteps: o.maxSteps,
    }).run());

  if (o.forms?.length || o.flows?.length) {
    const wantedForms = new Set(o.forms ?? []);
    const wantedFlows = new Set(o.flows ?? []);
    const missing = [
      ...[...wantedForms].filter((id) => !knowledge.contracts.some((c) => c.formId === id)),
      ...[...wantedFlows].filter((id) => !knowledge.flowContracts.some((c) => c.flowId === id)),
    ];
    if (missing.length) {
      log(`[orchestrator] not found: ${missing.join(", ")}. Forms: ${knowledge.contracts.map((c) => c.formId).join(", ") || "none"} · Flows: ${knowledge.flowContracts.map((c) => c.flowId).join(", ") || "none"}`);
    }
    knowledge = {
      ...knowledge,
      forms: knowledge.forms.filter((f) => wantedForms.has(f.formId)),
      contracts: knowledge.contracts.filter((c) => wantedForms.has(c.formId)),
      flows: knowledge.flows.filter((f) => wantedFlows.has(f.flowId)),
      flowContracts: knowledge.flowContracts.filter((c) => wantedFlows.has(c.flowId)),
    };
  }

  const agents = new Set(o.agents ?? ["test-cases", "test-data"]);
  log(`[orchestrator] agents: explorer${o.knowledge ? " (loaded)" : ""}${[...agents].map((a) => ` → ${a}`).join("")}`);

  if (!knowledge.forms.length && !knowledge.flowContracts.length) log("[orchestrator] no forms found: test cases and data will be empty. Try a deeper --max-pages or a URL that contains forms.");

  const testCases: TestCase[] = agents.has("test-cases")
    ? await new TestCaseGeneratorAgent({ useLlm: o.useLlm, llm: o.llm, focus: o.focus, log }).run(knowledge)
    : [];
  // Without test cases the Data Factory works from the Explorer's data contract alone.
  const testData: TestDataRecord[] = agents.has("test-data")
    ? await new TestDataFactoryAgent({ useLlm: o.useLlm, llm: o.llm, validCount: o.validCount, categories: o.categories, seed: o.seed, log }).run(knowledge, testCases)
    : [];

  return {
    knowledge, testCases, testData, mode: o.useLlm ? "llm" : "offline",
    ran: { testCases: agents.has("test-cases"), testData: agents.has("test-data") },
  };
}
