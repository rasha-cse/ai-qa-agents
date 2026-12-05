/**
 * Demo "app under test" with a few deliberately planted bugs, so the
 * QA agents have something real to discover:
 *   1. Signup: the client allows 50-character names, the API rejects anything over 40.
 *   2. Newsletter: the API accepts an empty email (no server-side validation).
 *   3-4. Multi-page order wizard bugs: see orderWizard.ts.
 * Run: npm run demo   (http://localhost:4000)
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { handleOrderWizard } from "./orderWizard.js";

const layout = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title} · ShopDemo</title>
<style>
 body{font-family:system-ui,sans-serif;max-width:640px;margin:2rem auto;padding:0 1rem;color:#222}
 nav a{margin-right:1rem} label{display:block;margin-top:.8rem;font-weight:600}
 input,select{display:block;width:100%;padding:.4rem;margin-top:.2rem;box-sizing:border-box}
 input[type=checkbox]{display:inline;width:auto}
 .error{color:#b00020;font-size:.9rem} .success{color:#0a7d32;font-weight:600}
 button{margin-top:1rem;padding:.5rem 1.2rem}
</style></head><body>
<script>
function submitJson(form, url, validate){
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const out = form.querySelector('[role=alert]');
    out.className = 'error'; out.textContent = '';
    const data = Object.fromEntries(new FormData(form));
    form.querySelectorAll('input[type=checkbox]').forEach(c => data[c.name] = c.checked);
    const clientErr = validate ? validate(data) : null;
    if (clientErr) { out.textContent = clientErr; return; }
    const res = await fetch(url, {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(data)});
    const json = await res.json();
    if (res.ok) { out.className = 'success'; out.textContent = json.message; }
    else { out.textContent = json.errors.join(' '); }
  });
}
</script>
<nav><a href="/">Home</a><a href="/signup">Sign up</a><a href="/checkout">Checkout</a><a href="/order/shipping">Order (multi-step)</a></nav>
${body}
</body></html>`;

const pages: Record<string, string> = {
  "/": layout("Home", `<h1>ShopDemo</h1><p>A tiny shop used to demo AI QA agents.</p>
<h2>Join our newsletter</h2>
<form id="newsletter-form">
  <label for="nl-email">Email</label><input id="nl-email" name="email" type="email" required placeholder="you@example.com">
  <button type="submit">Subscribe</button><p role="alert"></p>
</form>
<script>submitJson(document.getElementById('newsletter-form'), '/api/newsletter');</script>`),

  "/signup": layout("Sign up", `<h1>Create your account</h1>
<form id="signup-form">
  <label for="fullName">Full name</label><input id="fullName" name="fullName" required maxlength="50" autocomplete="name">
  <label for="email">Email</label><input id="email" name="email" type="email" required autocomplete="email">
  <label for="password">Password</label><input id="password" name="password" type="password" required minlength="8">
  <small>At least 8 characters, including a number and an uppercase letter.</small>
  <label for="confirmPassword">Confirm password</label><input id="confirmPassword" name="confirmPassword" type="password" required>
  <label for="country">Country</label>
  <select id="country" name="country" required><option value="">Choose…</option><option>US</option><option>CA</option><option>UK</option><option>BD</option><option>IN</option></select>
  <label for="zip">ZIP / Postal code</label><input id="zip" name="zip" pattern="[0-9]{5}" placeholder="12345">
  <label for="dob">Date of birth</label><input id="dob" name="dob" type="date" required>
  <label><input type="checkbox" name="terms" required> I accept the terms</label>
  <button type="submit">Create account</button><p role="alert"></p>
</form>
<script>
submitJson(document.getElementById('signup-form'), '/api/users', (d) => {
  if (!/[0-9]/.test(d.password) || !/[A-Z]/.test(d.password)) return 'Password must contain a number and an uppercase letter.';
  if (d.password !== d.confirmPassword) return 'Passwords do not match.';
  return null;
});
</script>`),

  "/checkout": layout("Checkout", `<h1>Checkout</h1>
<form id="checkout-form">
  <label for="product">Product</label>
  <select id="product" name="product" required><option value="tee">T-shirt</option><option value="mug">Mug</option><option value="cap">Cap</option></select>
  <label for="quantity">Quantity</label><input id="quantity" name="quantity" type="number" min="1" max="10" required value="1">
  <label for="cardName">Name on card</label><input id="cardName" name="cardName" required maxlength="40">
  <label for="cardNumber">Card number</label><input id="cardNumber" name="cardNumber" required inputmode="numeric" pattern="[0-9]{16}">
  <label for="expiry">Expiry (MM/YY)</label><input id="expiry" name="expiry" required placeholder="MM/YY" pattern="(0[1-9]|1[0-2])/[0-9]{2}">
  <label for="cvv">CVV</label><input id="cvv" name="cvv" required pattern="[0-9]{3,4}" maxlength="4">
  <label for="coupon">Coupon code</label><input id="coupon" name="coupon" maxlength="12">
  <button type="submit">Pay now</button><p role="alert"></p>
</form>
<script>submitJson(document.getElementById('checkout-form'), '/api/orders');</script>`),
};

const takenEmails = new Set(["taken@example.com"]);
const luhn = (n: string) =>
  /^\d{12,19}$/.test(n) &&
  n.split("").reverse().map(Number).reduce((s, d, i) => s + (i % 2 ? (d * 2 > 9 ? d * 2 - 9 : d * 2) : d), 0) % 10 === 0;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try { resolve(JSON.parse(body || "{}")); } catch { resolve({}); }
    });
  });
}

function send(res: ServerResponse, status: number, data: unknown, type = "application/json") {
  res.writeHead(status, { "content-type": type });
  res.end(type === "application/json" ? JSON.stringify(data) : String(data));
}

const api: Record<string, (b: Record<string, unknown>) => [number, unknown]> = {
  "/api/newsletter": () => [200, { message: "Subscribed!" }], // BUG: no server-side validation
  "/api/users": (b) => {
    const errors: string[] = [];
    const name = str(b.fullName), email = str(b.email), pw = str(b.password);
    if (!name) errors.push("Full name is required.");
    else if (name.length > 40) errors.push("Full name must be at most 40 characters."); // BUG: client allows 50
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) errors.push("Email is invalid.");
    else if (takenEmails.has(email.toLowerCase())) return [409, { errors: ["Email already exists."] }];
    if (pw.length < 8 || !/\d/.test(pw) || !/[A-Z]/.test(pw)) errors.push("Password must be at least 8 characters with a number and an uppercase letter.");
    if (pw !== str(b.confirmPassword)) errors.push("Passwords do not match.");
    if (!["US", "CA", "UK", "BD", "IN"].includes(str(b.country))) errors.push("Country is required.");
    if (str(b.zip) && !/^\d{5}$/.test(str(b.zip))) errors.push("ZIP must be 5 digits.");
    const dob = new Date(str(b.dob));
    if (Number.isNaN(dob.getTime())) errors.push("Date of birth is required.");
    else if (Date.now() - dob.getTime() < 18 * 365.25 * 864e5) errors.push("You must be at least 18 years old.");
    if (b.terms !== true) errors.push("You must accept the terms.");
    return errors.length ? [422, { errors }] : [201, { message: `Welcome, ${name}!` }];
  },
  "/api/orders": (b) => {
    const errors: string[] = [];
    const qty = Number(b.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 10) errors.push("Quantity must be between 1 and 10.");
    if (!["tee", "mug", "cap"].includes(str(b.product))) errors.push("Product is required.");
    if (!str(b.cardName)) errors.push("Name on card is required.");
    if (!luhn(str(b.cardNumber))) errors.push("Card number is invalid.");
    const m = /^(0[1-9]|1[0-2])\/(\d{2})$/.exec(str(b.expiry));
    if (!m || new Date(2000 + Number(m[2]), Number(m[1])) < new Date()) errors.push("Card has expired or expiry is invalid.");
    if (!/^\d{3,4}$/.test(str(b.cvv))) errors.push("CVV must be 3 or 4 digits.");
    if (str(b.coupon) && str(b.coupon).toUpperCase() !== "SAVE10") errors.push("Coupon code is not valid.");
    return errors.length ? [422, { errors }] : [201, { message: "Order placed!" }];
  },
};

export function startDemoServer(port = Number(process.env.PORT ?? 4000)) {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (await handleOrderWizard(req, res, path)) return;
    if (req.method === "POST" && api[path]) {
      const [status, data] = api[path](await readJson(req));
      return send(res, status, data);
    }
    if (req.method === "GET" && pages[path]) return send(res, 200, pages[path], "text/html; charset=utf-8");
    send(res, 404, "Not found", "text/plain");
  });
  return new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    server.listen(port, () => {
      const addr = server.address();
      const actual = typeof addr === "object" && addr ? addr.port : port;
      resolve({ url: `http://localhost:${actual}`, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startDemoServer().then(({ url }) => console.log(`Demo app running at ${url}`));
}
