import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

test('static project cards show stable absolute dates only for external repos with a push date', async (t) => {
  const fixture = await mkdtemp(join(tmpdir(), 'flow-ledger-project-card-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));

  // Build the real component against isolated metadata; never touch the tracked cache or content.
  await symlink(join(root, 'node_modules'), join(fixture, 'node_modules'), 'junction');
  for (const directory of ['components', 'data', 'lib', 'pages']) {
    await mkdir(join(fixture, 'src', directory), { recursive: true });
  }
  await cp(join(root, 'src/components/ProjectCard.astro'), join(fixture, 'src/components/ProjectCard.astro'));
  await cp(join(root, 'src/lib/site.ts'), join(fixture, 'src/lib/site.ts'));
  await writeFile(join(fixture, 'package.json'), JSON.stringify({ type: 'module', dependencies: { astro: '*' } }));
  await writeFile(join(fixture, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { paths: { '@/*': ['./src/*'] } },
  }));
  await writeFile(join(fixture, 'src/data/github-cache.json'), JSON.stringify({ repos: {
    'fixture/external': { pushedAt: '2026-12-17T03:00:00Z' },
    'fixture/without-date': { stars: 4 },
    'fixture/invalid-date': { pushedAt: 'not-a-date' },
    'OS233/Flow-Ledger': { pushedAt: '2026-12-18T03:00:00Z', stars: 7 },
  } }));
  await writeFile(join(fixture, 'src/pages/index.astro'), `---
import ProjectCard from '../components/ProjectCard.astro';
const projects = [
  ['external', 'fixture/external'],
  ['without-date', 'fixture/without-date'],
  ['without-cache', 'fixture/without-cache'],
  ['invalid-date', 'fixture/invalid-date'],
  ['self', 'OS233/Flow-Ledger'],
];
---
{projects.map(([id, repo]) => <ProjectCard entry={{ id, data: { repo, title: id } }} />)}
`);
  await writeFile(join(fixture, 'freeze-clock.cjs'), 'Date.now = () => Number(process.env.PROJECT_CARD_TEST_NOW);\n');

  const astroDir = join(root, 'node_modules/astro');
  const astroPackage = JSON.parse(await readFile(join(astroDir, 'package.json'), 'utf8'));
  const astroCli = join(astroDir, typeof astroPackage.bin === 'string' ? astroPackage.bin : astroPackage.bin.astro);
  const visibleUpdates = [];
  const hiddenDates = [];
  const datetimeValues = [];
  for (const buildTime of ['2026-12-17T08:00:00Z', '2026-12-19T08:00:00Z']) {
    const run = spawnSync(process.execPath, [
      '--require', join(fixture, 'freeze-clock.cjs'), astroCli, 'build',
    ], {
      cwd: fixture,
      env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1', GITHUB_REPOSITORY: '', PROJECT_CARD_TEST_NOW: String(Date.parse(buildTime)) },
      encoding: 'utf8',
      timeout: 45_000,
    });
    assert.equal(run.status, 0, `${run.error ?? ''}\n${run.stdout}\n${run.stderr}`);
    const html = await readFile(join(fixture, 'dist/index.html'), 'utf8');
    const cards = new Map([...html.matchAll(/<article[^>]*aria-label="项目：([^"]+)"[^>]*>(.*?)<\/article>/gs)]
      .map(([, id, body]) => [id, body]));
    assert.equal(cards.size, 5);
    const external = cards.get('external');
    visibleUpdates.push(external.match(/更新于\s*(?:<time[^>]*>)?([^<]+)/)?.[1].trim());
    datetimeValues.push(external.match(/<time datetime="([^"]+)">/)?.[1]);
    for (const id of ['without-date', 'without-cache', 'invalid-date', 'self']) {
      hiddenDates.push([id, /更新于|<time\b|NaN/.test(cards.get(id))]);
    }
  }
  assert.deepEqual(visibleUpdates, ['2026-12-17', '2026-12-17']);
  assert.deepEqual(datetimeValues, ['2026-12-17', '2026-12-17']);
  for (const [id, hasDate] of hiddenDates) assert.equal(hasDate, false, id);
});
