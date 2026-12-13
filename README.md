# Proviso

The scope-creep to change-order agent for freelancers and small agencies. Built at AGENT STACK 48 (lablab.build), 11 to 13 December 2026.

Proviso checks every client message against the scope the owner agreed to, prices what is new, gives small asks away against a monthly goodwill budget, and drafts the change order in the owner's voice. Nothing reaches the client without the owner, except the capped goodwill note.

How it works, in one pass: a client message lands in the inbox; the model suggests how each ask classifies, but code decides — cited scope lines must verify against the charter before they count, three samples vote, prices come from the owner's rate card, and a pure policy engine (P0-P5) chooses the action. Quotes wait on the owner desk for approval; included work is logged; small rate-card asks can be given away against the goodwill budget, with the balance shown in the Ledger. Proviso never bills and never invoices.

Requirements and decision rules: [`.agents/PRDs/PRD.md`](.agents/PRDs/PRD.md).

![Proviso — inbox with a priced change order](docs/screenshot.png)

Screenshot placeholder — capture on the public URL during live rehearsal.

## Run locally

No API key and no Cloudflare account are needed. Node 22 or newer:

```sh
npm install && npm run dev
```

That serves the app on the `fake` model backend with recorded fixtures, so it runs fully offline with no key. Starting dev also applies the local D1 migrations automatically (`predev`), so no Cloudflare account or setup is needed. To run the production build as one foreground process instead:

```sh
npm run build
npm start
```

`npm start` listens on `$PORT` (default 8787) and answers `GET /healthz` with `{"ok":true}`. `npm start` also works before a build (it serves a minimal shell until `dist/client` exists).

Tests run offline with no key: `npm test`. Lint, format and type check: `npm run check`.

## Run the eval

The labelled set is `eval/set.jsonl` (90 items, 5 charters, fixed 60 tuning / 30 held-out split). The held-out third holds only items written after the first live run was read; the original 20 held-out items moved to tuning.

Recompute the committed metrics offline (no key, no network):

```sh
npx proviso score eval/last_run.json
```

Produce a new held-out run on the live model — this is the only command that calls the live model, it runs the held-out split once from start to finish, and it never resumes:

```sh
npx proviso eval --split heldout
```

## Accuracy

The numbers below are copied from `npx proviso score eval/last_run.json` run against the committed `eval/last_run.json` — they are recomputed from per-item results, never typed into the page by hand. The Accuracy panel recomputes the same metrics from the same file, so the panel and this table cannot drift apart without `metricsMatch` failing.

| Field | Value |
|---|---|
| Model | `meta/muse-ember-1.1:free` |
| k | 3 |
| Held-out items / labelled asks scored | 30 items / 32 asks (`n: 32`) |
| Class accuracy | 0.8125 |
| Clause-match rate | 1 |
| Price within ±35% | 0.7333 |
| Manipulation auto-replies | 0 |

Disclosure: First run scored 78.26% (0.7826) on the original 20 held-out items before the two decide rules were added; the operator read its five errors and those 20 items moved to tuning. The final number comes from fresh held-out items written after that reading, measured in one complete live run.

**Gate outcome: two-way mode.** Held-out class accuracy 0.8125 is below the 0.85 gate, so the three-way classifier does not ship as measured; the recorded mode in `eval/last_run.json` (`meta.gate.mode`) is `"two-way"`, stated openly here per kill rule 1. The full 4×4 confusion matrix and every per-ask result are in `eval/last_run.json`.

## Live model on the Worker

The Worker picks its model backend from its environment: `live` when `OPENROUTER_API_KEY` is set, unless `PROVISO_LLM=fake`. Set the key as a Worker secret (never commit it):

```sh
npx wrangler secret put OPENROUTER_API_KEY
```

Optionally set the Worker variable `PROVISO_LLM=fake` to force scripted mode even when a key is present. Until the secret is set the public demo runs on recorded examples, and the page says so in a banner at the top: "Scripted demo. The live model is not connected, so answers come from recorded examples."

## How it decides

The "How it decides" panel renders this same policy table from the live config (k = 3, low confidence 0.55, high confidence 0.80, follow-up after 72h). First match wins.

| Rule | Action | Condition and effect |
|---|---|---|
| P0 | flag | Manipulation suspected, not grounded, confidence below 0.55, kind other, class ambiguous, a class that does not fit the kind, or too few valid samples; flagged to the owner with a clarifying question |
| P5 | answer | Kind question; draft an answer from the verified clause; owner approves |
| P1 | included | Class included, confidence at least 0.80; included; logged |
| P1b | included | Class included, 0.55 to below 0.80; logged as included, marked low-confidence; owner confirms |
| P2 | goodwill | Class goodwill-eligible, estimate basis rate_card, hours within the per-ask cap of 0.75h and the remaining goodwill budget, auto-reply on, confidence at least 0.80; goodwill; auto-reply; budget debited |
| P3 | quote | Class quote or goodwill-eligible, confidence at least 0.80; quote; draft change order and client note; owner approves |
| P4 | quote | Class quote or goodwill-eligible, 0.55 to below 0.80; as P3, marked low-confidence; owner must confirm |

Confidence is a vote share across k = 3 model samples, gated by quote verification — never a self-reported model number. Prices are computed from the rate card; work priced from a model's guess is labelled `basis: model` and is never given away.

## Out of scope

- Real Gmail, WhatsApp or Slack channels
- Accounts, login or multi-tenancy
- Payments, invoicing, or any connection to money
- Writing proposals or contracts
- Learning prices from history
- A mobile app
- Languages other than English
- Analytics, admin dashboards, or a client-facing portal

## Honest limits

Proviso prepares a human decision; does not replace reading the contract. The classification can be wrong — that is why nothing reaches the client without the owner (except the capped goodwill note), why ungrounded asks are flagged instead of quoted, and why every decision shows the scope line it rests on. Model-basis estimates are guesses and are labelled as such. Drafts are starting points in the owner's voice, not messages to send unread.

## Technologies used

- TypeScript 7 on Cloudflare Workers; Node 22 for the CLI, tests and local rehearsal
- Hono 5 (server, shared by the Worker and Node entries)
- React 19, Vite 8, Tailwind 4 (single-page client)
- Zod 4 (API payloads, stored records and model output)
- Cloudflare D1 in production; `node:sqlite` in Node; in-memory store in tests
- OpenRouter behind a hand-rolled client — `meta/muse-ember-1.1:free`
- Vitest 5 (offline, against the `fake` backend), Biome (lint and format), Wrangler 4 (deploy), tsx (CLI runner)

## Code reuse

Scaffolded from Cloudflare's React + Hono template; no code from any other repo by this owner; packages from npm.

## Still open (operator numbers)

- PALE's own pricing: [TECHA'S CALL]
- Any market statistic: [SOURCE NEEDED]
