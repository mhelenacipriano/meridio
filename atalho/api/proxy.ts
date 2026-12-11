// Vercel Function: forwards the web app's API calls to the Atalho API
// (e.g. on Fly.io) and adds the shared token, which never reaches the browser.
//
// The browser calls /api/proxy?u=<encoded /api/... path with its query>.
// Vercel environment variables:
//   ATALHO_API_URL    e.g. https://atalho-api.fly.dev
//   ATALHO_API_TOKEN  the same value as the API's ATALHO_API_TOKEN

export interface ProxyEnv {
  ATALHO_API_URL?: string;
  ATALHO_API_TOKEN?: string;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

/** Paths the browser may never reach through the proxy. */
const BLOCKED = ['/api/discover'];

export async function proxy(request: Request, env: ProxyEnv, fetchImpl: typeof fetch = fetch): Promise<Response> {
  if (!env.ATALHO_API_URL || !env.ATALHO_API_TOKEN) return json(500, { error: 'proxy not configured: set ATALHO_API_URL and ATALHO_API_TOKEN' });
  const base = new URL(env.ATALHO_API_URL);
  const u = new URL(request.url).searchParams.get('u') ?? '';
  // Only /api/ paths on the configured host. URL parsing resolves "..", so the
  // resolved path is what gets checked; "//other.host" changes the origin.
  let target: URL;
  try { target = new URL(u, base); } catch { return json(400, { error: 'bad path' }); }
  if (!u.startsWith('/') || target.origin !== base.origin || !target.pathname.startsWith('/api/')) return json(400, { error: 'bad path' });
  if (BLOCKED.includes(target.pathname)) return json(403, { error: 'not available' });

  const method = request.method.toUpperCase();
  if (!['GET', 'POST', 'PUT'].includes(method)) return json(405, { error: 'method not allowed' });
  const headers: Record<string, string> = { authorization: `Bearer ${env.ATALHO_API_TOKEN}` };
  const type = request.headers.get('content-type');
  if (type) headers['content-type'] = type;
  try {
    const res = await fetchImpl(target, {
      method,
      headers,
      body: method === 'GET' ? undefined : await request.text(),
      signal: AbortSignal.timeout(295_000),
    });
    return new Response(await res.arrayBuffer(), {
      status: res.status,
      headers: { 'content-type': res.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store' },
    });
  } catch (e) {
    return json(502, { error: `API unreachable: ${(e as Error).message}` });
  }
}

export default {
  fetch: (request: Request) => proxy(request, process.env as ProxyEnv),
};
