# Naija-Ticket AI

Foundation and read-only Event Organiser Agent, implemented in the existing application. The UI is **Organiser workspace → Naija-Ticket AI**. Future buyer/support/marketing/financial/admin agents are listed in the registry but disabled; they have no tools or routes.

## Provider and dependencies

The owner already installed `groq-sdk` (^1.6.0) and `zod` (^4.6.7). These package/lockfile changes were preserved; no dependency was installed by this implementation. Recharts, Supabase JS, Lucide and the existing Button component are reused. `lib/ai/client.ts` was an unused, unauthenticated single-message Chat Completions stub; it is now lazy server-only provider configuration. No module creates a Groq client at import time.

The TypeScript adapter uses native fetch against Groq's OpenAI-compatible **Responses API**, not the OpenAI-hosted service. The installed Groq SDK does not expose Responses, so adding another SDK is unnecessary. Only `groq` + `openai/gpt-oss-120b` is currently enabled. A future provider implements the small `AiProvider` interface. Provider reasoning is discarded; the app stores only user-facing text, backend artifacts and usage counts. Server history is supplied on each call; no provider-managed conversation ID is trusted. Unsupported Groq fields (`store`, `previous_response_id`, etc.) are not sent.

References: https://console.groq.com/docs/responses-api and https://console.groq.com/docs/tool-use/local-tool-calling . Synthetic API verification passed on 1 December 2026.

## Server environment

```dotenv
NAIJA_AI_ENABLED=false
AI_PROVIDER=groq
AI_MODEL=openai/gpt-oss-120b
GROQ_API_KEY=YOUR_PRIVATE_GROQ_KEY
```

Keep the owner's existing key; never commit it, put it in a `NEXT_PUBLIC_`/`VITE_` variable, or paste it in chat. The existing Supabase URL/publishable/service-role settings and validated APP_URL are reused. `APP_URL` is used only to construct existing public hosted links. No new payment/provider key is required. Private environment files were not changed. Add the same private configuration to the Naija Tickets Vercel project's runtime environment before an approved deployment. Keep the feature disabled until both migrations and acceptance checks pass.

## Additive migrations — NOT applied to production

1. `20261201012106_naija_ticket_ai_foundation.sql`: AI conversations, messages, request/token reservations and tool audits; owner/member RLS; service-only, fixed creation/turn/audit functions.
2. `20261201013419_naija_ticket_ai_organiser_tools.sql`: one read-only, allowlisted organiser projection. Requires the existing integration lifecycle, ticket snapshots, organiser analytics and single-project testing migrations already present in this repository.

The SQL was exercised in isolated PGlite/PostgreSQL fixtures using the existing migrations and real ticket reservation/issuance functions. No database reset, production schema/data mutation, Paystack request, payout sync or deployed setting change was performed. Production application of these two files requires the owner's explicit approval; preview them before applying in order. Run Supabase advisors against the chosen deployment after installation, then verify RLS with two accounts. No hosted advisor scan can validate an unapplied migration; local tests inspect actual policies and function privileges instead.

## HTTP contract

All routes require the existing confirmed Supabase bearer session. Admin cookies, integration API keys, anonymous sessions, customer-only accounts and event-entry assignments do not confer organiser AI access. Authority comes from database memberships, not editable `user_metadata`. Cross-origin browser requests are rejected. Responses use private/no-store caching.

| Endpoint | Purpose |
|---|---|
| `GET /api/ai/conversations` | Current authorised organiser choices, own conversations, enabled/reason status. |
| `GET /api/ai/conversations/{uuid}` | Own conversation and up to 200 messages; current membership required. |
| `POST /api/ai/chat` | JSON `{organiserId, conversationId?, message}`; 1–2,000 characters, strict extra-field rejection, max 10KB body. Creates a conversation on first send. |

Chat returns SSE `data: {type,...}\n\n` frames: `conversation` (id), `status` (text), `delta` (text), `artifact` (backend chart/CSV), `done` (persisted messageId), or `error` (safe message). Browser return parameters and client messages cannot impersonate a tool/system/assistant result. Only stored server history is forwarded. `done` is emitted only after the final answer is saved. Failed/aborted partial answers are removed from the UI and are not stored as completed assistant messages; reload the conversation to see persisted messages.

Errors before streaming use `{error, code}` with 400/401/403/404/409/413/415/429/503. Provider errors and secrets are never echoed. 503 can mean disabled feature, missing migration or provider outage. There is no automatic retry of an AI turn; it could incur additional usage. Stop/disconnect/timeouts abort the model request and conservatively charge the reserved budget.

## Tools and deterministic finance

| Function tool | Reused data / limits |
|---|---|
| `get_agent_capabilities` | Read-only scope; no additional agents or writes. |
| `list_my_events` | Selected organiser only, 25 events maximum per projection; total/truncated explicitly returned. No descriptions, contacts or venue addresses. |
| `get_ticket_availability` | One owned event, <=50 active tiers; existing `integration_ticket_snapshot` handles early-bird limits, group packages, admission counters and expired holds. Advisory stock, not a reservation. |
| `get_sales_report` | Existing `organiser_sales_analytics`; selected organiser and <=10 explicit event IDs, or all with bounded displayed rows. Metric: revenue, admissions, inventory. |
| `get_payment_summary` | Recorded verified NGN totals grouped by Live/Test/unknown provider environment, completed refunds and order status counts. No reconciliation or settlement claim. |
| `get_hosted_ticket_links` | Existing enabled Live public links only, active/unremoved/unsuspended integrations, current event grants and current integration-manager permission. Respects the deployment's hosted-link enable flag. Never creates a link or returns private session access URLs. |

Tools recheck membership in TypeScript and again inside the fixed SQL projection. Foreign or hidden Test event IDs fail, even when an event is public. Every tool call is audited before/after; denied/malformed/unknown tools are audited without raw arguments or result data. No tool accepts SQL, an external URL, a user ID, an organiser ID, arbitrary table/column names or write actions.

Money remains integer kobo in SQL and exact string/BigInt values in reports. Backend code formats naira, computes rankings/gaps/ties and builds chart/CSV artifacts. Charts use deterministic numeric naira for revenue axes, with exact formatted labels; exported revenue amounts are explicitly labelled kobo. CSV neutralises spreadsheet formulas in event labels. Truncated event displays are labelled and rankings are explicitly scoped to displayed events. The model explains/recommends; it does not calculate authoritative financial figures or make forecasts.

Ticket revenue is discounted revenue minus completed refunds on verified paid/partially-refunded orders, excluding service fees. Issued admissions include reserved group slots (not just group-package counts); refunded/cancelled tickets are excluded. Hidden Test event copies are excluded. Historical main-site Paystack Test orders that are already included by the existing organiser dashboard can still be included in its sales metric; the report states this explicitly. Payment summaries separately label provider mode and must not be interpreted as bank balances or paid-out funds. No payout endpoint is called because its GET performs reconciliation writes.

## Safety and operating limits

- Database RLS permits history reads only to its author while they remain a member of that organiser. Another member of the same organisation cannot read that chat. Direct browser writes to conversations/messages/turns/audits are denied.
- Service-only functions recheck user ownership/membership, have fixed search paths and revoke execution from PUBLIC, anon and authenticated. The server supplies the verified user identity; the model never controls it.
- One active turn per account (across organiser workspaces), 75-second crash-recovery lease; request generation timeout 45 seconds, Vercel route max 60 seconds.
- 8 turns/minute, 100/day and 900,000 conservatively charged tokens/day per account (UTC). Each turn reserves 90,000; successful measured usage releases unused capacity. Failed/unknown/aborted usage retains the reservation to prevent retry abuse. Quotas are in PostgreSQL, not process memory.
- Max 3 model requests/turn, 6 tool calls, 1,500 output tokens/request, 28KB serialized provider request, 12 history messages/10,000 context characters. A reservation bounds the worst-case serialized request bytes plus output token budgets over all three rounds. Oversized context/results fail closed and ask for a narrower question.
- Max 100 conversations/account and 200 stored messages/conversation. No automatic deletion is introduced. Before a broader rollout, agree a history/audit retention policy and operator cleanup procedure. Operators can query `ai_turns`/`ai_tool_audits` privately for usage/failures; these are not sent to Groq.
- Common credential/email/phone/identifier patterns are redacted from provider-bound user/history text. Redaction is defensive, not a promise to identify every kind of personal information. User UI advises against sharing secrets. Tool projections omit buyer/attendee contacts, QR/claim tokens, bank details, NIN/CAC, raw verification data and provider references. Event titles remain untrusted labels; React renders all model text as plain text, not HTML.
- Prompts are not authorization. Denying arbitrary SQL, network fetches, role escalation and writes in backend code remains the security boundary even if a model follows injected instructions.
- No write tool exists. Future write agents need a separate reviewed confirmation-token flow bound to user, tenant, exact action/payload, expiry and single use; a model saying “confirmed” is insufficient.
- Use Groq project spend limits/monitoring as an additional platform-wide spending control. Provider outages or quota limits do not affect normal ticket checkout.

## Tests and manual acceptance

Run `npm test`, `npx tsc --noEmit --incremental false`, the targeted AI lint check and `VERCEL=1 npm run build`. The production build must not expose private keys in static assets. Dedicated tests cover strict inputs, cross-origin/role spoofing, malformed/unknown tools, cross-organiser access, staff denial, revoked access, RLS, forged assistant/audit writes, lease recovery, request/daily token quotas, fragmented streams, dropped reasoning, provider failures/disconnects, deterministic charts/CSV and real SQL group/refund/inventory aggregates. Read-only SQL tools are also tested inside a read-only transaction.

After approved activation on an isolated/non-production database:

1. Sign in as organiser A → Naija-Ticket AI. Ask for event overview, stock, sales, comparison chart, existing hosted links and recorded payments.
2. Confirm chart/table/CSV values match dashboard data and that refunds/holds/group admissions are correctly represented.
3. Reload, select prior history, open a new chat, stop a response, test a provider outage, and check safe errors/recovery.
4. Sign in as organiser B and verify A's conversation/event IDs are denied. Repeat with a customer and event-entry account; no organiser authority should be granted.
5. Revoke a membership and confirm history/tools stop working. Disable an integration and confirm its links disappear. No tool should create a new link or change stock/orders/payments.
6. Test desktop and mobile widths and keyboard submission (Enter sends; Shift+Enter inserts a line).
7. Inspect private usage/audit rows and runtime logs without exporting prompt data. Run deployment security advisors and obtain production enable/deployment approval separately.

## Remaining activation boundary

Code/fixtures/provider protocol can be verified locally. The actual authenticated app-to-Supabase-history-to-Groq flow with real organiser data is deliberately **not claimed as completed** while the owner has prohibited production database changes. Both migration files are prepared for review. No production migration, deployment, key rotation or feature enablement was performed.
