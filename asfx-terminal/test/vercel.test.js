import { test } from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/[...path].js';

function response() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(code, headers = {}) {
      this.statusCode = code;
      this.headers = headers;
    },
    end(body = '') {
      this.body = String(body);
    },
  };
}

function request(url) {
  return { url, method: 'GET', headers: {} };
}

test('Vercel catch-all handler dispatches API requests without starting a second server', async () => {
  const res = response();
  await handler(request('/api/symbols'), res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Content-Type'], 'application/json');
  assert.equal(JSON.parse(res.body).symbols.length, 10);
});

test('Vercel catch-all handler preserves API 404 responses', async () => {
  const res = response();
  await handler(request('/api/no-such-route'), res);

  assert.equal(res.statusCode, 404);
  assert.deepEqual(JSON.parse(res.body), { error: 'not found' });
});
