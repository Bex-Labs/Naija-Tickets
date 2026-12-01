// Shared framing only: no credentials, provider settings or server imports.
export async function* readSse(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventBytes = 0;
  try {
    while (true) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const { done, value } = await reader.read();
      buffer += done
        ? decoder.decode()
        : decoder.decode(value, { stream: true });
      if (buffer.length > 262144) throw new Error('Stream frame too large.');
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).replace(/\r$/, '');
        buffer = buffer.slice(end + 1);
        eventBytes += line.length;
        if (eventBytes > 262144) throw new Error('Stream event too large.');
        if (!line) eventBytes = 0;
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data && data !== '[DONE]') yield JSON.parse(data);
      }
      if (done) {
        if (buffer.trim()) throw new Error('Incomplete stream frame.');
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
export function sseFrame(event: unknown) {
  return `data: ${JSON.stringify(event)}\n\n`;
}
