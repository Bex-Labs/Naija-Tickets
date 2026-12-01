import { z } from 'zod';
import { AiError, type AiArtifact } from './contracts.ts';
import type { AiTool, ToolContext } from './tools.ts';
import { capabilitiesTool } from './tools.ts';
import { minimiseAiText } from './runner.ts';
const ids = z
  .array(z.uuid())
  .max(10)
  .refine((values) => new Set(values).size === values.length);
const eventIdsSchema = z.object({ eventIds: ids }).strict();
const eventParameters = {
  type: 'object',
  properties: {
    eventIds: {
      type: 'array',
      items: { type: 'string', format: 'uuid' },
      maxItems: 10,
      description:
        'Authorised event UUIDs; empty means all events in the selected organiser workspace.',
    },
  },
  required: ['eventIds'],
  additionalProperties: false,
};
const numberString = z
  .string()
  .regex(/^\d{1,16}$/)
  .refine((value) => BigInt(value) <= BigInt(Number.MAX_SAFE_INTEGER));
const salesSchema = z.object({
  kind: z.literal('sales'),
  asOf: z.string(),
  currency: z.literal('NGN'),
  totalEvents: z.number(),
  truncated: z.boolean(),
  data: z.object({
    basis: z.string(),
    totals: z.object({
      ticketsSold: numberString,
      revenueKobo: numberString,
      remainingAdmissions: numberString,
      heldAdmissions: numberString,
    }),
    events: z
      .array(
        z.object({
          eventId: z.uuid(),
          title: z.string(),
          ticketsSold: numberString,
          revenueKobo: numberString,
          remainingAdmissions: numberString,
          heldAdmissions: numberString,
        }),
      )
      .max(25),
  }),
});
export function formatKobo(value: string) {
  if (!/^\d+$/.test(value))
    throw new AiError(
      503,
      'INVALID_REPORT',
      'The report contains an invalid amount.',
    );
  const amount = BigInt(value);
  return `₦${(amount / BigInt(100)).toLocaleString('en-NG')}.${(amount % BigInt(100)).toString().padStart(2, '0')}`;
}
function csvCell(value: string) {
  const safe = /^[\s]*[=+\-@]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}
export function salesReport(
  raw: unknown,
  metric: 'revenue' | 'admissions' | 'inventory' = 'revenue',
) {
  const parsed = salesSchema.safeParse(raw);
  if (!parsed.success)
    throw new AiError(
      503,
      'INVALID_REPORT',
      'The sales report could not be verified.',
    );
  const s = parsed.data;
  const key =
    metric === 'revenue'
      ? 'revenueKobo'
      : metric === 'admissions'
        ? 'ticketsSold'
        : 'remainingAdmissions';
  const rows = s.data.events.map((e) => ({
    eventId: e.eventId,
    label: minimiseAiText(e.title),
    value: metric === 'revenue' ? Number(e[key]) / 100 : Number(e[key]),
    display:
      metric === 'revenue'
        ? formatKobo(e[key])
        : BigInt(e[key]).toLocaleString('en-NG'),
  }));
  // Rankings, sums, gaps and ratios are calculated here, never by the model.
  const ranking = [...s.data.events].sort((a, b) =>
    Number(BigInt(b[key]) - BigInt(a[key])),
  );
  const leader = ranking[0];
  const runnerUp = ranking[1];
  const artifact: AiArtifact = {
    title: `${metric === 'revenue' ? 'Ticket revenue (NGN)' : metric === 'admissions' ? 'Admissions sold' : 'Remaining admissions'}${s.truncated ? ' · first 25 events' : ''}`,
    metric,
    rows,
    csv: [
      `Event,${metric === 'revenue' ? 'Revenue (kobo) — NGN' : metric}`,
      ...s.data.events.map(
        (event) => `${csvCell(minimiseAiText(event.title))},${event[key]}`,
      ),
    ].join('\r\n'),
  };
  return {
    data: {
      ...s,
      data: {
        ...s.data,
        totals: {
          ...s.data.totals,
          revenue: formatKobo(s.data.totals.revenueKobo),
        },
        events: s.data.events.map((e) => ({
          ...e,
          title: minimiseAiText(e.title),
          revenue: formatKobo(e.revenueKobo),
        })),
        comparison: leader
          ? {
              metric,
              scope: s.truncated
                ? 'Displayed events only; not a complete workspace ranking'
                : 'All selected events',
              leader: {
                eventId: leader.eventId,
                title: minimiseAiText(leader.title),
              },
              gapToSecond: runnerUp
                ? metric === 'revenue'
                  ? formatKobo(
                      (BigInt(leader[key]) - BigInt(runnerUp[key])).toString(),
                    )
                  : (BigInt(leader[key]) - BigInt(runnerUp[key])).toString()
                : null,
              tiesForFirst: s.data.events.filter((e) => e[key] === leader[key])
                .length,
            }
          : null,
      },
    },
    artifact,
  };
}
async function read(
  context: ToolContext,
  kind: string,
  input: { eventIds: string[] },
) {
  if (!context.read)
    throw new AiError(
      503,
      'TOOLS_UNAVAILABLE',
      'Organiser tools are unavailable.',
    );
  return context.read(kind, input);
}
function dataTool(name: string, kind: string, description: string): AiTool {
  return {
    definition: {
      type: 'function',
      name,
      description,
      parameters: eventParameters,
      strict: true,
    },
    schema: eventIdsSchema,
    async execute(input, context) {
      return {
        data: await read(context, kind, input as { eventIds: string[] }),
      };
    },
  };
}
export const organiserTools: AiTool[] = [
  capabilitiesTool,
  dataTool(
    'list_my_events',
    'events',
    'List only this organiser’s events, names, dates, city and status. Read this first to get authorised event IDs. No descriptions or personal details.',
  ),
  {
    definition: {
      type: 'function',
      name: 'get_ticket_availability',
      description:
        'Get current server-priced ticket packages and remaining admissions for one authorised event. Group packages and early-bird availability use the existing checkout snapshot. Availability is advisory.',
      parameters: {
        type: 'object',
        properties: { eventId: { type: 'string', format: 'uuid' } },
        required: ['eventId'],
        additionalProperties: false,
      },
      strict: true,
    },
    schema: z.object({ eventId: z.uuid() }).strict(),
    async execute(input, context) {
      return {
        data: await read(context, 'availability', {
          eventIds: [(input as { eventId: string }).eventId],
        }),
      };
    },
  },
  {
    definition: {
      type: 'function',
      name: 'get_sales_report',
      description:
        'Get deterministic verified sales/revenue totals, event performance, comparison rankings and a chart/CSV report. Use this for financial figures, comparisons and data-based recommendations. Does not predict sales.',
      parameters: {
        ...eventParameters,
        properties: {
          ...eventParameters.properties,
          metric: {
            type: 'string',
            enum: ['revenue', 'admissions', 'inventory'],
          },
        },
        required: ['eventIds', 'metric'],
      },
      strict: true,
    },
    schema: eventIdsSchema
      .extend({ metric: z.enum(['revenue', 'admissions', 'inventory']) })
      .strict(),
    async execute(input, context) {
      const args = input as {
        eventIds: string[];
        metric: 'revenue' | 'admissions' | 'inventory';
      };
      return salesReport(await read(context, 'sales', args), args.metric);
    },
  },
  dataTool(
    'get_payment_summary',
    'payments',
    'Get recorded provider-verified NGN payment and completed-refund totals grouped by Live, Test or unknown provider environment. No contacts, references, bank details or payout synchronisation. Not proof of settlement.',
  ),
  dataTool(
    'get_hosted_ticket_links',
    'links',
    'Retrieve already-created, enabled public Live hosted ticket links for authorised events. Requires current integration-manager permission. Cannot create links or return secret checkout URLs.',
  ),
];
