import assert from 'node:assert/strict';
import test from 'node:test';
import {
  salesReport,
  formatKobo,
  organiserTools,
} from './ai/organiser-tools.ts';
import { executeAiTool, type ToolContext } from './ai/tools.ts';
import { runAiTurn } from './ai/runner.ts';
import type { AiProvider } from './ai/provider.server.ts';
const a = '30000000-0000-4000-8000-000000000001',
  b = '30000000-0000-4000-8000-000000000002';
const report = {
  kind: 'sales',
  asOf: '2026-12-01T00:00:00Z',
  currency: 'NGN',
  totalEvents: 2,
  truncated: false,
  data: {
    basis: 'Verified sales',
    totals: {
      ticketsSold: '8',
      revenueKobo: '170005',
      remainingAdmissions: '12',
      heldAdmissions: '2',
    },
    events: [
      {
        eventId: a,
        title: '=HYPERLINK("bad")',
        ticketsSold: '3',
        revenueKobo: '70005',
        remainingAdmissions: '8',
        heldAdmissions: '1',
      },
      {
        eventId: b,
        title: 'Event B',
        ticketsSold: '5',
        revenueKobo: '100000',
        remainingAdmissions: '4',
        heldAdmissions: '1',
      },
    ],
  },
};
void test('chart/report values, rankings, gaps and CSV are deterministic and use exact integer kobo', () => {
  assert.equal(formatKobo('9007199254740991'), '₦90,071,992,547,409.91');
  const result = salesReport(report);
  assert.equal(result.data.data.totals.revenue, '₦1,700.05');
  assert.equal(result.data.data.comparison?.leader.eventId, b);
  assert.equal(result.data.data.comparison?.gapToSecond, '₦299.95');
  assert.deepEqual(
    result.artifact.rows.map((r) => r.value),
    [700.05, 1000],
  );
  assert.match(result.artifact.csv, /"'=HYPERLINK/);
  assert.throws(
    () =>
      salesReport({
        ...report,
        data: {
          ...report.data,
          totals: { ...report.data.totals, revenueKobo: '9007199254740992' },
        },
      }),
    /verified/,
  );
  assert.throws(() => formatKobo('-10'), /invalid amount/);
});
void test('organiser tools validate IDs and permissions before passing fixed reports to the data store', async () => {
  let reads = 0;
  let checks = 0;
  const context: ToolContext = {
    userId: a,
    organiserId: b,
    assertMembership: async () => {
      checks++;
    },
    audit: async () => {},
    read: async (kind, args) => {
      reads++;
      assert.equal(kind, 'sales');
      assert.deepEqual(args.eventIds, [a]);
      return report;
    },
  };
  const result = await executeAiTool(
    organiserTools,
    'get_sales_report',
    JSON.stringify({ eventIds: [a], metric: 'revenue' }),
    context,
  );
  assert.equal(result.artifact?.rows.length, 2);
  assert.equal(checks, 1);
  assert.equal(reads, 1);
  await assert.rejects(
    executeAiTool(
      organiserTools,
      'get_sales_report',
      JSON.stringify({ eventIds: [a], metric: 'revenue', userId: b }),
      context,
    ),
  );
  await assert.rejects(
    executeAiTool(
      organiserTools,
      'get_ticket_availability',
      JSON.stringify({ eventId: 'not-a-uuid' }),
      context,
    ),
  );
  await assert.rejects(
    executeAiTool(
      organiserTools,
      'get_payment_summary',
      JSON.stringify({ eventIds: [a, a] }),
      context,
    ),
  );
  assert.equal(reads, 1);
});
void test('end-to-end mocked Responses tool loop emits backend artifacts and requires a final model response', async () => {
  let round = 0;
  const artifacts: unknown[] = [];
  const provider: AiProvider = {
    async *stream(input) {
      if (++round === 1)
        yield {
          type: 'call',
          id: 'call_1',
          name: 'get_sales_report',
          arguments: JSON.stringify({ eventIds: [a, b], metric: 'revenue' }),
        };
      else {
        const output = input.input.find(
          (i) => 'type' in i && i.type === 'function_call_output',
        );
        assert.ok(output);
        yield {
          type: 'delta',
          text: 'The verified report compares your two events.',
        };
      }
      yield { type: 'usage', input: 200, output: 30 };
    },
  };
  const result = await runAiTurn({
    provider,
    tools: organiserTools,
    context: {
      userId: a,
      organiserId: b,
      assertMembership: async () => {},
      audit: async () => {},
      read: async () => report,
    },
    history: [
      {
        id: a,
        role: 'user',
        content: 'Compare sales',
        artifacts: [],
        created_at: '',
      },
    ],
    signal: new AbortController().signal,
    emit: (e) => {
      if (e.type === 'artifact') artifacts.push(e.artifact);
    },
  });
  assert.equal(result.artifacts.length, 1);
  assert.equal(artifacts.length, 1);
  assert.equal(result.outputTokens, 60);
});
