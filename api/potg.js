// GET /potg/<data>.png (rewritten to /api/potg?d=<data>)
// "Player of the game" collage poster: B&W headshot, torn paper, team-colour blocks, handwritten stats.
// Data: {name, first, last, team, teamName, logo, color, color2, shot, pts, reb, ast, stl, blk, fg, tp, ft, min, pm,
//        score, opp, final, badges:[...], slate}
import { ImageResponse } from '@vercel/og';
import { decode } from './_core.js';

export const config = { runtime: 'edge' };

const INK = '#141414', PAPER = '#e9e7e2';
const h = (type, style, ...children) => ({ type, props: { style: { display: 'flex', ...style }, children: children.flat().filter((c) => c !== null && c !== undefined && c !== false) } });
const img = (src, style) => ({ type: 'img', props: { src, style } });
const svg = (w, hgt, body) => `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hgt}" viewBox="0 0 ${w} ${hgt}">${body}</svg>`)}`;

async function font(family, weight, text) {
  const css = await (await fetch(`https://fonts.googleapis.com/css2?family=${family}:wght@${weight}&text=${encodeURIComponent(text)}`)).text();
  const url = css.match(/src: url\((.+?)\) format/)?.[1];
  if (!url) throw new Error('font ' + family);
  return (await fetch(url)).arrayBuffer();
}

// deterministic jagged edge (torn paper) along a horizontal line
function torn(w, y0, amp, seed, step = 14) {
  let s = seed, pts = [];
  const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  for (let x = 0; x <= w; x += step) pts.push(`${x},${(y0 + (rnd() - 0.5) * amp).toFixed(1)}`);
  return pts.join(' ');
}

async function grayHeadshot(url) {
  // headshot → B&W, high contrast, via an SVG colour-matrix filter (Satori renders SVG with resvg)
  const buf = new Uint8Array(await (await fetch(url)).arrayBuffer());
  let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  const b64 = btoa(bin);
  return svg(1040, 760, `<defs><filter id="g" color-interpolation-filters="sRGB">
      <feColorMatrix type="matrix" values="0.36 0.68 0.12 0 -0.08  0.36 0.68 0.12 0 -0.08  0.36 0.68 0.12 0 -0.08  0 0 0 1 0"/></filter></defs>
    <image href="data:image/png;base64,${b64}" x="0" y="0" width="1040" height="760" preserveAspectRatio="xMidYMax slice" filter="url(#g)"/>`);
}

export default async function handler(req) {
  let p;
  try { p = decode(new URL(req.url).searchParams.get('d') || ''); } catch { return new Response('bad data', { status: 400 }); }
  const TC = '#' + (p.color || 'c8261e');
  const text = JSON.stringify(p) + '0123456789PTSREBASTFG%3P-–·+@▶x PLAYEROFTHEGAMEfinalvsyoutube.com/@Houseofsnaplights houseofsnaplite';
  const [anton, marker, archivo, plex] = await Promise.all([
    font('Anton', 400, text), font('Permanent+Marker', 400, text), font('Archivo+Black', 400, text), font('IBM+Plex+Mono', 600, text),
  ]);

  // torn paper layers
  const darkBand = svg(1080, 1350, `<polygon fill="${INK}" points="0,1350 0,${980} ${torn(380, 1000, 60, 7).split(' ').map((q) => { const [x, y] = q.split(','); return `${x},${+y + (+x) * 0.9}`; }).join(' ')} 380,1350"/>`);
  const tornTop = svg(1080, 80, `<polygon fill="${INK}" points="0,0 1080,0 1080,30 ${torn(1080, 34, 26, 3).split(' ').reverse().join(' ')} 0,30"/>`);
  const photoEdge = svg(1040, 60, `<polygon fill="${PAPER}" points="0,60 1040,60 1040,20 ${torn(1040, 22, 30, 11).split(' ').reverse().join(' ')} 0,20"/>`);
  const circle = svg(420, 200, `<ellipse cx="210" cy="100" rx="200" ry="88" fill="none" stroke="${TC}" stroke-width="5" transform="rotate(-6 210 100)"/>
    <path d="M30 120 Q 20 40 200 14" fill="none" stroke="${TC}" stroke-width="4"/>`);
  const arrow = svg(120, 70, `<path d="M8 60 Q 60 58 104 14" fill="none" stroke="${TC}" stroke-width="5" stroke-linecap="round"/><path d="M86 14 L106 10 L100 32" fill="none" stroke="${TC}" stroke-width="5" stroke-linecap="round"/>`);
  const xs = (n) => 'x '.repeat(n).trim();

  const marker_ = (size, style = {}) => ({ fontFamily: 'Marker', fontSize: size, color: TC, ...style });
  const fgPct = (() => { const [m, a] = String(p.fg).split('-').map(Number); return a ? Math.round((m / a) * 100) : null; })();

  const tree = h('div', { width: 1080, height: 1350, position: 'relative', background: PAPER, color: INK, overflow: 'hidden' },
    // paper tone patches
    h('div', { position: 'absolute', left: 40, top: 60, width: 330, height: 420, background: '#dcd9d2' }),
    h('div', { position: 'absolute', right: 0, top: 120, width: 320, height: 260, background: '#d6d3cc' }),
    // team colour blocks
    h('div', { position: 'absolute', left: 0, top: 0, width: 46, height: 560, background: TC }),
    h('div', { position: 'absolute', right: 0, top: 520, width: 110, height: 56, background: TC }),
    h('div', { position: 'absolute', left: 860, top: 900, width: 220, height: 64, background: TC }),
    h('div', { position: 'absolute', left: 470, top: 1250, width: 70, height: 26, background: TC }),
    // photo
    p.shot ? h('div', { position: 'absolute', left: 140, top: 150, width: 800, height: 800, overflow: 'hidden', alignItems: 'flex-end', justifyContent: 'center' },
      img(p.shot, { width: 1040, height: 757, filter: 'grayscale(100%) contrast(125%)' })) : null,
    img(photoEdge, { position: 'absolute', left: 20, top: 930, width: 1040, height: 60 }),
    img(tornTop, { position: 'absolute', left: 0, top: 0, width: 1080, height: 80 }),
    img(darkBand, { position: 'absolute', left: 0, top: 0, width: 1080, height: 1350 }),
    // handwritten stats
    img(circle, { position: 'absolute', left: 150, top: 70, width: 420, height: 200 }),
    h('div', { position: 'absolute', left: 205, top: 92, flexDirection: 'column', ...marker_(46, { lineHeight: 1.05, transform: 'rotate(-6deg)' }) },
      h('div', {}, `${p.pts} PTS`), h('div', {}, `${p.reb} REB · ${p.ast} AST`)),
    h('div', { position: 'absolute', right: 80, top: 66, flexDirection: 'column', alignItems: 'flex-end' },
      h('div', { ...marker_(58, { transform: 'rotate(-3deg)' }) }, `${p.fg} FG`),
      h('div', { width: 260, height: 5, background: TC, marginTop: 4, transform: 'rotate(-3deg)' })),
    fgPct !== null ? h('div', { position: 'absolute', left: 70, top: 300, alignItems: 'center' },
      h('div', { ...marker_(54), border: `5px solid ${TC}`, borderRadius: 60, padding: '0 16px' }, `${fgPct}%`),
      img(arrow, { width: 120, height: 70, marginLeft: 6 }), h('div', { ...marker_(40), marginLeft: 4 }, 'FG')) : null,
    h('div', { position: 'absolute', right: 90, top: 640, ...marker_(30, { color: INK, letterSpacing: 10 }) }, xs(3)),
    h('div', { position: 'absolute', left: 40, top: 40, ...marker_(30, { color: INK, letterSpacing: 6, flexDirection: 'column' }) }, h('div', {}, 'x x'), h('div', {}, 'x x')),
    p.badges?.length ? h('div', { position: 'absolute', right: 70, top: 1205, ...marker_(36, { transform: 'rotate(-4deg)' }) }, p.badges[0]) : null,
    // badge
    h('div', { position: 'absolute', left: 90, top: 960, width: 360, height: 250, background: TC, borderRadius: 26, padding: 22, alignItems: 'center' },
      p.logo ? h('div', { width: 110, height: 110, background: '#ffffff', borderRadius: 14, alignItems: 'center', justifyContent: 'center' }, img(p.logo, { width: 92, height: 92 })) : null,
      h('div', { flexDirection: 'column', marginLeft: 18, fontFamily: 'Anton', color: '#ffffff', lineHeight: 0.95 },
        h('div', { fontSize: 62 }, 'PLAYER'), h('div', { fontSize: 40 }, 'OF THE GAME'),
        h('div', { fontFamily: 'Plex', fontSize: 15, letterSpacing: 2, marginTop: 10 }, `${p.min} MIN · ${p.pm} +/-`))),
    // name
    h('div', { position: 'absolute', left: 470, top: 1030, flexDirection: 'column', fontFamily: 'Archivo', lineHeight: 0.9 },
      h('div', { fontSize: 56, color: '#9a978f' }, (p.first || '').toUpperCase()),
      h('div', { fontSize: 92, color: INK }, (p.last || p.name).toUpperCase())),
    // final score
    h('div', { position: 'absolute', left: 470, top: 1200, alignItems: 'center', fontFamily: 'Plex', fontSize: 18, letterSpacing: 2 },
      h('div', { background: INK, color: PAPER, padding: '4px 10px', marginRight: 10 }, p.final ? 'FINAL' : 'LIVE'), p.score),
    // footer
    h('div', { position: 'absolute', bottom: 30, left: 420, fontFamily: 'Plex', fontSize: 14, letterSpacing: 2, color: '#3a3a3a' },
      `▶ youtube.com/@Houseofsnaplights · @houseofsnaplite`),
  );

  return new ImageResponse(tree, {
    width: 1080, height: 1350,
    fonts: [
      { name: 'Anton', data: anton, weight: 400, style: 'normal' },
      { name: 'Marker', data: marker, weight: 400, style: 'normal' },
      { name: 'Archivo', data: archivo, weight: 400, style: 'normal' },
      { name: 'Plex', data: plex, weight: 600, style: 'normal' },
    ],
    headers: { 'Cache-Control': 'public, max-age=31536000, immutable' },
  });
}
