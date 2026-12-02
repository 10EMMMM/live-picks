// GET /api/plan — schedule-driven planner for the share-picks robot. Called every 10 min by Supabase pg_cron
// (header: Authorization: Bearer <CRON_SECRET>). Reads the real NBA schedule each run, so moved tips move the jobs.
//   picks   : at first tip - 5 h (until first tip), unless the live site already has picks for that slate
//   late    : at first tip - 2 h, if the site still has no picks for that slate (logged for review)
//   results : when every game of the slate is final (or postponed)
// Jobs run in the private GitHub repo 10EMMMM/potg-renderer (workflows picks.yml / results.yml).
// Env: CRON_SECRET, GITHUB_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
//      PLAN_MODE = on (dispatch) | off (log only). Add ?dry=1 to any call to force log-only.
// Lines watch: with BETTINGPROS_API_KEY set, each run also checks when BettingPros player-prop lines (points
// market) show up for each upcoming slate and records it in Supabase public.bp_lines (first seen, all games).
import { ESPN, SITE, getJSON } from './_core.js';

export const config = { runtime: 'edge' };

const REPO = '10EMMMM/potg-renderer';
const H = 3600e3;

function sb(path, init = {}) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return fetch(`${process.env.SUPABASE_URL}/rest/v1/${path}`, {
    ...init, headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
}

// ET calendar date (handles EST/EDT) for a Date, as YYYY-MM-DD
const etDate = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const addDays = (ymd, n) => { const t = new Date(ymd + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const ph = (d) => new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(d) + ' PH';

async function dispatch(kind, slate) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/dispatches`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'live-picks-plan' },
    body: JSON.stringify({ event_type: kind, client_payload: { date: slate } }),
  });
  return r.status;
}

async function claim(slate, kind, first, detail) {
  const r = await sb('slate_jobs?on_conflict=slate,kind', {
    method: 'POST', body: JSON.stringify({ slate, kind, first_tip: first ? first.toISOString() : null, detail }),
    headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
  });
  return r.ok && (await r.json()).length === 1;
}

// BettingPros points props for a slate: {props, games} (games = distinct event ids). Never throws.
async function bpCount(slate) {
  const key = process.env.BETTINGPROS_API_KEY;
  if (!key) return null;
  const headers = { 'x-api-key': key, Referer: 'https://www.bettingpros.com/', Accept: 'application/json',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0 Safari/537.36' };
  try {
    let url = `https://api.bettingpros.com/v3/props?sport=NBA&market_id=156&date=${slate}&limit=100&ev_threshold=false`;
    const events = new Set();
    let props = 0;
    for (let page = 0; url && page < 10; page++) {
      const r = await fetch(url, { headers });
      if (!r.ok) return { error: `bettingpros ${r.status}` };
      const d = await r.json();
      for (const p of d.props || []) { props++; events.add(p.event_id); }
      const next = d._pagination?.next;
      url = next ? `https://api.bettingpros.com${next}` : null;
    }
    return { props, games: events.size };
  } catch (e) {
    return { error: String(e?.message || e) };
  }
}

// Record the lines check for one slate (only until every game has lines).
async function watchLines(slate, games, first, now, row) {
  if (row?.all_games_at) return { slate, first_seen: row.first_seen_at, all_games: row.all_games_at, done: true };
  const c = await bpCount(slate);
  if (!c) return { slate, skipped: 'no BETTINGPROS_API_KEY' };
  if (c.error) return { slate, error: c.error };
  const at = now.toISOString();
  const patch = { slate, games, first_tip: first.toISOString(), last_checked_at: at, last_games: c.games,
    last_props: c.props, checks: (row?.checks || 0) + 1 };
  if (c.props > 0 && !row?.first_seen_at) { patch.first_seen_at = at; patch.first_seen_games = c.games; }
  if (games > 0 && c.games >= games) patch.all_games_at = at;
  await sb('bp_lines?on_conflict=slate', { method: 'POST', body: JSON.stringify(patch),
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' } });
  return { slate, props: c.props, games_with_lines: c.games, games,
    first_seen: patch.first_seen_at || row?.first_seen_at || null, all_games: patch.all_games_at || null };
}

export default async function handler(req) {
  const auth = req.headers.get('authorization') || '';
  if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) return new Response('unauthorized', { status: 401 });
  try {
    const url = new URL(req.url);
    const dry = url.searchParams.get('dry') === '1' || (process.env.PLAN_MODE || 'off').toLowerCase() !== 'on';
    const now = url.searchParams.get('now') ? new Date(url.searchParams.get('now')) : new Date(); // ?now= for testing
    const today = etDate(now);
    const jobsRows = await (await sb(`slate_jobs?slate=gte.${addDays(today, -2)}&select=slate,kind`)).json();
    const jobs = new Set((Array.isArray(jobsRows) ? jobsRows : []).map((j) => `${j.slate}|${j.kind}`));
    let sitePicks = null;
    try { sitePicks = (await getJSON(`${SITE}/data/picks.json?v=${Date.now()}`)).slate_date_et || null; } catch { /* site down: treat as none */ }

    const lineRows = await (await sb(`bp_lines?slate=gte.${today}&select=*`)).json();
    const linesBy = new Map((Array.isArray(lineRows) ? lineRows : []).map((r) => [r.slate, r]));
    const slates = [], actions = [], lines = [];
    for (const slate of [addDays(today, -1), today, addDays(today, 1), addDays(today, 2)]) {
      const sbd = await getJSON(`${ESPN}/scoreboard?dates=${slate.replace(/-/g, '')}`);
      const evs = sbd.events || [];
      if (!evs.length) { slates.push({ slate, games: 0 }); continue; }
      const tips = evs.map((e) => new Date(e.date)).sort((a, b) => a - b);
      const first = tips[0], last = tips[tips.length - 1];
      const done = evs.every((e) => e.status.type.state === 'post' || /POSTPONED|CANCELED/.test(e.status.type.name));
      const info = { slate, games: evs.length, first_tip: ph(first), last_tip: ph(last), all_final: done,
        picks_window: `${ph(new Date(first - 5 * H))} → ${ph(first)}`, site_has_picks: sitePicks === slate };
      slates.push(info);
      // lines watch: upcoming slates only (today .. +2), until the first tip
      if (slate >= today && now < first) lines.push(await watchLines(slate, evs.length, first, now, linesBy.get(slate)));

      // picks: first tip - 5 h .. first tip, once per slate, not if the site already has this slate's picks
      if (now >= first - 5 * H && now < first && !jobs.has(`${slate}|picks`) && sitePicks !== slate) {
        if (dry) actions.push({ would: 'dispatch picks', slate });
        else if (await claim(slate, 'picks', first, { at: now.toISOString() })) {
          const st = await dispatch('picks', slate);
          if (st >= 300) await sb(`slate_jobs?slate=eq.${slate}&kind=eq.picks`, { method: 'DELETE' }); // retry next run
          actions.push({ dispatched: 'picks', slate, github: st });
        }
      }
      // late: still no picks on the site 2 h before first tip
      if (now >= first - 2 * H && now < first && sitePicks !== slate && !jobs.has(`${slate}|late`)) {
        if (dry) actions.push({ would: 'log late', slate });
        else if (await claim(slate, 'late', first, { site_slate: sitePicks, at: now.toISOString() })) actions.push({ late: slate });
      }
      // results: every game final/postponed
      if (done && !jobs.has(`${slate}|results`)) {
        if (dry) actions.push({ would: 'dispatch results', slate });
        else if (await claim(slate, 'results', first, { at: now.toISOString() })) {
          const st = await dispatch('results', slate);
          if (st >= 300) await sb(`slate_jobs?slate=eq.${slate}&kind=eq.results`, { method: 'DELETE' });
          actions.push({ dispatched: 'results', slate, github: st });
        }
      }
    }
    return Response.json({ now: now.toISOString(), now_ph: ph(now), dry, site_picks_slate: sitePicks, slates, actions, lines });
  } catch (e) {
    return Response.json({ error: String(e?.message || e) }, { status: 500 });
  }
}
