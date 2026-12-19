# 流水账 · Flow Ledger

**先记下来，想清楚了再整理。**

基于 **Astro 7**、**Tailwind CSS 4** 与 **Pagefind** 构建的 Markdown 个人数字花园与静态博客：支持随手记灵感、本地去重归档值得回看的 AI / ChatGPT 对话，并把 GitHub 项目卡片与正式文章放在同一个支持全文搜索、RSS 和站点地图的静态站里。

[逛逛示例站](https://os233.github.io/flow-ledger/) · [本地运行](#本地运行) · [写作与归档](#写作与归档)

![流水账首页：速记、归档、项目和文章汇成一条时间流](docs/images/home.webp)

<details>
<summary>看看速记列表和项目卡片</summary>

![灵感速记列表](docs/images/notes.webp)

![GitHub 项目卡片](docs/images/projects.webp)

</details>

## 用它做什么

- **随手记，慢慢写。** 灵感先放进速记，成篇后再写成文章；内容都在 `content/`，可以直接编辑和迁移。
- **把对话留在自己手里。** 用本地 Markdown 或 HTML 生成归档草稿。带 ChatGPT 分享链接归档时，同一来源和原文重复提交会跳过，不覆盖之前的编辑。
- **让项目和文章好找。** 项目卡片从 GitHub 缓存读取 Stars 和 Forks；站点有 Pagefind 全文搜索、RSS、站点地图，并随系统切换浅色与深色。

## 本地运行

推荐 **Node.js 24 LTS**，与 CI 和部署一致。使用 Node.js 22 时需 **22.12 或更新**。

```bash
git clone https://github.com/os233/flow-ledger.git
cd flow-ledger
npm ci
npm run dev
```

打开 [http://127.0.0.1:4321/flow-ledger/](http://127.0.0.1:4321/flow-ledger/)。Windows PowerShell 如果拦截 `npm.ps1`，把命令里的 `npm` 换成 `npm.cmd` 即可，无需更改执行策略。

## 写作与归档

**新建速记** · 默认生成草稿，本地可预览。

```bash
npm run new -- notes "一个想法" --slug an-idea
```

**归档 ChatGPT 对话** · 先把你有权保存的对话正文复制到本地 Markdown 文件，再把分享链接里的 `<分享ID>` 换成实际 UUID。

```bash
npm run archive -- --url "https://chatgpt.com/share/<分享ID>" "对话.md"
```

分享链接只用于记录来源，不会请求网页或读取登录态。先运行 `npm run dev`，归档命令末尾加 `--preview` 可直接打开本地草稿。想用 PowerShell 7 剪贴板或导入本地 HTML？见 [内容写作指南](docs/content-guide.md)。

> [!IMPORTANT]
> `notes`、`archives`、`projects`、`posts` 的 `draft` 只供本地开发预览，`private` 不生成站点页面；`pages` 没有 `status`，不能用于存草稿或私密内容。构建过滤不保护公开仓库的普通分支、PR 或 Git 历史。**敏感对话、原始快照、备份应存放在仓库外受限目录、独立私有仓库或加密存储；`public/media/` 只放公开附件。**

**本地备份与恢复** · 备份目录必须是仓库外的新目录。默认备份公开内容；`--with-drafts` 带上草稿，`--with-private` 另行加入私密内容。

```bash
npm run backup -- --out "../flow-ledger-backup" --with-drafts
# 到要恢复的检出目录运行：
npm run restore -- --from "../flow-ledger-backup" --dry-run
npm run restore -- --from "../flow-ledger-backup"
```

备份原样保留 Markdown、对应的原始 HTML 快照和公开附件；恢复先校验文件，遇到冲突不会覆盖。**备份不加密，不要提交或公开分享。** 详见[备份与恢复](docs/content-guide.md#备份与恢复)。

原来的 `npm run export -- --all` ZIP 仍用于内容迁移；它不含原始 HTML 快照，也不提供校验恢复。

## 项目状态

基础站和写作导入／导出（P0、P1）已验收，手工／离线归档（P2 首批）已可用。个人版核心流程已有历史验收记录；本轮工程基线尚待 Windows 实机与线上验证，未发布 `v1.0.0`。

- 草稿与所对应的原始 HTML 快照可以备份并原样恢复；恢复后重复归档仍会跳过。
- 草稿不会进入生产页面和搜索索引；改为公开后，可在本地生产预览中搜索并打开。

在线解析、多平台适配、LLM 增强和主题市场仍是规划，尚未上线。详见[项目路线图](programs.md)。

<details>
<summary>内容目录、检查与部署</summary>

### 内容目录

```text
content/
  notes/       灵感速记
  archives/    AI 对话及来源
  projects/    GitHub 项目
  posts/       博客文章
  pages/       关于等独立页面
public/media/  图片与附件
```

站点使用 Astro 7、TypeScript、Tailwind CSS 4 和 Markdown/MDX。内容字段由 Astro Content Collections 和 Zod 校验。GitHub 项目缓存可用 `npm run fetch:github` 手动刷新，仓库也有每日更新工作流。

### 本地检查

```bash
npm test
npm run build
npm run check:links
npm run check:visibility
npm run preview
```

`npm test` 运行归档、预览、备份、缓存刷新和项目卡片的离线回归；Windows/Linux 备份矩阵继续独立保留。

`build` 执行类型检查并生成 `dist/` 和搜索索引；链接和可见性由下面两条检查命令单独验证。只做类型检查可运行 `npm run check`。

### 部署到 GitHub Pages

复制项目后，在仓库 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。推送或合并到 `main` 时自动构建、检查并部署。PR 有独立 CI 与预览。项目站默认基础路径为 `/flow-ledger/`，部署工作流按实际仓库名设置。

从备份重建站点时，在干净检出中先执行 `npm ci`，再用恢复命令校验和恢复内容，最后运行上面的检查与预览。备份只覆盖相应的内容和附件，不包含站点代码、Git 历史或配置。

</details>

## 更多文档

- [现行开发计划](docs/development-plan.md) · [个人版 1.0 验收记录](docs/personal-acceptance.md)
- [内容写作指南](docs/content-guide.md) · 字段、导入、归档示例与隐私红线
- [架构说明](docs/architecture.md) · 内容模型、缓存和部署设计
- 验收记录：[P0 基础站](docs/p0-acceptance.md) · [P1 导入导出](docs/p1-acceptance.md) · [P2 手工归档](docs/p2-acceptance.md)
- [协作约定](AGENTS.md) · 开发与审查流程

代码采用 [MIT](LICENSE)，`content/` 内容采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.zh-hans)，转载内容保留原作者署名。
