// Shared logic for /api/tick and /api/card (same rules as bettingpros/live_tracker.py).
export const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
export const SITE = 'https://live-picks-plum.vercel.app';
export const HANDLE = '@houseofsnaplite';
export const YOUTUBE = 'youtube.com/@Houseofsnaplights';

export const STAT_PARTS = {
  'Points': ['PTS'], 'Rebounds': ['REB'], 'Assists': ['AST'], '3-Pointers Made': ['3PM'],
  'Steals': ['STL'], 'Blocks': ['BLK'], 'Pts + Ast': ['PTS', 'AST'], 'Pts + Reb': ['PTS', 'REB'],
  'Reb + Ast': ['REB', 'AST'], 'Pts + Reb + Ast': ['PTS', 'REB', 'AST'],
};
export const STAT_SHORT = {
  'Points': 'pts', 'Rebounds': 'reb', 'Assists': 'ast', '3-Pointers Made': '3pm', 'Steals': 'stl',
  'Blocks': 'blk', 'Pts + Ast': 'p+a', 'Pts + Reb': 'p+r', 'Reb + Ast': 'r+a', 'Pts + Reb + Ast': 'pra',
};
export const num = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; };
export const norm = (s) => s.toLowerCase().replace(/[.']/g, '').replace(/\s+(jr|sr|ii|iii|iv)$/, '').replace(/\s+/g, ' ').trim();

export async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}

export function boxLookup(summary) {
  const out = {};
  for (const team of summary.boxscore?.players || []) {
    const st = team.statistics[0];
    for (const a of st.athletes) {
      const ath = a.athlete;
      const row = { id: ath.id, team: team.team.abbreviation, headshot: ath.headshot?.href || null,
        short: ath.shortName || ath.displayName, dnp: !a.stats?.length };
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

export function gameState(summary) {
  const comp = summary.header.competitions[0], st = comp.status;
  const t = Object.fromEntries(comp.competitors.map((c) => [c.homeAway, c]));
  return {
    state: st.type.state, name: st.type.name, period: st.period || 0, clock: st.displayClock || '',
    detail: st.type.shortDetail || '',
    home: t.home.team.abbreviation, away: t.away.team.abbreviation,
    homeName: t.home.team.shortDisplayName || '', awayName: t.away.team.shortDisplayName || '',
    homeScore: num(t.home.score), awayScore: num(t.away.score),
    homeQ: (t.home.linescores || []).map((l) => num(l.displayValue)),
    awayQ: (t.away.linescores || []).map((l) => num(l.displayValue)),
  };
}

export function perPeriod(plays, athleteId) {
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

function elapsed(gs) {
  if (gs.state === 'post') return 48;
  let left = 0;
  if (gs.clock.includes(':')) { const [m, s] = gs.clock.split(':'); left = num(m) + parseFloat(s) / 60; }
  else left = (parseFloat(gs.clock) || 0) / 60;
  return gs.period <= 4 ? (gs.period - 1) * 12 + (12 - left) : 48 + (gs.period - 5) * 5 + (5 - left);
}

// -> [status, tone]; tones: green cashed, red lost, amber close call, blue on track
export function judge(pick, value, gs) {
  const under = pick.side === 'UNDER', line = pick.line;
  if (under && value > line) return ['lost', 'red'];
  if (!under && value > line) return ['cashed', 'green'];
  if (gs.state === 'post') return under ? ['cashed', 'green'] : ['lost', 'red'];
  const pace = value * 48 / Math.max(elapsed(gs), 1);
  if (under) return pace > line * 1.08 ? ['close', 'amber'] : ['on_track', 'blue'];
  return pace < line * 0.92 ? ['close', 'amber'] : ['on_track', 'blue'];
}

const HEADLINES = { halftime: ['half', 'time'], q4: ['fourth', 'qtr'], cashed: ['pick', 'cashed'], lost: ['pick', 'lost'],
  on_track: ['on', 'track'], close: ['close', 'call'] };

// Everything the poster needs, frozen at this moment (goes into the image URL).
export function cardData(pick, box, plays, gs, moment, slate) {
  const parts = STAT_PARTS[pick.stat] || [];
  const value = parts.reduce((s, k) => s + (box[k] || 0), 0);
  const [status, tone] = judge(pick, value, gs);
  const pp = perPeriod(plays, box.id);
  const lastQ = gs.state === 'post' ? Math.max(4, gs.homeQ.length) : gs.period;
  const isHome = gs.home === box.team;
  const mineQ = isHome ? gs.homeQ : gs.awayQ, oppQ = isHome ? gs.awayQ : gs.homeQ;
  const q = []; let running = 0;
  for (let i = 1; i <= Math.max(4, lastQ); i++) {
    const v = parts.reduce((s, k) => s + (pp[i]?.[k] || 0), 0), played = i <= lastQ;
    if (played) running += v;
    const hot = pick.side === 'UNDER' ? v <= pick.line / 4 : v >= pick.line / 4;
    q.push(played ? [i <= 4 ? `Q${i}` : `OT${i - 4}`, v, running, hot ? 1 : 0, mineQ[i - 1] ?? null, oppQ[i - 1] ?? null]
                  : [i <= 4 ? `Q${i}` : `OT${i - 4}`]);
  }
  const gap = pick.line - value;
  const meter = status === 'lost' ? (pick.side === 'UNDER' ? `over the line by ${+(-gap).toFixed(1)}` : `short by ${gap}`)
    : status === 'cashed' ? 'pick cashed'
    : pick.side === 'UNDER' ? `${+gap.toFixed(1)} of room left` : `needs ${gap + 0.5} more`;
  const decided = status === 'cashed' || status === 'lost';
  return {
    h: decided ? HEADLINES[status] : (HEADLINES[moment] || HEADLINES[status]),
    tone, status, moment,
    player: pick.player, short: box.short, side: pick.side, line: pick.line, stat: STAT_SHORT[pick.stat] || pick.stat,
    odds: pick.odds, hit: pick.hit_chance, l10: pick.last_10, season: pick.season, min: box.MIN || 0,
    shot: box.headshot, team: box.team, opp: isHome ? gs.away : gs.home,
    now: value, meter, q,
    score: `${gs.away} ${gs.awayScore} – ${gs.homeScore} ${gs.home}`,
    clock: gs.state === 'post' ? 'final' : gs.detail, slate,
  };
}

export function caption(c) {
  const icon = { cashed: '✅', lost: '❌', on_track: '🟦', close: '⚠️' }[c.status] || '🏀';
  const when = { halftime: 'Halftime check', q4: 'Into the 4th', final: 'Final', decided: 'Decided' }[c.moment] || 'Live';
  return `${icon} ${when}: ${c.player} ${c.side} ${c.line} ${c.stat.toUpperCase()} (${c.odds})\n` +
    `Now: ${c.now} | ${c.score} | ${c.clock}\n${c.meter.charAt(0).toUpperCase() + c.meter.slice(1)}.\n\n` +
    `▶️ Daily picks Shorts: ${YOUTUBE}\n📊 Live tracker: ${SITE}\n18+. Not a guarantee. Bet responsibly.`;
}

// base64url so the card data can live in the image URL
export const encode = (obj) => btoa(unescape(encodeURIComponent(JSON.stringify(obj)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const decode = (s) => JSON.parse(decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/')))));
