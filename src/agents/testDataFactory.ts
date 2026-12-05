import { faker } from "@faker-js/faker";
import { ADVERSARIAL_VALUES, invalidFormatValue, isFreeText, validValue } from "../heuristics.js";
import { structuredCall, type LlmOptions } from "../llm.js";
import {
  TestDataSetSchema,
  type AppKnowledge,
  type FieldContract,
  type FlowContract,
  type FormContract,
  type TestCase,
  type TestDataRecord,
} from "../types.js";

export interface TestDataFactoryOptions {
  useLlm: boolean;
  llm?: Partial<LlmOptions>;
  /** Number of extra valid records for seeding / happy paths. */
  validCount: number;
  /** Keep only these categories (default: all). */
  categories?: TestDataRecord["category"][];
  seed?: number;
  log?: (msg: string) => void;
}

/**
 * Test Data Factory Agent.
 * Uses the Explorer's inferred contract (no database schema) plus the generated
 * test cases to produce structured, traceable test data: every record says which
 * test cases it serves and whether the app should accept or reject it.
 */
export class TestDataFactoryAgent {
  constructor(private readonly opts: TestDataFactoryOptions) {
    if (opts.seed != null) faker.seed(opts.seed);
  }

  private log(msg: string) {
    (this.opts.log ?? console.log)(`[test-data] ${msg}`);
  }

  async run(knowledge: AppKnowledge, testCases: TestCase[]): Promise<TestDataRecord[]> {
    const all: TestDataRecord[] = [];
    for (const contract of knowledge.contracts) {
      const cases = testCases.filter((tc) => tc.formId === contract.formId);
      this.log(`generating data for "${contract.feature}" (${cases.length ? `${cases.length} test cases` : "from the data contract only"})`);
      let records = this.opts.useLlm
        ? await this.generateWithLlm(contract, cases)
        : generateHeuristicData(contract, cases, this.opts.validCount);
      if (this.opts.categories?.length) records = records.filter((r) => this.opts.categories!.includes(r.category));
      this.log(`  ${records.length} records`);
      all.push(...records);
    }
    for (const flow of knowledge.flowContracts) {
      const cases = testCases.filter((tc) => tc.formId === flow.flowId);
      this.log(`generating journey data for multi-page flow "${flow.name}" (${cases.length ? `${cases.length} test cases` : "from the flow contract only"})`);
      let records = this.opts.useLlm
        ? await this.generateFlowWithLlm(flow, cases)
        : generateFlowData(flow, cases, this.opts.validCount);
      if (this.opts.categories?.length) records = records.filter((r) => this.opts.categories!.includes(r.category));
      this.log(`  ${records.length} records`);
      all.push(...records);
    }
    return all;
  }

  private async generateFlowWithLlm(flow: FlowContract, cases: TestCase[]): Promise<TestDataRecord[]> {
    const prefix = flowDataPrefix(flow.flowId);
    const keys = flowFieldKeys(flow);
    const result = await structuredCall({
      schema: TestDataSetSchema,
      options: this.opts.llm,
      system:
        "You are the Test Data Factory Agent in a multi-agent QA system, producing data for a multi-page flow " +
        "(a module such as a checkout wizard). The flow contract was inferred by an Exploratory Testing Agent " +
        "from the live app; there is no database schema. Each record is ONE JOURNEY through the flow: give a " +
        "value for every key 'stepN.field' listed. For a record meant to fail at step N, steps before N hold " +
        "valid values, step N holds the value under test, and later steps are null (never reached). Data must " +
        "stay consistent across steps (e.g. the name on the card may match the shipping name). Cover: valid " +
        "journeys, a required-fields-only journey, and per step: missing required fields, boundaries, formats, " +
        "adversarial input in free-text fields. Reference the test case ids each record serves (empty list " +
        "when none are given). Use test-safe values only: example.com emails, card 4111111111111111.",
      user:
        `Use ids ${prefix}-001, ${prefix}-002, ... and formId "${flow.flowId}".\n` +
        `Keys: ${keys.join(", ")}\nAlso add ${this.opts.validCount} diverse valid journeys for seeding.\n` +
        (this.opts.categories?.length ? `Only produce records in these categories: ${this.opts.categories.join(", ")}.\n` : "") +
        "\nFlow contract:\n```json\n" + JSON.stringify(flow, null, 1) + "\n```\n\n" +
        (cases.length
          ? "Test cases:\n```json\n" + JSON.stringify(cases.map(({ id, title, type, dataRequirement, fieldsUnderTest }) => ({ id, title, type, dataRequirement, fieldsUnderTest })), null, 1) + "\n```"
          : "No test cases were generated for this run: produce data from the flow contract alone."),
    });
    return result.records.map((r) => {
      const map = new Map(r.values.map((v) => [v.field, v.value]));
      return { ...r, formId: flow.flowId, values: keys.map((k) => ({ field: k, value: map.get(k) ?? null })) };
    });
  }

  private async generateWithLlm(contract: FormContract, cases: TestCase[]): Promise<TestDataRecord[]> {
    const prefix = "TD-" + contract.formId.replace(/[-_]?form$/i, "").replace(/[^a-z0-9]+/gi, "-").toUpperCase();
    const result = await structuredCall({
      schema: TestDataSetSchema,
      options: this.opts.llm,
      system:
        "You are the Test Data Factory Agent in a multi-agent QA system. You never see a database schema: the " +
        "data contract you receive was inferred by an Exploratory Testing Agent from the live UI and API traffic. " +
        "Produce concrete test data records. Every record must list a value for EVERY field in the contract " +
        "(value null = leave empty), must state expectedOutcome accept/reject per the contract's rules, and must " +
        "reference the test case ids it serves (an empty list when no test cases are given). If test cases are " +
        "given, cover every test case that needs data. If none are given, cover the contract on its own: valid " +
        "records, every required field missing, every length/range boundary (min-1, min, max, max+1), every format " +
        "rule, every cross-field rule, and adversarial input (XSS, SQL injection, Unicode) for free-text fields. Valid data must be " +
        "realistic and satisfy every rule including cross-field rules (e.g. confirmation equals password). Boundary " +
        "data must hit exact limits. Use reserved/test-safe values: emails at example.com, test card 4111111111111111, " +
        "fake phone numbers. Never use real personal data.",
      user:
        `Use ids ${prefix}-001, ${prefix}-002, ... and formId "${contract.formId}".\n` +
        `Also add ${this.opts.validCount} extra diverse valid records for seeding.\n\n` +
        "Contract:\n```json\n" + JSON.stringify(contract, null, 1) + "\n```\n\n" +
        (cases.length
          ? "Test cases:\n```json\n" + JSON.stringify(cases.map(({ id, title, type, dataRequirement, fieldsUnderTest }) => ({ id, title, type, dataRequirement, fieldsUnderTest })), null, 1) + "\n```"
          : "No test cases were generated for this run: produce data from the contract alone.") +
        (this.opts.categories?.length ? `\nOnly produce records in these categories: ${this.opts.categories.join(", ")}.` : ""),
    });
    const fieldNames = new Set(contract.fields.map((f) => f.field));
    return result.records.map((r) => ({
      ...r,
      formId: contract.formId,
      values: completeValues(contract, r.values.filter((v) => fieldNames.has(v.field))),
    }));
  }
}

function completeValues(contract: FormContract, values: TestDataRecord["values"]): TestDataRecord["values"] {
  const map = new Map(values.map((v) => [v.field, v.value]));
  return contract.fields.map((f) => ({ field: f.field, value: map.has(f.field) ? map.get(f.field)! : null }));
}

/* ===================== multi-page flows (modules) ===================== */

export const flowDataPrefix = (flowId: string) => "TD-FLOW-" + flowId.replace(/[^a-z0-9]+/gi, "-").toUpperCase();

/** Column keys for a flow: step1.fullName, step1.city, ..., step3.cardNumber */
export const flowFieldKeys = (flow: FlowContract) =>
  flow.steps.flatMap((s) => s.contract.fields.map((f) => `step${s.step}.${f.field}`));

/** Deterministic journey data for a flow (offline mode). */
export function generateFlowData(flow: FlowContract, cases: TestCase[], validCount = 3): TestDataRecord[] {
  const keys = flowFieldKeys(flow);
  const records: Omit<TestDataRecord, "id">[] = [];
  const casesWhere = (pred: (tc: TestCase) => boolean) => cases.filter(pred).map((tc) => tc.id);

  const stepValues = (c: FormContract, requiredOnly = false): Record<string, string | null> => {
    const ctx: Record<string, string | null> = {};
    const ordered = [...c.fields].sort((a, b) => Number(a.semanticType === "password_confirmation") - Number(b.semanticType === "password_confirmation"));
    for (const f of ordered) ctx[f.field] = requiredOnly && !f.required && !f.enumValues.length ? null : validValue(f, ctx) || null;
    return ctx;
  };
  const journey = (requiredOnly = false) => {
    const out: Record<string, string | null> = {};
    // Keep the shopper's name consistent across steps (shipping name = name on card)
    let person: string | null = null;
    for (const s of flow.steps) {
      const v = stepValues(s.contract, requiredOnly);
      for (const f of s.contract.fields) {
        if (f.semanticType === "full_name") {
          if (person && (f.maxLength == null || person.length <= f.maxLength)) v[f.field] = person;
          person ??= v[f.field] ?? null;
        }
        out[`step${s.step}.${f.field}`] = v[f.field] ?? null;
      }
    }
    return out;
  };
  const toValues = (rec: Record<string, string | null>) => keys.map((k) => ({ field: k, value: rec[k] ?? null }));

  // Valid journeys
  const happy = casesWhere((tc) => tc.tags.includes("happy-path") && tc.tags.includes("e2e"));
  const journeyCases = casesWhere((tc) => !tc.tags.some((t) => t.startsWith("step:")) && !tc.tags.includes("minimal") && !tc.tags.includes("happy-path") && tc.dataRequirement !== "None" && !tc.tags.includes("finding"));
  for (let i = 0; i < Math.max(1, validCount); i++) {
    records.push({
      formId: flow.flowId, testCaseIds: i === 0 ? [...happy, ...journeyCases] : [], category: "valid",
      description: i === 0 ? "Complete valid journey through every step" : "Additional valid journey for seeding",
      values: toValues(journey()), expectedOutcome: "accept", expectedMessage: null,
    });
  }
  if (flow.steps.some((s) => s.contract.fields.some((f) => !f.required))) {
    records.push({
      formId: flow.flowId, testCaseIds: casesWhere((tc) => tc.tags.includes("minimal")), category: "valid",
      description: "Journey with required fields only", values: toValues(journey(true)), expectedOutcome: "accept", expectedMessage: null,
    });
  }

  // Per-step variations: earlier steps valid, the step under test varied, later steps only if it passes
  for (const step of flow.steps) {
    const stepCases = cases
      .filter((tc) => tc.tags.includes(`step:${step.step}`))
      .map((tc) => ({ ...tc, formId: step.contract.formId, fieldsUnderTest: tc.fieldsUnderTest.map((f) => f.replace(/^step\d+\./, "")) }));
    const variants = generateHeuristicData({ ...step.contract, findings: [] }, stepCases, 1);
    for (const v of variants) {
      const base = journey();
      const rec: Record<string, string | null> = {};
      for (const k of keys) {
        const n = Number(/^step(\d+)\./.exec(k)![1]);
        rec[k] = n < step.step ? base[k]! : n > step.step ? (v.expectedOutcome === "accept" ? base[k]! : null) : null;
      }
      for (const fv of v.values) rec[`step${step.step}.${fv.field}`] = fv.value;
      records.push({
        formId: flow.flowId, testCaseIds: v.testCaseIds, category: v.category,
        description: `[Step ${step.step}: ${step.name}] ${v.description}`,
        values: toValues(rec), expectedOutcome: v.expectedOutcome,
        expectedMessage: v.expectedOutcome === "reject" ? `${v.expectedMessage ?? "Validation error"} (user stays on step ${step.step})` : v.expectedMessage,
      });
    }
  }

  // Link exploration findings to the records that reproduce them
  for (const tc of cases.filter((t) => t.tags.includes("finding"))) {
    const stepNo = /Step (\d+)/.exec(tc.title + " " + tc.expectedResult)?.[1];
    const t = tc.title + " " + tc.expectedResult;
    for (const r of records) {
      const sameStep = stepNo && r.description.startsWith(`[Step ${stepNo}:`);
      const hit =
        (/limit mismatch/i.test(t) && sameStep && /at max \(/.test(r.description)) ||
        (/length check missing/i.test(t) && sameStep && /at max\+1/.test(r.description)) ||
        (/rejected data that passes/i.test(t) && sameStep && r.category === "boundary" && r.expectedOutcome === "accept") ||
        (/format-invalid|format validation/i.test(t) && sameStep && r.category === "invalid") ||
        (/empty submission/i.test(t) && sameStep && /All fields empty/.test(r.description));
      if (hit && !r.testCaseIds.includes(tc.id)) r.testCaseIds.push(tc.id);
    }
  }

  const prefix = flowDataPrefix(flow.flowId);
  return records.map((r, i) => ({ id: `${prefix}-${String(i + 1).padStart(3, "0")}`, ...r }));
}

/* ======================== offline generator ======================== */

export function generateHeuristicData(c: FormContract, cases: TestCase[], validCount = 3): TestDataRecord[] {
  const prefix = "TD-" + c.formId.replace(/[-_]?form$/i, "").replace(/[^a-z0-9]+/gi, "-").toUpperCase();
  const records: Omit<TestDataRecord, "id">[] = [];

  const validRecord = (): Record<string, string | null> => {
    const ctx: Record<string, string | null> = {};
    // passwords first so confirmations can copy them
    const ordered = [...c.fields].sort((a, b) => Number(a.semanticType === "password_confirmation") - Number(b.semanticType === "password_confirmation"));
    for (const f of ordered) ctx[f.field] = validValue(f, ctx) || null;
    return ctx;
  };
  const toValues = (rec: Record<string, string | null>) => c.fields.map((f) => ({ field: f.field, value: rec[f.field] ?? null }));
  const casesWhere = (pred: (tc: TestCase) => boolean) => cases.filter(pred).map((tc) => tc.id);
  const forField = (f: FieldContract, tag: string) =>
    casesWhere((tc) => tc.fieldsUnderTest.length <= 2 && tc.fieldsUnderTest.includes(f.field) && tc.tags.includes(tag));
  const add = (r: Omit<TestDataRecord, "id" | "formId" | "values"> & { values: Record<string, string | null> }) =>
    records.push({ ...r, formId: c.formId, values: toValues(r.values) });

  // Valid / happy path
  const happy = casesWhere((tc) => tc.tags.includes("happy-path"));
  for (let i = 0; i < Math.max(1, validCount); i++) {
    add({ testCaseIds: i === 0 ? happy : [], category: "valid", description: i === 0 ? "Fully valid record (happy path)" : "Additional valid record for seeding", values: validRecord(), expectedOutcome: "accept", expectedMessage: null });
  }

  // One valid record per enum option
  for (const f of c.fields.filter((x) => x.enumValues.length)) {
    const ids = forField(f, "options");
    for (const opt of f.enumValues) {
      add({ testCaseIds: ids, category: "valid", description: `${f.label} = "${opt}"`, values: { ...validRecord(), [f.field]: opt }, expectedOutcome: "accept", expectedMessage: null });
    }
  }

  // Everything empty
  if (c.fields.some((f) => f.required)) {
    add({ testCaseIds: casesWhere((tc) => /all fields empty/i.test(tc.title)), category: "invalid", description: "All fields empty", values: Object.fromEntries(c.fields.map((f) => [f.field, null])), expectedOutcome: "reject", expectedMessage: "Required-field messages" });
  }

  for (const f of c.fields) {
    // Missing required
    if (f.required) {
      add({ testCaseIds: forField(f, "required"), category: "invalid", description: `${f.label} missing`, values: { ...validRecord(), [f.field]: null }, expectedOutcome: "reject", expectedMessage: `${f.label} is required` });
    }
    const textLike = f.dataType === "string" && !f.enumValues.length;
    const ids = forField(f, "boundary");
    // Length boundaries
    if (textLike && f.minLength != null) {
      const mk = (n: number) => (f.semanticType === "password" ? "Aa1" + "b".repeat(Math.max(0, n - 3)) : "a".repeat(n)).slice(0, Math.max(n, 0));
      add({ testCaseIds: ids, category: "boundary", description: `${f.label} at min-1 (${f.minLength - 1} chars)`, values: withConfirm(c, { ...validRecord(), [f.field]: mk(f.minLength - 1) }, f), expectedOutcome: "reject", expectedMessage: `At least ${f.minLength} characters` });
      add({ testCaseIds: ids, category: "boundary", description: `${f.label} at min (${f.minLength} chars)`, values: withConfirm(c, { ...validRecord(), [f.field]: mk(f.minLength) }, f), expectedOutcome: "accept", expectedMessage: null });
    }
    if (textLike && f.maxLength != null) {
      // Use characters the field's format allows (digits for CVV/ZIP/card...), so only the length varies.
      const numeric = /\[0-9\]|\\d/.test(f.pattern ?? "") || ["card_cvv", "card_number", "postal_code", "phone"].includes(f.semanticType);
      const fill = (n: number) => (numeric ? "9" : "A").repeat(n);
      // Codes checked against a server-side list (coupons) can't be "accepted" by length alone.
      if (f.semanticType !== "coupon_code") {
        add({ testCaseIds: ids, category: "boundary", description: `${f.label} at max (${f.maxLength} chars)`, values: { ...validRecord(), [f.field]: fill(f.maxLength) }, expectedOutcome: "accept", expectedMessage: null });
      }
      add({ testCaseIds: ids, category: "boundary", description: `${f.label} at max+1 (${f.maxLength + 1} chars)`, values: { ...validRecord(), [f.field]: fill(f.maxLength + 1) }, expectedOutcome: "reject", expectedMessage: `At most ${f.maxLength} characters` });
    }
    // Numeric range
    if (f.dataType === "number" && (f.min != null || f.max != null)) {
      const pts: Array<[number, "accept" | "reject", string]> = [];
      if (f.min != null) pts.push([Number(f.min) - 1, "reject", "min-1"], [Number(f.min), "accept", "min"]);
      if (f.max != null) pts.push([Number(f.max), "accept", "max"], [Number(f.max) + 1, "reject", "max+1"]);
      for (const [v, outcome, label] of pts) {
        add({ testCaseIds: ids, category: "boundary", description: `${f.label} = ${v} (${label})`, values: { ...validRecord(), [f.field]: String(v) }, expectedOutcome: outcome, expectedMessage: outcome === "reject" ? `Must be between ${f.min ?? "-∞"} and ${f.max ?? "∞"}` : null });
      }
    }
    // Format
    const bad = invalidFormatValue(f);
    if (bad && f.semanticType !== "password_confirmation") {
      add({ testCaseIds: forField(f, "format"), category: "invalid", description: `${f.label}: ${bad.why}`, values: { ...validRecord(), [f.field]: bad.value }, expectedOutcome: "reject", expectedMessage: `Invalid ${f.label}` });
    }
  }

  // Cross-field
  const confirm = c.fields.find((f) => f.semanticType === "password_confirmation");
  if (confirm) {
    add({ testCaseIds: casesWhere((tc) => tc.tags.includes("cross-field")), category: "invalid", description: "Password confirmation does not match", values: { ...validRecord(), [confirm.field]: "Mismatch!9Z" }, expectedOutcome: "reject", expectedMessage: "Passwords do not match" });
  }

  // Adversarial on free-text fields
  const textFields = c.fields.filter(isFreeText);
  if (textFields.length) {
    for (const adv of ADVERSARIAL_VALUES) {
      const rec = validRecord();
      for (const f of textFields) rec[f.field] = f.maxLength != null ? adv.value.slice(0, f.maxLength) : adv.value;
      const isSec = /XSS|SQL/.test(adv.why);
      add({
        testCaseIds: casesWhere((tc) => tc.tags.includes(isSec ? "security" : "i18n")),
        category: "adversarial",
        description: `${adv.why} in ${textFields.map((f) => f.label).join(", ")}`,
        values: rec,
        expectedOutcome: adv.why === "whitespace only" ? "reject" : "accept",
        expectedMessage: isSec ? "Stored and rendered escaped (or rejected); no script execution or DB error" : null,
      });
    }
  }

  // Link exploration-finding test cases to the records that reproduce them
  for (const tc of cases.filter((t) => t.tags.includes("finding"))) {
    const t = tc.title + " " + tc.expectedResult;
    const match = (r: Omit<TestDataRecord, "id">) =>
      (/empty submission/i.test(t) && r.description === "All fields empty") ||
      (/format-invalid|format validation/i.test(t) && r.category === "invalid" && r.description.includes(":")) ||
      (/limit mismatch/i.test(t) && r.category === "boundary" && /at max \(/.test(r.description)) ||
      (/length check missing/i.test(t) && r.category === "boundary" && /at max\+1/.test(r.description));
    for (const r of records) if (match(r) && !r.testCaseIds.includes(tc.id)) r.testCaseIds.push(tc.id);
  }

  return records.map((r, i) => ({ id: `${prefix}-${String(i + 1).padStart(3, "0")}`, ...r }));
}

/** Keep password confirmation in sync when a password variant is generated. */
function withConfirm(c: FormContract, rec: Record<string, string | null>, changed: FieldContract) {
  if (changed.semanticType !== "password") return rec;
  const confirm = c.fields.find((f) => f.semanticType === "password_confirmation");
  if (confirm) rec[confirm.field] = rec[changed.field] ?? null;
  return rec;
}
