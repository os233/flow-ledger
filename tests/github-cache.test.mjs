import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const self = 'os233/flow-ledger';
const other = 'fixture/other';
const missing = 'fixture/missing';
const firstPush = '2026-12-17T00:00:00Z';
const nextPush = '2026-12-18T00:00:00Z';
const snapshotDate = '2026-12-01T00:00:00Z';

const api = (repo, pushed_at = firstPush, stargazers_count = 7) => ({
  description: repo, stargazers_count, forks_count: 1, language: 'JavaScript',
  pushed_at, html_url: `https://github.com/${repo}`,
});

const record = (repo, pushedAt = firstPush) => ({
  description: repo, stars: 7, forks: 1, language: 'JavaScript', pushedAt,
  htmlUrl: `https://github.com/${repo}`,
});

function fixture(t, repos, previous) {
  const root = mkdtempSync(path.join(tmpdir(), 'flow-ledger-github-cache-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'scripts');
  const projects = path.join(root, 'content', 'projects');
  const data = path.join(root, 'src', 'data');
  for (const dir of [scripts, projects, data]) mkdirSync(dir, { recursive: true });
  const cli = path.join(scripts, 'fetch-github-data.mjs');
  copyFileSync(new URL('../scripts/fetch-github-data.mjs', import.meta.url), cli);
  repos.forEach((repo, i) => writeFileSync(path.join(projects, `project-${i}.md`), `---\nrepo: ${repo}\n---\n`));
  const cache = path.join(data, 'github-cache.json');
  if (previous !== undefined) {
    writeFileSync(cache, typeof previous === 'string' ? previous : JSON.stringify({ fetchedAt: snapshotDate, repos: previous }));
  }
  const preload = path.join(root, 'mock.mjs');
  writeFileSync(preload, `
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
const responses = JSON.parse(process.env.MOCK_REPOS);
globalThis.fetch = async (url) => {
  const repo = String(url).replace('https://api.github.com/repos/', '');
  if (!Object.hasOwn(responses, repo)) throw new Error('Unexpected fetch: ' + repo);
  const item = responses[repo];
  if (typeof item === 'number') return { ok: false, status: item };
  return { ok: true, json: async () => item };
};
if (process.env.MOCK_RENAME_FAILURE === '1') {
  const denied = async () => { throw Object.assign(new Error('fixture write denied'), { code: 'EACCES' }); };
  fs.writeFile = denied; // old implementation writes directly
  fs.rename = denied; // current implementation atomically replaces
  syncBuiltinESMExports();
}
if (process.env.MOCK_READ_FAILURE === '1') {
  const readFile = fs.readFile;
  fs.readFile = async (p, ...args) => {
    if (typeof p === 'string' && p.endsWith('github-cache.json')) {
      throw Object.assign(new Error('fixture read denied'), { code: 'EACCES' });
    }
    return readFile(p, ...args);
  };
  syncBuiltinESMExports();
}
`);
  return {
    bytes: () => readFileSync(cache, 'utf8'),
    cache: () => JSON.parse(readFileSync(cache, 'utf8')),
    files: () => readdirSync(data),
    run(responses, env = {}) {
      const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, cli], {
        cwd: root, encoding: 'utf8', timeout: 30_000,
        env: { ...process.env, GITHUB_TOKEN: '', GITHUB_REPOSITORY: '', NODE_OPTIONS: '',
          MOCK_RENAME_FAILURE: '', MOCK_READ_FAILURE: '', MOCK_REPOS: JSON.stringify(responses), ...env },
      });
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      return { status: result.status, log: result.stdout + result.stderr };
    },
  };
}

function expectStatus(run, status) {
  assert.equal(run.status, status, run.log);
}

test('first update writes metadata, no-op leaves identical bytes and fetchedAt', (t) => {
  const f = fixture(t, [other], { [other]: record(other) });
  const responses = { [other]: api(other, nextPush, 8) };
  expectStatus(f.run(responses), 0);
  assert.equal(f.cache().repos[other].stars, 8);
  assert.equal(f.cache().repos[other].pushedAt, nextPush);
  assert.notEqual(f.cache().fetchedAt, snapshotDate);
  const latest = f.bytes();
  const result = f.run(responses);
  expectStatus(result, 0);
  assert.match(result.log, /不更新文件/);
  assert.equal(f.bytes(), latest);
});

test('self migration only once; bot pushed_at alone never rewrites, real changes still update', (t) => {
  const f = fixture(t, [self, other], { [self]: record(self), [other]: record(other) });
  expectStatus(f.run({ [self]: api(self), [other]: api(other) }), 0);
  const migrated = f.bytes();
  expectStatus(f.run({ [self]: api(self, nextPush), [other]: api(other) }), 0);
  assert.equal(f.bytes(), migrated, 'a new self pushed_at alone must leave cache bytes unchanged');
  assert.equal(Object.hasOwn(f.cache().repos[self], 'pushedAt'), false);
  expectStatus(f.run({ [self]: api(self, nextPush, 8), [other]: api(other, nextPush) }), 0);
  assert.equal(f.cache().repos[self].stars, 8);
  assert.equal(f.cache().repos[other].pushedAt, nextPush);
});

test('Actions fork writer identity is case insensitive without stripping original project time', (t) => {
  const fork = 'fixture/flow-ledger';
  const f = fixture(t, [fork, self]);
  expectStatus(f.run({ [fork]: api(fork), [self]: api(self) }, { GITHUB_REPOSITORY: 'FIXTURE/Flow-Ledger' }), 0);
  assert.equal(Object.hasOwn(f.cache().repos[fork], 'pushedAt'), false);
  assert.equal(f.cache().repos[self].pushedAt, firstPush);
});

test('partial failure preserves prior data, reports missing fallback and updates success', (t) => {
  const f = fixture(t, [self, other, missing], { [self]: record(self), [other]: record(other) });
  const result = f.run({ [self]: 429, [other]: api(other, nextPush, 8), [missing]: 503 });
  expectStatus(result, 0);
  assert.deepEqual(f.cache().repos[self], record(self));
  assert.equal(f.cache().repos[other].stars, 8);
  assert.equal(Object.hasOwn(f.cache().repos, missing), false);
  assert.match(result.log, /成功 1.*失败 2/);
  assert.match(result.log, /HTTP 429.*保留旧缓存/);
  assert.match(result.log, /HTTP 503.*无缓存可用/);
  const latest = f.bytes();
  const retry = f.run({ [self]: 429, [other]: api(other, nextPush, 8), [missing]: 503 });
  expectStatus(retry, 0);
  assert.match(retry.log, /不更新文件/);
  assert.equal(f.bytes(), latest);
});

test('all requests fail without touching existing cache', (t) => {
  const f = fixture(t, [other, missing], { [other]: record(other) });
  const earlier = f.bytes();
  const result = f.run({ [other]: 503, [missing]: 429 });
  expectStatus(result, 1);
  assert.match(result.log, /成功 0.*失败 2/);
  assert.equal(f.bytes(), earlier);
});

test('fatal atomic replacement failure leaves valid cache and no temp files', (t) => {
  const f = fixture(t, [other], { [other]: record(other) });
  const earlier = f.bytes();
  const result = f.run({ [other]: api(other, nextPush) }, { MOCK_RENAME_FAILURE: '1' });
  expectStatus(result, 1);
  assert.match(result.log, /fixture write denied/);
  assert.equal(f.bytes(), earlier);
  assert.deepEqual(f.files(), ['github-cache.json']);
});

test('fatal cache read error is not treated as corrupt data', (t) => {
  const f = fixture(t, [other], { [other]: record(other) });
  const earlier = f.bytes();
  const result = f.run({ [other]: api(other, nextPush) }, { MOCK_READ_FAILURE: '1' });
  expectStatus(result, 1);
  assert.match(result.log, /fixture read denied/);
  assert.equal(f.bytes(), earlier);
});

test('corrupt cache warns, preserves bytes on all failures, rebuilds on success', (t) => {
  const f = fixture(t, [other], '{"fetchedAt":');
  const earlier = f.bytes();
  expectStatus(f.run({ [other]: 503 }), 1);
  assert.equal(f.bytes(), earlier);
  const result = f.run({ [other]: api(other) });
  expectStatus(result, 0);
  assert.match(result.log, /缓存损坏/);
  assert.deepEqual(f.cache().repos[other], record(other));
});

test('zero targets removes stale entries and subsequent empty refresh is a no-op', (t) => {
  const empty = fixture(t, []);
  expectStatus(empty.run({}), 0);
  assert.deepEqual(empty.files(), []);
  const f = fixture(t, [], { [other]: record(other) });
  expectStatus(f.run({}), 0);
  assert.deepEqual(f.cache().repos, {});
  const latest = f.bytes();
  expectStatus(f.run({}), 0);
  assert.equal(f.bytes(), latest);
});
