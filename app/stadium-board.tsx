'use client';

import { useEffect, useState } from 'react';
import { tracks } from '../lib/race';
import type { PublicBoard } from '../lib/raceday';

// The jumbotron page. It needs no input: open the URL on whatever drives the screen and leave it.
// `?division=Startup` or `?division=Indie` shows one division; the default shows both side by side.
function remaining(board: PublicBoard) {
  const at = board.clock.pausedAt ?? board.now;
  const seconds = Math.max(0, Math.floor((board.endsAt - at) / 1000));
  return `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

export function Stadium({ only }: { only: string | null }) {
  const [board, setBoard] = useState<PublicBoard | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => fetch('/api/race', { cache: 'no-store' }).then(response => response.json())
      .then(data => { if (live && data.raceDay) setBoard(data.raceDay.board); }).catch(() => undefined);
    void load();
    const timer = setInterval(load, 3000);
    return () => { live = false; clearInterval(timer); };
  }, []);
  if (!board) return <main className="stadium"><p className="stadium-clock">Run Hack 2</p></main>;
  const names = new Map(board.teams.map(team => [team.id, team.name]));
  const state = board.clock.state;
  return <main className="stadium">
    <header className={`stadium-head stadium-${state}`}>
      <strong>Run Hack 2</strong>
      <span className="stadium-clock">{state === 'ready' ? 'Starting soon' : state === 'finished' ? 'Finished' : remaining(board)}</span>
      <span>{state === 'paused' ? `Race paused${board.clock.note ? ` · ${board.clock.note}` : ''}` : state === 'running' ? 'left to run' : ''}</span>
    </header>
    <div className="stadium-cols">
      {tracks.filter(track => !only || only === track).map(track => <section key={track}>
        <h2>{track}</h2>
        <ol>{board.teams.filter(team => team.track === track).slice(0, only ? 20 : 10).map((team, index) => <li key={team.id} className={team.holdUntil ? 'held' : ''}>
          <b>{index + 1}</b>
          <div><strong>{team.name}</strong><small>{team.runner ? `${team.runner} · ${team.status === 'Unknown' ? 'on track' : team.status.toLowerCase()}` : 'no runner on track'}{team.harnesses.length ? ` · ${team.harnesses.join(', ')}` : ''}{team.holdUntil ? ' · no-credit hold' : ''}</small></div>
          <span>{team.score.toFixed(1)} pts<small>{(team.scoredMetres / 1000).toFixed(2)} km · {team.laps} {team.laps === 1 ? 'lap' : 'laps'} · {team.prompts} prompts</small></span>
        </li>)}</ol>
      </section>)}
    </div>
    <ul className="stadium-feed">{board.feed.filter(item => !only || board.teams.find(team => team.id === item.teamId)?.track === only).slice(0, 6).map((item, index) => <li key={`${item.at}-${index}`}><b>{names.get(item.teamId)}</b> {item.text}</li>)}</ul>
  </main>;
}
