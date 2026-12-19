/**
 * 刷新 GitHub 项目卡片数据（《流水账开发计划书》P0）。
 *
 * 读取 content/projects/*.md 中的 `repo: owner/name` 字段，
 * 调用 GitHub REST API 拉取简介 / Stars / Forks / 语言 / 其他仓库的最近推送日期，
 * 写入 src/data/github-cache.json 供构建期静态引用。
 *
 * - 部分请求失败保留旧记录；全部失败或致命错误返回非零，静态构建独立读取缓存；
 * - 可选环境变量 GITHUB_TOKEN：仅用于提高匿名限额（Actions 中用 github.token）；
 * - 每日由 .github/workflows/refresh-github-data.yml 定时执行并提交。
 */
import { randomUUID } from 'node:crypto';
import { open, readFile, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECTS_DIR = path.join(ROOT, 'content', 'projects');
const CACHE_FILE = path.join(ROOT, 'src', 'data', 'github-cache.json');
const WRITER_REPO = (process.env.GITHUB_REPOSITORY || 'os233/flow-ledger').toLowerCase();

/** 从 Markdown 原文提取 repo 字段（仅需要一行 YAML，避免引入解析依赖） */
function extractRepos(md) {
  const repos = [];
  const re = /^repo:\s*["']?([\w.-]+\/[\w.-]+)["']?\s*$/gm;
  let m;
  while ((m = re.exec(md)) !== null) repos.push(m[1]);
  return repos;
}

async function collectRepos() {
  const files = (await readdir(PROJECTS_DIR)).filter((f) => f.endsWith('.md'));
  const repos = new Set();
  for (const file of files) {
    const md = await readFile(path.join(PROJECTS_DIR, file), 'utf8');
    for (const repo of extractRepos(md)) repos.add(repo);
  }
  return [...repos];
}

async function fetchRepo(repo, token) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'flow-ledger-site',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`https://api.github.com/repos/${repo}`, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!Number.isInteger(data?.stargazers_count) || !Number.isInteger(data?.forks_count)
      || typeof data?.html_url !== 'string') {
    throw new Error('GitHub API 响应缺少项目元数据');
  }
  return {
    description: data.description ?? undefined,
    stars: data.stargazers_count,
    forks: data.forks_count,
    language: data.language ?? undefined,
    // 本仓库的机器人缓存提交也会改变 pushed_at；不能让它触发下一轮写入。
    ...(repo.toLowerCase() === WRITER_REPO ? {} : { pushedAt: data.pushed_at }),
    htmlUrl: data.html_url,
  };
}

async function readCache() {
  let raw;
  try {
    raw = await readFile(CACHE_FILE, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return { repos: {}, corrupt: false };
  }

  try {
    const cache = JSON.parse(raw);
    if (typeof cache?.repos !== 'object' || !cache.repos || Array.isArray(cache.repos)) {
      throw new SyntaxError('缺少 repos 对象');
    }
    return { repos: cache.repos, corrupt: false };
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    console.warn(`[fetch-github-data] 警告：缓存损坏（${err.message}），请求成功后从空缓存重建`);
    return { repos: {}, corrupt: true };
  }
}

async function replaceCache(cache) {
  // 先完整写入同目录临时文件，再替换，避免失败时截断有效缓存。
  const temporary = `${CACHE_FILE}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx');
  try {
    try {
      await handle.writeFile(`${JSON.stringify(cache, null, 2)}\n`, 'utf8');
    } finally {
      await handle.close();
    }
    await rename(temporary, CACHE_FILE);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function main() {
  const token = process.env.GITHUB_TOKEN || '';
  const repos = await collectRepos();
  const previous = await readCache();

  // 以本轮 repos 为白名单：保留失败项旧值，不保留已删除的项目。
  const next = {};
  let failed = 0;
  for (const repo of repos) {
    let fetched;
    try {
      fetched = await fetchRepo(repo, token);
    } catch (err) {
      failed++;
      const kept = previous.repos[repo];
      if (kept) next[repo] = kept;
      console.warn(`  ✗ ${repo}（${err.message}，${kept ? '保留旧缓存' : '无缓存可用'}）`);
      continue;
    }
    next[repo] = fetched;
    console.log(`  ✓ ${repo}`);
  }

  console.log(`[fetch-github-data] ${new Date().toISOString()} 检查 ${repos.length} 个仓库，成功 ${repos.length - failed}，失败 ${failed}`);
  if (repos.length > 0 && failed === repos.length) {
    throw new Error('全部请求失败，未改写缓存');
  }

  // 转为 JSON 值后对比，忽略键顺序及 JSON 序列化会省略的 undefined。
  // 内容不变则保留原始字节及 fetchedAt，不制造提交或部署。
  if (!previous.corrupt && isDeepStrictEqual(JSON.parse(JSON.stringify(next)), previous.repos)) {
    console.log('[fetch-github-data] 数据与上次缓存一致，不更新文件');
    return;
  }

  await replaceCache({ fetchedAt: new Date().toISOString(), repos: next });
  console.log(`[fetch-github-data] 写入 ${path.relative(ROOT, CACHE_FILE)}`);
}

main().catch((err) => {
  console.error(`[fetch-github-data] 刷新失败（静态构建独立读取缓存）: ${err.stack ?? err}`);
  process.exitCode = 1;
});
