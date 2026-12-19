# 内容写作规范

所有内容都是 `content/` 下的 Markdown 文件，Frontmatter 由 Zod 在构建期校验，违反 schema 的字段值会在 `npm run build` 时报错。

## 目录与类型

| 目录 | 用途 | 额外字段 |
| --- | --- | --- |
| `content/notes/` | 灵感速记（短内容） | — |
| `content/archives/` | AI 对话分享归档 | `sourceUrl`、`provider`、`capturedAt`、`format`、`originalHash` |
| `content/projects/` | GitHub 项目 | `repo`（`owner/name`）、`homepage`、`featured` |
| `content/posts/` | 正式博客（.md / .mdx） | — |
| `content/pages/` | 关于等单页 | 仅 `title`、`updated`、`summary` |

## 通用字段

以下字段适用于 `notes`、`archives`、`projects`、`posts`。

```yaml
---
title: 必填，文章标题
date: 必填，YYYY-MM-DD 或完整时间戳
updated: 可选，最后修改日期
tags: 可选，字符串数组，如 [灵感, 元想法]
status: draft | private | public（默认 draft）
summary: 可选，摘要，用于列表卡片与 SEO 描述
---
```

### status 的含义（重要）

三态只适用于上述四类内容。独立页面集合 `pages` 没有 `status` 字段；当前 `/about/` 直接渲染 `content/pages/about.md`，不经过三态过滤。不要把 `content/pages/` 当作草稿或私密容器。

- `public`：可公开发布，也可进入 RSS、站点地图和搜索索引；
- `draft`：写作中。生产构建不可见，本地 `npm run dev` 可见并带「草稿」徽章；
- `private`：不生成站点页面，也不进入列表、RSS、站点地图或搜索。该标记仅控制构建，不提供私密存储。

> **隐私红线**：`draft` 和 `private` 的构建期过滤**不是访问控制**。
>
> - 公开 Git 仓库的普通分支、PR 和 Git 历史均不提供私密访问控制。敏感内容（密码、密钥、住址、他人隐私等）不得提交到其中，即使该分支未合并或构建会过滤也不例外；
> - 私密内容应保存在仓库外受限目录、独立私有仓库或加密存储中；
> - 误提交敏感内容时按泄露事件处理：从工作区删除后还必须**清除 Git 历史**（如 `git filter-repo`），可能泄露的凭据应立即轮换；
> - 构建回归：`scripts/check-visibility.mjs` 以私密/草稿夹具自动验证产物不泄漏（CI 与本地 `npm run check:visibility` 均会执行）。

## 各类型示例

### 灵感速记

```markdown
---
title: 一句话的灵感
date: 2026-09-26
tags: [灵感]
status: public
---

想法本身，一两段即可。
```

### AI 归档

```markdown
---
title: 与 ChatGPT 讨论 X
date: 2026-09-26
tags: [AI归档, ChatGPT]
status: public
sourceUrl: https://chatgpt.com/share/xxxx
provider: chatgpt
capturedAt: 2026-09-26
format: markdown
---

> 提示可保留原对话结构：提问 / 结论摘要 / 我的追问。
```

### 项目

```markdown
---
title: 项目名称
date: 2026-09-26
tags: [项目]
status: public
repo: owner/name        # Stars/Forks/语言/最近更新由 GitHub API 每日刷新
homepage: https://...   # 可选
featured: true          # 可选，首页/列表突出显示
---

项目的手工说明（卡片上的简介优先取 summary 字段）。
```

## 文件命名

`YYYY-MM-DD-slug.md`，slug 用小写英文与连字符（如 `2026-09-08-hello-flow-ledger.md`）。文件名即 URL 的一部分，命名后尽量避免改动。

## 图片与附件

放入 `public/media/`。注意部署在 `/flow-ledger/` 子路径时，正文中引用图片建议使用相对路径或构建期处理（P1 的导入器会统一处理此问题）。

## AI 对话手工归档（P2 首批）

把分享页复制出的内容保存为本地文件（Markdown 或 HTML 均可），用一条命令生成归档草稿：

```bash
npm run archive -- 对话.html --source-url https://claude.ai/share/xxxx --tags AI归档
npm run archive -- 对话.md --source-url https://chatgpt.com/share/xxxx --slug my-chat --snapshot
```

脚本行为（详见 [p2-charter.md](p2-charter.md)）：

- 自动识别 Markdown/HTML，HTML 自动转 Markdown；`<iframe>` 等无法保留的元素留占位注释；
- 生成完整 archives Frontmatter：`sourceUrl`（缺省写占位符，须修正后才能公开）、`provider`（可按 sourceUrl 域名推断）、`capturedAt`、`format`、`originalHash`（原文 SHA-256 指纹）；
- `npm run archive` 按原始文件字节的 SHA-256 识别重复：文件改名后仍会跳过，不覆盖已有条目，也不另存快照；同标题但原文不同仍可分别归档。没有 `originalHash` 的旧条目不参与判断；批量 `npm run import` 的行为不变。
- 一律默认 `status: draft`，绝不自动公开；
- 本机正则扫描疑似邮箱、API key、手机号、私钥块、JWT 等，逐条提示人工核对；
- `--snapshot` 把原始 HTML 按原字节存到 `content/archives/`（归档集合不渲染此 HTML）。保留原始快照前先核对权限和隐私；敏感快照不要提交至公开 Git 仓库，也不要把快照放进 `public/media/`。

发布流程：`npm run dev` 预览草稿 → 逐条核对扫描清单、`sourceUrl`/`provider` → 确认后把 `status` 改为 `public`。

## ChatGPT 分享对话：从本地副本生成草稿

先在浏览器手动打开分享页，确认可以阅读且你有权保存它的内容。把可见对话复制到本地 Markdown 文件，正文和代码块都能在发布前核对。然后在仓库目录运行：

```bash
npm run archive -- --url "https://chatgpt.com/share/<分享ID>" "对话.md"
```

如果已经把 Markdown 正文复制到剪贴板，可直接从管道导入，不必先建文件。Windows **PowerShell 7**：

```powershell
Get-Clipboard -Raw | npm.cmd run archive -- --url "https://chatgpt.com/share/<分享ID>" -
```

末尾的 `-` 表示读标准输入，按 UTF-8 Markdown 处理，最多 5 MiB；仅在 `--url` 模式有效。其他终端可用自身的剪贴板工具输出 UTF-8 文本后接同一个管道；旧版 Windows PowerShell 建议继续使用本地文件方式。空白、非 UTF-8 或超限输入都不会写入草稿。去重按收到的字节计算，若终端改动了换行，指纹也会变化。

这里的 URL 只用来标记来源，不会请求该页面、验证链接是否仍有效或读取登录态。仅接受 `https://chatgpt.com/share/<UUID>`，记录来源时去掉查询参数和片段。不接受普通对话地址或其他站点。`--url` 模式只生成草稿，不支持保存网页快照，也不能覆盖来源或提供方。

- 输入为不超过 5 MiB 的本地 Markdown 或 HTML 文件。已手动保存的 HTML 也可尝试导入；只有能识别对话正文时才会写入，不转存网页脚本、图片和链接目标。若提示未识别，回到分享页手动复制正文，再用 Markdown 文件导入。
- 同一规范化分享链接、同一份原始文件字节再次导入会跳过，不覆盖已编辑的草稿。内容变了，或分享链接不同，可分别归档。

`draft` 只阻止 Astro 把条目编进站点，不能阻止别人查看公开仓库和 Git 历史。敏感对话应保存在公开仓库之外，人工核对、脱敏并确认分享权限后，再决定是否提交或发布。

## 快速开始

1. 用脚本新建（推荐，自动生成合法 Frontmatter，默认 `status: draft`）：

   ```bash
   npm run new -- posts "我的新文章" --slug my-post --tags 随笔
   npm run new -- notes "一个想法"
   npm run new -- archives "与 Claude 讨论 X" --provider claude
   npm run new -- projects "项目名" --repo owner/name
   ```

   也可以复制任一现有文件为新文件，按上面模板手工改 Frontmatter；
2. 写正文；
3. `npm run dev` 本地预览（草稿可见并带「草稿」徽章）；
4. 确认后把 `status` 改为 `public`，提交并推送（Conventional Commits，如 `feat: 新文章 <标题>`），合并到 `main` 后自动发布。


### 归档后直接打开本地预览

先在一个终端运行 `npm run dev`。在另一个终端执行：

```bash
npm run archive -- "对话.md" --preview
```

`--preview` 也能用于带 `--url` 的本地文件或剪贴板归档。默认访问 `127.0.0.1:4321`；如果开发服务器使用其他端口，加 `--preview-port <端口>`。若改了开发服务器的 `BASE_PATH`，归档终端也要使用相同设置。

仅找到同一归档的本机开发页时才打开默认浏览器。未启动开发服务器或无法打开浏览器时仍会保存归档，并给出可手动打开的链接。私密归档不会打开。默认不访问开发服务器，也不改变草稿可见性或发布状态。


## 备份与恢复

- `npm run backup -- --out "../flow-ledger-backup"` 在仓库外生成新的本地备份目录，包含 `manifest.json` 和 `files/`。默认只纳入公开 Markdown/MDX；`--with-drafts` 与 `--with-private` 是独立开关。归档原始 HTML 快照通过原文 SHA-256 核对归属，按匹配正文的可见性打包；同一指纹匹配多篇时，每篇都须纳入备份。部分旧快照可能被转码或缺少对应指纹，无法核对的会提示数量并跳过，请另行保管。
- `public/media/` 属公开文件目录，附件全部保留；**不要**把私密附件放进去。原始 HTML 可能比公开正文包含更多信息，任何备份都应按敏感数据保管。备份未加密；请使用受限或加密的存储。CLI 不会上传。
- 在目标仓库内先运行 `npm ci`，再执行 `npm run restore -- --from "../flow-ledger-backup" --dry-run` 核对。去掉 `--dry-run` 后恢复到原相对路径。内容相同的文件跳过；如有不同文件或路径冲突，不会开始写入。
- 校验清单中的大小与 SHA-256 用于发现损坏，不证明备份来源可信。恢复只接受清单内的内容和公开附件路径；不要恢复不信任的来源，也不要在执行期间同时编辑目标文件。备份要整目录搬运：单独复制 `files/` 没有恢复清单。
- 备份不包含代码、Git 历史、环境变量和构建产物。要迁移到别的博客仍使用 `npm run export`；不要用 `npm run import` 恢复原始归档。
