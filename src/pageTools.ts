import type { Browser, Page, Response } from "playwright";
import { heuristicFieldContract, invalidFormatValue, isFreeText, validValue } from "./heuristics.js";
import type { FieldObservation, NetworkCall, ProbeResult } from "./types.js";

/** Browser-side helpers shared by the Explorer (single forms) and the flow explorer (multi-page modules). */

export interface RawField extends FieldObservation {
  selector: string;
}
export interface RawForm {
  index: number;
  formId: string;
  heading: string;
  submitLabel: string;
  fields: RawField[];
}

export type Values = Record<string, string | null>;

/** A fresh, isolated browser context (own cookies/session) with one page. */
export async function newIsolatedPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  // tsx/esbuild wraps named functions with a `__name` helper that does not exist
  // inside the page; define a no-op so page.evaluate callbacks run unchanged.
  await context.addInitScript({ content: "window.__name = (fn) => fn;" });
  return context.newPage();
}

export async function closePage(page: Page) {
  await page.context().close().catch(() => {});
}

/** Identity of a form independent of its URL: id plus field names. */
export const formSignature = (f: RawForm) => `${f.formId}|${f.fields.map((x) => x.name).join(",")}`;

/** The page's main form: the one with the most fields (ignores small search/newsletter forms). */
export function pickPrimaryForm(forms: RawForm[]): RawForm | null {
  return [...forms].sort((a, b) => b.fields.length - a.fields.length)[0] ?? null;
}

/** Wait until a submit has finished: a navigation, or an XHR/fetch response, then network idle. */
export async function waitAfterSubmit(page: Page, urlBefore: string) {
  await Promise.race([
    page.waitForURL((u) => u.href !== urlBefore, { timeout: 2500 }),
    page.waitForResponse((r) => ["xhr", "fetch"].includes(r.request().resourceType()), { timeout: 2500 }),
  ]).catch(() => {});
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(200);
}

/** Valid values for every field of a form, from the heuristic contract. */
export function validValuesFor(form: RawForm): Values {
  const values: Values = {};
  const contracts = form.fields.map(heuristicFieldContract);
  const ordered = [...contracts].sort((a, b) => Number(a.semanticType === "password_confirmation") - Number(b.semanticType === "password_confirmation"));
  for (const c of ordered) values[c.field] = validValue(c, values);
  return values;
}

export interface ProbePlanItem {
  probe: string;
  description: string;
  values: Values;
}

/** empty / invalid-format / valid-guess / at-max-length probes for a form. */
export function buildProbePlan(form: RawForm, opts: { includeValid: boolean; valid?: Values }): ProbePlanItem[] {
  const contracts = form.fields.map(heuristicFieldContract);
  const valid = opts.valid ?? validValuesFor(form);

  const invalid: Values = { ...valid };
  let hasInvalid = false;
  for (const c of contracts) {
    const bad = invalidFormatValue(c);
    if (bad && c.semanticType !== "password_confirmation") {
      invalid[c.field] = bad.value;
      hasInvalid = true;
    }
  }

  const atMax: Values = { ...valid };
  const overMax: Array<{ field: string; values: Values }> = [];
  let hasMax = false;
  for (const c of contracts) {
    // Only free-text fields: filling coded fields (CVV, coupon, ZIP...) with "AAAA"
    // would break their format and produce a false "limit mismatch" finding.
    if (c.maxLength != null && isFreeText(c)) {
      hasMax = true;
      atMax[c.field] = "A".repeat(c.maxLength);
      // Set via the DOM, so it bypasses the browser's maxlength like a direct API call would.
      // One probe per field, so a rejection on one field cannot hide a missing check on another.
      overMax.push({ field: c.field, values: { ...valid, [c.field]: "A".repeat(c.maxLength + 1) } });
    }
  }

  const plan: ProbePlanItem[] = [
    { probe: "empty", description: "Submit with every field empty", values: Object.fromEntries(contracts.map((c) => [c.field, null])) },
  ];
  // Only when some field has a format to break; otherwise it would just resubmit valid data.
  if (hasInvalid) plan.push({ probe: "invalid-format", description: "Submit with format-violating values", values: invalid });
  if (opts.includeValid) plan.push({ probe: "valid-guess", description: "Submit with realistic values that should pass", values: valid });
  if (hasMax) {
    plan.push({ probe: "at-max-length", description: "Valid values, text fields filled to exactly their maxlength", values: atMax });
    for (const o of overMax) {
      plan.push({ probe: `over-max-length:${o.field}`, description: `Valid values, ${o.field} one character over its maxlength (bypassing the browser limit)`, values: o.values });
    }
  }
  return plan;
}

/** Visible text of the page (for carry-over checks). */
export async function pageText(page: Page): Promise<string> {
  return page.evaluate(() => document.body?.innerText ?? "").catch(() => "");
}


export function normalize(u: string): string {
  const url = new URL(u);
  url.hash = "";
  return url.toString();
}

export async function extractPage(page: Page) {
  return page.evaluate(() => ({
    title: document.title,
    headings: Array.from(document.querySelectorAll("h1,h2,h3")).map((h) => (h as HTMLElement).innerText.trim()).filter(Boolean).slice(0, 20),
    links: Array.from(document.querySelectorAll("a[href]")).map((a) => (a as HTMLAnchorElement).href).filter((h) => h.startsWith("http")),
  }));
}

export async function extractForms(page: Page): Promise<RawForm[]> {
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
        const legend = text(el.closest("fieldset")?.querySelector("legend"));
        const label =
          (type === "radio" && legend) ||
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

export async function fillField(page: Page, f: RawField, value: string | null) {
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

export async function runProbe(
  page: Page,
  /** Brings the page to the state where the form is shown (navigate, or replay earlier flow steps). */
  prepare: () => Promise<void>,
  form: RawForm,
  probe: string,
  description: string,
  values: Record<string, string | null>,
): Promise<ProbeResult> {
  await prepare();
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
  await waitAfterSubmit(page, urlBefore);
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

