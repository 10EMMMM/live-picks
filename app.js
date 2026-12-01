// Value Picks · Live — static page. Picks come from data/picks.json (BettingPros share list,
// pushed nightly); live stats come straight from ESPN's public JSON in the visitor's browser.
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
const REFRESH_MS = 30000;
const STAT_PARTS = {
  'Points': ['PTS'], 'Rebounds': ['REB'], 'Assists': ['AST'], '3-Pointers Made': ['3PM'],
  'Steals': ['STL'], 'Blocks': ['BLK'], 'Pts + Ast': ['PTS', 'AST'], 'Pts + Reb': ['PTS', 'REB'],
  'Reb + Ast': ['REB', 'AST'], 'Pts + Reb + Ast': ['PTS', 'REB', 'AST'],
};
const STAT_SHORT = {
  'Points': 'pts', 'Rebounds': 'reb', 'Assists': 'ast', '3-Pointers Made': '3pm', 'Steals': 'stl',
  'Blocks': 'blk', 'Pts + Ast': 'p+a', 'Pts + Reb': 'p+r', 'Reb + Ast': 'r+a', 'Pts + Reb + Ast': 'pra',
};
const STATUS_TEXT = { cashed: 'cashed', lost: 'lost', on_track: 'on track', close: 'close call', upcoming: 'upcoming', void: 'void (dnp)' };

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; };
const norm = (name) => name.toLowerCase().replace(/[.']/g, '').replace(/\s+(jr|sr|ii|iii|iv)$/, '').replace(/\s+/g, ' ').trim();
let lastState = {};

async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}

// ---------------------------------------------------------------- ESPN parsing
function boxLookup(summary) {
  const out = {};
  for (const team of summary.boxscore?.players || []) {
    const st = team.statistics[0];
    for (const a of st.athletes) {
      const ath = a.athlete;
      const row = { id: ath.id, team: team.team.abbreviation, headshot: ath.headshot?.href, short: ath.shortName || ath.displayName, dnp: !a.stats?.length };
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

function gameState(summary) {
  const comp = summary.header.competitions[0];
  const st = comp.status;
  const t = Object.fromEntries(comp.competitors.map((c) => [c.homeAway, c]));
  return {
    state: st.type.state, period: st.period || 0, clock: st.displayClock || '', detail: st.type.shortDetail || '',
    home: t.home.team.abbreviation, away: t.away.team.abbreviation,
    homeScore: t.home.score || '0', awayScore: t.away.score || '0',
    homeQ: (t.home.linescores || []).map((l) => num(l.displayValue)),
    awayQ: (t.away.linescores || []).map((l) => num(l.displayValue)),
  };
}

function perPeriod(plays, athleteId) {
  const out = {};
  for (const p of plays || []) {
    const parts = (p.participants || []).map((x) => x.athlete?.id).filter(Boolean);
    if (!parts.includes(athleteId)) continue;
    const q = p.period.number;
    const s = (out[q] ||= { PTS: 0, REB: 0, AST: 0, STL: 0, BLK: 0, '3PM': 0 });
    const text = (p.text || '').toLowerCase(), typ = p.type.text.toLowerCase(), first = parts[0] === athleteId;
    if (p.scoringPlay) {
      if (first) { s.PTS += num(p.scoreValue); if (p.scoreValue === 3 && !typ.includes('free throw')) s['3PM'] += 1; }
      else if (parts[1] === athleteId) s.AST += 1;
    } else if (typ.includes('rebound') && first && !text.includes('team')) s.REB += 1;
    else if (text.includes('steal') && !first) s.STL += 1;
    else if (text.includes('block') && !first) s.BLK += 1;
  }
  return out;
}

function elapsedMinutes(gs) {
  if (gs.state === 'post') return 48;
  let left = 0;
  if (gs.clock.includes(':')) { const [m, s] = gs.clock.split(':'); left = num(m) + parseFloat(s) / 60; }
  else left = (parseFloat(gs.clock) || 0) / 60;
  return gs.period <= 4 ? (gs.period - 1) * 12 + (12 - left) : 48 + (gs.period - 5) * 5 + (5 - left);
}

// same rules as live_tracker.py
function judge(pick, value, gs) {
  const under = pick.side === 'UNDER', line = pick.line;
  if (under && value > line) return 'lost';
  if (!under && value > line) return 'cashed';
  if (gs.state === 'post') return under ? 'cashed' : 'lost';
  const pace = value * 48 / Math.max(elapsedMinutes(gs), 1);
  if (under) return pace > line * 1.08 ? 'close' : 'on_track';
  return pace < line * 0.92 ? 'close' : 'on_track';
}

// ---------------------------------------------------------------- render
function meterHTML(value, line) {
  const blocks = 10, filled = Math.min(12, Math.round((value / line) * blocks));
  let m = '';
  for (let i = 1; i <= 12; i++) m += `<i class="${i <= filled ? 'on' + (i > blocks ? ' over' : '') : ''}${i === blocks ? ' mark' : ''}"></i>`;
  return `<div class="meter" aria-hidden="true">${m}</div>`;
}

function cardHTML(v, big = false) {
  const p = v.pick, short = STAT_SHORT[p.stat] || p.stat;
  const shot = v.box?.headshot ? `<img src="${esc(v.box.headshot)}" alt="">` : esc(p.team);
  const nowCls = v.status === 'upcoming' ? 'pre' : (v.status === 'lost' || v.status === 'close') ? 'bad' : '';
  const gap = p.line - v.value;
  const meterText = v.status === 'upcoming' ? `tips ${esc(p.tip_ph)}` :
    v.status === 'void' ? 'did not play: pick void' :
    v.status === 'lost' ? (p.side === 'UNDER' ? `over the line by ${(-gap).toFixed(1).replace(/\.0$/, '')}` : `short by ${gap}`) :
    v.status === 'cashed' ? 'pick cashed' :
    p.side === 'UNDER' ? `${gap.toFixed(1).replace(/\.0$/, '')} of room left` : `needs ${gap + 0.5} more`;
  let quarters = '';
  if (v.quarters) {
    const tc = (mine, other, cls) => `<span class="t ${cls}${mine != null && other != null && mine > other ? ' won' : ''}">${mine ?? '–'}</span>`;
    quarters = `<div class="quarters"><div class="qhead mono"><span>${esc(v.team)}</span><span>${short}</span><span></span><span>running</span><span>${esc(v.opp)}</span></div>` +
      v.quarters.map((q) => `<div class="qrow${q.played ? '' : ' dim'}">${tc(q.team, q.opp, 'mine')}<span class="v ${q.tone}">${q.played ? q.value : '–'}</span>` +
        `<span class="q">${q.label}</span><span class="v">${q.played ? q.running : '–'}</span>${tc(q.opp, q.team, 'opp')}</div>`).join('') + '</div>';
  }
  let game;
  if (v.gs) {
    const a = num(v.gs.awayScore), h = num(v.gs.homeScore);
    const cls = (mine, other) => (mine > other ? 'lead' : mine < other ? 'trail' : '');
    game = `<span class="sc"><span class="${cls(a, h)}">${v.gs.away} ${a}</span> – <span class="${cls(h, a)}">${h} ${v.gs.home}</span></span>` +
      `<span class="clk mono${v.gs.state === 'in' ? ' live' : ''}">${v.gs.state === 'post' ? 'final' : esc(v.gs.detail)}</span>`;
  } else {
    game = `<span class="sc">${esc(p.matchup)}</span><span class="clk mono">${esc(p.tip_ph)}</span>`;
  }
  return `<article class="card ${v.status}" data-key="${esc(p.player)}">
    ${big ? '<span class="tag mono">pick of the night</span>' : ''}
    <div class="game">${game}</div>
    <div class="card-top"><div class="shot">${shot}</div>
      <div class="who"><div class="name">${esc(p.player)}</div><div class="meta mono">${esc(p.team)} vs ${esc(p.opponent)}</div></div>
      <span class="chip ${v.status}">${STATUS_TEXT[v.status]}</span></div>
    <span class="pick-label bracket mono">${esc(p.side.toLowerCase())} ${p.line} ${short} · ${esc(p.odds)}</span>
    <div class="big"><span class="now ${nowCls}">${v.status === 'upcoming' ? '0' : v.value}</span><span class="sep">/</span><span>${p.line}</span></div>
    ${meterHTML(v.value, p.line)}<div class="meter-text mono">${meterText}</div>
    ${quarters}
    ${p.reason ? `<p class="reason">${esc(p.reason)}</p>` : ''}
  </article>`;
}

function buildView(pick, box, plays, gs) {
  if (!box || !gs) return { pick, status: 'upcoming', value: 0 };
  if (box.dnp) return { pick, box, gs, status: gs.state === 'post' ? 'void' : 'upcoming', value: 0 };
  const parts = STAT_PARTS[pick.stat] || [];
  const value = parts.reduce((s, k) => s + (box[k] || 0), 0);
  const pp = perPeriod(plays, box.id);
  const lastQ = gs.state === 'post' ? Math.max(4, ...Object.keys(pp).map(Number)) : gs.period;
  const quarters = []; let running = 0;
  const isHome = gs.home === box.team;
  const mineQ = isHome ? gs.homeQ : gs.awayQ, oppQ = isHome ? gs.awayQ : gs.homeQ;
  for (let q = 1; q <= Math.max(4, lastQ); q++) {
    const val = parts.reduce((s, k) => s + (pp[q]?.[k] || 0), 0), played = q <= lastQ;
    if (played) running += val;
    const perQ = pick.line / 4, hot = pick.side === 'UNDER' ? val <= perQ : val >= perQ;
    quarters.push({ label: q <= 4 ? `Q${q}` : `OT${q - 4}`, value: val, running, played, tone: played ? (hot ? 'hot' : 'cold') : '',
      team: played ? mineQ[q - 1] : undefined, opp: played ? oppQ[q - 1] : undefined });
  }
  return { pick, box, gs, value, quarters, status: judge(pick, value, gs), team: box.team, opp: isHome ? gs.away : gs.home };
}

async function refresh(data) {
  const day = data.slate_date_et.replace(/-/g, '');
  const sb = await getJSON(`${ESPN}/scoreboard?dates=${day}`);
  const live = sb.events.filter((e) => e.status.type.state !== 'pre');
  const summaries = await Promise.all(live.map((e) => getJSON(`${ESPN}/summary?event=${e.id}`).catch(() => null)));
  const players = {};
  summaries.forEach((s) => {
    if (!s) return;
    const gs = gameState(s), box = boxLookup(s);
    for (const [k, row] of Object.entries(box)) players[k] = { box: row, gs, plays: s.plays };
  });
  // live scoreboard: every game that has one of our picks, in tip order
  const ourTeams = new Set(data.player_props.flatMap((p) => [p.team, p.opponent]));
  const alias = { SAS: 'SA', NOP: 'NO', NOR: 'NO', WAS: 'WSH', UTA: 'UTAH', NYK: 'NY', GSW: 'GS', PHO: 'PHX' };
  const ours = (abbr) => ourTeams.has(abbr) || [...ourTeams].some((t) => alias[t] === abbr);
  $('board').innerHTML = sb.events
    .filter((e) => e.competitions[0].competitors.some((c) => ours(c.team.abbreviation)))
    .sort((x, y) => new Date(x.date) - new Date(y.date))
    .map((e) => {
      const c = e.competitions[0], st = e.status.type;
      const t = Object.fromEntries(c.competitors.map((x) => [x.homeAway, x]));
      const a = num(t.away.score), h = num(t.home.score), pre = st.state === 'pre';
      const tip = new Date(e.date).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      const row = (x, s, o) => `<div class="row"><span>${x.team.abbreviation}</span><span class="${!pre && s > o ? 'win' : ''}">${pre ? '' : s}</span></div>`;
      return `<div class="g ${st.state === 'in' ? 'live' : st.state}">${row(t.away, a, h)}${row(t.home, h, a)}` +
        `<div class="st mono">${pre ? 'tip ' + tip : st.state === 'post' ? 'final' : esc(st.shortDetail)}</div></div>`;
    }).join('');

  const views = data.player_props.map((p) => { const f = players[norm(p.player)]; return buildView(p, f?.box, f?.plays, f?.gs); });

  const count = (s) => views.filter((v) => v.status === s).length;
  $('tW').textContent = count('cashed'); $('tL').textContent = count('lost');
  const liveN = count('on_track') + count('close'), upN = count('upcoming'), voidN = count('void');
  $('tallySub').textContent = [liveN && `${liveN} live`, upN && `${upN} upcoming`, voidN && `${voidN} void`].filter(Boolean).join(' · ') || 'slate final';
  const allDone = views.every((v) => ['cashed', 'lost', 'void'].includes(v.status));
  $('liveTag').textContent = allDone ? 'FINAL' : 'LIVE';
  $('liveTag').classList.toggle('off', allDone);

  const potnKey = data.pick_of_the_night?.player;
  const potn = views.find((v) => v.pick.player === potnKey);
  $('potn').innerHTML = potn ? cardHTML(potn, true) : '';
  // order: live first, then upcoming by tip, then decided
  const rank = { close: 0, on_track: 1, upcoming: 2, cashed: 3, lost: 3, void: 4 };
  const rest = views.filter((v) => v !== potn).sort((a, b) => rank[a.status] - rank[b.status]);
  $('grid').innerHTML = rest.map((v) => cardHTML(v)).join('');
  // flash cards whose number changed
  for (const v of views) {
    const key = v.pick.player, sig = `${v.value}|${v.status}`;
    if (lastState[key] && lastState[key] !== sig) document.querySelector(`[data-key="${CSS.escape(key)}"]`)?.classList.add('flash');
    lastState[key] = sig;
  }
  $('updated').textContent = `Updated ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}` +
    (allDone ? ' · all games final' : ' · refreshes every 30 s');
  return allDone;
}

async function main() {
  const data = await getJSON(`data/picks.json?v=${Date.now()}`);
  const d = new Date(data.slate_date_et + 'T12:00:00');
  $('slateLabel').textContent = `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} slate · ${data.player_props.length} picks · ranked by value`;
  const tr = data.track_record;
  $('record').innerHTML = tr ? `<b>${esc(tr.text)}</b>` : 'first tracked night · results posted after the games';
  const tick = async () => {
    let done = false;
    try { done = await refresh(data); } catch (e) { $('updated').textContent = 'Live data unavailable, retrying…'; }
    if (!done) setTimeout(tick, REFRESH_MS);
  };
  tick();
}
main();
