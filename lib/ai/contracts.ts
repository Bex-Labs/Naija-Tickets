import { z } from 'zod';

export const chatInput = z
  .object({
    organiserId: z.uuid(),
    conversationId: z.uuid().optional(),
    message: z.string().trim().min(1).max(2000),
  })
  .strict();
export type ChatInput = z.infer<typeof chatInput>;
export type AiConversation = {
  id: string;
  organiser_id: string;
  created_at: string;
};
export type AiMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  artifacts: AiArtifact[];
  created_at: string;
};
export type AiArtifact = {
  title: string;
  metric: 'revenue' | 'admissions' | 'inventory';
  rows: { eventId: string; label: string; value: number; display: string }[];
  csv: string;
};
export type AiEvent =
  | { type: 'conversation'; id: string }
  | { type: 'status'; text: string }
  | { type: 'delta'; text: string }
  | { type: 'artifact'; artifact: AiArtifact }
  | { type: 'done'; messageId: string }
  | { type: 'error'; message: string };
export class AiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export function safeAiError(error: unknown): AiError {
  return error instanceof AiError
    ? error
    : new AiError(
        503,
        'AI_UNAVAILABLE',
        'Naija-Ticket AI is temporarily unavailable. Please try again.',
      );
}
export const AI_LIMITS = Object.freeze({
  rounds: 3,
  tools: 6,
  outputTokens: 1500,
  requestBytes: 28000,
  reservedTokens: 90000,
  contextMessages: 12,
  contextCharacters: 10000,
  durationMs: 45000,
});
