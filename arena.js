// Private ArenaPlus bets, live. Bets come from Supabase (get_arena_bets with an access code);
// live stats from ESPN in the browser. Nothing personal is stored in this repo.
const SUPABASE = 'https://wsewpgoeglukcnyfdcna.supabase.co';
const PUBLISHABLE = 'sb_publishable_svUkfmdFl2zHUOZwXUGMUQ_Jqd9R52J'; // public by design; tables are RLS-locked
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
const REFRESH_MS = 30000;
const STAT_PARTS = {
  'Points': ['PTS'], 'Rebounds': ['REB'], 'Assists': ['AST'], '3-Pointers Made': ['3PM'], 'Steals': ['STL'], 'Blocks': ['BLK'],
  'Pts + Ast': ['PTS', 'AST'], 'Pts + Reb': ['PTS', 'REB'], 'Reb + Ast': ['REB', 'AST'], 'Pts + Reb + Ast': ['PTS', 'REB', 'AST'],
};
const SHORT = { 'Points': 'pts', 'Rebounds': 'reb', 'Assists': 'ast', '3-Pointers Made': '3pm', 'Steals': 'stl', 'Blocks': 'blk',
  'Pts + Ast': 'p+a', 'Pts + Reb': 'p+r', 'Reb + Ast': 'r+a', 'Pts + Reb + Ast': 'pra' };
const LABEL = { cashed: 'won', lost: 'lost', on_track: 'on track', close: 'close call', upcoming: 'upcoming', void: 'void (dnp)' };

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; };
const norm = (s) => s.toLowerCase().replace(/[.']/g, '').replace(/\s+(jr|sr|ii|iii|iv)$/, '').replace(/\s+/g, ' ').trim();
const getJSON = async (u) => { const r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error(r.status); return r.json(); };

async function loadBets(code) {
  const r = await fetch(`${SUPABASE}/rest/v1/rpc/get_arena_bets`, {
    method: 'POST', headers: { apikey: PUBLISHABLE, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_code: code }),
  });
  if (!r.ok) throw new Error('supabase ' + r.status);
  return r.json();
}

function boxLookup(summary) {
  const out = {};
  for (const team of summary.boxscore?.players || []) {
    const st = team.statistics[0];
    for (const a of st.athletes) {
      const ath = a.athlete, row = { id: ath.id, team: team.team.abbreviation, headshot: ath.headshot?.href, dnp: !a.stats?.length };
      if (a.stats?.length) {
        const g = Object.fromEntries(st.labels.map((l, i) => [l, a.stats[i]]));
        Object.assign(row, { PTS: num(g.PTS), REB: num(g.REB), AST: num(g.AST), STL: num(g.STL), BLK: num(g.BLK),
          '3PM': num(String(g['3PT'] || '0').split('-')[0]), MIN: num(g.MIN) });
      }
      out[norm(ath.displayName)] = row;
    }
  }
  return out;
}
function gameState(s) {
  const c = s.header.competitions[0], st = c.status, t = Object.fromEntries(c.competitors.map((x) => [x.homeAway, x]));
  return { state: st.type.state, period: st.period || 0, clock: st.displayClock || '', detail: st.type.shortDetail || '',
    home: t.home.team.abbreviation, away: t.away.team.abbreviation, homeScore: num(t.home.score), awayScore: num(t.away.score) };
}
function elapsed(gs) {
  if (gs.state === 'post') return 48;
  let left = 0;
  if (gs.clock.includes(':')) { const [m, s] = gs.clock.split(':'); left = num(m) + parseFloat(s) / 60; } else left = (parseFloat(gs.clock) || 0) / 60;
  return gs.period <= 4 ? (gs.period - 1) * 12 + (12 - left) : 48 + (gs.period - 5) * 5 + (5 - left);
}
function judge(b, v, gs) {
  const under = b.side === 'UNDER', line = +b.line;
  if (under && v > line) return 'lost';
  if (!under && v > line) return 'cashed';
  if (gs.state === 'post') return under ? 'cashed' : 'lost';
  const pace = v * 48 / Math.max(elapsed(gs), 1);
  if (line < 4) return 'on_track'; // tiny lines (0.5 steals): pace is meaningless
  if (under) return pace > line * 1.08 ? 'close' : 'on_track';
  return pace < line * 0.92 ? 'close' : 'on_track';
}
// fuzzy match: full name, or same last name + first initial (ArenaPlus names can differ: "Nate Ament")
function findPlayer(players, name) {
  const n = norm(name);
  if (players[n]) return players[n];
  const [first, ...rest] = n.split(' '), last = rest.join(' ');
  const k = Object.keys(players).find((x) => x.endsWith(' ' + last) && x[0] === first[0]);
  return k ? players[k] : null;
}

function card(b, v) {
  const line = +b.line, short = SHORT[b.stat] || b.stat, stake = +b.stake_pct || 0, odds = +b.odds;
  const shot = v.box?.headshot ? `<img src="${esc(v.box.headshot)}" alt="">` : esc(b.team);
  const gap = line - v.value;
  const meter = v.status === 'upcoming' ? 'not started' : v.status === 'void' ? 'did not play: stake back' :
    v.status === 'lost' ? (b.side === 'UNDER' ? `over by ${+(-gap).toFixed(1)}` : `short by ${gap}`) : v.status === 'cashed' ? 'bet won' :
    b.side === 'UNDER' ? `${+gap.toFixed(1)} of room left` : `needs ${gap + 0.5} more`;
  const filled = Math.min(12, Math.round((v.value / Math.max(line, 0.5)) * 10));
  let m = ''; for (let i = 1; i <= 12; i++) m += `<i class="${i <= filled ? 'on' + (i > 10 ? ' over' : '') : ''}${i === 10 ? ' mark' : ''}"></i>`;
  const game = v.gs ? `<span class="sc">${v.gs.away} ${v.gs.awayScore} – ${v.gs.homeScore} ${v.gs.home}</span><span class="clk mono${v.gs.state === 'in' ? ' live' : ''}">${v.gs.state === 'post' ? 'final' : esc(v.gs.detail)}</span>`
    : `<span class="sc">${esc(b.team)}</span><span class="clk mono">${b.tip_utc ? new Date(b.tip_utc).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}</span>`;
  return `<article class="card ${v.status}">
    <div class="game">${game}</div>
    <div class="card-top"><div class="shot">${shot}</div>
      <div class="who"><div class="name">${esc(b.player)}</div><div class="meta mono">${esc(b.team)}</div></div>
      <span class="chip">${LABEL[v.status]}</span></div>
    <span class="pick-label bracket mono">${b.side.toLowerCase()} ${line} ${short} · @ ${odds.toFixed(2)}</span>
    <div class="big"><span class="now${v.status === 'upcoming' ? ' pre' : ''}">${v.value}</span><span class="sep">/</span><span>${line}</span></div>
    <div class="meter" aria-hidden="true">${m}</div><div class="meter-text mono">${meter}</div>
    <div class="bet-meta mono"><span>stake ${stake}%</span><span>to win +${(stake * (odds - 1)).toFixed(2)}%</span><span>min ${v.box?.MIN ?? 0}</span></div>
  </article>`;
}

async function refresh(bets) {
  const day = bets[0].slate.replace(/-/g, '');
  const sb = await getJSON(`${ESPN}/scoreboard?dates=${day}`);
  const live = sb.events.filter((e) => e.status.type.state !== 'pre');
  const sums = await Promise.all(live.map((e) => getJSON(`${ESPN}/summary?event=${e.id}`).catch(() => null)));
  const players = {};
  for (const s of sums.filter(Boolean)) { const gs = gameState(s), box = boxLookup(s); for (const [k, r] of Object.entries(box)) players[k] = { box: r, gs }; }

  let won = 0, lost = 0, pl = 0, staked = 0, open = 0, potential = 0;
  const views = bets.map((b) => {
    const f = findPlayer(players, b.player);
    let v;
    if (!f) v = { status: 'upcoming', value: 0 };
    else if (f.box.dnp) v = { box: f.box, gs: f.gs, status: f.gs.state === 'post' ? 'void' : 'upcoming', value: 0 };
    else { const value = (STAT_PARTS[b.stat] || []).reduce((s, k) => s + (f.box[k] || 0), 0); v = { box: f.box, gs: f.gs, value, status: judge(b, value, f.gs) }; }
    const stake = +b.stake_pct || 0; staked += stake;
    if (v.status === 'cashed') { won++; pl += stake * (+b.odds - 1); }
    else if (v.status === 'lost') { lost++; pl -= stake; }
    else if (v.status !== 'void') { open++; potential += stake * (+b.odds - 1); }
    return { b, v };
  });
  $('tW').textContent = won; $('tL').textContent = lost;
  $('tallySub').textContent = `${open} open · ${bets.length} bets`;
  $('money').innerHTML = `<div><b>${staked.toFixed(2)}%</b><span>staked</span></div>` +
    `<div><b class="${pl >= 0 ? 'pos' : 'neg'}">${pl >= 0 ? '+' : ''}${pl.toFixed(2)}%</b><span>profit so far</span></div>` +
    `<div><b>+${potential.toFixed(2)}%</b><span>still to win</span></div>`;
  const done = views.every(({ v }) => ['cashed', 'lost', 'void'].includes(v.status));
  $('liveTag').textContent = done ? 'FINAL' : 'LIVE';
  const rank = { close: 0, on_track: 1, upcoming: 2, cashed: 3, lost: 3, void: 4 };
  $('grid').innerHTML = views.sort((x, y) => rank[x.v.status] - rank[y.v.status]).map(({ b, v }) => card(b, v)).join('');
  $('updated').textContent = `Updated ${new Date().toLocaleTimeString()}${done ? ' · all final' : ' · refreshes every 30 s'}`;
  return done;
}

async function start(code) {
  let bets;
  try { bets = await loadBets(code); } catch { $('gateMsg').textContent = 'Could not reach the database.'; return; }
  if (!bets.length) { $('gate').hidden = false; $('gateMsg').textContent = 'Wrong code (or no bets loaded).'; localStorage.removeItem('arenaCode'); return; }
  localStorage.setItem('arenaCode', code);
  $('gate').hidden = true;
  $('slateLabel').textContent = `${bets[0].slate} slate · ${bets.length} bets · arenaplus odds`;
  const tick = async () => { let done = false; try { done = await refresh(bets); } catch { $('updated').textContent = 'Live data unavailable, retrying…'; } if (!done) setTimeout(tick, REFRESH_MS); };
  tick();
}

$('go').onclick = () => start($('code').value.trim());
$('code').onkeydown = (e) => { if (e.key === 'Enter') start($('code').value.trim()); };
$('forget').onclick = () => { localStorage.removeItem('arenaCode'); location.reload(); };
const saved = localStorage.getItem('arenaCode');
if (saved) start(saved); else $('gate').hidden = false;
