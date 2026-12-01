// GET /api/tick  — called every minute by cron-job.org (header: Authorization: Bearer <CRON_SECRET>).
// Checks tonight's picks on ESPN; at halftime, start of Q4 and when a pick is decided (cashed / lost / final)
// it posts a poster to X (@houseofsnaplite) through Buffer. Supabase table live_posts remembers what was posted.
//
// Env (Vercel → Settings → Environment Variables):
//   CRON_SECRET, BUFFER_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
//   POST_MODE = now (default: publish immediately) | draft (Buffer drafts) | off (log only)
import { ESPN, SITE, getJSON, boxLookup, gameState, judge, cardData, caption, encode, norm, STAT_PARTS } from './_core.js';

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

async function bufferPost(text, imageUrl, mode) {
  const input = { text, channelId: BUFFER_CHANNEL, schedulingType: 'automatic', mode: mode === 'now' ? 'shareNow' : 'addToQueue',
    assets: [{ image: { url: imageUrl } }] };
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
    else if (!decided && gs.state === 'in' && gs.period >= 4 && !has(pick.player, 'q4')) { moment = label = 'q4'; }
    else if (!decided && gs.state === 'in' && gs.period < 4 && (gs.name === 'STATUS_HALFTIME' || gs.period >= 3)
             && !has(pick.player, 'halftime')) { moment = label = 'halftime'; }
    if (!moment) continue;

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
  return Response.json({ slate, mode, log });
}
