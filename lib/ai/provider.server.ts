import { z } from 'zod';
import { aiConfiguration } from './client.ts';
import { AI_LIMITS, AiError } from './contracts.ts';
import { readSse } from './stream.ts';
export type ModelInput =
  | { role: 'user' | 'assistant'; content: string }
  | { type: 'function_call'; call_id: string; name: string; arguments: string }
  | { type: 'function_call_output'; call_id: string; output: string };
export type ToolDefinition = {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  strict: boolean;
};
export type ModelRequest = {
  instructions: string;
  input: ModelInput[];
  tools: ToolDefinition[];
  signal: AbortSignal;
};
export type ModelEvent =
  | { type: 'delta'; text: string }
  | { type: 'call'; id: string; name: string; arguments: string }
  | { type: 'usage'; input: number; output: number };
export type AiProvider = {
  stream(request: ModelRequest): AsyncIterable<ModelEvent>;
};
const callSchema = z.object({
  type: z.literal('function_call'),
  call_id: z.string().min(1).max(200),
  name: z.string().min(1).max(80),
  arguments: z.string().max(4000),
});
export function groqResponsesProvider(
  fetchImpl: typeof fetch = fetch,
): AiProvider {
  return {
    async *stream(request) {
      const config = aiConfiguration();
      const body = JSON.stringify({
        model: config.model,
        instructions: request.instructions,
        input: request.input,
        tools: request.tools,
        tool_choice: 'auto',
        parallel_tool_calls: false,
        stream: true,
        max_output_tokens: AI_LIMITS.outputTokens,
        reasoning: { effort: 'low' },
      });
      if (Buffer.byteLength(body, 'utf8') > AI_LIMITS.requestBytes)
        throw new AiError(
          413,
          'CONTEXT_LIMIT',
          'This conversation is too long. Start a new conversation.',
        );
      const response = await fetchImpl(config.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.key}`,
          'Content-Type': 'application/json',
        },
        body,
        signal: request.signal,
        redirect: 'error',
        cache: 'no-store',
      });
      if (!response.ok || !response.body)
        throw new AiError(
          response.status === 429 ? 429 : 503,
          'PROVIDER_UNAVAILABLE',
          response.status === 429
            ? 'The AI provider is busy. Please try again shortly.'
            : 'The AI provider could not respond. Please try again.',
        );
      let completed = false;
      let characters = 0;
      for await (const raw of readSse(response.body, request.signal)) {
        const event = raw as Record<string, unknown>;
        if (
          event.type === 'response.output_text.delta' &&
          typeof event.delta === 'string'
        ) {
          characters += event.delta.length;
          if (characters > 12000)
            throw new AiError(
              502,
              'OUTPUT_LIMIT',
              'The AI response exceeded its limit.',
            );
          yield { type: 'delta', text: event.delta };
        } else if (
          event.type === 'response.output_item.done' &&
          (event.item as { type?: string })?.type === 'function_call'
        ) {
          const call = callSchema.safeParse(event.item);
          if (!call.success)
            throw new AiError(
              502,
              'INVALID_TOOL_CALL',
              'The AI returned an invalid tool request.',
            );
          yield {
            type: 'call',
            id: call.data.call_id,
            name: call.data.name,
            arguments: call.data.arguments,
          };
        } else if (event.type === 'response.completed') {
          const data = event.response as {
            status?: string;
            usage?: { input_tokens?: number; output_tokens?: number };
          };
          if (data?.status !== 'completed')
            throw new AiError(
              502,
              'INCOMPLETE_RESPONSE',
              'The AI response was incomplete. Please try again.',
            );
          const input = data.usage?.input_tokens,
            output = data.usage?.output_tokens;
          if (
            !Number.isSafeInteger(input) ||
            !Number.isSafeInteger(output) ||
            input! < 0 ||
            output! < 0 ||
            input! + output! > AI_LIMITS.reservedTokens
          )
            throw new AiError(
              502,
              'INVALID_USAGE',
              'The AI provider returned invalid usage information.',
            );
          completed = true;
          yield { type: 'usage', input: input!, output: output! };
        } else if (
          ['error', 'response.failed', 'response.incomplete'].includes(
            String(event.type),
          )
        ) {
          throw new AiError(
            502,
            'PROVIDER_ERROR',
            'The AI response was interrupted. Please try again.',
          );
        }
        // Provider reasoning and metadata are deliberately discarded.
      }
      if (!completed)
        throw new AiError(
          502,
          'INCOMPLETE_RESPONSE',
          'The AI connection ended before the response was complete.',
        );
    },
  };
}
