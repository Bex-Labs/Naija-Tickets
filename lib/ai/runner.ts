import {
  AI_LIMITS,
  AiError,
  type AiMessage,
  type AiEvent,
  type AiArtifact,
} from './contracts.ts';
import { organiserInstructions } from './agents.ts';
import type { AiProvider, ModelInput } from './provider.server.ts';
import { executeAiTool, type AiTool, type ToolContext } from './tools.ts';
export function minimiseAiText(text: string) {
  return text
    .replace(
      /\b(?:gsk_[\w-]+|sk_(?:live|test)_[\w-]+|nt_(?:live|test)_[\w-]+|sb_secret_[\w-]+)\b/g,
      '[secret removed]',
    )
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[email removed]')
    .replace(/(?:\+\d{10,15}\b|\b\d{11}\b)/g, '[phone or identifier removed]');
}
export function modelHistory(messages: AiMessage[]): ModelInput[] {
  const result: ModelInput[] = [];
  let length = 0;
  for (const message of messages.slice(-AI_LIMITS.contextMessages).reverse()) {
    const content = minimiseAiText(message.content).slice(0, 2000);
    if (length + content.length > AI_LIMITS.contextCharacters) break;
    result.unshift({ role: message.role, content });
    length += content.length;
  }
  return result;
}
export async function runAiTurn(options: {
  provider: AiProvider;
  tools: AiTool[];
  context: ToolContext;
  history: AiMessage[];
  signal: AbortSignal;
  emit: (event: AiEvent) => void;
}) {
  const input = modelHistory(options.history);
  const artifacts: AiArtifact[] = [];
  let content = '',
    inputTokens = 0,
    outputTokens = 0,
    toolCount = 0;
  for (let round = 0; round < AI_LIMITS.rounds; round++) {
    if (options.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const calls: { id: string; name: string; arguments: string }[] = [];
    let text = '';
    let usage = false;
    for await (const event of options.provider.stream({
      instructions: organiserInstructions,
      input,
      tools: options.tools.map((t) => t.definition),
      signal: options.signal,
    })) {
      if (options.signal.aborted)
        throw new DOMException('Aborted', 'AbortError');
      if (event.type === 'delta') {
        text += event.text;
        if (content.length + text.length > 16000)
          throw new AiError(502, 'OUTPUT_LIMIT', 'The response was too long.');
        options.emit(event);
      }
      if (event.type === 'call') calls.push(event);
      if (event.type === 'usage') {
        if (usage)
          throw new AiError(502, 'INVALID_USAGE', 'Invalid response usage.');
        usage = true;
        inputTokens += event.input;
        outputTokens += event.output;
      }
    }
    if (!usage || inputTokens + outputTokens > AI_LIMITS.reservedTokens)
      throw new AiError(
        502,
        'INVALID_USAGE',
        'The AI response could not be verified.',
      );
    content += text;
    if (!calls.length) {
      if (!content.trim())
        throw new AiError(
          502,
          'EMPTY_RESPONSE',
          'The AI returned no answer. Please try again.',
        );
      return { content, artifacts, inputTokens, outputTokens };
    }
    if (round === AI_LIMITS.rounds - 1)
      throw new AiError(
        422,
        'TOOL_LIMIT',
        'Please narrow your question to one report or event.',
      );
    // Every call in the model response must receive a result before the next round.
    const ids = new Set<string>();
    for (const call of calls) {
      if (ids.has(call.id))
        throw new AiError(502, 'INVALID_TOOL_CALL', 'Duplicate tool request.');
      ids.add(call.id);
      input.push({
        type: 'function_call',
        call_id: call.id,
        name: call.name,
        arguments: call.arguments,
      });
    }
    for (const call of calls) {
      options.signal.throwIfAborted();
      if (++toolCount > AI_LIMITS.tools)
        throw new AiError(422, 'TOOL_LIMIT', 'Please narrow your question.');
      options.emit({
        type: 'status',
        text: 'Checking your authorised workspace…',
      });
      try {
        const result = await executeAiTool(
          options.tools,
          call.name,
          call.arguments,
          options.context,
        );
        if (result.artifact) {
          artifacts.push(result.artifact);
          if (Buffer.byteLength(JSON.stringify(artifacts), 'utf8') > 18000)
            throw new AiError(
              413,
              'ARTIFACT_LIMIT',
              'Please request fewer charts in one message.',
            );
          options.emit({ type: 'artifact', artifact: result.artifact });
        }
        input.push({
          type: 'function_call_output',
          call_id: call.id,
          output: JSON.stringify(result.data),
        });
      } catch (error) {
        if (
          !(error instanceof AiError) ||
          ![400, 403, 404].includes(error.status)
        )
          throw error;
        input.push({
          type: 'function_call_output',
          call_id: call.id,
          output: JSON.stringify({ error: error.code, message: error.message }),
        });
      }
    }
  }
  throw new AiError(422, 'TOOL_LIMIT', 'Please narrow your question.');
}
