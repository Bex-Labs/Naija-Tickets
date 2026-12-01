# Naija-Ticket AI progress

## Phase 1 — foundation

Implemented the provider-neutral Responses transport (Groq GPT-OSS 120B), validated function registry and bounded runner; protected streaming chat and private history endpoints; organiser chat UI with suggested prompts/history/stop/reload/error states; additive RLS-protected conversation/message/usage/audit migration with account-wide quotas and turn leases.

Files: `lib/ai/{client,contracts,stream,provider.server,agents,tools,runner,store.server,http}.ts`, `app/api/ai/**`, `components/naija-ticket-ai.tsx`, organiser workspace navigation, `.env.example`, `20261201012106_naija_ticket_ai_foundation.sql`, two foundation test files and these docs. The original unused client stub was adapted; existing Groq/Zod package changes were preserved.

Verification: 7/7 targeted tests passed; TypeScript passed. Actual synthetic Groq Chat Completions connection and Responses streaming/function calling passed using the owner's configured key, with no business data. Vercel production build passed (27.70 seconds).

Production database, payment infrastructure, deployment and existing private environment files unchanged. Feature disabled by default. Applying the migration and enabling the server flag remain activation steps, requiring explicit production approval. Actual authenticated browser/history acceptance cannot run against production without that migration; local mocked UI checks and DB fixtures are used instead.

## Phase 2 — read-only organiser intelligence

Completed after the passing Phase 1 checkpoint. Added `lib/ai/organiser-tools.ts`, `organiser-tools.server.ts`, the second additive migration `20261201013419_naija_ticket_ai_organiser_tools.sql`, organiser tool unit/SQL tests and Recharts/CSV artifacts in the chat UI. Tools retrieve event summaries, advisory group-aware ticket availability, verified sales/comparison reports, recorded payment summaries and existing authorised public hosted links. No event, checkout, refund, payout or payment function was changed.

Final verification (1 December 2026):

- **414/414 full regression tests passed**, including **13 new AI tests**. Real PostgreSQL fixtures exercised cross-organiser IDs, member/staff denial, RLS, forged writes, revoked memberships, daily/request quotas, lease recovery, immutable audits, group admissions, refund-adjusted revenue and read-only transaction execution.
- TypeScript and targeted lint passed; Vercel production build passed (48.31 seconds); Git whitespace check passed.
- Actual Groq connection, Responses streaming/function calling and the completed adapter/tool loop passed with synthetic capabilities-only requests. No organiser/business data was sent during those checks.
- Actual React chat component tested in a temporary local UI fixture with synthetic responses: suggested prompts, streaming/loading, chart/table rendering, new conversation, reload/history selection and 390px mobile width with no horizontal overflow. Temporary preview stopped. This does not claim a production-authenticated end-to-end test.
- Provider errors and client disconnects tested: no false success event, aborted/failed turn recorded, unused output not persisted as a completed answer. Deadline propagated into tool/database work; cleanup can finish after cancellation.
- Existing user-installed Groq/Zod package changes preserved; no new installation. Existing `.env.local` and payment configuration unchanged.

Remaining: explicit approval to apply both migration files to the selected hosted database, review deployment security advisors, configure `NAIJA_AI_ENABLED=true` and deploy, then run the documented two-account authenticated browser acceptance. Until then the feature fails closed and normal ticket functionality remains independent. Customer, support, marketing, dedicated finance and admin agents remain disabled. Future write operations are not implemented and require a separate confirmation design.

Full setup, endpoint contracts, data/usage limits and acceptance checklist: `docs/naija-ticket-ai.md`.

Credential exposure check: 77 public production files scanned against four configured private secret values; **zero matches**. Secret values were not printed or written to a diagnostic file.
