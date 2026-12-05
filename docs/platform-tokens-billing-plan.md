# Platform tokens (mana), provider order and billing

*Plan, 5 Dec 2026. Changes `ai-agent-fleet-design.md` §14 (no platform gateway → an opt-in platform gateway) and
§14a (billing), `encryption-plan.md` §1 (model calls). Screens: Company → Settings → AI providers
(`/company/settings?sec=ai`), Billing (`/billing`, `/billing/:id`).*

## 1. Decisions

| Topic | Decision |
|---|---|
| New provider | **Platform tokens** (`AiProviderType.PLATFORM`): agents call models through the platform's LiteLLM with a virtual key; the company prepays in **mana**. Sits next to own keys (Anthropic, OpenAI, Gemini) and the company's own LiteLLM proxy. |
| Mana | 1,000 mana = $1 of model usage at the **platform price**: the provider's list price plus a markup per provider (e.g. +20%: a call that costs $0.010 counts $0.012, 12 mana). The markup is the platform's margin on tokens. Integer in the UI; LiteLLM keeps USD at the platform price. |
| Packs | $1 (1,000), $5 (5,000), $10 (10,000), $20 (20,000). Paid in VND by bank transfer (VietQR) at `QUOTE_RATIO`, through the Tamidi payment service, as myshop v2 does. Mana never expires and is not refunded. |
| LiteLLM layout | One **team** per company (its budget = all mana bought), one **virtual key** per agent in that team. The admin key stays on the backend. |
| Order of use | Providers are ranked by the tenant owner (drag and drop). Agents use the first provider that still has credit; the next one only when it runs out. A new provider goes last. |
| "Runs out" | Platform: LiteLLM refuses with error type `budget_exceeded` (HTTP 422 in 1.112.2; match the type, not the status, since some paths still answer 429). Blocked team or key (overdue bill): "is blocked", handled as paused, not fallback. Own keys: the provider's out-of-credit answer (Anthropic "credit balance is too low", OpenAI `insufficient_quota`, Gemini quota `RESOURCE_EXHAUSTED`). A rate limit is **not** running out: retry the same provider. |
| Budgets | The existing company cap, per-agent budget and warning stay; they count all providers. Mana is a second limit, on the platform provider only. |
| Privacy | Prompts pass through the platform's LiteLLM only for companies that add Platform tokens. LiteLLM stores no prompts or answers (`general_settings.store_prompts_in_spend_logs` off, which is the default, also set to false in each team's metadata so a config change can't turn it on for tenants; no logging callbacks); spend logs keep only key, model, tokens, cost and tags. Said on the Buy mana card. |
| Markup | Configurable by the platform admin in the admin console (Settings → Platform tokens): a **default markup %** for all providers, and an optional **override per provider** (Anthropic, OpenAI, Gemini). Saving writes LiteLLM's built-in cost margin. |
| Launch catalog | Chat: `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`. Embeddings: `text-embedding-3-small` (so Platform tokens can be the embedding fallback, §3.4, and a company with only Platform tokens can embed memory); `text-embedding-3-large` and `gemini-embedding-001` can be added from the admin catalog later. The platform needs Anthropic and OpenAI accounts; OpenAI serves embeddings only. No OpenAI or Gemini chat models at launch. |
| Default markup | 20% at launch (`MANA_MARKUP_PCT`), no per-provider overrides. |
| VAT | Added on top of the pack price and of monthly bills, at `VAT_RATE` (8%), set by the platform admin in the admin console (Settings → Billing, existing field). The rate at purchase time is kept on the purchase. |
| Billing | A **Billing** menu item. One bill per company per month: platform charges (agents, computers, platform storage) and the mana used that month (by agent, by part: chat / task / memory). Mana is prepaid, so its lines are usage, not amounts due. The platform charges (+ VAT) are paid **by bank transfer**, one transfer per bill, through the same VietQR flow as mana; never taken from mana. |

## 2. Can LiteLLM do this? Yes

Nothing in LiteLLM knows "mana"; it is a display unit over LiteLLM's USD spend.

| Need | LiteLLM feature |
|---|---|
| Provision tenant keys | Admin (master) key → `POST /team/new` (`team_id` = tenant id), `POST /key/generate` (`team_id`, `key_alias` = agent id, `metadata` {tenantId, agentId}, `models` = the platform catalog), `POST /key/delete`. |
| Prepaid limit | Team `max_budget` (USD) **without** `budget_duration`, so it never resets. After each purchase the backend **sets** it to the sum of mana bought / 1000 (absolute, so a retried sync can't double it). |
| Stop when empty | LiteLLM checks team spend against `max_budget` before each call and refuses with type `budget_exceeded`, HTTP 422 (`auth_checks.py` `team_max_budget_check`; spend read from Redis first). |
| Balance | `GET /team/info` → `max_budget − spend`, × 1000 = mana left. |
| Per agent | Spend per key (one key per agent). |
| Per part | The runtime tags each call: `metadata.tags: ["part:chat" \| "part:task" \| "part:memory"]` (or header `x-litellm-tags`); accepted without any setting (keep `reject_clientside_metadata_tags` off). |
| Daily figures | A daily job calls `GET /tag/daily/activity?tags=part:chat,part:task,part:memory&start_date=&end_date=` (paged) and reads `breakdown.entities[tag].api_key_breakdown[key]` (with `key_alias` = agent) into `AiUsageDay` (§5). |
| Price / margin | LiteLLM's built-in cost margin: `PATCH /config/cost_margin_config` `{ "global": 0.20, "anthropic": 0.15, … }` (fractions; `global` = the default, a provider key = its override). LiteLLM prices each call at its cost map's list price, adds the margin, and counts spend, budgets and logs with it. No price copies on our side: list price changes follow LiteLLM's cost map. A change applies to calls from then on. Before launch, one test call confirms team `spend` (and so `max_budget`) includes the margin (`customer_margin_spend` is reported separately in daily activity). |

Known gap: the check is before the call and the cost is added after, so the last call can take the balance a little
below zero. The bill shows it; the next purchase covers it (the budget is the sum bought, spend keeps counting).

**Tenants and agents on LiteLLM** (all calls by the backend with the master key; checked against 1.112.2's API):

| Event (platform) | LiteLLM call |
|---|---|
| Company adds Platform tokens | `POST /team/new` `{ team_id: tenantId, team_alias: tenant name, max_budget: Σ bought / 1000, models: catalog ∩ allowed, metadata: { tenantId } }` (no `budget_duration`); once per company, kept if removed and added again |
| Mana purchase paid | `POST /team/update` `{ team_id, max_budget: Σ bought / 1000 }` (absolute) |
| Tenant owner changes allowed models | `POST /team/update` `{ models }` |
| Agent first fetches its providers (`GET /agent-runtime/providers`) | `POST /key/generate` `{ team_id, key_alias: agentId, metadata: { tenantId, agentId } }`; the key is stored encrypted with `SECRET_ENCRYPTION_KEY` (with LiteLLM's hash of it, for block) and handed to the agent over its own session |
| Agent deactivated / reactivated | `POST /key/block` / `/key/unblock` `{ key: tokenHash }` (these take the hash, not the alias) |
| Agent deleted | `POST /key/delete` `{ key_aliases: [agentId] }` |
| Company removes Platform tokens | `POST /key/delete` for its agents; the team stays (mana is kept for a later re-add) |
| Bill 7 days overdue / paid | `POST /team/block` / `/team/unblock` `{ team_id }` |
| Admin suspends / unsuspends a company | same as overdue |
| Balance shown | ledger on our side (`manaBought − manaUsed`); `manaUsed` refreshed from `GET /team/info` (spend) after each sync and by the usage job |
| Usage (daily job) | `GET /tag/daily/activity` `{ tags: part:*, start_date, end_date }` → per tag, per key (`key_alias` = agent) |

- Keys have no budget of their own; the team budget is the company's mana. The per-agent budget stays the
  runtime's (Settings → Budget).
- A **reconcile job** (hourly) compares `GET /team/list` and `/key/list` with the platform: missing team or key →
  created; `max_budget`, blocked state or models out of step → set again; a key whose agent is deleted → deleted.
  So a LiteLLM call that failed during a hire, purchase or deletion is repaired without manual work.
- LiteLLM is never the source of truth for who exists or what was bought: the platform's records are, and LiteLLM is
  set to match them.

**Where LiteLLM runs:** the platform's existing LiteLLM; no new infrastructure. Backend config:
GitHub Actions variable `LITELLM_URL` and secret `LITELLM_MASTER_KEY`, per environment (→ `deploy-backend.yml` →
`inject-secrets.mjs`); local development has the URL in `src/config/local.ts`.
Provider keys for LiteLLM are the platform's own, in LiteLLM's config, never on the backend.

## 3. Flows

### 3.1 Add Platform tokens

1. Tenant owner → Settings → AI providers → **Add provider** → Platform tokens.
2. Backend: `team/new` for the company (once), `AiProvider { type: PLATFORM, status: VALID, priority: last }`,
   models default to the platform catalog (platform admin sets it in the admin console, §4.3; the tenant owner can narrow it, as with
   other providers).
3. Each agent gets its key the first time it fetches its providers: `key/generate`, stored in `PlatformAgentKey`
   encrypted with `SECRET_ENCRYPTION_KEY`, and handed to the agent over its own authenticated session. The key is the
   platform's (not company data), so it is not an envelope: the backend has no signing key agents trust, and an
   envelope would add nothing. A deleted agent's key is deleted in LiteLLM; a deactivated agent's is blocked.
4. Balance 0 until the first purchase: the card shows **Buy mana** first.

### 3.2 Buy mana

```
console                      backend                         payment service          LiteLLM
Buy mana → pick $10 ──────▶ ManaPurchase PENDING
                            createPayment(amount VND) ─────▶ paymentRef
◀── QR (VietQR, memo=ref) ── qrUrl, amount, bank, expires
tenant transfers from bank app ─────────────────────────────▶ SePay matches memo
                            ◀── payment.paid (signed) ────── 
                            ProcessedEvent (dedupe)
                            ManaPurchase PAID, ledger +10,000
                            team max_budget = Σ bought ────────────────────────────▶ 
◀── realtime MANA_UPDATED ── (and GET purchase/:id while the QR is open)
"10,000 mana added"
```

- Amount: `usd × QUOTE_RATIO` rounded up to 1,000 VND, then VAT on top at `VAT_RATE` (8%): $10 at 26,000 →
  260,000₫ + 20,800₫ VAT = 280,800₫. Shown on the pack chips. Mana is for the pack price; VAT buys no mana.
- The QR is built with the linked `PayoutAccount` (as myshop v2's `buildVietQrUrl`). No payout account linked →
  Buy mana is disabled with "Payments are not open yet".
- `PaymentCallbackController.paymentWebhook`: `payment.paid` → `ManaService.applyPaid(paymentRef)` (no-op if already
  PAID, unknown refs ignored), replacing today's "no bill to settle" log. A `paymentRef` is a mana purchase's or a
  bill's; the webhook looks in both (§3.5).
- LiteLLM down at that moment: the purchase is PAID with `syncedAt` unset; a job re-syncs every 5 minutes. Mana shown
  is from the ledger, so the tenant owner sees it at once.
- A pending purchase is shown as expired after 24 h. It is **not** cancelled with the payment service, so a late
  transfer is still matched and credited.
- Mana bought is always recounted as the sum of the company's paid purchases, so a repeated `payment.paid` changes
  nothing.
- VAT e-invoice per purchase through `VatInvoiceConfig`, as myshop v2 does for billings.
- Agents told to wait: after the sync, the backend pushes `PROVIDERS_CHANGED` so runtimes clear "out of credit" (§3.3).

### 3.3 Order of use and fallback (runtime)

- The runtime gets the providers in `priority` order (with each one's allowed models).
- For each call it takes the first provider that is VALID, not marked out of credit, and has a model for the step's
  tier (small / balanced / large, `llm.py` `TIERS`); the model within it as today.
- Out of credit (§1) → mark the provider out of credit, report it (`reportProviderState`), and retry the same call
  on the next provider at the same tier. Tool runner (OpenHands): the run's LLM is rebuilt with the next provider
  from the next step; a step already sent is retried once.
- A marked provider is tried again after 30 minutes, or at once on `PROVIDERS_CHANGED` (top-up, key replaced).
- All out of credit → the agent stops the work and raises an attention item for the tenant owner ("AI credit ran
  out: buy mana or check {provider}"), as with the budget cap today.
- Each call reports `part` with its cost (chat = a message turn; task = task loop and tool runner; memory = memory
  extraction, consolidation and embeddings), so own-key spend is broken down the same way in the agents' reports.

### 3.4 Embeddings: same order and fallback

- Embeddings go through the same model adapters as other calls (`PlatformAdapter` included), in the same provider
  order, with the same out-of-credit fallback.
- One limit chat calls don't have: an agent's memory is searchable only with vectors from **one embedding model**
  (the one it was set up with, `memory-settings-plan.md` §1). So fallback is to the next provider in order **that
  serves the same model**, never to another model:
  - `text-embedding-3-small` (agent's model) → Platform tokens → own OpenAI key → company LiteLLM proxy if it lists it.
  - `gemini-embedding-001` → Platform tokens → own Gemini key → …
- The embedding setting therefore names a **model**, not a provider: "Your AI provider" becomes "AI provider" with
  the models any set-up provider serves (`PROVIDER_EMBED_MODELS` ∪ the platform catalog's embedding models ∪ LiteLLM
  names). `SettingsMemoryEmbedding.provider` is kept for existing records but no longer picks the provider.
  Local (`multilingual-e5-small`) is unchanged and never charged.
- No provider serving the model has credit: new memory entries are saved without vectors and queued; recall uses
  the vectors already stored; the queue is embedded when credit returns (`PROVIDERS_CHANGED`). The agent's Memory tab
  shows "N entries waiting for embeddings".
- Embedding calls are tagged `part:memory`.

### 3.5 Pay a monthly bill

1. On `INVOICE_DAY` a job issues last month's bill: `TenantBill` ISSUED with its lines frozen (agents, computers,
   platform storage, VAT at `VAT_RATE`), amount in VND at `QUOTE_RATIO` on the issue day.
2. A bill of 0 (e.g. only own-key usage, no charges) is issued as PAID; nothing to transfer.
3. The tenant owner gets an attention item "Bill #11 is due: 135,000₫" linking to the bill.
4. **Pay** on the bill → backend creates the payment with the payment service (once per bill; Pay again shows the
   same QR) → same QR dialog as §4.2 → `payment.paid` → bill PAID, `paidAt`, VAT e-invoice issued, attention closed,
   realtime `BILL_UPDATED`.
5. A transfer the payment service doesn't match to the bill (wrong memo or amount) leaves it Due; the platform admin
   marks it paid by hand (payment service `mark-paid`).

### 3.6 Unpaid bill: restricted after 7 days

- Due date = issue day + 7 days, shown on the bill and in the attention item ("due 8 Dec").
- Until the due date nothing changes: agents keep working and use mana and own keys as usual.
- Day 5: the attention item is raised again ("Bill #11 is due in 2 days; then agents stop and the company becomes
  read-only until it's paid").
- Day 7, still unpaid: the company is **restricted** (`Tenant.restrictedAt`, set by the bill job). Unlike the admin's
  suspension (`Tenant.suspended`) the company can still see everything and pay; nothing else changes until it pays.

  | Who | Allowed | Refused (`BILL_OVERDUE`, 402) |
  |---|---|---|
  | Tenant owner (console) | Sign-in; every read (GET); billing reads and writes: bills, Pay, mana balance, Buy mana, purchase status | Every other write: chat, projects, tasks, settings, hiring, computers, connectors, knowledge, uploads… |
  | Agents (runtime API, MCP, loop) | Their session check, to learn they are paused | Everything else, reads included: no work fetched, no writes |
  | Computers (`fleet-host`) | Heartbeat and status (so computers don't show as lost) | Agent key, setup and update requests |
  | Platform LiteLLM | | The company's team is blocked (`/team/block`): no mana is spent |

- **Agents stop.** The runtime gets `BILL_OVERDUE` (not `ACCESS_DENIED`, so it doesn't drop its session or keys),
  finishes nothing, sends nothing, and checks again every 5 minutes or on a `RESTRICTION_LIFTED` push. Work in
  progress resumes from where it stopped. Mana left is kept; it's usable again once paid.
- **Messages from outside** (Slack, Lark, email) keep arriving, are stored as usual and wait in the agents' queues.
  Queue pointers live at most 14 days (`agent-runtime-design.md` §3); when the restriction lifts, the sweeper re-sends
  a pointer for every message that arrived while restricted and has no live one, so nothing is lost.
- **Where it's enforced:** one backend guard ahead of the controllers: restricted company + console write not on the
  billing allow-list → refused; agent and host sessions checked in `AgentLoopService.caller` and
  `AgentRuntimeController` next to `tenant.suspended`.
- **Charges keep running** while restricted (agents and computers are still held; storage still used); they are on
  the next bill.
- The console shows a banner on every page: "Bill #11 is overdue: your agents are stopped and the company is
  read-only until it's paid. [Pay]". Write buttons are disabled with that reason, except billing.
- Paid (`payment.paid` or the admin marks it paid) → `restrictedAt` cleared if no other bill is overdue, the LiteLLM
  team unblocked, `RESTRICTION_LIFTED` pushed to the console and the agents.
- The admin console's tenant page shows "Restricted: bill #11 overdue since …". The admin's own suspension stays
  separate.

## 4. Screens

### 4.1 Settings → AI providers (replaces the fixed list)

The list is the order of use. Each card is one provider and holds all of it: how agents reach it, credit or key,
status, allowed models. Only providers that are set up are ranked; the others wait below.

```
AI providers                                                           [+ Add provider]
Agents use the first provider with credit left, the next only when it runs out.

┌──────────────────────────────────────────────────────────────────────────────────────┐
│ ⠿  1   ◆ Platform tokens                                  ● Active   [Buy mana]  [⋯] │
│        12,430 mana left  ▓▓▓▓▓▓▓▓░░░░  ≈ $12.43 of usage                             │
│        allowed  claude-sonnet-5-5  claude-haiku-5-5                   [Edit models] │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ ⠿  2   A  Anthropic · own key  sk-ant-…JgAA · added 1 Dec 2026   ● Valid  [Replace] [⋯]│
│        allowed  claude-opus-5-5  claude-sonnet-5-5  claude-haiku-5-5  [Edit models] │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ ⠿  3   O  OpenAI · own key  sk-…WxkA · added 1 Dec 2026  ● Out of credit [Replace] [⋯]│
│        allowed  no models yet                                         [Edit models] │
└──────────────────────────────────────────────────────────────────────────────────────┘

Not set up
  [ G  Google Gemini · own key   Add key ]   [ L  Your LiteLLM proxy   Add ]
```

- **Drag** by the handle `⠿` (or focus the handle and press ↑ / ↓ for keyboard users); the order saves on drop
  ("Order saved"); the numbers follow.
- Status badges: Active / Valid, Invalid key, **Out of credit** (reported by an agent in the last 30 min, or mana ≤ 0),
  Off.
- `⋯` holds Remove (and for Platform tokens: Purchases).
- Platform tokens card at 0 mana: "No mana yet" and **Buy mana** as the primary button.
- Mana under 10% of the last purchase: the bar turns hot, as the budget bar does.
- The Budget panel stays under the list, unchanged.

### 4.2 Buy mana (dialog)

```
Buy mana                                                         ✕
1,000 mana ≈ $1 of model usage. Mana doesn't expire.

 ( $1 )   ( $5 )   (•$10 )   ( $20 )
 1,000    5,000    10,000    20,000 mana
 26,000₫  130,000₫ 260,000₫  520,000₫        + VAT 8%

Prompts pass through the platform; nothing they contain is stored.

10,000 mana  260,000₫ · VAT 8%  20,800₫ · Total  280,800₫

                                   [Cancel]  [Pay 280,800₫ by bank transfer]
```

Then, in the same dialog:

```
Scan to pay                                                      ✕
 ┌────────┐   Bank       Vietcombank
 │  QR    │   Account    0123 456 789 · TAMIDI JSC
 │        │   Amount     280,800₫
 └────────┘   Memo       AF8K2M9Q   (copy)
⟳ Waiting for the transfer…  The QR is valid for 24 hours.
```

→ "10,000 mana added" and the card's balance updates.

### 4.3 Admin console → Settings → Platform tokens

```
Platform tokens                                                        [Save]
Default markup        [ 20 ] %      all providers without their own markup

Markup per provider
Anthropic             [    ] %      default (20%)
OpenAI                [    ] %      default (20%)
Gemini                [    ] %      default (20%)

Catalog                                                        [+ Add model]
claude-opus-5-5 · claude-sonnet-5-5 · claude-haiku-5-5 · text-embedding-3-small · text-embedding-3-large ·
gemini-embedding-001
```

- Markup: 0–500 %, whole numbers. An empty override falls back to the default.
- **Save** writes `cost_margin_config` to LiteLLM (`PATCH /config/cost_margin_config`), then reads it back
  (`GET`) and shows "Saved"; if LiteLLM refuses, nothing is saved on our side either.
- The catalog is the list of models tenants may pick for Platform tokens; each must be a model the LiteLLM serves
  (checked against `/model/info` on add).
- Each change is kept in `MarkupChange` (who, when, before, after) and listed under the form.

### 4.4 Company (/company): mana tile

A fifth tile in **At a glance**, after "Spend this month", shown once Platform tokens is added:

```
┌ MANA LEFT ─────────────┐
│ 12,430                 │
│ ≈ $12.43 · Buy mana    │
│ ▓▓▓▓▓▓░░░░░░           │
└────────────────────────┘
```

- Bar: mana left of the last purchase plus what was left before it; it turns hot under 10%, like the spend bar
  over the warning level. At 0 or below: "0", meta "Agents can't use Platform tokens · Buy mana".
- **Buy mana** opens the same dialog (§4.2) on this page.
- This is the low-balance signal: no email. When it runs out while agents need it, the attention item of §3.3
  ("AI credit ran out") is raised as well.
- `CompanyDetail` (the company page's DTO) gains `manaLeft?` and `manaRefill?` (the bar's full width); unset when
  the company hasn't added Platform tokens. The page refetches on `MANA_UPDATED`.

### 4.5 Billing (new menu item, after Settings)

**/billing**: the company's monthly bills, newest first (by id), 20 per page.

```
Billing                                              Mana left 12,430   [Buy mana]

#    Period        Platform charges   Mana used    Status
12   Dec 2026      $6.20 so far       7,570        In progress
11   Nov 2026      $5.40              18,210       Paid
10   Oct 2026      $3.10              4,002        Paid
                                                     ‹ 1 2 3 ›
```

**/billing/:id**: one month.

```
‹ Billing     Bill #11 · Nov 2026 (1–30 Nov)                     Paid 1 Dec 2026

Platform charges
  Agents         4 agents · 112 agent-days     $3.73
  Computers      2 computers · 60 days         $1.00
  Platform storage  1.6 GB avg, 1 GB free      $0.06
  VAT 8%                                       $0.38
  Total                                        $5.17          [Pay] when due

AI credits (platform tokens)
  Agent        Chat     Task     Memory   Total mana
  Lan          2,100    9,800    310      12,210
  Askii        900      4,600    500      6,000
  Total        3,000    14,400   810      18,210

  Mana bought this month  20,000 (2 purchases)
```

- Own-key spend (from the agents' reports) is a second, smaller table under the same columns when any agent used
  own keys, titled "Your keys (reported by agents, not billed)".
- The running month is projected live (`projectMonth`); past months are frozen when issued.
- Status: In progress (running month), **Due** (issued, unpaid: Pay button), Paid (date). The list shows Due in the
  hot color.

## 5. Data

**AiProvider**: `type` gains `PLATFORM`; new `priority` (int, unique per company, 0 first). Migration: existing
providers get priority in the current display order (Anthropic, OpenAI, Gemini, LiteLLM). PLATFORM rows have no
`secret` / `keyMask`.

**PlatformAgentKey** (new, backend-only): `tenantId`, `agentId` (unique; the LiteLLM `key_alias`), `tokenHash`
(LiteLLM's hash, for block), `keyCipher` (the key, encrypted with `SECRET_ENCRYPTION_KEY`), `blocked`.

**ManaPurchase** (new): `tenantId`, `usdCents`, `mana`, `amountQuote` (VND before VAT), `vatRate`, `vatQuote`, `totalQuote`, `paymentRef`
(unique), `status` (PENDING / PAID / EXPIRED), `paidAt`, `syncedAt`, `expiresAt`, `invoiceId`.

**Tenant**: `manaBought` (sum of PAID purchases), `manaUsed` (from LiteLLM, updated by the usage job and after
each sync), `manaUsedAt`, `litellmTeamAt` (the team exists; its id is the tenant id).

**AiUsageDay** (new): `{ tenantId, agentId, day, part, mana }`, unique per (tenantId, day, agentId, part), read
from LiteLLM's daily tag activity (LiteLLM gives tag × key, not × model too).

**OwnKeyUsageDay** (new): `{ tenantId, agentId, day, part, microUsd }`, same key, for the company's own keys (and
its own LiteLLM proxy), which the platform never sees: each agent adds its spend by part, at list price, to its
status report (`ownKeySpend`, millionths of a USD), and the backend adds it to the day's rows.

**SystemSetting**: `MANA_MARKUP_PCT` (default markup), `MANA_PROVIDER_MARKUP` (`{ anthropic?: pct, openai?: pct, gemini?: pct }`).

**PlatformModel** (new): the platform catalog: `model` (unique, LiteLLM model name), `kind` (CHAT / EMBEDDING), `enabled`.

**MarkupChange** (new): `adminEmail`, `provider` (unset = the default), `beforePct`, `afterPct`, `at`.

**Tenant** (billing): `restrictedAt` (set when a bill is 7 days overdue, cleared when no bill is overdue).

**TenantBill** (new): `tenantId`, `periodStart`, `periodEnd`, `status` (OPEN / ISSUED / PAID), `lines` (snapshot of
agents, computers, storage, VAT, total), `totalCents`, `manaUsed`, `amountQuote`, `vatQuote`, `totalQuote` (VND, issue day), `issuedAt`, `dueAt` (issue + 7 days), `paidAt`, `paymentRef` (set at the first Pay). OPEN for the
running month; issued on `INVOICE_DAY` by a job from `projectMonth` + `MemoryUsage`.

## 6. API

| Method | Path | What |
|---|---|---|
| PUT | `/company-settings/ai-provider-order` | `{ types: AiProviderType[] }`, the full order; returns `SettingsAi` |
| PUT | `/company-settings/ai-providers/PLATFORM` | add Platform tokens (no key or URL; `models` ⊆ the catalog) |
| GET | `/billing/mana` | balance, packs with VND amounts, payments open or not |
| POST | `/billing/mana/purchases` | `{ usd: 1 \| 5 \| 10 \| 20 }` → purchase + QR info |
| GET | `/billing/mana/purchases/:id` | status, polled while the QR is open |
| GET | `/company/bills?page=` | bills, id desc |
| GET | `/company/bills/:id` | one bill with agent × part mana and charges |
| POST | `/company/bills/:id/pay` | QR for a due bill (same flow) |
| admin | `GET/PUT /admin/platform-tokens` | default and per-provider markup, and the catalog; PUT writes LiteLLM's cost margin |
| admin | `POST/DELETE /admin/platform-models[/:model]` | add or remove a catalog model |
| runtime | `GET providers` | in priority order, each with `priority`; PLATFORM with the LiteLLM URL and the agent's own `key` |
| runtime | `reportProviderState` | `{ type, outOfCredit }` |
| runtime | spend report | `spendCents` gains a `parts` breakdown |

`SettingsAiProvider` gains `priority`, `outOfCredit`, and for PLATFORM `manaLeft`, `manaBought`.

## 7. Work, in order

1. **LiteLLM (existing):** check its version has team budgets, tag spend and daily activity; set the launch catalog,
   the platform's provider keys and no prompt logging; set the GitHub variable `LITELLM_URL` and secret `LITELLM_MASTER_KEY` per environment.
   Test once: a team with a small `max_budget` and a 20% global margin; check `/team/info` spend includes the margin and
   the call after the budget is refused with `budget_exceeded`.
2. **Backend:** `LitellmClient` (team, key, info, daily activity); `PLATFORM` type + `priority` + migration;
   order endpoint; `PlatformAgentKey` at add / Give computer / delete.
3. **Payment:** `ManaPurchase`, `ManaService`, webhook routing, sync and expiry jobs, VAT invoice; `VAT_RATE`
   fallback 10 → 8 (`admin-controller.ts`) and set to 8 by migration where unset.
4. **Runtime:** `PlatformAdapter` (OpenAI-compatible via LiteLLM, sends tags), ordered selection, out-of-credit
   detection per adapter, fallback, `part` on every call.
5. **Console:** AI providers list with drag order, Platform tokens card, Buy mana dialog; Billing list and detail; i18n
   (en, vi).
6. **Usage and bills:** `AiUsageDay` job, `TenantBill` issue job, admin console: Settings → Platform tokens
   (default and per-provider markup, written to LiteLLM's cost margin; catalog) and tenants' mana.
7. **Docs:** `ai-agent-fleet-design.md` §14/§14a, `encryption-plan.md` §1 (opt-in gateway).

## 8. Open questions

None. Before launch: check the catalog's model ids against what the platform's provider accounts serve.
