// GET /api/sync-posts — copies every Buffer post on our X channel into Supabase table social_posts
// (caption, status, X link, media, metrics). Called every few minutes by Supabase pg_cron.
// Auth: Authorization: Bearer <CRON_SECRET>. Env: BUFFER_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
export const config = { runtime: 'edge' };

const ORG = '6b0e0ad9595630c341713ebc';
const CHANNELS = { '6b0e0b318541f09ecbff6326': 'houseofsnaplite' };

const QUERY = `query Posts($input: PostsInput!, $after: String) {
  posts(input: $input, first: 50, after: $after) {
    pageInfo { hasNextPage endCursor }
    edges { node {
      id channelId status text externalLink createdAt dueAt sentAt metricsUpdatedAt
      error { message }
      metrics { name type value }
      assets { ... on ImageAsset { type source thumbnail } ... on VideoAsset { type source thumbnail } }
    } }
  }
}`;

async function buffer(variables) {
  const r = await fetch('https://api.buffer.com', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.BUFFER_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: QUERY, variables }),
  });
  const body = await r.json();
  if (!r.ok || body.errors) throw new Error(`buffer ${r.status}: ${JSON.stringify(body.errors || body).slice(0, 300)}`);
  return body.data.posts;
}

function sb(path, init = {}) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return fetch(`${process.env.SUPABASE_URL}/rest/v1/${path}`, {
    ...init, headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
}

export default async function handler(req) {
  const auth = req.headers.get('authorization') || '';
  if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) return new Response('unauthorized', { status: 401 });
  try {
    // tracker posts (to tag source / slate / player / moment)
    const tr = await (await sb('live_posts?select=buffer_id,slate,player,moment&buffer_id=not.is.null')).json();
    const tracker = Object.fromEntries((Array.isArray(tr) ? tr : []).map((r) => [r.buffer_id, r]));

    const rows = [];
    let after = null, pages = 0;
    do {
      const page = await buffer({ input: { organizationId: ORG, filter: { channelIds: Object.keys(CHANNELS) } }, after });
      for (const { node: p } of page.edges) {
        const t = tracker[p.id];
        rows.push({
          buffer_id: p.id, channel: CHANNELS[p.channelId] || p.channelId, status: p.status, text: p.text,
          x_url: p.externalLink || null,
          media: (p.assets || []).filter((a) => a && a.source).map((a) => ({ type: a.type, source: a.source, thumbnail: a.thumbnail })),
          metrics: Object.fromEntries((p.metrics || []).map((m) => [m.type || m.name, m.value])),
          error: p.error?.message || null,
          source: t ? 'tracker' : 'other', slate: t?.slate || null, player: t?.player || null, moment: t?.moment || null,
          created_at: p.createdAt, due_at: p.dueAt, sent_at: p.sentAt, metrics_updated_at: p.metricsUpdatedAt,
          synced_at: new Date().toISOString(),
        });
      }
      after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (after && ++pages < 10);

    if (rows.length) {
      const r = await sb('social_posts?on_conflict=buffer_id', {
        method: 'POST', body: JSON.stringify(rows), headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      });
      if (!r.ok) throw new Error(`supabase ${r.status} ${await r.text()}`);
    }
    const byStatus = rows.reduce((a, r) => ((a[r.status] = (a[r.status] || 0) + 1), a), {});
    return Response.json({ synced: rows.length, byStatus });
  } catch (e) {
    return Response.json({ error: String(e?.message || e) }, { status: 500 });
  }
}
