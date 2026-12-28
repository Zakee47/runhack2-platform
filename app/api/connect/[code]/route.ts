import { randomBytes, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { installer } from '../../../../lib/installer';
import { browserOrigin } from '../../../../lib/origin';
import { RaceError } from '../../../../lib/race';
import type { Connection } from '../../../../lib/race';
import { hashSecret } from '../../../../lib/raceday';
import { commit, journal, raceMode } from '../../../../lib/store';

// `curl <origin>/api/connect/<code> | sh`: spends the one-time code and returns the installer holding a fresh token.
export async function GET(request: NextRequest, context: { params: Promise<{ code: string }> }) {
  const say = (message: string, status: number) => new Response(`echo ${JSON.stringify(`Run Hack 2: ${message}`)}; exit 1\n`, { status, headers: { 'content-type': 'text/x-shellscript', 'cache-control': 'no-store' } });
  try {
    if (!raceMode()) return say('pairing opens on race day.', 404);
    const { code } = await context.params;
    const token = randomBytes(32).toString('base64url');
    const race = journal().race;
    if (race.pairings.some(item => item.codeHash === hashSecret(code.toUpperCase()) && item.path === 'phone')) return say('that code is for the runner phone page, not a terminal.', 400);
    const connection = commit({ at: Date.now(), type: 'pairing.redeem', codeHash: hashSecret(code.toUpperCase()), tokenHash: hashSecret(token), id: randomUUID() }) as Connection;
    const runner = race.members.find(item => item.id === connection.memberId)?.name ?? 'runner';
    const team = race.teams.find(item => item.id === connection.teamId)?.name ?? 'team';
    return new Response(installer({ origin: browserOrigin(request.headers, new URL(request.url)), token, harness: connection.harness ?? 'custom', runner: runner.replace(/[^\w .-]/g, ''), team: team.replace(/[^\w .-]/g, '') }), {
      headers: { 'content-type': 'text/x-shellscript', 'cache-control': 'no-store' },
    });
  } catch (error) {
    return say(error instanceof RaceError ? error.message : 'something went wrong. Ask the check-in desk.', 400);
  }
}
