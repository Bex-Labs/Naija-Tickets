import { z } from 'zod';
import {
  chatInput,
  AiError,
  AI_LIMITS,
  safeAiError,
  type AiEvent,
} from './contracts.ts';
import { minimiseAiText, runAiTurn } from './runner.ts';
import type { AiStore } from './store.server.ts';
import type { AiProvider } from './provider.server.ts';
import type { AiTool, ToolContext } from './tools.ts';
import { sseFrame } from './stream.ts';
export const aiHeaders = {
  'Cache-Control': 'private, no-store',
  Vary: 'Authorization',
  'X-Content-Type-Options': 'nosniff',
};
export function aiErrorResponse(error: unknown) {
  const safe = safeAiError(error);
  return Response.json(
    { error: safe.message, code: safe.code },
    { status: safe.status, headers: aiHeaders },
  );
}
export async function readAiBody(request: Request) {
  if (!request.headers.get('content-type')?.startsWith('application/json'))
    throw new AiError(415, 'INVALID_CONTENT_TYPE', 'Send a JSON message.');
  const reader = request.body?.getReader();
  if (!reader) throw new AiError(400, 'INVALID_REQUEST', 'Enter a message.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 10000)
        throw new AiError(
          413,
          'REQUEST_TOO_LARGE',
          'Your message is too long.',
        );
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  let json: unknown;
  try {
    json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new AiError(400, 'INVALID_REQUEST', 'Invalid message.');
  }
  const parsed = chatInput.safeParse(json);
  if (!parsed.success)
    throw new AiError(
      400,
      'INVALID_REQUEST',
      'Enter a message of up to 2,000 characters and select an organiser.',
    );
  return parsed.data;
}
export function createAiChatHandler(deps: {
  authenticate(request: Request): Promise<AiStore>;
  configure(): void;
  provider: AiProvider;
  tools: AiTool[];
  read?: (
    store: AiStore,
    org: string,
    kind: string,
    args: Record<string, unknown>,
  ) => Promise<unknown>;
}) {
  return async (request: Request) => {
    try {
      const origin = request.headers.get('origin');
      if (origin && origin !== new URL(request.url).origin)
        throw new AiError(
          403,
          'INVALID_ORIGIN',
          'Use the organiser workspace.',
        );
      const input = await readAiBody(request);
      const deadline = AbortSignal.timeout(AI_LIMITS.durationMs);
      const store = await deps.authenticate(request);
      store.signal = deadline;
      deps.configure();
      await store.assertMembership(input.organiserId);
      const conversationId =
        input.conversationId || (await store.create(input.organiserId));
      const conversation = await store.conversation(conversationId);
      if (conversation.organiser_id !== input.organiserId)
        throw new AiError(404, 'NOT_FOUND', 'Conversation not found.');
      const turn = await store.begin(
        conversationId,
        minimiseAiText(input.message),
      );
      let history;
      try {
        history = await store.history(conversationId);
      } catch (error) {
        await store
          .finish(turn, 'failed', '', [], 0, 0, 'HISTORY_UNAVAILABLE')
          .catch(() => undefined);
        throw error;
      }
      const abort = new AbortController();
      const signal = AbortSignal.any([abort.signal, request.signal, deadline]);
      store.signal = signal;
      let cancelled = false;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const emit = (event: AiEvent) => {
            if (!cancelled) {
              try {
                controller.enqueue(new TextEncoder().encode(sseFrame(event)));
              } catch {
                cancelled = true;
                abort.abort();
              }
            }
          };
          emit({ type: 'conversation', id: conversationId });
          emit({ type: 'status', text: 'Thinking…' });
          const context: ToolContext = {
            signal,
            userId: store.identity.userId,
            organiserId: input.organiserId,
            assertMembership: () => store.assertMembership(input.organiserId),
            audit: (name, outcome) => store.audit(turn, name, outcome),
            read: deps.read
              ? (kind, args) => deps.read!(store, input.organiserId, kind, args)
              : undefined,
          };
          void (async () => {
            try {
              const result = await runAiTurn({
                provider: deps.provider,
                tools: deps.tools,
                context,
                history,
                signal,
                emit,
              });
              if (signal.aborted)
                throw new DOMException('Aborted', 'AbortError');
              await store.assertMembership(input.organiserId);
              const id = await store.finish(
                turn,
                'succeeded',
                result.content,
                result.artifacts,
                result.inputTokens,
                result.outputTokens,
              );
              emit({ type: 'done', messageId: id });
            } catch (error) {
              const safe = safeAiError(error);
              await store
                .finish(
                  turn,
                  signal.aborted ? 'aborted' : 'failed',
                  '',
                  [],
                  0,
                  0,
                  signal.aborted
                    ? 'ABORTED'
                    : safe.code.replace(/[^A-Z_]/g, '').slice(0, 60),
                )
                .catch(() => undefined);
              emit({
                type: 'error',
                message: signal.aborted
                  ? 'The response was stopped or timed out. You can try again.'
                  : safe.message,
              });
            } finally {
              if (!cancelled) {
                try {
                  controller.close();
                } catch {
                  /* Disconnected client. */
                }
              }
            }
          })();
        },
        cancel() {
          cancelled = true;
          abort.abort();
        },
      });
      return new Response(stream, {
        headers: {
          ...aiHeaders,
          'Content-Type': 'text/event-stream; charset=utf-8',
          'X-Accel-Buffering': 'no',
        },
      });
    } catch (error) {
      return aiErrorResponse(error);
    }
  };
}
export const conversationIdSchema = z.uuid();
