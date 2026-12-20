export interface ModelUsage { inputTokens?: number; outputTokens?: number }

export function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function tokenCount(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function usageReader(usage: ModelUsage, anthropic: boolean) {
  let uncached: number | undefined;
  let cacheRead: number | undefined;
  let cacheWritten: number | undefined;
  return (value: unknown) => {
    const data = object(value);
    const counters = object(data?.usage) ?? object(object(data?.response)?.usage) ?? object(object(data?.message)?.usage);
    if (!counters) return;
    const output = tokenCount(counters.output_tokens ?? counters.completion_tokens);
    if (output !== undefined) usage.outputTokens = output;
    const input = tokenCount(counters.input_tokens ?? counters.prompt_tokens);
    if (!anthropic) {
      if (input !== undefined) usage.inputTokens = input;
      return;
    }
    uncached = input ?? uncached;
    cacheRead = tokenCount(counters.cache_read_input_tokens) ?? cacheRead;
    cacheWritten = tokenCount(counters.cache_creation_input_tokens) ?? cacheWritten;
    if (uncached !== undefined || cacheRead !== undefined || cacheWritten !== undefined) {
      const total = tokenCount((uncached ?? 0) + (cacheRead ?? 0) + (cacheWritten ?? 0));
      if (total !== undefined) usage.inputTokens = total;
    }
  };
}

export function sseUsage(readUsage: (value: unknown) => void) {
  const decoder = new TextDecoder();
  let buffer = '';
  let data: string[] = [];
  let size = 0;
  let skipping = false;
  const limit = 1024 * 1024;
  function line(text: string) {
    if (!text) {
      if (!skipping && data.length) {
        try { readUsage(JSON.parse(data.join('\n'))); } catch { /* non-JSON SSE marker */ }
      }
      data = [];
      size = 0;
      skipping = false;
    } else if (!skipping && text.startsWith('data:')) {
      size += text.length;
      if (size <= limit) data.push(text.slice(5).replace(/^ /, ''));
      else { data = []; skipping = true; }
    }
  }
  return (chunk?: Uint8Array) => {
    buffer += decoder.decode(chunk, { stream: chunk !== undefined });
    while (buffer) {
      const end = buffer.search(/[\r\n]/);
      if (end < 0 || (chunk && end === buffer.length - 1 && buffer[end] === '\r')) break;
      line(buffer.slice(0, end));
      buffer = buffer.slice(end + (buffer[end] === '\r' && buffer[end + 1] === '\n' ? 2 : 1));
    }
    if (buffer.length > limit) { buffer = ''; data = []; skipping = true; }
    if (!chunk) {
      if (buffer) line(buffer);
      line('');
    }
  };
}
