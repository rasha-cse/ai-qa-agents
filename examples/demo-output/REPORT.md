# QA Agent Report

- **Target:** http://localhost:4000
- **Explored:** 2026-12-04T13:01:26.651Z
- **Mode:** offline (rule-based) agents
- **Pages:** 3 · **Forms:** 3 · **Test cases:** 47 · **Test data records:** 65
- **Agents:** Explorer → Test Case Generator → Test Data Factory

## Exploration findings

- **Join our newsletter:** Server accepted an empty submission (HTTP 200): server-side required checks may be missing
- **Join our newsletter:** Server accepted format-invalid values (HTTP 200): server-side format validation may be missing
- **Create your account:** Client/server limit mismatch: the server rejected (HTTP 422) values at the client maxlength. Response: {"errors":["Full name must be at most 40 characters."]}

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

### Test cases (19)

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

### Test data (30)

valid 6 · boundary 9 · invalid 11 · adversarial 4 — see `test-data.checkout-form.csv`

