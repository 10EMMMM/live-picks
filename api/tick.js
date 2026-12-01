// GET /api/tick  — called every minute by cron-job.org (header: Authorization: Bearer <CRON_SECRET>).
// Checks tonight's picks on ESPN; at halftime, start of Q4 and when a pick is decided (cashed / lost / final)
// it posts a poster to X (@houseofsnaplite) through Buffer. Supabase table live_posts remembers what was posted.
//
// Env (Vercel → Settings → Environment Variables):
//   CRON_SECRET, BUFFER_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
//   POST_MODE = now (default: publish immediately) | draft (Buffer drafts) | off (log only)
import { ESPN, SITE, getJSON, boxLookup, gameState, judge, cardData, caption, encode, norm, STAT_PARTS } from './_core.js';
// note: gameCard()/gameMoment()/gameCaption() are defined at the bottom of this file

export const config = { runtime: 'edge' };

const BUFFER_CHANNEL = '6b0e0b318541f09ecbff6326'; // houseofsnaplite (twitter)

function sb(path, init = {}) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return fetch(`${process.env.SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
}

// Claim a (slate, player, moment) slot. Returns true only for the first caller.
async function claim(row) {
  const r = await sb('live_posts?on_conflict=slate,player,moment', {
    method: 'POST', body: JSON.stringify(row),
    headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
  });
  if (!r.ok) throw new Error(`supabase claim ${r.status} ${await r.text()}`);
  return (await r.json()).length === 1;
}
const release = (row) => sb(`live_posts?slate=eq.${encodeURIComponent(row.slate)}&player=eq.${encodeURIComponent(row.player)}&moment=eq.${row.moment}`, { method: 'DELETE' });
const markPosted = (row, patch) => sb(`live_posts?slate=eq.${encodeURIComponent(row.slate)}&player=eq.${encodeURIComponent(row.player)}&moment=eq.${row.moment}`,
  { method: 'PATCH', body: JSON.stringify(patch) });

// Global spacing (anti-spam): every X post across all types needs a slot; at most 1 per POST_GAP_SECONDS (default 90).
async function takeSlot() {
  const gap = Math.max(30, parseInt(process.env.POST_GAP_SECONDS || '90', 10) || 90);
  const r = await sb('rpc/take_post_slot', { method: 'POST', body: JSON.stringify({ min_gap_seconds: gap }) });
  return r.ok && (await r.json()) === true;
}

async function bufferPost(text, imageUrl, mode) {
  if (mode === 'now' && !(await takeSlot())) throw new Error('waiting for posting slot (spacing)');
  const input ={ text, channelId: BUFFER_CHANNEL, schedulingType: 'automatic', mode: mode === 'now' ? 'shareNow' : 'addToQueue' };
  if (imageUrl) input.assets = [{ image: { url: imageUrl } }];
  if (mode === 'draft') input.saveToDraft = true;
  const q = `mutation CreatePost($input: CreatePostInput!) { createPost(input: $input) {
    ... on PostActionSuccess { post { id status } } ... on MutationError { message } } }`;
  const r = await fetch('https://api.buffer.com', {
    method: 'POST', headers: { Authorization: `Bearer ${process.env.BUFFER_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: q, variables: { input } }),
  });
  const body = await r.json();
  const res = body?.data?.createPost;
  if (!r.ok || body.errors || !res?.post) throw new Error(`buffer: ${JSON.stringify(body.errors || res?.message || r.status)}`);
  return res.post;
}

export default async function handler(req) {
  try {
    return await run(req);
  } catch (e) {
    return Response.json({ error: String(e?.message || e), stack: String(e?.stack || '').split('\n').slice(0, 4) }, { status: 500 });
  }
}

async function run(req) {
  const auth = req.headers.get('authorization') || '';
  const key = new URL(req.url).searchParams.get('key');
  if (!process.env.CRON_SECRET || (auth !== `Bearer ${process.env.CRON_SECRET}` && key !== process.env.CRON_SECRET)) {
    return new Response('unauthorized', { status: 401 });
  }
  const rawMode = (process.env.POST_MODE || 'now').trim().toLowerCase();
  const mode = ['now', 'draft', 'queue', 'off'].includes(rawMode) ? rawMode : 'off'; // typo → safe test mode
  if (new URL(req.url).searchParams.get('check')) { // setup check: can we reach Supabase + Buffer? (writes nothing)
    const s = await sb('live_posts?select=slate&limit=1');
    const b = await fetch('https://api.buffer.com', { method: 'POST',
      headers: { Authorization: `Bearer ${process.env.BUFFER_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '{ account { id } }' }) });
    return Response.json({ mode, supabase: s.status, buffer: b.status, ok: s.ok && b.ok });
  }
  const log = [];
  const picks = await getJSON(`${SITE}/data/picks.json?v=${Date.now()}`);
  const slate = picks.slate_date_et;
  const sbd = await getJSON(`${ESPN}/scoreboard?dates=${slate.replace(/-/g, '')}`);
  const live = sbd.events.filter((e) => e.status.type.state !== 'pre');
  if (!live.length) return Response.json({ slate, note: 'no games started', log });

  const summaries = await Promise.all(live.map((e) => getJSON(`${ESPN}/summary?event=${e.id}`).catch(() => null)));
  const players = {};
  for (const s of summaries.filter(Boolean)) {
    const gs = gameState(s), box = boxLookup(s);
    for (const [k, row] of Object.entries(box)) players[k] = { box: row, gs, plays: s.plays };
  }
  const doneRows = await (await sb(`live_posts?slate=eq.${slate}&select=player,moment`)).json();
  const done = new Set((Array.isArray(doneRows) ? doneRows : []).map((r) => `${r.player}|${r.moment}`));
  const has = (p, m) => done.has(`${p}|${m}`);

  for (const pick of picks.player_props) {
    const f = players[norm(pick.player)];
    if (!f || f.box.dnp) continue;
    const { box, gs, plays } = f;
    const value = (STAT_PARTS[pick.stat] || []).reduce((s, k) => s + (box[k] || 0), 0);
    const [status] = judge(pick, value, gs);
    const decided = status === 'cashed' || status === 'lost';
    let moment = null, label = null;
    if (decided && !has(pick.player, 'decided')) { moment = 'decided'; label = gs.state === 'post' ? 'final' : 'decided'; }
    // halftime / start-of-Q4 check-ins dropped 2026-12-01 (X ~50 posts/24h cap). Re-enable with CHECKINS_ENABLED=1.
    else if (process.env.CHECKINS_ENABLED === '1' && !decided && gs.state === 'in' && gs.period >= 4 && !has(pick.player, 'q4')) { moment = label = 'q4'; }
    else if (process.env.CHECKINS_ENABLED === '1' && !decided && gs.state === 'in' && gs.period < 4 && (gs.name === 'STATUS_HALFTIME' || gs.period >= 3)
             && !has(pick.player, 'halftime')) { moment = label = 'halftime'; }
    if (!moment) {
      // ---- pick-play updates: a play pushed the pick close to the line (text post, max 2 per pick) ----
      const pp = pickPlay(pick, value, gs, has);
      if (pp) {
        const row = { slate, player: pick.player, moment: pp.moment, status, value };
        if (mode === 'off') { log.push({ player: pick.player, moment: pp.moment, text: pickPlayText(pick, value, gs, plays, box, pp), posted: false }); continue; }
        if (!(await claim(row))) continue;
        if (pp.moment === 'warn2' && !has(pick.player, 'warn1')) await claim({ ...row, moment: 'warn1' }); // skip the softer warning
        try {
          const text = pickPlayText(pick, value, gs, plays, box, pp);
          const post = await bufferPost(text, null, mode);
          await markPosted(row, { buffer_id: post.id, caption: text });
          log.push({ player: pick.player, moment: pp.moment, value, buffer: post });
        } catch (e) {
          await release(row);
          log.push({ player: pick.player, moment: pp.moment, error: String(e.message || e) });
        }
      }
      continue;
    }

    const row = { slate, player: pick.player, moment, status, value };
    if (mode === 'off') { // test: show what would be posted, write nothing
      const c = cardData(pick, box, plays, gs, label, slate);
      log.push({ player: pick.player, moment: label, status, value, imageUrl: `${SITE}/card/${encode(c)}.png`, posted: false });
      continue;
    }
    if (!(await claim(row))) continue; // another tick got it first
    try {
      const c = cardData(pick, box, plays, gs, label, slate);
      const imageUrl = `${SITE}/card/${encode(c)}.png`;
      const pre = await fetch(imageUrl); // render + cache before Buffer fetches it
      if (!pre.ok) throw new Error(`card render ${pre.status}`);
      const text = caption(c);
      const post = await bufferPost(text, imageUrl, mode);
      await markPosted(row, { buffer_id: post.id, image_url: imageUrl, caption: text });
      log.push({ player: pick.player, moment: label, status, value, buffer: post });
    } catch (e) {
      await release(row); // retry next minute
      log.push({ player: pick.player, moment: label, error: String(e.message || e) });
    }
  }
  // ---- game score posters: every game, end of Q1 / halftime / end of Q3 / final ----
  // paused 2026-12-01 (user: picks-only posting). Re-enable with Vercel env SCORES_ENABLED=1.
  const scoresOn = process.env.SCORES_ENABLED === '1';
  const gdone = scoresOn ? await (await sb(`game_posts?slate=eq.${slate}&select=event_id,moment`)).json() : [];
  const gposted = new Set((Array.isArray(gdone) ? gdone : []).map((r) => `${r.event_id}|${r.moment}`));
  for (const ev of scoresOn ? live : []) {
    const moment = gameMoment(ev);
    if (!moment || gposted.has(`${ev.id}|${moment}`)) continue;
    const g = gameCard(ev, moment, slate, picks.player_props, players);
    const text = gameCaption(g);
    const row = { slate, event_id: ev.id, moment, matchup: g.matchup, score: `${g.away.s}-${g.home.s}` };
    if (mode === 'off') { log.push({ game: g.matchup, moment, imageUrl: `${SITE}/gcard/${encode(g)}.png`, posted: false }); continue; }
    const c = await sb('game_posts?on_conflict=slate,event_id,moment', { method: 'POST', body: JSON.stringify(row),
      headers: { Prefer: 'resolution=ignore-duplicates,return=representation' } });
    if (!c.ok || (await c.json()).length !== 1) continue;
    const key = `game_posts?slate=eq.${slate}&event_id=eq.${ev.id}&moment=eq.${moment}`;
    try {
      const imageUrl = `${SITE}/gcard/${encode(g)}.png`;
      const pre = await fetch(imageUrl);
      if (!pre.ok) throw new Error(`game card render ${pre.status}`);
      const post = await bufferPost(text, imageUrl, mode);
      await sb(key, { method: 'PATCH', body: JSON.stringify({ buffer_id: post.id, image_url: imageUrl, caption: text }) });
      log.push({ game: g.matchup, moment, buffer: post });
    } catch (e) {
      await sb(key, { method: 'DELETE' });
      log.push({ game: g.matchup, moment, error: String(e.message || e) });
    }
  }

  // ---- player of the game / notable player (rendered by the private potg-renderer GitHub Action) ----
  // paused 2026-12-01 (user: focus on picks + analysis). Re-enable with Vercel env POTG_ENABLED=1.
  if (process.env.POTG_ENABLED === '1') {
    try { await potg(slate, live, mode, log); } catch (e) { log.push({ potg: 'error', error: String(e.message || e) }); }
  }
  return Response.json({ slate, mode, log });
}

async function potg(slate, live, mode, log) {
  const finals = live.filter((e) => e.status.type.state === 'post');
  if (!finals.length) return;
  // 1) ask the renderer once per finished game (it renders every final of the slate each run)
  const jobs = await (await sb(`potg_jobs?slate=eq.${slate}&select=event_id`)).json();
  const asked = new Set((Array.isArray(jobs) ? jobs : []).map((j) => j.event_id));
  const fresh = finals.filter((e) => !asked.has(e.id));
  if (fresh.length && process.env.GITHUB_TOKEN && mode !== 'off') {
    for (const e of fresh) {
      await sb('potg_jobs?on_conflict=slate,event_id', { method: 'POST', body: JSON.stringify({ slate, event_id: e.id }),
        headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' } });
    }
    const r = await fetch('https://api.github.com/repos/10EMMMM/potg-renderer/dispatches', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'live-picks-tick' },
      body: JSON.stringify({ event_type: 'potg', client_payload: { date: slate } }),
    });
    log.push({ potg: 'render requested', games: fresh.map((e) => e.shortName), github: r.status });
    if (r.status >= 300) for (const e of fresh) await sb(`potg_jobs?slate=eq.${slate}&event_id=eq.${e.id}`, { method: 'DELETE' }); // retry later
  }
  // 2) post every rendered poster that is not posted yet
  const mr = await fetch(`${SITE}/cards/potg/${slate}/manifest.json?v=${Date.now()}`, { cache: 'no-store' });
  if (!mr.ok) return;
  const { posters = [] } = await mr.json();
  const done = await (await sb(`potg_posts?slate=eq.${slate}&select=event_id,role`)).json();
  const posted = new Set((Array.isArray(done) ? done : []).map((d) => `${d.event_id}|${d.role}`));
  for (const p of posters) {
    if (posted.has(`${p.event_id}|${p.role}`)) continue;
    const imageUrl = `${SITE}/${p.image}`;
    const text = potgCaption(p);
    if (mode === 'off') { log.push({ potg: p.name, role: p.role, imageUrl, posted: false }); continue; }
    const row = { slate, event_id: p.event_id, role: p.role, player: p.name, team: p.team, image_url: imageUrl, caption: text };
    const c = await sb('potg_posts?on_conflict=slate,event_id,role', { method: 'POST', body: JSON.stringify(row),
      headers: { Prefer: 'resolution=ignore-duplicates,return=representation' } });
    if (!c.ok || (await c.json()).length !== 1) continue;
    const key = `potg_posts?slate=eq.${slate}&event_id=eq.${p.event_id}&role=eq.${p.role}`;
    try {
      const head = await fetch(imageUrl, { method: 'HEAD' });
      if (!head.ok) throw new Error(`poster not served yet (${head.status})`);
      const post = await bufferPost(text, imageUrl, mode);
      await sb(key, { method: 'PATCH', body: JSON.stringify({ buffer_id: post.id }) });
      log.push({ potg: p.name, role: p.role, buffer: post });
    } catch (e) {
      await sb(key, { method: 'DELETE' });
      log.push({ potg: p.name, role: p.role, error: String(e.message || e) });
    }
  }
}

function potgCaption(p) {
  const head = p.role === 'potg' ? `🏆 Player of the Game: ${p.name} (${p.team})` : `⭐ Notable Player: ${p.name} (${p.team}), in the loss`;
  const extra = [p.stl >= 3 && `${p.stl} STL`, p.blk >= 3 && `${p.blk} BLK`].filter(Boolean).join(' · ');
  const badge = (p.badges || [])[0];
  return `${head}\n${p.pts} PTS · ${p.reb} REB · ${p.ast} AST${extra ? ' · ' + extra : ''} · ${p.fg} FG\n` +
    `${p.score}${badge ? `\n${badge.charAt(0).toUpperCase() + badge.slice(1)}` : ''}\n\n▶️ Daily picks Shorts: youtube.com/@Houseofsnaplights\n#NBA`;
}

// Is a pick-play update due? Only for lines >= 4 (small lines like 0.5 steals would trigger on every play).
export function pickPlay(pick, value, gs, has) {
  if (gs.state !== 'in' || pick.line < 4 || value <= 0) return null;
  const room = pick.side === 'UNDER' ? pick.line - value : pick.line + 0.5 - value; // under: room left; over: still needed
  if (room <= 0) return null; // decided, handled elsewhere
  const soft = Math.max(3, Math.round(pick.line * 0.2));
  if (room <= 1 && !has(pick.player, 'warn2')) return { moment: 'warn2', room };
  if (room <= soft && !has(pick.player, 'warn1') && !has(pick.player, 'warn2')) return { moment: 'warn1', room };
  return null;
}

export function pickPlayText(pick, value, gs, plays, box, pp) {
  // the last play that moved this pick's stat (made shot / assist / rebound / steal / block), not subs or fouls
  const parts = STAT_PARTS[pick.stat] || [];
  const moved = (p) => {
    const ids = (p.participants || []).map((x) => x.athlete?.id);
    const typ = (p.type?.text || '').toLowerCase(), txt = (p.text || '').toLowerCase();
    if (p.scoringPlay && ids[0] === box.id) return parts.includes('PTS') || (parts.includes('3PM') && p.scoreValue === 3);
    if (p.scoringPlay && ids[1] === box.id) return parts.includes('AST');
    if (typ.includes('rebound') && ids[0] === box.id) return parts.includes('REB');
    if (txt.includes('steal') && ids[1] === box.id) return parts.includes('STL');
    if (txt.includes('block') && ids[1] === box.id) return parts.includes('BLK');
    return false;
  };
  const last = [...(plays || [])].reverse().find(moved);
  const play = last ? (last.text || '').replace(/\s+/g, ' ').trim() : '';
  const stat = STAT_SHORT_TXT[pick.stat] || pick.stat;
  const under = pick.side === 'UNDER';
  const icon = under ? (pp.moment === 'warn2' ? '🚨' : '⚠️') : (pp.moment === 'warn2' ? '🔥' : '👀');
  const status = under
    ? `${+pp.room.toFixed(1)} of room left on the UNDER`
    : `needs ${pp.room} more for the OVER`;
  const clock = `${gs.awayScore === undefined ? '' : `${gs.away} ${gs.awayScore} – ${gs.homeScore} ${gs.home}`} · ${gs.detail}`;
  return `${icon} ${play || pick.player}\n` +
    `${pick.player}: ${value} / ${pick.line} ${stat} (${pick.side} ${pick.line}, ${pick.odds})\n` +
    `${status} · ${clock}\n\n▶️ youtube.com/@Houseofsnaplights`;
}
const STAT_SHORT_TXT = { 'Points': 'PTS', 'Rebounds': 'REB', 'Assists': 'AST', '3-Pointers Made': '3PM', 'Steals': 'STL', 'Blocks': 'BLK',
  'Pts + Ast': 'P+A', 'Pts + Reb': 'P+R', 'Reb + Ast': 'R+A', 'Pts + Reb + Ast': 'PRA' };

const clockMin = (c) => { if (!c) return 0; if (c.includes(':')) { const [m, s] = c.split(':'); return +m + +s / 60; } return (+c || 0) / 60; };

// Which quarter-end poster is due now: during the break or any time in the next quarter (the poster always
// shows the score AT the end of that quarter from the linescores, so a post delayed by spacing is still exact).
function gameMoment(ev) {
  const st = ev.status, name = st.type.name, p = st.period || 0;
  if (st.type.state === 'post') return 'final';
  if (st.type.state !== 'in') return null;
  const endOf = (n) => (name === 'STATUS_END_PERIOD' && p === n) || p === n + 1;
  if (name === 'STATUS_HALFTIME' || endOf(2)) return 'half';
  if (endOf(1)) return 'q1';
  if (endOf(3)) return 'q3';
  return null;
}

function gameCard(ev, moment, slate, props, players) {
  const comp = ev.competitions[0];
  const t = Object.fromEntries(comp.competitors.map((c) => [c.homeAway, c]));
  const upto = { q1: 1, half: 2, q3: 3 }[moment];
  const side = (c) => {
    const q = (c.linescores || []).map((l) => Math.round(+(l.value ?? l.displayValue) || 0));
    const qs = upto ? q.slice(0, upto) : q;
    return { a: c.team.abbreviation, n: c.team.shortDisplayName || c.team.name || '', l: c.team.logo || null,
      c: c.team.color || null, c2: c.team.alternateColor || null,
      s: upto ? qs.reduce((x, y) => x + y, 0) : Math.round(+c.score || 0), q: qs };
  };
  const away = side(t.away), home = side(t.home);
  const ours = props.filter((p) => { const f = players[norm(p.player)]; return f && (f.gs.home === home.a || f.gs.away === home.a); })
    .map((p) => `${p.player} ${p.side.toLowerCase()} ${p.line}`);
  const h = { q1: ['end of', 'q1'], half: ['half', 'time'], q3: ['end of', 'q3'], final: ['final', 'score'] }[moment];
  const label = { q1: 'end of 1st quarter', half: 'halftime score', q3: 'end of 3rd quarter', final: 'final score' }[moment];
  return { h, label, away, home, final: moment === 'final', slate, picks: ours, moment, matchup: `${away.a} @ ${home.a}` };
}

function gameCaption(g) {
  const when = { q1: 'End of Q1', half: 'Halftime', q3: 'End of Q3', final: 'FINAL' }[g.moment];
  const leader = g.away.s === g.home.s ? 'All tied' : `${g.away.s > g.home.s ? g.away.n || g.away.a : g.home.n || g.home.a} lead${g.final ? '' : 's'}`;
  return `🏀 ${when}: ${g.away.a} ${g.away.s} – ${g.home.s} ${g.home.a}\n${g.final ? (g.away.s > g.home.s ? g.away.n || g.away.a : g.home.n || g.home.a) + ' win.' : leader + '.'}` +
    (g.picks.length ? `\nOur picks in this game: ${g.picks.length}` : '') +
    `\n\n▶️ Daily picks Shorts: youtube.com/@Houseofsnaplights\n#NBA`;
}
