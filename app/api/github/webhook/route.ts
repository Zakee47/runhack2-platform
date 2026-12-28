import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { repoBinding } from '../../../../lib/raceday';
import { commit, failure, journal, raceMode } from '../../../../lib/store';

interface Delivery { repository?: { full_name?: string }; sender?: { login?: string }; commits?: unknown[]; action?: string; head_commit?: { timestamp?: string } }

// An organization webhook on the GitHub organization the organizers admin. It keeps who pushed, when and how many
// commits. Commit messages, diffs and file names are read by nothing here and stored nowhere.
export async function POST(request: NextRequest) {
  const secret = process.env.RUNHACK_GITHUB_WEBHOOK_SECRET;
  const raw = await request.text();
  const given = Buffer.from(request.headers.get('x-hub-signature-256') ?? '');
  const expected = Buffer.from(`sha256=${createHmac('sha256', secret ?? '').update(raw).digest('hex')}`);
  if (!secret || secret.length < 24 || given.length !== expected.length || !timingSafeEqual(given, expected)) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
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
