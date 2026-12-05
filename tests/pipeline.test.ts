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
    assert.equal(result.knowledge.pages.length, 4);
    // shipping-form is step 1 of the order flow, so it is not listed as a single form
    assert.deepEqual(result.knowledge.forms.map((f) => f.formId).sort(), ["checkout-form", "newsletter-form", "signup-form"]);
  });

  it("discovers the planted bugs", () => {
    const findings = (id: string) => result.knowledge.contracts.find((c) => c.formId === id)!.findings.join(" ");
    assert.match(findings("signup-form"), /limit mismatch/i);
    assert.match(findings("newsletter-form"), /accepted an empty submission/i);
    assert.match(findings("checkout-form"), /length check missing.*cardName/);
    assert.doesNotMatch(findings("checkout-form"), /mismatch|accepted an empty/, "no false positives on checkout");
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

  /* ------------------------- multi-page flows ------------------------- */

  const flow = () => result.knowledge.flowContracts.find((f) => f.flowId === "order")!;

  it("auto-detects the order wizard as one 4-step module", () => {
    assert.ok(flow(), "order flow detected");
    assert.deepEqual(flow().steps.map((s) => s.contract.formId), ["shipping-form", "delivery-form", "payment-form", "review-form"]);
    const obs = result.knowledge.flows.find((f) => f.flowId === "order")!;
    assert.equal(obs.completed, true);
    assert.match(obs.finalHeading, /thank you/i);
  });

  it("finds the flow's bugs: missing step guard, limit mismatch, missing length checks", () => {
    const f = flow().findings.join("\n");
    assert.match(f, /Step guard missing: step 4/);
    assert.doesNotMatch(f, /Step guard missing: step [23]/, "steps 2 and 3 are guarded");
    assert.match(f, /Step 2.*limit mismatch.*60 characters/);
    assert.match(f, /Step 1.*length check missing.*address, city/);
    assert.ok(flow().crossStepRules.some((r) => /step 1 .*shown again on step 4/i.test(r)), "carry-over to the review page");
  });

  it("writes module-level test cases", () => {
    const cases = result.testCases.filter((t) => t.formId === "order");
    assert.ok(cases.every((t) => t.id.startsWith("TC-FLOW-ORDER-")));
    assert.ok(cases.some((t) => t.tags.includes("e2e") && t.tags.includes("happy-path")));
    for (const n of [1, 2, 3, 4]) assert.ok(cases.some((t) => t.tags.includes(`step:${n}`)), `cases for step ${n}`);
    assert.equal(cases.filter((t) => t.tags.includes("guard")).length, 3, "guard case for steps 2-4");
  });

  it("produces valid journeys the real server accepts end to end", async () => {
    const journeys = result.testData.filter((d) => d.formId === "order" && d.category === "valid" && !d.description.startsWith("[Step"));
    assert.ok(journeys.length >= 3);
    for (const r of journeys) {
      const values = Object.fromEntries(r.values.map((v) => [v.field, v.value]));
      let cookie = "";
      let last = 0;
      for (const [i, step] of ["shipping", "delivery", "payment", "review"].entries()) {
        const body = new URLSearchParams();
        for (const [k, v] of Object.entries(values)) {
          if (!k.startsWith(`step${i + 1}.`) || v == null) continue;
          const field = k.split(".")[1]!;
          body.set(field, field === "terms" ? (v === "true" ? "yes" : "") : v);
        }
        const res = await fetch(`${server.url}/order/${step}`, { method: "POST", body, redirect: "manual", headers: { cookie } });
        cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
        last = res.status;
        assert.ok(res.status < 400, `${r.id} rejected at step ${i + 1}`);
      }
      assert.equal(last, 200, `${r.id} reaches the confirmation`);
    }
  });

  it("can generate data for just one module", async () => {
    const only = await runPipeline({
      url: server.url, maxPages: 0, probe: true, useLlm: false, validCount: 1, log: () => {},
      knowledge: result.knowledge, agents: ["test-data"], flows: ["order"],
    });
    assert.equal(only.knowledge.contracts.length, 0, "single forms skipped");
    assert.ok(only.testData.length > 0 && only.testData.every((d) => d.formId === "order"));
    assert.ok(only.testData[0]!.values.some((v) => v.field === "step3.cardNumber"));
  });
});
