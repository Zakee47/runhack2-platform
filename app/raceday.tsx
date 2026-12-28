'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { harnessInfo } from '../lib/harnesses';
import { trackingModes } from '../lib/laps';
import { eventKey, harnesses, marshalReasons, tracks } from '../lib/race';
import type { RaceView } from './api/race/route';

type Action = Record<string, unknown>;
type Pairing = { memberId: string; code: string; command: string | null };

function useRace() {
  const [data, setData] = useState<RaceView | null>(null);
  const [error, setError] = useState('');
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/race', { cache: 'no-store' });
      const result = await response.json();
      if (response.ok) setData(result); else setError(result.error ?? 'Could not load the race.');
    } catch { setError('Connection lost. Retrying.'); }
  }, []);
  useEffect(() => {
    const first = setTimeout(load, 0);
    const timer = setInterval(load, 3000);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [load]);
  const send = useCallback(async (action: Action, path = '/api/race') => {
    try {
      const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(action) });
      const result = await response.json();
      if (!response.ok) { setError(result.error ?? 'That did not work.'); return null; }
      setError('');
      if (path === '/api/race') setData(result); else await load();
      if (action.action === 'pair') setPairing(result.raceDay.pairing ?? null);
      return result as RaceView;
    } catch { setError('Connection lost. Try again.'); return null; }
  }, [load]);
  return { data, error, send, setError, pairing };
}

function time(ms: number) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function Shell({ title, error, children }: { title: string; error: string; children: React.ReactNode }) {
  return <>
    <header className="mast"><div className="mast-inner">
      <Link className="wordmark" href="/">Run Hack <i>2</i></Link>
      <nav className="desk-nav"><Link href="/stadium">Stadium board</Link><Link href="/desk">Race desk</Link><Link href="/track">Runner</Link></nav>
    </div></header>
    <main className="desk">
      <h1>{title}</h1>
      {error && <p className="alert" role="alert">{error}</p>}
      {children}
    </main>
  </>;
}

function SignIn({ field, label, hint, send }: { field: 'token' | 'code'; label: string; hint: string; send: (action: Action, path?: string) => Promise<unknown> }) {
  const [value, setValue] = useState('');
  return <form className="panel desk-form" onSubmit={event => { event.preventDefault(); void send({ [field]: value.trim() }, '/api/session'); }}>
    <label>{label}<input value={value} onChange={event => setValue(event.target.value)} type={field === 'token' ? 'password' : 'text'} autoComplete="off" autoCapitalize="characters" required /></label>
    <p className="fine">{hint}</p>
    <button className="button">Sign in</button>
  </form>;
}

function ClockPanel({ data, send }: { data: RaceView; send: (action: Action) => Promise<unknown> }) {
  const { clock, endsAt, now } = data.raceDay.board;
  const [note, setNote] = useState('');
  const left = Math.max(0, Math.floor((endsAt - (clock.pausedAt ?? now)) / 60000));
  return <section className="panel">
    <h2>Race clock</h2>
    <p><strong>{clock.state === 'ready' ? 'Not started' : clock.state === 'paused' ? `Paused${clock.note ? `: ${clock.note}` : ''}` : clock.state === 'finished' ? 'Finished' : 'Running'}</strong>
      {clock.state === 'running' || clock.state === 'paused' ? ` · ${Math.floor(left / 60)}h ${left % 60}m left` : ''}</p>
    <p className="fine">Every screen follows this clock. Nothing before the start, during a pause or after the finish is credited or ruled on.</p>
    <div className="actions">
      {clock.state === 'ready' && <button className="button" onClick={() => { if (window.confirm('Start the race now for every team?')) void send({ action: 'clock', do: 'start' }); }}>Start race</button>}
      {clock.state === 'running' && <>
        <input aria-label="Pause reason" placeholder="Pause reason (shown on the stadium board)" value={note} onChange={event => setNote(event.target.value)} maxLength={120} />
        <button className="button" onClick={() => void send({ action: 'clock', do: 'pause', note })}>Pause race</button>
      </>}
      {clock.state === 'paused' && <button className="button" onClick={() => void send({ action: 'clock', do: 'resume' })}>Resume race</button>}
      {(clock.state === 'running' || clock.state === 'paused') && <button className="button danger" onClick={() => { if (window.confirm('End the race for every team? This cannot be undone.')) void send({ action: 'clock', do: 'finish' }); }}>Finish race</button>}
    </div>
  </section>;
}

function AddTeam({ send }: { send: (action: Action) => Promise<unknown> }) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get('name'));
    void send({
      action: 'team-add', name, track: form.get('track'), id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
      runners: [form.get('r1'), form.get('r2'), form.get('r3')],
    });
    event.currentTarget.reset();
  };
  return <details className="panel"><summary>Add a team</summary>
    <form className="desk-form" onSubmit={submit}>
      <label>Team name<input name="name" required maxLength={60} /></label>
      <label>Division<select name="track">{tracks.map(track => <option key={track}>{track}</option>)}</select></label>
      {[1, 2, 3].map(index => <label key={index}>Runner {index}<input name={`r${index}`} required maxLength={60} /></label>)}
      <button className="button">Add team</button>
    </form>
  </details>;
}

const coverageLabel = { live: 'Events arriving', paired: 'Connected, no event yet', opaque: 'Not connected: marshal watches' };

function TeamCard({ data, teamId, send, pairing }: { data: RaceView; teamId: string; send: (action: Action) => Promise<RaceView | null>; pairing: Pairing | null }) {
  const desk = data.raceDay.desk!;
  const team = data.teams.find(item => item.id === teamId)!;
  const [harness, setHarness] = useState<string>(team.track === 'Indie' ? 'devin' : 'claude-code');
  const blur = (action: Action, key: string, before: string | undefined) => (event: React.FocusEvent<HTMLInputElement>) => {
    if (event.target.value.trim() !== (before ?? '')) void send({ ...action, [key]: event.target.value.trim() || null });
  };
  return <details className="panel desk-team">
    <summary><strong>{team.name}</strong> · {team.track} · <span className={`cover cover-${desk.coverage[teamId]}`}>{coverageLabel[desk.coverage[teamId]]}</span>
      {team.runner ? ` · on track: ${team.runner.name}` : ''}</summary>
    <div className="desk-form">
      <label>GitHub organization or repository we admin<input defaultValue={desk.githubOwners[teamId] ?? ''} placeholder="runhack2/team-repo" onBlur={blur({ action: 'team-link', teamId }, 'githubOwner', desk.githubOwners[teamId])} /></label>
      <label>Devin organization ID<input defaultValue={desk.devinOrgs[teamId] ?? ''} placeholder="org-…" onBlur={blur({ action: 'team-link', teamId }, 'devinOrg', desk.devinOrgs[teamId])} /></label>
      <label>Judged score (0 to 100)<input key={team.projectScore} type="number" min={0} max={100} step={0.1} defaultValue={team.projectScore || ''} onBlur={event => { if (event.target.value !== '' && Number(event.target.value) !== team.projectScore) void send({ action: 'judged-score', teamId, score: Number(event.target.value) }); }} /></label>
      <label>Coding tool to pair<select value={harness} onChange={event => setHarness(event.target.value)}>{harnesses.filter(item => item !== 'generic').map(item => <option key={item} value={item}>{harnessInfo[item].label}</option>)}</select></label>
    </div>
    <table className="desk-table"><thead><tr><th>Runner</th><th>Checked in</th><th>GitHub login</th><th>Devin user ID</th><th>Pair</th><th>Marshal</th></tr></thead>
      <tbody>{desk.members.filter(member => member.teamId === teamId).map(member => {
        const active = team.runner?.id === member.id;
        return <tr key={member.id}>
          <td>{member.name}{active ? ' (on track)' : ''}</td>
          <td><input type="checkbox" aria-label={`${member.name} checked in`} checked={desk.checkIns[member.id] !== undefined} onChange={event => void send({ action: 'checkin', memberId: member.id, present: event.target.checked })} /></td>
          <td><input aria-label={`${member.name} GitHub login`} defaultValue={member.github ?? ''} onBlur={blur({ action: 'runner-set', memberId: member.id }, 'github', member.github)} /></td>
          <td><input aria-label={`${member.name} Devin user ID`} defaultValue={member.devinUser ?? ''} onBlur={blur({ action: 'runner-set', memberId: member.id }, 'devinUser', member.devinUser)} /></td>
          <td>
            <button onClick={() => void send({ action: 'pair', teamId, memberId: member.id, path: 'phone' })}>Phone</button>{' '}
            <button onClick={() => void send({ action: 'pair', teamId, memberId: member.id, path: 'hook', harness })}>Tool</button>
            {pairing?.memberId === member.id && <p className="pair-code">Code <strong>{pairing.code}</strong>, shown once, here until you pair someone else.{pairing.command ? <><br />Run on their machine: <code>{pairing.command}</code></> : <><br />Enter it at /track on their phone.</>}</p>}
          </td>
          <td>
            <button onClick={() => void send({ action: 'handoff', teamId, memberId: member.id, direction: active ? 'out' : 'in' })}>{active ? 'Tap out' : 'Tap in'}</button>{' '}
            <select aria-label={`File an incident for ${member.name}`} value="" onChange={event => { if (event.target.value) void send({ action: 'incident', teamId, memberId: member.id, reason: event.target.value }); }}>
              <option value="">File incident…</option>{marshalReasons.map(reason => <option key={reason}>{reason}</option>)}
            </select>
          </td>
        </tr>;
      })}</tbody></table>
    <ul className="fine">{desk.connections.filter(item => item.teamId === teamId).map(item => <li key={item.id}>
      {data.members.find(member => member.id === item.memberId)?.name}: {item.harness ? harnessInfo[item.harness].label : 'phone'}
      {item.revokedAt ? ' (revoked)' : <> · {item.harness ? item.lastEventAt ? `last event ${time(item.lastEventAt)}` : 'no event yet: run ~/.runhack/runhack test' : `paired ${time(item.createdAt)}`} · <button onClick={() => void send({ action: 'revoke', id: item.id })}>Revoke</button></>}
    </li>)}</ul>
  </details>;
}

function Queue({ data, send }: { data: RaceView; send: (action: Action) => Promise<unknown> }) {
  const names = new Map(data.members.map(member => [member.id, member.name]));
  const teams = new Map(data.teams.map(team => [team.id, team.name]));
  const pending = data.violations.filter(item => item.decision === 'pending');
  return <section className="panel">
    <h2>Marshal review ({pending.length})</h2>
    {!pending.length && <p className="fine">Nothing waiting. Automatic no-credit holds are already applied; only these need a person.</p>}
    <ul className="incidents">{pending.map(item => {
      const id = eventKey(item.event);
      return <li className="incident" key={id}>
        <div><strong>{teams.get(item.event.teamId)} · {names.get(item.event.memberId)}</strong>
          <p>{item.reason} at {time(item.event.at)}{item.disputedAt ? ' · disputed by the team' : ''}</p></div>
        <div className="actions">
          <button onClick={() => void send({ action: 'review', id, decision: 'confirmed', mode: 'time' })}>2 min no credit</button>
          <button onClick={() => void send({ action: 'review', id, decision: 'confirmed', mode: 'points' })}>5% points</button>
          <button onClick={() => void send({ action: 'review', id, decision: 'dismissed', mode: 'time' })}>Dismiss</button>
        </div>
      </li>;
    })}</ul>
  </section>;
}

export function Desk() {
  const { data, error, send, pairing } = useRace();
  if (!data) return <Shell title="Race desk" error={error}><p className="loading">Loading…</p></Shell>;
  if (data.raceDay.mode !== 'race') return <Shell title="Race desk" error={error}><p className="panel">This server is running the rehearsal. Set RUNHACK_RACE=1 to open the race desk (see docs/RACE-DAY.md).</p></Shell>;
  if (data.raceDay.role !== 'organizer') return <Shell title="Race desk" error={error}><SignIn field="token" label="Organizer token" hint="For organizers and marshals. The token is set on the server as RUNHACK_ORGANIZER_TOKEN." send={send} /></Shell>;
  const desk = data.raceDay.desk!;
  const checked = Object.keys(desk.checkIns).length;
  return <Shell title="Race desk" error={error}>
    <ClockPanel data={data} send={send} />
    <Queue data={data} send={send} />
    <section>
      <h2>Teams ({data.teams.length}/40) · {checked}/{desk.members.length} runners checked in</h2>
      <p className="fine">Handoff zone: {desk.handoffZone ? `${desk.handoffZone.radius} m around ${desk.handoffZone.lat.toFixed(5)}, ${desk.handoffZone.lng.toFixed(5)}` : 'not set, so only a marshal, kiosk or chip mat can tap runners in and out'}.
        {desk.journal ? ` Journal: ${desk.journal.entries} entries${desk.journal.skipped ? `, ${desk.journal.skipped} unreadable` : ''}.` : ''}</p>
      <label className="fine">Lap timing <select value={data.trackingMode} onChange={event => void send({ action: 'tracking-mode', mode: event.target.value })}>
        {trackingModes.map(mode => <option key={mode} value={mode}>{{ 'phone-only': 'Phone GPS gates', rfid: 'Chip mat (RFID)', hybrid: 'Chip mat, phone as cross-check' }[mode]}</option>)}</select></label>
      {tracks.map(track => <div key={track}><h3>{track}</h3>{data.teams.filter(team => team.track === track).map(team => <TeamCard key={team.id} data={data} teamId={team.id} send={send} pairing={pairing} />)}</div>)}
      <AddTeam send={send} />
    </section>
    <section className="panel"><h2>GitHub activity</h2>
      {!desk.repoEvents.length && <p className="fine">No push or pull request yet from a linked repository.</p>}
      <ul className="fine">{desk.repoEvents.map(event => <li key={event.id}>{time(event.at)} · {data.teams.find(team => team.id === event.teamId)?.name} · {event.kind === 'push' ? `${event.commits} commits` : 'pull request'} · {event.memberId ? data.members.find(member => member.id === event.memberId)?.name : 'sender not bound to a runner'}</li>)}</ul>
    </section>
  </Shell>;
}

function fix() {
  return new Promise<{ at: number; lat: number; lng: number; accuracy: number; speed?: number }>((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('This phone does not share location.')); return; }
    navigator.geolocation.getCurrentPosition(
      position => resolve({ at: Math.min(position.timestamp, Date.now()), lat: position.coords.latitude, lng: position.coords.longitude, accuracy: position.coords.accuracy, ...(position.coords.speed == null ? {} : { speed: Math.min(9, Math.max(0, position.coords.speed)) }) }),
      () => reject(new Error('Location is off. Allow location for this page, or ask the handoff-zone marshal to tap you.')),
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 8000 },
    );
  });
}

export function Track() {
  const { data, error, send, setError } = useRace();
  const me = data?.raceDay.me ?? null;
  const team = me ? data!.teams.find(item => item.id === me.teamId) : undefined;
  const active = Boolean(me && team?.runner?.id === me.memberId);
  const running = data?.raceDay.board.clock.state === 'running';
  const busy = useRef(false);
  const [working, setWorking] = useState(false);
  const memberId = me?.memberId, teamId = me?.teamId;
  useEffect(() => {
    if (!memberId || !teamId || !active || !running) return;
    const timer = setInterval(() => {
      if (busy.current) return;
      busy.current = true;
      fix().then(point => send({ action: 'sample', memberId, teamId, ...point })).catch(() => undefined).finally(() => { busy.current = false; });
    }, 3000);
    return () => clearInterval(timer);
  }, [memberId, teamId, active, running, send]);
  if (!data) return <Shell title="Runner" error={error}><p className="loading">Loading…</p></Shell>;
  if (data.raceDay.mode !== 'race') return <Shell title="Runner" error={error}><p className="panel">This server is running the rehearsal. Use the <Link href="/runner">rehearsal runner page</Link>.</p></Shell>;
  if (!me || !team) return <Shell title="Runner" error={error}><SignIn field="code" label="Pairing code" hint="Get your code from the check-in desk. It pairs this phone to you for the whole race." send={send} /></Shell>;
  const name = data.members.find(member => member.id === me.memberId)?.name;
  const tap = async (direction: 'in' | 'out') => {
    setWorking(true);
    try { await send({ action: 'handoff', direction, ...me, ...await fix() }); }
    catch (problem) { setError(problem instanceof Error ? problem.message : 'Could not read your location.'); }
    setWorking(false);
  };
  const clock = data.raceDay.board.clock;
  return <Shell title={`${name} · ${team.name}`} error={error}>
    <section className="panel track-panel">
      <p className="eyebrow">{clock.state === 'ready' ? 'Race not started' : clock.state === 'paused' ? `Race paused${clock.note ? `: ${clock.note}` : ''}` : clock.state === 'finished' ? 'Race finished' : active ? 'You are the active runner' : team.runner ? `${team.runner.name} is on track` : 'Nobody from your team is on track'}</p>
      {active && <p><strong>{team.status}</strong> · keep this page open and moving at a brisk walk or faster before you prompt.</p>}
      <button className="button tap" disabled={!running || working} onClick={() => void tap(active ? 'out' : 'in')}>{working ? 'Checking location…' : active ? 'Tap out' : 'Tap in'}</button>
      <p className="fine">Tap inside the handoff zone. Tapping in also taps out your teammate. A lap you have not finished when you tap out does not count. If your phone cannot place you, the zone marshal can tap for you.</p>
    </section>
    <section className="panel"><h2>Your team&apos;s review items</h2>
      {!data.violations.length && <p className="fine">None.</p>}
      <ul className="incidents">{data.violations.map(item => {
        const id = eventKey(item.event);
        return <li className="incident" key={id}><div><strong>{item.reason}</strong><p>{time(item.event.at)} · {item.decision}{item.applied ? ` · ${item.applied === 'time' ? '2 min no credit' : '5% points'}` : ''}</p></div>
          {!item.disputedAt && item.decision !== 'dismissed' && <button onClick={() => void send({ action: 'dispute', id })}>Dispute</button>}
          {item.disputedAt && <span className="fine">{item.decision === 'pending' ? 'Disputed · a marshal will review' : `Disputed · marshal ruled: ${item.decision}`}</span>}</li>;
      })}</ul>
    </section>
  </Shell>;
}
