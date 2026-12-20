import { randomUUID } from 'node:crypto';

const { RUNHACK_URL, RUNHACK_HOOK_TOKEN } = process.env;
if (!RUNHACK_URL || !RUNHACK_HOOK_TOKEN) {
  console.error('Configure RUNHACK_URL and RUNHACK_HOOK_TOKEN.');
  process.exit(0);
}

try {
  const at = Date.now();
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const { hook_event_name } = JSON.parse(Buffer.concat(chunks).toString());
  if (hook_event_name === 'UserPromptSubmit') {
    const response = await fetch(new URL('/api/agent/claude-code', RUNHACK_URL), {
      method: 'POST',
      headers: { Authorization: `Bearer ${RUNHACK_HOOK_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: randomUUID(), at, hook_event_name }),
      signal: AbortSignal.timeout(1800),
    });
    if (!response.ok) console.error(`Run Hack telemetry not accepted (HTTP ${response.status}).`);
  }
} catch { console.error('Run Hack telemetry unavailable.'); }
