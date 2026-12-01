import { createClient } from '@supabase/supabase-js';
import {
  getAuthenticatedUser,
  getSupabaseAdminClient,
} from '../supabase/server.ts';
import {
  AiError,
  type AiConversation,
  type AiMessage,
  type AiArtifact,
} from './contracts.ts';
export type AiIdentity = {
  userId: string;
  organisers: { id: string; name: string }[];
};
export type AiStore = {
  identity: AiIdentity;
  signal?: AbortSignal;
  conversations(): Promise<AiConversation[]>;
  conversation(id: string): Promise<AiConversation>;
  history(id: string): Promise<AiMessage[]>;
  create(organiserId: string): Promise<string>;
  begin(id: string, message: string): Promise<string>;
  finish(
    turn: string,
    status: 'succeeded' | 'failed' | 'aborted',
    content: string,
    artifacts: AiArtifact[],
    input: number,
    output: number,
    error?: string,
  ): Promise<string>;
  assertMembership(org: string): Promise<void>;
  audit(
    turn: string,
    tool: string,
    outcome: 'started' | 'succeeded' | 'failed' | 'denied',
  ): Promise<void>;
};
export function aiQuerySignal(signal?: AbortSignal) {
  return AbortSignal.any([
    AbortSignal.timeout(8000),
    ...(signal ? [signal] : []),
  ]);
}
export function databaseAiError(error: unknown): AiError {
  const code = (error as { code?: string })?.code;
  const errors: Record<string, [number, string]> = {
    NT403: [403, 'You no longer have access to this organiser workspace.'],
    NT404: [404, 'Conversation or event not found.'],
    NT409: [
      409,
      'Another response may still be running, or this conversation is full. Try again or start a new conversation.',
    ],
    NT429: [
      429,
      'Your AI usage limit has been reached. Please try again later.',
    ],
    NT400: [400, 'Invalid AI request.'],
  };
  if (code && errors[code])
    return new AiError(errors[code][0], code, errors[code][1]);
  return new AiError(
    503,
    'AI_STORAGE_UNAVAILABLE',
    'AI history is unavailable. The platform administrator may need to install the AI migration.',
  );
}
export async function authenticateAi(request: Request): Promise<AiStore> {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin)
    throw new AiError(
      403,
      'INVALID_ORIGIN',
      'Use Naija-Ticket AI from your organiser workspace.',
    );
  const user = await getAuthenticatedUser(request);
  if (!user)
    throw new AiError(
      401,
      'AUTHENTICATION_REQUIRED',
      'Log in to use Naija-Ticket AI.',
    );
  if (!user.email_confirmed_at)
    throw new AiError(
      403,
      'EMAIL_CONFIRMATION_REQUIRED',
      'Confirm your email to use Naija-Ticket AI.',
    );
  const client = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        headers: { Authorization: request.headers.get('authorization')! },
      },
    },
  );
  const memberships = await client
    .from('organiser_memberships')
    .select('organiser_id,organisers(name)')
    .eq('user_id', user.id)
    .limit(100)
    .abortSignal(AbortSignal.timeout(8000));
  if (memberships.error) throw databaseAiError(memberships.error);
  const organisers = (memberships.data || []).map((m) => ({
    id: m.organiser_id as string,
    name: (m.organisers as unknown as { name?: string })?.name || 'Organiser',
  }));
  if (!organisers.length)
    throw new AiError(
      403,
      'ORGANISER_REQUIRED',
      'An organiser membership is required. Customer and entry-staff agents are not enabled yet.',
    );
  const rpc = async <T>(
    name: string,
    params: Record<string, unknown>,
  ): Promise<T> => {
    const { data, error } = await getSupabaseAdminClient()
      .rpc(name, { p_user: user.id, ...params })
      .abortSignal(
        aiQuerySignal(name === 'ai_finish_turn' ? undefined : store.signal),
      );
    if (error) throw databaseAiError(error);
    return data as T;
  };
  const store: AiStore = {
    identity: { userId: user.id, organisers },
    async assertMembership(org) {
      const { data, error } = await client
        .from('organiser_memberships')
        .select('organiser_id')
        .eq('user_id', user.id)
        .eq('organiser_id', org)
        .abortSignal(aiQuerySignal(store.signal))
        .maybeSingle();
      if (error) throw databaseAiError(error);
      if (!data)
        throw new AiError(
          403,
          'ORGANISER_REQUIRED',
          'You do not have access to this organiser workspace.',
        );
    },
    async conversations() {
      const { data, error } = await client
        .from('ai_conversations')
        .select('id,organiser_id,created_at')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(100)
        .abortSignal(aiQuerySignal(store.signal));
      if (error) throw databaseAiError(error);
      return data as AiConversation[];
    },
    async conversation(id) {
      const { data, error } = await client
        .from('ai_conversations')
        .select('id,organiser_id,created_at')
        .eq('id', id)
        .eq('user_id', user.id)
        .abortSignal(aiQuerySignal(store.signal))
        .maybeSingle();
      if (error) throw databaseAiError(error);
      if (!data) throw new AiError(404, 'NOT_FOUND', 'Conversation not found.');
      return data as AiConversation;
    },
    async history(id) {
      await store.conversation(id);
      const { data, error } = await client
        .from('ai_messages')
        .select('id,role,content,artifacts,created_at')
        .eq('conversation_id', id)
        .eq('user_id', user.id)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(200)
        .abortSignal(aiQuerySignal(store.signal));
      if (error) throw databaseAiError(error);
      return data as AiMessage[];
    },
    create: (org) => rpc<string>('ai_create_conversation', { p_org: org }),
    begin: (id, message) =>
      rpc<string>('ai_begin_turn', { p_conversation: id, p_message: message }),
    finish: (turn, status, content, artifacts, input, output, error) =>
      rpc<string>('ai_finish_turn', {
        p_turn: turn,
        p_status: status,
        p_content: content,
        p_artifacts: artifacts,
        p_input: input,
        p_output: output,
        p_error: error || null,
      }),
    audit: (turn, tool, outcome) =>
      rpc<void>('ai_audit_tool', {
        p_turn: turn,
        p_tool: tool,
        p_outcome: outcome,
      }),
  };
  return store;
}
