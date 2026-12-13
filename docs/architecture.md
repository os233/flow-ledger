# 架构说明

本文描述流水账已实现阶段（P0 可发布基础站、P1 写作导入导出、P2 首批手工归档流）的技术架构，供后续阶段（P2 Worker 在线解析、P3 主题市场）扩展时对照。

## 总体结构

```
flow-ledger/
  .github/workflows/        # ci.yml（检查）、deploy.yml（Pages 部署）、refresh-github-data.yml（每日数据刷新）
  content/                  # 唯一内容源：notes / archives / projects / posts / pages
  docs/                     # 架构与内容规范
  public/                   # 静态资源：media/、favicon.svg、og-default.png
  scripts/                  # 内容工具链（new-post / new-archive / import / export / backup / restore）
    fetch-github-data.mjs   # 拉取项目卡片数据 → src/data/github-cache.json
    check-links.mjs         # 构建产物内部链接检查
    check-visibility.mjs    # 私密/草稿内容不进产物（含 Pagefind 索引碎片）的机器校验
  src/
    content.config.ts       # 内容集合定义 + Zod schema
    data/github-cache.json  # GitHub 项目数据构建期缓存（提交进仓库）
    layouts/                # BaseLayout（站点骨架）、ArticleLayout（详情页）
    components/             # Header / MobileDrawer / ThemeToggle / FeedCard / ProjectCard / Toc / Footer / EmptyState / Pagination / CodeCopy
    lib/                    # site.ts（URL/格式化/导航激活）、content.ts（可见性/聚合）
    pages/                  # 路由：四类内容分页列表（[...page]，每页 20）+详情、tags（标签页同样分页）、about、404、rss.xml、robots.txt
    styles/global.css       # 设计令牌（CSS 变量）+ Tailwind
```

## 技术选型（对应计划书第 3 节）

| 层级 | 实现 |
| --- | --- |
| 站点生成 | Astro 7 + TypeScript（strict）；客户端导航用 astro:transitions（ClientRouter），交互脚本以 document 事件委托 + window 标记注册 / `astro:after-swap` 重放保证换页后可用 |
| 内容 | Markdown / MDX + YAML Frontmatter，Astro Content Collections + Zod 校验 |
| 样式 | Tailwind CSS 4 + CSS 变量设计令牌 |
| 搜索 | Pagefind（P1 已接入：build 后建索引，CJK extended 构建，主题令牌见 `global.css`；UI 文案汉化，搜索页/404 整页排除出索引，全站 `/` 或 Ctrl+K 快捷键唤起） |
| 部署 | GitHub Actions → GitHub Pages（项目站点 `/flow-ledger/`） |
| GitHub 数据 | REST API + 构建期缓存（`github-cache.json`，Actions 每日刷新并提交） |

## 关键设计决策

### 1. 内容可见性（安全约束）

`src/lib/content.ts` 的 `isVisible()` 是唯一判定入口：

- `private`：任何构建（包括本地 dev）都不生成页面、不进列表、不进 RSS/sitemap；
- `draft`：生产构建不可见，`astro dev` 可见并带「草稿」徽章；
- `public`：始终可见。

每个 `getStaticPaths` 与列表页都必须经过 `isVisible` 过滤。**不得依赖前端隐藏私密内容**（计划书第 4 节）。

**仓库隐私红线**：`private` 的构建期过滤不是访问控制，公开仓库及其 Git 历史可被读取，敏感内容不得提交到公开仓库。

### 2. 部署 base 与站点地址

GitHub Pages 项目站点部署在 `<owner>.github.io/flow-ledger/` 子路径下：

- `SITE`（默认 `https://example.github.io`）、`BASE_PATH`（默认 `/flow-ledger`）通过环境变量注入，`deploy.yml` 按仓库归属自动计算；
- 所有内部链接经由 `withBase()`（`src/lib/site.ts`）拼接，本地以根路径预览时设 `BASE_PATH=/` 即可。

### 3. 设计令牌与主题边界（为 P3 预留）

`src/styles/global.css` 顶部集中定义颜色/字体/圆角/布局四类 CSS 变量，Tailwind 通过 `@theme inline` 引用。P3 主题市场落地时，一套主题 = 一组令牌覆盖 + 组件 slot 实现；组件与页面不硬编码主题值。

组件命名已对齐 P3 的 slot 约定：Header、Feed（首页时间流）、Card（FeedCard/ProjectCard）、Article（ArticleLayout）、Footer。

### 4. GitHub 项目数据

- `content/projects/*.md` 只写 `repo: owner/name` 等人工描述；
- `scripts/fetch-github-data.mjs` 读出全部 repo 标识，调用 REST API，按当前内容的 repo 白名单重建写入 `src/data/github-cache.json`（失败仓库保留旧值，已移除的仓库不再残留）；
- 构建期 `ProjectCard` 直接 import 该 JSON——构建不依赖网络；
- `refresh-github-data.yml` 每日 UTC 02:23 刷新，数据有变化才提交，并在提交后显式 `workflow_dispatch` 触发 Deploy（GITHUB_TOKEN 的 push 不会自动触发其他工作流），token 仅存在于 Actions 运行时。

## CI/CD

| 工作流 | 触发 | 步骤 |
| --- | --- | --- |
| CI | PR | npm ci → 归档 CLI 回归 → sync+check+build → check-links |
| Deploy | push main / 手动 | npm ci → build（注入 SITE/BASE_PATH）→ check-links → upload → deploy-pages |
| Refresh GitHub data | 每日定时 / 手动 | fetch 数据 → 有变化则提交 → 提交后触发 Deploy |

仓库规范：`main` 始终可发布；功能走 `feat/<name>` 分支 PR 合并；Conventional Commits；Dependabot（npm + actions）周更。

## ChatGPT 分享来源的离线归档

`npm run archive -- --url <ChatGPT 分享链接> <本地文件>` 复用归档 CLI。链接只作为规范化的来源元数据，脚本不发网络请求。指定 `-` 则读取不超过 5 MiB 的 UTF-8 Markdown 标准输入。本地 HTML 由现有锁文件中的 Domino 解析（显式声明直接开发依赖），不执行网页脚本或加载资源。归档仍使用现有 Markdown schema，默认且仅允许草稿。

## 后续阶段的接入点

- **P1（已完成）**：新建/导入/导出脚本、PR 预览部署、Pagefind 索引（build 后挂 `pagefind`，CJK extended 构建），验收见 [p1-acceptance.md](p1-acceptance.md)。
- **P2（首批已实施）**：手工归档流 `scripts/new-archive.mjs`（`npm run archive`）——粘贴的 Markdown/HTML 转换为 `content/archives/` 草稿，带完整 archives frontmatter、原始字节指纹去重、敏感信息正则扫描与可选原始快照（门槛与裁剪决策见 [p2-charter.md](p2-charter.md)）。Cloudflare Worker 在线解析、逐平台适配器与 LLM 增强仍为**规划**，落地时产出标准 Markdown 落到 `content/archives/`（经 PR 确认），复用 archives schema 的 `sourceUrl/provider/capturedAt/format/originalHash`。
- **P3**：主题以 npm 包或 GitHub 仓库形式提供令牌与 slot 组件，`theme-manifest.json` 登记元数据；安装走 PR + 许可证扫描 + 构建回归。

本地备份由 `scripts/backup.mjs` 处理，保留内容原始字节，并用版本化清单校验恢复；`scripts/export.mjs` 的迁移 ZIP 行为不变。
