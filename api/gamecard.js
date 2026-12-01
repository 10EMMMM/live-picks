// GET /gcard/<data>.png (rewritten to /api/gamecard?d=<data>)
// Game score poster for any game: end of Q1 / halftime / end of Q3 / final.
// Data in the URL: {h:[w1,w2], away:{a,n,l,s,q:[...]}, home:{...}, label, clock, slate, picks:[...]}
import { ImageResponse } from '@vercel/og';
import { decode } from './_core.js';

export const config = { runtime: 'edge' };

const INK = '#111214', PAPER = '#e6e8ec', MUTED = '#3a5fb8', BLUE = '#1d4fd8';
const h = (type, style, ...children) => ({ type, props: { style: { display: 'flex', ...style }, children: children.flat().filter((c) => c !== null && c !== undefined && c !== false) } });
const img = (src, style) => ({ type: 'img', props: { src, style } });

async function font(family, weight, text) {
  const css = await (await fetch(`https://fonts.googleapis.com/css2?family=${family}:wght@${weight}&text=${encodeURIComponent(text)}`)).text();
  const url = css.match(/src: url\((.+?)\) format/)?.[1];
  if (!url) throw new Error('font ' + family);
  return (await fetch(url)).arrayBuffer();
}

export default async function handler(req) {
  let g;
  try { g = decode(new URL(req.url).searchParams.get('d') || ''); } catch { return new Response('bad data', { status: 400 }); }
  const mono = (size, style = {}) => ({ fontFamily: 'Plex', fontSize: size, letterSpacing: size * 0.14, textTransform: 'uppercase', ...style });
  const text = JSON.stringify(g) + '0123456789–-/·+:.%@▶ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz [] quarterscoreourpicks ';
  const [inter, anton, plex] = await Promise.all([font('Inter+Tight', 900, text), font('Anton', 400, text), font('IBM+Plex+Mono', 600, text)]);

  const lead = g.away.s === g.home.s ? null : (g.away.s > g.home.s ? 'away' : 'home');
  // team colour of the leader/winner; too-light colours fall back to the alternate, then ink
  const lum = (hex) => { const n = parseInt(hex, 16); const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]; };
  const readable = (hex) => hex && /^[0-9a-f]{6}$/i.test(hex) && (0.79 + 0.05) / (lum(hex) + 0.05) >= 3; // >= 3:1 on the paper
  const teamCol = (t) => (readable(t.c) ? '#' + t.c : readable(t.c2) ? '#' + t.c2 : INK);
  const ACCENT = lead ? teamCol(g[lead]) : INK;
  const col = (side) => (lead === side ? ACCENT : INK);
  const digits = String(g.away.s).length + String(g.home.s).length;
  const scoreSize = digits >= 6 ? 168 : digits === 5 ? 190 : 210;
  const corner = (pos) => h('div', { position: 'absolute', ...pos, fontFamily: 'Plex', fontSize: 44, color: '#2a2c31' }, '+');
  const bracket = (t, size = 19) => h('div', { alignItems: 'center', ...mono(size) },
    h('div', { width: 12, height: 12, borderTop: `2px solid ${INK}`, borderLeft: `2px solid ${INK}`, marginRight: 14 }), t,
    h('div', { width: 12, height: 12, borderBottom: `2px solid ${INK}`, borderRight: `2px solid ${INK}`, marginLeft: 14 }));
  const team = (t, side) => h('div', { width: 200, flexDirection: 'column', alignItems: 'center', opacity: lead && lead !== side ? 0.75 : 1 },
    h('div', { width: 150, height: 150, alignItems: 'center', justifyContent: 'center', background: '#ffffff',
      border: lead === side ? 'none' : `2px solid ${INK}`, borderBottom: lead === side ? `12px solid ${ACCENT}` : `2px solid ${INK}` },
      t.l ? img(t.l, { width: 118, height: 118 }) : h('div', { fontFamily: 'Anton', fontSize: 56 }, t.a)),
    h('div', { marginTop: 14, ...mono(16), flexDirection: 'column', alignItems: 'center' }, h('div', {}, t.a), h('div', { fontSize: 13, color: MUTED }, t.n)));
  const nq = Math.max(4, g.away.q.length, g.home.q.length);
  const rows = Array.from({ length: nq }, (_, i) => {
    const a = g.away.q[i], b = g.home.q[i], played = a != null && b != null;
    const label = i < 4 ? String(i + 1) : `OT${i - 3}`;
    return h('div', { alignItems: 'center', height: 58, borderBottom: '2px solid rgba(17,18,20,.55)', opacity: played ? 1 : 0.28 },
      h('div', { flex: 1, justifyContent: 'center', fontFamily: 'Anton', fontSize: 44, color: played && a > b ? teamCol(g.away) : INK, opacity: played && a < b ? 0.5 : 1 }, played ? String(a) : '–'),
      h('div', { width: 40, height: 40, borderRadius: 20, border: `2px solid ${INK}`, alignItems: 'center', justifyContent: 'center', ...mono(16, { letterSpacing: 0 }) }, label),
      h('div', { flex: 1, justifyContent: 'center', fontFamily: 'Anton', fontSize: 44, color: played && b > a ? teamCol(g.home) : INK, opacity: played && b < a ? 0.5 : 1 }, played ? String(b) : '–'));
  });

  const tree = h('div', {
    width: 1080, height: 1350, position: 'relative', flexDirection: 'column', color: INK, background: PAPER,
    backgroundImage: 'linear-gradient(rgba(40,80,170,.16) 1px, transparent 1px), linear-gradient(90deg, rgba(40,80,170,.16) 1px, transparent 1px), linear-gradient(rgba(40,80,170,.07) 1px, transparent 1px), linear-gradient(90deg, rgba(40,80,170,.07) 1px, transparent 1px)',
    backgroundSize: '135px 135px, 135px 135px, 27px 27px, 27px 27px',
  },
    h('div', { position: 'absolute', left: 240, top: 430, width: 600, height: 600, borderRadius: 300, border: '1px solid rgba(36,48,74,.22)' }),
    h('div', { position: 'absolute', left: -60, top: 130, width: 1200, height: 1200, borderRadius: 600, border: '1px solid rgba(36,48,74,.18)' }),
    corner({ top: 30, left: 44 }), corner({ top: 30, right: 44 }), corner({ bottom: 30, left: 44 }), corner({ bottom: 30, right: 44 }),
    h('div', { position: 'absolute', top: 58, right: 78, alignItems: 'center', ...mono(20) }, 'nba scores',
      h('div', { marginLeft: 10, background: INK, color: PAPER, padding: '4px 10px' }, g.final ? 'FINAL' : 'LIVE')),
    h('div', { position: 'absolute', top: 100, left: 0, right: 0, flexDirection: 'column', alignItems: 'center', fontFamily: 'Inter', fontSize: 236, lineHeight: 0.86, letterSpacing: -15 },
      h('div', {}, g.h[0]), h('div', { color: ACCENT, marginTop: -44 }, g.h[1])),
    h('div', { position: 'absolute', top: 560, left: 0, right: 0, justifyContent: 'center' }, bracket(g.label)),
    h('div', { position: 'absolute', top: 620, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' },
      team(g.away, 'away'),
      h('div', { width: 2, height: 230, borderLeft: `2px dashed ${INK}`, margin: '0 26px' }),
      h('div', { alignItems: 'baseline', fontFamily: 'Anton', fontSize: scoreSize, lineHeight: 0.9 },
        h('div', { color: col('away') }, String(g.away.s)), h('div', { fontSize: scoreSize * 0.66, margin: '0 10px' }, '-'), h('div', { color: col('home') }, String(g.home.s))),
      h('div', { width: 2, height: 230, borderLeft: `2px dashed ${INK}`, margin: '0 26px' }),
      team(g.home, 'home')),
    h('div', { position: 'absolute', top: 905, left: 300, width: 480, flexDirection: 'column' },
      h('div', { justifyContent: 'center', marginBottom: 10 }, bracket('quarter scores', 16)),
      h('div', { ...mono(13, { color: MUTED }), marginBottom: 2 },
        h('div', { flex: 1, justifyContent: 'center' }, g.away.a), h('div', { width: 40 }), h('div', { flex: 1, justifyContent: 'center' }, g.home.a)),
      ...rows.slice(0, 6)),
    g.picks && g.picks.length ? h('div', { position: 'absolute', top: 305, left: 70, flexDirection: 'column', ...mono(14, { color: MUTED, lineHeight: 1.6 }) },
      h('div', { color: INK }, 'our picks in this game'), ...g.picks.slice(0, 4).map((p) => h('div', {}, p))) : null,
    h('div', { position: 'absolute', bottom: 44, left: 0, right: 0, justifyContent: 'center', ...mono(14, { color: '#2a2c31' }) },
      `▶ youtube.com/@Houseofsnaplights · @houseofsnaplite · ${g.slate}`),
  );

  return new ImageResponse(tree, {
    width: 1080, height: 1350,
    fonts: [
      { name: 'Inter', data: inter, weight: 900, style: 'normal' },
      { name: 'Anton', data: anton, weight: 400, style: 'normal' },
      { name: 'Plex', data: plex, weight: 600, style: 'normal' },
    ],
    headers: { 'Cache-Control': 'public, max-age=31536000, immutable' },
  });
}
