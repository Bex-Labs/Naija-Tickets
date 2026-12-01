import assert from 'node:assert/strict';
import test from 'node:test';
import { aiConfiguration } from './ai/client.ts';
import { minimiseAiText, modelHistory, runAiTurn } from './ai/runner.ts';
import {
  capabilitiesTool,
  executeAiTool,
  type ToolContext,
} from './ai/tools.ts';
import {
  groqResponsesProvider,
  type AiProvider,
} from './ai/provider.server.ts';
import { sseFrame, readSse } from './ai/stream.ts';
import { AiError, type AiMessage } from './ai/contracts.ts';
import { createAiChatHandler } from './ai/http.ts';
import type { AiStore } from './ai/store.server.ts';
const org = '20000000-0000-4000-8000-000000000001',
  id = '30000000-0000-4000-8000-000000000001';
const message = {
  id,
  role: 'user',
  content: 'What can you do?',
  artifacts: [],
  created_at: new Date().toISOString(),
} as AiMessage;
const context: ToolContext = {
  userId: id,
  organiserId: org,
  assertMembership: async () => {},
  audit: async () => {},
};
const signal = () => new AbortController().signal;
function sse(events: unknown[]) {
  const encoded = new TextEncoder().encode(events.map(sseFrame).join(''));
  return new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < encoded.length; i += 7)
        c.enqueue(encoded.slice(i, i + 7));
      c.close();
    },
  });
}
void test('AI settings fail closed; credentials and model never come from the client', () => {
  assert.throws(
    () => aiConfiguration({ GROQ_API_KEY: 'fixture' }),
    /not enabled/,
  );
  assert.throws(
    () =>
      aiConfiguration({
        NAIJA_AI_ENABLED: 'true',
        GROQ_API_KEY: 'fixture',
        AI_PROVIDER: 'unknown',
      }),
    /not supported/,
  );
  assert.equal(
    aiConfiguration({
      NAIJA_AI_ENABLED: 'true',
      GROQ_API_KEY: 'fixture',
      AI_MODEL: 'openai/gpt-oss-120b',
    }).endpoint,
    'https://api.groq.com/openai/v1/responses',
  );
  assert.match(
    minimiseAiText(
      'email person@example.test key gsk_private123 phone +2348012345678',
    ),
    /\[secret removed\]/,
  );
  assert.ok(
    !minimiseAiText('person@example.test nt_live_abc123').includes('person@'),
  );
  assert.ok(
    modelHistory(
      Array.from({ length: 30 }, () => ({
        ...message,
        content: 'x'.repeat(2000),
      })),
    ).length <= 5,
  );
});
void test('unknown tools, extra parameters, forged organiser IDs and revoked memberships are denied and audited', async () => {
  const audits: string[] = [];
  const ctx = {
    ...context,
    audit: async (name: string, result: string) => {
      audits.push(`${name}:${result}`);
    },
  };
  for (const [name, args] of [
    ['execute_sql', '{"sql":"select * from payments"}'],
    ['get_agent_capabilities', `{"organiserId":"${org}"}`],
    ['get_agent_capabilities', '{broken'],
  ])
    await assert.rejects(
      executeAiTool([capabilitiesTool], name, args, ctx),
      AiError,
    );
  assert.equal(audits.filter((x) => x.endsWith(':denied')).length, 3);
  await assert.rejects(
    executeAiTool([capabilitiesTool], 'get_agent_capabilities', '{}', {
      ...ctx,
      assertMembership: async () => {
        throw new AiError(403, 'DENIED', 'Revoked');
      },
    }),
    /Revoked/,
  );
});
void test('Responses loop executes validated tools then streams a final answer with measured usage', async () => {
  let round = 0;
  const events: unknown[] = [];
  const provider: AiProvider = {
    async *stream(req) {
      round++;
      if (round === 1) {
        yield {
          type: 'call',
          id: 'call_1',
          name: 'get_agent_capabilities',
          arguments: '{}',
        };
      } else {
        assert.ok(
          req.input.some(
            (i) => 'type' in i && i.type === 'function_call_output',
          ),
        );
        yield { type: 'delta', text: 'I can help with read-only reports.' };
      }
      yield { type: 'usage', input: 100, output: 20 };
    },
  };
  const result = await runAiTurn({
    provider,
    tools: [capabilitiesTool],
    context,
    history: [message],
    signal: signal(),
    emit: (e) => events.push(e),
  });
  assert.equal(round, 2);
  assert.equal(result.inputTokens, 200);
  assert.match(result.content, /read-only/);
  assert.ok(events.some((e) => (e as { type: string }).type === 'delta'));
});
void test('tool loops and incomplete usage cannot bypass the turn budget', async () => {
  const provider: AiProvider = {
    async *stream() {
      yield {
        type: 'call',
        id: crypto.randomUUID(),
        name: 'get_agent_capabilities',
        arguments: '{}',
      };
      yield { type: 'usage', input: 100, output: 20 };
    },
  };
  await assert.rejects(
    runAiTurn({
      provider,
      tools: [capabilitiesTool],
      context,
      history: [message],
      signal: signal(),
      emit: () => {},
    }),
    /narrow/,
  );
  const empty: AiProvider = {
    async *stream() {
      yield { type: 'delta', text: 'unverified' };
    },
  };
  await assert.rejects(
    runAiTurn({
      provider: empty,
      tools: [],
      context,
      history: [message],
      signal: signal(),
      emit: () => {},
    }),
    /verified/,
  );
});
void test('provider parses fragmented SSE, drops reasoning, measures usage and rejects incomplete streams', async () => {
  const previous = { ...process.env };
  Object.assign(process.env, {
    NAIJA_AI_ENABLED: 'true',
    GROQ_API_KEY: 'fixture-key',
    AI_PROVIDER: 'groq',
    AI_MODEL: 'openai/gpt-oss-120b',
  });
  try {
    const events = [
      { type: 'response.reasoning_text.delta', delta: 'private reasoning' },
      { type: 'response.output_text.delta', delta: 'Hello' },
      {
        type: 'response.completed',
        response: {
          status: 'completed',
          usage: { input_tokens: 20, output_tokens: 4 },
        },
      },
    ];
    const provider = groqResponsesProvider(async (url, init) => {
      assert.equal(url, 'https://api.groq.com/openai/v1/responses');
      assert.equal(
        new Headers(init?.headers).get('Authorization'),
        'Bearer fixture-key',
      );
      assert.equal(typeof init?.body, 'string');
      const body = JSON.parse(init!.body as string);
      assert.equal(body.stream, true);
      assert.ok(!('store' in body));
      return new Response(sse(events));
    });
    const output = [];
    for await (const e of provider.stream({
      instructions: 'test',
      input: [],
      tools: [],
      signal: signal(),
    }))
      output.push(e);
    assert.deepEqual(output, [
      { type: 'delta', text: 'Hello' },
      { type: 'usage', input: 20, output: 4 },
    ]);
    const incomplete = groqResponsesProvider(
      async () => new Response(sse(events.slice(0, 2))),
    );
    await assert.rejects(async () => {
      for await (const _ of incomplete.stream({
        instructions: 'test',
        input: [],
        tools: [],
        signal: signal(),
      })) {
        /* consume */
      }
    }, /before the response/);
  } finally {
    for (const key of Object.keys(process.env))
      if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
  }
});
function fakeStore() {
  let began = 0;
  const store: AiStore = {
    identity: { userId: id, organisers: [{ id: org, name: 'Owner' }] },
    conversations: async () => [],
    conversation: async () => ({ id, organiser_id: org, created_at: '' }),
    history: async () => [message],
    create: async () => id,
    begin: async () => {
      began++;
      return id;
    },
    finish: async () => id,
    assertMembership: async (value) => {
      if (value !== org) throw new AiError(403, 'DENIED', 'Denied');
    },
    audit: async () => {},
  };
  return { store, began: () => began };
}
void test('chat HTTP rejects forged roles, cross-organiser access, unauthenticated and disabled requests before any model call', async () => {
  const { store, began } = fakeStore();
  let providerCalls = 0;
  const provider: AiProvider = {
    async *stream() {
      providerCalls++;
      yield { type: 'delta', text: 'Ready' };
      yield { type: 'usage', input: 10, output: 4 };
    },
  };
  const make = (body: unknown, origin = 'https://tickets.test') =>
    new Request('https://tickets.test/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify(body),
    });
  const handler = createAiChatHandler({
    authenticate: async () => store,
    configure: () => {},
    provider,
    tools: [capabilitiesTool],
  });
  assert.equal(
    (
      await handler(
        make({ organiserId: org, message: 'hello', role: 'administrator' }),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await handler(
        make({ organiserId: org, message: 'hello' }, 'https://evil.test'),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await handler(
        make({
          organiserId: '20000000-0000-4000-8000-000000000002',
          message: 'hello',
        }),
      )
    ).status,
    403,
  );
  const disabled = createAiChatHandler({
    authenticate: async () => store,
    configure: () => {
      throw new AiError(503, 'DISABLED', 'Disabled');
    },
    provider,
    tools: [],
  });
  assert.equal(
    (await disabled(make({ organiserId: org, message: 'hello' }))).status,
    503,
  );
  const signedOut = createAiChatHandler({
    authenticate: async () => {
      throw new AiError(401, 'AUTH', 'Log in');
    },
    configure: () => {},
    provider,
    tools: [],
  });
  assert.equal(
    (await signedOut(make({ organiserId: org, message: 'hello' }))).status,
    401,
  );
  assert.equal(providerCalls, 0);
  assert.equal(began(), 0);
  const response = await handler(make({ organiserId: org, message: 'hello' }));
  const events = [];
  for await (const e of readSse(response.body!)) events.push(e);
  assert.equal(response.status, 200);
  assert.equal(began(), 1);
  assert.equal(providerCalls, 1);
  assert.ok(events.some((e) => (e as { type: string }).type === 'done'));
});

void test('provider failure is persisted as failed and never emits a false completion', async () => {
  const { store } = fakeStore();
  const completed: { status: string; code?: string }[] = [];
  store.finish = async (
    _turn,
    status,
    _content,
    _artifacts,
    _input,
    _output,
    code,
  ) => {
    completed.push({ status, code });
    return id;
  };
  const provider: AiProvider = {
    async *stream() {
      yield* [];
      throw new AiError(503, 'PROVIDER_ERROR', 'Provider unavailable.');
    },
  };
  const handler = createAiChatHandler({
    authenticate: async () => store,
    configure: () => {},
    provider,
    tools: [],
  });
  const request = new Request('https://tickets.test/api/ai/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ organiserId: org, message: 'hello' }),
  });
  const response = await handler(request);
  const events = [];
  for await (const e of readSse(response.body!))
    events.push(e as { type: string });
  assert.ok(events.some((e) => e.type === 'error'));
  assert.ok(!events.some((e) => e.type === 'done'));
  assert.deepEqual(completed, [{ status: 'failed', code: 'PROVIDER_ERROR' }]);
});
void test('disconnect aborts provider work and records an aborted turn', async () => {
  const { store } = fakeStore();
  let finish: (status: string) => void = () => {};
  const finished = new Promise<string>((resolve) => {
    finish = resolve;
  });
  store.finish = async (_turn, status) => {
    finish(status);
    return id;
  };
  const provider: AiProvider = {
    async *stream(request) {
      yield* [];
      await new Promise<void>((resolve) => {
        if (request.signal.aborted) resolve();
        else
          request.signal.addEventListener('abort', () => resolve(), {
            once: true,
          });
      });
      throw new DOMException('Aborted', 'AbortError');
    },
  };
  const handler = createAiChatHandler({
    authenticate: async () => store,
    configure: () => {},
    provider,
    tools: [],
  });
  const response = await handler(
    new Request('https://tickets.test/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ organiserId: org, message: 'hello' }),
    }),
  );
  const reader = response.body!.getReader();
  await reader.read();
  await reader.cancel();
  assert.equal(await finished, 'aborted');
});
