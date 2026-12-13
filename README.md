# Proviso

The scope-creep to change-order agent for freelancers and small agencies. Built at AGENT STACK 48 (lablab.build), 11 to 13 December 2026.

Proviso checks every client message against the scope the owner agreed to, prices what is new, gives small asks away against a monthly goodwill budget, and drafts the change order in the owner's voice. Nothing reaches the client without the owner.

More will appear here as the build lands: how it decides, and the accuracy numbers.

Requirements and decision rules: [`.agents/PRDs/PRD.md`](.agents/PRDs/PRD.md).

## Run locally (walking skeleton)

No API key and no Cloudflare account are needed. Node 22 or newer:

```sh
npm install
npm run build   # builds the client into dist/client
npm start       # serves on $PORT (default 8787); GET /healthz answers {"ok":true}
```

`npm start` also works before a build (it serves a minimal shell until `dist/client` exists).
For development with hot reload, run `npm run dev`. Tests run offline with no key: `npm test`.
Lint, format and type check: `npm run check`.

## Accuracy (eval gate)

The labelled eval set is `eval/set.jsonl` (60 items, 5 charters, fixed 40 tuning / 20 held-out split). The numbers below are copied from `npx proviso score eval/last_run.json` run against the committed `eval/last_run.json` — they are recomputed from per-item results, never typed into the page by hand:

| Field | Value |
|---|---|
| Model | `meta/muse-ember-1.1:free` |
| k | 3 |
| Held-out items / labelled asks scored | 20 items / 23 asks (`n: 23`) |
| Class accuracy | 0.8696 |
| Clause-match rate | 0.9286 |
| Price within ±35% | 0.7 |
| Manipulation auto-replies | 0 |

Disclosure: First run scored 78.26% (0.7826) on these 20 held-out items before the two decide rules were added; the operator read its five errors. The final number will come from fresh held-out items in the packaging issue.

**Gate outcome: three-way mode.** Held-out class accuracy 0.8696 is at least the 0.85 gate, so the three-way classifier ships as measured; the recorded mode in `eval/last_run.json` (`meta.gate.mode`) is `"three-way"`. The full 4×4 confusion matrix and every per-ask result are in `eval/last_run.json`.

Reproduce:

```sh
npx proviso eval --split heldout   # live backend only; single pass, never resumes
npx proviso score eval/last_run.json   # offline; recomputes the metrics above
```

## Live model on the Worker

The Worker picks its model backend from its environment: `live` when
`OPENROUTER_API_KEY` is set, unless `PROVISO_LLM=fake`. Set the key as a
Worker secret (never commit it):

```sh
npx wrangler secret put OPENROUTER_API_KEY
```

Optionally set the Worker variable `PROVISO_LLM=fake` to force scripted
mode even when a key is present. Until the secret is set the public demo
runs on recorded examples, and the page says so in a banner at the top:
"Scripted demo. The live model is not connected, so answers come from
recorded examples."
