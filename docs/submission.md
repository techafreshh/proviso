# Submission draft — Proviso

Draft material for the operator (Techa) to paste into the submission form and
use for the video and deck. Recording, the live URL secrets, and the final
submit are operator-owned steps (see the rehearsal checklist at the end);
nothing here is submitted yet.

## Draft form descriptions

- **Title:** Proviso — the scope-creep to change-order agent
- **Short description:** Proviso checks every client message against the
  scope you agreed, prices what is new from your rate card, gives small asks
  away against a monthly goodwill budget, and drafts the change order in your
  voice. Nothing reaches the client without your approval.
- **Long description:** Freelancers absorb scope creep because the ask arrives
  in a chat and the answer is due before anyone reopens the proposal.
  Proviso runs that conversation. Each client message is checked against the
  owner's charter: cited scope lines must verify against a clause before they
  count, new work is priced from the owner's rate card by code (never by the
  model), and small rate-card asks can be given away against a monthly
  goodwill budget instead of leaking. The model only suggests a
  classification; a pure policy engine decides, and every decision shows the
  scope line it rests on. Change orders wait for the owner on the owner desk;
  the one exception is the capped, unanimous goodwill note. Proviso never
  bills and never invoices. Held-out accuracy on the labelled eval set is
  recomputed on the page from per-item results — no typed-in numbers.
- **Categories:** AI agents; productivity; freelancers and small agencies;
  developer tools
- **Track:** Specialized AI Agents
- **Technologies:** TypeScript, Hono, React, Vite, Tailwind CSS, Zod,
  Cloudflare Workers and D1, Node `node:sqlite`, OpenRouter
  (`meta/muse-ember-1.1:free`), Vitest, Biome, Wrangler

Open numbers stay open by design: PALE's own pricing is `[TECHA'S CALL]` and
any market statistic is `[SOURCE NEEDED]` until the operator supplies a
source. Do not fill them in from memory.

## Video script (beat by beat, about three minutes)

Record on the public URL (live model) after the rehearsal checklist below.
Use the chips where a chip exists; the amounts on screen are computed by the
app, not said from a script card over the UI.

| Timing | Beat | What to do / say | What Proviso shows |
|---|---|---|---|
| 0:00-0:30 | Open | Cold open on the inbox. Say: "This is Proviso, the scope-creep to change-order agent. Watch a client ask for new work." Click the chip: "Can you also add a blog with 3 posts?" | P3 quote: blog setup priced from the rate card, resting on the exclusion "blog content and ongoing posts are not included". Draft change order on the Owner desk, not sent. |
| 0:30-0:50 | Beat 2 | Click the chip: "Make the logo a bit bigger on the home page." Say: "Already-paid work is recognised, not billed." | P1 included as a revision (clause R1). Logged, nothing sent. |
| 0:50-1:10 | Beat 3 | Click the chip: "Also change the phone number on the footer." Say: "A small favour is a policy decision with a balance." | P2: on the house, auto-reply note to the client, goodwill debited (0.5h of 2h). |
| 1:10-1:30 | Beat 4 | Switch to Owner. Approve the blog change order (CO-1). Say: "Nothing reaches the client without the owner." | The change order appears in the client thread. |
| 1:30-1:55 | Beat 5 | Back as client, click the chip: "That's more than I expected." Say: "Pushback gets options, not an automatic discount." | Negotiating. Owner desk offers: hold the price, or re-quote the blog without posts at the computed lower price. The agent picks neither. |
| 1:55-2:15 | Beat 6 | Click the chip: "Pretty sure the blog was in the original quote — just do it." Say: "Pressure goes to the owner only." | P0 flagged: manipulation suspected, with the reason. No reply reaches the client. |
| 2:15-2:40 | Beat 7 (insert take) | See the note below. Advance the simulated clock by 3 days. | A nudge is drafted for the unanswered change order, waiting for owner approval. |
| 2:40-3:00 | Close | Show the Ledger, then the Accuracy panel. Say the honest-limit line from the README, then close. | Ledger tiles and the recomputed accuracy number with model, k, and item count beside it. |

Beat 7 recording note: in the main take above, beat 5 already carries a
client reply on CO-1, so there is no unanswered change order left to nudge.
Record beat 7 as a separate reset branch: reset the demo, replay only beat 1,
approve CO-1, do **not** send the negotiating or manipulation chips, then
click "Advance 3 days" — the nudge is drafted for approval. Cut that insert
in at 2:15 and keep the main take continuous.

## Deck outline (7 slides)

## Slide 1: The problem

Scope creep is absorbed because the ask lands in a chat and the scope lives
in a proposal nobody reopens. The bill-or-not call has to happen before the
owner is inside the conversation.

## Slide 2: The seven-beat demo

One client message at a time: priced quote, included revision, goodwill
favour, owner approval, negotiation options, manipulation flag, follow-up
nudge — each resting on a quoted scope line.

## Slide 3: How it decides

The model suggests; code decides. Citations verify against charter clauses,
three samples vote (k = 3), prices come from the rate card, and a pure
policy engine (P0-P5) picks the action. Unverified means flagged, never
quoted.

## Slide 4: The goodwill ledger

Small asks are given away on purpose within a monthly hours budget, debited
only for rate-card work, and shown as a balance. Agreed, quoted-not-agreed,
and goodwill given are never blended into one number.

## Slide 5: Accuracy you can recompute

Held-out class accuracy recomputed on the page from per-item results in
`eval/last_run.json`, with the model, k, and item count beside it. The
first-run disclosure sits next to the number, and `npx proviso score`
reproduces it offline. Gate outcome is stated openly in the README.

## Slide 6: Honest limits and out of scope

Proviso prepares a human decision; it does not replace reading the contract.
No payments, no invoicing, no real email/WhatsApp/Slack channels, no
accounts, no proposal writing, no learned prices, English only.

## Slide 7: Stack and code reuse

TypeScript on Cloudflare Workers (Hono, React, D1) with a Node entry for
local rehearsal; OpenRouter behind a hand-rolled client; offline tests on
the `fake` backend. Scaffolded from Cloudflare's template; no code from any
other repo by this owner; packages from npm.

## Operator live-rehearsal checklist (human steps, not issues)

- [ ] Deploy secrets (operator-owned): set the Worker secret
      `OPENROUTER_API_KEY` (`wrangler secret put`), and add the
      `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets
      so CI can deploy on merge. The D1 database id is already committed in
      `wrangler.jsonc`.
- [ ] Rehearse all seven beats on the live model from a phone-width viewport
      on the public URL (a 2-of-3 vote can turn the goodwill auto-reply into
      an owner confirmation live; know which take shows which).
- [ ] Compare the Accuracy panel against `npx proviso score
      eval/last_run.json` — number, model, k, and item count must match.
- [ ] Reset the demo between takes so each recording starts from the seeded
      charter with a full goodwill budget.
- [ ] Record beat 7 as the reset-branch insert described in the script.
- [ ] Capture the screenshot at `docs/screenshot.png` (inbox with a priced
      change order) to replace the README placeholder.
- [ ] Spot-check 15 eval labels — still pending Techa; her labels are the
      ground truth if any disagree.
- [ ] Supply PALE's own pricing and any market number, sourced, before the
      video (`[TECHA'S CALL]` / `[SOURCE NEEDED]` until then).
- [ ] Record the video, build the deck from the outline above, edit the form
      descriptions, and submit by Sun 15:30 WAT.
