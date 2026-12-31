import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { repoBinding } from '../../../../lib/raceday';
import { commit, failure, journal, raceMode } from '../../../../lib/store';

const MAX_BYTES = 25_000_000;

interface Delivery { repository?: { full_name?: string }; sender?: { login?: string }; commits?: unknown[]; action?: string; head_commit?: { timestamp?: string } }

// An organization webhook on the GitHub organization the organizers admin. It keeps who pushed, when and how many
// commits. Commit messages, diffs and file names are read by nothing here and stored nowhere.
export async function POST(request: NextRequest) {
  const secret = process.env.RUNHACK_GITHUB_WEBHOOK_SECRET;
  const signature = request.headers.get('x-hub-signature-256');
  if (!secret || secret.length < 24 || !signature) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  // Read at most GitHub's 25 MB cap, whatever length the sender declares, before the signature is checked.
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
    size += part.value.byteLength;
    if (size > MAX_BYTES) {
      await reader?.cancel();
      return NextResponse.json({ error: 'Delivery too large.' }, { status: 413 });
    }
    chunks.push(part.value);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  const given = Buffer.from(signature);
  const expected = Buffer.from(`sha256=${createHmac('sha256', secret ?? '').update(raw).digest('hex')}`);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  try {
    const kind = request.headers.get('x-github-event');
    const id = request.headers.get('x-github-delivery');
    if (!raceMode() || !id || (kind !== 'push' && kind !== 'pull_request')) return NextResponse.json({ accepted: false });
    const delivery = JSON.parse(raw) as Delivery;
    if (kind === 'pull_request' && delivery.action !== 'opened') return NextResponse.json({ accepted: false });
    const binding = repoBinding(journal().race, delivery.repository?.full_name ?? '', delivery.sender?.login);
    if (!binding) return NextResponse.json({ accepted: false, reason: 'No team is linked to this repository.' });
    const now = Date.now();
    const accepted = commit({ at: now, type: 'repo', event: { id, ...binding, at: now, kind, commits: kind === 'push' && Array.isArray(delivery.commits) ? delivery.commits.length : 0 } });
    return NextResponse.json({ accepted });
  } catch (error) { return failure(error); }
}
