import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const repo = fileURLToPath(new URL('..', import.meta.url));
const deps = path.join(repo, 'node_modules');
const publicNote = 'content/notes/公开.md';
const draft = 'content/archives/记录.md';
const snapshot = 'content/archives/记录.original.html';
const privateNote = 'content/notes/private.md';
const media = 'public/media/附件.bin';
const marker = Buffer.from([0, 42, 255, 120]);
const snapshotBytes = '<h1>原始网页</h1>';
const hash = (buf) => createHash('sha256').update(buf).digest('hex');

async function put(base, file, data) {
  const dst = path.join(base, file);
  await mkdir(path.dirname(dst), { recursive: true });
  await writeFile(dst, data);
}

async function setup(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'flow-ledger-backup-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = path.join(dir, 'src'), target = path.join(dir, 'target'), out = path.join(dir, 'backup');
  for (const root of [src, target]) {
    await mkdir(path.join(root, 'scripts', 'lib'), { recursive: true });
    await cp(path.join(repo, 'scripts/backup.mjs'), path.join(root, 'scripts/backup.mjs'));
    await cp(path.join(repo, 'scripts/new-archive.mjs'), path.join(root, 'scripts/new-archive.mjs'));
    await cp(path.join(repo, 'scripts/lib'), path.join(root, 'scripts/lib'), { recursive: true });
    await symlink(deps, path.join(root, 'node_modules'), 'junction');
  }
  await put(src, publicNote, '---\r\nstatus: public\r\n---\r\n中文正文\r\n');
  await put(src, draft, `---\nstatus: draft\noriginalHash: sha256:${hash(snapshotBytes)}\n---\n# 留档\n`);
  await put(src, snapshot, snapshotBytes);
  await put(src, privateNote, '---\nstatus: private\n---\n私密夹具');
  await put(src, media, marker);
  return { src, target, out };
}

function run(root, args, status = 0) {
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/backup.mjs'), ...args], { encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, status, result.stderr + result.stdout);
  return result.stdout + result.stderr;
}
const make = (root, dest, ...flags) => run(root, ['backup', '--out', dest, ...flags]);
const readManifest = async (out) => JSON.parse(await readFile(path.join(out, 'manifest.json'), 'utf8'));
const filesIn = async (out) => (await readManifest(out)).files.map((e) => e.path).sort();

test('默认不备份草稿、私密正文及其快照；附加开关独立', async (t) => {
  const { src, out } = await setup(t);
  make(src, out);
  assert.deepEqual(await filesIn(out), [publicNote, media].sort());
  make(src, out + '-draft', '--with-drafts');
  assert.deepEqual(await filesIn(out + '-draft'), [publicNote, draft, snapshot, media].sort());
  make(src, out + '-private', '--with-private');
  assert.deepEqual(await filesIn(out + '-private'), [publicNote, privateNote, media].sort());
});

test('预检不写入，恢复逐字节保留正文、快照、附件和指纹；相同文件跳过', async (t) => {
  const { src, target, out } = await setup(t);
  make(src, out, '--with-drafts', '--with-private');
  const args = ['restore', '--from', out];
  run(target, [...args, '--dry-run']);
  await assert.rejects(readFile(path.join(target, draft)), { code: 'ENOENT' });
  run(target, args);
  for (const relative of [publicNote, draft, snapshot, privateNote, media]) {
    assert.deepEqual(await readFile(path.join(target, relative)), await readFile(path.join(src, relative)));
  }
  assert.match(run(target, args), /跳过相同文件 5 个/);
});

test('有冲突时先列清单，既不覆盖也不新增其他文件', async (t) => {
  const { src, target, out } = await setup(t);
  make(src, out, '--with-drafts');
  await put(target, media, 'existing');
  assert.match(run(target, ['restore', '--from', out], 1), /冲突[\s\S]*public\/media/);
  assert.equal(await readFile(path.join(target, media), 'utf8'), 'existing');
  await assert.rejects(readFile(path.join(target, publicNote)), { code: 'ENOENT' });
});

test('备份篡改后校验失败且目标无写入', async (t) => {
  const { src, target, out } = await setup(t);
  make(src, out);
  await put(path.join(out, 'files'), media, Buffer.from([0, 42, 255, 121]));
  assert.match(run(target, ['restore', '--from', out], 1), /校验失败/);
  await assert.rejects(readFile(path.join(target, publicNote)), { code: 'ENOENT' });
});

test('目标目录不能在仓库中，不能覆盖已有备份；路径不得脱离内容目录', async (t) => {
  const { src, target, out } = await setup(t);
  assert.match(run(src, ['backup', '--out', path.join(src, 'not-allowed')], 1), /仓库之外/);
  make(src, out);
  const manifest = await readManifest(out);
  run(src, ['backup', '--out', out], 1);
  assert.deepEqual(await readManifest(out), manifest);
  manifest.files[0].path = 'other/file.md';
  await put(out, 'manifest.json', JSON.stringify(manifest));
  assert.match(run(target, ['restore', '--from', out], 1), /清单条目/);
});

test('归档后恢复并再次输入同一字节仍命中去重', async (t) => {
  const { src, target, out } = await setup(t);
  const input = Buffer.from('# 剪贴板验收\n\n这段话只用于自动化测试。\n');
  const url = 'https://chatgpt.com/share/12345678-1234-1234-1234-123456789abc';
  function archive(root) {
    const p = spawnSync(process.execPath, ['scripts/new-archive.mjs', '--url', url, '-'], { cwd: root, input, encoding: 'utf8' });
    assert.equal(p.status, 0, p.stderr);
    return p.stdout;
  }
  archive(src);
  make(src, out, '--with-drafts');
  run(target, ['restore', '--from', out]);
  const before = await readdir(path.join(target, 'content/archives'));
  const digest = createHash('sha256').update(input).digest('hex');
  const files = await Promise.all(before.filter((file) => file.endsWith('.md')).map(
    (file) => readFile(path.join(target, 'content/archives', file), 'utf8'),
  ));
  assert.ok(files.some((content) => content.includes(digest) && content.includes('这段话只用于自动化测试')));
  assert.match(archive(target), /跳过重复输入/);
  assert.deepEqual(await readdir(path.join(target, 'content/archives')), before);
});

test('属性不明确时拒绝备份，而不是把内容当作 public', async (t) => {
  const { src, out } = await setup(t);
  await put(src, privateNote, '---\nstatus: private\nstatus: public\n---\n');
  assert.match(run(src, ['backup', '--out', out], 1), /无法读取内容属性/);
  await assert.rejects(readFile(path.join(out, 'manifest.json')), { code: 'ENOENT' });
});


test('旧快照即使与公开文章同名，也必须按字节匹配到私密归档才可纳入', async (t) => {
  const { src, out } = await setup(t);
  const original = Buffer.from('<h1>私密原页，仅测试</h1>');
  const publicArchive = 'content/archives/chat.md';
  const privateArchive = 'content/archives/chat-2.md';
  const oldSnapshot = 'content/archives/chat.original.html';
  await put(src, publicArchive, `---
status: public
originalHash: sha256:${hash('other bytes')}
---
`);
  await put(src, privateArchive, `---
status: private
originalHash: sha256:${hash(original)}
---
`);
  await put(src, oldSnapshot, original);
  make(src, out);
  assert.ok(!(await filesIn(out)).includes(oldSnapshot));
  const optIn = out + '-private';
  make(src, optIn, '--with-private');
  assert.deepEqual(await readFile(path.join(optIn, 'files', oldSnapshot)), original);
});

test('没有匹配指纹的旧快照会提示跳过，即使正文同名', async (t) => {
  const { src, out } = await setup(t);
  await put(src, snapshot, '<h1>内容已经改变</h1>');
  assert.match(make(src, out, '--with-drafts'), /无法核对归属/);
  assert.ok(!(await filesIn(out)).includes(snapshot));
  assert.ok((await filesIn(out)).includes(draft));
});

test('新建 HTML 归档重名时用同一个后缀，并保留 UTF-8 BOM 原字节', async (t) => {
  const { src, out } = await setup(t);
  const input = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('<!doctype html><h1>快照保真</h1>')]);
  await put(src, 'sample.html', input);
  await put(src, 'content/archives/2026-12-13-chat.md', '---\nstatus: public\n---\n');
  const p = spawnSync(process.execPath, ['scripts/new-archive.mjs', 'sample.html', '--date', '2026-12-13',
    '--slug', 'chat', '--snapshot', '--status', 'private'], { cwd: src, encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  const sidecar = 'content/archives/2026-12-13-chat-2.original.html';
  assert.deepEqual(await readFile(path.join(src, sidecar)), input);
  make(src, out, '--with-private');
  assert.deepEqual(await readFile(path.join(out, 'files', sidecar)), input);
});
