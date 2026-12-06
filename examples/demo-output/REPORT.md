# QA Agent Report

- **Target:** http://localhost:4000
- **Explored:** 2026-12-05T09:40:47.932Z
- **Mode:** offline (rule-based) agents
- **Pages:** 4 · **Forms:** 3 · **Multi-page flows:** 1 · **Test cases:** 104 · **Test data records:** 125
- **Agents:** Explorer → Test Case Generator → Test Data Factory

## Exploration findings

- **Order (flow):** Step 1 (Shipping address): Server-side length check missing: the server accepted values longer than the browser's maxlength for: address, city. Anything that bypasses the browser (API calls, scripts) can store over-long data
- **Order (flow):** Step 2 (Delivery options): Client/server limit mismatch: the server rejected (HTTP 422) values at the client maxlength. Message: Gift message must be at most 60 characters.
- **Order (flow):** Step 3 (Payment): Server-side length check missing: the server accepted values longer than the browser's maxlength for: cardName. Anything that bypasses the browser (API calls, scripts) can store over-long data
- **Order (flow):** Step guard missing: step 4 ("Review your order") opens directly at /order/review without completing the earlier steps
- **Join our newsletter:** Server accepted an empty submission (HTTP 200): server-side required checks may be missing
- **Join our newsletter:** Server accepted format-invalid values (HTTP 200): server-side format validation may be missing
- **Create your account:** Client/server limit mismatch: the server rejected (HTTP 422) values at the client maxlength. Message: Full name must be at most 40 characters.
- **Checkout:** Server-side length check missing: the server accepted values longer than the browser's maxlength for: cardName. Anything that bypasses the browser (API calls, scripts) can store over-long data

## Flow: Order (`order`, 4 steps)

Starts at http://localhost:4000/order/shipping · auto-detected · Ends on: Thank you for your order! (/order/review)

```
1. Shipping address  →  2. Delivery options  →  3. Payment  →  4. Review your order  →  ✔ Thank you for your order!
```

**Cross-step rules**

- Step 2 ("Delivery options") cannot be opened before earlier steps are done (redirects to /order/shipping)
- Step 3 ("Payment") cannot be opened before earlier steps are done (redirects to /order/shipping)
- Going back to step 1 keeps the data already entered
- Values from step 1 (fullName, address, city, zip) are shown again on step 4
- Values from step 2 (deliveryMethod, deliveryDate) are shown again on step 4
- Values from step 1 (fullName) are shown again on final page

### Step 1: Shipping address

Page: http://localhost:4000/order/shipping · Endpoint: `POST /order/shipping`

| Field | Type | Required | Constraints | Rules | Confidence |
|---|---|---|---|---|---|
| Full name (`fullName`) | full_name | yes | max 40 | At most 40 characters; Full name is required; Full name</label><input id=; Full name must be at most 40 characters | 0.90 |
| Street address (`address`) | street_address | yes | max 80 | At most 80 characters; Street address is required; Street address</label><input id= | 0.90 |
| City (`city`) | city | yes | max 40 | At most 40 characters; City is required; city | 0.90 |
| ZIP code (`zip`) | postal_code | yes | /[0-9]{5}/ | Must match /[0-9]{5}/; ZIP code must be 5 digits; ZIP code</label><input id= | 0.90 |
| Country (`country`) | country | yes | one of US/CA/UK/BD/IN | country | 0.80 |

### Step 2: Delivery options

Page: http://localhost:4000/order/delivery · Endpoint: `POST /order/delivery`

| Field | Type | Required | Constraints | Rules | Confidence |
|---|---|---|---|---|---|
| Delivery method (`deliveryMethod`) | enum | yes | one of standard/express/pickup | delivery method; Delivery method</legend>
  <label><input type= | 0.90 |
| Delivery date (`deliveryDate`) | date | yes | ≥ 2026-12-05 | Delivery date is required; Delivery date</label><input id= | 0.90 |
| Gift message (optional) (`giftMessage`) | free_text | no | max 100 | At most 100 characters; Gift message (optional)</label><textarea id= | 0.80 |

### Step 3: Payment

Page: http://localhost:4000/order/payment · Endpoint: `POST /order/payment`

| Field | Type | Required | Constraints | Rules | Confidence |
|---|---|---|---|---|---|
| Name on card (`cardName`) | full_name | yes | max 40 | At most 40 characters; Name on card is required; Name on card</label><input id= | 0.90 |
| Card number (`cardNumber`) | card_number | yes | /[0-9]{16}/ | Must match /[0-9]{16}/; Card number is invalid | 0.80 |
| Expiry (MM/YY) (`expiry`) | card_expiry | yes | /(0[1-9]|1[0-2])/[0-9]{2}/ | Must match /(0[1-9]\|1[0-2])/[0-9]{2}/; Expiry (MM/YY)</label><input id= | 0.80 |
| CVV (`cvv`) | card_cvv | yes | max 4, /[0-9]{3,4}/ | At most 4 characters; Must match /[0-9]{3,4}/; CVV must be 3 or 4 digits | 0.80 |

### Step 4: Review your order

Page: http://localhost:4000/order/review · Endpoint: `POST /order/review`

| Field | Type | Required | Constraints | Rules | Confidence |
|---|---|---|---|---|---|
| I agree to the terms of sale (`terms`) | boolean_consent | yes | – | I agree to the terms of sale</label>
  <button type= | 0.80 |


### Test cases (56)

| ID | Priority | Type | Title | Test data |
|---|---|---|---|---|
| TC-FLOW-ORDER-001 | P1 | functional | Order: complete the whole flow with valid data | TD-FLOW-ORDER-001 |
| TC-FLOW-ORDER-002 | P2 | functional | Order: complete the flow with required fields only | TD-FLOW-ORDER-004 |
| TC-FLOW-ORDER-003 | P1 | functional | [Step 1: Shipping address] Submit with all valid data | TD-FLOW-ORDER-005 |
| TC-FLOW-ORDER-004 | P1 | negative | [Step 1: Shipping address] Submit with all fields empty | TD-FLOW-ORDER-011 |
| TC-FLOW-ORDER-005 | P2 | negative | [Step 1: Shipping address] Full name: required field left empty | TD-FLOW-ORDER-012 |
| TC-FLOW-ORDER-006 | P2 | negative | [Step 1: Shipping address] Street address: required field left empty | TD-FLOW-ORDER-015 |
| TC-FLOW-ORDER-007 | P2 | negative | [Step 1: Shipping address] City: required field left empty | TD-FLOW-ORDER-018 |
| TC-FLOW-ORDER-008 | P2 | negative | [Step 1: Shipping address] ZIP code: required field left empty | TD-FLOW-ORDER-021 |
| TC-FLOW-ORDER-009 | P2 | negative | [Step 1: Shipping address] Country: required field left empty | TD-FLOW-ORDER-023 |
| TC-FLOW-ORDER-010 | P2 | boundary | [Step 1: Shipping address] Full name: length boundaries around maximum 40 | TD-FLOW-ORDER-013, TD-FLOW-ORDER-014 |
| TC-FLOW-ORDER-011 | P2 | boundary | [Step 1: Shipping address] Street address: length boundaries around maximum 80 | TD-FLOW-ORDER-016, TD-FLOW-ORDER-017 |
| TC-FLOW-ORDER-012 | P2 | boundary | [Step 1: Shipping address] City: length boundaries around maximum 40 | TD-FLOW-ORDER-019, TD-FLOW-ORDER-020 |
| TC-FLOW-ORDER-013 | P2 | negative | [Step 1: Shipping address] ZIP code: invalid format is rejected | TD-FLOW-ORDER-022 |
| TC-FLOW-ORDER-014 | P3 | functional | [Step 1: Shipping address] Each allowed option can be submitted | TD-FLOW-ORDER-006, TD-FLOW-ORDER-007, TD-FLOW-ORDER-008, TD-FLOW-ORDER-009, TD-FLOW-ORDER-010 |
| TC-FLOW-ORDER-015 | P1 | security | [Step 1: Shipping address] Script and SQL injection payloads are handled safely | TD-FLOW-ORDER-024, TD-FLOW-ORDER-025 |
| TC-FLOW-ORDER-016 | P3 | functional | [Step 1: Shipping address] Unicode and emoji input | TD-FLOW-ORDER-026, TD-FLOW-ORDER-027 |
| TC-FLOW-ORDER-017 | P1 | functional | [Step 2: Delivery options] Submit with all valid data | TD-FLOW-ORDER-028 |
| TC-FLOW-ORDER-018 | P1 | negative | [Step 2: Delivery options] Submit with all fields empty | TD-FLOW-ORDER-032 |
| TC-FLOW-ORDER-019 | P2 | negative | [Step 2: Delivery options] Delivery method: required field left empty | TD-FLOW-ORDER-033 |
| TC-FLOW-ORDER-020 | P2 | negative | [Step 2: Delivery options] Delivery date: required field left empty | TD-FLOW-ORDER-034 |
| TC-FLOW-ORDER-021 | P3 | functional | [Step 2: Delivery options] Each allowed option can be submitted | TD-FLOW-ORDER-029, TD-FLOW-ORDER-030, TD-FLOW-ORDER-031 |
| TC-FLOW-ORDER-022 | P2 | boundary | [Step 2: Delivery options] Gift message (optional): length boundaries around maximum 100 | TD-FLOW-ORDER-035, TD-FLOW-ORDER-036 |
| TC-FLOW-ORDER-023 | P1 | security | [Step 2: Delivery options] Script and SQL injection payloads are handled safely | TD-FLOW-ORDER-037, TD-FLOW-ORDER-038 |
| TC-FLOW-ORDER-024 | P3 | functional | [Step 2: Delivery options] Unicode and emoji input | TD-FLOW-ORDER-039, TD-FLOW-ORDER-040 |
| TC-FLOW-ORDER-025 | P1 | functional | [Step 3: Payment] Submit with all valid data | TD-FLOW-ORDER-041 |
| TC-FLOW-ORDER-026 | P1 | negative | [Step 3: Payment] Submit with all fields empty | TD-FLOW-ORDER-042 |
| TC-FLOW-ORDER-027 | P2 | negative | [Step 3: Payment] Name on card: required field left empty | TD-FLOW-ORDER-043 |
| TC-FLOW-ORDER-028 | P2 | negative | [Step 3: Payment] Card number: required field left empty | TD-FLOW-ORDER-046 |
| TC-FLOW-ORDER-029 | P2 | negative | [Step 3: Payment] Expiry (MM/YY): required field left empty | TD-FLOW-ORDER-048 |
| TC-FLOW-ORDER-030 | P2 | negative | [Step 3: Payment] CVV: required field left empty | TD-FLOW-ORDER-050 |
| TC-FLOW-ORDER-031 | P2 | boundary | [Step 3: Payment] Name on card: length boundaries around maximum 40 | TD-FLOW-ORDER-044, TD-FLOW-ORDER-045 |
| TC-FLOW-ORDER-032 | P2 | negative | [Step 3: Payment] Card number: invalid format is rejected | TD-FLOW-ORDER-047 |
| TC-FLOW-ORDER-033 | P2 | negative | [Step 3: Payment] Expiry (MM/YY): invalid format is rejected | TD-FLOW-ORDER-049 |
| TC-FLOW-ORDER-034 | P2 | boundary | [Step 3: Payment] CVV: length boundaries around maximum 4 | TD-FLOW-ORDER-051, TD-FLOW-ORDER-052 |
| TC-FLOW-ORDER-035 | P2 | negative | [Step 3: Payment] CVV: invalid format is rejected | TD-FLOW-ORDER-053 |
| TC-FLOW-ORDER-036 | P1 | security | [Step 3: Payment] Script and SQL injection payloads are handled safely | TD-FLOW-ORDER-054, TD-FLOW-ORDER-055 |
| TC-FLOW-ORDER-037 | P3 | functional | [Step 3: Payment] Unicode and emoji input | TD-FLOW-ORDER-056, TD-FLOW-ORDER-057 |
| TC-FLOW-ORDER-038 | P1 | functional | [Step 4: Review your order] Submit with all valid data | TD-FLOW-ORDER-058 |
| TC-FLOW-ORDER-039 | P1 | negative | [Step 4: Review your order] Submit with all fields empty | TD-FLOW-ORDER-059 |
| TC-FLOW-ORDER-040 | P2 | negative | [Step 4: Review your order] I agree to the terms of sale: required field left empty | TD-FLOW-ORDER-060 |
| TC-FLOW-ORDER-041 | P1 | security | Step guard: step 2 (Delivery options) cannot be opened before earlier steps | – |
| TC-FLOW-ORDER-042 | P1 | security | Step guard: step 3 (Payment) cannot be opened before earlier steps | – |
| TC-FLOW-ORDER-043 | P1 | security | Step guard: step 4 (Review your order) cannot be opened before earlier steps | – |
| TC-FLOW-ORDER-044 | P2 | usability | Order: Back from step 2 to step 1 keeps the entered data | TD-FLOW-ORDER-001 |
| TC-FLOW-ORDER-045 | P3 | usability | Order: refreshing a step keeps progress | TD-FLOW-ORDER-001 |
| TC-FLOW-ORDER-046 | P2 | integration | Data carry-over: Values from step 1 (fullName, address, city, zip) are shown again on step 4 | TD-FLOW-ORDER-001 |
| TC-FLOW-ORDER-047 | P2 | integration | Data carry-over: Values from step 2 (deliveryMethod, deliveryDate) are shown again on step 4 | TD-FLOW-ORDER-001 |
| TC-FLOW-ORDER-048 | P2 | integration | Data carry-over: Values from step 1 (fullName) are shown again on final page | TD-FLOW-ORDER-001 |
| TC-FLOW-ORDER-049 | P2 | functional | Order: editing an earlier step updates the later summary | TD-FLOW-ORDER-001 |
| TC-FLOW-ORDER-050 | P2 | integration | Order: submitting the last step twice is handled once | TD-FLOW-ORDER-001 |
| TC-FLOW-ORDER-051 | P3 | usability | Order: abandoning and restarting the flow | TD-FLOW-ORDER-001 |
| TC-FLOW-ORDER-052 | P3 | accessibility | Order: progress indicator and errors are accessible | – |
| TC-FLOW-ORDER-053 | P1 | integration | Exploration finding: Step 1 (Shipping address): Server-side length check missing: the server accepted values lo | TD-FLOW-ORDER-013, TD-FLOW-ORDER-014, TD-FLOW-ORDER-016, TD-FLOW-ORDER-017, TD-FLOW-ORDER-019, TD-FLOW-ORDER-020 |
| TC-FLOW-ORDER-054 | P1 | integration | Exploration finding: Step 2 (Delivery options): Client/server limit mismatch: the server rejected (HTTP 422) va | TD-FLOW-ORDER-035, TD-FLOW-ORDER-036 |
| TC-FLOW-ORDER-055 | P1 | integration | Exploration finding: Step 3 (Payment): Server-side length check missing: the server accepted values longer than | TD-FLOW-ORDER-044, TD-FLOW-ORDER-045, TD-FLOW-ORDER-051, TD-FLOW-ORDER-052 |
| TC-FLOW-ORDER-056 | P1 | integration | Exploration finding: Step guard missing: step 4 ("Review your order") opens directly at /order/review without c | – |

### Test data (60)

valid 16 · boundary 12 · invalid 20 · adversarial 12 — see `test-data.flow-order.csv`

## Join our newsletter (`newsletter-form`)

Page: http://localhost:4000/ · Endpoint: `POST /api/newsletter`

### Inferred data contract

| Field | Type | Required | Constraints | Rules | Confidence |
|---|---|---|---|---|---|
| Email (`email`) | email | yes | – | – | 0.70 |

### Test cases (7)

| ID | Priority | Type | Title | Test data |
|---|---|---|---|---|
| TC-NEWSLETTER-001 | P1 | functional | Join our newsletter: submit with all valid data | TD-NEWSLETTER-001 |
| TC-NEWSLETTER-002 | P1 | negative | Join our newsletter: submit with all fields empty | TD-NEWSLETTER-004 |
| TC-NEWSLETTER-003 | P2 | negative | Email: required field left empty | TD-NEWSLETTER-005 |
| TC-NEWSLETTER-004 | P2 | negative | Email: invalid format is rejected | TD-NEWSLETTER-006 |
| TC-NEWSLETTER-005 | P3 | accessibility | Join our newsletter: form is usable with keyboard and screen reader | – |
| TC-NEWSLETTER-006 | P1 | integration | Exploration finding: Server accepted an empty submission (HTTP 200): server-side required checks may be missing | TD-NEWSLETTER-004 |
| TC-NEWSLETTER-007 | P1 | integration | Exploration finding: Server accepted format-invalid values (HTTP 200): server-side format validation may be mis | TD-NEWSLETTER-006 |

### Test data (6)

valid 3 · boundary 0 · invalid 3 · adversarial 0 — see `test-data.newsletter-form.csv`

## Create your account (`signup-form`)

Page: http://localhost:4000/signup · Endpoint: `POST /api/users`

### Inferred data contract

| Field | Type | Required | Constraints | Rules | Confidence |
|---|---|---|---|---|---|
| Full name (`fullName`) | full_name | yes | max 50 | At most 50 characters; Full name must be at most 40 characters | 0.80 |
| Email (`email`) | email | yes | – | – | 0.70 |
| Password (`password`) | password | yes | min 8 | At least 8 characters; Password must contain a number and an uppercase letter | 0.80 |
| Confirm password (`confirmPassword`) | password_confirmation | yes | – | – | 0.70 |
| Country (`country`) | country | yes | one of US/CA/UK/BD/IN | – | 0.70 |
| ZIP / Postal code (`zip`) | postal_code | no | /[0-9]{5}/ | Must match /[0-9]{5}/ | 0.70 |
| Date of birth (`dob`) | date_of_birth | yes | – | – | 0.70 |
| I accept the terms (`terms`) | boolean_consent | yes | – | – | 0.70 |

Cross-field rules: Password confirmation must equal password

### Test cases (21)

| ID | Priority | Type | Title | Test data |
|---|---|---|---|---|
| TC-SIGNUP-001 | P1 | functional | Create your account: submit with all valid data | TD-SIGNUP-001 |
| TC-SIGNUP-002 | P1 | negative | Create your account: submit with all fields empty | TD-SIGNUP-009 |
| TC-SIGNUP-003 | P2 | negative | Full name: required field left empty | TD-SIGNUP-010 |
| TC-SIGNUP-004 | P2 | negative | Email: required field left empty | TD-SIGNUP-013 |
| TC-SIGNUP-005 | P2 | negative | Password: required field left empty | TD-SIGNUP-015 |
| TC-SIGNUP-006 | P2 | negative | Confirm password: required field left empty | TD-SIGNUP-019 |
| TC-SIGNUP-007 | P2 | negative | Country: required field left empty | TD-SIGNUP-020 |
| TC-SIGNUP-008 | P2 | negative | Date of birth: required field left empty | TD-SIGNUP-022 |
| TC-SIGNUP-009 | P2 | negative | I accept the terms: required field left empty | TD-SIGNUP-024 |
| TC-SIGNUP-010 | P2 | boundary | Full name: length boundaries around maximum 50 | TD-SIGNUP-011, TD-SIGNUP-012 |
| TC-SIGNUP-011 | P2 | negative | Email: invalid format is rejected | TD-SIGNUP-014 |
| TC-SIGNUP-012 | P2 | boundary | Password: length boundaries around minimum 8 | TD-SIGNUP-016, TD-SIGNUP-017 |
| TC-SIGNUP-013 | P2 | negative | Password: invalid format is rejected | TD-SIGNUP-018 |
| TC-SIGNUP-014 | P3 | functional | Country: each allowed option can be submitted | TD-SIGNUP-004, TD-SIGNUP-005, TD-SIGNUP-006, TD-SIGNUP-007, TD-SIGNUP-008 |
| TC-SIGNUP-015 | P2 | negative | ZIP / Postal code: invalid format is rejected | TD-SIGNUP-021 |
| TC-SIGNUP-016 | P2 | negative | Date of birth: invalid format is rejected | TD-SIGNUP-023 |
| TC-SIGNUP-017 | P2 | negative | Cross-field rule: Password confirmation must equal password | TD-SIGNUP-025 |
| TC-SIGNUP-018 | P1 | security | Create your account: script and SQL injection payloads are handled safely | TD-SIGNUP-026, TD-SIGNUP-027 |
| TC-SIGNUP-019 | P3 | functional | Create your account: Unicode and emoji input | TD-SIGNUP-028, TD-SIGNUP-029 |
| TC-SIGNUP-020 | P3 | accessibility | Create your account: form is usable with keyboard and screen reader | – |
| TC-SIGNUP-021 | P1 | integration | Exploration finding: Client/server limit mismatch: the server rejected (HTTP 422) values at the client maxlengt | TD-SIGNUP-011, TD-SIGNUP-012 |

### Test data (29)

valid 8 · boundary 4 · invalid 13 · adversarial 4 — see `test-data.signup-form.csv`

## Checkout (`checkout-form`)

Page: http://localhost:4000/checkout · Endpoint: `POST /api/orders`

### Inferred data contract

| Field | Type | Required | Constraints | Rules | Confidence |
|---|---|---|---|---|---|
| Product (`product`) | enum | yes | one of tee/mug/cap | – | 0.70 |
| Quantity (`quantity`) | quantity | yes | ≥ 1, ≤ 10 | Quantity must be between 1 and 10 | 0.80 |
| Name on card (`cardName`) | full_name | yes | max 40 | At most 40 characters; Name on card is required | 0.80 |
| Card number (`cardNumber`) | card_number | yes | /[0-9]{16}/ | Must match /[0-9]{16}/; Card number is invalid | 0.80 |
| Expiry (MM/YY) (`expiry`) | card_expiry | yes | /(0[1-9]|1[0-2])/[0-9]{2}/ | Must match /(0[1-9]\|1[0-2])/[0-9]{2}/ | 0.70 |
| CVV (`cvv`) | card_cvv | yes | max 4, /[0-9]{3,4}/ | At most 4 characters; Must match /[0-9]{3,4}/; CVV must be 3 or 4 digits | 0.80 |
| Coupon code (`coupon`) | coupon_code | no | max 12 | At most 12 characters | 0.70 |

### Test cases (20)

| ID | Priority | Type | Title | Test data |
|---|---|---|---|---|
| TC-CHECKOUT-001 | P1 | functional | Checkout: submit with all valid data | TD-CHECKOUT-001 |
| TC-CHECKOUT-002 | P1 | negative | Checkout: submit with all fields empty | TD-CHECKOUT-007 |
| TC-CHECKOUT-003 | P2 | negative | Product: required field left empty | TD-CHECKOUT-008 |
| TC-CHECKOUT-004 | P2 | negative | Quantity: required field left empty | TD-CHECKOUT-009 |
| TC-CHECKOUT-005 | P2 | negative | Name on card: required field left empty | TD-CHECKOUT-015 |
| TC-CHECKOUT-006 | P2 | negative | Card number: required field left empty | TD-CHECKOUT-018 |
| TC-CHECKOUT-007 | P2 | negative | Expiry (MM/YY): required field left empty | TD-CHECKOUT-020 |
| TC-CHECKOUT-008 | P2 | negative | CVV: required field left empty | TD-CHECKOUT-022 |
| TC-CHECKOUT-009 | P3 | functional | Product: each allowed option can be submitted | TD-CHECKOUT-004, TD-CHECKOUT-005, TD-CHECKOUT-006 |
| TC-CHECKOUT-010 | P2 | boundary | Quantity: numeric range 1..10 | TD-CHECKOUT-010, TD-CHECKOUT-011, TD-CHECKOUT-012, TD-CHECKOUT-013 |
| TC-CHECKOUT-011 | P2 | boundary | Name on card: length boundaries around maximum 40 | TD-CHECKOUT-016, TD-CHECKOUT-017 |
| TC-CHECKOUT-012 | P2 | negative | Card number: invalid format is rejected | TD-CHECKOUT-019 |
| TC-CHECKOUT-013 | P2 | negative | Expiry (MM/YY): invalid format is rejected | TD-CHECKOUT-021 |
| TC-CHECKOUT-014 | P2 | boundary | CVV: length boundaries around maximum 4 | TD-CHECKOUT-023, TD-CHECKOUT-024 |
| TC-CHECKOUT-015 | P2 | negative | CVV: invalid format is rejected | TD-CHECKOUT-025 |
| TC-CHECKOUT-016 | P2 | boundary | Coupon code: length boundaries around maximum 12 | TD-CHECKOUT-026 |
| TC-CHECKOUT-017 | P1 | security | Checkout: script and SQL injection payloads are handled safely | TD-CHECKOUT-027, TD-CHECKOUT-028 |
| TC-CHECKOUT-018 | P3 | functional | Checkout: Unicode and emoji input | TD-CHECKOUT-029, TD-CHECKOUT-030 |
| TC-CHECKOUT-019 | P3 | accessibility | Checkout: form is usable with keyboard and screen reader | – |
| TC-CHECKOUT-020 | P1 | integration | Exploration finding: Server-side length check missing: the server accepted values longer than the browser's max | TD-CHECKOUT-016, TD-CHECKOUT-017, TD-CHECKOUT-023, TD-CHECKOUT-024, TD-CHECKOUT-026 |

### Test data (30)

valid 6 · boundary 9 · invalid 11 · adversarial 4 — see `test-data.checkout-form.csv`

