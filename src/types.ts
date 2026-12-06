import { z } from "zod";

/* ------------------------------------------------------------------ */
/*  Explorer output: raw observations of the app under test            */
/* ------------------------------------------------------------------ */

export const FieldObservationSchema = z.object({
  name: z.string(),
  tag: z.string(),
  type: z.string(),
  label: z.string(),
  placeholder: z.string(),
  required: z.boolean(),
  minLength: z.number().nullable(),
  maxLength: z.number().nullable(),
  min: z.string().nullable(),
  max: z.string().nullable(),
  pattern: z.string().nullable(),
  options: z.array(z.string()),
  autocomplete: z.string(),
});
export type FieldObservation = z.infer<typeof FieldObservationSchema>;

export const NetworkCallSchema = z.object({
  method: z.string(),
  url: z.string(),
  status: z.number(),
  requestBody: z.string().nullable(),
  responseBody: z.string().nullable(),
});
export type NetworkCall = z.infer<typeof NetworkCallSchema>;

export const ProbeResultSchema = z.object({
  probe: z.string(),
  description: z.string(),
  inputs: z.array(z.object({ field: z.string(), value: z.string() })),
  html5Messages: z.array(z.object({ field: z.string(), message: z.string() })),
  visibleMessages: z.array(z.string()),
  network: z.array(NetworkCallSchema),
  urlAfter: z.string(),
});
export type ProbeResult = z.infer<typeof ProbeResultSchema>;

export const FormObservationSchema = z.object({
  formId: z.string(),
  pageUrl: z.string(),
  pageTitle: z.string(),
  heading: z.string(),
  submitLabel: z.string(),
  fields: z.array(FieldObservationSchema),
  probes: z.array(ProbeResultSchema),
});
export type FormObservation = z.infer<typeof FormObservationSchema>;

export const PageObservationSchema = z.object({
  url: z.string(),
  title: z.string(),
  headings: z.array(z.string()),
  links: z.array(z.string()),
  formIds: z.array(z.string()),
});
export type PageObservation = z.infer<typeof PageObservationSchema>;

/* ------------------------------------------------------------------ */
/*  Explorer analysis: the inferred data contract (no DB schema used)  */
/* ------------------------------------------------------------------ */

export const SemanticTypes = [
  "email", "password", "password_confirmation", "first_name", "last_name", "full_name",
  "username", "phone", "postal_code", "city", "country", "street_address", "date",
  "date_of_birth", "card_number", "card_expiry", "card_cvv", "quantity", "amount",
  "url", "coupon_code", "boolean_consent", "free_text", "enum", "number", "unknown",
] as const;

export const FieldContractSchema = z.object({
  field: z.string(),
  label: z.string(),
  semanticType: z.enum(SemanticTypes),
  dataType: z.enum(["string", "number", "boolean", "date"]),
  required: z.boolean(),
  minLength: z.number().nullable(),
  maxLength: z.number().nullable(),
  min: z.string().nullable(),
  max: z.string().nullable(),
  pattern: z.string().nullable(),
  enumValues: z.array(z.string()),
  rules: z.array(z.string()).describe("Business/validation rules in plain English"),
  evidence: z.array(z.string()).describe("Where each rule was observed"),
  confidence: z.number().describe("0..1 confidence in this contract"),
});
export type FieldContract = z.infer<typeof FieldContractSchema>;

export const FormContractSchema = z.object({
  formId: z.string(),
  feature: z.string().describe("Human name of the feature, e.g. 'User signup'"),
  pageUrl: z.string(),
  endpoint: z.string().nullable().describe("API endpoint the form submits to, if observed"),
  fields: z.array(FieldContractSchema),
  crossFieldRules: z.array(z.string()),
  findings: z.array(z.string()).describe("Suspicious behaviour noticed during exploration, e.g. client/server validation mismatch"),
});
export type FormContract = z.infer<typeof FormContractSchema>;

/* ------------------------------------------------------------------ */
/*  Multi-page flows (modules): e.g. shipping → delivery → payment     */
/* ------------------------------------------------------------------ */

export const FlowStepObservationSchema = z.object({
  step: z.number().describe("1-based step number"),
  name: z.string(),
  form: FormObservationSchema,
  /** Values used to get past this step (replayed to reach later steps). */
  validValues: z.array(z.object({ field: z.string(), value: z.string().nullable() })),
});
export type FlowStepObservation = z.infer<typeof FlowStepObservationSchema>;

export const FlowObservationSchema = z.object({
  flowId: z.string(),
  name: z.string(),
  startUrl: z.string(),
  source: z.enum(["declared", "auto-detected"]),
  steps: z.array(FlowStepObservationSchema),
  completed: z.boolean().describe("A final page without a form was reached"),
  finalUrl: z.string().nullable(),
  finalHeading: z.string(),
  finalText: z.string(),
  directAccess: z.array(z.object({
    step: z.number(), url: z.string(), reachable: z.boolean(), landedOn: z.string(),
  })),
  backNavigation: z.object({ fromStep: z.number(), toStep: z.number(), preserved: z.boolean().nullable(), lostFields: z.array(z.string()) }).nullable(),
  carryOver: z.array(z.object({ fromStep: z.number(), field: z.string(), value: z.string(), shownOn: z.string() })),
  notes: z.array(z.string()),
});
export type FlowObservation = z.infer<typeof FlowObservationSchema>;

export const FlowContractSchema = z.object({
  flowId: z.string(),
  name: z.string().describe("Human name of the module, e.g. 'Checkout'"),
  startUrl: z.string(),
  steps: z.array(z.object({
    step: z.number(),
    name: z.string(),
    pageUrl: z.string(),
    contract: FormContractSchema,
  })),
  finalPage: z.string().describe("What the user sees after the last step, e.g. 'Order confirmation with order number'"),
  crossStepRules: z.array(z.string()).describe("Rules spanning steps: guards, data carried to later steps, totals"),
  findings: z.array(z.string()),
});
export type FlowContract = z.infer<typeof FlowContractSchema>;

export const AppKnowledgeSchema = z.object({
  startUrl: z.string(),
  exploredAt: z.string(),
  pages: z.array(PageObservationSchema),
  forms: z.array(FormObservationSchema),
  contracts: z.array(FormContractSchema),
  flows: z.array(FlowObservationSchema).default([]),
  flowContracts: z.array(FlowContractSchema).default([]),
});
export type AppKnowledge = z.infer<typeof AppKnowledgeSchema>;

/* ------------------------------------------------------------------ */
/*  Test Case Generator output                                         */
/* ------------------------------------------------------------------ */

export const TestCaseSchema = z.object({
  id: z.string().describe("e.g. TC-SIGNUP-001"),
  formId: z.string().describe("Form id, or flow id for multi-page module test cases"),
  title: z.string(),
  type: z.enum(["functional", "negative", "boundary", "security", "accessibility", "usability", "integration"]),
  priority: z.enum(["P1", "P2", "P3"]),
  preconditions: z.array(z.string()),
  steps: z.array(z.string()),
  expectedResult: z.string(),
  fieldsUnderTest: z.array(z.string()),
  dataRequirement: z.string().describe("What test data this case needs, in one sentence"),
  tags: z.array(z.string()),
});
export type TestCase = z.infer<typeof TestCaseSchema>;

export const TestSuiteSchema = z.object({
  testCases: z.array(TestCaseSchema),
});
export type TestSuite = z.infer<typeof TestSuiteSchema>;

/* ------------------------------------------------------------------ */
/*  Test Data Factory output                                           */
/* ------------------------------------------------------------------ */

export const FieldValueSchema = z.object({
  field: z.string().describe("Field name; for flows 'stepN.field', e.g. 'step2.cardNumber'"),
  value: z.string().nullable().describe("null means leave the field empty / omit it"),
});

export const TestDataRecordSchema = z.object({
  id: z.string().describe("e.g. TD-SIGNUP-001"),
  formId: z.string().describe("Form id, or flow id for multi-page module data"),
  testCaseIds: z.array(z.string()),
  category: z.enum(["valid", "boundary", "invalid", "adversarial"]),
  description: z.string(),
  values: z.array(FieldValueSchema),
  expectedOutcome: z.enum(["accept", "reject"]),
  expectedMessage: z.string().nullable(),
});
export type TestDataRecord = z.infer<typeof TestDataRecordSchema>;

export const TestDataSetSchema = z.object({
  records: z.array(TestDataRecordSchema),
});
export type TestDataSet = z.infer<typeof TestDataSetSchema>;
