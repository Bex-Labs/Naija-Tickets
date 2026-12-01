import { getSupabaseAdminClient } from '../supabase/server.ts';
import {
  aiQuerySignal,
  databaseAiError,
  type AiStore,
} from './store.server.ts';
import { AiError } from './contracts.ts';
import { formatKobo } from './organiser-tools.ts';
import { minimiseAiText } from './runner.ts';
export async function readOrganiserAiData(
  store: AiStore,
  org: string,
  kind: string,
  args: Record<string, unknown>,
) {
  await store.assertMembership(org);
  if (!['events', 'availability', 'sales', 'payments', 'links'].includes(kind))
    throw new AiError(403, 'TOOL_DENIED', 'This report is not allowed.');
  const { data, error } = await getSupabaseAdminClient()
    .rpc('ai_read_organiser', {
      p_user: store.identity.userId,
      p_org: org,
      p_kind: kind,
      p_events: args.eventIds,
    })
    .abortSignal(aiQuerySignal(store.signal));
  if (error) throw databaseAiError(error);
  const report = data as { data: unknown; [key: string]: unknown };
  // Only a validated public origin may be used to construct shareable URLs.
  if (kind === 'links') {
    let origin: URL;
    try {
      origin = new URL(process.env.APP_URL || '');
    } catch {
      throw new AiError(
        503,
        'INVALID_APP_URL',
        'The public app address is not configured.',
      );
    }
    if (
      origin.username ||
      origin.password ||
      origin.search ||
      origin.hash ||
      origin.pathname !== '/' ||
      (origin.protocol !== 'https:' &&
        !(
          origin.protocol === 'http:' &&
          ['localhost', '127.0.0.1'].includes(origin.hostname)
        ))
    )
      throw new AiError(
        503,
        'INVALID_APP_URL',
        'The public app address is invalid.',
      );
    if (process.env.INTEGRATIONS_HOSTED_LINKS_ENABLED !== 'true')
      return {
        ...report,
        data: [],
        note: 'Hosted checkout links are disabled on this deployment.',
      };
    report.data = (report.data as { publicId: string; title: string }[]).map(
      (link) => {
        if (!/^nt_link_[a-f0-9]{32}$/.test(link.publicId))
          throw new AiError(503, 'INVALID_REPORT', 'Invalid hosted link.');
        return {
          ...link,
          title: minimiseAiText(link.title),
          url: `${origin.origin}/checkout/link/${link.publicId}`,
        };
      },
    );
  }
  if (kind === 'availability')
    report.data = (report.data as { priceKobo: string; name: string }[]).map(
      (t) => ({
        ...t,
        name: minimiseAiText(t.name),
        price: formatKobo(t.priceKobo),
      }),
    );
  if (kind === 'events')
    report.data = (report.data as { title: string }[]).map((e) => ({
      ...e,
      title: minimiseAiText(e.title),
    }));
  if (kind === 'payments') {
    const summary = report.data as {
      verifiedByEnvironment: Record<string, string>[];
    };
    summary.verifiedByEnvironment = summary.verifiedByEnvironment.map(
      (group) => ({
        ...group,
        collected: formatKobo(group.collectedKobo),
        completedRefunds: formatKobo(group.completedRefundsKobo),
        recordedNet: formatKobo(group.recordedNetKobo),
      }),
    );
  }
  return report;
}
