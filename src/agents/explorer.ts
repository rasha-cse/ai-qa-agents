import type { Page } from "playwright";
import { z } from "zod";
import { launchBrowser } from "../browser.js";
import { heuristicFieldContract } from "../heuristics.js";
import { structuredCall, type LlmOptions } from "../llm.js";
import {
  buildProbePlan,
  extractForms,
  extractPage,
  newIsolatedPage,
  normalize,
  runProbe,
  type RawForm,
} from "../pageTools.js";
import {
  FlowContractSchema,
  FormContractSchema,
  type AppKnowledge,
  type FlowContract,
  type FlowObservation,
  type FormContract,
  type FormObservation,
  type PageObservation,
  type ProbeResult,
} from "../types.js";
import { exploreFlow, heuristicFlowContract, type FlowSpec } from "./flowExplorer.js";

export interface ExplorerOptions {
  startUrl: string;
  maxPages: number;
  /** Submit forms with probe data to learn validation rules. Use only on test/staging apps. */
  probe: boolean;
  useLlm: boolean;
  llm?: Partial<LlmOptions>;
  headless?: boolean;
  /** Multi-page flows (modules) to explore, e.g. { name: "Checkout", startUrl: "/checkout/shipping" }. */
  flows?: Array<{ name?: string; startUrl: string }>;
  /** Detect flows while crawling: a form whose valid submit leads to another form. Default true. */
  autoDetectFlows?: boolean;
  /** Maximum steps per flow. Default 8. */
  maxSteps?: number;
  log?: (msg: string) => void;
}

/**
 * Exploratory Testing Agent.
 * Crawls the app, extracts every form, probes it with empty / invalid / valid /
 * boundary submissions, records validation messages and API traffic, then infers
 * a data contract for each form. That shared "AppKnowledge" is what the
 * Test Case Generator and Test Data Factory agents build on.
 */
export class ExplorerAgent {
  constructor(private readonly opts: ExplorerOptions) {}

  private log(msg: string) {
    (this.opts.log ?? console.log)(`[explorer] ${msg}`);
  }

  async run(): Promise<AppKnowledge> {
    const browser = await launchBrowser(this.opts.headless ?? true);
    const page = await newIsolatedPage(browser);
    const pages: PageObservation[] = [];
    let forms: FormObservation[] = [];
    const seenForms = new Set<string>();
    const flowCandidates: FlowSpec[] = (this.opts.flows ?? []).map((f) => ({
      name: f.name, startUrl: new URL(f.startUrl, this.opts.startUrl).toString(), source: "declared" as const,
    }));
    const flows: FlowObservation[] = [];

    try {
      const origin = new URL(this.opts.startUrl).origin;
      const queue = [normalize(this.opts.startUrl)];
      const seen = new Set<string>(queue);

      while (queue.length && pages.length < this.opts.maxPages) {
        const requested = queue.shift()!;
        this.log(`visiting ${requested}`);
        const resp = await page.goto(requested, { waitUntil: "networkidle" }).catch(() => null);
        if (!resp || resp.status() >= 400) {
          this.log(`  skipped (status ${resp?.status() ?? "no response"})`);
          continue;
        }
        const url = normalize(page.url()); // after redirects
        if (url !== requested && pages.some((p) => p.url === url)) {
          this.log(`  redirected to already visited ${url}`);
          continue;
        }
        const info = await extractPage(page);
        const pageForms = await extractForms(page);
        const formIds: string[] = [];
        for (const f of pageForms) {
          const key = `${new URL(url).pathname}#${f.formId}`;
          if (seenForms.has(key) || !f.fields.length) continue;
          seenForms.add(key);
          formIds.push(f.formId);
          this.log(`  form "${f.formId}" with ${f.fields.length} fields`);
          const probes = this.opts.probe ? await this.probeForm(page, url, f) : [];
          forms.push({
            formId: f.formId,
            pageUrl: url,
            pageTitle: info.title,
            heading: f.heading,
            submitLabel: f.submitLabel,
            fields: f.fields.map(({ selector: _s, ...rest }) => rest),
            probes,
          });
          // A valid submit that lands on another page may be step 1 of a multi-page flow.
          const validProbe = probes.find((p) => p.probe === "valid-guess");
          if ((this.opts.autoDetectFlows ?? true) && validProbe && new URL(validProbe.urlAfter).pathname !== new URL(url).pathname) {
            flowCandidates.push({ startUrl: url, source: "auto-detected" });
          }
        }
        pages.push({ url, ...info, formIds });

        for (const link of info.links) {
          const n = normalize(link);
          if (n.startsWith(origin) && !seen.has(n) && !/logout|signout|\.(pdf|zip|png|jpe?g)$/i.test(n)) {
            seen.add(n);
            queue.push(n);
          }
        }
      }

      /* Multi-page flows (modules) */
      const done = new Set<string>();
      for (const spec of flowCandidates) {
        const key = new URL(spec.startUrl).pathname;
        if (done.has(key) || flows.some((fl) => fl.steps.some((st) => new URL(st.form.pageUrl).pathname === key))) continue;
        done.add(key);
        this.log(`${spec.source === "declared" ? "exploring declared" : "following possible"} multi-page flow from ${spec.startUrl}`);
        const flow = await exploreFlow(browser, spec, { probe: this.opts.probe, maxSteps: this.opts.maxSteps ?? 8, log: this.opts.log ?? console.log });
        if (flow) flows.push(flow);
        else if (spec.source === "auto-detected") this.log("  not a multi-page flow (only one step)");
      }
    } finally {
      await browser.close();
    }

    // A form that is a step of a flow is tested as part of that flow, not on its own.
    const inFlow = (f: FormObservation) =>
      flows.some((fl) => fl.steps.some((st) => st.form.formId === f.formId && new URL(st.form.pageUrl).pathname === new URL(f.pageUrl).pathname));
    const absorbed = forms.filter(inFlow);
    if (absorbed.length) this.log(`${absorbed.length} form(s) are flow steps and are handled as part of their flow: ${absorbed.map((f) => f.formId).join(", ")}`);
    forms = forms.filter((f) => !inFlow(f));

    let contracts = forms.map(heuristicFormContract);
    let flowContracts = flows.map(heuristicFlowContract);
    if (this.opts.useLlm && forms.length) {
      this.log(`asking Claude to analyse ${forms.length} form(s) and refine the data contracts`);
      contracts = await this.refineWithLlm(forms, contracts);
    }
    if (this.opts.useLlm && flows.length) {
      this.log(`asking Claude to analyse ${flows.length} multi-page flow(s)`);
      flowContracts = await this.refineFlowsWithLlm(flows, flowContracts);
    }

    return {
      startUrl: this.opts.startUrl,
      exploredAt: new Date().toISOString(),
      pages,
      forms,
      contracts,
      flows,
      flowContracts,
    };
  }

  /* -------------------------- probing ---------------------------- */

  private async probeForm(page: Page, url: string, form: RawForm): Promise<ProbeResult[]> {
    const results: ProbeResult[] = [];
    for (const p of buildProbePlan(form, { includeValid: true })) {
      this.log(`    probe ${p.probe}`);
      const goto = async () => { await page.goto(url, { waitUntil: "networkidle" }); };
      results.push(await runProbe(page, goto, form, p.probe, p.description, p.values));
    }
    return results;
  }

  /* ---------------------- LLM refinement ------------------------- */

  private async refineWithLlm(forms: FormObservation[], heuristic: FormContract[]): Promise<FormContract[]> {
    const schema = z.object({ contracts: z.array(FormContractSchema) });
    const result = await structuredCall({
      schema,
      options: this.opts.llm,
      system:
        "You are the analysis half of an Exploratory Testing Agent for a software QA team. " +
        "You receive raw observations of web forms (DOM attributes, HTML5 validation messages, visible error " +
        "messages, and captured API requests/responses from probe submissions) plus a first-pass heuristic " +
        "data contract. There is no database schema: infer the real validation and business rules from the " +
        "evidence. Correct wrong semantic types, add rules revealed by error messages or API responses, note " +
        "cross-field rules, and list findings where behaviour looks buggy (for example the server rejecting " +
        "values the client allows, missing server-side validation, or confusing messages). Cite evidence for " +
        "every rule. Keep formId, field names and pageUrl exactly as given. Confidence is 0..1.",
      user:
        "Raw form observations:\n```json\n" + JSON.stringify(forms, null, 1) + "\n```\n\n" +
        "Heuristic contracts to refine:\n```json\n" + JSON.stringify(heuristic, null, 1) + "\n```\n\n" +
        "Return one refined contract per form, in the same order.",
    });
    return result.contracts;
  }

  private async refineFlowsWithLlm(flows: FlowObservation[], heuristic: FlowContract[]): Promise<FlowContract[]> {
    const schema = z.object({ flows: z.array(FlowContractSchema) });
    const result = await structuredCall({
      schema,
      options: this.opts.llm,
      system:
        "You are the analysis half of an Exploratory Testing Agent for a software QA team. You receive " +
        "observations of multi-page flows (modules such as checkout or registration wizards): each step's form, " +
        "probe submissions made in context (earlier steps replayed first), whether later steps can be opened " +
        "directly by URL, whether going back keeps data, and which earlier values reappear on later pages. " +
        "There is no database schema: infer each step's validation rules and the cross-step rules (step guards, " +
        "data carried forward, totals, final outcome) from the evidence. List findings where behaviour looks " +
        "buggy, e.g. a step reachable without its prerequisites or client/server validation mismatches. " +
        "Keep flowId, step numbers, formId, field names and URLs exactly as given.",
      user:
        "Flow observations:\n```json\n" + JSON.stringify(flows, null, 1).slice(0, 120000) + "\n```\n\n" +
        "Heuristic flow contracts to refine:\n```json\n" + JSON.stringify(heuristic, null, 1) + "\n```\n\n" +
        "Return one refined contract per flow, in the same order.",
    });
    return result.flows;
  }
}

/* ================= heuristic contract (offline mode) =============== */

export function heuristicFormContract(form: FormObservation): FormContract {
  const fields = form.fields.map(heuristicFieldContract);
  const findings: string[] = [];
  let endpoint: string | null = null;

  for (const probe of form.probes) {
    for (const m of probe.html5Messages) {
      const c = fields.find((f) => f.field === m.field);
      if (c && !c.evidence.includes(`browser: "${m.message}"`)) c.evidence.push(`browser: "${m.message}" (${probe.probe})`);
    }
    for (const call of probe.network) {
      if (call.method !== "GET") endpoint ??= `${call.method} ${new URL(call.url).pathname}`;
    }
    const msgs = [...probe.visibleMessages, ...probe.network.map((n) => n.responseBody ?? "")].join(" ");
    for (const c of fields) {
      const re = new RegExp(`${escapeRe(c.label || c.field)}[^.\"]{0,80}`, "i");
      const hit = re.exec(msgs);
      if (hit && probe.probe !== "valid-guess" && !c.rules.includes(hit[0].trim())) {
        c.rules.push(hit[0].trim());
        c.evidence.push(`message during ${probe.probe} probe`);
        c.confidence = Math.min(0.9, c.confidence + 0.1);
      }
    }
  }

  const status = (p: string) => form.probes.find((x) => x.probe === p)?.network.find((n) => n.method !== "GET")?.status;
  const validStatus = status("valid-guess");
  const maxStatus = status("at-max-length");
  const emptyStatus = status("empty");
  if (validStatus && validStatus < 400 && maxStatus && maxStatus >= 400) {
    const probe = form.probes.find((x) => x.probe === "at-max-length");
    const body = probe?.network.find((n) => n.method !== "GET")?.responseBody ?? "";
    // Prefer the message shown on screen; fall back to a JSON body, never raw HTML.
    const shown = probe?.visibleMessages.join(" ") || (body.trim().startsWith("<") ? "" : body.slice(0, 200));
    findings.push(
      `Client/server limit mismatch: the server rejected (HTTP ${maxStatus}) values at the client maxlength.${shown ? ` Message: ${shown}` : ""}`,
    );
  }
  const acceptedTooLong = form.probes
    .filter((p) => p.probe.startsWith("over-max-length:"))
    .filter((p) => { const st = p.network.find((n) => n.method !== "GET")?.status; return st != null && st < 400; })
    .map((p) => p.probe.split(":")[1]!);
  if (validStatus && validStatus < 400 && acceptedTooLong.length) {
    findings.push(
      `Server-side length check missing: the server accepted values longer than the browser's maxlength for: ${acceptedTooLong.join(", ")}. Anything that bypasses the browser (API calls, scripts) can store over-long data`,
    );
    for (const f of fields.filter((x) => acceptedTooLong.includes(x.field))) {
      f.evidence.push("over-max-length probe: server accepted maxlength+1");
    }
  }
  if (emptyStatus && emptyStatus < 300) {
    findings.push(`Server accepted an empty submission (HTTP ${emptyStatus}): server-side required checks may be missing`);
  }
  const invalidStatus = status("invalid-format");
  if (invalidStatus && invalidStatus < 300) {
    findings.push(`Server accepted format-invalid values (HTTP ${invalidStatus}): server-side format validation may be missing`);
  }

  const crossFieldRules: string[] = [];
  if (fields.some((f) => f.semanticType === "password_confirmation")) crossFieldRules.push("Password confirmation must equal password");

  return {
    formId: form.formId,
    feature: form.heading || form.pageTitle || form.formId,
    pageUrl: form.pageUrl,
    endpoint,
    fields,
    crossFieldRules,
    findings,
  };
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
