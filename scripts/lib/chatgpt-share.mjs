import domino from '@mixmark-io/domino';
import { createTurndown } from './html-to-md.mjs';

export function canonicalShareUrl(value) {
  // 匹配原始字符串，防止 URL 解析器先接受凭据、转义路径和路径穿越归一化。
  const m = typeof value === 'string' && value.match(/^https:\/\/chatgpt\.com\/share\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:[?#][^\s]*)?$/i);
  if (!m || m[0] !== value) {
    throw new Error('--url 必须是 https://chatgpt.com/share/<UUID> 官方分享链接');
  }
  return 'https://chatgpt.com/share/' + m[1].toLowerCase();
}

export function extractLocalShare(html) {
  // Domino 只解析字符串，不执行脚本、不加载页面资源。
  const document = domino.createDocument(html);
  const turns = [...document.querySelectorAll('[data-message-author-role]')];
  const converter = createTurndown();
  if (!turns.length) throw unknown();
  const messages = turns.map((turn) => {
    const role = turn.getAttribute('data-message-author-role');
    if (!['user', 'assistant'].includes(role) || turn.parentElement?.closest('[data-message-author-role]')) throw unknown();
    const body = turn.querySelector(role === 'user' ? '.whitespace-pre-wrap' : '.markdown');
    if (!body) throw unknown();
    const content = body.cloneNode(true);
    for (const node of content.querySelectorAll('script,style,template,noscript,button,svg,iframe,form,[hidden],[aria-hidden="true"]')) {
      node.parentNode.removeChild(node);
    }
    // 只保留显式可见的文字，不转存附件、追踪 URL 或下载链接。
    for (const node of content.querySelectorAll('a,img')) {
      const value = node.tagName === 'IMG' ? node.getAttribute('alt') || '' : node.textContent;
      node.parentNode.replaceChild(document.createTextNode(value), node);
    }
    const markdown = converter.turndown(content).trim();
    if (!markdown) throw unknown();
    return `## ${role === 'user' ? '用户' : 'ChatGPT'}\n\n${markdown}`;
  });
  return { body: messages.join('\n\n'), title: document.title?.trim() || 'ChatGPT 分享归档' };
}

function unknown() {
  return new Error('未识别完整的本地 ChatGPT 对话正文；请在分享页手工复制正文，保存为 Markdown 后重试');
}
