# 🤖 QA Agent System

**A multi-agent QA helper built with TypeScript, Playwright and Claude.** Point it at a web app and it:

1. 🔍 **explores** the app like a tester (crawls pages, finds forms, submits probe data, watches validation messages and API traffic),
2. 📝 **generates test cases** from what it learned, and
3. 🧪 **generates structured test data** linked to those test cases.

No database schema, API spec or documentation needed: the agents work out the data rules from the app's real behaviour.

```
                         ┌──────────────────────────┐
  --url ───────────────► │  Exploratory Testing     │  Playwright: crawl, extract forms,
                         │  Agent                   │  probe (empty / invalid / valid / max-length),
                         └────────────┬─────────────┘  capture XHR/fetch + validation messages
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
     REPORT.md · test-cases.csv/json · test-data.<form>.csv/json · knowledge.json
```

## Why it's interesting

- **Schema-less test data.** The Explorer infers each field's type, required flag, length/range limits, patterns, allowed options and business rules from HTML attributes, browser validation messages, on-screen errors and API responses.
- **Finds bugs while exploring.** Comparing client-side and server-side behaviour shows problems such as *"the UI allows 50 characters but the API rejects more than 40"* or *"the API accepts an empty email"*.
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
| `--forms` | all | Only these form ids, comma-separated (e.g. `signup-form`) |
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
| `*.json` | Machine-readable versions of all of the above |
| `knowledge.json` | Everything the Explorer saw: fields, probes, network calls, contracts |

Results from the demo app (offline mode):

```
✔ 47 test cases, 65 test data records
⚠ 3 exploration finding(s)
  - Newsletter: server accepted an empty submission (HTTP 200)
  - Newsletter: server accepted format-invalid values (HTTP 200)
  - Signup: client/server limit mismatch: {"errors":["Full name must be at most 40 characters."]}
```

Replaying the generated data against the demo API matched the expected outcome for 52 of 57 records. The other 5 point to real bugs, including one that wasn't planted: the checkout API doesn't enforce the 40-character limit on the card name.

## Project structure

```
src/
  agents/
    explorer.ts            # Exploratory Testing Agent (Playwright + optional Claude analysis)
    testCaseGenerator.ts   # Test Case Generator Agent
    testDataFactory.ts     # Test Data Factory Agent
  orchestrator.ts          # Runs the pipeline and passes shared knowledge between agents
  heuristics.ts            # Semantic type inference, valid/invalid/adversarial value generators
  llm.ts                   # Claude structured-output calls (Zod schemas, refusal fallback, typed errors)
  types.ts                 # Zod schemas shared by all agents
  exporters.ts             # JSON / CSV / Markdown report
  cli.ts
demo-app/server.ts         # Small shop app with planted bugs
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
- [ ] Multi-step flows (wizard and checkout funnels), not just single forms
- [ ] Export Playwright spec files from the test cases
- [ ] GitHub Action that runs on preview deployments

## License

MIT
