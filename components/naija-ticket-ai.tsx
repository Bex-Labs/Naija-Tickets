'use client';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type SyntheticEvent,
} from 'react';
import {
  Sparkles,
  Plus,
  Send,
  Square,
  ShieldCheck,
  LoaderCircle,
  MessageSquare,
  RefreshCw,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
} from 'recharts';
import { Button } from '@/components/ui/button';
import { accountFetch } from '@/lib/supabase/account-fetch';
import { readSse } from '@/lib/ai/stream';
import type {
  AiConversation,
  AiMessage,
  AiEvent,
  AiArtifact,
} from '@/lib/ai/contracts';
type DashboardResponse = {
  error?: string;
  organisers: { id: string; name: string }[];
  conversations: AiConversation[];
  enabled: boolean;
  reason?: string;
};
type HistoryResponse = {
  error?: string;
  conversation: AiConversation;
  messages: AiMessage[];
};
const suggestions = [
  'Give me an overview of my events.',
  'Which event has the strongest ticket sales?',
  'Show a revenue comparison chart.',
  'How many admissions are still available?',
];
const date = (value: string) =>
  new Date(value).toLocaleDateString('en-NG', {
    day: 'numeric',
    month: 'short',
  });
function PlainReport({ artifact }: { artifact: AiArtifact }) {
  function download() {
    const url = URL.createObjectURL(
      new Blob([artifact.csv], { type: 'text/csv;charset=utf-8' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'naija-tickets-report.csv';
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <section
      className="mt-4 overflow-hidden rounded-xl border border-emerald-200 bg-white text-[#241b3f]"
      aria-label={artifact.title}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b p-3">
        <h3 className="text-sm font-bold">{artifact.title}</h3>
        <Button type="button" variant="outline" onClick={download}>
          Download CSV
        </Button>
      </div>
      <figure
        className="h-56 min-w-0 p-3"
        aria-label={`${artifact.title}. Exact values are listed below.`}
      >
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <BarChart
            data={artifact.rows.slice(0, 8)}
            margin={{ top: 8, right: 8, bottom: 8, left: 0 }}
          >
            <XAxis
              dataKey="label"
              tick={{ fontSize: 10 }}
              interval={0}
              tickFormatter={(label: string) =>
                label.length > 14 ? `${label.slice(0, 12)}…` : label
              }
            />
            <YAxis width={50} tick={{ fontSize: 10 }} />
            <Tooltip
              formatter={(_value, _name, item) => [
                String((item.payload as { display?: string })?.display || ''),
                artifact.metric === 'revenue' ? 'Ticket revenue' : 'Admissions',
              ]}
            />
            <Bar dataKey="value" fill="#079669" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </figure>
      {artifact.rows.length > 8 && (
        <p className="px-3 text-xs text-slate-500">
          Chart shows the first eight events; the full report is below.
        </p>
      )}
      <div className="divide-y px-3">
        {artifact.rows.map((row) => (
          <div
            key={row.eventId}
            className="flex items-center justify-between gap-3 py-3 text-sm"
          >
            <span className="min-w-0 break-words">{row.label}</span>
            <strong className="shrink-0 tabular-nums">{row.display}</strong>
          </div>
        ))}
      </div>
    </section>
  );
}
export function NaijaTicketAi() {
  const [organisers, setOrganisers] = useState<{ id: string; name: string }[]>(
    [],
  );
  const [organiserId, setOrganiserId] = useState('');
  const [conversations, setConversations] = useState<AiConversation[]>([]);
  const [conversationId, setConversationId] = useState('');
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const mounted = useRef(true);
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await accountFetch('/api/ai/conversations', {
        cache: 'no-store',
      });
      const data = (await response.json()) as DashboardResponse;
      if (!response.ok)
        throw new Error(data.error || 'AI history could not be loaded.');
      if (!mounted.current) return;
      setOrganisers(data.organisers);
      setOrganiserId((current) =>
        data.organisers.some((o: { id: string }) => o.id === current)
          ? current
          : data.organisers[0]?.id || '',
      );
      setConversations(data.conversations);
      setEnabled(data.enabled);
      if (data.reason) setError(data.reason);
    } catch (cause) {
      if (mounted.current)
        setError(
          cause instanceof Error
            ? cause.message
            : 'AI history could not be loaded.',
        );
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    queueMicrotask(() => {
      if (mounted.current) void load();
    });
    return () => {
      mounted.current = false;
      abortRef.current?.abort();
    };
  }, [load]);
  useEffect(() => {
    if (listRef.current)
      listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages, status]);
  function newChat() {
    if (busy) return;
    setConversationId('');
    setMessages([]);
    setDraft('');
    if (enabled) setError('');
    draftRef.current?.focus();
  }
  async function openChat(id: string) {
    if (busy) return;
    if (!id) {
      newChat();
      return;
    }
    setLoading(true);
    setError('');
    try {
      const response = await accountFetch(`/api/ai/conversations/${id}`, {
        cache: 'no-store',
      });
      const data = (await response.json()) as HistoryResponse;
      if (!response.ok)
        throw new Error(data.error || 'Conversation could not be loaded.');
      if (!mounted.current) return;
      setConversationId(id);
      setOrganiserId(data.conversation.organiser_id);
      setMessages(data.messages);
      setStatus('');
    } catch (cause) {
      if (mounted.current)
        setError(
          cause instanceof Error
            ? cause.message
            : 'Conversation could not be loaded.',
        );
    } finally {
      if (mounted.current) setLoading(false);
    }
  }
  async function send(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = draft.trim();
    if (!message || busy || !enabled || !organiserId || loading) return;
    setBusy(true);
    setError('');
    setStatus('Connecting…');
    setDraft('');
    const controller = new AbortController();
    abortRef.current = controller;
    const temporary = crypto.randomUUID();
    const userMessage: AiMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: message,
      artifacts: [],
      created_at: new Date().toISOString(),
    };
    const assistant: AiMessage = {
      id: temporary,
      role: 'assistant',
      content: '',
      artifacts: [],
      created_at: new Date().toISOString(),
    };
    setMessages((current) => [...current, userMessage, assistant]);
    let done = false;
    try {
      const response = await accountFetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organiserId,
          ...(conversationId ? { conversationId } : {}),
          message,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const data = (await response.json()) as { error?: string };
        throw new Error(data.error || 'Your message could not be sent.');
      }
      if (!response.body)
        throw new Error('Streaming is unavailable. Please try again.');
      for await (const raw of readSse(response.body, controller.signal)) {
        if (!mounted.current) break;
        const update = raw as AiEvent;
        if (update.type === 'conversation') {
          setConversationId(update.id);
          setConversations((current) =>
            current.some((c) => c.id === update.id)
              ? current
              : [
                  {
                    id: update.id,
                    organiser_id: organiserId,
                    created_at: new Date().toISOString(),
                  },
                  ...current,
                ],
          );
        }
        if (update.type === 'status') setStatus(update.text);
        if (update.type === 'delta') {
          setStatus('Writing…');
          setMessages((current) =>
            current.map((m) =>
              m.id === temporary
                ? { ...m, content: m.content + update.text }
                : m,
            ),
          );
        }
        if (update.type === 'artifact')
          setMessages((current) =>
            current.map((m) =>
              m.id === temporary
                ? { ...m, artifacts: [...m.artifacts, update.artifact] }
                : m,
            ),
          );
        if (update.type === 'error') throw new Error(update.message);
        if (update.type === 'done') {
          done = true;
          setMessages((current) =>
            current.map((m) =>
              m.id === temporary ? { ...m, id: update.messageId } : m,
            ),
          );
        }
      }
      if (!done && !controller.signal.aborted)
        throw new Error(
          'The response ended early. Reload the conversation before retrying.',
        );
    } catch (cause) {
      if (mounted.current)
        setError(
          controller.signal.aborted
            ? 'Response stopped. Reload this conversation to see saved messages.'
            : cause instanceof Error
              ? cause.message
              : 'Something went wrong. Please try again.',
        );
    } finally {
      if (mounted.current) {
        setBusy(false);
        setStatus('');
        if (!done)
          setMessages((current) => current.filter((m) => m.id !== temporary));
      }
      abortRef.current = null;
    }
  }
  return (
    <div className="max-w-6xl animate-rise">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="eyebrow">Your organiser assistant</p>
          <h1 className="mt-2 flex items-center gap-3 text-2xl font-black tracking-tight sm:text-3xl">
            <span className="grid h-11 w-11 place-items-center rounded-xl bg-emerald-100 text-emerald-800">
              <Sparkles className="h-6 w-6" />
            </span>
            Naija-Ticket AI
          </h1>
          <p className="mt-3 max-w-xl text-sm leading-6 text-slate-600">
            Understand your events, ticket sales and next steps.
          </p>
        </div>
        <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900">
          <ShieldCheck className="h-4 w-4" />
          Read-only access
        </span>
      </header>
      <div className="mt-6 grid overflow-hidden rounded-2xl border border-[#241b3f]/15 bg-white shadow-sm xl:grid-cols-[13rem_minmax(0,1fr)]">
        <aside className="border-b bg-[#fffaf0]/70 p-4 xl:border-b-0 xl:border-r">
          <Button
            type="button"
            variant="outline"
            className="min-h-11 w-full bg-white"
            disabled={busy || loading}
            onClick={newChat}
          >
            <Plus className="h-4 w-4" />
            New conversation
          </Button>
          <label className="auth-label mt-5" htmlFor="ai-organiser">
            Workspace
          </label>
          <select
            id="ai-organiser"
            className="auth-input w-full bg-white text-sm"
            value={organiserId}
            disabled={busy || loading}
            onChange={(event) => {
              newChat();
              setOrganiserId(event.target.value);
            }}
          >
            {organisers.map((org) => (
              <option key={org.id} value={org.id}>
                {org.name}
              </option>
            ))}
          </select>
          <label className="auth-label mt-5" htmlFor="ai-history">
            Recent conversations
          </label>
          <select
            id="ai-history"
            className="auth-input w-full bg-white text-sm xl:hidden"
            value={conversationId}
            disabled={busy || loading}
            onChange={(event) => void openChat(event.target.value)}
          >
            <option value="">New conversation</option>
            {conversations
              .filter((c) => c.organiser_id === organiserId)
              .map((c, i) => (
                <option key={c.id} value={c.id}>
                  {date(c.created_at)} · Conversation {i + 1}
                </option>
              ))}
          </select>
          <div className="mt-2 hidden max-h-96 space-y-1 overflow-y-auto xl:block">
            {conversations
              .filter((c) => c.organiser_id === organiserId)
              .map((c, i) => (
                <button
                  type="button"
                  key={c.id}
                  disabled={busy || loading}
                  aria-current={conversationId === c.id ? 'true' : undefined}
                  onClick={() => void openChat(c.id)}
                  className={`flex min-h-11 w-full items-center gap-2 rounded-lg p-2 text-left text-xs font-semibold ${conversationId === c.id ? 'bg-emerald-100 text-emerald-950' : 'text-slate-600 hover:bg-white'}`}
                >
                  <MessageSquare className="h-4 w-4 shrink-0" />
                  <span>
                    {date(c.created_at)} · Conversation {i + 1}
                  </span>
                </button>
              ))}
          </div>
        </aside>
        <section className="flex min-w-0 flex-col">
          <div className="flex items-center justify-between border-b px-4 py-3 sm:px-6">
            <span className="text-sm font-bold">Event Organiser Agent</span>
            <Button
              type="button"
              variant="ghost"
              disabled={busy || loading}
              onClick={() =>
                void (conversationId ? openChat(conversationId) : load())
              }
              aria-label="Reload AI conversation"
            >
              <RefreshCw className="h-4 w-4" />
            </Button>
          </div>
          <div
            ref={listRef}
            className="h-[min(52dvh,36rem)] min-h-72 space-y-6 overflow-y-auto overscroll-contain p-4 sm:p-6"
            aria-label="Conversation messages"
          >
            {loading ? (
              <output className="flex items-center gap-2 text-sm text-slate-600">
                <LoaderCircle className="h-4 w-4 animate-spin" />
                Loading your workspace…
              </output>
            ) : messages.length === 0 ? (
              <div className="mx-auto max-w-lg py-4 sm:py-8">
                <Sparkles className="h-8 w-8 text-emerald-600" />
                <h2 className="mt-4 text-2xl font-black">
                  What would you like to understand?
                </h2>
                <p className="mt-3 text-sm leading-6 text-slate-600">
                  Ask about your events. Reports use verified sales data, and
                  your agent cannot make changes.
                </p>
                <div className="mt-6 grid gap-2 sm:grid-cols-2">
                  {suggestions.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={!enabled}
                      onClick={() => {
                        setDraft(prompt);
                        draftRef.current?.focus();
                      }}
                      className="min-h-16 rounded-xl border bg-white p-3 text-left text-sm leading-5 text-slate-700 transition hover:border-emerald-500 hover:bg-emerald-50 disabled:opacity-50"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((m) => (
                <article
                  key={m.id}
                  className={
                    m.role === 'user' ? 'ml-auto max-w-[90%]' : 'max-w-[96%]'
                  }
                >
                  <p className="mb-2 text-xs font-bold text-slate-500">
                    {m.role === 'user' ? 'You' : 'Naija-Ticket AI'}
                  </p>
                  <div
                    className={`rounded-xl p-4 text-sm leading-7 ${m.role === 'user' ? 'bg-[#241b3f] text-white' : 'border border-emerald-100 bg-emerald-50/50 text-[#241b3f]'}`}
                  >
                    <div className="whitespace-pre-wrap break-words">
                      {m.content || 'Thinking…'}
                    </div>
                    {m.artifacts.map((artifact, i) => (
                      <PlainReport key={i} artifact={artifact} />
                    ))}
                  </div>
                </article>
              ))
            )}
          </div>
          <div className="border-t p-4 sm:px-6">
            <output
              aria-live="polite"
              className="mb-2 min-h-5 text-xs text-emerald-800"
            >
              {busy && (
                <span className="inline-flex items-center gap-2">
                  <LoaderCircle className="h-3 w-3 animate-spin" />
                  {status}
                </span>
              )}
            </output>
            {error && (
              <p
                role="alert"
                className="mb-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm leading-6 text-red-800"
              >
                {error}
              </p>
            )}
            <form
              onSubmit={(event) => void send(event)}
              className="flex items-end gap-2"
            >
              <label htmlFor="ai-draft" className="sr-only">
                Message Naija-Ticket AI
              </label>
              <textarea
                ref={draftRef}
                id="ai-draft"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                disabled={busy || !enabled || loading}
                maxLength={2000}
                rows={2}
                placeholder="Ask about your events…"
                onKeyDown={(event) => {
                  if (
                    event.key === 'Enter' &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
                className="min-h-14 min-w-0 flex-1 resize-y rounded-xl border border-[#241b3f]/25 bg-white px-3 py-3 text-base outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 sm:text-sm"
              />
              {busy ? (
                <Button
                  type="button"
                  variant="outline"
                  className="h-12"
                  onClick={() => abortRef.current?.abort()}
                  aria-label="Stop response"
                >
                  <Square className="h-4 w-4" />
                </Button>
              ) : (
                <Button
                  type="submit"
                  className="h-12 bg-emerald-700 px-4 text-white"
                  disabled={!draft.trim() || !enabled || loading}
                  aria-label="Send message"
                >
                  <Send className="h-4 w-4" />
                </Button>
              )}
            </form>
            <p className="mt-3 text-xs leading-5 text-slate-500">
              AI can make mistakes. Verify important decisions in your
              dashboard. Don’t share personal details or secrets; messages and
              necessary report summaries are processed by Groq.
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
