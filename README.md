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
