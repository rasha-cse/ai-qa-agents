import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { flowFieldKeys } from "./agents/testDataFactory.js";
import type { AppKnowledge, FieldContract, TestCase, TestDataRecord } from "./types.js";

const csvCell = (v: unknown) => {
  const s = v == null ? "" : Array.isArray(v) ? v.join(" | ") : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (header: string[], rows: unknown[][]) =>
  [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\n") + "\n";

export interface RunResult {
  knowledge: AppKnowledge;
  testCases: TestCase[];
  testData: TestDataRecord[];
  mode: "llm" | "offline";
  /** Which downstream agents ran (outputs of skipped agents are not written). */
  ran: { testCases: boolean; testData: boolean };
}

export function writeOutputs(dir: string, r: RunResult): string[] {
  mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  const write = (name: string, content: string) => {
    const p = join(dir, name);
    writeFileSync(p, content);
    files.push(p);
  };

  write("knowledge.json", JSON.stringify(r.knowledge, null, 2));
  if (r.ran.testCases) write("test-cases.json", JSON.stringify(r.testCases, null, 2));
  if (r.ran.testData) write("test-data.json", JSON.stringify(r.testData, null, 2));

  // Test cases CSV (importable to TestRail / Xray / Zephyr / Excel)
  if (r.ran.testCases) write(
    "test-cases.csv",
    toCsv(
      ["ID", "Form", "Title", "Type", "Priority", "Preconditions", "Steps", "Expected Result", "Fields", "Data Requirement", "Linked Test Data", "Tags"],
      r.testCases.map((tc) => [
        tc.id, tc.formId, tc.title, tc.type, tc.priority, tc.preconditions,
        tc.steps.map((s, i) => `${i + 1}. ${s}`).join("\n"), tc.expectedResult, tc.fieldsUnderTest,
        tc.dataRequirement, r.testData.filter((d) => d.testCaseIds.includes(tc.id)).map((d) => d.id), tc.tags,
      ]),
    ),
  );

  // One data CSV per form, one column per field: ready for data-driven tests
  for (const contract of r.ran.testData ? r.knowledge.contracts : []) {
    const rows = r.testData.filter((d) => d.formId === contract.formId);
    if (!rows.length) continue;
    const fields = contract.fields.map((f) => f.field);
    write(
      `test-data.${contract.formId}.csv`,
      toCsv(
        ["id", "category", "expectedOutcome", "testCaseIds", "description", ...fields],
        rows.map((d) => {
          const m = new Map(d.values.map((v) => [v.field, v.value]));
          return [d.id, d.category, d.expectedOutcome, d.testCaseIds, d.description, ...fields.map((f) => m.get(f) ?? "")];
        }),
      ),
    );
  }

  // One journey CSV per multi-page flow: a column per step field (step1.fullName, step3.cardNumber, ...)
  for (const flow of r.ran.testData ? r.knowledge.flowContracts : []) {
    const rows = r.testData.filter((d) => d.formId === flow.flowId);
    if (!rows.length) continue;
    const keys = flowFieldKeys(flow);
    write(
      `test-data.flow-${flow.flowId}.csv`,
      toCsv(
        ["id", "category", "expectedOutcome", "testCaseIds", "description", ...keys],
        rows.map((d) => {
          const m = new Map(d.values.map((v) => [v.field, v.value]));
          return [d.id, d.category, d.expectedOutcome, d.testCaseIds, d.description, ...keys.map((k) => m.get(k) ?? "")];
        }),
      ),
    );
  }

  write("REPORT.md", markdownReport(r));
  return files;
}

function contractTable(fields: FieldContract[], lines: string[]) {
  lines.push("| Field | Type | Required | Constraints | Rules | Confidence |", "|---|---|---|---|---|---|");
  for (const f of fields) {
    const cons = [
      f.minLength != null && `min ${f.minLength}`, f.maxLength != null && `max ${f.maxLength}`,
      f.min != null && `≥ ${f.min}`, f.max != null && `≤ ${f.max}`, f.pattern && `/${f.pattern}/`,
      f.enumValues.length && `one of ${f.enumValues.join("/")}`,
    ].filter(Boolean).join(", ");
    lines.push(`| ${f.label} (\`${f.field}\`) | ${f.semanticType} | ${f.required ? "yes" : "no"} | ${cons || "–"} | ${f.rules.join("; ").replace(/\|/g, "\\|") || "–"} | ${f.confidence.toFixed(2)} |`);
  }
}

function casesAndData(r: RunResult, id: string, csv: string, lines: string[]) {
  const cases = r.testCases.filter((t) => t.formId === id);
  if (r.ran.testCases) {
    lines.push("", `### Test cases (${cases.length})`, "", "| ID | Priority | Type | Title | Test data |", "|---|---|---|---|---|");
    for (const tc of cases) {
      const data = r.testData.filter((d) => d.testCaseIds.includes(tc.id)).map((d) => d.id);
      lines.push(`| ${tc.id} | ${tc.priority} | ${tc.type} | ${tc.title.replace(/\|/g, "\\|")} | ${data.join(", ") || "–"} |`);
    }
  }
  if (r.ran.testData) {
    const data = r.testData.filter((d) => d.formId === id);
    const by = (cat: string) => data.filter((d) => d.category === cat).length;
    lines.push("", `### Test data (${data.length})`, "", `valid ${by("valid")} · boundary ${by("boundary")} · invalid ${by("invalid")} · adversarial ${by("adversarial")} — see \`${csv}\``);
  }
  lines.push("");
}

function markdownReport(r: RunResult): string {
  const k = r.knowledge;
  const lines: string[] = [];
  lines.push(`# QA Agent Report`, "");
  lines.push(`- **Target:** ${k.startUrl}`);
  lines.push(`- **Explored:** ${k.exploredAt}`);
  lines.push(`- **Mode:** ${r.mode === "llm" ? "Claude-powered agents" : "offline (rule-based) agents"}`);
  const counts = [`**Pages:** ${k.pages.length}`, `**Forms:** ${k.forms.length}`, `**Multi-page flows:** ${k.flowContracts.length}`];
  if (r.ran.testCases) counts.push(`**Test cases:** ${r.testCases.length}`);
  if (r.ran.testData) counts.push(`**Test data records:** ${r.testData.length}`);
  lines.push(`- ${counts.join(" · ")}`);
  lines.push(`- **Agents:** Explorer${r.ran.testCases ? " → Test Case Generator" : ""}${r.ran.testData ? " → Test Data Factory" : ""}`, "");

  const findings = [
    ...k.flowContracts.flatMap((c) => c.findings.map((f) => `- **${c.name} (flow):** ${f}`)),
    ...k.contracts.flatMap((c) => c.findings.map((f) => `- **${c.feature}:** ${f}`)),
  ];
  lines.push("## Exploration findings", "", ...(findings.length ? findings : ["None"]), "");

  for (const flow of k.flowContracts) {
    const obs = k.flows.find((f) => f.flowId === flow.flowId);
    lines.push(`## Flow: ${flow.name} (\`${flow.flowId}\`, ${flow.steps.length} steps)`, "");
    lines.push(`Starts at ${flow.startUrl}${obs ? ` · ${obs.source}` : ""} · Ends on: ${flow.finalPage}`, "");
    lines.push("```", flow.steps.map((s) => `${s.step}. ${s.name}`).join("  →  ") + "  →  ✔ " + (obs?.finalHeading || "end"), "```", "");
    if (flow.crossStepRules.length) lines.push("**Cross-step rules**", "", ...flow.crossStepRules.map((x) => `- ${x}`), "");
    if (obs?.notes.length) lines.push("**Exploration notes**", "", ...obs.notes.map((x) => `- ${x}`), "");
    for (const step of flow.steps) {
      lines.push(`### Step ${step.step}: ${step.name}`, "", `Page: ${step.pageUrl}${step.contract.endpoint ? ` · Endpoint: \`${step.contract.endpoint}\`` : ""}`, "");
      contractTable(step.contract.fields, lines);
      lines.push("");
    }
    casesAndData(r, flow.flowId, `test-data.flow-${flow.flowId}.csv`, lines);
  }

  for (const c of k.contracts) {
    lines.push(`## ${c.feature} (\`${c.formId}\`)`, "", `Page: ${c.pageUrl}${c.endpoint ? ` · Endpoint: \`${c.endpoint}\`` : ""}`, "");
    lines.push("### Inferred data contract", "");
    contractTable(c.fields, lines);
    if (c.crossFieldRules.length) lines.push("", "Cross-field rules: " + c.crossFieldRules.join("; "));
    casesAndData(r, c.formId, `test-data.${c.formId}.csv`, lines);
  }
  return lines.join("\n") + "\n";
}
