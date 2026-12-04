import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { startDemoServer } from "../demo-app/server.js";
import { inferSemanticType, sampleFromPattern } from "../src/heuristics.js";
import { runPipeline } from "../src/orchestrator.js";
import type { RunResult } from "../src/exporters.js";
import type { FieldObservation } from "../src/types.js";

const field = (o: Partial<FieldObservation>): FieldObservation => ({
  name: "x", tag: "input", type: "text", label: "", placeholder: "", required: false,
  minLength: null, maxLength: null, min: null, max: null, pattern: null, options: [], autocomplete: "", ...o,
});

describe("heuristics", () => {
  it("infers semantic types from names and labels", () => {
    assert.equal(inferSemanticType(field({ name: "fullName", label: "Full name" })), "full_name");
    assert.equal(inferSemanticType(field({ name: "lname" })), "last_name");
    assert.equal(inferSemanticType(field({ name: "confirmPassword", type: "password" })), "password_confirmation");
    assert.equal(inferSemanticType(field({ name: "zip", label: "ZIP / Postal code" })), "postal_code");
    assert.equal(inferSemanticType(field({ name: "cvv" })), "card_cvv");
  });

  it("generates values matching simple patterns", () => {
    for (const p of ["[0-9]{5}", "\\d{3}", "[A-Z]{2}[0-9]{4}"]) {
      assert.match(sampleFromPattern(p), new RegExp(`^${p}$`));
    }
  });
});

describe("pipeline against the demo app (offline mode)", () => {
  let server: Awaited<ReturnType<typeof startDemoServer>>;
  let result: RunResult;

  before(async () => {
    server = await startDemoServer(0);
    result = await runPipeline({ url: server.url, maxPages: 5, probe: true, useLlm: false, validCount: 2, seed: 7, log: () => {} });
  });
  after(async () => server?.close());

  it("explores every page and form", () => {
    assert.equal(result.knowledge.pages.length, 3);
    assert.deepEqual(result.knowledge.forms.map((f) => f.formId).sort(), ["checkout-form", "newsletter-form", "signup-form"]);
  });

  it("discovers the planted bugs", () => {
    const findings = (id: string) => result.knowledge.contracts.find((c) => c.formId === id)!.findings.join(" ");
    assert.match(findings("signup-form"), /limit mismatch/i);
    assert.match(findings("newsletter-form"), /accepted an empty submission/i);
    assert.equal(findings("checkout-form"), "", "no false positives on checkout");
  });

  it("learns the API endpoint without a schema", () => {
    const signup = result.knowledge.contracts.find((c) => c.formId === "signup-form")!;
    assert.equal(signup.endpoint, "POST /api/users");
  });

  it("links every data-dependent test case to test data", () => {
    const unlinked = result.testCases.filter(
      (tc) => tc.dataRequirement !== "None" && !result.testData.some((d) => d.testCaseIds.includes(tc.id)),
    );
    assert.deepEqual(unlinked.map((t) => t.id), []);
  });

  it("can run the Test Data Factory alone, reusing the exploration", async () => {
    const dataOnly = await runPipeline({
      url: server.url, maxPages: 5, probe: true, useLlm: false, validCount: 25, seed: 7, log: () => {},
      knowledge: result.knowledge, agents: ["test-data"], forms: ["signup-form"], categories: ["valid"],
    });
    assert.deepEqual(dataOnly.ran, { testCases: false, testData: true });
    assert.equal(dataOnly.testCases.length, 0);
    assert.ok(dataOnly.testData.length >= 25);
    assert.ok(dataOnly.testData.every((d) => d.formId === "signup-form" && d.category === "valid" && d.testCaseIds.length === 0));
  });

  it("produces valid signup data the real API accepts", async () => {
    const valid = result.testData.filter((d) => d.formId === "signup-form" && d.category === "valid");
    assert.ok(valid.length >= 2);
    for (const r of valid) {
      const body = Object.fromEntries(r.values.map((v) => [v.field, v.field === "terms" ? v.value === "true" : v.value ?? ""]));
      const res = await fetch(`${server.url}/api/users`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      assert.equal(res.status, 201, `${r.id}: ${await res.text()}`);
    }
  });
});
