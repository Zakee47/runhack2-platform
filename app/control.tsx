'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { trackingModes } from '../lib/laps';
import { eventKey, tracks } from '../lib/race';
import type { PenaltyMode, Snapshot, Track, Violation } from '../lib/race';

type View = 'leaderboard' | 'runner' | 'organizer';
type Action = Record<string, string | number | null>;
type Submit = (action: Action, quiet?: boolean) => Promise<boolean>;
type Standing = Snapshot['teams'][number];
const trackingLabels = { 'phone-only': 'Phone-only', rfid: 'RFID', hybrid: 'Hybrid' };

function LapList({ laps }: { laps: Standing['laps'] }) {
  if (!laps.length) return <small className="strava-cross-check">No timed laps</small>;
  return <details className="lap-sources">
    <summary>{laps.length} timed {laps.length === 1 ? 'lap' : 'laps'}</summary>
    <ol>{laps.map(lap => <li key={lap.id}>{lap.source === 'phone' ? 'Phone GPS' : lap.simulated ? 'RFID (simulated)' : 'RFID'}</li>)}</ol>
  </details>;
}
const nav: { id: View; href: string; title: string }[] = [
  { id: 'leaderboard', href: '/', title: 'Leaderboard' }, { id: 'runner', href: '/runner', title: 'Runner' },
  { id: 'organizer', href: '/organizer', title: 'Organizer' },
];
const divisionClubs: Record<Track, string | undefined> = {
  Startup: process.env.NEXT_PUBLIC_STRAVA_STARTUP_CLUB_URL,
  Indie: process.env.NEXT_PUBLIC_STRAVA_INDIE_CLUB_URL,
};

function km(metres: number) { return (metres / 1000).toFixed(2); }
function distanceDelta(metres: number) {
  return metres === 0 ? '0.00 km' : `${metres < 0 ? '−' : '+'}${km(Math.abs(metres))} km`;
}
function clubLink(track: Track) {
  const url = divisionClubs[track];
  return url && /^https:\/\/(?:www\.)?strava\.com\/clubs\/[\w-]+\/?$/.test(url) ? url : undefined;
}
function pace(speed: number | null) {
  if (!speed || speed < 0.25) return '—';
  const seconds = Math.round(1000 / speed);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
function clock(ms: number) {
  const mins = Math.floor(Math.max(0, ms) / 60000);
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
}
function eventClock(ms: number, startsAt: number) {
  const minutes = 12 * 60 + 30 + Math.floor((ms - startsAt) / 60000);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function TrackArt() {
  return <div className="track-art" aria-hidden="true"><svg viewBox="0 0 480 300" fill="none">
    <g transform="rotate(-29 240 150)" stroke="currentColor">
      <rect x="28" y="40" width="423" height="216" rx="108" />
      <rect x="39" y="51" width="401" height="194" rx="97" />
      <rect x="50" y="62" width="379" height="172" rx="86" />
      <rect x="61" y="73" width="357" height="150" rx="75" />
      <rect x="72" y="84" width="335" height="128" rx="64" />
      <path d="M292 40v44M303 40v44M314 40v44" />
      <path d="M114 223h222a75 75 0 0 0 0-150H118" stroke="#ffb19c" strokeWidth="3" strokeDasharray="4 10" />
      <circle cx="327" cy="223" r="7" fill="#ffb19c" stroke="none" />
    </g>
  </svg></div>;
}

export function Control({ view, strava }: { view: View; strava?: string }) {
  const [race, setRace] = useState<Snapshot>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const apply = useCallback((next: Snapshot) => setRace(previous => !previous || next.now >= previous.now ? next : previous), []);
  useEffect(() => {
    const controller = new AbortController();
    let fetching = false;
    async function refresh() {
      if (fetching) return;
      fetching = true;
      try {
        const response = await fetch('/api/race', { cache: 'no-store', signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        apply(data);
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Race data unavailable.');
      } finally { fetching = false; }
    }
    void refresh();
    const interval = window.setInterval(refresh, 3000);
    return () => { controller.abort(); window.clearInterval(interval); };
  }, [apply]);

  const submit: Submit = useCallback(async (action, quiet) => {
    if (!quiet && lock.current) return false;
    if (!quiet) { lock.current = true; setBusy(true); setError(''); }
    try {
      const response = await fetch('/api/race', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      apply(data);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed.');
      return false;
    } finally {
      if (!quiet) { lock.current = false; setBusy(false); }
    }
  }, [apply]);

  return <>
    <header className="mast"><div className="mast-inner">
      <Link className="wordmark" href="/"><span className="mark" aria-hidden="true">↯</span><span>RUN HACK <i>02</i></span></Link>
      <nav aria-label="Race views">{nav.map(item => <Link key={item.id} href={item.href} aria-current={view === item.id ? 'page' : undefined}>{item.title}</Link>)}</nav>
      <span className="demo-badge"><span /> DEMO DATA</span>
    </div></header>
    <main>
      {error && <p className="alert" role="alert">{error}</p>}
      {!race ? <p className="loading" role="status">Loading race control…</p>
        : view !== 'leaderboard' && 'raceDay' in race && (race.raceDay as { mode: string }).mode === 'race'
          ? <p className="panel">The race is live. Runners use the <Link href="/track">runner page</Link>; organizers and marshals use the <Link href="/desk">race desk</Link>.</p>
        : view === 'leaderboard' ? <Board race={race} />
          : view === 'runner' ? <Runner race={race} submit={submit} busy={busy} strava={strava} />
            : <Organizer race={race} submit={submit} busy={busy} />}
    </main>
    <footer>RUN HACK 02 <span>San Francisco · April 2027 · Relay rehearsal</span></footer>
  </>;
}

function Board({ race }: { race: Snapshot }) {
  const [track, setTrack] = useState<Track>('Startup');
  const entries = race.teams.filter(team => team.track === track);
  return <>
    <section className="hero">
      <TrackArt />
      <div className="hero-copy"><p className="eyebrow"><span className="pulse" /> SIMULATED LIVE · SAN FRANCISCO</p>
        <h1>Run the relay.<br />Ship the build.</h1>
        <p>One runner, one active coder. See how far teams have gone and what they’re building along the way.</p>
        <Link className="button hero-button" href="/runner">Try a relay leg <span aria-hidden="true">↗</span></Link>
      </div>
      <div className="hero-legend"><span>CODING WINDOW</span><strong>12:30–18:00 PT</strong><span>{clock(race.endsAt - race.now)} remaining in demo</span></div>
    </section>
    <section className="stats" aria-label="Race totals">
      <Stat label="Teams on the board" value={String(race.teams.length)} hint="20 startup · 20 indie" />
      <Stat label="Active relay legs" value={String(race.teams.filter(team => team.runner).length)} hint="At most one per team" />
      <Stat label="Combined distance" value={`${Math.round(race.teams.reduce((sum, team) => sum + team.metres, 0) / 1000)} km`} hint={`${trackingLabels[race.trackingMode]} · seeded demo + timed laps`} />
    </section>
    <section className="panel" aria-labelledby="strava-clubs">
      <h2 id="strava-clubs">Division Strava Clubs</h2>
      <div className="actions">{tracks.map(item => {
        const url = clubLink(item);
        return url ? <a key={item} className="text-link" href={url} target="_blank" rel="noreferrer">{item} Division Club ↗</a>
          : <small key={item}>{item} Division Club · link pending</small>;
      })}</div>
      <p className="fine">Native Strava community hubs, not live feeds. Club activity, member and admin endpoints were removed in September 2026.</p>
    </section>
    <section className="board" aria-labelledby="standings-title">
      <div className="section-head"><div><p className="eyebrow">01 / STANDINGS</p><h2 id="standings-title">Live leaderboard</h2></div>
        <div className="segment" aria-label="Track">{tracks.map(item => <button key={item} aria-pressed={item === track} onClick={() => setTrack(item)}>{item}</button>)}</div>
      </div>
      <div className="results" role="table" aria-label={`${track} team scores`}>
        <div className="result result-head" role="row"><span role="columnheader">Rank</span><span role="columnheader">Team / Build</span><span role="columnheader">Official distance</span><span role="columnheader">Judged / 100</span><span role="columnheader">Score</span></div>
        {entries.map((team, index) => <div className="result" role="row" key={team.id}>
          <span className="rank" role="cell">{String(index + 1).padStart(2, '0')}</span>
          <span className="result-team" role="cell"><strong>{team.name}</strong><small>{team.build}</small>
            {team.confirmed > 0 && <small className="sanction">{team.confirmed} confirmed{team.deduction > 0 && ` · −${Math.round(team.deduction * 100)}%`}</small>}
            {team.scoredMetres < team.metres && <small className="sanction">{km(team.scoredMetres)} km scored</small>}
          </span>
          <span role="cell"><strong>{km(team.metres)}</strong><small> km</small>
            <LapList laps={team.laps} />
            <small className="strava-cross-check">{team.stravaLegs ? `Strava demo ${km(team.stravaMetres)} km` : 'Strava demo —'}
              {team.stravaDelta !== null && <><br />Matched legs: {distanceDelta(team.stravaDelta)}</>}
            </small>
          </span>
          <span className="judged" role="cell">{team.projectScore}</span>
          <strong className="score" role="cell">{Math.round(team.score)}</strong>
        </div>)}
      </div>
      <p className="fine">Score = credited distance (km) × judged project score, less confirmed points deductions. Each track is ranked separately.</p>
      <p className="fine">Official timing: {race.trackingMode === 'phone-only' ? 'phone GPS checkpoints' : 'RFID crossings'}. Incomplete laps at tap-out never count. Strava cross-checks are synthetic and never affect scoring or penalties. Showing real Strava data venue-wide would require written Strava approval under <a href="https://www.strava.com/legal/api_policy" className="text-link">API Policy §2.3</a>.</p>
    </section>
    <StravaRecap race={race} />
  </>;
}

function StravaRecap({ race }: { race: Snapshot }) {
  const [teamId, setTeamId] = useState('startup-1');
  const [copyStatus, setCopyStatus] = useState('');
  const team = race.teams.find(item => item.id === teamId)!;
  const club = clubLink(team.track);
  const recap = `Run Hack 02 relay · ${team.name} (${team.track})\nOfficial relay distance (demo): ${km(team.metres)} km\nLegs in this preview: ${team.completedLegs} completed, ${team.runner ? 1 : 0} active\nBuilt: ${team.build}\n${team.track} Division Club: ${club ?? 'link pending'}`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(recap);
      setCopyStatus(`Copied the recap for ${team.name}.`);
    } catch {
      setCopyStatus('Clipboard unavailable. Select and copy the recap text manually.');
    }
  }
  return <section className="panel strava-recap" aria-labelledby="strava-recap">
    <h2 id="strava-recap">Post-event Strava Recap</h2>
    <p className="fine">Copy this text for a Strava activity description. It uses only Run Hack relay and build data.</p>
    <TeamSelect race={race} teamId={teamId} setTeamId={id => { setTeamId(id); setCopyStatus(''); }} />
    <label>Recap text<textarea readOnly rows={5} value={recap} /></label>
    <div className="actions"><button className="button secondary" onClick={() => void copy()}>Copy recap</button>
      {copyStatus && <span className="fine" role="status">{copyStatus}</span>}</div>
  </section>;
}

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return <div className="stat"><span>{label}</span><strong>{value}</strong><small>{hint}</small></div>;
}

function TeamSelect({ race, teamId, setTeamId }: { race: Snapshot; teamId: string; setTeamId: (id: string) => void }) {
  return <label>Team<select value={teamId} onChange={event => setTeamId(event.target.value)}>
    {tracks.map(track => <optgroup key={track} label={track}>{race.teams.filter(team => team.track === track).sort((a, b) => Number(a.id.split('-')[1]) - Number(b.id.split('-')[1])).map(team => <option key={team.id} value={team.id}>{team.name}</option>)}</optgroup>)}
  </select></label>;
}

type SensorMode = 'off' | 'phone' | 'moving' | 'slow' | 'stopped';
type MotionPermission = typeof DeviceMotionEvent & { requestPermission?: () => Promise<string> };

function Runner({ race, submit, busy, strava }: { race: Snapshot; submit: Submit; busy: boolean; strava?: string }) {
  const [teamId, setTeam] = useState('startup-1');
  const [memberId, setMember] = useState('startup-1-1');
  const [code, setCode] = useState('');
  const [sensorMode, setSensor] = useState<SensorMode>('off');
  const [sensorNotice, setNotice] = useState('');
  const [locationNotice, setLocationNotice] = useState('');
  const [link, setLink] = useState('');
  const [linkSaved, setLinkSaved] = useState(false);
  const team = race.teams.find(item => item.id === teamId)!;
  const stravaLegs = race.stravaSyncs.filter(sync => sync.teamId === teamId && sync.memberId === memberId);
  const canTrack = team.runner?.id === memberId;
  const acceleration = useRef<number | null>(null);
  const sampling = useRef(false);
  const changeTeam = (id: string) => { setTeam(id); setMember(`${id}-1`); setCode(''); setSensor('off'); setLink(''); setLinkSaved(false); };
  async function phone() {
    if (!navigator.geolocation || !window.isSecureContext) { setNotice('Phone tracking needs a secure HTTPS page and location permission. Try simulated motion instead.'); return; }
    setLocationNotice('');
    acceleration.current = null;
    try {
      const sensor = window.DeviceMotionEvent as MotionPermission | undefined;
      if (sensor?.requestPermission && await sensor.requestPermission() !== 'granted') setNotice('Motion permission was declined; GPS is still available.');
      else setNotice('');
    } catch { setNotice('Motion permission was unavailable; GPS is still available.'); }
    setSensor('phone');
  }
  useEffect(() => {
    if (!canTrack || sensorMode === 'off') return;
    const send = async (data: Action) => {
      if (sampling.current) return;
      sampling.current = true;
      try { await submit({ action: 'sample', teamId, memberId, ...data }, true); }
      finally { sampling.current = false; }
    };
    if (sensorMode !== 'phone') {
      const update = () => void send({ simulatedSpeed: sensorMode === 'moving' ? 2.8 : sensorMode === 'slow' ? 0.8 : 0 });
      update();
      const handle = window.setInterval(update, 3000);
      return () => window.clearInterval(handle);
    }
    const onMotion = (event: DeviceMotionEvent) => {
      const a = event.acceleration;
      if (a && a.x != null && a.y != null && a.z != null) acceleration.current = Math.min(100, Math.hypot(a.x, a.y, a.z));
    };
    window.addEventListener('devicemotion', onMotion);
    const watch = navigator.geolocation.watchPosition(({ coords, timestamp }) => {
      setLocationNotice('');
      void send({ at: timestamp, lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy, speed: coords.speed, motion: acceleration.current });
    }, problem => setLocationNotice(`Location unavailable: ${problem.message || 'check permissions or try simulated motion.'}`),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 12_000 });
    return () => { navigator.geolocation.clearWatch(watch); window.removeEventListener('devicemotion', onMotion); };
  }, [canTrack, memberId, sensorMode, submit, teamId]);

  const sampleAction = (kind: 'human' | 'autonomous', actor: string) => void submit({ action: 'simulate-agent', kind, teamId, memberId: actor });
  const other = race.members.find(person => person.teamId === teamId && person.id !== (team.runner?.id ?? memberId))!;
  const exchange = race.exchanges[teamId];
  const currentCode = exchange && exchange.expires > race.now ? exchange.code : '';
  return <>
    <div className="page-intro"><p className="eyebrow">02 / RUNNER CONSOLE</p><h1>Check in at the handoff zone</h1><p>Keep moving to interact with your agent. Tap out when you’re ready for a teammate to take over.</p></div>
    <section className="panels">
      <div className="panel"><h2>Your relay leg</h2>
        <div className="fields"><TeamSelect race={race} teamId={teamId} setTeamId={changeTeam} />
          <label>Runner<select value={memberId} onChange={event => { setMember(event.target.value); setSensor('off'); }}>{race.members.filter(item => item.teamId === teamId).map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label>
        </div>
        <p className="state"><span className="dot" />{team.runner ? `${team.runner.name} is on the track` : 'No active runner'}</p>
        {canTrack ? <button className="button danger" disabled={busy} onClick={async () => { setSensor('off'); await submit({ action: 'end', teamId, memberId }); }}>Tap out / hand off</button>
          : !team.runner && <form onSubmit={async event => { event.preventDefault(); if (await submit({ action: 'start', teamId, memberId, code })) setCode(''); }}>
            <label>Handoff-zone code<input inputMode="numeric" autoComplete="off" pattern="[0-9]{6}" value={code} onChange={event => setCode(event.target.value)} required maxLength={6} placeholder="6 digits" /></label>
            <div className="actions"><button className="button" disabled={busy}>Start leg</button>
              <button className="button secondary" type="button" disabled={busy} onClick={() => void submit({ action: 'exchange', teamId })}>Simulate marshal check-in</button>
            </div>
            <p className="fine">{currentCode ? <>Demo handoff code: <strong>{currentCode}</strong>. Enter it above to start.</> : 'A marshal can issue a fresh code from the Organizer view.'}</p>
          </form>}
      </div>
      <div className="panel"><h2>Motion & pace</h2>
        <div className="metrics"><div><span>Current pace</span><strong>{canTrack ? pace(team.speed) : '—'}</strong><small>min/km</small></div>
          <div><span>Team distance</span><strong>{km(team.metres)}</strong><small>km · {team.laps.length} timed {team.laps.length === 1 ? 'lap' : 'laps'}</small></div></div>
        <p className={canTrack && team.status !== 'Moving' ? 'state warning' : 'state'}><span className="dot" />{canTrack ? team.stopExceeded ? 'Stationary for 30 seconds or more' : team.status : 'Start a leg to track'}</p>
        <p className="fine">Demo brisk-walk minimum: {pace(race.minSpeed)} min/km. Stay aware of your surroundings; use voice where possible.</p>
        <p className="fine">{race.trackingMode === 'phone-only' ? 'GPS must pass the course checkpoints in order to score a lap.' : 'Chips count official laps. Use phone sensors to verify motion.'} Incomplete laps don’t count at tap-out.</p>
        <button className="button secondary" disabled={!canTrack || sensorMode === 'phone'} onClick={() => void phone()}>Use phone sensors</button>
        {sensorMode === 'phone' && <p className="fine">Keep this page in the foreground. Device motion: {team.acceleration === null ? 'not reported' : `${team.acceleration.toFixed(1)} m/s²`}.</p>}
        {canTrack && sensorMode === 'phone' && locationNotice && <p className="fine" role="status">{locationNotice}</p>}
        {sensorNotice && <p className="fine" role="status">{sensorNotice}</p>}
        <div className="chips" aria-label="Simulated motion">
          {([['moving', 'Simulate moving'], ['slow', 'Slow'], ['stopped', 'Stop']] as const).map(([id, text]) =>
            <button disabled={!canTrack} key={id} aria-pressed={sensorMode === id} onClick={() => { setNotice(''); setSensor(id); }}>{text}</button>)}
        </div>
      </div>
      <div className="panel"><h2>Fair-play drill</h2><p>Send metadata-only demo events. No prompts go to an agent.</p>
        <div className="actions">
          <button className="button" disabled={busy} onClick={() => sampleAction('human', memberId)}>Send runner interaction</button>
          <button className="button secondary" disabled={busy} onClick={() => sampleAction('human', other.id)}>Send teammate interaction</button>
          <button className="button secondary" disabled={busy} onClick={() => sampleAction('autonomous', memberId)}>Agent continues autonomously</button>
        </div>
        <Link className="text-link" href="/organizer">Open the review queue ↗</Link>
      </div>
      <div className="panel"><h2>Strava leg sync</h2><p>After tap-out, stop and save separately in Strava. This preview simulates a saved activity; nothing is sent to Strava or used for scoring or penalties.</p>
        <div className="actions"><button className="button" disabled={busy} onClick={() => void submit({ action: 'simulateStravaLeg', teamId, memberId })}>Simulate Strava leg sync (webhook)</button></div>
        <h3>My Strava Legs (private cross-check)</h3>
        <p className="fine">This runner view filters synthetic data only. Real syncs would require athlete authentication.</p>
        {stravaLegs.length ? <ul className="strava-legs">{stravaLegs.map(sync => <li key={sync.id}>
          <strong>{km(sync.distanceMetres)} km</strong> <small>{sync.relayMetres === null ? 'No matching official leg' : `${distanceDelta(sync.distanceMetres - sync.relayMetres)} vs relay`}</small>
          <small>Activity ID: {sync.activityId}</small>
        </li>)}</ul> : <p className="fine">No simulated Strava legs for this runner yet.</p>}
        {strava && <p className="fine" role="status">{strava === 'scaffold' ? 'Authorization returned. Activity import is not implemented.' : strava === 'unconfigured' ? 'Strava OAuth is not configured for this preview.' : 'Authorization was cancelled or expired.'}</p>}
        <form onSubmit={async event => { event.preventDefault(); if (await submit({ action: 'strava-link', teamId, url: link })) { setLinkSaved(true); setLink(''); } }}>
          <label>Activity link<input type="url" value={link} onChange={event => setLink(event.target.value)} placeholder="https://www.strava.com/activities/…" required /></label>
          <div className="actions"><button className="button secondary" disabled={busy}>Save recap link</button><Link className="text-link" href="/api/strava/connect" prefetch={false}>Try OAuth setup ↗</Link></div>
        </form>
        {linkSaved && <p className="fine" role="status">Recap link saved.</p>}
        {team.strava && <a className="text-link" href={team.strava} target="_blank" rel="noreferrer">View saved Strava activity ↗</a>}
      </div>
    </section>
  </>;
}

function Organizer({ race, submit, busy }: { race: Snapshot; submit: Submit; busy: boolean }) {
  const [teamId, setTeam] = useState('startup-1');
  const [score, setScore] = useState('');
  const [filter, setFilter] = useState<'pending' | 'all'>('pending');
  const team = race.teams.find(item => item.id === teamId)!;
  const pending = race.violations.filter(item => item.decision === 'pending').length;
  const listed = race.violations.filter(item => filter === 'all' || item.decision === 'pending');
  const exchange = race.exchanges[teamId];
  return <>
    <div className="page-intro"><p className="eyebrow">03 / ORGANIZER DESK</p><h1>Race control.</h1><p>Review suspected rule breaks, manage handoffs, and keep both tracks moving.</p></div>
    <section className="stats" aria-label="Operations totals"><Stat label="Pending reviews" value={String(pending)} hint="Includes automatic time penalties" />
      <Stat label="Agent events" value={String(race.usage.events)} hint="Human, autonomous and usage events" />
      <Stat label="Tokens reported" value={(race.usage.input + race.usage.output).toLocaleString()} hint={`${race.usage.input.toLocaleString()} in · ${race.usage.output.toLocaleString()} out · optional`} /></section>
    <section className="panels">
      <div className="panel"><h2>Marshal check-in</h2><TeamSelect race={race} teamId={teamId} setTeamId={id => { setTeam(id); setScore(''); }} />
        <p className="fine">Issue a one-use code only after you see the incoming runner in the marked handoff zone. Codes expire after five minutes.</p>
        <button className="button" disabled={busy || !!team.runner} onClick={() => void submit({ action: 'exchange', teamId })}>Issue handoff code</button>
        {team.runner ? <p className="fine">Active: {team.runner.name}. They must tap out first.</p>
          : exchange && exchange.expires > race.now && <p className="exchange" role="status">{exchange.code}</p>}
        <form className="judge-form" onSubmit={event => { event.preventDefault(); void submit({ action: 'judged-score', teamId, score: Number(score) }); }}>
          <label>Judged score (0–100)<input type="number" min={0} max={100} step={0.1} value={score} placeholder={String(team.projectScore)} onChange={event => setScore(event.target.value)} required /></label>
          <button className="button secondary" disabled={busy}>Save score</button>
        </form>
      </div>
      <div className="panel"><h2>Lap timing</h2>
        <label>Tracking mode<select disabled={busy} value={race.trackingMode} onChange={event => void submit({ action: 'tracking-mode', mode: event.target.value })}>
          {trackingModes.map(mode => <option key={mode} value={mode}>{trackingLabels[mode]}</option>)}
        </select></label>
        <p className="fine">{race.lapMetres} m per complete lap. {race.trackingMode === 'hybrid' ? 'RFID scores; phone GPS corroborates.' : race.trackingMode === 'rfid' ? 'RFID crossings score; phones still measure motion.' : 'Ordered phone GPS checkpoints score.'} Changing mode discards in-progress laps, not completed ones.</p>
        {race.chipSimulation && race.trackingMode !== 'phone-only' && <>
          <button className="button secondary" disabled={busy || !team.runner} onClick={() => void submit({ action: 'simulate-chip', teamId })}>Simulate chip read</button>
          <p className="fine">Selected team: {team.name}. The first crossing starts a lap; allow at least {race.minLapSeconds} seconds between crossings.</p>
        </>}
        <LapList laps={team.laps} />
      </div>
      <div className="panel"><h2>Penalty policy</h2>
        <p className="fine">Prompting while stationary or by anyone other than the active runner triggers a 2-minute no-credit interval. Below-pace prompts go to review; missing motion alone cannot be penalized.</p>
        <p className="fine">Only a marshal can dock points after review. Choosing points replaces any time penalty for that incident. Dismiss an incorrect finding to restore credit; never ask a runner to run extra.</p>
      </div>
    </section>
    <section className="board" aria-labelledby="timing-review">
      <div className="section-head"><h2 id="timing-review">Timing review</h2></div>
      {race.lapDisagreements.length ? <ul>{race.lapDisagreements.map(lap => <li key={lap.id}>
        {race.teams.find(team => team.id === lap.teamId)?.name}: {lap.source === 'rfid' ? `${lap.simulated ? 'Simulated RFID' : 'RFID'} lap, no matching phone lap` : 'Phone lap, no matching RFID lap'}. No score adjustment.
      </li>)}</ul> : <p className="fine">No unresolved differences between RFID and phone laps.</p>}
    </section>
    <section className="board" aria-labelledby="review-heading">
      <div className="section-head"><div><p className="eyebrow">FAIR-PLAY QUEUE</p><h2 id="review-heading">Incidents</h2></div>
        <div className="segment" aria-label="Filter incidents"><button aria-pressed={filter === 'pending'} onClick={() => setFilter('pending')}>Pending</button><button aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>All</button></div>
      </div>
      {listed.length ? <div className="incidents">{listed.map(item => <Incident key={eventKey(item.event)} item={item} race={race} submit={submit} busy={busy} />)}</div>
        : <p className="fine">No incidents in this view.</p>}
    </section>
    <section className="board"><div className="section-head"><h2>Live teams</h2></div>
      <div className="teams-live">{race.teams.map(item => {
        const usage = race.usage.byTeam[item.id];
        return <div key={item.id}><span><strong>{item.name}</strong><small>{item.track}{usage && ` · ${usage.events} events · ${(usage.input + usage.output).toLocaleString()} tokens reported`}</small></span>
          <span>{item.runner ? `${item.runner.name} · ${item.stopExceeded ? 'Stationary 30s+' : item.status}` : 'Waiting for check-in'}</span></div>;
      })}</div>
    </section>
  </>;
}

function Incident({ item, race, submit, busy }: { item: Violation; race: Snapshot; submit: Submit; busy: boolean }) {
  const [mode, setMode] = useState<PenaltyMode>(item.applied ?? 'points');
  const team = race.teams.find(entry => entry.id === item.event.teamId) as Standing;
  const name = race.members.find(member => member.id === item.event.memberId)?.name;
  const change = (decision: 'confirmed' | 'dismissed') => void submit({ action: 'review', decision, id: eventKey(item.event), mode });
  return <article className="incident">
    <div><span className={`verdict verdict-${item.decision}`}>{item.decision}</span><h3>{item.reason}</h3><p>{team.name} · {name} · {item.event.harness} · {eventClock(item.event.at, race.startsAt)} demo race time</p>
      {item.applied === 'time' && <p>{item.decision === 'pending' ? 'Automatic time penalty applied' : 'Time penalty confirmed'}</p>}
      {item.applied === 'points' && <p>Points deduction confirmed</p>}
    </div>
    <div className="incident-actions">
      {item.reason !== 'Motion unverified' && <label>Sanction<select value={mode} onChange={event => setMode(event.target.value as PenaltyMode)}><option value="points">Dock points</option><option value="time">Track-time</option></select></label>}
      <div className="actions">
        {item.reason !== 'Motion unverified' && <button className="button" disabled={busy || (item.decision === 'confirmed' && item.applied === mode)} onClick={() => change('confirmed')}>{item.decision === 'confirmed' ? 'Override' : 'Confirm'}</button>}
        <button className="button secondary" disabled={busy || item.decision === 'dismissed'} onClick={() => change('dismissed')}>{item.applied ? 'Reverse' : 'Dismiss'}</button>
      </div>
    </div>
  </article>;
}
