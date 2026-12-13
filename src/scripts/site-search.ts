type Match = { url: string; excerpt?: string };
type SectionMatch = Match & { title: string };
type Hit = Match & { meta: { title?: string }; sub_results?: SectionMatch[] };
type Result = { data(): Promise<Hit> };
type Engine = { search(query: string): Promise<{ results: Result[] }> };
const PAGE_SIZE = 5;
let engine: Promise<Engine> | undefined;

function getEngine(url: string): Promise<Engine> {
  // Pagefind 由构建步骤生成，不走 Vite 打包；只有开始输入时才请求。
  engine ??= import(/* @vite-ignore */ url).catch((error) => {
    engine = undefined;
    throw error;
  });
  return engine;
}

function excerptNode(excerpt: string): HTMLParagraphElement {
  const p = document.createElement('p');
  const fragment = document.createElement('template');
  fragment.innerHTML = excerpt;
  // Pagefind 摘要只保留文本与命中高亮，不将解析出的 HTML 节点挂入页面。
  for (const node of fragment.content.childNodes) {
    if (node.nodeName === 'MARK') {
      const mark = document.createElement('mark');
      mark.textContent = node.textContent;
      p.append(mark);
    } else if (node.nodeType === Node.TEXT_NODE) {
      p.append(node.textContent ?? '');
    }
  }
  return p;
}

function linkNode(title: string, href: string, base: string): HTMLAnchorElement | null {
  try {
    const url = new URL(href, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith(base)) return null;
    const a = document.createElement('a');
    a.href = url.pathname + url.search + url.hash;
    a.textContent = title;
    return a;
  } catch {
    return null;
  }
}

function hitNode(hit: Hit, base: string): HTMLLIElement | null {
  const link = linkNode(hit.meta?.title ?? '无标题', hit.url, base);
  if (!link) return null;
  const row = document.createElement('li');
  const title = document.createElement('h2');
  title.append(link);
  row.append(title);
  if (hit.excerpt) row.append(excerptNode(hit.excerpt));
  const sections = document.createElement('ul');
  sections.className = 'search-sections';
  for (const match of hit.sub_results ?? []) {
    const heading = linkNode(match.title, match.url, base);
    if (!heading?.hash) continue;
    const item = document.createElement('li');
    item.append(heading);
    if (match.excerpt) item.append(excerptNode(match.excerpt));
    sections.append(item);
  }
  if (sections.childElementCount) row.append(sections);
  return row;
}

export function bindSearch(): void {
  const form = document.querySelector<HTMLFormElement>('#site-search-form');
  if (!form || form.dataset.bound || !form.dataset.engine || !form.dataset.base) return;
  const url = form.dataset.engine;
  const base = form.dataset.base;
  const input = form.querySelector<HTMLInputElement>('#site-search')!;
  const status = form.querySelector<HTMLElement>('[data-status]')!;
  const list = form.querySelector<HTMLOListElement>('[data-results]')!;
  const more = form.querySelector<HTMLButtonElement>('[data-more]')!;
  const clear = form.querySelector<HTMLButtonElement>('[data-clear]')!;
  form.dataset.bound = 'true';
  input.disabled = false;

  let pending: number | undefined;
  let generation = 0;
  let composing = false;
  let matches: Result[] = [];
  let shown = 0;
  const current = (id: number) => id === generation && form.isConnected;
  const notice = (message: string) => { status.textContent = message; };

  async function append(id: number, restoreFocus = false) {
    const moveFocus = restoreFocus && document.activeElement === more;
    more.disabled = true;
    const hits = await Promise.all(matches.slice(shown, shown + PAGE_SIZE).map((item) => item.data()));
    if (!current(id)) return;
    shown += hits.length;
    const rows = hits.map((hit) => hitNode(hit, base)).filter((row) => row !== null);
    list.append(...rows);
    if (moveFocus) rows[0]?.querySelector('a')?.focus();
    more.hidden = shown >= matches.length;
    more.disabled = false;
  }

  function failed(id: number) {
    if (!current(id)) return;
    notice('搜索暂不可用，请重试或按标签浏览。');
    more.disabled = false;
  }

  async function query(term: string, id: number) {
    try {
      const searcher = await getEngine(url);
      if (!current(id)) return;
      const result = await searcher.search(term);
      if (!current(id)) return;
      matches = result.results;
      await append(id);
      if (!current(id)) return;
      notice(matches.length ? `「${term}」找到 ${matches.length} 条结果` : `没有找到与「${term}」相关的内容`);
    } catch {
      failed(id);
    }
  }

  function schedule(immediate = false) {
    window.clearTimeout(pending);
    const id = ++generation;
    const term = input.value.trim();
    clear.hidden = !input.value;
    list.replaceChildren();
    matches = [];
    shown = 0;
    more.hidden = true;
    more.disabled = false;
    if (!term) {
      notice('输入时即时显示结果');
      return;
    }
    notice(`正在搜索「${term}」…`);
    // 与防抖并行加载，避免等待计时结束后才开始下载。
    void getEngine(url).catch(() => {});
    if (immediate) void query(term, id);
    else pending = window.setTimeout(() => void query(term, id), 180);
  }

  input.addEventListener('compositionstart', () => {
    composing = true;
    window.clearTimeout(pending);
    generation++;
  });
  input.addEventListener('compositionend', () => {
    composing = false;
    schedule();
  });
  input.addEventListener('input', (event) => {
    if (!composing && !(event instanceof InputEvent && event.isComposing)) schedule();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!composing) schedule(true);
  });
  clear.addEventListener('click', () => {
    input.value = '';
    schedule(true);
    input.focus();
  });
  more.addEventListener('click', () => {
    const id = generation;
    void append(id, true).catch(() => failed(id));
  });
  if (new URLSearchParams(location.search).has('focus')) input.focus();
}
