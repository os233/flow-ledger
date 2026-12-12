// node --test tests/archive.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

const shareUrl = 'https://chatgpt.com/share/00000000-0000-4000-8000-000000000001';

function shareSandbox(t) {
  const dir = mkdtempSync(join(root, '.archive-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['lib', 'new-archive.mjs']) {
    cpSync(join(root, 'scripts', name), join(dir, 'scripts', name), { recursive: true });
  }
  const archives = join(dir, 'content', 'archives');
  const marker = join(dir, 'fetch-called');
  writeFileSync(join(dir, 'offline.mjs'), `
    import { writeFileSync } from 'node:fs';
    globalThis.fetch = () => { writeFileSync('fetch-called', '1'); throw new Error('network forbidden'); };
  `);
  const html = `<!doctype html><html><head><title>Synthetic chat</title></head>
    <body><main><div data-message-author-role="user"><div class="whitespace-pre-wrap">What is the answer?</div></div>
    <div data-message-author-role="assistant"><div class="markdown">
    <p>It is 42.</p><pre><code class="language-js">console.log(42);</code></pre>
    </div></div></main></body></html>`;
  writeFileSync(join(dir, 'sample.html'), html);
  writeFileSync(join(dir, 'copy.html'), html);
  writeFileSync(join(dir, 'login.html'), '<html><body><h1>Please log in</h1></body></html>');
  writeFileSync(join(dir, 'empty.md'), '');
  writeFileSync(join(dir, 'saved.md'), '# Markdown sample\n\nSaved locally.\n');
  function invoke(input, args) {
    const result = spawnSync(process.execPath, ['--import', './offline.mjs', 'scripts/new-archive.mjs',
      ...args, '--date', date], { cwd: dir, input, encoding: 'utf8', timeout: 15_000 });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.equal(existsSync(marker), false, '本地归档不应该访问网络');
    return result;
  }
  const files = () => existsSync(archives) ? readdirSync(archives).sort() : [];
  const read = (name) => readFileSync(join(archives, name), 'utf8');
  const run = (...args) => invoke(undefined, args);
  const pipe = (input, ...args) => invoke(input, args);
  return { run, pipe, files, read, archives };
}

test('ChatGPT 分享来源加本地 HTML：正文、代码、来源、草稿；重复不覆盖', (t) => {
  const { run, files, read, archives } = shareSandbox(t);
  const first = run('--url', shareUrl + '?tracking=synthetic#fragment', 'sample.html');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(files().length, 1);
  const [name] = files();
  const draft = read(name);
  assert.match(draft, /^status: draft$/m);
  assert.match(draft, /^provider: "?chatgpt"?$/m);
  assert.match(draft, /^sourceUrl: "?https:\/\/chatgpt\.com\/share\/00000000-0000-4000-8000-000000000001"?$/m);
  assert.match(draft, /What is the answer\?/);
  assert.match(draft, /It is 42\./);
  assert.match(draft, /\x60\x60\x60[^\n]*\nconsole\.log\(42\);\s*\x60\x60\x60/);
  const edited = draft + '\n人工批注\n';
  writeFileSync(join(archives, name), edited);
  const second = run('copy.html', '--url', shareUrl);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /已归档|跳过|重复/);
  assert.deepEqual(files(), [name]);
  assert.equal(read(name), edited);
  const otherUrl = shareUrl.replace(/1$/, '2');
  const other = run('copy.html', '--url', otherUrl);
  assert.equal(other.status, 0, other.stderr);
  assert.equal(files().length, 2, '不同分享来源可以归档相同本地内容');
  assert.equal(read(name), edited);
});

test('ChatGPT 分享来源加本地 Markdown：离线生成草稿', (t) => {
  const { run, files, read } = shareSandbox(t);
  const result = run('saved.md', '--url', shareUrl);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(files().length, 1);
  assert.match(read(files()[0]), /Saved locally\./);
  assert.ok(read(files()[0]).includes(shareUrl));
  assert.match(read(files()[0]), /^status: draft$/m);
});

for (const [label, args] of [
  ['只有链接', ['--url', shareUrl]],
  ['外站链接', ['saved.md', '--url', 'https://example.com/share/sample']],
  ['非分享会话路径', ['saved.md', '--url', 'https://chatgpt.com/c/sample']],
  ['非 HTTPS', ['saved.md', '--url', shareUrl.replace('https:', 'http:')]],
  ['要求公开', ['saved.md', '--url', shareUrl, '--status', 'public']],
  ['要求原始快照', ['sample.html', '--url', shareUrl, '--snapshot']],
  ['无法识别的 HTML', ['login.html', '--url', shareUrl]],
  ['空 Markdown', ['empty.md', '--url', shareUrl]],
]) {
  test('ChatGPT 本地归档拒绝：' + label + '，不写入归档', (t) => {
    const { run, files } = shareSandbox(t);
    const result = run(...args);
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.trim());
    assert.deepEqual(files(), []);
  });
}

test('管道归档：保留中文和代码块，只写草稿；相同输入重导会跳过', (t) => {
  const { pipe, files, read } = shareSandbox(t);
  const input = '# 剪贴板样例\n\n中文对话。\n\n```js\nconsole.log(42);\n```\n';
  const first = pipe(input, '--url', shareUrl + '?tracking=synthetic', '-');
  assert.equal(first.status, 0, first.stderr);
  const [name] = files();
  assert.ok(name);
  const draft = read(name);
  assert.match(draft, /^status: draft$/m);
  assert.ok(draft.includes(input.trim()));
  assert.ok(draft.includes(shareUrl));
  assert.ok(draft.includes('originalHash: ' + hash(input)));
  const second = pipe(input, '--url', shareUrl, '-');
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /跳过/);
  assert.deepEqual(files(), [name]);
  assert.equal(read(name), draft);
});

test('管道归档：空白输入失败且不写入归档', (t) => {
  const { pipe, files } = shareSandbox(t);
  const result = pipe('  \n\t\n', '--url', shareUrl, '-');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /正文为空/);
  assert.deepEqual(files(), []);
});

test('管道归档：超出 5 MiB 的输入失败且不写入归档', (t) => {
  const { pipe, files } = shareSandbox(t);
  const result = pipe(Buffer.alloc(5 * 1024 * 1024 + 1, 97), '--url', shareUrl, '-');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /5 MiB/);
  assert.deepEqual(files(), []);
});

test('管道归档：拒绝非 UTF-8 输入，不静默损坏中文', (t) => {
  const { pipe, files } = shareSandbox(t);
  const result = pipe(Buffer.from([0xff]), '--url', shareUrl, '-');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /UTF-8/);
  assert.deepEqual(files(), []);
});
