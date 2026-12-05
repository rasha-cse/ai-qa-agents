import { faker } from "@faker-js/faker";
import type { FieldContract, FieldObservation } from "./types.js";

type Semantic = FieldContract["semanticType"];

/** Semantic types that accept free text: targets for length, injection and Unicode tests. */
export const FREE_TEXT_TYPES: readonly Semantic[] = [
  "full_name", "first_name", "last_name", "username", "free_text", "city", "street_address", "unknown",
];
export const isFreeText = (c: Pick<FieldContract, "semanticType" | "dataType" | "enumValues" | "pattern">) =>
  c.dataType === "string" && !c.enumValues.length && !c.pattern && FREE_TEXT_TYPES.includes(c.semanticType);

const RULES: Array<[RegExp, Semantic]> = [
  [/confirm.*pass|pass.*(confirm|again|repeat)|retype/i, "password_confirmation"],
  [/pass(word)?|pwd/i, "password"],
  [/e-?mail/i, "email"],
  [/full.?name|^name\b|your.?name|cardholder|card.?name|name on card/i, "full_name"],
  [/first.?name|given.?name|\bfname\b/i, "first_name"],
  [/last.?name|surname|family.?name|\blname\b/i, "last_name"],
  [/user.?name|login|handle/i, "username"],
  [/phone|mobile|tel/i, "phone"],
  [/zip|postal|postcode/i, "postal_code"],
  [/city|town/i, "city"],
  [/country/i, "country"],
  [/address|street/i, "street_address"],
  [/birth|dob/i, "date_of_birth"],
  [/card.?(num|no)|cc.?num|pan\b/i, "card_number"],
  [/expir|exp.?date|mm.?yy/i, "card_expiry"],
  [/cvv|cvc|security.?code/i, "card_cvv"],
  [/qty|quantity|count/i, "quantity"],
  [/amount|price|total/i, "amount"],
  [/coupon|promo|voucher|discount/i, "coupon_code"],
  [/url|website|homepage/i, "url"],
  [/terms|agree|consent|accept|subscribe|newsletter/i, "boolean_consent"],
  [/comment|message|note|description|bio/i, "free_text"],
];

export function inferSemanticType(f: FieldObservation): Semantic {
  const hay = `${f.name} ${f.label} ${f.placeholder} ${f.autocomplete}`;
  if (f.type === "email") return "email";
  if (f.type === "password") return /confirm|again|repeat|retype/i.test(hay) ? "password_confirmation" : "password";
  if (f.type === "checkbox") return "boolean_consent";
  if (f.type === "url") return "url";
  if (f.type === "tel") return "phone";
  for (const [re, sem] of RULES) if (re.test(hay)) return sem;
  if (f.type === "date") return "date";
  if (f.options.length > 0) return "enum";
  if (f.type === "number") return "number";
  if (f.tag === "textarea") return "free_text";
  return "unknown";
}

export function inferDataType(f: FieldObservation): FieldContract["dataType"] {
  if (f.type === "checkbox") return "boolean";
  if (f.type === "number" || f.type === "range") return "number";
  if (f.type === "date" || f.type === "datetime-local") return "date";
  return "string";
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

function fitLength(value: string, c: Pick<FieldContract, "minLength" | "maxLength">): string {
  let v = value;
  if (c.maxLength != null && v.length > c.maxLength) v = v.slice(0, c.maxLength);
  if (c.minLength != null && v.length < c.minLength) v = v.padEnd(c.minLength, "x");
  return v;
}

/** A realistic value that should satisfy every known rule of the field. */
export function validValue(c: FieldContract, ctx: Record<string, string | null> = {}): string {
  if (c.enumValues.length) return c.enumValues.find((v) => v.trim() !== "") ?? c.enumValues[0]!;
  const num = (fallbackMin: number, fallbackMax: number) => {
    const min = c.min != null && c.min !== "" ? Number(c.min) : fallbackMin;
    const max = c.max != null && c.max !== "" ? Number(c.max) : fallbackMax;
    return String(faker.number.int({ min, max: Math.max(min, max) }));
  };
  switch (c.semanticType) {
    case "email": return faker.internet.email({ provider: "example.com" }).toLowerCase();
    case "password": return "Qa!" + faker.string.alphanumeric(6) + "7Z";
    case "password_confirmation": {
      const pw = Object.entries(ctx).find(([k]) => /pass/i.test(k) && !/confirm/i.test(k))?.[1];
      return pw ?? "Qa!secret7Z";
    }
    case "first_name": return fitLength(faker.person.firstName(), c);
    case "last_name": return fitLength(faker.person.lastName(), c);
    case "full_name": return fitLength(faker.person.fullName(), c);
    case "username": return fitLength(faker.internet.username().replace(/\W/g, "_"), c);
    case "phone": return faker.string.numeric(10);
    case "postal_code": return c.pattern ? sampleFromPattern(c.pattern) : faker.location.zipCode("#####");
    case "city": return faker.location.city();
    case "country": return faker.location.country();
    case "street_address": return faker.location.streetAddress();
    case "date_of_birth": return isoDate(faker.date.birthdate({ min: 20, max: 60, mode: "age" }));
    case "date": return isoDate(faker.date.soon({ days: 30 }));
    case "card_number": return "4111111111111111";
    case "card_expiry": {
      const d = faker.date.future({ years: 3 });
      return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getFullYear()).slice(2)}`;
    }
    case "card_cvv": return faker.string.numeric(3);
    case "quantity": return num(1, 5);
    case "amount": return num(1, 500);
    case "number": return num(1, 100);
    case "coupon_code": return "";
    case "url": return faker.internet.url();
    case "boolean_consent": return "true";
    case "free_text": return fitLength(faker.lorem.sentence({ min: 3, max: 6 }), c); // typical, not limit-testing
    default: return fitLength(c.pattern ? sampleFromPattern(c.pattern) : faker.lorem.word(), c);
  }
}

/** Format-violating value for a field, or null when no obvious one exists. */
export function invalidFormatValue(c: FieldContract): { value: string; why: string } | null {
  switch (c.semanticType) {
    case "email": return { value: "not-an-email", why: "missing @ and domain" };
    case "password": return { value: "abc", why: "too short / too weak" };
    case "password_confirmation": return { value: "DoesNotMatch1!", why: "does not match password" };
    case "phone": return { value: "abc-phone", why: "letters in phone number" };
    case "postal_code": return { value: "ABC", why: "letters instead of digits" };
    case "card_number": return { value: "1234567890123456", why: "fails Luhn check" };
    case "card_expiry": return { value: "13/20", why: "invalid month and past year" };
    case "card_cvv": return { value: "12", why: "too few digits" };
    case "date_of_birth": return { value: isoDate(new Date(Date.now() + 86400000 * 30)), why: "date in the future" };
    case "quantity":
    case "amount":
    case "number": return { value: "abc", why: "non-numeric value" };
    case "url": return { value: "htp:/broken", why: "malformed URL" };
    default:
      if (c.pattern) return { value: "@@@", why: `does not match pattern ${c.pattern}` };
      return null;
  }
}

export const ADVERSARIAL_VALUES: Array<{ value: string; why: string }> = [
  { value: "<script>alert('xss')</script>", why: "reflected XSS payload" },
  { value: "' OR '1'='1' --", why: "SQL injection payload" },
  { value: "Zoë 李 مرحبا 😀", why: "Unicode, RTL and emoji" },
  { value: "   ", why: "whitespace only" },
];

/** Very small generator for simple regex patterns like \d{5} or [A-Z]{2}[0-9]{3}. */
export function sampleFromPattern(pattern: string): string {
  let out = "";
  const re = /\\d|\[([^\]]+)\]|\\w|([A-Za-z0-9-])/g;
  const tokens: Array<() => string> = [];
  let m: RegExpExecArray | null;
  const src = pattern.replace(/^\^|\$$/g, "");
  let i = 0;
  while ((m = re.exec(src)) !== null) {
    if (m.index !== i) break;
    const tok = m[0];
    let gen: () => string;
    if (tok === "\\d") gen = () => faker.string.numeric(1);
    else if (tok === "\\w") gen = () => faker.string.alpha(1);
    else if (m[1]) {
      const set = m[1];
      gen = /A-Z/.test(set) ? () => faker.string.alpha({ length: 1, casing: "upper" })
        : /a-z/.test(set) ? () => faker.string.alpha({ length: 1, casing: "lower" })
        : () => faker.string.numeric(1);
    } else gen = () => tok;
    i = re.lastIndex;
    const q = /^\{(\d+)(?:,(\d+))?\}/.exec(src.slice(i));
    let count = 1;
    if (q) { count = Number(q[1]); i += q[0].length; re.lastIndex = i; }
    for (let k = 0; k < count; k++) tokens.push(gen);
  }
  out = tokens.map((g) => g()).join("");
  return out || "12345";
}

/** Heuristic contract for one field from raw observation (before any LLM refinement). */
export function heuristicFieldContract(f: FieldObservation): FieldContract {
  const semanticType = inferSemanticType(f);
  const evidence: string[] = [];
  const rules: string[] = [];
  if (f.required) evidence.push("HTML `required` attribute");
  if (f.minLength != null) { evidence.push(`minlength=${f.minLength}`); rules.push(`At least ${f.minLength} characters`); }
  if (f.maxLength != null) { evidence.push(`maxlength=${f.maxLength}`); rules.push(`At most ${f.maxLength} characters`); }
  if (f.min != null) evidence.push(`min=${f.min}`);
  if (f.max != null) evidence.push(`max=${f.max}`);
  if (f.pattern) { evidence.push(`pattern=${f.pattern}`); rules.push(`Must match /${f.pattern}/`); }
  if (f.options.length) evidence.push(`${f.options.length} options in <select>/radio group`);
  evidence.push(`input type=${f.type}`);
  return {
    field: f.name,
    label: f.label || f.placeholder || f.name,
    semanticType,
    dataType: inferDataType(f),
    required: f.required,
    minLength: f.minLength,
    maxLength: f.maxLength,
    min: f.min,
    max: f.max,
    pattern: f.pattern,
    enumValues: f.options.filter((o) => o.trim() !== ""),
    rules,
    evidence,
    confidence: semanticType === "unknown" ? 0.4 : 0.7,
  };
}
