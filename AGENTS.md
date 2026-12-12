# AGENTS.md

Read `.agents/PRDs/PRD.md` first. It is the contract: what to build, the decision discipline, and the rules every lap is verified against. The issue you are working on is one slice of it. Build that slice and leave the rest to its own issue.

## What this is

Proviso is the scope-creep to change-order agent for freelancers and small agencies. It checks each client message against the owner's charter, prices what is new, gives small asks away against a goodwill budget, and drafts the change order in the owner's voice. Nothing reaches the client without the owner, except the capped goodwill note.

## Commands

| To do this | Run |
|---|---|
| Install | `npm ci` once `package-lock.json` exists, otherwise `npm install` |
| Run the tests, offline, with no key | `npm test` |
| Lint, format and type check | `npm run check` |
| Build the client and the server | `npm run build` |
| Serve on `$PORT` (default 8787) | `npm start` |
| Develop locally | `npm run dev` |
| Use the CLI | `npx proviso <charter \| classify \| decide \| eval \| score>` |

`npm start` is one foreground process. It does not build. It listens on `PORT` when it is set and answers `GET /healthz` with 200 and `{"ok":true}`. The factory's verifier starts it with `npm start` and probes it.

## Rules that are not negotiable

1. **Tests never call a live model.** They run on the `fake` backend with recorded fixtures and no key in the environment. A test that needs the network is wrong.
2. **No test and no factory run calls the live model.** Tests run on the `fake` backend with recorded fixtures and no key in the environment. A test that needs the network is wrong. Production is different: both the Worker and the Node entry select the backend with `createModelClient`, which is `live` when `OPENROUTER_API_KEY` is set and `PROVISO_LLM` is not `fake`. `OPENROUTER_API_KEY` is present only in some stages. Never print it, never commit it, never write it to a file.
3. **Decisions happen only in `src/core`.** Verification, pricing, confidence and policy are pure functions with no I/O. No model call sits in the decision path.
4. **No secrets in the repo.** `.dev.vars`, `.env` and `.wrangler/` are gitignored. The Worker reads its key from Cloudflare secrets.
5. **No code from any other repo by this owner.** The hackathon requires all building inside its window. Do not read or copy from second-brain, Kintsugi, Gatekeep, Chaperone, FOOTING, reins or any other techafreshh repo. Use the scaffold template and npm packages.
6. **The major versions are new.** Hono 5, Vite 8, TypeScript 7, Tailwind 4, Wrangler 4, Zod 4 and Vitest 5. Read each package's current quickstart before you use it. Do not code from memory of older majors.
7. **Amounts are computed, never typed.** Prices, budgets and accuracy come from code. Draft prose contains no numbers at all: no digits, no currency symbols or codes, no number words. Code injects every amount and every count.
8. **Keep the verifier's contract.** `npm start` on `$PORT`, `/healthz`, 4xx on malformed input, 404 on an unknown id, never a 500 for bad input. Every error under `/api/*`, including an unknown path, uses the error shape in PRD §10.

## Layout

- `src/core`: the pure decision core.
- `src/llm`: the model client, `live` and `fake`, and the prompts.
- `src/store`: store adapters for D1, `node:sqlite` and memory.
- `src/http`: the Hono routes, shared by both entrypoints.
- `src/ui`: the React client.
- `src/worker.ts`: the production entry on Cloudflare Workers.
- `src/server.ts`: the Node entry for local rehearsal and the factory's scenarios.
- `src/cli.ts`: the CLI.
- `eval/`: the labelled set, its runner and the scorer.
- `tests/`: unit and API tests, with fixtures.
- `migrations/`: SQL migrations.

## Deploying

CI runs on every pull request and gates merges. A second workflow deploys to Cloudflare Workers on every merge to main. Until the operator adds `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, it skips with a visible message. Do not try to deploy from a lap.
