import { describe, expect, it } from 'vitest';
import { proxy } from '../api/proxy';
import { authorized } from '../src/server/api';

const env = { ATALHO_API_URL: 'https://api.example.test', ATALHO_API_TOKEN: 'secret' };
const req = (u: string, init?: RequestInit) => new Request(`https://app.example.test/api/proxy?u=${encodeURIComponent(u)}`, init);

function recorder(status = 200, body = '{"ok":true}') {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: URL | string, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(body, { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls, f };
}

describe('API token', () => {
  it('accepts only the exact bearer token, and anything when no token is set', () => {
    expect(authorized('Bearer secret', 'secret')).toBe(true);
    expect(authorized('Bearer secreT', 'secret')).toBe(false);
    expect(authorized('secret', 'secret')).toBe(false);
    expect(authorized(undefined, 'secret')).toBe(false);
    expect(authorized(undefined, null)).toBe(true);
  });
});

describe('Vercel proxy', () => {
  it('forwards path, query, method and body with the token added', async () => {
    const { calls, f } = recorder();
    const res = await proxy(req('/api/feed?region=europe&window=6'), env, f);
    expect(res.status).toBe(200);
    expect(calls[0].url).toBe('https://api.example.test/api/feed?region=europe&window=6');
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe('Bearer secret');

    await proxy(req('/api/prefs', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"passengers":2}' }), env, f);
    expect(calls[1].init.method).toBe('PUT');
    expect(calls[1].init.body).toBe('{"passengers":2}');
  });

  it('passes the API status through', async () => {
    const { f } = recorder(404, '{"error":"not found"}');
    const res = await proxy(req('/api/deals/abc'), env, f);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not found' });
  });

  it('refuses other hosts, non-API paths, traversal and the admin endpoint', async () => {
    const { calls, f } = recorder();
    for (const u of ['//evil.example/api/feed', 'https://evil.example/api/feed', '/healthz', '/api/../healthz', '/api/%2e%2e/x', 'api/feed', '']) {
      expect((await proxy(req(u), env, f)).status, u).toBe(400);
    }
    expect((await proxy(req('/api/discover', { method: 'POST' }), env, f)).status).toBe(403);
    expect((await proxy(req('/api/feed', { method: 'DELETE' }), env, f)).status).toBe(405);
    expect(calls).toHaveLength(0);
  });

  it('reports missing configuration instead of calling anything', async () => {
    const { calls, f } = recorder();
    expect((await proxy(req('/api/feed'), {}, f)).status).toBe(500);
    expect(calls).toHaveLength(0);
  });
});
