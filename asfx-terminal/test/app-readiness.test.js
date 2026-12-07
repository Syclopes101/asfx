import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const manifest = JSON.parse(readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));
const worker = readFileSync(new URL('../public/service-worker.js', import.meta.url), 'utf8');
const homeHtml = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const billingHtml = readFileSync(new URL('../public/billing.html', import.meta.url), 'utf8');
const apiClient = readFileSync(new URL('../public/api-client.js', import.meta.url), 'utf8');

test('web app manifest has standalone scope and real install icons', () => {
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.scope, '/');
  assert.ok(manifest.icons.some(icon => icon.sizes === '192x192'));
  assert.ok(manifest.icons.some(icon => icon.sizes === '512x512' && icon.purpose === 'any'));
  for (const icon of manifest.icons) assert.ok(existsSync(new URL(`../public${icon.src}`, import.meta.url)));
});

test('offline worker caches only existing shell files and bypasses API data', () => {
  const shell = worker.match(/const SHELL_FILES = \[([\s\S]*?)\];/)?.[1] || '';
  const paths = [...shell.matchAll(/'([^']+)'/g)].map(match => match[1]);
  assert.match(worker, /url\.pathname\.startsWith\('\/api\/'\)/);
  assert.match(worker, /API calls, account data, and writes always go to the network/);
  assert.ok(paths.length > 0);
  assert.ok(paths.every(path => existsSync(new URL(`../public${path}`, import.meta.url))));
  assert.ok(!shell.includes("'/api/"));
});

test('both screens use a configurable API base while defaulting to same origin', () => {
  assert.match(homeHtml, /name="asfx-api-base" content=""/);
  assert.match(billingHtml, /name="asfx-api-base" content=""/);
  assert.match(apiClient, /name="asfx-api-base"/);
  assert.match(apiClient, /new URL\(normalized, apiBase\)/);
});
