export interface ModelUsage { inputTokens?: number; outputTokens?: number }

export function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function readUsage(value: unknown, usage: ModelUsage) {
  const data = object(value);
  const counters = object(data?.usage) ?? object(object(data?.response)?.usage) ?? object(object(data?.message)?.usage);
  const input = counters?.input_tokens ?? counters?.prompt_tokens;
  const output = counters?.output_tokens ?? counters?.completion_tokens;
  if (typeof input === 'number' && Number.isSafeInteger(input) && input >= 0) usage.inputTokens = input;
  if (typeof output === 'number' && Number.isSafeInteger(output) && output >= 0) usage.outputTokens = output;
}

export function sseUsage(usage: ModelUsage) {
  const decoder = new TextDecoder();
  let buffer = '';
  let data: string[] = [];
  let size = 0;
  let skipping = false;
  const limit = 1024 * 1024;
  function line(text: string) {
    if (!text) {
      if (!skipping && data.length) {
        try { readUsage(JSON.parse(data.join('\n')), usage); } catch { /* non-JSON SSE marker */ }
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
