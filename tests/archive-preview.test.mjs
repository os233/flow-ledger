import test from 'node:test';
import assert from 'node:assert/strict';
import { browserCommand, openArchivePreview, previewUrl } from '../scripts/lib/archive-preview.mjs';

const HASH = 'sha256:' + 'a'.repeat(64);
const URL = 'http://127.0.0.1:4321/flow-ledger/archives/my-draft/';
const matching = () => new Response(`<span data-flow-ledger-archive-preview="${HASH}"></span>`, {
  headers: { 'content-type': 'text/html; charset=utf-8' },
});
const delay = async () => {};

test('开发预览拼接子目录、端口和归档 ID；拒绝无效参数', () => {
  assert.equal(previewUrl('my-draft'), URL);
  assert.equal(previewUrl('my-draft', '4400', '/'), 'http://127.0.0.1:4400/archives/my-draft/');
  assert.throws(() => previewUrl('my-draft', '123456'), /端口/);
  assert.throws(() => previewUrl('my-draft', '4321', '//external.example'), /BASE_PATH/);
  assert.throws(() => previewUrl('../private'), /标准地址/);
});

test('确认开发页对应原始归档后，按平台打开浏览器且不经过 shell', async () => {
  const commands = [];
  const result = await openArchivePreview(URL, HASH, {
    platform: 'win32',
    request: async (url, opts) => {
      assert.equal(url, URL);
      assert.equal(opts.redirect, 'error');
      return matching();
    },
    open: async (...args) => commands.push(args),
  });
  assert.equal(result, 'opened');
  assert.deepEqual(commands[0].slice(0, 2), ['rundll32.exe', ['url.dll,FileProtocolHandler', URL]]);
  assert.deepEqual(browserCommand(URL, 'darwin'), ['open', [URL]]);
  assert.deepEqual(browserCommand(URL, 'linux'), ['xdg-open', [URL]]);
});

test('未启动、错误页面、正式站页面和外部 URL 不触发浏览器', async () => {
  const open = async () => assert.fail('must not open');
  const result = await openArchivePreview(URL, HASH, {
    delay, open,
    request: async () => new Response('<html>Same slug, wrong site</html>', { headers: { 'content-type': 'text/html' } }),
  });
  assert.equal(result, 'not-ready');
  assert.equal(await openArchivePreview(URL, HASH, {
    delay, open, request: async () => { throw new Error('offline'); },
  }), 'not-ready');
  assert.equal(await openArchivePreview('https://example.com/', HASH, {
    open, request: async () => assert.fail('must not request'),
  }), 'not-ready');
});

test('监视器延迟可以重试，启动浏览器失败时保留手动链接', async () => {
  let polls = 0, opens = 0;
  const result = await openArchivePreview(URL, HASH, {
    delay, platform: 'linux',
    request: async () => ++polls === 1 ? new Response('', { status: 404 }) : matching(),
    open: async () => { opens++; throw new Error('no default browser'); },
  });
  assert.equal(result, 'unavailable');
  assert.equal(polls, 2);
  assert.equal(opens, 1);
});
