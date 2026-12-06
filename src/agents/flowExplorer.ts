import type { Browser, Page } from "playwright";
import {
  buildProbePlan,
  closePage,
  extractForms,
  extractPage,
  fillField,
  formSignature,
  newIsolatedPage,
  pageText,
  pickPrimaryForm,
  runProbe,
  validValuesFor,
  waitAfterSubmit,
  type RawForm,
  type Values,
} from "../pageTools.js";
import { heuristicFieldContract } from "../heuristics.js";
import { heuristicFormContract } from "./explorer.js";
import type { FlowContract, FlowObservation, ProbeResult } from "../types.js";

export interface FlowSpec {
  name?: string;
  startUrl: string;
  source: "declared" | "auto-detected";
}

export interface FlowExploreOptions {
  probe: boolean;
  maxSteps: number;
  log: (msg: string) => void;
}

interface DiscoveredStep {
  raw: RawForm;
  url: string;
  title: string;
  name: string;
  valid: Values;
  advanceProbe: ProbeResult;
  /** e.g. a first valid attempt the server rejected */
  extraProbes: ProbeResult[];
}

const path = (u: string) => new URL(u).pathname;

/** "Order" when every step lives under /order/..., otherwise null. */
function sharedPathName(urls: string[]): string | null {
  const first = urls.map((u) => path(u).split("/").filter(Boolean)[0]);
  if (urls.length < 2 || !first[0] || first.some((x) => x !== first[0])) return null;
  return first[0].charAt(0).toUpperCase() + first[0].slice(1).replace(/[-_]/g, " ");
}

export const slug = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "flow";

/**
 * Explores one multi-page flow (a "module" such as checkout or registration):
 *  1. walks it with valid data, step by step, until a page without a form (the end),
 *  2. probes every step in context (earlier steps are replayed in a fresh session first),
 *  3. checks step guards (can step N be opened directly?), back navigation and
 *     whether data entered earlier is carried to later pages.
 */
export async function exploreFlow(browser: Browser, spec: FlowSpec, o: FlowExploreOptions): Promise<FlowObservation | null> {
  const log = (m: string) => o.log(`[explorer:flow] ${m}`);
  const notes: string[] = [];
  const steps: DiscoveredStep[] = [];
  const carryOver: FlowObservation["carryOver"] = [];
  let completed = false;
  let finalUrl: string | null = null;
  let finalHeading = "";
  let finalText = "";

  /* 1. Walk the flow with valid data */
  const page = await newIsolatedPage(browser);
  try {
    const resp = await page.goto(spec.startUrl, { waitUntil: "networkidle" }).catch(() => null);
    if (!resp || resp.status() >= 400) {
      log(`could not open ${spec.startUrl} (status ${resp?.status() ?? "no response"})`);
      return null;
    }
    for (let i = 0; i < o.maxSteps; i++) {
      const info = await extractPage(page);
      const text = await pageText(page);
      const where = `step ${i + 1}`;
      recordCarryOver(steps, text, where, carryOver);

      const form = pickPrimaryForm((await extractForms(page)).filter((f) => f.fields.length > 0));
      if (!form) {
        completed = steps.length > 0;
        finalUrl = page.url();
        finalHeading = info.headings[0] ?? info.title;
        finalText = text.slice(0, 600);
        carryOver.forEach((c) => c.shownOn === where && (c.shownOn = "final page"));
        log(`  reached the end: "${finalHeading}" (${path(finalUrl)})`);
        break;
      }

      const url = page.url();
      const name = info.headings[0] || form.heading || `Step ${i + 1}`;
      log(`  step ${i + 1}: "${name}" (${path(url)}, form "${form.formId}", ${form.fields.length} fields)`);
      let valid = validValuesFor(form);
      let advanceProbe = await runProbe(page, async () => {}, form, "valid-guess", "Submit with realistic values to move to the next step", valid);
      let advanced = await movedOn(page, url, form);

      if (!advanced) {
        // Like a tester would: note the rejection, then retry with required fields only and short values.
        const msgs = probeMessages(advanceProbe);
        notes.push(`Step ${i + 1} ("${name}"): the server rejected data that passes the browser's own rules.${msgs ? ` Messages: ${msgs}` : ""}`);
        log("  data within the browser's limits was rejected; retrying with required fields only");
        const minimal = minimalValues(form, valid);
        await page.goto(url, { waitUntil: "networkidle" }).catch(() => null);
        if ((await extractForms(page)).some((f) => formSignature(f) === formSignature(form))) {
          const retry = await runProbe(page, async () => {}, form, "valid-minimal", "Retry with required fields only and short values", minimal);
          if (await movedOn(page, url, form)) {
            valid = minimal;
            advanceProbe = { ...advanceProbe, probe: "valid-rejected" };
            steps.push({ raw: form, url, title: info.title, name, valid, advanceProbe: retry, extraProbes: [advanceProbe] });
            advanced = true;
            continue;
          }
          advanceProbe = retry;
        }
      }
      steps.push({ raw: form, url, title: info.title, name, valid, advanceProbe, extraProbes: [] });
      if (!advanced) {
        const msgs = probeMessages(advanceProbe);
        notes.push(`Stopped at step ${i + 1} ("${name}"): generated valid data did not move the flow forward.${msgs ? ` Messages: ${msgs}` : ""}`);
        log(`  could not get past step ${i + 1}`);
        break;
      }
      if (i === o.maxSteps - 1) notes.push(`Stopped after --max-steps ${o.maxSteps} steps`);
    }
  } finally {
    await closePage(page);
  }

  if (!steps.length) return null;
  if (spec.source === "auto-detected" && steps.length < 2) return null; // just a form with a thank-you page

  const flowName = spec.name ?? sharedPathName(steps.map((s) => s.url)) ?? steps[0]!.name;
  log(`"${flowName}": ${steps.length} step(s)${completed ? ", completed" : ", not completed"}`);

  /* 2. Probe each step in context */
  const probesPerStep: ProbeResult[][] = steps.map((s) => [s.advanceProbe, ...s.extraProbes]);
  if (o.probe) {
    for (let i = 0; i < steps.length; i++) {
      for (const p of buildProbePlan(steps[i]!.raw, { includeValid: false, valid: steps[i]!.valid })) {
        log(`  step ${i + 1} probe ${p.probe}`);
        const pg = await newIsolatedPage(browser);
        try {
          const prepare = async () => {
            if (!(await replay(pg, spec.startUrl, steps, i))) throw new Error("replay failed");
          };
          probesPerStep[i]!.push(await runProbe(pg, prepare, steps[i]!.raw, p.probe, p.description, p.values));
        } catch {
          notes.push(`Could not replay steps 1-${i} to probe step ${i + 1} (${p.probe})`);
        } finally {
          await closePage(pg);
        }
      }
    }
  }

  /* 3a. Step guards: open each later step directly in a fresh session */
  const directAccess: FlowObservation["directAccess"] = [];
  for (let i = 1; i < steps.length; i++) {
    const pg = await newIsolatedPage(browser);
    try {
      const resp = await pg.goto(steps[i]!.url, { waitUntil: "networkidle" }).catch(() => null);
      const landedOn = pg.url();
      const forms = await extractForms(pg);
      const reachable = Boolean(resp && resp.status() < 400) && path(landedOn) === path(steps[i]!.url) && forms.some((f) => formSignature(f) === formSignature(steps[i]!.raw));
      directAccess.push({ step: i + 1, url: steps[i]!.url, reachable, landedOn });
      log(`  direct access to step ${i + 1}: ${reachable ? "REACHABLE without earlier steps" : `redirected to ${path(landedOn)}`}`);
    } finally {
      await closePage(pg);
    }
  }

  /* 3b. Back navigation from step 2 to step 1 */
  let backNavigation: FlowObservation["backNavigation"] = null;
  if (steps.length >= 2) {
    const pg = await newIsolatedPage(browser);
    try {
      if (await replay(pg, spec.startUrl, steps, 1)) {
        await pg.goBack({ waitUntil: "networkidle" }).catch(() => null);
        const lostFields: string[] = [];
        for (const f of steps[0]!.raw.fields) {
          if (["password", "checkbox", "radio", "hidden"].includes(f.type)) continue;
          const expected = steps[0]!.valid[f.name];
          if (!expected) continue;
          const actual = await pg.locator(f.selector).first().inputValue({ timeout: 1500 }).catch(() => null);
          if (actual !== expected) lostFields.push(f.name);
        }
        backNavigation = { fromStep: 2, toStep: 1, preserved: lostFields.length === 0, lostFields };
        log(`  back from step 2 to 1: ${lostFields.length ? `lost ${lostFields.join(", ")}` : "data preserved"}`);
      }
    } finally {
      await closePage(pg);
    }
  }

  return {
    flowId: slug(flowName),
    name: flowName,
    startUrl: spec.startUrl,
    source: spec.source,
    steps: steps.map((s, i) => ({
      step: i + 1,
      name: s.name,
      form: {
        formId: s.raw.formId,
        pageUrl: s.url,
        pageTitle: s.title,
        heading: s.raw.heading,
        submitLabel: s.raw.submitLabel,
        fields: s.raw.fields.map(({ selector: _s, ...rest }) => rest),
        probes: probesPerStep[i]!,
      },
      validValues: Object.entries(s.valid).map(([field, value]) => ({ field, value })),
    })),
    completed,
    finalUrl,
    finalHeading,
    finalText,
    directAccess,
    backNavigation,
    carryOver,
    notes,
  };
}

async function movedOn(page: Page, url: string, form: RawForm): Promise<boolean> {
  const next = pickPrimaryForm(await extractForms(page));
  return page.url() !== url || !next || formSignature(next) !== formSignature(form);
}

const probeMessages = (p: ProbeResult) =>
  [...p.visibleMessages, ...p.html5Messages.map((m) => `${m.field}: ${m.message}`)].join(" | ").slice(0, 300);

/** Required fields keep their valid value (text shortened); optional fields are left empty. */
function minimalValues(form: RawForm, valid: Values): Values {
  const out: Values = {};
  for (const f of form.fields) {
    const c = heuristicFieldContract(f);
    let v = valid[f.name] ?? null;
    if (!f.required && f.type !== "radio" && f.tag !== "select") v = null;
    else if (v && ["free_text", "unknown", "street_address"].includes(c.semanticType)) v = v.slice(0, Math.max(c.minLength ?? 0, 12)).trim();
    out[f.name] = v;
  }
  return out;
}

/** Replay steps [0, upto) with their valid values; true when step `upto` is on screen. */
async function replay(page: Page, startUrl: string, steps: DiscoveredStep[], upto: number): Promise<boolean> {
  await page.goto(startUrl, { waitUntil: "networkidle" });
  for (let k = 0; k < upto; k++) {
    const form = (await extractForms(page)).find((f) => formSignature(f) === formSignature(steps[k]!.raw));
    if (!form) return false;
    for (const f of form.fields) await fillField(page, f, steps[k]!.valid[f.name] ?? null);
    const before = page.url();
    await page.locator("form").nth(form.index).evaluate((el) => {
      const f = el as HTMLFormElement;
      f.noValidate = true;
      const btn = f.querySelector("button[type=submit], input[type=submit], button:not([type])") as HTMLElement | null;
      if (btn) btn.click();
      else f.requestSubmit();
    });
    await waitAfterSubmit(page, before);
  }
  const target = steps[upto];
  if (!target) return true;
  return (await extractForms(page)).some((f) => formSignature(f) === formSignature(target.raw));
}

/** Which values typed in earlier steps are visible on the current page. */
function recordCarryOver(steps: DiscoveredStep[], text: string, shownOn: string, out: FlowObservation["carryOver"]) {
  const hay = text.toLowerCase();
  steps.forEach((s, k) => {
    for (const f of s.raw.fields) {
      if (["password", "checkbox", "hidden"].includes(f.type)) continue;
      const sem = heuristicFieldContract(f).semanticType;
      if (["card_number", "card_cvv", "password", "password_confirmation"].includes(sem)) continue;
      const v = s.valid[f.name];
      if (v && v.length >= 3 && hay.includes(v.toLowerCase())) out.push({ fromStep: k + 1, field: f.name, value: v, shownOn });
    }
  });
}

/* ================= heuristic flow contract (offline mode) ============= */

export function heuristicFlowContract(flow: FlowObservation): FlowContract {
  const steps = flow.steps.map((s) => ({ step: s.step, name: s.name, pageUrl: s.form.pageUrl, contract: heuristicFormContract(s.form) }));
  const findings: string[] = [];
  const crossStepRules: string[] = [];

  for (const s of steps) for (const f of s.contract.findings) findings.push(`Step ${s.step} (${s.name}): ${f}`);

  for (const n of flow.notes) {
    if (/rejected data that passes the browser's own rules/.test(n)) findings.push(`Client/server mismatch: ${n}`);
  }

  for (const d of flow.directAccess) {
    const name = steps[d.step - 1]?.name ?? `step ${d.step}`;
    if (d.reachable) findings.push(`Step guard missing: step ${d.step} ("${name}") opens directly at ${path(d.url)} without completing the earlier steps`);
    else crossStepRules.push(`Step ${d.step} ("${name}") cannot be opened before earlier steps are done (redirects to ${path(d.landedOn)})`);
  }
  if (flow.backNavigation?.preserved === false) {
    findings.push(`Going back from step 2 to step 1 loses entered data: ${flow.backNavigation.lostFields.join(", ")}`);
  } else if (flow.backNavigation?.preserved) {
    crossStepRules.push("Going back to step 1 keeps the data already entered");
  }
  const byTarget = new Map<string, string[]>();
  for (const c of flow.carryOver) {
    const key = `${c.fromStep}→${c.shownOn}`;
    byTarget.set(key, [...(byTarget.get(key) ?? []), c.field]);
  }
  for (const [key, fields] of byTarget) {
    const [from, to] = key.split("→");
    crossStepRules.push(`Values from step ${from} (${fields.join(", ")}) are shown again on ${to}`);
  }

  return {
    flowId: flow.flowId,
    name: flow.name,
    startUrl: flow.startUrl,
    steps,
    finalPage: flow.completed ? `${flow.finalHeading} (${flow.finalUrl ? path(flow.finalUrl) : ""})` : "Not reached during exploration",
    crossStepRules,
    findings,
  };
}
