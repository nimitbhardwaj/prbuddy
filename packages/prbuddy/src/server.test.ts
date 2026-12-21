import { describe, expect, test } from 'bun:test';
import { createApp } from '@/server';
import { makeRepo, tempDir } from '@/testing';

const HOST = '127.0.0.1:4400';

async function app() {
  return createApp({ ctx: { cwd: await makeRepo(), home: tempDir() }, token: 'secret', hosts: [HOST] });
}

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(`http://${HOST}${path}`, {
    method: 'POST',
    headers: { host: HOST, authorization: 'Bearer secret', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

describe('server', () => {
  test('runs a command', async () => {
    const res = await (await app()).fetch(post('/api/skill/show', {}));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { text: string }).text).toContain('prbuddy');
  });

  test('401 without the token', async () => {
    const res = await (await app()).fetch(post('/api/skill/show', {}, { authorization: 'Bearer wrong' }));
    expect(res.status).toBe(401);
  });

  test('403 for a foreign Host (DNS rebinding)', async () => {
    const res = await (await app()).fetch(post('/api/skill/show', {}, { host: 'evil.example:4400' }));
    expect(res.status).toBe(403);
  });

  test('400 with a readable message for bad args', async () => {
    const res = await (await app()).fetch(post('/api/skill/install', { global: 'yes' }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('bad_request');
  });

  test('the page may load nothing from other sites, so AI-written Markdown cannot leak code through an image', async () => {
    const res = await (await app()).fetch(new Request(`http://${HOST}/`, { headers: { host: HOST } }));
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toMatch(/img-src [^;*]*data: https:\/\/github\.com https:\/\/\*\.githubusercontent\.com;/);
  });

  test('CLI-only commands are not exposed', async () => {
    expect((await (await app()).fetch(post('/api/web', {}))).status).toBe(404);
  });
});
