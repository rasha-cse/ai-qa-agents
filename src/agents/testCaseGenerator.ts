import { isFreeText } from "../heuristics.js";
import { structuredCall, type LlmOptions } from "../llm.js";
import { TestSuiteSchema, type AppKnowledge, type FlowContract, type FlowObservation, type FormContract, type TestCase } from "../types.js";

export interface TestCaseGeneratorOptions {
  useLlm: boolean;
  llm?: Partial<LlmOptions>;
  /** Extra instructions, e.g. "focus on security" or "write steps in Gherkin". */
  focus?: string;
  log?: (msg: string) => void;
}

/**
 * Test Case Generator Agent.
 * Turns the Explorer's knowledge (inferred contracts, probe results, findings)
 * into structured manual/automation-ready test cases.
 */
export class TestCaseGeneratorAgent {
  constructor(private readonly opts: TestCaseGeneratorOptions) {}

  private log(msg: string) {
    (this.opts.log ?? console.log)(`[test-cases] ${msg}`);
  }

  async run(knowledge: AppKnowledge): Promise<TestCase[]> {
    const all: TestCase[] = [];
    for (const contract of knowledge.contracts) {
      const form = knowledge.forms.find((f) => f.formId === contract.formId && f.pageUrl === contract.pageUrl);
      this.log(`generating test cases for "${contract.feature}" (${contract.formId})`);
      const cases = this.opts.useLlm
        ? await this.generateWithLlm(contract, form?.probes ?? [])
        : generateHeuristicCases(contract);
      this.log(`  ${cases.length} test cases`);
      all.push(...cases);
    }
    for (const flow of knowledge.flowContracts) {
      this.log(`generating test cases for multi-page flow "${flow.name}" (${flow.steps.length} steps)`);
      const obs = knowledge.flows.find((f) => f.flowId === flow.flowId);
      const cases = this.opts.useLlm ? await this.generateFlowWithLlm(flow, obs) : generateFlowCases(flow);
      this.log(`  ${cases.length} test cases`);
      all.push(...cases);
    }
    return all;
  }

  private async generateFlowWithLlm(flow: FlowContract, obs: FlowObservation | undefined): Promise<TestCase[]> {
    const prefix = flowIdPrefix(flow.flowId);
    const evidence = obs && {
      completed: obs.completed, finalHeading: obs.finalHeading, directAccess: obs.directAccess,
      backNavigation: obs.backNavigation, carryOver: obs.carryOver, notes: obs.notes,
      stepProbes: obs.steps.map((s) => ({ step: s.step, probes: s.form.probes.map((p) => ({ probe: p.probe, messages: p.visibleMessages, status: p.network.map((n) => n.status) })) })),
    };
    const result = await structuredCall({
      schema: TestSuiteSchema,
      options: this.opts.llm,
      system:
        "You are the Test Case Generator Agent in a multi-agent QA system. You are testing a multi-page flow " +
        "(a module such as a checkout or registration wizard) that an Exploratory Testing Agent walked through. " +
        "Write test cases at module level, the way a senior QA engineer would: end-to-end journeys (all fields, " +
        "required fields only), per-step validation (required, boundaries, formats) with earlier steps completed " +
        "as preconditions, step guards (opening a later step's URL directly), back/forward and refresh " +
        "behaviour, data carried to later steps and the summary, editing an earlier step, double submission of " +
        "the final step, abandoning and restarting, accessibility of the progress indicator, and one test per " +
        "exploration finding. Steps must be concrete. Refer to fields as 'stepN.field' in fieldsUnderTest. " +
        "Tag per-step cases with 'step:N' and journeys with 'e2e'. Each test case states its dataRequirement " +
        "('None' when it needs no data). Use priorities P1, P2, P3.",
      user:
        `Module: ${flow.name} (starts at ${flow.startUrl})
` +
        `Use ids ${prefix}-001, ${prefix}-002, ... and formId "${flow.flowId}".\n` +
        (this.opts.focus ? `Extra focus from the QA engineer: ${this.opts.focus}\n` : "") +
        "\nFlow contract:\n```json\n" + JSON.stringify(flow, null, 1) + "\n```\n" +
        "\nExploration evidence:\n```json\n" + JSON.stringify(evidence ?? {}, null, 1).slice(0, 30000) + "\n```",
    });
    return result.testCases.map((tc) => ({ ...tc, formId: flow.flowId }));
  }

  private async generateWithLlm(contract: FormContract, probes: unknown[]): Promise<TestCase[]> {
    const prefix = idPrefix(contract.formId);
    const result = await structuredCall({
      schema: TestSuiteSchema,
      options: this.opts.llm,
      system:
        "You are the Test Case Generator Agent in a multi-agent QA system. An Exploratory Testing Agent has " +
        "already explored the application and inferred a data contract for each form from its DOM, validation " +
        "messages and API traffic. Write a thorough but non-redundant set of test cases a senior QA engineer " +
        "would sign off: happy paths, required-field checks, boundary values (min-1, min, max, max+1), format " +
        "validation, cross-field rules, security (XSS, SQL injection, auth/IDOR if relevant), accessibility " +
        "(labels, keyboard, error announcement) and a test for every exploration finding. Steps must be " +
        "concrete and executable against the observed page. Each test case must state its dataRequirement so " +
        "the Test Data Factory Agent can produce data for it. Use priorities P1 (blocking), P2, P3.",
      user:
        `Feature: ${contract.feature}\nPage: ${contract.pageUrl}\n` +
        `Use ids ${prefix}-001, ${prefix}-002, ... and formId "${contract.formId}".\n` +
        (this.opts.focus ? `Extra focus from the QA engineer: ${this.opts.focus}\n` : "") +
        "\nInferred contract:\n```json\n" + JSON.stringify(contract, null, 1) + "\n```\n" +
        "\nProbe evidence from exploration:\n```json\n" + JSON.stringify(probes, null, 1).slice(0, 30000) + "\n```",
    });
    return result.testCases.map((tc) => ({ ...tc, formId: contract.formId }));
  }
}

export function flowIdPrefix(flowId: string): string {
  return "TC-FLOW-" + flowId.replace(/[^a-z0-9]+/gi, "-").toUpperCase();
}

/** Deterministic module-level test cases for a multi-page flow (offline mode). */
export function generateFlowCases(flow: FlowContract): TestCase[] {
  const cases: Omit<TestCase, "id">[] = [];
  const n = flow.steps.length;
  const allFields = flow.steps.flatMap((s) => s.contract.fields.map((f) => `step${s.step}.${f.field}`));
  const reqFields = flow.steps.flatMap((s) => s.contract.fields.filter((f) => f.required).map((f) => `step${s.step}.${f.field}`));
  const base = { formId: flow.flowId, preconditions: [`Start a new session (no earlier progress in "${flow.name}")`] };
  const walk = (how: string) => [
    `Open ${flow.startUrl}`,
    ...flow.steps.map((s) => `Step ${s.step} – ${s.name}: ${how}, then continue`),
  ];

  cases.push({
    ...base, title: `${flow.name}: complete the whole flow with valid data`, type: "functional", priority: "P1",
    steps: walk("fill every field with valid data"),
    expectedResult: `Each step moves to the next and the flow ends on: ${flow.finalPage}`,
    fieldsUnderTest: allFields, dataRequirement: "One valid journey covering every step", tags: ["e2e", "happy-path", "smoke"],
  });
  if (reqFields.length < allFields.length) {
    cases.push({
      ...base, title: `${flow.name}: complete the flow with required fields only`, type: "functional", priority: "P2",
      steps: walk("fill only the required fields"),
      expectedResult: `The flow completes without optional data and ends on: ${flow.finalPage}`,
      fieldsUnderTest: reqFields, dataRequirement: "One journey with only required fields", tags: ["e2e", "minimal"],
    });
  }

  // Per-step validation, with earlier steps as preconditions
  for (const step of flow.steps) {
    const stepCases = generateHeuristicCases({ ...step.contract, findings: [] })
      .filter((tc) => tc.type !== "accessibility" && !tc.tags.includes("finding"));
    for (const { id: _oldId, ...tc } of stepCases) {
      const reach = step.step > 1 ? `Open ${flow.startUrl} and complete steps 1–${step.step - 1} with valid data` : `Open ${flow.startUrl}`;
      cases.push({
        ...tc,
        formId: flow.flowId,
        title: `[Step ${step.step}: ${step.name}] ${tc.title.replace(/^[^:]*?: (submit|script|Unicode|each)/, (m, w) => w.charAt(0).toUpperCase() + w.slice(1))}`,
        preconditions: [...base.preconditions, ...(step.step > 1 ? [`Steps 1–${step.step - 1} completed with valid data`] : [])],
        steps: tc.steps.map((st) => (st.startsWith("Open ") ? reach : st)),
        expectedResult: tc.type === "negative" ? `${tc.expectedResult}; the user stays on step ${step.step}` : tc.expectedResult,
        fieldsUnderTest: tc.fieldsUnderTest.map((f) => `step${step.step}.${f}`),
        tags: [...tc.tags, `step:${step.step}`],
      });
    }
  }

  // Navigation and state across steps
  for (const step of flow.steps.slice(1)) {
    cases.push({
      ...base, title: `Step guard: step ${step.step} (${step.name}) cannot be opened before earlier steps`, type: "security", priority: "P1",
      steps: [`In a new session, open ${step.pageUrl} directly`],
      expectedResult: "The user is redirected to the first incomplete step; no data from other users or sessions is shown",
      fieldsUnderTest: [], dataRequirement: "None", tags: ["navigation", "guard"],
    });
  }
  if (n >= 2) {
    cases.push({
      ...base, title: `${flow.name}: Back from step 2 to step 1 keeps the entered data`, type: "usability", priority: "P2",
      steps: [`Open ${flow.startUrl}`, "Complete step 1 with valid data", "On step 2, use the browser Back button (and the app's Back link if present)"],
      expectedResult: "Step 1 shows the data entered before; continuing again does not create duplicates",
      fieldsUnderTest: flow.steps[0]!.contract.fields.map((f) => `step1.${f.field}`), dataRequirement: "One valid journey", tags: ["navigation", "state"],
    });
    cases.push({
      ...base, title: `${flow.name}: refreshing a step keeps progress`, type: "usability", priority: "P3",
      steps: [`Open ${flow.startUrl}`, "Complete step 1 with valid data", "Refresh the page on step 2"],
      expectedResult: "The user stays on step 2 and earlier data is kept",
      fieldsUnderTest: [], dataRequirement: "One valid journey", tags: ["navigation", "state"],
    });
  }
  for (const rule of flow.crossStepRules.filter((r) => /shown again/.test(r))) {
    cases.push({
      ...base, title: `Data carry-over: ${rule}`, type: "integration", priority: "P2",
      steps: [...walk("fill every field with valid data").slice(0, -1), "Compare the summary with the data entered"],
      expectedResult: `${rule}, exactly as entered (escaped, not truncated)`,
      fieldsUnderTest: [], dataRequirement: "One valid journey", tags: ["carry-over", "e2e"],
    });
  }
  if (n >= 3) {
    cases.push({
      ...base, title: `${flow.name}: editing an earlier step updates the later summary`, type: "functional", priority: "P2",
      steps: [`Complete steps 1–${n - 1} with valid data`, "Go back to step 1 and change a value", "Continue to the last step"],
      expectedResult: "The summary shows the new value and nothing from the old one",
      fieldsUnderTest: [], dataRequirement: "Two valid journeys (original and edited values)", tags: ["state", "e2e"],
    });
  }
  const last = flow.steps[n - 1];
  if (last) {
    cases.push({
      ...base, title: `${flow.name}: submitting the last step twice is handled once`, type: "integration", priority: "P2",
      steps: [`Complete steps 1–${n - 1} with valid data`, `On step ${n} (${last.name}), double-click the submit button or resubmit after Back`],
      expectedResult: "Only one result is created (e.g. one order); the second submit is blocked or shows the same confirmation",
      fieldsUnderTest: [], dataRequirement: "One valid journey", tags: ["idempotency", "e2e"],
    });
  }
  cases.push({
    ...base, title: `${flow.name}: abandoning and restarting the flow`, type: "usability", priority: "P3",
    steps: [`Complete step 1 of ${flow.name}`, "Leave the flow (navigate away) and come back to the start URL"],
    expectedResult: "The flow resumes or restarts predictably, without broken or half-saved state",
    fieldsUnderTest: [], dataRequirement: "One valid journey", tags: ["state"],
  });
  cases.push({
    ...base, title: `${flow.name}: progress indicator and errors are accessible`, type: "accessibility", priority: "P3",
    steps: ["Go through every step with the keyboard only", "Trigger a validation error on each step", "Check with a screen reader"],
    expectedResult: "The current step is announced (e.g. aria-current), focus moves to the new step's heading or first error, and errors are linked to their fields",
    fieldsUnderTest: [], dataRequirement: "None", tags: ["a11y", "wcag"],
  });
  for (const finding of flow.findings) {
    cases.push({
      ...base, title: `Exploration finding: ${finding.slice(0, 90)}`, type: "integration", priority: "P1",
      steps: ["Reproduce the behaviour seen during exploration (see expected result)"],
      expectedResult: `The flow behaves correctly. Observed: ${finding}`,
      fieldsUnderTest: [], dataRequirement: /guard/i.test(finding) ? "None" : "Data reproducing the finding", tags: ["finding"],
    });
  }

  const prefix = flowIdPrefix(flow.flowId);
  return cases.map((tc, i) => ({ id: `${prefix}-${String(i + 1).padStart(3, "0")}`, ...tc }));
}

export function idPrefix(formId: string): string {
  return "TC-" + formId.replace(/[-_]?form$/i, "").replace(/[^a-z0-9]+/gi, "-").toUpperCase().replace(/^-|-$/g, "");
}

/** Deterministic test cases from the contract (offline mode). */
export function generateHeuristicCases(c: FormContract): TestCase[] {
  const prefix = idPrefix(c.formId);
  const cases: Omit<TestCase, "id">[] = [];
  const open = `Open ${c.pageUrl}`;
  const submit = "Click the submit button";
  const base = { formId: c.formId, preconditions: [`${c.feature} page is reachable`] };

  cases.push({
    ...base, title: `${c.feature}: submit with all valid data`, type: "functional", priority: "P1",
    steps: [open, "Fill every field with valid data", submit],
    expectedResult: "Submission succeeds and a success confirmation is shown",
    fieldsUnderTest: c.fields.map((f) => f.field), dataRequirement: "One fully valid record", tags: ["smoke", "happy-path"],
  });

  const required = c.fields.filter((f) => f.required);
  if (required.length) {
    cases.push({
      ...base, title: `${c.feature}: submit with all fields empty`, type: "negative", priority: "P1",
      steps: [open, "Leave all fields empty", submit],
      expectedResult: `Submission is blocked and required messages are shown for: ${required.map((f) => f.label).join(", ")}`,
      fieldsUnderTest: required.map((f) => f.field), dataRequirement: "A record with every field empty", tags: ["validation"],
    });
  }
  for (const f of required) {
    cases.push({
      ...base, title: `${f.label}: required field left empty`, type: "negative", priority: "P2",
      steps: [open, `Fill all fields with valid data except leave "${f.label}" empty`, submit],
      expectedResult: `A required-field error is shown for "${f.label}" and nothing is saved`,
      fieldsUnderTest: [f.field], dataRequirement: `Valid record with ${f.field} empty`, tags: ["validation", "required"],
    });
  }
  for (const f of c.fields) {
    if (f.minLength != null) {
      cases.push({
        ...base, title: `${f.label}: length boundaries around minimum ${f.minLength}`, type: "boundary", priority: "P2",
        steps: [open, `Enter ${f.minLength - 1} characters in "${f.label}" and submit`, `Enter exactly ${f.minLength} characters and submit`],
        expectedResult: `${f.minLength - 1} characters is rejected; ${f.minLength} characters is accepted`,
        fieldsUnderTest: [f.field], dataRequirement: `${f.field} at min-1 and min length`, tags: ["boundary"],
      });
    }
    if (f.maxLength != null) {
      cases.push({
        ...base, title: `${f.label}: length boundaries around maximum ${f.maxLength}`, type: "boundary", priority: "P2",
        steps: [open, `Enter exactly ${f.maxLength} characters in "${f.label}" and submit`, `Try to enter ${f.maxLength + 1} characters`],
        expectedResult: `${f.maxLength} characters is accepted end-to-end (UI and API); input beyond ${f.maxLength} is prevented or rejected`,
        fieldsUnderTest: [f.field], dataRequirement: `${f.field} at max and max+1 length`, tags: ["boundary"],
      });
    }
    if ((f.min != null || f.max != null) && f.dataType === "number") {
      cases.push({
        ...base, title: `${f.label}: numeric range ${f.min ?? "-∞"}..${f.max ?? "∞"}`, type: "boundary", priority: "P2",
        steps: [open, `Enter values below, at and above the range in "${f.label}"`, submit],
        expectedResult: "Only values inside the range are accepted",
        fieldsUnderTest: [f.field], dataRequirement: `${f.field} at min-1, min, max, max+1`, tags: ["boundary"],
      });
    }
    if (["email", "phone", "postal_code", "card_number", "card_expiry", "card_cvv", "url", "date_of_birth", "password"].includes(f.semanticType) || f.pattern) {
      cases.push({
        ...base, title: `${f.label}: invalid format is rejected`, type: "negative", priority: "P2",
        steps: [open, `Enter an invalid ${f.semanticType.replace(/_/g, " ")} in "${f.label}"`, "Fill other fields validly", submit],
        expectedResult: `A clear format error is shown for "${f.label}"${f.rules.length ? ` (${f.rules.join("; ")})` : ""}`,
        fieldsUnderTest: [f.field], dataRequirement: `Invalid ${f.semanticType} value for ${f.field}`, tags: ["validation", "format"],
      });
    }
    if (f.enumValues.length) {
      cases.push({
        ...base, title: `${f.label}: each allowed option can be submitted`, type: "functional", priority: "P3",
        steps: [open, `Submit once for each option of "${f.label}": ${f.enumValues.join(", ")}`],
        expectedResult: "Every option is accepted and stored correctly",
        fieldsUnderTest: [f.field], dataRequirement: `One valid record per ${f.field} option`, tags: ["options"],
      });
    }
  }
  for (const rule of c.crossFieldRules) {
    cases.push({
      ...base, title: `Cross-field rule: ${rule}`, type: "negative", priority: "P2",
      steps: [open, "Fill the form so that this rule is violated", submit],
      expectedResult: `Submission is rejected with a message explaining: ${rule}`,
      fieldsUnderTest: [], dataRequirement: `Record violating "${rule}"`, tags: ["cross-field"],
    });
  }
  const textFields = c.fields.filter(isFreeText);
  if (textFields.length) {
    cases.push({
      ...base, title: `${c.feature}: script and SQL injection payloads are handled safely`, type: "security", priority: "P1",
      steps: [open, `Enter XSS and SQL injection payloads into: ${textFields.map((f) => f.label).join(", ")}`, submit, "Inspect the page and any page that displays the saved data"],
      expectedResult: "Payloads are rejected or stored and displayed escaped; no script runs and no database error is exposed",
      fieldsUnderTest: textFields.map((f) => f.field), dataRequirement: "Adversarial payloads for text fields", tags: ["security", "owasp"],
    });
    cases.push({
      ...base, title: `${c.feature}: Unicode and emoji input`, type: "functional", priority: "P3",
      steps: [open, "Enter names/text with accents, CJK, RTL script and emoji", submit],
      expectedResult: "Input is accepted (or rejected with a clear message) and stored without corruption",
      fieldsUnderTest: textFields.map((f) => f.field), dataRequirement: "Unicode values for text fields", tags: ["i18n"],
    });
  }
  cases.push({
    ...base, title: `${c.feature}: form is usable with keyboard and screen reader`, type: "accessibility", priority: "P3",
    steps: [open, "Tab through every field and the submit button", "Trigger a validation error", "Check labels and error announcements with a screen reader"],
    expectedResult: "Every field has a visible label, focus order is logical, and errors are announced and linked to their fields",
    fieldsUnderTest: c.fields.map((f) => f.field), dataRequirement: "None", tags: ["a11y", "wcag"],
  });
  for (const finding of c.findings) {
    cases.push({
      ...base, title: `Exploration finding: ${finding.slice(0, 90)}`, type: "integration", priority: "P1",
      steps: [open, "Reproduce the behaviour seen during exploration (see expected result)", "Compare UI validation with the API response"],
      expectedResult: `Client and server rules agree. Observed: ${finding}`,
      fieldsUnderTest: [], dataRequirement: "Data reproducing the finding", tags: ["finding", "client-server-mismatch"],
    });
  }

  return cases.map((tc, i) => ({ id: `${prefix}-${String(i + 1).padStart(3, "0")}`, ...tc }));
}
