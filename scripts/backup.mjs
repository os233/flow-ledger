/** Versioned local content backup. Existing portable ZIP export is independent. */
import { createHash } from 'node:crypto';
import { createReadStream, constants } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isMap, parseDocument } from 'yaml';
import { readDecoded, splitFrontmatter } from './lib/content-io.mjs';

const ROOT = await realpath(fileURLToPath(new URL('..', import.meta.url)));
const TYPES = ['notes', 'archives', 'projects', 'posts', 'pages'];
const FORMAT = 'flow-ledger-backup';
const MANIFEST = 'manifest.json';
const SNAPSHOT = '.original.html';
const MD = /\.(md|mdx)$/i;
const PORTABLE = /[\\:*?"<>|\x00-\x1f]/u;
const RESERVED = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu;

function validParts(relative) {
  if (typeof relative !== 'string') throw new Error('清单路径不是文本');
  const parts = relative.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..' || PORTABLE.test(p) || RESERVED.test(p) || /[. ]$/.test(p))) {
    throw new Error('存在不支持的路径或文件名');
  }
  return parts;
}

function validateEntry(relative) {
  const p = validParts(relative);
  const content = p[0] === 'content' && TYPES.includes(p[1]) && p.length >= 3 &&
    (MD.test(p.at(-1)) || (p[1] === 'archives' && p.at(-1).endsWith(SNAPSHOT)));
  const media = p[0] === 'public' && p[1] === 'media' && p.length >= 3;
  if (!content && !media) throw new Error('清单条目不属于内容或公开附件目录');
}

function checkNames(entries) {
  const exact = new Set(), kinds = new Map();
  for (const { path: entry } of entries) {
    const parts = entry.split('/');
    if (exact.has(entry)) throw new Error('清单有重复文件');
    exact.add(entry);
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join('/');
      const key = prefix.normalize('NFC').toLowerCase();
      const kind = i === parts.length ? 'file' : 'dir';
      const seen = kinds.get(key);
      if (seen && (seen.prefix !== prefix || seen.kind !== kind)) throw new Error('文件名存在大小写或层级冲突');
      kinds.set(key, { prefix, kind });
    }
  }
}

async function statIfExists(file) {
  try { return await lstat(file); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// Each existing path component must be a real directory or regular file.
async function inspect(base, relative, leaf = 'file') {
  const parts = validParts(relative);
  let target = base;
  for (const [index, part] of parts.entries()) {
    target = path.join(target, part);
    const info = await statIfExists(target);
    if (!info) return null;
    if (index < parts.length - 1 || leaf === 'dir' ? !info.isDirectory() : !info.isFile()) {
      throw new Error(`路径冲突（非普通文件或目录）：${relative}`);
    }
  }
  return target;
}

async function walk(base, relative) {
  const dir = await inspect(base, relative, 'dir');
  if (!dir) return [];
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const sub = `${relative}/${e.name}`;
    validParts(sub);
    if (e.isDirectory()) out.push(...await walk(base, sub));
    else if (e.isFile()) out.push(sub);
    else throw new Error(`不备份符号链接或特殊文件：${sub}`);
  }
  return out;
}

async function visibility(relative, type, base = ROOT) {
  const { text } = await readDecoded(path.join(base, relative));
  const { frontmatter } = splitFrontmatter(text);
  let status, originalHash;
  if (frontmatter === null && /^---(?:\r?\n|$)/.test(text)) throw new Error(`无法读取内容属性：${relative}`);
  if (frontmatter !== null && frontmatter.trim()) {
    const doc = parseDocument(frontmatter, { version: '1.2', merge: false });
    if (doc.errors.length || !isMap(doc.contents)) throw new Error(`无法读取内容属性：${relative}`);
    status = doc.get('status');
    const hash = doc.get('originalHash');
    if (typeof hash === 'string' && /^sha256:[a-f0-9]{64}$/.test(hash)) originalHash = hash.slice(7);
  }
  if (status !== undefined && !['public', 'draft', 'private'].includes(status)) {
    throw new Error(`无法识别内容状态：${relative}`);
  }
  return { status: status ?? (type === 'pages' ? 'public' : 'draft'), originalHash };
}

async function collect(options) {
  const files = [], metadata = new Map(), snapshotDigests = new Map();
  const included = (status) => status === 'public' || (status === 'draft' && options['with-drafts']) ||
    (status === 'private' && options['with-private']);
  let excluded = 0;
  for (const type of TYPES) {
    const candidates = await walk(ROOT, `content/${type}`);
    const owners = new Map();
    for (const relative of candidates.filter((p) => MD.test(p))) {
      const info = await visibility(relative, type);
      if (type === 'archives' && info.originalHash) {
        const statuses = owners.get(info.originalHash) ?? new Set();
        statuses.add(info.status);
        owners.set(info.originalHash, statuses);
      }
      if (included(info.status)) {
        files.push(relative);
        metadata.set(relative, info);
      } else excluded++;
    }
    if (type !== 'archives') continue;
    let unverified = 0;
    for (const relative of candidates.filter((p) => p.endsWith(SNAPSHOT))) {
      // Legacy filenames can point at the wrong Markdown after slug collisions.
      const src = await inspect(ROOT, relative);
      if (!src) throw new Error(`备份期间源文件消失：${relative}`);
      const digest = await fingerprint(src);
      const statuses = owners.get(digest.sha256);
      if (!statuses) {
        unverified++;
        continue;
      }
      if ([...statuses].every(included)) {
        files.push(relative);
        snapshotDigests.set(relative, digest);
      }
    }
    if (unverified) console.warn(`未打包 ${unverified} 个无法核对归属的 HTML 快照；请另行保管。`);
  }
  files.push(...await walk(ROOT, 'public/media'));
  for (const relative of files) validateEntry(relative);
  checkNames(files.map((relative) => ({ path: relative })));
  return { files: files.sort(), excluded, metadata, snapshotDigests };
}

async function fingerprint(file) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
    size += chunk.length;
  }
  return { size, sha256: hash.digest('hex') };
}

function same(a, b) {
  return a.size === b.size && a.sha256 === b.sha256;
}

async function createBackup(options) {
  const requested = path.resolve(options.out);
  const parent = await realpath(path.dirname(requested));
  const output = path.join(parent, path.basename(requested));
  const offset = path.relative(ROOT, output);
  if (!offset || (offset !== '..' && !offset.startsWith(`..${path.sep}`) && !path.isAbsolute(offset))) {
    throw new Error('请把备份目录放在当前仓库之外');
  }
  const { files, excluded, metadata, snapshotDigests } = await collect(options);
  await mkdir(output, { mode: 0o700 }); // Must be new; never replace a previous backup.
  try {
    const rows = [];
    for (const relative of files) {
      const src = await inspect(ROOT, relative);
      if (!src) throw new Error(`备份期间源文件消失：${relative}`);
      const dest = path.join(output, 'files', relative);
      await mkdir(path.dirname(dest), { recursive: true });
      await copyFile(src, dest, constants.COPYFILE_EXCL);
      if (metadata.has(relative)) {
        const before = metadata.get(relative);
        const after = await visibility(relative, relative.split('/')[1], path.join(output, 'files'));
        if (before.status !== after.status || before.originalHash !== after.originalHash) {
          throw new Error(`备份期间内容属性变化：${relative}`);
        }
      }
      const digest = await fingerprint(dest);
      if (snapshotDigests.has(relative) && !same(digest, snapshotDigests.get(relative))) {
        throw new Error(`备份期间快照变化：${relative}`);
      }
      if (!same(digest, await fingerprint(src))) throw new Error(`备份期间源文件变化：${relative}`);
      rows.push({ path: relative, ...digest });
    }
    const manifest = { format: FORMAT, version: 1, createdAt: new Date().toISOString(), files: rows };
    await writeFile(path.join(output, MANIFEST), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(`备份完成：${rows.length} 个文件，按可见性排除 ${excluded} 篇内容。备份未加密。`);
  } catch (error) {
    await rm(output, { recursive: true, force: true });
    throw error;
  }
}

async function readManifest(folder) {
  const file = await inspect(folder, MANIFEST);
  if (!file) throw new Error('没有备份清单');
  const result = JSON.parse(await readFile(file, 'utf8'));
  if (result?.format !== FORMAT || result.version !== 1 || !Array.isArray(result.files)) {
    throw new Error('不支持的备份格式或版本');
  }
  for (const e of result.files) {
    if (!e || !Number.isSafeInteger(e.size) || e.size < 0 || typeof e.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(e.sha256)) {
      throw new Error('备份清单包含无效的文件校验信息');
    }
    validateEntry(e.path);
  }
  checkNames(result.files);
  return result.files;
}

async function ensureParents(relative, created) {
  let dir = ROOT;
  for (const segment of validParts(relative).slice(0, -1)) {
    dir = path.join(dir, segment);
    try {
      await mkdir(dir);
      created.push(dir);
    } catch (error) {
      if (error.code !== 'EEXIST' || !(await lstat(dir)).isDirectory()) throw error;
    }
  }
}

async function restoreBackup(options) {
  const folder = await realpath(options.from);
  const entries = await readManifest(folder);
  const jobs = [], conflicts = [];
  let identical = 0;
  for (const entry of entries) {
    const src = await inspect(folder, `files/${entry.path}`);
    if (!src || !same(entry, await fingerprint(src))) throw new Error(`备份文件缺失或校验失败：${entry.path}`);
    let dest;
    try { dest = await inspect(ROOT, entry.path); } catch (error) {
      if (!error.message.startsWith('路径冲突')) throw error;
      conflicts.push(entry.path);
      continue;
    }
    if (!dest) jobs.push({ entry, src });
    else if (same(entry, await fingerprint(dest))) identical++;
    else conflicts.push(entry.path);
  }
  console.log(`恢复检查：将新增 ${jobs.length} 个，跳过相同文件 ${identical} 个，冲突 ${conflicts.length} 个。`);
  if (conflicts.length) throw new Error(`不写入任何文件。冲突：\n${conflicts.join('\n')}`);
  if (options['dry-run']) return;

  const created = [], dirs = [];
  try {
    for (const { entry, src } of jobs) {
      await ensureParents(entry.path, dirs);
      const dest = path.join(ROOT, entry.path);
      await copyFile(src, dest, constants.COPYFILE_EXCL);
      created.push(dest);
      if (!same(entry, await fingerprint(dest))) throw new Error(`恢复时文件校验失败：${entry.path}`);
    }
  } catch (error) {
    for (const file of created.reverse()) await rm(file, { force: true });
    for (const dir of dirs.reverse()) await rmdir(dir).catch(() => {});
    throw error;
  }
  console.log('恢复完成。没有覆盖已有文件。');
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (command !== 'backup' && command !== 'restore') throw new Error('请运行 npm run backup 或 npm run restore');
  const backup = command === 'backup';
  const { values } = parseArgs({
    args,
    options: backup
      ? { out: { type: 'string' }, 'with-drafts': { type: 'boolean' }, 'with-private': { type: 'boolean' } }
      : { from: { type: 'string' }, 'dry-run': { type: 'boolean' } },
  });
  if (!(backup ? values.out : values.from)) {
    throw new Error(backup
      ? '用法：npm run backup -- --out <新目录> [--with-drafts] [--with-private]'
      : '用法：npm run restore -- --from <备份目录> [--dry-run]');
  }
  if (backup) await createBackup(values);
  else await restoreBackup(values);
} catch (error) {
  console.error(`失败：${error.message}`);
  process.exitCode = 1;
}
