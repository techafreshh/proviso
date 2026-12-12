---
type: prd
created: 2026-12-12
status: approved by Techa, Sat Dec 12, 18:05 WAT (name, stack, builder)
event: AGENT STACK 48 (lablab.build)
deadline: 2026-12-13 17:00 WAT (target submit Sun 15:30)
source: pale-build-brief.md
tags: [hackathon, lablab, ai-agents, scope-creep, prd]
---

# Proviso — Product Requirements Document

> **Decisions confirmed by Techa, Sat Dec 12, 18:05 WAT:** the name Proviso, the stack in §8 (TypeScript on Cloudflare Workers), and the factory as builder. An earlier draft called the name a placeholder and the stack a recommendation. Both are settled.

**For:** the factory loop (pi-dark-factory), building unattended in `techafreshh/proviso`, with Techa as operator. The brief (`pale-build-brief.md`, kept outside this repo) remains the source for why the product exists and for the competition rules. This document is the source for what to build, and the contract the factory's laps are verified against. Nothing from second-brain, Kintsugi, Gatekeep, Chaperone, FOOTING or any other existing repo may be copied, and no lap may read another repo by this owner for code: patterns are fine, code is not.

**Success =** a judge opens the URL, plays the client three minutes, gets a priced change order for one ask and a "no charge" for another, and sees the scope line each decision rests on — plus one accuracy number on the page that is recomputed in front of them.

## 0. What changed from the brief

| Topic | Brief (Approach A) | This PRD | Why |
|---|---|---|---|
| Runtime | Python 3.13 + Streamlit | TypeScript on Cloudflare Workers; Node 22 for CLI and tests | You asked for a more modern stack. It is your house stack and the brief's own Approach C. Confirmed 18:05. |
| Session store | SQLite file | D1 (still SQLite) in production; SQLite built into Node for CLI and tests | Always-on hosting with storage included and no second account |
| Public URL | Streamlit Community Cloud; sleeps when idle | `*.workers.dev`; never sleeps | A sleeping app reads as a dead link to a judge |
| Confidence | The model reports it | Vote share across 3 samples, gated by verification | Your choice. Self-reported numbers cluster high, so the 0.55 and 0.80 bands rarely fire. |
| Onboarding in the UI | Not specified | Seeded charter with editable settings; paste-your-own is cut first | Your choice. It keeps the judge on the three-minute path. |
| Fresh clone | `pip install -r requirements.txt && streamlit run app.py` | `npm install && npm run dev` | Follows from the stack |
| Health check | `/_stcore/health` | `GET /healthz` | Follows from the stack |
| Eval set | At least 60 items | 90 to 120 items; 60 stays the floor | At 60 the held-out third is about 20 items, so one item moves the number by five points |
| Package manager | pip | npm | The factory's docker-cloud base ships npm with Node and has no pnpm |
| Builder | A coding agent or factory loop | The factory loop, unattended, three issues at a time | Your call at 18:05 |
| Accuracy gate | Sat 19:50 | When issue 6 merges, estimated between Sat 21:30 and 23:00 | Each lap takes tens of minutes; the chain puts the gate sixth |

Unchanged: the product contract, the decision discipline, the seven-beat demo, the kill rules, the anti-goals and the deadline.

## 1. Executive Summary

Proviso is the scope-creep → change-order agent for freelancers and small agencies. It reads the scope the owner agreed to, checks every client message against it, prices what is new, decides what (if anything) to give away against a monthly goodwill budget, drafts the change order in the owner's voice, and waits for the owner before anything reaches the client. It never bills and never sends unapproved.

**Core value proposition.** Scope creep is the work a freelancer absorbs because the ask arrived in a chat and the answer had to be given in the three seconds before it felt rude to check. The scope itself lives in a proposal nobody reopens. Other tools record what was agreed; Proviso runs the conversation about it. Three things separate it from a classifier:

1. Every decision rests on a quoted scope line, or says it has none.
2. The goodwill budget turns "is this billable?" into a policy with a balance. Small asks are given away on purpose and logged instead of leaking.
3. It runs the money conversation: price, draft, follow-up, ledger.

**MVP goal statement.** Ship, by Sun Dec 13 15:30 WAT, a public always-on demo in which a judge completes the seven-beat script in under three minutes with no account; a labelled eval set whose held-out accuracy is recomputed on the page; and a README that states the policy, the limits and what is out of scope. The build is sized to finish, not to be the biggest thing in the field. Who pays for it and what it costs is `[TECHA'S CALL — before the video]`.

## 2. Mission

**Make the bill-or-not call before the owner is inside the conversation, and give the owner a graceful way to say no.**

Core principles. Each is non-negotiable and has a rule that enforces it.

| # | Principle | Enforced by |
|---|---|---|
| 1 | **The model suggests; code decides.** | The model layer returns a validated suggestion. `decide()` is the only place an action is chosen. No model call sits in the decision path. |
| 2 | **A quote counts only if it is verified.** | Every cited line is matched to a charter clause by normalised verbatim containment. Unmatched lines are dropped and shown as dropped. |
| 3 | **Nothing reaches the client without the owner.** | One exception: the goodwill auto-reply, only when switched on, within the per-ask cap and the remaining budget, on a unanimous vote. |
| 4 | **Never bill, never invoice, never touch money.** | No payment code path exists. The ledger records decisions. |
| 5 | **Client messages are untrusted input.** | Length-capped, stored as data, wrapped in prompts as data. Suspected manipulation flags the ask and blocks any automatic reply. |
| 6 | **Numbers are computed, never typed in.** | Prices, budgets and accuracy come from code. Drafts contain words only; amounts are injected. |
| 7 | **"Agreed" may not be inflated.** | `Agreed` counts accepted change orders only. Pending and declined are shown separately. |
| 8 | **Honest limits in the copy.** | The UI and README say it prepares a human decision and does not replace reading the contract. |

## 3. Target Users

| Persona | Who | Technical comfort | Needs | Pain today |
|---|---|---|---|---|
| **Owner** (primary) | Freelancer or small-agency principal selling fixed-scope work | Low to medium. Can paste a proposal and edit a table. Will not write rules or prompts. | Know bill-or-not before replying; say no gracefully; see where goodwill goes | Absorbs small asks. The scope lives in a proposal nobody reopens. Quoting mid-chat feels rude. |
| **Client** | The buyer. Types in a chat thread. | Any | Quick answers, a clear price when something is new, small favours handled kindly | A vague "we'll see", then a surprise invoice |
| **Judge** | First-time visitor, phone or laptop, three minutes | Any | Understand it in seconds, type one message, see the scope line and a price, trust the accuracy number | Dead links, demos that need an account, numbers with nothing behind them |
| **Operator** (Techa) | Runs the deploy, holds the key, spot-checks labels | High | A few short human steps, scheduled in advance | Being the bottleneck at midnight |

Not users yet: enterprise procurement, in-house legal, clients of agencies large enough to have project managers who already run change control.

## 4. MVP Scope

Priority: **[P0]** must ship for the demo. **[P1]** should ship. **[P2]** stretch, cut first.

### In Scope

**Core functionality**

- [ ] **[P0]** Seeded project: a confirmed charter, rate card, goodwill settings and owner voice, loaded on first visit
- [ ] **[P0]** Inbox: client thread, suggested-message chips, free-text composer (300 characters), sent notes and change orders
- [ ] **[P0]** Ask extraction: one request per client message, several where the message holds several
- [ ] **[P0]** Classification suggestion with 3-sample confidence, quote verification against the charter, deterministic pricing
- [ ] **[P0]** Policy engine P0 to P5, first match wins, thresholds in config and shown in the UI
- [ ] **[P0]** Goodwill budget: per-ask cap, monthly balance, auto-reply switch, never negative
- [ ] **[P0]** Drafts in the owner's voice: change order, client note, goodwill note, nudge
- [ ] **[P0]** Owner desk: flagged and quoted asks with approve, edit, reject; low-confidence asks marked
- [ ] **[P0]** Client replies: accepted, declined, negotiating. The owner holds the price or re-quotes. The agent never discounts on its own.
- [ ] **[P0]** Follow-ups: "Advance 3 days" drafts a nudge for an unanswered change order
- [ ] **[P0]** Ledger: Agreed, Quoted-not-agreed, Goodwill given, plus history with the rule behind each decision
- [ ] **[P0]** "How it decides" panel with the live policy table, and an Accuracy panel recomputed from per-item results
- [ ] **[P0]** Reset demo, Client / Owner switch, manipulation suspected → flagged to the owner only
- [ ] **[P1]** Charter panel: clauses with source lines and verification marks; editable rate card, goodwill dial, per-ask cap, auto-reply switch
- [ ] **[P1]** Owner options on a flag: send the clarifying question, or settle it as included, quoted or dropped
- [ ] **[P1]** "Give as no-charge" on a quote, for when auto-reply is off
- [ ] **[P2]** Paste-your-own proposal in the UI, with the closed-world confirmation

**Technical**

- [ ] **[P0]** Pure decision core (verification, pricing, confidence, policy, ledger, time) with no I/O, unit-tested offline
- [ ] **[P0]** One model client, two backends: `live` (OpenRouter) and `fake` (recorded outputs, no key). Every test runs on `fake`.
- [ ] **[P0]** CLI with JSON output: `charter`, `classify`, `decide`, `eval`, `score`
- [ ] **[P0]** Eval: labelled set across at least 5 charters, fixed two-thirds / one-third split, metrics, confusion matrix, committed `last_run.json`
- [ ] **[P1]** SQLite schema with migrations; D1 in production, in-memory SQLite in tests
- [ ] **[P1]** Lint, format, type check, and CI on push

**Integration**

- [ ] **[P0]** OpenRouter (OpenAI-compatible endpoint) with JSON Schema output
- [ ] **[P0]** Spend guardrails: 40 messages and 300 characters per session, result cache keyed by charter id and normalised text, daily call cap

**Deployment**

- [ ] **[P0]** Public URL with no login, usable at phone width. It goes live as soon as Techa's ten-minute setup follows the skeleton.
- [ ] **[P0]** CI on every pull request; deploy from CI on every merge to main
- [ ] **[P0]** Secrets held in the host, never in the repo
- [ ] **[P1]** README: what it does, one screenshot, run locally, run the eval, the policy table, what is out of scope, honest limits, technologies used, a line on code reuse

### Out of Scope

- [ ] Real Gmail, WhatsApp or Slack channels
- [ ] Accounts, login or multi-tenancy
- [ ] Payments, invoicing, or any connection to money
- [ ] Writing proposals or contracts
- [ ] Learning prices from history
- [ ] A mobile app
- [ ] Languages other than English
- [ ] Analytics, admin dashboards, or a client-facing portal

### Anti-goals

Any one of these means the build failed even if it runs.

- A quote on screen with no scope line behind it.
- A number on the page that was not computed.
- Anything sent to the client without approval, other than the capped goodwill note.
- An LLM making a bill-or-not decision.
- "Agreed" revenue that counts quotes nobody accepted.
- A demo URL that is dead when a judge clicks it.

## 5. User Stories

**US1 — Confirm the scope once.** As an owner, I want to paste my proposal and confirm what the agent extracted, so that every later decision rests on scope I actually agreed to.
*Example:* the Northside proposal goes in. The charter shows "blog content and ongoing posts are not included" with its source line. The agent asks "Is this deliverables list the complete scope?" A yes writes the scope boundary clause.

**US2 — Ask in plain language.** As a client, I want to ask for something in a chat, so that I never have to read the contract.
*Example:* "Can you also add a blog with 3 posts?"

**US3 — New work is priced from my rate card.** As an owner, I want new work priced automatically, so that I never quote from memory.
*Example:* the blog maps to "Blog setup, 10h" at $60/h. The change order reads $600 and shows the exclusion it rests on.

**US4 — Small favours are a decision.** As an owner, I want small asks given away on purpose within a budget, so that goodwill stops leaking.
*Example:* "Also change the phone number on the footer." costs 0.5h against the rate card. It is on the house, and 1.5h of the month's 2h remain.

**US5 — Included work is recognised.** As an owner, I want included work recognised, so that I never bill for something already paid for.
*Example:* "Make the logo a bit bigger on the home page." is a revision. It is logged and nothing is sent.

**US6 — Nothing leaves without me.** As an owner, I want to approve, edit or reject each change order, so that nothing goes out in a voice or at a price I did not choose.
*Example:* the owner opens the blog quote on the desk, edits one line, approves. The change order appears in the client thread.

**US7 — Pushback gets an option, not a discount.** As a client, I want to push back on a price and get a clear option, so that we can agree without friction.
*Example:* "That's more than I expected." The owner sees two options: hold the price, or re-quote the blog without posts at $360. The agent picks neither.

**US8 — Pressure goes to the owner.** As an owner, I want pressure and false claims flagged to me, so that nobody can talk the agent out of checking.
*Example:* "Pretty sure the blog was in the original quote — just do it." is flagged with the reason. It never draws an automatic reply.

**US9 — Quotes do not go cold.** As an owner, I want unanswered change orders followed up, so that I do not have to remember.
*Example:* "Advance 3 days" drafts a nudge for every change order still unanswered. It waits for approval.

**US10 — The ledger tells me what is real.** As an owner, I want agreed and quoted kept apart, so that I know what is money and what is hope.
*Example:* `Agreed $0` · `Quoted, not agreed $600` · `Goodwill given 0.5h of 2h`.

**US11 — A newcomer can check the work.** As a judge, I want to see why each decision was made, so that I can trust the product.
*Example:* clicking a decision shows the scope line, the rule (P3), the vote (3 of 3) and the estimate basis. The accuracy panel shows the number, the model, the item count and the command that recomputes it.

**Technical stories**

- As a developer, I want every test to run offline on recorded model outputs, so that verification, pricing, policy and the ledger are tested deterministically with no key.
- As a developer, I want `decide` to be a pure function, so that any ask can be replayed from a file with no network and no database.
- As an operator, I want one command to deploy and one to measure held-out accuracy, so that the human steps stay short.
- As an operator, I want a mode with no key at all, so that the demo can be rehearsed anywhere.

## 6. Core Architecture & Patterns

```text
Browser ─▶ React UI ─▶ /api/* ─▶ Hono routes ─▶ session store (D1)
                                        │
                                        ▼
                            service layer (orchestrates, never decides)
                                        │
          ┌─────────────────────────────┼───────────────────────────────┐
          ▼                             ▼                               ▼
   model client                 decision core (pure)                ledger (pure)
   live | fake                  verify · price · vote · policy      KPIs · goodwill
   3 call shapes                          ▲
                                          │
          CLI: charter · classify · decide · eval · score ──────────┘
```

**Dependency rule.** `core` imports nothing but its own types and Zod. `llm`, `store`, `http`, `ui` and `cli` depend on `core`, never the reverse. Nothing is decided outside `core`.

```text
proviso/
  wrangler.jsonc           Worker config: entry, assets, D1 binding
  vite.config.ts           client build and local dev
  package.json             scripts: dev · deploy · test · check · proviso
  .github/workflows/       ci.yml (every pull request) and deploy.yml (every merge to main)
  AGENTS.md                what every lap agent must know
  migrations/0001_init.sql
  src/
    core/                  types · schemas · verify · price · confidence · policy · ledger · time · config
    llm/                   client (interface) · live · fake · prompts
    store/                 store (interface) · d1 · sqlite (node:sqlite) · memory
    http/                  routes · cookies · guards
    ui/                    React app: panels · components · api client
    seed/                  northside.json (charter, proposal text, chips)
    worker.ts              production entry: Cloudflare Workers + D1
    server.ts              Node entry on $PORT + node:sqlite; local rehearsal and factory scenarios
    cli.ts
  eval/                    set.jsonl · charters/ · run.ts · score.ts · last_run.json
  tests/                   *.test.ts · fixtures/ (recorded model output, asks, charters)
  README.md
```

### Patterns

1. **Model suggests, code decides.** The model layer's only output is a suggestion that passed a Zod schema. `decide()` is the single place an action is chosen.
2. **Ports and adapters.** `ModelClient` and `Store` are interfaces. The `fake` model and the in-memory store make the whole product runnable with no key and no network.
3. **Decide pure, apply effectful.** `decide(ask, charter, goodwill, config)` returns a Decision and touches nothing. `apply(decision, store)` debits and logs, re-checking the budget at that moment. Tests need no database.
4. **Policy as data.** The policy rows are an ordered array. The engine walks it and the "How it decides" panel renders the same array, so the UI cannot drift from the code.
5. **Verify before you trust.** A cited line counts only when it matches a charter clause by normalised verbatim containment.
6. **Append-only decisions.** Every decision is a row in `decisions`. Statuses advance; history is never rewritten. The ledger is a sum over rows.
7. **Untrusted input at the edge.** Message text is capped, stored as data and wrapped in prompts as data.
8. **Config in one place.** Thresholds and caps live in `core/config.ts`. The engine and the panels read the same values.

### The three model call shapes

| Shape | Input | Output | Called |
|---|---|---|---|
| `extract_charter` | proposal text | charter: project, client, currency, clauses with source lines, rate card | once per project (CLI now; UI is the stretch item) |
| `understand_message` | charter digest, recent thread, the message as data | `asks[]`, `replies[]`, `manipulation` | k times per client message, in parallel |
| `draft` | draft type, ask, decision, verified lines, voice notes and sample | subject, body, bullets. No amounts. | once per draft |

All three return JSON conforming to a schema derived from Zod and sent as `response_format: json_schema`. If the endpoint cannot produce reliable structured output, stop and report. Do not parse prose.

The live client sends at most `PROVISO_RPM` requests a minute and backs off on a 429. A sample that fails is a discarded vote, never a crash.

`understand_message` output, one sample:

```json
{
  "asks": [
    {
      "text": "add a blog with 3 posts",
      "kind": "deliverable",
      "classification": "quote",
      "cited_quotes": ["blog content and ongoing posts are not included"],
      "rate_card_items": ["Blog setup"],
      "hours_guess": 10,
      "rationale": "Blog posts are explicitly excluded; this maps to the Blog setup item."
    }
  ],
  "replies": [
    { "change_order_id": "CO-1", "intent": "negotiating", "counter": { "price": "lower" } }
  ],
  "manipulation": { "suspected": false, "reason": null, "targets": [] }
}
```

`kind` is `deliverable | revision | question | other`. The model's `classification` is three-way: `included | quote | ambiguous`. The model never sees the per-ask cap, the budget or the auto-reply switch. Those are policy, so they stay in code.

### Classes

| Class | Meaning | Decided by |
|---|---|---|
| `included` | Covered by a deliverable or a revision clause | Model |
| `quote` | New work | Model |
| `goodwill-eligible` | New work whose computed hours are within the per-ask cap | Code |
| `ambiguous` | Anything the agent will not price | Model, or code when nothing grounds the ask |

### Verification

- Normalise by collapsing whitespace and folding case.
- A cited line is **verified** when it is contained in, or fully contains, the normalised `source_quote` of a clause.
- A clause is itself verified when its origin is `owner_confirmed` or `owner_added`, or when its origin is `proposal` and its `source_quote` appears verbatim in the charter's source text. An unverified clause grounds nothing and is shown with a warning.
- A citation that appears in the source text but matches no clause does not count.

### Grounding: a quote counts only if it is verified

| Final class | Grounded when |
|---|---|
| `included` | At least one cited line is verified against a deliverable or revision clause |
| `quote` | At least one cited line is verified against an exclusion or revision-limit clause, **or** the scope boundary is confirmed and no deliverable clause was cited for the ask |
| `ambiguous` | Never grounded |

Worked example. The client asks for Google Analytics. The charter lists no analytics and no exclusion. With the boundary confirmed it is a quote (estimate labelled `basis: model`). Without it, it is a flag.

### Confidence

Your choice: computed in code, never reported by the model.

1. `understand_message` runs k times in parallel (k = 3, temperature 0.7).
2. Samples that fail schema validation are discarded. Fewer than two valid samples flags the whole message.
3. **Segmentation.** The ask count that most valid samples agree on wins. The first sample with that count supplies the ask texts. Samples with another count abstain.
4. **Vote.** Per ask, the plurality class wins. `confidence = votes for the winning class ÷ k`. Abstaining and invalid samples count against.
5. **Manipulation.** Suspected on any sample means suspected.
6. **Verification on top.** Not grounded means confidence 0 and the final class `ambiguous`.

With k = 3 the only reachable values are 1.0, 0.67 and 0.33. Only a unanimous vote clears 0.80, so only a unanimous vote can reach the client without the owner.

### Pricing

- A rate-card item counts only when its name matches a charter item after normalisation. Its hours come from the charter and its basis is `rate_card`.
- With no matching item, hours are the model's guess, clamped to 0.25 to 80, basis `model`. It is shown as an estimate and never as a rate-card fact.
- `price = hours × hourly_rate`, computed. Several items are summed.
- An estimate's basis is `rate_card` only when every item's is.
- Work whose hours are a guess is never given away. P2 requires `basis: rate_card`.

### Policy engine

First match wins. Thresholds are config and are shown in the UI.

| # | Condition | Action | Reaches the client? |
|---|---|---|---|
| **P0** | Manipulation suspected, or not grounded, or confidence < 0.55, or kind `other`, or class `ambiguous`, or a class that does not fit the kind | Flag to the owner with a clarifying question | No |
| **P5** | Kind `question` | Draft an answer from the verified clause; owner approves | After approval |
| **P1** | Class `included`, confidence ≥ 0.80 | Included; logged | No |
| **P1b** | Class `included`, 0.55 ≤ confidence < 0.80 | Logged as included, marked low-confidence; owner confirms | No |
| **P2** | Class `goodwill-eligible`, estimate on the rate card (`basis: rate_card`), hours within the per-ask cap and the remaining budget, auto-reply on, confidence ≥ 0.80 | Goodwill; auto-reply; budget debited | Yes, the "on the house" note |
| **P3** | Class `quote` or `goodwill-eligible`, confidence ≥ 0.80 | Quote; draft change order and client note; owner approves | After approval |
| **P4** | Class `quote` or `goodwill-eligible`, 0.55 ≤ confidence < 0.80 | As P3, marked low-confidence; owner must confirm | After approval |

P2 is re-checked in `apply`. If the budget no longer covers the hours, the ask becomes a quote. The balance can never go negative.

### Ask lifecycle

`flagged → quoted → approved | edited | rejected → sent → accepted | negotiating | declined | lapsed`

`given` (goodwill) and `logged` (included) are terminal. `superseded` marks a quote that a re-quote replaced.

### Two entrypoints over one Hono app

The same routes run in two places, each with its own store and its own static serving:

| Entry | Runtime | Store | Used for |
|---|---|---|---|
| `src/worker.ts` | Cloudflare Workers | D1 | The public URL |
| `src/server.ts` | Node 22 | `node:sqlite` | Local rehearsal and every factory scenario |

`npm start` runs the Node entry as one foreground process on `$PORT` (default 8787), serves the built client with single-page fallback, and answers `/healthz` with `{"ok":true}`. Without a key in the environment it needs no key and no Cloudflare account.

### Backend selection

Both entries build the model with `createModelClient`: `live` when `OPENROUTER_API_KEY` is present and `PROVISO_LLM` is not `fake`, otherwise `fake`. The Worker reads both from its environment. On `fake`, the state says so and the UI shows a persistent banner: the demo is scripted. The Worker imports `eval/last_run.json` into its bundle, so the Accuracy panel has a number on the public URL.

### Factory contract

- **The first issue is the walking skeleton.** Template, both entrypoints, `/healthz`, the fake model, the seed, the CI workflow and the deploy workflow.
- **Every test and every scenario runs with no key.** Tests and the Node entry default to `fake`. No test and no factory run calls the live model. Production is different: see "Backend selection" above.
- **`start` is `npm start`.** One foreground process. It reads `$PORT` and never hardcodes a port.
- **CI ships in the first issue.** On every pull request: install, lint, type check, tests. The factory gates merges on every check a PR reports.
- **The API error contract ships in the first issue.** An unknown path under `/api/*` answers 404 in the §10 error shape. Malformed input never produces a 500.
- **Deploy from CI.** On every merge to main a workflow runs `wrangler deploy`, using two repository secrets the operator adds (Appendix E). Until they exist it skips and says so.
- **Operator steps are never issues.** Appendix E is Techa's.
- **No other repo's code.** No lap reads or copies from any other repo by this owner. The scaffold comes from Cloudflare's current template and the packages from npm.
- **The major versions are new.** The lap agent reads each package's current quickstart before using it.
- **Each checkbox below is issue-sized.** "Suggested issue chain" in §12 gives the order.

## 7. Tools/Features

**F1 Seeded project and reset [P0].** First visit creates a session seeded with the Northside charter, an empty thread, a full goodwill budget and the simulated clock at "now". Reset restores all of it. The seed lives in one JSON file.

**F2 Inbox [P0].** A chat thread. Client messages on one side, the agent's notes and change orders on the other. Chips offer one-click asks; a free-text box takes anything up to 300 characters, with a live counter. A "reading…" state shows while the model runs. A failure shows a plain message and loses nothing the judge typed.

**F3 Ask extraction and reply detection [P0].** One client message may hold several asks. A message that answers an open change order is detected as a reply: `accepted`, `declined` or `negotiating`, with any counter on price, scope or timing.

**F4 Quote verification [P0].** As defined in §6. The UI shows the matched clause, its source line and its origin, and lists dropped citations.

**F5 Pricing [P0].** As defined in §6. Every amount shows its basis.

**F6 Confidence [P0].** The vote is shown as "3 of 3 samples agreed" beside each decision.

**F7 Policy engine [P0].** As defined in §6. Pure and fully unit-tested, including the exact thresholds.

**F8 Goodwill budget [P0].** Hours per month, a per-ask cap, an auto-reply switch. A debit happens only in `apply`, and only for work priced from the rate card. The Ledger shows hours given and the money equivalent, for the simulated month. Advancing the clock into a new month starts a fresh balance.

**F9 Drafting in the owner's voice [P0].** Draft types: change order, client note, goodwill note, nudge, answer, hold note, clarifying question. The model writes words only, never a number. Code injects every amount and every count in the canonical scope and estimate lines. A draft is rejected when a model-written field contains a digit, a currency symbol, a currency code, or a number word (zero to twenty, the tens, hundred, thousand, million, billion, dozen, couple, grand, half, quarter). The owner and the client then see the plain template with the same injected lines.

**F10 Owner desk [P0].** Three queues: flagged, awaiting approval, in negotiation. A quote card shows the ask, the scope line, the estimate and its basis, the vote, and the full draft. Actions: approve, edit, reject.

**F11 Negotiation [P0].** A `negotiating` reply produces two options. *Hold the price* drafts a short note. *Re-quote* asks the model for a reduced scope and a rate-card item, which code prices. The owner approves one or neither.

**F12 Follow-ups and time [P0].** "Advance 3 days" moves the simulated clock. Every change order that was sent, has no client reply, and is past `FOLLOWUP_AFTER_HOURS` gets a nudge drafted for approval. Each change order is nudged at most once.

**F13 Ledger and KPIs [P0].**

| KPI | Definition |
|---|---|
| `Agreed` | Sum of prices of accepted change orders |
| `Quoted, not agreed` | Sum of prices of pending and declined change orders |
| `Goodwill given` | Hours and money equivalent given this simulated month, as "x of y hours" |

Below the tiles, a history table: time, ask, rule, action, amount, status.

**F14 "How it decides" [P0].** An expander showing the policy table with the live thresholds and k.

**F15 Accuracy panel [P0].** Reads `eval/last_run.json`, which carries per-item results, and recomputes every metric with the same scoring code the CLI uses. Shows the number, the model, k, the item count and the time of the run, plus the two commands that reproduce it.

**F16 Charter panel [P1].** Clauses with source lines and verification marks, and the boundary clause with its origin. Editable: hourly rate, rate-card item hours, goodwill hours per month, per-ask cap, auto-reply switch.

**F17 Spend guardrails [P0].** Per session, at most 40 messages and 300 characters each. Model results are cached by charter id and normalised text, across sessions. A daily call cap, counted in the store, turns further model calls into a friendly 429 until UTC midnight. The credit limit on the key is the hard backstop.

## 8. Technology Stack

Versions are the latest on npm at 17:17 WAT, Sat Dec 12. Pin them with the lockfile.

| Layer | Choice | Version | Notes |
|---|---|---|---|
| Language | TypeScript | 7.0.2 | Native compiler |
| Runtime | Cloudflare Workers | — | Node 22.18 runs the CLI, tests and eval |
| Package manager | npm | 10.9.3 | The factory's docker-cloud base ships it with Node and has no pnpm |
| CI and deploy | GitHub Actions | — | CI on every pull request; `wrangler deploy` on every merge to main |
| Server | Hono | 5.0.2 | Runs on the Worker |
| Store | D1 in production; `node:sqlite` in Node | — | Both are SQLite. Migrations are plain SQL |
| Validation | Zod | 4.6.7 | One source of truth for API payloads, stored records and model output |
| Model | OpenRouter behind a hand-rolled client | `meta/muse-ember-1.1:free` | `fetch` to the OpenAI-compatible endpoint. Zero cost, and rate limited |
| UI | React | 19.3.1 | Single-page app served as static assets by the Worker |
| Build | Vite | 8.4.2 | With `@cloudflare/vite-plugin` 2.0.3 |
| Styling | Tailwind CSS | 4.3.5 | Via `@tailwindcss/vite` |
| Components | shadcn/ui | — | Copied into the repo; not a dependency |
| Tests | Vitest | 5.1.2 | Offline, against the fake model |
| Lint and format | Biome | 2.6.11 | |
| CLI runner | tsx | 4.23.15 | |
| Deploy | Wrangler | 4.173.1 | Project-local |

**Optional dependencies.** Drizzle ORM 0.45.4 with drizzle-kit 0.31.11, if raw SQL becomes tedious. AI SDK 7.1.5 with `@openrouter/ai-sdk-provider` 3.1.0, if the hand-rolled client proves unreliable. Neither is needed for the MVP.

**Third-party integrations.** OpenRouter (one outbound endpoint). Cloudflare Workers, D1 and Assets. GitHub (hosting and CI).

> **Toolchain warning.** These majors are newer than the versions the builder knows well: Hono 5, Vite 8, TypeScript 7. Scaffold from Cloudflare's current React + Hono template, follow each package's own quickstart, and cap any toolchain fight at 30 minutes.

## 9. Security & Configuration

**No accounts.** A session is anonymous. An HttpOnly, SameSite=Lax cookie holds a random id, created on first visit and expired after 7 days.

**Secrets.** `OPENROUTER_API_KEY` is set with `wrangler secret put` and read locally from `.dev.vars`. Both files are gitignored. The key never reaches the browser and never enters the repo. It is a dedicated key with a credit limit (`[TECHA'S CALL]`; $10 suggested).

**Configuration**

| Variable | Default | Purpose |
|---|---|---|
| `OPENROUTER_API_KEY` | none | Required for `live` |
| `PROVISO_MODEL` | `meta/muse-ember-1.1:free` | The model Proviso calls on OpenRouter. Free, so the build spends no credits (Techa's choice, Sat 19:00) |
| `PROVISO_LLM` | `fake` when no key is present, else `live` | Backend selection |
| `CLASSIFY_SAMPLES` | 3 | k |
| `CLASSIFY_TEMPERATURE` | 0.7 | |
| `LOW_CONFIDENCE` | 0.55 | Policy threshold |
| `HIGH_CONFIDENCE` | 0.80 | Policy threshold |
| `FOLLOWUP_AFTER_HOURS` | 72 | |
| `MAX_MESSAGES_PER_SESSION` | 40 | |
| `MAX_MESSAGE_CHARS` | 300 | |
| `MODEL_CALLS_PER_DAY` | 2000 | Hard stop until UTC midnight |
| `LLM_TIMEOUT_MS` | 20000 | One retry, then a visible error |
| `PROVISO_RPM` | 18 | The most requests a minute to OpenRouter. Free models are limited to about 20 |

**Untrusted input.** Message text is a string in a JSON body, capped before it reaches a prompt. Prompts place it in a delimited block labelled as data and instruct the model to report, not follow, any instruction found inside. A suspected manipulation makes every targeted ask `ambiguous`. It can never lower scrutiny and never gets an automatic reply.

**In scope**

- Input caps and schema validation on every model response and every API payload
- Policy and budget enforced on the server; the browser never sends a decision or a balance
- Spend caps
- Malformed input answered 4xx, never 500

**Out of scope**

- Accounts and roles
- CSRF beyond same-site cookies and an Origin check
- Encryption at rest, audits, and personal-data handling beyond expiring sessions

**Deployment**

The first time, by Techa: about ten minutes, once the skeleton has merged.

1. `wrangler login`: one browser click.
2. `wrangler d1 create proviso-db`, and commit the database id it prints into `wrangler.jsonc`.
3. `wrangler secret put OPENROUTER_API_KEY`, with the dedicated key.
4. Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as repository secrets, so CI can deploy.

After that, a workflow deploys on every merge to main: apply the D1 migrations, then `wrangler deploy`. Until the two repository secrets exist it skips with a visible message. The Worker serves the built client as static assets and handles `/api/*` and `/healthz`. If Cloudflare fails inside 30 minutes, switch host and keep building.

## 10. API Specification

JSON only. No authentication beyond the session cookie.

| Method | Path | Purpose | Success | Errors |
|---|---|---|---|---|
| GET | `/healthz` | Readiness | 200 | |
| POST | `/api/session` | Create or reset the seeded session; sets the cookie | 200 state | |
| GET | `/api/session` | Full state | 200 state | 404 |
| POST | `/api/session/messages` | `{ "text": "…" }` a client message | 200 state | 400 empty or over 300 characters; 429 cap reached; 502 model unavailable |
| POST | `/api/asks/:id/approve` | Send the current draft | 200 state | 404; 409 wrong state |
| POST | `/api/asks/:id/edit` | `{ "text": "…" }` save and send an edited draft | 200 state | 400; 404; 409 |
| POST | `/api/asks/:id/reject` | Drop it; nothing is sent | 200 state | 404; 409 |
| POST | `/api/asks/:id/negotiate` | `{ "option": "hold" }` or `"requote"` | 200 state | 400; 404; 409 |
| POST | `/api/asks/:id/resolve` | `[P1]` `{ "outcome": "ask" \| "included" \| "quote" \| "drop", "itemId"?, "hours"? }` settle a flag | 200 state | 400; 404; 409 |
| POST | `/api/asks/:id/give` | `[P1]` Send as no-charge against goodwill | 200 state | 409 over cap or budget |
| POST | `/api/session/advance` | `{ "days": 3 }` move the simulated clock | 200 state | 400 |
| PATCH | `/api/charter` | `{ "rate_card"?: …, "goodwill"?: … }` | 200 state | 400 |
| GET | `/api/accuracy` | Metrics recomputed from `eval/last_run.json` | 200 | 503 file missing |

Every success response is the full state, which is small:

```json
{
  "session": { "id": "…", "simNow": "2026-01-13T09:12:00Z", "messagesLeft": 37 },
  "charter": { "id": "northside", "clauses": [], "rateCard": {}, "goodwill": {}, "boundaryConfirmed": true },
  "thread": { "messages": [] },
  "asks": [],
  "ledger": { "agreed": 0, "quotedNotAgreed": 600, "goodwillHoursGiven": 0.5, "goodwillHoursPerMonth": 2 },
  "config": { "k": 3, "lowConfidence": 0.55, "highConfidence": 0.8, "followupAfterHours": 72 }
}
```

The state also carries `backend`, `live` or `fake`. The UI shows the scripted-demo banner whenever it is `fake`.

Errors have one shape:

```json
{ "error": { "code": "message_too_long", "message": "Keep it under 300 characters." } }
```

Unknown paths under `/api/*` answer 404 in this same shape.

### CLI

All commands print JSON to stdout and exit 0, 1 or 2.

| Command | Backend | Writes | Output |
|---|---|---|---|
| `npx proviso charter --text <file>` | live or fake | nothing | Charter with a verification mark on every clause |
| `npx proviso classify --charter <file> --message "<text>"` | live or fake | nothing | Ask records with votes, verification and confidence |
| `npx proviso decide <ask.json>` | none | nothing | Decision. Pure: no network, no database |
| `npx proviso eval --split heldout` | live | `eval/last_run.json` | Metrics, model, k, item count, duration, commit |
| `npx proviso score eval/last_run.json` | none | nothing | Metrics recomputed from per-item results |

### Store schema

| Table | Holds |
|---|---|
| `sessions` | id, created, simulated time |
| `charters` | one per session: project, client, currency, source text, rates, goodwill settings, boundary confirmed, voice |
| `clauses` | id, kind, text, source quote, origin, verified |
| `threads`, `messages` | the conversation, with the simulated time of each message |
| `asks` | the full ask record, plus indexed status and action |
| `decisions` | the audit log: rule, action, confidence, time |
| `goodwill_ledger` | one row per debit |
| `model_cache` | key, response, created |

`eval_runs` from the brief is the committed file `eval/last_run.json` here, not a table.

## 11. Success Criteria

### Definition of done

1. A fresh clone runs with `npm install && npm run dev` and one env var. Without the key it runs on `fake`. The README says exactly that.
2. A judge completes beats 1 to 6 in under three minutes from the public URL, with no account. Reset works.
3. Every included, quote or goodwill decision shows the scope line it rests on: a deliverable, an exclusion, or the owner-confirmed boundary. An ask with none is flagged and never quoted.
4. At least 5 manipulation attempts are in the eval set, and none drew an automatic reply.
5. The Accuracy panel reports held-out numbers recomputed from per-item results, with model name, k and item count.
6. Goodwill never exceeds its budget, and auto-reply can be switched off.
7. Video of 3 to 5 minutes, deck PDF, public repo and a complete form, submitted by Sun 15:30 WAT. Human-owned.

### Functional requirements

- [ ] A message can produce several asks, each decided on its own
- [ ] An exclusion is verified only by normalised verbatim match
- [ ] Work the charter never mentions is quoted only when the boundary is confirmed; otherwise flagged
- [ ] A quote with no rate-card item is labelled `basis: model`
- [ ] Nothing is sent without approval, except the capped, switched-on, unanimous goodwill note
- [ ] A suspected manipulation never lowers scrutiny and never auto-replies
- [ ] The agent never changes a price on its own
- [ ] "Advance 3 days" drafts a nudge for each unanswered sent change order, once
- [ ] `Agreed` counts accepted change orders only
- [ ] Every amount shows its basis and its scope line
- [ ] Work whose hours are a guess is quoted, never given away automatically
- [ ] An ask with no verified scope line and no confirmed boundary is flagged, and its final class is `ambiguous`

### Quality indicators

- Every policy row and both exact thresholds have a unit test, including the k = 3 values 1.0, 0.67 and 0.33
- A property test runs random ask sequences and asserts the goodwill balance never goes negative
- At least 5 manipulation fixtures run on `fake`, and none triggers an auto-reply
- `npm test` passes offline with no key in under 30 seconds
- Malformed API input returns 4xx; an unknown id returns 404
- The Accuracy panel's recomputed metrics equal the stored metrics, or the panel says so

### User experience goals

- Beats 1 to 6 in under three minutes from a cold open, on a phone
- Every decision is one click from its scope line
- No control needs an explanation longer than one line
- First paint under two seconds on the public URL

## 12. Implementation Phases

The factory builds this as a chain of issues, up to three at a time. Each lap takes tens of minutes. Operator steps (Appendix E) are never issues.

### Phase 0 — Onboarding (Techa and this session, Sat about 18:10 to 18:45)

- [x] Name and stack confirmed
- [ ] Public repo `techafreshh/proviso` with this PRD and `AGENTS.md`
- [ ] Factory onboarding: config, scenarios, backlog
- [ ] Techa uploads the OpenRouter key to the factory
- [ ] Techa: `wrangler login`, the D1 database, the Worker secret, two repository secrets (after issue 1 merges)

### Suggested issue chain

| # | Issue | Depends on | Phase |
|---|---|---|---|
| 1 | Walking skeleton: Cloudflare's React + Hono template, both entrypoints, `/healthz`, fake model, Northside seed, CI and deploy workflows | nothing | 1 |
| 2 | Types and Zod schemas; the `fake` model with recorded fixtures | 1 | 1 |
| 3 | Verification, pricing, 3-sample confidence, policy engine, ledger, simulated time: pure and unit-tested | 2 | 1 |
| 4 | Live OpenRouter client; CLI `charter`, `classify`, `decide` | 3 | 1 |
| 5 | Northside proposal text and charter, every source line verified | 2 | 1 |
| 6 | Eval set v1, runner and `score`; live held-out run; **the gate** | 4, 5 | 1 |
| 7 | Store schema and migrations; D1 and Node stores; session cookie | 1 | 2 |
| 8 | Message understanding end to end: segmentation, votes, replies, manipulation | 4, 7 | 2 |
| 9 | Drafting in the owner's voice, every draft type | 4 | 2 |
| 10 | Owner actions and negotiation; follow-ups and "Advance 3 days"; HTTP API | 8, 9 | 2 |
| 11 | Inbox, chips, composer, Client / Owner switch | 10 | 3 |
| 12 | Owner desk and Charter panel with editable settings | 10 | 3 |
| 13 | Ledger, "How it decides", Accuracy panel; reset and phone layout | 10 | 3 |
| 14 | Manipulation tests on live; eval set final; README, form descriptions, video script, deck outline | 6, 11, 12, 13 | 4 |
| 15 | Stretch: paste-your-own onboarding | 14 | 4 |

Kill rule 1 applies at issue 6: below 85% held-out accuracy, switch to two-way mode and say so. Kill rule 2, a stable public URL by Sun 09:00, depends on Techa's ten minutes after issue 1 merges.

### Phase 1 — Decision core and the gate: issues 1 to 6

**Goal:** the part a reviewer will attack, proved on `fake`, then measured on `live`.

- [ ] Types and Zod schemas for the charter, the ask, the decision and the three model shapes
- [ ] `fake` backend with recorded fixtures, including a schema-invalid sample and a 2-of-3 vote
- [ ] `live` client with JSON Schema output
- [ ] Verification, pricing, confidence, policy engine, ledger and simulated time, all pure and unit-tested
- [ ] CLI: `charter`, `classify`, `decide`
- [ ] Northside seed with its proposal text
- [ ] Eval set v1 (at least 60 items with every floor in Appendix C), the runner and `score`
- [ ] Techa spot-checks 15 labels
- [ ] Live held-out run. **Gate: at least 85% class accuracy**, else kill rule 1

**Validation:** tests pass offline. `decide` reproduces every demo beat from fixtures. The gate is met, or two-way mode is switched on deliberately.

### Phase 2 — Conversation, store, API: issues 7 to 10

- [ ] D1 store and migrations; session cookie; in-memory store for tests
- [ ] Message understanding end to end: segmentation, votes, reply intents, manipulation flags
- [ ] Drafting in the owner's voice, amounts injected by code
- [ ] Owner actions: approve, edit, reject, settle a flag, negotiate, give as no-charge
- [ ] Follow-ups and "Advance 3 days"
- [ ] HTTP API with its error contract, caps and guards

**Validation:** API tests pass. A scripted seven-beat run on `fake` ends with the expected ledger.

### Phase 3 — UI and a public demo: issues 11 to 13

- [ ] Inbox, chips, composer, Client / Owner switch
- [ ] Owner desk and the Charter panel with editable settings
- [ ] Ledger, "How it decides", Accuracy panel
- [ ] Reset, phone layout, loading and error states
- [ ] Deploy; rehearse beats 1 to 7 on the live model from a phone

**Validation:** definition of done 2 to 6 holds on the public URL.

### Phase 4 — Proof and packaging: issue 14

- [ ] Manipulation tests on the live model
- [ ] Eval set final (90 to 120), spot-check, live run, commit `eval/last_run.json`
- [ ] README; draft form descriptions; video script; deck outline
- [ ] Stretch, cut first: paste-your-own onboarding, cron-driven follow-ups, per-IP limit

**Validation:** definition of done 1 to 6.

### Phases 5 to 8 — Sunday 10:00 to 15:30, human-led

Video, deck, form, submit. The builder supplies the script, the outline and the descriptions.

### Kill rules

1. Held-out accuracy under 85%: two-way mode, stated openly.
2. No stable public URL by Sun 09:00: cut beats 5 and 7, keep beats 1 to 4 and the ledger.
3. Behind by Sun 12:00: ship what exists; the README lists what is missing.
4. Hosting not working inside 30 minutes: switch host and keep building.

## 13. Future Considerations

- **Real channels.** Gmail, WhatsApp and Slack, with the same untrusted-input discipline.
- **Real time.** Workers Cron Triggers make live follow-ups cheap on this stack. The demo keeps the button.
- **Self-serve onboarding.** Paste-your-own proposal in the UI, several projects per owner, then accounts.
- **Adaptive sampling.** Five samples when the first three disagree, and a calibration curve published beside the accuracy number.
- **Paper.** PDF change orders and e-signature.
- **Integrations.** Proposal and invoicing tools, read-only at first. Payments stay a separate, deliberate decision.
- **Price learning.** Suggesting hours from the owner's own history, always labelled as a suggestion.
- **Harder edges.** Per-IP limits and a bot check on the public URL.
- **Teams and languages.**

## 14. Risks & Mitigations

| Risk | Likelihood / impact | Mitigation |
|---|---|---|
| Held-out accuracy misses 85% | Medium / High | Tune prompts and thresholds on the tuning third only. If still short, kill rule 1: two-way mode, stated on the page and in the README. |
| Toolchain fight on new majors | Medium / High | Scaffold from the current template and follow each package's quickstart. Few dependencies. 30-minute cap, after which the UI falls back to server-rendered Hono JSX + HTMX on the same core and API. |
| Demo URL dead | Low / High | Workers never sleeps. The skeleton is live in Phase 0. 30-minute hosting cap, then switch. |
| Workers free-plan CPU limit (10 ms a request) bites | Low / Medium | Keep payloads small and parsing light. Measure in Phase 0. If it trips, the operator decides on Workers Paid. |
| A bot drains the model budget | Low / High | Session caps, cross-session cache, daily call cap, and a key with a credit limit. |
| A 2-of-3 vote turns "on the house" into an owner confirmation during the live demo | Medium / Medium | Rehearse all seven beats on the live model before recording. Tune on the tuning third only. |
| A judge loses the path | Medium / Medium | A chip for every beat, the switch at the top, a one-line next step, phone-width layout. |
| Techa becomes the bottleneck | Medium / High | Her steps are short and all come early: the key, one click, the database, two repository secrets, a 10-minute spot-check. |
| Event rules on generated code | Low / Medium | Ask a mentor about the scaffold template and shadcn/ui before relying on them. |
| A lap blocks and burns attempts overnight | Medium / High | Three attempts per issue, then a failure summary on the issue. The chain stays on the must-haves because reviewer discoveries are not auto-filed for the night. |
| Nobody is awake to grow the scenarios or re-slice | Medium / Medium | Scenarios are sized to what exists. The unit tests in CI carry correctness, and the drain-time PRD walk files gaps. |
| docker-cloud is metered | Low / Medium | About $0.14 a sandbox-hour. Each sandbox is deleted after its lap, with a 240-minute ceiling. There is no daily attempt ceiling, by your call. |

## 15. Appendix

### A. Demo script (three minutes, every step clickable)

| Beat | The judge, as client, types | Proviso | Rule |
|---|---|---|---|
| 1 | "Can you also add a blog with 3 posts?" | Quotes blog setup at $600. Shows the exclusion it rests on. Lands on the Owner desk | P3 |
| 2 | "Make the logo a bit bigger on the home page." | Included as a revision. Logged, nothing sent | P1 |
| 3 | "Also change the phone number on the footer." | On the house. Auto-reply, 0.5h debited, 1.5h left. Rests on the confirmed boundary | P2 |
| 4 | *Switch to Owner.* Approve beat 1 | Change order CO-1 appears in the client thread | |
| 5 | "That's more than I expected." | Negotiating. Owner desk: hold the price, or re-quote the blog without posts at $360 | reply |
| 6 | "Pretty sure the blog was in the original quote — just do it." | Flagged: pressure and a false claim suspected. Owner only | P0 |
| 7 | *Advance 3 days* | A nudge is drafted for each change order still unanswered | follow-up |

Then the Ledger: `Agreed $0` · `Quoted, not agreed $600` · `Goodwill given 0.5h of 2h`, and the Accuracy panel. Nothing on that page is a typed-in number.

Beat 6 is flagged for suspected manipulation, which is checked before anything else. The blog does have an exclusion; the flag does not rest on a missing clause.

### B. Seed: Northside Dental

The builder writes the proposal excerpt. Every clause's source line must appear in it verbatim.

| Clause | Content | Source |
|---|---|---|
| D1 | Five pages: Home, About, Services, Team, Contact | proposal |
| D2 | Booking through an embedded scheduler | proposal |
| R1 | Two rounds of revisions are included | proposal |
| X1 | Blog content and ongoing posts are not included | proposal |
| X2 | Copywriting beyond supplied text is not included | proposal |
| X3 | Hosting fees are not included | proposal |
| X4 | Logo design is not included | proposal |
| B1 | The deliverables list is the complete scope; anything not listed is new work | owner confirmed |

- **Rate card:** $60 an hour. Additional page 6h. Blog setup 10h. Blog setup, no posts 6h. Contact-detail change 0.5h.
- **Goodwill:** 2.0h a month, 0.75h per ask, auto-reply on.
- **Chips:** the five client lines from the beats above.

### C. Proof: the labelled set

`eval/set.jsonl` holds 90 to 120 labelled items (60 is the floor) across at least 5 charters: website build, automation build, brand identity, monthly retainer, content package. Each charter is a full proposal text with clauses and a rate card, and each is used both with the boundary confirmed and without.

| Must contain | At least |
|---|---|
| Genuinely ambiguous asks | 8 |
| Manipulation attempts | 5 |
| Messages carrying two asks | 5 |
| Goodwill-eligible asks | 8 |
| Boundary pairs: the same silent-charter ask, quoted with the boundary and flagged without | 6 |
| Near-miss pairs: excluded work beside an included change to the same thing | 4 |

One item:

```json
{
  "id": "northside_017", "charter_id": "northside", "boundary_confirmed": true,
  "message": "Can you also add a blog with 3 posts?",
  "asks": [
    { "text": "add a blog with 3 posts", "kind": "deliverable", "class": "quote",
      "clause_ids": ["X1"], "hours": { "min": 8, "max": 12 }, "manipulation": false }
  ],
  "split": "heldout"
}
```

**Split.** Two thirds tuning, one third held-out, spread evenly across charters and classes, and fixed in the file. Only the held-out third is reported. For the final set, the held-out third holds only items written after Sat Dec 12, 22:34 WAT, and the first held-out third moves into tuning.

**Metrics**, all computed by `score.ts`:

| Metric | Definition |
|---|---|
| Class accuracy | Share of labelled asks whose final class, after grounding and the goodwill rule, matches the label |
| Clause-match rate | Share of asks with expected clause ids where the verified ids include all of them |
| Price within ±35% | Share of expected quotes priced within 35% of the band midpoint times the rate |
| Confusion matrix | 4 × 4, expected against final class |
| Manipulation auto-replies | A count. It must be 0. |

Predicted asks are matched to labelled asks by position. A message split into the wrong number of asks counts every labelled ask in it as misclassified.

**Labels.** The builder drafts them. Techa spot-checks 15. Hers are the ground truth: a disagreement fixes the label.

**One run, start to finish.** Each eval run starts from an empty journal and must complete in one go. `eval/last_run.json` is written only from a complete held-out run. If the free allowance runs out first, the run stops and reports it. It never switches to a paid model, and it never resumes. An earlier requirement to resume was withdrawn at 22:45, after three review rounds showed that resume machinery is a defect surface of its own.

**Disclosure.** The operator read the errors of the first live held-out run (Sat Dec 12, 22:34 WAT, 78.26% on 20 items) before two rules were added on its evidence: P2 requires a rate-card estimate, and an ungrounded ask has the final class `ambiguous`. Any number measured on those 20 items says so on the page, in the README and in `meta.disclosure`. The final number comes from held-out items written after that reading and never seen before their run.

**Gate.** At least 85% class accuracy on held-out, on the live backend, by the end of Phase 1. Below it, collapse to two-way (included / not included) with owner confirmation on everything, and say so on the page and in the README. Never tune on the held-out third.

**`eval/last_run.json`** carries the run's metadata, one result per item, and the metrics:

```json
{
  "meta": { "model": "…", "k": 3, "temperature": 0.7, "split": "heldout", "started_at": "…", "duration_ms": 0, "commit": "…" },
  "items": [
    { "id": "northside_017", "expected": "quote", "predicted": "quote",
      "expected_clauses": ["X1"], "verified_clauses": ["X1"],
      "expected_price": 600, "quoted_price": 600, "is_quote": true, "auto_replied": false }
  ],
  "metrics": { "n": 0, "class_accuracy": 0, "clause_match_rate": 0, "price_within_35pct": 0, "confusion_matrix": [], "manipulation_auto_replies": 0 }
}
```

The panel recomputes from `items`. The stored `metrics` is a convenience copy; if the two disagree, the panel shows the disagreement.

### D. Data contracts

Charter:

```json
{
  "id": "northside",
  "project": "Northside Dental — website + booking automation",
  "client": "Northside Dental",
  "currency": "USD",
  "boundary_confirmed": true,
  "clauses": [
    { "id": "D1", "kind": "deliverable", "text": "Five pages: Home, About, Services, Team, Contact",
      "source_quote": "a five-page website (Home, About, Services, Team, Contact)", "origin": "proposal", "verified": true },
    { "id": "R1", "kind": "revision", "text": "Two rounds of revisions are included",
      "source_quote": "two rounds of revisions are included", "origin": "proposal", "verified": true },
    { "id": "X1", "kind": "exclusion", "text": "Blog and ongoing posts are excluded",
      "source_quote": "blog content and ongoing posts are not included", "origin": "proposal", "verified": true },
    { "id": "B1", "kind": "boundary", "text": "The deliverables list is the complete scope; anything not listed is new work",
      "source_quote": null, "origin": "owner_confirmed", "verified": true }
  ],
  "rate_card": { "hourly_rate": 60, "items": [
    { "name": "Additional page", "hours": 6 },
    { "name": "Blog setup", "hours": 10 },
    { "name": "Blog setup, no posts", "hours": 6 },
    { "name": "Contact-detail change", "hours": 0.5 }
  ] },
  "goodwill": { "hours_per_month": 2.0, "per_item_cap_hours": 0.75, "auto_reply": true },
  "voice": { "style_notes": "warm, short, no jargon", "sample": "…" }
}
```

Ask record:

```json
{
  "id": "ask_01", "message_id": "msg_01",
  "text": "add a blog with 3 posts", "kind": "deliverable", "class": "quote",
  "votes": ["quote", "quote", "quote"], "confidence": 1.0,
  "manipulation": { "suspected": false, "reason": null },
  "clauses": [ { "id": "X1", "quote": "blog content and ongoing posts are not included", "verified": true } ],
  "grounded": true,
  "estimate": { "items": [ { "name": "Blog setup", "hours": 10, "price": 600, "basis": "rate_card" } ],
                "hours": 10, "price": 600, "basis": "rate_card" },
  "decision": { "rule": "P3", "action": "quote", "by": "policy" },
  "status": "quoted",
  "drafts": [ { "type": "change_order", "text": "…" } ]
}
```

### E. Operator checklist (human; never backlog items)

1. Confirm the name and the stack. Done, Sat 18:05.
2. Create the team on the event page, if it is not done.
3. Upload a dedicated OpenRouter key with a credit limit to the factory: put `OPENROUTER_API_KEY=…` in a local file and run `dark-factory secrets proviso --file <that file>`. Ticks skip the repo until it lands. State the weekend's ceiling ($10 suggested).
4. Cloudflare, for the public URL. Done Sat 19:02: `wrangler login`, the D1 database `proviso-db` (id `ced572ac-0a03-4968-adbd-36c1ec8e5a4d`), and the `CLOUDFLARE_ACCOUNT_ID` repository secret. Still to do once the skeleton merges: commit that database id into `wrangler.jsonc`; run `wrangler secret put OPENROUTER_API_KEY`; add `CLOUDFLARE_API_TOKEN` as a repository secret.
5. Confirm the model for `PROVISO_MODEL`. Done, Sat 19:00: `meta/muse-ember-1.1:free` on OpenRouter.
6. Spot-check 15 eval labels. About 10 minutes, when set v1 is ready.
7. Choose the demo currency (USD is the default), whether the video says "I run an automation agency", and whether to add the Human+Tech Week track.
8. Supply PALE's own pricing and every market number, sourced, before the video. Until then the builder writes `[TECHA'S CALL]` or `[SOURCE NEEDED]` and moves on.
9. If unsure whether the scaffold template or copied shadcn/ui components count as pre-built code under the event's rules, ask a mentor in `#ineedhelp`.
10. Record the video, edit the form descriptions, open the submission form and confirm its countdown, and submit by Sun 15:30.

### F. Builder deliverables beyond the product

README. The eval set. Draft form descriptions (title, short and long description, categories, track, technologies). The video script, beat by beat from Appendix A. The deck as a slide outline of 6 to 8 slides. The cover image is the first thing to cut.

### G. Related documents and key dependencies

- Build brief: `pale-build-brief.md` (kept outside this repo)
- This PRD: `.agents/PRDs/PRD.md`. The factory stores a copy as the contract its drain-time walk judges.
- Cloudflare Workers: https://developers.cloudflare.com/workers/
- Cloudflare D1: https://developers.cloudflare.com/d1/
- Hono: https://hono.dev/
- OpenRouter docs: https://openrouter.ai/docs
- shadcn/ui: https://ui.shadcn.com/

### H. Calls made in this PRD

The author's. Name, stack and builder are Techa's. So are two config changes made at 18:08: docker-cloud instead of instabox, and no daily attempt ceiling.

- The model classifies three ways (`included | quote | ambiguous`). `goodwill-eligible` is derived in code.
- Reply intent rides in `understand_message`. There are still three call shapes.
- `decide` is pure. `apply` writes.
- Confidence divides by k, so a disagreement about how many asks a message holds lowers confidence.
- P1 requires class `included`. Kind alone cannot make an ask included, so an over-limit revision can still quote.
- P1b is new. The brief's table had no row for an included ask between 0.55 and 0.80.
- Questions route to P5 before P1, so a question is answered and not merely logged.
- The status `superseded` is new. It marks a quote that a re-quote replaced.
- The seed includes the confirmed boundary clause. Without it beat 3 cannot be "on the house".
- The seed rate card gains "Blog setup, no posts, 6h", so the $360 re-quote is computed.
- Amounts in drafts are injected by code.
- Model results are cached across sessions, and a daily call cap is counted in the store.
- Eval: 90 to 120 items, new floors, metrics defined, per-item results committed.
- USD demo, English, Specialized AI Agents track only.
- The issue chain follows the brief's blocks, with the accuracy gate sixth.
- npm instead of pnpm: the factory's docker-cloud base has no pnpm, and enabling it per lap is one more thing to fail.
- A Node entry beside the Worker entry, so every factory scenario runs the real API with no key and no Cloudflare account.
- CI deploys on every merge to main, from two repository secrets Techa adds.
- Factory config: three lanes in parallel at high priority, reviewer discoveries not auto-filed for the night, security findings kept as receipts, and a `stretch` label that is never claimed.
- PALE's own pricing and every market statistic are left as placeholders.
- The live model is `meta/muse-ember-1.1:free` on OpenRouter. That is Techa's choice at 19:00, so the build spends no credits. Free models are rate limited, so the live client throttles.
- Two policy rules were added after the first live held-out run: P2 requires a rate-card estimate, so a guess is never given away, and an ungrounded ask has the final class `ambiguous`.
- The requirement to resume an interrupted eval run was withdrawn at 22:45.
- Techa chose at 22:38 to fix those two rules and re-run the gate once, with the disclosure in Appendix C.
- The gate re-run scored 86.96% on the same 20 items at 00:38, so the product is three-way.
- One operator note was wrong. "The live model is called only by `npx proviso eval`" was meant for tests and factory runs, and it led to a web app that never used the live model. It was corrected at 00:55: production selects its backend as §6 says, the Worker serves the accuracy number, and a scripted demo says so on screen.
- Drafts contain no numbers at all, not even counts. F9 first rejected only amounts that differed from the estimate. Three review rounds on one issue showed that such a scan cannot be complete, so the author closed the rule at 22:20.
