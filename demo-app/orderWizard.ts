/**
 * Multi-page "Place an order" wizard for the demo app (server-rendered, session cookie):
 *   /order/shipping → /order/delivery → /order/payment → /order/review → /order/confirmation
 *
 * Planted bugs for the QA agents to find:
 *   1. /order/review has no step guard: it opens directly without completing earlier steps.
 *   2. Delivery: the gift message allows 100 characters in the browser, the server only 60.
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

type Session = { shipping?: Record<string, string>; delivery?: Record<string, string>; payment?: Record<string, string> };
const sessions = new Map<string, Session>();

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const STEPS = ["Shipping", "Delivery", "Payment", "Review"];

function page(title: string, step: number, body: string) {
  const progress = step
    ? `<ol class="steps">${STEPS.map((s, i) => `<li${i + 1 === step ? ' aria-current="step"' : ""}>${s}</li>`).join("")}</ol>`
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title} · ShopDemo</title>
<style>
 body{font-family:system-ui,sans-serif;max-width:640px;margin:2rem auto;padding:0 1rem;color:#222}
 nav a{margin-right:1rem} label{display:block;margin-top:.8rem;font-weight:600}
 input,select,textarea{display:block;width:100%;padding:.4rem;margin-top:.2rem;box-sizing:border-box}
 input[type=checkbox],input[type=radio]{display:inline;width:auto}
 .steps{display:flex;gap:1rem;list-style:none;padding:0}.steps [aria-current]{font-weight:700;text-decoration:underline}
 .error{color:#b00020} button{margin-top:1rem;padding:.5rem 1.2rem}
</style></head><body>
<nav><a href="/">Home</a><a href="/signup">Sign up</a><a href="/checkout">Checkout</a><a href="/order/shipping">Order (multi-step)</a></nav>
${progress}${body}</body></html>`;
}

const errorsHtml = (errors: string[]) =>
  errors.length ? `<div class="error" role="alert"><ul>${errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul></div>` : "";

const COUNTRIES = ["US", "CA", "UK", "BD", "IN"];

const views = {
  shipping: (v: Record<string, string> = {}, errors: string[] = []) =>
    page("Shipping", 1, `<h1>Shipping address</h1>${errorsHtml(errors)}
<form id="shipping-form" method="post" action="/order/shipping">
  <label for="fullName">Full name</label><input id="fullName" name="fullName" required maxlength="40" value="${esc(v.fullName)}">
  <label for="address">Street address</label><input id="address" name="address" required maxlength="80" value="${esc(v.address)}">
  <label for="city">City</label><input id="city" name="city" required maxlength="40" value="${esc(v.city)}">
  <label for="zip">ZIP code</label><input id="zip" name="zip" required pattern="[0-9]{5}" value="${esc(v.zip)}">
  <label for="country">Country</label><select id="country" name="country" required>${COUNTRIES.map((c) => `<option${v.country === c ? " selected" : ""}>${c}</option>`).join("")}</select>
  <button type="submit">Continue to delivery</button>
</form>`),

  delivery: (v: Record<string, string> = {}, errors: string[] = []) => {
    const today = new Date().toISOString().slice(0, 10);
    const methods = [["standard", "Standard (5-7 days)"], ["express", "Express (1-2 days)"], ["pickup", "Store pickup"]];
    return page("Delivery", 2, `<h1>Delivery options</h1>${errorsHtml(errors)}
<form id="delivery-form" method="post" action="/order/delivery">
  <fieldset><legend>Delivery method</legend>
  ${methods.map(([val, label]) => `<label><input type="radio" name="deliveryMethod" value="${val}" required${v.deliveryMethod === val ? " checked" : ""}> ${label}</label>`).join("")}
  </fieldset>
  <label for="deliveryDate">Delivery date</label><input id="deliveryDate" name="deliveryDate" type="date" required min="${today}" value="${esc(v.deliveryDate)}">
  <label for="giftMessage">Gift message (optional)</label><textarea id="giftMessage" name="giftMessage" maxlength="100">${esc(v.giftMessage)}</textarea>
  <button type="submit">Continue to payment</button>
</form>`);
  },

  payment: (v: Record<string, string> = {}, errors: string[] = []) =>
    page("Payment", 3, `<h1>Payment</h1>${errorsHtml(errors)}
<form id="payment-form" method="post" action="/order/payment">
  <label for="cardName">Name on card</label><input id="cardName" name="cardName" required maxlength="40" value="${esc(v.cardName)}">
  <label for="cardNumber">Card number</label><input id="cardNumber" name="cardNumber" required inputmode="numeric" pattern="[0-9]{16}">
  <label for="expiry">Expiry (MM/YY)</label><input id="expiry" name="expiry" required placeholder="MM/YY" pattern="(0[1-9]|1[0-2])/[0-9]{2}">
  <label for="cvv">CVV</label><input id="cvv" name="cvv" required pattern="[0-9]{3,4}" maxlength="4">
  <button type="submit">Review order</button>
</form>`),

  review: (s: Session, errors: string[] = []) =>
    page("Review", 4, `<h1>Review your order</h1>${errorsHtml(errors)}
<h2>Ship to</h2><p>${esc(s.shipping?.fullName)}<br>${esc(s.shipping?.address)}<br>${esc(s.shipping?.city)} ${esc(s.shipping?.zip)}, ${esc(s.shipping?.country)}</p>
<h2>Delivery</h2><p>${esc(s.delivery?.deliveryMethod)} on ${esc(s.delivery?.deliveryDate)}</p>
<h2>Payment</h2><p>Card ending ${esc(s.payment?.cardNumber?.slice(-4))}</p>
<form id="review-form" method="post" action="/order/review">
  <label><input type="checkbox" name="terms" value="yes" required> I agree to the terms of sale</label>
  <button type="submit">Place order</button>
</form>`),

  confirmation: (orderNo: string, name: string) =>
    page("Order placed", 0, `<h1>Thank you for your order!</h1><p>Order <strong>${orderNo}</strong> is confirmed. A receipt is on its way, ${esc(name)}.</p><p><a href="/">Back to shop</a></p>`),
};

const luhn = (n: string) =>
  /^\d{12,19}$/.test(n) &&
  n.split("").reverse().map(Number).reduce((s, d, i) => s + (i % 2 ? (d * 2 > 9 ? d * 2 - 9 : d * 2) : d), 0) % 10 === 0;

const validate = {
  shipping: (b: Record<string, string>) => {
    const e: string[] = [];
    if (!b.fullName?.trim()) e.push("Full name is required.");
    else if (b.fullName.length > 40) e.push("Full name must be at most 40 characters.");
    if (!b.address?.trim()) e.push("Street address is required.");
    if (!b.city?.trim()) e.push("City is required.");
    if (!/^\d{5}$/.test(b.zip ?? "")) e.push("ZIP code must be 5 digits.");
    if (!COUNTRIES.includes(b.country ?? "")) e.push("Country is required.");
    return e;
  },
  delivery: (b: Record<string, string>) => {
    const e: string[] = [];
    if (!["standard", "express", "pickup"].includes(b.deliveryMethod ?? "")) e.push("Choose a delivery method.");
    const d = new Date(b.deliveryDate ?? "");
    const today = new Date(new Date().toISOString().slice(0, 10));
    if (Number.isNaN(d.getTime())) e.push("Delivery date is required.");
    else if (d < today) e.push("Delivery date cannot be in the past.");
    if ((b.giftMessage ?? "").length > 60) e.push("Gift message must be at most 60 characters."); // BUG: browser allows 100
    return e;
  },
  payment: (b: Record<string, string>) => {
    const e: string[] = [];
    if (!b.cardName?.trim()) e.push("Name on card is required.");
    if (!luhn(b.cardNumber ?? "")) e.push("Card number is invalid.");
    const m = /^(0[1-9]|1[0-2])\/(\d{2})$/.exec(b.expiry ?? "");
    if (!m || new Date(2000 + Number(m[2]), Number(m[1])) < new Date()) e.push("Card has expired or expiry is invalid.");
    if (!/^\d{3,4}$/.test(b.cvv ?? "")) e.push("CVV must be 3 or 4 digits.");
    return e;
  },
};

function readForm(req: IncomingMessage): Promise<Record<string, string>> {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => resolve(Object.fromEntries(new URLSearchParams(body))));
  });
}

function getSession(req: IncomingMessage, res: ServerResponse): Session {
  const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
  if (sid && sessions.has(sid)) return sessions.get(sid)!;
  const id = randomUUID();
  const s: Session = {};
  sessions.set(id, s);
  res.setHeader("set-cookie", `sid=${id}; Path=/; HttpOnly; SameSite=Lax`);
  return s;
}

const html = (res: ServerResponse, status: number, body: string) => {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
};
const redirect = (res: ServerResponse, to: string) => {
  res.writeHead(303, { location: to, "cache-control": "no-store" });
  res.end();
};

/** Handles /order/* requests; returns false for other paths. */
export async function handleOrderWizard(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  if (!path.startsWith("/order/")) return false;
  const s = getSession(req, res);
  const step = path.slice("/order/".length);

  if (req.method === "GET") {
    switch (step) {
      case "shipping": html(res, 200, views.shipping(s.shipping)); return true;
      case "delivery": if (!s.shipping) return redirect(res, "/order/shipping"), true; html(res, 200, views.delivery(s.delivery)); return true;
      case "payment": if (!s.delivery) return redirect(res, s.shipping ? "/order/delivery" : "/order/shipping"), true; html(res, 200, views.payment(s.payment)); return true;
      case "review": html(res, 200, views.review(s)); return true; // BUG: no guard, opens without earlier steps
      default: return false;
    }
  }

  if (req.method === "POST") {
    const b = await readForm(req);
    if (step === "shipping" || step === "delivery" || step === "payment") {
      const errors = validate[step](b);
      if (errors.length) { html(res, 422, views[step](b, errors)); return true; }
      s[step] = b;
      redirect(res, { shipping: "/order/delivery", delivery: "/order/payment", payment: "/order/review" }[step]);
      return true;
    }
    if (step === "review") {
      const missing = !s.shipping || !s.delivery || !s.payment;
      const errors = [...(b.terms !== "yes" ? ["You must agree to the terms of sale."] : []), ...(missing ? ["Your order is incomplete. Please start again."] : [])];
      if (errors.length) { html(res, 422, views.review(s, errors)); return true; }
      const orderNo = `ORD-${Math.floor(100000 + Math.random() * 900000)}`;
      const name = s.shipping!.fullName!;
      s.shipping = s.delivery = s.payment = undefined;
      html(res, 200, views.confirmation(orderNo, name));
      return true;
    }
  }
  return false;
}
