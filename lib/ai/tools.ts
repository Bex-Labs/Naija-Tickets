import { z } from 'zod';
import { AiError, type AiArtifact } from './contracts.ts';
import type { ToolDefinition } from './provider.server.ts';
export type ToolContext = {
  signal?: AbortSignal;
  userId: string;
  organiserId: string;
  assertMembership(): Promise<void>;
  read?(kind: string, args: Record<string, unknown>): Promise<unknown>;
  audit(
    name: string,
    outcome: 'started' | 'succeeded' | 'denied' | 'failed',
  ): Promise<void>;
};
export type AiTool = {
  definition: ToolDefinition;
  schema: z.ZodType;
  execute(
    input: unknown,
    context: ToolContext,
  ): Promise<{ data: unknown; artifact?: AiArtifact }>;
};
export const capabilitiesTool: AiTool = {
  definition: {
    type: 'function',
    name: 'get_agent_capabilities',
    description: 'Describe the enabled read-only agent and its limitations.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
    strict: true,
  },
  schema: z.object({}).strict(),
  async execute() {
    return {
      data: {
        agent: 'Event Organiser Agent',
        readOnly: true,
        writes: false,
        otherAgentsEnabled: false,
        financialCalculations:
          'Only deterministic backend reports are authoritative.',
      },
    };
  },
};
export async function executeAiTool(
  tools: AiTool[],
  name: string,
  args: string,
  context: ToolContext,
) {
  const tool = tools.find((t) => t.definition.name === name);
  const auditName = /^[a-z_]{1,80}$/.test(name) ? name : 'invalid_tool';
  try {
    context.signal?.throwIfAborted();
    await context.assertMembership();
    context.signal?.throwIfAborted();
    if (!tool)
      throw new AiError(403, 'TOOL_DENIED', 'This tool is not allowed.');
    let json: unknown;
    try {
      json = JSON.parse(args);
    } catch {
      throw new AiError(400, 'INVALID_TOOL_INPUT', 'Invalid tool arguments.');
    }
    const input = tool.schema.safeParse(json);
    if (!input.success)
      throw new AiError(400, 'INVALID_TOOL_INPUT', 'Invalid tool arguments.');
    context.signal?.throwIfAborted();
    await context.audit(auditName, 'started');
    context.signal?.throwIfAborted();
    const result = await tool.execute(input.data, context);
    context.signal?.throwIfAborted();
    if (Buffer.byteLength(JSON.stringify(result), 'utf8') > 16000)
      throw new AiError(
        413,
        'TOOL_RESULT_LIMIT',
        'Narrow the report to fewer events.',
      );
    await context.audit(auditName, 'succeeded');
    return result;
  } catch (error) {
    await context.audit(
      auditName,
      error instanceof AiError && [400, 403, 404].includes(error.status)
        ? 'denied'
        : 'failed',
    );
    throw error;
  }
}
