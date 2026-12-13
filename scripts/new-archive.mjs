/**
 * 手工归档脚本（计划书 P2 首批，见 docs/p2-charter.md）。
 *
 * 用法：
 *   npm run archive -- <文件> [选项]
 *   npm run archive -- --url <ChatGPT 分享链接> <本地文件或 ->
 *
 * 输入：AI 分享页手工复制保存的 Markdown 或 HTML 文件（自动识别格式，HTML 自动转 Markdown）。
 *
 * 选项：
 *   --source-url  <url>       分享链接；缺省写入占位符，修正后再公开
 *   --provider    <name>      来源标识；缺省按 sourceUrl 域名推断，仍无法确定用 unknown
 *   --title       "<标题>"    缺省从内容提取（MD 首个标题 / HTML <title>/<h1>）
 *   --slug        <slug>      URL 片段（默认取标题中的 ASCII 词）
 *   --tags        a,b,c       标签（逗号分隔）
 *   --summary     "<摘要>"    摘要（不自动生成，人工维护）
 *   --date        YYYY-MM-DD  归档日期（默认今天）
 *   --captured-at YYYY-MM-DD  抓取日期（默认今天）
 *   --status      draft（默认）| private | public
 *   --snapshot                HTML 输入时保存原始页面快照到 content/archives/
 *   --preview                 归档成功后打开本机开发预览（需先运行 npm run dev）
 *   --preview-port <port>     自定义开发端口，默认 4321
 *
 * 行为约定（docs/p2-charter.md 隐私影响节）：
 *   - 一律默认 status: draft，绝不自动公开；
 *   - originalHash 记录原文 SHA-256 指纹，快照只存 content/archives/（构建产物不含，避免草稿期被静态托管直接访问）；
 *   - 敏感信息扫描（邮箱/API key/手机号/私钥块/JWT 等）只在本机内存运行，结果仅打屏、不落盘。
 */
import { readFile, writeFile, mkdir, readdir, open, stat, lstat, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeBuffer, pickPath, splitFrontmatter, parseSimpleFrontmatter, yamlEscape, slugify, parseTags, normalizeDate, parseArgs } from './lib/content-io.mjs';
import { cleanHtmlBody, toMarkdown } from './lib/html-to-md.mjs';
import { canonicalShareUrl, extractLocalShare } from './lib/chatgpt-share.mjs';
import { inferProvider } from './lib/provider.mjs';
import { previewUrl, openArchivePreview } from './lib/archive-preview.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARCHIVE_DIR = path.join(ROOT, 'content', 'archives');
const MAX_SHARE_BYTES = 5 * 1024 * 1024;

function detectFormat(file, head) {
  if (/\.(md|markdown)$/i.test(file)) return 'markdown';
  if (/\.(html?|htm)$/i.test(file)) return 'html';
  // 无扩展名/.txt 兜底：按内容识别
  if (head.includes('<!doctype html') || head.includes('<html')) return 'html';
  return 'markdown';
}

function htmlTitle(html) {
  // 分享页 <title> 常带「- 平台名」后缀，优先取正文 h1
  const raw =
    html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ??
    html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ??
    '';
  return raw.replace(/<[^>]+>/g, '').trim();
}

function mdTitle(body) {
  const heading = body.match(/^#{1,6}\s+(.+)$/m)?.[1];
  const firstLine = body.split(/\r?\n/).find((l) => l.trim());
  return (heading ?? firstLine ?? '').replace(/^[#>*\s]+/, '').trim();
}

function maskSample(s) {
  const t = s.trim();
  return t.length <= 8 ? '****' : `${t.slice(0, 4)}****${t.slice(-4)}`;
}

/** 高置信敏感信息规则：宁可提示后由人工排除，不追求零误报 */
const SCAN_RULES = [
  { type: '邮箱', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { type: 'API key（OpenAI sk-）', re: /\bsk-[A-Za-z0-9_-]{16,}\b/g },
  { type: 'API key（GitHub）', re: /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}\b|github_pat_[A-Za-z0-9_]{20,}/g },
  { type: 'API key（AWS）', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { type: 'API key（Google）', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { type: 'API key（Slack）', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { type: '私钥块', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { type: 'JWT', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { type: '手机号', re: /(?<!\d)1[3-9]\d{9}(?!\d)/g },
  { type: '疑似密码/令牌赋值', re: /(?:密码|password|passwd|pwd|secret|api[_-]?key|token)\s*[:=＝]\s*\S+/gi },
];

/** 只扫将发布的正文，逐行定位；命中上限防刷屏 */
function scanSensitive(text, limit = 30) {
  const hits = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (hits.length >= limit) return;
    for (const { type, re } of SCAN_RULES) {
      re.lastIndex = 0;
      for (const m of line.matchAll(re)) {
        hits.push({ line: i + 1, type, sample: maskSample(m[0]) });
        if (hits.length >= limit) break;
      }
    }
  });
  return hits;
}

// 只读开头两条分隔线之间的元数据；正文里的 originalHash 示例不参与去重。
async function readArchiveHeader(file) {
  const handle = await open(file, 'r');
  try {
    let inHeader = false;
    const lines = [];
    for await (const line of handle.readLines()) {
      if (!inHeader) {
        if (line.replace(/^\uFEFF/, '') !== '---') return;
        inHeader = true;
      } else if (line === '---') {
        return parseSimpleFrontmatter(lines.join('\n')).data;
      } else {
        lines.push(line);
      }
    }
  } finally {
    await handle.close();
  }
}

async function findArchive(originalHash, shareUrl) {
  const entries = await readdir(ARCHIVE_DIR, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const file = path.join(entry.parentPath, entry.name);
    const header = await readArchiveHeader(file);
    if (header?.originalhash === originalHash && (!shareUrl || header.sourceurl === shareUrl)) {
      return { file, relative: path.relative(ROOT, file), header };
    }
  }
}

async function readShareStdin() {
  if (process.stdin.isTTY) {
    throw new Error('请通过管道或重定向传入 Markdown，或直接指定本地文件');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_SHARE_BYTES) throw new Error('标准输入不能超过 5 MiB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function showPreview(file, status, originalHash, previewPort, customSlug) {
  if (status === 'private') {
    console.log('私密归档不生成预览。');
    return;
  }
  if (path.dirname(file) !== ARCHIVE_DIR || customSlug) {
    console.log('此归档没有可自动打开的标准地址，请在本地归档列表中查看。');
    return;
  }
  let url;
  try {
    url = previewUrl(path.basename(file, '.md'), previewPort, process.env.BASE_PATH);
  } catch (error) {
    console.log(`归档已保存，未打开预览：${error.message}`);
    return;
  }
  console.log(`本地预览：${url}`);
  const result = await openArchivePreview(url, originalHash);
  if (result === 'opened') console.log('已请求默认浏览器打开预览。');
  else if (result === 'unavailable') console.log('未能启动默认浏览器，可手动复制上面的链接。');
  else console.log('未找到本机对应的开发预览；请先运行 npm run dev，再打开上面的链接。');
}

async function main() {
  const args = process.argv.slice(2);
  const preview = args.includes('--preview');
  const opts = parseArgs(args.filter((arg) => arg !== '--preview'));
  if (Object.hasOwn(opts, 'preview') || (Object.hasOwn(opts, 'preview-port') && !preview)) {
    throw new Error('--preview 是无值开关；--preview-port 仅与 --preview 一起使用');
  }
  if (preview) previewUrl('check', opts['preview-port'], process.env.BASE_PATH);
  const offlineShare = Object.hasOwn(opts, 'url');
  const fromStdin = offlineShare && opts._[0] === '-';
  let shareUrl;
  if (offlineShare) {
    shareUrl = canonicalShareUrl(opts.url);
    if (opts._.length !== 1 || (!fromStdin && !/\.(md|markdown|html?)$/i.test(opts._[0]))) {
      throw new Error('--url 需要一个本地 Markdown/HTML 文件，或使用 - 读取管道 Markdown；不会联网');
    }
    if ((Object.hasOwn(opts, 'status') && opts.status !== 'draft') ||
        ['snapshot', 'provider', 'source-url'].some((key) => Object.hasOwn(opts, key))) {
      throw new Error('--url 只生成草稿，不支持 --snapshot、--provider 或 --source-url');
    }
    if (Object.hasOwn(opts, 'slug') && (typeof opts.slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(opts.slug))) {
      throw new Error('--slug 仅允许小写英文、数字与单个连字符分段');
    }
  }
  if (!opts._.length || opts._[0] === true) {
    console.error('用法: npm run archive -- <Markdown/HTML 文件> [--source-url <url>] [--provider claude] [--title "标题"] [--tags a,b] [--snapshot] [--preview]');
    console.error('离线分享归档: npm run archive -- --url <官方 ChatGPT 分享链接> <本地 Markdown/HTML 文件或 ->');
    process.exit(1);
  }
  const input = fromStdin ? 'clipboard.md' : path.resolve(opts._[0]);
  let buf;
  try {
    if (fromStdin) {
      buf = await readShareStdin();
    } else if (offlineShare) {
      const checkLocalFile = (info) => {
        if (!info.isFile() || info.size > MAX_SHARE_BYTES) throw new Error('仅接受不超过 5 MiB 的普通本地文件');
      };
      checkLocalFile(await stat(input));
      const file = await open(input, 'r');
      try {
        checkLocalFile(await file.stat());
        const bytes = Buffer.alloc(MAX_SHARE_BYTES + 1);
        let n = 0;
        while (n < bytes.length) {
          const { bytesRead } = await file.read(bytes, n, bytes.length - n);
          if (!bytesRead) break;
          n += bytesRead;
        }
        if (n > MAX_SHARE_BYTES) throw new Error('仅接受不超过 5 MiB 的普通本地文件');
        buf = bytes.subarray(0, n);
      } finally {
        await file.close();
      }
    } else {
      buf = await readFile(input);
    }
  } catch (err) {
    if (fromStdin) throw new Error('无法读取标准输入：' + (err.code || err.message));
    if (offlineShare) throw new Error(`无法读取本地分享文件：${err.code || err.message}`);
    console.error(`失败: 无法读取输入文件 ${input}`);
    process.exit(1);
  }
  let decoded;
  if (fromStdin) {
    try {
      decoded = { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'UTF-8（标准输入）' };
    } catch {
      throw new Error('标准输入必须是 UTF-8 文本，请检查终端的管道编码或改用本地文件');
    }
  } else {
    decoded = decodeBuffer(buf);
  }
  const { text, encoding } = decoded;
  const notes = [`源编码: ${encoding}`];

  const format = detectFormat(input, text.slice(0, 2048).toLowerCase());
  let bodyMd;
  let fmTitle;
  let fmTags = [];
  let fmSummary = '';
  if (offlineShare && format === 'html') {
    ({ body: bodyMd, title: fmTitle } = extractLocalShare(text));
    notes.push('已离线提取本地 HTML 中可识别的对话文字，不保留网页快照');
  } else if (format === 'html') {
    bodyMd = toMarkdown(cleanHtmlBody(text));
    fmTitle = htmlTitle(text);
    notes.push('HTML 输入已转 Markdown；快照可用 --snapshot 保存');
  } else {
    const split = splitFrontmatter(text);
    if (split.frontmatter !== null) {
      const parsed = parseSimpleFrontmatter(split.frontmatter);
      if (parsed.broken) {
        notes.push('输入自带 frontmatter 结构异常，已整体按正文处理');
        bodyMd = text.trim();
      } else {
        bodyMd = split.body.trim();
        fmTitle = parsed.data.title;
        fmTags = parseTags(parsed.data.tags);
        fmSummary = parsed.data.summary ?? '';
      }
    } else {
      bodyMd = text.trim();
    }
  }
  if (!bodyMd) {
    console.error('失败: 转换后正文为空，请检查输入内容');
    process.exit(1);
  }

  // 来源：sourceUrl 是 schema 必填项
  let sourceUrl = shareUrl ?? (typeof opts['source-url'] === 'string' ? opts['source-url'] : '');
  let provider = offlineShare ? 'chatgpt' : typeof opts.provider === 'string' ? opts.provider : '';
  if (sourceUrl) {
    if (!/^https?:\/\//i.test(sourceUrl)) {
      console.error(`失败: --source-url 必须是完整 URL（含 http(s)://），收到 "${sourceUrl}"`);
      process.exit(1);
    }
  } else {
    sourceUrl = 'https://example.com/share/xxx';
    notes.push('sourceUrl 已用占位符，修正后再公开');
  }
  if (!provider) provider = inferProvider(sourceUrl) ?? '';
  if (!provider) {
    provider = 'unknown';
    notes.push('provider 未能确定，发布前请改为实际来源');
  }

  const title = (typeof opts.title === 'string' && opts.title) || fmTitle || mdTitle(bodyMd) || path.basename(input).replace(/\.[^.]+$/, '');
  const status = opts.status ?? 'draft';
  if (!['draft', 'private', 'public'].includes(status)) {
    console.error(`非法 status "${status}"，可选 draft | private | public`);
    process.exit(1);
  }
  const tzNote = [];
  // parseArgs 对「开关漏值」会给出布尔 true，必须挡在 new Date() 之外，否则得到 1970-01-01
  const date = normalizeDate(typeof opts.date === 'string' ? opts.date : undefined, tzNote, '--date');
  const capturedAt = normalizeDate(typeof opts['captured-at'] === 'string' ? opts['captured-at'] : undefined, tzNote, '--captured-at');
  notes.push(...tzNote);
  const tags = typeof opts.tags === 'string' ? parseTags(opts.tags) : fmTags;
  const summary = (typeof opts.summary === 'string' ? opts.summary : '') || fmSummary;
  const originalHash = `sha256:${createHash('sha256').update(buf).digest('hex')}`;

  const slugBase = (typeof opts.slug === 'string' && opts.slug) || slugify(title) || 'archive';
  await mkdir(ARCHIVE_DIR, { recursive: true });
  const existing = await findArchive(originalHash, shareUrl);
  if (existing) {
    console.log(`✓ 已归档 ${existing.relative}，跳过重复输入；原有内容、状态和快照不变`);
    if (preview) await showPreview(existing.file, existing.header.status, originalHash, opts['preview-port'], existing.header.slug);
    return;
  }
  const reserved = new Set();
  let target, snapshotName, snapshotPath;
  for (;;) {
    target = await pickPath(ARCHIVE_DIR, `${date}-${slugBase}`, '.md', reserved);
    snapshotName = target.name.replace(/\.md$/, '.original.html');
    snapshotPath = path.join(ARCHIVE_DIR, snapshotName);
    try { await lstat(snapshotPath); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      break;
    }
  }
  const { name, full } = target;

  const fm = [
    '---',
    `title: "${yamlEscape(title)}"`,
    `date: ${date}`,
    `tags: [${tags.map((t) => `"${yamlEscape(t)}"`).join(', ')}]`,
    `status: ${status}`,
    `summary: "${yamlEscape(summary)}"`,
    `sourceUrl: "${yamlEscape(sourceUrl)}"`,
    `provider: "${yamlEscape(provider)}"`,
    `capturedAt: ${capturedAt}`,
    'format: markdown',
    `originalHash: ${originalHash}`,
    '---',
    '',
    bodyMd,
    '',
  ].join('\n');
  await writeFile(full, fm, { flag: 'wx' });

  // 快照：只存 content/archives/，构建产物不包含（docs/p2-charter.md 隐私影响节）
  if (opts.snapshot) {
    if (format === 'html') {
      let file;
      try {
        file = await open(snapshotPath, 'wx');
        await file.writeFile(buf);
        await file.close();
      } catch (error) {
        if (file) {
          await file.close().catch(() => {});
          await rm(snapshotPath, { force: true });
        }
        await rm(full, { force: true });
        throw error;
      }
      notes.push(`原始快照: content/archives/${snapshotName}`);
    } else {
      notes.push('--snapshot 仅对 HTML 输入有意义：Markdown 正文即原文');
    }
  }

  const hits = scanSensitive(bodyMd);

  console.log(`✓ 已创建 content/archives/${name}`);
  console.log(`  title: ${title}`);
  console.log(`  provider: ${provider} | sourceUrl: ${sourceUrl}`);
  console.log(`  date: ${date} | capturedAt: ${capturedAt} | originalHash: ${originalHash.slice(0, 19)}…`);
  for (const n of notes) console.log(`  备注: ${n}`);
  if (hits.length) {
    console.log(`⚠ 敏感信息扫描：${hits.length} 处待人工确认（仅提示，不阻塞）`);
    for (const h of hits) console.log(`   - 第 ${h.line} 行 [${h.type}] ${h.sample}`);
  } else {
    console.log('✓ 敏感信息扫描：未命中已知模式（仍请人工通读）');
  }
  if (status === 'public') {
    console.log('⚠ status 为 public：合并到 main 后立即公开，请先完成上方核对');
  }
  console.log('后续: npm run dev 预览草稿 → 核对扫描清单与 sourceUrl/provider → 确认后把 status 改为 public');
  if (preview) await showPreview(full, status, originalHash, opts['preview-port']);
}

main().catch((err) => {
  console.error(`失败: ${err.message}`);
  process.exit(1);
});
