// node --test tests/archive.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const date = '2026-09-28';
const hash = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

function sandbox(t) {
  // 脚本按 import.meta.url 定位 content/，只换 cwd 仍会污染真实归档。
  // 在仓库内创建临时项目，复用上层 node_modules，不复制任何真实内容。
  const dir = mkdtempSync(join(root, '.archive-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['lib', 'new-archive.mjs']) {
    cpSync(join(root, 'scripts', name), join(dir, 'scripts', name), { recursive: true });
  }
  const archives = join(dir, 'content', 'archives');
  const read = (name) => readFileSync(join(archives, name), 'utf8');
  const files = () => readdirSync(archives).sort();
  function archive(name, input, ...options) {
    writeFileSync(join(dir, name), input);
    const result = spawnSync(process.execPath, ['scripts/new-archive.mjs', name, ...options], {
      cwd: dir, encoding: 'utf8', timeout: 15_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  return { archive, archives, files, read };
}

test('手工归档：默认草稿、来源推断、原文指纹和脱敏提示', (t) => {
  const { archive, files, read } = sandbox(t);
  const input = '\uFEFF# Note\r\n\r\nexample@example.com\r\n';
  const log = archive('input.md', input, '--date', date, '--source-url', 'https://claude.ai/share/sample');
  assert.deepEqual(files(), [date + '-note.md']);
  const md = read(files()[0]);
  assert.match(md, /^title: "Note"$/m);
  assert.match(md, /^status: draft$/m);
  assert.match(md, /^provider: "claude"$/m);
  assert.ok(md.includes('originalHash: ' + hash(input) + '\n'));
  assert.match(log, /邮箱/);
  assert.doesNotMatch(log, /example@example\.com/);
});

test('相同字节改名、改日期或指定公开也不重复入库，不覆盖已编辑的草稿', (t) => {
  const { archive, archives, files, read } = sandbox(t);
  const input = '# Example\n\ntext\n';
  archive('a.md', input, '--date', date);
  const [name] = files();
  const edited = read(name) + '\n人工批注\n';
  writeFileSync(join(archives, name), edited);
  const log = archive('b.md', input, '--date', '2026-10-01', '--slug', 'renamed', '--status', 'public');
  assert.deepEqual(files(), [name]);
  assert.equal(read(name), edited);
  assert.match(log, /已归档|跳过|重复/);
});

test('原文不同但标题相同：保留旧文件，新文件加后缀，正文中出现指纹不算重复', (t) => {
  const { archive, files, read } = sandbox(t);
  const second = '# Note\n\n更新内容\n';
  archive('in.md', '# Note\n\noriginalHash: ' + hash(second) + '\n', '--date', date);
  const first = read(date + '-note.md');
  archive('in.md', second, '--date', date);
  assert.deepEqual(files(), [date + '-note-2.md', date + '-note.md']);
  assert.equal(read(date + '-note.md'), first);
  assert.match(read(date + '-note-2.md'), /更新内容/);
});

test('HTML 按输入字节去重：重复导入不新增快照，仅原始 HTML 改变仍允许归档', (t) => {
  const { archive, files, read } = sandbox(t);
  const html = '<html><head><title>Source</title></head><body><h1>Chat</h1><p>内容</p></body></html>';
  const options = ['--date', date, '--snapshot'];
  archive('source.html', html, ...options);
  const md = date + '-chat.md';
  const snapshot = date + '-chat.original.html';
  assert.equal(read(snapshot), html);
  assert.ok(read(md).includes('originalHash: ' + hash(html) + '\n'));
  archive('copy.html', html, ...options);
  assert.deepEqual(files(), [md, snapshot]);
  const changed = html.replace('Source', 'Changed');
  archive('copy.html', changed, ...options);
  assert.equal(read(date + '-chat-2.original.html'), changed);
  assert.ok(read(date + '-chat-2.md').includes('originalHash: ' + hash(changed) + '\n'));
});
