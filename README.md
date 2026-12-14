# MoveCalm

**One household budget, three different trades, one bundle — with no server.**
A mover, a move-out cleaner and goods-in-transit cover each see only the fields that price
their own job. The household budget and the street address never leave the browser tab.
The three parts lock together for 48 hours, and if one write is lost the bundle **holds**
instead of leaving a household with a cleaner and no mover.

Entry for the [Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com/),
built to the [Worldwide Agentic Web MVP spec](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md) (MVP Profile 0.3).

## Live sites

Stage 2 puts every vendor on **its own origin**, so the concierge cross-origin calls are real
rather than a folder path on one host.

| Role | Site | Network URL | Host |
| --- | --- | --- | --- |
| Concierge (caller) | https://bestoj0321-web.github.io/movecalm/ | `https://bestoj0321-web.github.io/movecalm/movecalm` | GitHub Pages |
| Vendor A — mover | https://apexmovers-movecalm.netlify.app/ | `https://apexmovers-movecalm.netlify.app/apexmovers` | Netlify |
| Vendor B — cleaner | https://brightnest-movecalm.netlify.app/ | `https://brightnest-movecalm.netlify.app/brightnest` | Netlify |
| Vendor C — insurer | https://safehaul-movecalm.netlify.app/ | `https://safehaul-movecalm.netlify.app/safehaul` | Netlify |
| Third-party peer | https://overlap-ana.vercel.app/ | `https://overlap-ana.vercel.app/overlap_pass` | Vercel (another team) |

Every origin publishes `agent-manifest.json`, `<network>.network.json`, `links.json`,
`agent-mcp.json`, `.well-known/nsdeploy*.json` and an action bridge, all readable cross-origin.
The caller is on GitHub Pages, which sends `access-control-allow-origin: *` itself; each Netlify
site carries the same header in `_headers` (and `vercel.json`, for a host that reads that
instead). `links.json` is the pointer: the concierge reads it, finds the three live vendor
origins, and keeps the copies under `vendors/` only as a fallback for a laptop run.

Redeploying a vendor takes one command and one upload:

```shell
python3 build-tools/vendorize.py      # regenerate the three vendor folders from the template
python3 build-tools/publish.py        # dist/<id>/ with _headers + vercel.json, and dist/<id>.zip
```

## What makes it different

| | A procurement desk | **MoveCalm** |
| --- | --- | --- |
| Topology | one buyer vs three same-kind suppliers | one household **+ three different trades**, one budget |
| Private context | the budget is hidden from everyone | the budget is hidden **and each vendor still gets a price**, because the field set is split per trade (purpose limitation) |
| Decision | pick the cheapest supplier | fit **three parts** into one budget, with the trade-offs the vendors publish |
| Last step | one award | **three-way 48-hour price lock**, atomic, with a hold on partial failure |
| Surface | B2B sourcing desk | a consumer move-prep page: no audit jargon in the flow, receipts one click below |

### Purpose limitation, in one table

| Field | Apex Movers (mover) | Bright Nest (cleaner) | SafeHaul (insurer) | Overlap (scheduler) |
| --- | --- | --- | --- | --- |
| `move_date` | allow | allow | allow | allow (yes/no window) |
| `rooms`, `floors`, `elevator`, `volume_cf` | **allow** | deny | deny | deny |
| `floor_area_sqft`, `has_pets` | deny | **allow** | deny | deny |
| `goods_value_usd`, `distance_miles` | deny | deny | **allow** | deny |
| `budget_total` | **deny** | **deny** | **deny** | **deny** |
| `exact_address`, `phone`, `email` | **deny** | **deny** | **deny** | **deny** |

`calc/bundle-calc.js` implements the filter (`filterForDestination`) and the pricing
(`pricePart`). The same file is published byte-for-byte by all four origins and each site
pins its SHA-384 in `calc/integrity.json`; a page refuses to quote when the digest differs.
The vendor action schemas reject a field outside the allowlist rather than ignoring it, so
the boundary holds even if a model asks for an address.

## The bundle state machine

1. **Prepare** — the page fetches each vendor's `pricing.json`, recomputes every part with
   the verified calculator, matches quote hashes and totals the three parts locally.
2. **Trade** — if the total is over the household budget, the calculator lists the
   trade-offs the vendors publish (weekday move −$180, raise the deductible −$60) and shows
   only the combinations that actually fit. Nothing is applied until the visitor chooses.
3. **Lock** — `lock_bundle_leg` is an `irreversible` site action, so the runtime asks the
   visitor first. Legs lock in order (mover → cleaner → insurer). A lock needs a quote id
   and its hash: **no address, no budget**.
4. **Hold** — if a write is lost, that leg is `unknown` and the rest of the bundle is
   frozen: `BUNDLE HOLD · 1 of 3 locked`. The runtime never retries it. The visitor resumes
   or releases.
5. **Receipt** — the three leg receipts hash into one bundle receipt with no buyer field.
   `verify.html` recomputes every hash from the same calculator.

The demo page carries an honest fault switch: *Drop the connection after the write on leg
2* runs the real lock code and forces the unknown outcome, so the hold is not a mock.

## Running it locally

```shell
# any static server that sends CORS on the public files
node <agentic-web>/skills/agentify-website/scripts/serve_site.mjs . --port 8080
# then open http://127.0.0.1:8080/
```

The page's own controls (brief → quote → trade → lock → receive → verify) need **no key at
all**. The chat needs a key for a model that makes tool calls: open **⚙ AI model settings**
and use Otari (`https://api.otari.ai/api/v1`, `alibaba/qwen3.8-flash`), OpenRouter or OpenAI.
The key stays in the tab's memory and is never sent to a vendor or a peer network; peers run
on the visitor's router and key.

## Checks

The build and the tests are the same ones the spec's reference skill uses.

```shell
# 1. spec build + validation for all four origins
node <agentic-web>/skills/agentify-website/scripts/build_network.mjs movecalm.hocon \
     --manifest agent-manifest.json --runtime runtime --check
for v in apexmovers brightnest safehaul; do
  node <agentic-web>/skills/agentify-website/scripts/build_network.mjs \
       vendors/$v/$v.hocon --manifest vendors/$v/agent-manifest.json --runtime vendors/$v/runtime --check
done

# 2. this project's tests (calculator, policy, state machine, contracts)
node --test "tests/*.test.mjs"

# 3. a caller's view of one origin
node <agentic-web>/skills/agentify-website/scripts/check_partner.mjs \
     https://bestoj0321-web.github.io/movecalm/vendors/apexmovers/apexmovers \
     --origin https://bestoj0321-web.github.io
node <agentic-web>/skills/agentify-website/scripts/check_partner.mjs \
     https://overlap-ana.vercel.app/overlap_pass
```

`.github/workflows/check.yml` runs 1 and 2 on every push.

## Files

```
index.html            the concierge page: brief, split preview, bundle, audit trail, chat
concierge.js          the page object both the buttons and the agent actions call
site-actions.js       seven actions: read, set brief, quote, trade, lock, resume, abort
site.js               mounts the runtime and owns the lock confirmation dialog
calc/bundle-calc.js   the calculator: pricing, purpose filter, receipts (identical on 4 origins)
calc/integrity.json   the pinned SHA-384 digest of that file
links.json            the live origin of every network (read before any quote)
movecalm.hocon        source of truth for movecalm.network.json
verify.html           bundle receipt verification, no network, no storage
vendor-template/      what a vendor starts from: page, actions, bridge reads, verify page
build-tools/vendorize.py  generates the three reference vendors from that template
build-tools/publish.py    stages each vendor for its own host (_headers, vercel.json, zip)
vendors/<id>/         a reference vendor: pricing.json + calc + runtime + network
tests/                contract, state-machine and cross-origin tests
runtime/              nsDeploy browser runtime (Apache-2.0), copied unchanged
```

## Adding a peer that is not ours

Section 5 of the page is a live check, `+ Add Peer URL`. Give it any agent site and it reads
that origin the way the runtime would before calling it:

1. the URL must be https, must not be this page's own origin, and must not be a loopback or
   private address;
2. `agent-manifest.json` must be readable **with** a CORS header — the page shows the value it
   actually received;
3. if the URL names a network (`…/agents/<name>` or `…/<name>`), the manifest must publish
exactly that name; a near-miss is refused, never substituted;
4. the network file must be readable with CORS, publish at least one agent, and publish the
   front agent the manifest names.

Every step is listed on the page as passed or stopped, and a refusal goes into the audit trail.
Try `https://overlap-ana.vercel.app/overlap_pass` (another team's site), a vendor origin, or a
deliberately wrong name such as `https://apexmovers-movecalm.netlify.app/brightnest`.

## Adding a vendor

1. Copy `vendor-template/` and `calc/` into a new folder on any static host.
2. Edit `pricing.json`: formula, options and the fields you accept. Nothing else.
3. `node build_network.mjs <id>.hocon --manifest agent-manifest.json --runtime runtime`
4. Publish it on its own origin with a CORS header (`_headers` or `vercel.json`).
5. Add its network URL to `movecalm.hocon` (`tools`), `agent-manifest.json` (`allowed_peers`)
   and `links.json`, then rebuild the concierge.

Its bridge shares `get_rate_card` and `quote_bundle_part` with any caller (`"*"`), because
both return only what the public page shows. No write is shared.

## Honest limits

- **The vendors are reference implementations.** Three of them, built from the template this
  repository publishes, each on its own origin and each labelled as a reference card on every
  page. The rates are illustrative; they follow the shape US local movers, cleaners and carriers
  publish. They are not three real companies, and the page never claims otherwise. The one
  peer that is somebody else's site is Overlap.
- **The hosts are two.** The caller is on GitHub Pages and the vendors are on Netlify; each
  vendor still answers from a different origin, and `CORS *` was measured on every one of them,
  but this is not three different hosting companies yet. Cloudflare Pages refused this browser's
  bot check at sign-up, and Vercel asked for a six-digit code sent to a mailbox this session
  cannot read, so both were left out rather than faked.
- **Locks live in the tab.** These vendors have no server, so a lock is a receipt over the
  quote terms held in the page state (the spec's static-bundle model). A production vendor
  records the same receipt on its own server; the hash is identical either way.
- **No payment, no real booking.** No card is taken, no crew is dispatched, no claim is
  settled. The claim is the protocol work, not an order.
- **The chat needs a key.** There is no funded proxy, so judges use BYOK. The whole
  deterministic flow works without one.
- **Everything published is public**, instructions included. No secret is in any file.

## Credits

Browser runtime: nsdeploy, Apache-2.0, copied unchanged from
[cognizant-ai-labs/agentic-web](https://github.com/cognizant-ai-labs/agentic-web).
Third-party peer: [Overlap](https://overlap-ana.vercel.app/) — availability answered yes/no,
calendar never shared. Project code: MIT.
