# Naija-Ticket AI implementation plan

Date: 1 December 2026. Scope: foundation, then read-only organiser intelligence. No production migration or deployment is authorised by this implementation.

## Repository review

- Vinext 1.0.0-beta.5 implements the Next.js route/component conventions; Vite/Nitro builds the Vercel Node 24 runtime. Preserve this architecture.
- `lib/ai/client.ts` is an unused basic Groq Chat Completions stub. The owner installed `groq-sdk` and `zod`, and configured private Groq settings. Preserve those dependencies and use Groq's Responses-compatible endpoint with `openai/gpt-oss-120b`.
- `getAuthenticatedUser` verifies Supabase bearer tokens through Auth; `accountFetch` attaches and refreshes the current browser session. Admin authentication is separate. Organiser access comes from `organiser_memberships`, not editable auth metadata.
- Events, ticket types, holds, orders, payments, refunds, issued tickets and group slots already exist. Money is integer kobo. Payment verification/issuance and admission counts remain unchanged.
- Reuse `organiser_sales_analytics(uuid)` for verified ticket revenue (discounts/refunds accounted for), sold admissions and current holds. Filter the returned events by the explicitly authorised organiser and exclude hidden Test data. The payout GET route reconciles with Paystack and is therefore unsuitable for a read-only agent.
- Existing public hosted links are in `integration_hosted_links`; retrieve only enabled Live links with active integrations, grants and integration-manager permission. Never return secret API keys, checkout access capabilities, bank accounts, purchaser contacts or payment verification payloads.
- Existing emerald/cream/plum design, Button/Input components, Lucide icons and Recharts are reusable. Mount the chat in organiser navigation; future customer/admin agents remain disabled.
- Existing embedded PostgreSQL (PGlite) migration fixtures and Node tests can exercise real SQL and RLS without contacting production.

## Phase 1: foundation

1. Add provider-neutral Responses transport, bounded SSE parser, validated function-call registry, organiser agent definition and explicit disabled future agent IDs.
2. Add bearer-authenticated, same-origin chat and history endpoints. Server-owned history only; clients cannot supply system prompts, tool results, user IDs or roles.
3. Add additive AI conversation/message/turn/audit tables with RLS, organiser membership checks, immutable audit records and service-only budget/lease functions. Use a user-scoped client for history; use the server client only for fixed, authorised RPCs.
4. Add durable per-account request/token reservations, one active turn per account, bounded history/context/tools/output/duration and safe error handling. Persist token counts, never provider reasoning or credentials. Abort safely on disconnect; charge reserved budget on unknown/failed usage.
5. Add responsive streaming chat with suggested prompts, accessible loading/error/stop states and history. AI remains disabled until explicitly configured and its migration installed.
6. Test provider streaming, malformed/unknown tools, limit enforcement, auth and conversation isolation before Phase 2.

## Phase 2: read-only organiser tools

1. Add fixed SQL/TypeScript tools for event summaries, ticket availability, verified sales, performance comparison, recorded payment summaries and already-created public hosted links.
2. Verify membership and event scope in the database at every invocation. No arbitrary SQL or external URL fetching. No writes to event/order/payment/payout systems and no automatic reconciliation.
3. Produce deterministic chart/report artifacts from backend totals; present tables/charts and downloadable CSV independently of model prose. The model may explain/recommend but must not invent or calculate financial figures.
4. Test two organisers, customer/staff denial, revoked access, discounts/refunds, Test exclusion, link permissions, chart values and end-to-end mocked provider orchestration.

## Acceptance and activation

Run targeted tests per phase, then the existing test suite, TypeScript and production build. Verify the actual Groq transport using only a minimal synthetic prompt; do not send business data without an authenticated user request. Document modified files, endpoints, env flags, limits and testing evidence. Applying the additive migration to production and enabling/deploying the feature require separate explicit approval. Future writes require a separate server-bound confirmation design; no write tool exists in this release.
