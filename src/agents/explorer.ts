import type { Page, Response } from "playwright";
import { z } from "zod";
import { launchBrowser } from "../browser.js";
import { heuristicFieldContract, invalidFormatValue, isFreeText, validValue } from "../heuristics.js";
import { structuredCall, type LlmOptions } from "../llm.js";
import {
  FormContractSchema,
  type AppKnowledge,
  type FieldObservation,
  type FormContract,
  type FormObservation,
  type NetworkCall,
  type PageObservation,
  type ProbeResult,
} from "../types.js";

export interface ExplorerOptions {
  startUrl: string;
  maxPages: number;
  /** Submit forms with probe data to learn validation rules. Use only on test/staging apps. */
  probe: boolean;
  useLlm: boolean;
  llm?: Partial<LlmOptions>;
  headless?: boolean;
  log?: (msg: string) => void;
}

interface RawField extends FieldObservation {
  selector: string;
}
interface RawForm {
  index: number;
  formId: string;
  heading: string;
  submitLabel: string;
  fields: RawField[];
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
    const context = await browser.newContext();
    // tsx/esbuild wraps named functions with a `__name` helper that does not exist
    // inside the page; define a no-op so page.evaluate callbacks run unchanged.
    await context.addInitScript({ content: "window.__name = (fn) => fn;" });
    const page = await context.newPage();
    const pages: PageObservation[] = [];
    const forms: FormObservation[] = [];
    const rawForms = new Map<string, RawForm>();

    try {
      const origin = new URL(this.opts.startUrl).origin;
      const queue = [normalize(this.opts.startUrl)];
      const seen = new Set<string>(queue);

      while (queue.length && pages.length < this.opts.maxPages) {
        const url = queue.shift()!;
        this.log(`visiting ${url}`);
        const resp = await page.goto(url, { waitUntil: "networkidle" }).catch(() => null);
        if (!resp || resp.status() >= 400) {
          this.log(`  skipped (status ${resp?.status() ?? "no response"})`);
          continue;
        }
        const info = await extractPage(page);
        const pageForms = await extractForms(page);
        const formIds: string[] = [];
        for (const f of pageForms) {
          const key = `${new URL(url).pathname}#${f.formId}`;
          if (rawForms.has(key)) continue;
          rawForms.set(key, f);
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
    } finally {
      await browser.close();
    }

    let contracts = forms.map(heuristicFormContract);
    if (this.opts.useLlm && forms.length) {
      this.log(`asking Claude to analyse ${forms.length} form(s) and refine the data contracts`);
      contracts = await this.refineWithLlm(forms, contracts);
    }

    return {
      startUrl: this.opts.startUrl,
      exploredAt: new Date().toISOString(),
      pages,
      forms,
      contracts,
    };
  }

  /* -------------------------- probing ---------------------------- */

  private async probeForm(page: Page, url: string, form: RawForm): Promise<ProbeResult[]> {
    const contracts = form.fields.map(heuristicFieldContract);
    const valid: Record<string, string | null> = {};
    for (const c of contracts) valid[c.field] = validValue(c, valid);

    const invalid: Record<string, string | null> = { ...valid };
    for (const c of contracts) {
      const bad = invalidFormatValue(c);
      if (bad) invalid[c.field] = bad.value;
    }

    const atMax: Record<string, string | null> = { ...valid };
    let hasMax = false;
    for (const c of contracts) {
      // Only free-text fields: filling coded fields (CVV, coupon, ZIP...) with "AAAA"
      // would break their format and produce a false "limit mismatch" finding.
      if (c.maxLength != null && isFreeText(c)) {
        hasMax = true;
        atMax[c.field] = "A".repeat(c.maxLength);
      }
    }

    const plan: Array<{ probe: string; description: string; values: Record<string, string | null> }> = [
      { probe: "empty", description: "Submit with every field empty", values: Object.fromEntries(contracts.map((c) => [c.field, null])) },
      { probe: "invalid-format", description: "Submit with format-violating values", values: invalid },
      { probe: "valid-guess", description: "Submit with realistic values that should pass", values: valid },
    ];
    if (hasMax) plan.push({ probe: "at-max-length", description: "Valid values, text fields filled to exactly their maxlength", values: atMax });

    const results: ProbeResult[] = [];
    for (const p of plan) {
      this.log(`    probe ${p.probe}`);
      results.push(await runProbe(page, url, form, p.probe, p.description, p.values));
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
}

/* ======================= page-level helpers ======================= */

function normalize(u: string): string {
  const url = new URL(u);
  url.hash = "";
  return url.toString();
}

async function extractPage(page: Page) {
  return page.evaluate(() => ({
    title: document.title,
    headings: Array.from(document.querySelectorAll("h1,h2,h3")).map((h) => (h as HTMLElement).innerText.trim()).filter(Boolean).slice(0, 20),
    links: Array.from(document.querySelectorAll("a[href]")).map((a) => (a as HTMLAnchorElement).href).filter((h) => h.startsWith("http")),
  }));
}

async function extractForms(page: Page): Promise<RawForm[]> {
  return page.evaluate(() => {
    const text = (el: Element | null | undefined) => (el ? (el as HTMLElement).innerText?.trim() ?? "" : "");
    const num = (v: number | string | null | undefined) => {
      if (v === null || v === undefined || v === "" || v === -1) return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    const cssEscape = (s: string) => (window.CSS && CSS.escape ? CSS.escape(s) : s);

    return Array.from(document.querySelectorAll("form")).map((form, index) => {
      const formSel = form.id ? `form#${cssEscape(form.id)} >>` : `form >> nth=${index} >>`;
      const fields: any[] = [];
      const seenRadio = new Set<string>();
      const controls = Array.from(form.querySelectorAll("input, select, textarea")) as Array<
        HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
      >;
      for (const el of controls) {
        const type = (el.getAttribute("type") || (el.tagName === "SELECT" ? "select" : el.tagName === "TEXTAREA" ? "textarea" : "text")).toLowerCase();
        if (["hidden", "submit", "button", "reset", "image", "file"].includes(type)) continue;
        const name = el.getAttribute("name") || el.id;
        if (!name) continue;
        if (type === "radio") {
          if (seenRadio.has(name)) continue;
          seenRadio.add(name);
        }
        const label =
          text((el as HTMLInputElement).labels?.[0]) ||
          el.getAttribute("aria-label") ||
          text(el.closest("label")) ||
          text(el.closest("fieldset")?.querySelector("legend")) ||
          "";
        let options: string[] = [];
        if (el.tagName === "SELECT") options = Array.from((el as HTMLSelectElement).options).map((o) => o.value);
        if (type === "radio") options = Array.from(form.querySelectorAll(`input[type=radio][name="${name}"]`)).map((r) => (r as HTMLInputElement).value);
        const selector = `${formSel} [name="${name}"]`; // Playwright chained selector
        fields.push({
          name,
          tag: el.tagName.toLowerCase(),
          type,
          label: label.replace(/\s*\*\s*$/, ""),
          placeholder: el.getAttribute("placeholder") || "",
          required: el.hasAttribute("required") || el.getAttribute("aria-required") === "true",
          minLength: num(el.getAttribute("minlength")),
          maxLength: num(el.getAttribute("maxlength")),
          min: el.getAttribute("min"),
          max: el.getAttribute("max"),
          pattern: el.getAttribute("pattern"),
          options,
          autocomplete: el.getAttribute("autocomplete") || "",
          selector: el.getAttribute("name") ? selector : `#${cssEscape(el.id)}`,
        });
      }
      let heading = text(form.querySelector("legend,h1,h2,h3"));
      if (!heading) {
        let prev: Element | null = form;
        while (prev && !heading) {
          prev = prev.previousElementSibling ?? prev.parentElement;
          if (prev && /^H[1-3]$/.test(prev.tagName)) heading = text(prev);
          if (prev === document.body) break;
        }
      }
      const submit = form.querySelector("button[type=submit], input[type=submit], button:not([type])");
      return {
        index,
        formId: form.id || form.getAttribute("name") || `form-${index + 1}`,
        heading,
        submitLabel: submit ? text(submit) || (submit as HTMLInputElement).value || "Submit" : "Submit",
        fields,
      };
    });
  });
}

async function fillField(page: Page, f: RawField, value: string | null) {
  const loc = page.locator(f.selector).first();
  if (f.type === "checkbox") {
    if (value === "true") await loc.check({ force: true }).catch(() => {});
    else await loc.uncheck({ force: true }).catch(() => {});
    return;
  }
  if (f.type === "radio") {
    if (value) await page.locator(`${f.selector}[value="${value}"]`).first().check({ force: true }).catch(() => {});
    return;
  }
  if (f.tag === "select") {
    if (value != null) await loc.selectOption(value).catch(() => {});
    else await loc.selectOption({ index: 0 }).catch(() => {});
    return;
  }
  // Set via DOM so values can deliberately exceed maxlength or break the type,
  // then fire the events a real user would trigger.
  await loc.evaluate((el, v) => {
    const input = el as HTMLInputElement;
    const proto = Object.getPrototypeOf(input);
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    setter ? setter.call(input, v) : (input.value = v);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.dispatchEvent(new Event("blur", { bubbles: true }));
  }, value ?? "").catch(() => {});
}

async function runProbe(
  page: Page,
  url: string,
  form: RawForm,
  probe: string,
  description: string,
  values: Record<string, string | null>,
): Promise<ProbeResult> {
  await page.goto(url, { waitUntil: "networkidle" });
  const network: NetworkCall[] = [];
  const pending: Promise<void>[] = [];
  const onResponse = (r: Response) => {
    const req = r.request();
    if (!["xhr", "fetch", "document"].includes(req.resourceType())) return;
    if (req.resourceType() === "document" && req.method() === "GET") return;
    pending.push(
      (async () => {
        let body: string | null = null;
        try {
          body = (await r.text()).slice(0, 2000);
        } catch { /* body unavailable */ }
        network.push({ method: req.method(), url: req.url(), status: r.status(), requestBody: req.postData()?.slice(0, 2000) ?? null, responseBody: body });
      })(),
    );
  };

  for (const f of form.fields) await fillField(page, f, values[f.name] ?? null);

  const html5Messages = await page.locator("form").nth(form.index).evaluate((formEl) => {
    const out: Array<{ field: string; message: string }> = [];
    for (const el of Array.from((formEl as HTMLFormElement).elements) as HTMLInputElement[]) {
      if (el.willValidate && !el.checkValidity()) out.push({ field: el.name || el.id, message: el.validationMessage });
    }
    return out;
  });

  page.on("response", onResponse);
  const urlBefore = page.url();
  await page.locator("form").nth(form.index).evaluate((formEl) => {
    const f = formEl as HTMLFormElement;
    f.noValidate = true; // bypass browser validation so JS + server rules are exercised too
    const btn = f.querySelector("button[type=submit], input[type=submit], button:not([type])") as HTMLElement | null;
    if (btn) btn.click();
    else f.requestSubmit();
  });
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(300);
  await Promise.all(pending);
  page.off("response", onResponse);

  const visibleMessages = await page
    .evaluate(() => {
      const sel = '[role=alert],[aria-live],.error,.errors,.invalid-feedback,.field-error,.success,.message,[class*="error"],[class*="success"],[id*="error"],[id*="message"]';
      const texts = Array.from(document.querySelectorAll(sel))
        .filter((el) => (el as HTMLElement).offsetParent !== null)
        .map((el) => (el as HTMLElement).innerText.trim())
        .filter((t) => t && t.length < 300);
      return Array.from(new Set(texts));
    })
    .catch(() => [] as string[]);

  return {
    probe,
    description,
    inputs: form.fields.map((f) => ({ field: f.name, value: values[f.name] ?? "" })),
    html5Messages,
    visibleMessages,
    network,
    urlAfter: page.url() !== urlBefore ? page.url() : urlBefore,
  };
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
  if (validStatus && validStatus < 300 && maxStatus && maxStatus >= 400) {
    const body = form.probes.find((x) => x.probe === "at-max-length")?.network.find((n) => n.method !== "GET")?.responseBody;
    findings.push(
      `Client/server limit mismatch: the server rejected (HTTP ${maxStatus}) values at the client maxlength. Response: ${body?.slice(0, 200) ?? "n/a"}`,
    );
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
