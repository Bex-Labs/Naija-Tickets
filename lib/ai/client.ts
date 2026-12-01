// Server-only provider configuration. Imported only by AI server routes/adapters.
import { AiError } from './contracts.ts';
export function aiConfiguration(
  env: Record<string, string | undefined> = process.env,
) {
  if (typeof window !== 'undefined')
    throw new Error('AI credentials are server-only.');
  if (env.NAIJA_AI_ENABLED !== 'true')
    throw new AiError(
      503,
      'AI_DISABLED',
      'Naija-Ticket AI is not enabled yet.',
    );
  const provider = env.AI_PROVIDER || 'groq';
  if (provider !== 'groq')
    throw new AiError(
      503,
      'AI_CONFIGURATION',
      'The configured AI provider is not supported yet.',
    );
  if (!env.GROQ_API_KEY?.trim())
    throw new AiError(
      503,
      'AI_CONFIGURATION',
      'The AI provider is not configured yet.',
    );
  const model = env.AI_MODEL || 'openai/gpt-oss-120b';
  if (model !== 'openai/gpt-oss-120b')
    throw new AiError(
      503,
      'AI_CONFIGURATION',
      'Use the validated GPT-OSS 120B model for this agent release.',
    );
  return {
    provider,
    model,
    key: env.GROQ_API_KEY.trim(),
    endpoint: 'https://api.groq.com/openai/v1/responses',
  };
}
