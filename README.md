# 🤖 QA Agent System

**A multi-agent QA helper built with TypeScript, Playwright and Claude.** Point it at a web app and it:

1. 🔍 **explores** the app like a tester (crawls pages, finds forms, walks multi-page flows such as checkout wizards, submits probe data, watches validation messages and API traffic),
2. 📝 **generates test cases** from what it learned, and
3. 🧪 **generates structured test data** linked to those test cases.

No database schema, API spec or documentation needed: the agents work out the data rules from the app's real behaviour.

```
                         ┌──────────────────────────┐
  --url ───────────────► │  Exploratory Testing     │  Playwright: crawl, extract forms, walk multi-page flows,
  --flow ──────────────► │  Agent                   │  probe (empty / invalid / valid / max-length),
                         └────────────┬─────────────┘  check step guards, capture XHR/fetch + validation messages
                                      │ AppKnowledge (inferred data contract + findings)
                     ┌────────────────┴────────────────┐
                     ▼                                 │
          ┌──────────────────────┐                     │
          │ Test Case Generator  │                     │
          │ Agent                │                     │
          └──────────┬───────────┘                     │
                     │ test cases                      │
                     ▼                                 ▼
          ┌──────────────────────────────────────────────┐
          │ Test Data Factory Agent                      │  valid · boundary · invalid · adversarial
          └──────────────────────┬───────────────────────┘  each record → test case IDs + expected outcome
                                 ▼
     REPORT.md · test-cases.csv/json · test-data.<form>.csv · test-data.flow-<id>.csv · knowledge.json
```

## Why it's interesting

- **Schema-less test data.** The Explorer infers each field's type, required flag, length/range limits, patterns, allowed options and business rules from HTML attributes, browser validation messages, on-screen errors and API responses.
- **Finds bugs while exploring.** Comparing client-side and server-side behaviour shows problems such as *"the UI allows 50 characters but the API rejects more than 40"* or *"the API accepts an empty email"*.
- **Multi-page flows as modules.** A checkout or registration wizard is tested as one module, not as separate forms. The Explorer walks it step by step, probes each step in context (replaying earlier steps first), checks whether later steps can be opened directly by URL, whether Back keeps the data, and which earlier values reappear on the review page. Test cases cover end-to-end journeys plus each step, and every test data row is a whole journey (`step1.fullName`, …, `step3.cardNumber`).
- **Traceability.** Every test data record lists the test cases it serves and whether the app should accept or reject it, so it's ready for data-driven automation.
- **Two modes.**
  - `llm`: Claude (Opus 5.5, adaptive thinking, structured outputs validated with Zod) refines the contracts, writes the test cases and generates context-aware data.
  - `offline`: deterministic rule-based agents with Faker. No API key needed, and runs are reproducible with `--seed`.

## Quick start

```bash
npm install
npx playwright install chromium
```

Try it on the bundled demo app, which has planted bugs:

```bash
npm run demo
```

In a second terminal:

```bash
npm run qa -- --url http://localhost:4000 --mode offline --seed 42
```

To enable Claude-powered agents, sign in with `ant auth login` or set `ANTHROPIC_API_KEY`, then run:

```bash
npm run qa -- --url http://localhost:4000 --mode llm
```

### Multi-page flows (modules)

Flows are detected automatically while crawling: if submitting a form with valid data leads to another form, the Explorer follows the chain to the end. You can also declare a flow and give it a name:

```bash
npm run qa -- --url http://localhost:4000 --flow "Checkout=/order/shipping"
```

To explore only that flow, with no crawling, add `--max-pages 0`:

```bash
npm run qa -- --url http://localhost:4000 --flow "Checkout=/order/shipping" --max-pages 0
```

What the Explorer checks for each flow:

| Check | How |
|---|---|
| Steps and end page | Fills each step with valid data and continues until a page without a form. If the server rejects data that is valid by the browser's rules, it records that and retries with required fields only |
| Per-step rules | Empty, invalid-format, at-max and over-max probes on every step, each in a fresh session with earlier steps replayed |
| Step guards | Opens each later step's URL directly in a new session: it should redirect, not load |
| Back navigation | Goes back from step 2 to step 1 and checks the data is still there |
| Data carry-over | Records which values from earlier steps appear on later pages (e.g. the review page) |

A form that is a step of a flow is tested as part of the flow, not again on its own.

### Run only the agents you need

The Explorer always runs first, or you can load a previous exploration with `--knowledge`. After that, choose which agents run:

Test data only, with no test cases. The Data Factory works from the inferred data contract alone:

```bash
npm run qa -- --url http://localhost:4000 --only test-data
```

Seed 100 valid users for the signup form, reusing an earlier exploration so nothing is crawled or submitted again:

```bash
npm run qa -- --knowledge output/demo/knowledge.json --only test-data --forms signup-form --categories valid --valid-count 100
```

Test cases only:

```bash
npm run qa -- --url http://localhost:4000 --only test-cases
```

Explore only, then save `knowledge.json` for later runs:

```bash
npm run qa -- --url http://localhost:4000 --only explore
```

> ⚠️ Probing **submits forms**. Only point it at local, test or staging environments, or use `--no-probe` to only read the forms.

### Options

| Option | Default | Description |
|---|---|---|
| `--url` | – | Start URL of the app under test |
| `--max-pages` | `5` | Pages to crawl (same origin only) |
| `--mode` | `auto` | `llm`, `offline`, or `auto` (llm when credentials are found) |
| `--only` | `test-cases,test-data` | Agents to run after exploring: `test-cases`, `test-data` or `explore` |
| `--flow "<Name>=<url>"` | – | Explore a multi-page flow from this URL (repeatable; name optional) |
| `--flows` | all | Only these flows, comma-separated (e.g. `order`). With `--flows` alone, single forms are skipped |
| `--forms` | all | Only these single forms, comma-separated (e.g. `signup-form`). With `--forms` alone, flows are skipped |
| `--max-steps` | `8` | Maximum steps per flow |
| `--no-auto-flows` | off | Don't detect flows automatically while crawling |
| `--categories` | all | Only these data categories: `valid,boundary,invalid,adversarial` |
| `--no-probe` | off | Read forms without submitting anything |
| `--focus "<text>"` | – | Extra guidance for the Test Case Generator, e.g. `"focus on security"` |
| `--valid-count` | `3` | Valid seed records per form |
| `--seed` | – | Reproducible offline data |
| `--effort` / `--model` | `high` / `claude-opus-5-5` | Claude settings |
| `--knowledge <file>` | – | Reuse a previous `knowledge.json` and skip exploring |
| `--out <dir>` | `output/<timestamp>` | Output folder |
| `--headed` | off | Watch the browser explore |

## Output

See [`examples/demo-output/`](examples/demo-output/) for a full run against the demo app.

| File | What it is |
|---|---|
| `REPORT.md` | Findings, inferred data contract per form, test case ↔ test data matrix |
| `test-cases.csv` | Importable into TestRail / Xray / Zephyr / Excel (steps, expected result, linked data) |
| `test-data.<form>.csv` | One column per field, ready for data-driven Playwright/Cypress tests |
| `test-data.flow-<id>.csv` | One row per journey through a multi-page flow, one column per step field (`step1.zip`, `step3.cvv`, …) |
| `*.json` | Machine-readable versions of all of the above |
| `knowledge.json` | Everything the Explorer saw: fields, probes, network calls, contracts |

Results from the demo app (offline mode):

```
✔ 3 form(s), 1 multi-page flow(s) explored, 104 test cases, 125 test data records
⚠ 8 exploration finding(s)
  - Order (flow): step guard missing: step 4 ("Review your order") opens directly without the earlier steps
  - Order (flow): step 2 client/server limit mismatch: gift message allowed up to 100 characters, server max 60
  - Order (flow): step 1 server-side length check missing for address, city; step 3 for cardName
  - Newsletter: server accepted an empty submission and format-invalid values
  - Signup: client/server limit mismatch: {"errors":["Full name must be at most 40 characters."]}
  - Checkout: server-side length check missing for cardName
```

The order wizard is found automatically and tested as one module: `1. Shipping → 2. Delivery → 3. Payment → 4. Review → ✔ Thank you for your order!`

Replaying the generated data against the demo app matched the expected outcome for 52 of 57 single-form records and 44 of 48 flow journeys. Every mismatch is one of the bugs listed above.

## Project structure

```
src/
  agents/
    explorer.ts            # Exploratory Testing Agent (Playwright + optional Claude analysis)
    flowExplorer.ts        # Multi-page flows: walk, probe in context, guards, back navigation, carry-over
    testCaseGenerator.ts   # Test Case Generator Agent
    testDataFactory.ts     # Test Data Factory Agent
  orchestrator.ts          # Runs the pipeline and passes shared knowledge between agents
  pageTools.ts             # Browser helpers: extract forms, fill fields, probe, wait for submits
  heuristics.ts            # Semantic type inference, valid/invalid/adversarial value generators
  llm.ts                   # Claude structured-output calls (Zod schemas, refusal fallback, typed errors)
  types.ts                 # Zod schemas shared by all agents
  exporters.ts             # JSON / CSV / Markdown report
  cli.ts
demo-app/server.ts         # Small shop app with planted bugs
demo-app/orderWizard.ts    # 4-step order wizard (server-rendered, session cookie) with planted bugs
tests/pipeline.test.ts     # Tests that check the agents themselves
```

## Development

```bash
npm test
```

```bash
npm run typecheck
```

## Roadmap

- [ ] **Validator Agent**: replay generated data through the UI and turn wrong outcomes into bug reports
- [ ] Login and session support (storage state) for authenticated apps
- [x] Multi-page flows (wizards and checkout funnels) as modules
- [ ] Single-page wizards (steps shown and hidden without a form change)
- [ ] Export Playwright spec files from the test cases
- [ ] GitHub Action that runs on preview deployments

## License

MIT
