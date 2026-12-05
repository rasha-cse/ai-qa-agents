#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { writeOutputs } from "./exporters.js";
import { credentialsLikelyAvailable, DEFAULT_LLM, type Effort } from "./llm.js";
import { runPipeline } from "./orchestrator.js";
import { AppKnowledgeSchema } from "./types.js";

const HELP = `
QA Agent System: Explorer + Test Case Generator + Test Data Factory

Usage:
  npm run qa -- --url <start-url> [options]

Options:
  --url <url>            Start URL of the app under test (required unless --knowledge)
  --max-pages <n>        Pages to crawl (default 5)
  --mode <auto|llm|offline>
                         llm = Claude-powered agents, offline = rule-based agents,
                         auto = llm when Anthropic credentials are found (default)
  --only <agents>        Which agents to run after exploring (comma-separated):
                           test-cases,test-data  both (default)
                           test-data             test data only, from the inferred data contract
                           test-cases            test cases only
                           explore               only explore and save knowledge.json
  --flow "<Name>=<url>"  Explore a multi-page flow (module) starting at <url>; repeatable.
                         e.g. --flow "Checkout=/order/shipping". The name is optional.
  --flows <ids>          Only these flows, comma-separated (e.g. checkout)
  --forms <ids>          Only these single forms, comma-separated (e.g. signup-form)
                         (--flows alone skips single forms; --forms alone skips flows)
  --max-steps <n>        Maximum steps per flow (default 8)
  --no-auto-flows        Don't detect multi-page flows automatically while crawling
  --categories <list>    Only these data categories: valid,boundary,invalid,adversarial
  --no-probe             Only read forms; do not submit probe data
  --focus "<text>"       Extra instructions for the Test Case Generator
  --valid-count <n>      Extra valid records per form (default 3)
  --seed <n>             Seed for reproducible offline data
  --effort <level>       low|medium|high|xhigh|max (default ${DEFAULT_LLM.effort})
  --model <id>           Claude model (default ${DEFAULT_LLM.model})
  --knowledge <file>     Reuse a knowledge.json from a previous run (skips exploring)
  --out <dir>            Output folder (default ./output/<timestamp>)
  --headed               Show the browser while exploring
  -h, --help             Show this help

⚠  Probing submits forms. Point it at local, test or staging environments only.
`;

async function main() {
  const { values } = parseArgs({
    options: {
      url: { type: "string" },
      "max-pages": { type: "string", default: "5" },
      mode: { type: "string", default: "auto" },
      "no-probe": { type: "boolean", default: false },
      focus: { type: "string" },
      "valid-count": { type: "string", default: "3" },
      seed: { type: "string" },
      effort: { type: "string" },
      model: { type: "string" },
      knowledge: { type: "string" },
      only: { type: "string", default: "test-cases,test-data" },
      forms: { type: "string" },
      flow: { type: "string", multiple: true },
      flows: { type: "string" },
      "max-steps": { type: "string", default: "8" },
      "no-auto-flows": { type: "boolean", default: false },
      categories: { type: "string" },
      out: { type: "string" },
      headed: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help || (!values.url && !values.knowledge)) {
    console.log(HELP);
    process.exit(values.help ? 0 : 1);
  }

  const mode = values.mode as "auto" | "llm" | "offline";
  if (!["auto", "llm", "offline"].includes(mode)) throw new Error(`--mode must be auto, llm or offline`);
  const useLlm = mode === "llm" || (mode === "auto" && credentialsLikelyAvailable());
  console.log(`[orchestrator] mode: ${useLlm ? "Claude-powered agents" : "offline rule-based agents"}`);
  if (mode === "auto" && !useLlm) console.log("[orchestrator] no Anthropic credentials found: set ANTHROPIC_API_KEY (or `ant auth login`, then --mode llm) for Claude-powered analysis");

  const list = (v?: string) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const only = list(values.only);
  const badAgent = only.find((a) => !["test-cases", "test-data", "explore"].includes(a));
  if (badAgent) throw new Error(`--only: unknown agent "${badAgent}" (use test-cases, test-data or explore)`);
  const agents = only.filter((a): a is "test-cases" | "test-data" => a !== "explore");
  const categories = list(values.categories) as Array<"valid" | "boundary" | "invalid" | "adversarial">;
  const badCat = categories.find((c) => !["valid", "boundary", "invalid", "adversarial"].includes(c));
  if (badCat) throw new Error(`--categories: unknown category "${badCat}"`);

  const knowledge = values.knowledge
    ? AppKnowledgeSchema.parse(JSON.parse(readFileSync(values.knowledge, "utf8")))
    : undefined;

  const result = await runPipeline({
    url: values.url ?? knowledge!.startUrl,
    maxPages: Number(values["max-pages"]),
    probe: !values["no-probe"],
    useLlm,
    llm: { ...(values.model && { model: values.model }), ...(values.effort && { effort: values.effort as Effort }) },
    focus: values.focus,
    validCount: Number(values["valid-count"]),
    seed: values.seed ? Number(values.seed) : undefined,
    headless: !values.headed,
    knowledge,
    agents,
    forms: list(values.forms),
    flows: list(values.flows),
    declaredFlows: (values.flow ?? []).map((spec) => {
      const eq = spec.indexOf("=");
      // "Name=url" or just "url" (an "=" inside a query string after "http" is not a name separator)
      return eq > 0 && !spec.slice(0, eq).includes("/") ? { name: spec.slice(0, eq).trim(), startUrl: spec.slice(eq + 1).trim() } : { startUrl: spec.trim() };
    }),
    autoDetectFlows: !values["no-auto-flows"],
    maxSteps: Number(values["max-steps"]),
    categories,
  });

  const outDir = resolve(values.out ?? join("output", new Date().toISOString().replace(/[:.]/g, "-")));
  const files = writeOutputs(outDir, result);
  const summary = [`${result.knowledge.forms.length} form(s)`, `${result.knowledge.flowContracts.length} multi-page flow(s) explored`];
  if (result.ran.testCases) summary.push(`${result.testCases.length} test cases`);
  if (result.ran.testData) summary.push(`${result.testData.length} test data records`);
  console.log(`\n✔ ${summary.join(", ")}`);
  const findings = [...result.knowledge.contracts.flatMap((c) => c.findings), ...result.knowledge.flowContracts.flatMap((c) => c.findings)];
  if (findings.length) console.log(`⚠ ${findings.length} exploration finding(s), see REPORT.md`);
  console.log(`Output: ${outDir}`);
  for (const f of files) console.log(`  - ${f.slice(outDir.length + 1)}`);
}

main().catch((err) => {
  console.error(`✖ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
