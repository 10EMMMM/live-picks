// GET /card/<data>.png  (rewritten to /api/card?d=<data>)
// Renders the 1080x1350 live pick poster. All numbers come from the URL, so the image
// never changes after it is posted.
import { ImageResponse } from '@vercel/og';
import { decode } from './_core.js';

export const config = { runtime: 'edge' };

const INK = '#111214', PAPER = '#e6e8ec', MUTED = '#3a5fb8';
const TONE = { green: '#13803a', red: '#c8261e', amber: '#c77700', blue: '#1d4fd8' };

const h = (type, style, ...children) => ({ type, props: { style: { display: 'flex', ...style }, children: children.flat().filter((c) => c !== null && c !== undefined && c !== false) } });
const img = (src, style) => ({ type: 'img', props: { src, style } });

async function font(family, weight, text) {
  const css = await (await fetch(`https://fonts.googleapis.com/css2?family=${family}:wght@${weight}&text=${encodeURIComponent(text)}`)).text();
  const url = css.match(/src: url\((.+?)\) format/)?.[1];
  if (!url) throw new Error('font ' + family);
  return (await fetch(url)).arrayBuffer();
}

export default async function handler(req) {
  const { searchParams } = new URL(req.url);
  let c;
  try { c = decode(searchParams.get('d') || ''); } catch { return new Response('bad card data', { status: 400 }); }
  const st = TONE[c.tone] || TONE.blue;
  const mono = (size, style = {}) => ({ fontFamily: 'Plex', fontSize: size, letterSpacing: size * 0.14, textTransform: 'uppercase', ...style });

  const allText = JSON.stringify(c) + '0123456789–-/·+:.%@▶ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz [] quarterbyrunning';
  const [inter, anton, plex] = await Promise.all([font('Inter+Tight', 900, allText), font('Anton', 400, allText), font('IBM+Plex+Mono', 600, allText)]);

  // meter: 10 blocks = the line, up to 12 shown
  const filled = Math.min(12, Math.round((c.now / c.line) * 10));
  const meter = Array.from({ length: 12 }, (_, i) => h('div', {
    width: 44, height: 18, marginTop: 5,
    background: i < filled ? (i >= 10 ? TONE.red : st) : '#c9ccd2',
    border: i === 9 ? `3px solid ${INK}` : 'none',
  })).reverse();

  const qRow = (q) => {
    const played = q.length > 1;
    const [label, v, run, hot, mine, opp] = q;
    const t = (a, b, mineSide) => h('div', { width: 96, justifyContent: 'center', fontFamily: 'Anton', fontSize: 34,
      color: mineSide && a > b ? st : INK, opacity: a != null && b != null && a > b ? 1 : 0.45 }, a == null ? '–' : String(a));
    return h('div', { alignItems: 'center', height: 52, borderBottom: `2px solid rgba(17,18,20,.55)`, opacity: played ? 1 : 0.28 },
      played ? t(mine, opp, true) : h('div', { width: 96, justifyContent: 'center', fontFamily: 'Anton', fontSize: 34 }, '–'),
      h('div', { flex: 1, justifyContent: 'center', fontFamily: 'Anton', fontSize: 40, color: played ? (hot ? TONE.green : TONE.red) : INK }, played ? String(v) : '–'),
      h('div', { width: 36, height: 36, borderRadius: 18, border: `2px solid ${INK}`, alignItems: 'center', justifyContent: 'center', ...mono(15, { letterSpacing: 0 }) }, label),
      h('div', { flex: 1, justifyContent: 'center', fontFamily: 'Anton', fontSize: 40 }, played ? String(run) : '–'),
      played ? t(opp, mine, false) : h('div', { width: 96, justifyContent: 'center', fontFamily: 'Anton', fontSize: 34 }, '–'));
  };

  const corner = (pos) => h('div', { position: 'absolute', ...pos, fontFamily: 'Plex', fontSize: 44, color: '#2a2c31' }, '+');
  const bracket = (text, size = 19) => h('div', { alignItems: 'center', ...mono(size) },
    h('div', { width: 12, height: 12, borderTop: `2px solid ${INK}`, borderLeft: `2px solid ${INK}`, marginRight: 14 }), text,
    h('div', { width: 12, height: 12, borderBottom: `2px solid ${INK}`, borderRight: `2px solid ${INK}`, marginLeft: 14 }));
  const numSize = String(c.now).length + String(c.line).length > 5 ? 200 : 230;

  const tree = h('div', {
    width: 1080, height: 1350, position: 'relative', flexDirection: 'column', color: INK, background: PAPER,
    backgroundImage: 'linear-gradient(rgba(40,80,170,.16) 1px, transparent 1px), linear-gradient(90deg, rgba(40,80,170,.16) 1px, transparent 1px), linear-gradient(rgba(40,80,170,.07) 1px, transparent 1px), linear-gradient(90deg, rgba(40,80,170,.07) 1px, transparent 1px)',
    backgroundSize: '135px 135px, 135px 135px, 27px 27px, 27px 27px',
  },
    // big circles
    h('div', { position: 'absolute', left: 240, top: 460, width: 600, height: 600, borderRadius: 300, border: '1px solid rgba(36,48,74,.22)' }),
    h('div', { position: 'absolute', left: -60, top: 160, width: 1200, height: 1200, borderRadius: 600, border: '1px solid rgba(36,48,74,.18)' }),
    corner({ top: 30, left: 44 }), corner({ top: 30, right: 44 }), corner({ bottom: 30, left: 44 }), corner({ bottom: 30, right: 44 }),
    h('div', { position: 'absolute', top: 58, right: 78, alignItems: 'center', ...mono(20) }, 'value picks',
      h('div', { marginLeft: 10, background: INK, color: PAPER, padding: '4px 10px' }, c.clock === 'final' ? 'FINAL' : 'LIVE')),
    // headline
    h('div', { position: 'absolute', top: 100, left: 0, right: 0, flexDirection: 'column', alignItems: 'center', fontFamily: 'Inter',
      fontSize: Math.max(...c.h.map((w) => w.length)) > 5 ? 190 : 236, lineHeight: 0.86, letterSpacing: -15 },
      h('div', {}, c.h[0]), h('div', { color: st, marginTop: /[gjpqy]/.test(c.h[0]) ? -8 : -44 }, c.h[1])),
    // tech notes
    h('div', { position: 'absolute', top: 300, right: 70, flexDirection: 'column', alignItems: 'flex-end', ...mono(15, { color: MUTED, lineHeight: 1.5 }) },
      ...[`line ${c.line}`, `odds ${c.odds}`, `hit chance ${c.hit}`, `status: ${c.status.replace('_', ' ')}`].map((t) => h('div', {}, t))),
    h('div', { position: 'absolute', top: 560, left: 70, flexDirection: 'column', ...mono(15, { color: MUTED, lineHeight: 1.5 }) },
      ...[`min ${c.min}`, `last 10 ${c.l10 || ''}`, `season ${c.season || ''}`].map((t) => h('div', {}, t))),
    h('div', { position: 'absolute', top: 590, left: 0, right: 0, justifyContent: 'center' },
      bracket(`${c.player} · ${c.side.toLowerCase()} ${c.line} ${c.stat} · ${c.odds}`)),
    // main row
    h('div', { position: 'absolute', top: 650, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' },
      h('div', { width: 170, flexDirection: 'column', alignItems: 'center' },
        h('div', { width: 136, height: 136, background: st, alignItems: 'flex-end', justifyContent: 'center', overflow: 'hidden' },
          c.shot ? img(c.shot, { width: 136, height: 99 }) : h('div', { fontFamily: 'Anton', fontSize: 48, color: PAPER }, c.team)),
        h('div', { marginTop: 12, ...mono(15) }, c.short)),
      h('div', { width: 2, height: 210, borderLeft: `2px dashed ${INK}`, margin: '0 22px' }),
      h('div', { alignItems: 'baseline', fontFamily: 'Anton', fontSize: numSize, lineHeight: 0.9 },
        h('div', { color: st }, String(c.now)), h('div', { fontSize: numSize * 0.62, margin: '0 4px' }, '/'), h('div', {}, String(c.line))),
      h('div', { width: 2, height: 210, borderLeft: `2px dashed ${INK}`, margin: '0 22px' }),
      h('div', { width: 170, flexDirection: 'column', alignItems: 'center' },
        h('div', { width: 136, height: 136, border: `3px solid ${INK}`, alignItems: 'center', justifyContent: 'center', fontFamily: 'Anton', fontSize: 56 }, c.opp),
        h('div', { marginTop: 12, ...mono(15) }, 'vs'))),
    // game score
    h('div', { position: 'absolute', top: 905, left: 0, right: 0, justifyContent: 'center', alignItems: 'center' },
      h('div', { fontFamily: 'Anton', fontSize: 44, letterSpacing: 1.5 }, c.score),
      h('div', { marginLeft: 18, background: INK, color: PAPER, padding: '5px 10px', ...mono(17) }, c.clock)),
    // quarters
    h('div', { position: 'absolute', top: 1000, left: 220, width: 640, flexDirection: 'column' },
      h('div', { justifyContent: 'center', marginBottom: 12 }, bracket('quarter by quarter')),
      h('div', { ...mono(13, { color: MUTED }) },
        h('div', { width: 96, justifyContent: 'center' }, c.team), h('div', { flex: 1, justifyContent: 'center' }, c.stat),
        h('div', { width: 36 }), h('div', { flex: 1, justifyContent: 'center' }, 'running'), h('div', { width: 96, justifyContent: 'center' }, c.opp)),
      ...c.q.slice(0, 5).map(qRow)),
    // meter
    h('div', { position: 'absolute', left: 78, bottom: 118, flexDirection: 'column' }, ...meter),
    h('div', { position: 'absolute', left: 78, bottom: 80, ...mono(13, { color: MUTED }) }, c.meter),
    h('div', { position: 'absolute', bottom: 44, left: 0, right: 0, justifyContent: 'center', ...mono(14, { color: '#2a2c31' }) },
      `▶ youtube.com/@Houseofsnaplights · @houseofsnaplite · 18+ · not a guarantee`),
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
