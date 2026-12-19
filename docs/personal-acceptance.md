# Flow Ledger 个人版 1.0 工程验收记录

日期：2026-12-19。结论：**本地工程检查通过，可提交人工审查；不等于个人版冻结或线上验收完成。**

## 基线与环境

- 指定审查基线、实际远端 `main` 与初始本地 HEAD 均为 `d6613f414f9a13926862561667263ffbe00ada64`。初始工作树干净，无基线差异。
- 验证在 `fix/personal-1.0-stability` 分支的修改工作树执行；验证时 HEAD 仍为上述基线。最终提交可通过补丁头或 `git rev-parse HEAD` 查证。
- Debian 13 x86_64、Node `v24.24.0`、npm `11.21.3`。初次 `npm ci` 使用环境默认缓存失败（退出 254，`ENOENT`）；指定可写的 npm 缓存重试成功，未改锁文件。随后原有归档、预览和备份三组 32/32 通过。

## 专项完成情况

| 项目 | 改动与验收 |
| --- | --- |
| FL-01 计划内置 | `docs/development-plan.md` 收录 R2，保留指定基线、Windows §5.2 与候选启动条件；`AGENTS.md`、`programs.md`、`README.md` 指向仓库内唯一现行计划。实施结果改由本记录承接，不依赖个人路径或仓库外任务单。 |
| FL-02 隐私边界 | `docs/content-guide.md`、`docs/architecture.md`、`README.md`、`AGENTS.md`、`programs.md` 对齐四类集合的三态，并指出 `pages` 的 schema 无 `status`、`/about/` 直接渲染独立页面。公开分支、PR 和历史不提供保密；可直达的 `public/media/` 仅放公开附件。原问题是文档与源码不一致；未改 schema、路由及真实内容。 |
| FL-03 自身反馈 | `scripts/fetch-github-data.mjs` 识别实际写入仓库（Actions 的 `GITHUB_REPOSITORY`，本地默认 `os233/flow-ledger`，不区分大小写），不再缓存其 `pushedAt`。该仓库请求成功时清理历史值；失败保留旧值也不会在卡片显示。外部项目和自身其他字段照常更新。 |
| FL-04 刷新状态 | 同一脚本区分部分失败、全部失败、缓存损坏和致命 I/O；部分失败保留旧值并输出统计，全部失败保留原字节且非零；同目录临时文件原子替换，全程无变化不写入。现有 refresh Workflow 已按退出状态、缓存 diff、推送结果依次提交与显式派发 Deploy，不需要修改。 |
| FL-05 静态日期 | `src/components/ProjectCard.astro` 使用 UTC 绝对日期和 `<time>`；本站旧推送时间、缺值、无缓存或无效日期不显示。项目详情没有缓存日期，未改。 |
| FL-06 离线回归 | `tests/github-cache.test.mjs` 与 `tests/project-card.test.mjs` 经 mock API/文件错误和隔离 Astro 构建覆盖；`package.json` 增加 `npm test`，`.github/workflows/ci.yml` 用该入口，README、AGENTS、架构文档同步。现有 `backup.yml` 的 Windows/Linux 独立矩阵不变，无新增依赖；CI 包含现有备份用例。 |
| FL-07 验收记录 | 本文件记录实际验证和实机、PR、线上各自的待验项；不修改版本号或发布标签。 |

### 修复前后证据

- **自身反馈：** 基线在两次 mock API 响应仅自身 `pushed_at` 变化时重写缓存和 `fetchedAt`。修复后首次规范化移除字段，下一次文件完全不变；自身 Stars 和外部项目日期变化仍有更新。
- **失败语义：** 基线所有 mock 请求返回 503/429、或模拟缓存读写被拒绝时，进程退出 **0**。修复后这类场景退出 **1**，保留原缓存且不残留临时文件。模拟部分失败成功项照常更新，无旧数据的项不虚构记录；亦覆盖损坏 JSON 重建、零目标和移除项。
- 同一缓存测试在隔离基线上退出 **1**（2 通过、7 失败），修复后退出 **0**（9/9）。未调用真实 GitHub API 或写入真实缓存。
- **静态日期：** 固定同一推送时间并用两个不同构建时钟，隔离 Astro 夹具在基线显示「今天」「2 天前」且退出 **1**，修复后都显示 `2026-12-17`，退出 **0**。同一测试检查遗留自身时间及缺失/无效日期。

## 本地验证

| 命令 / 检查 | 退出码 | 关键结果 |
| --- | ---: | --- |
| `npm ci`（指定可写 npm 缓存） | 0 | 按锁文件安装 351 个包 |
| `node --test tests/archive.test.mjs tests/archive-preview.test.mjs tests/backup.test.mjs` | 0 | 原有基线 32/32 |
| `npm test` | 0 | 42 项全通过：原有 32、缓存 9、静态卡片 1 |
| `npm run check` | 0 | 50 个文件，0 errors、0 warnings、29 hints |
| `npm run build` | 0 | 静态页面 32 个；Pagefind 索引 30 个可索引页 |
| `npm run check:links` | 0 | 32 个页面、36 个内部链接有效 |
| `npm run check:visibility` | 0 | 82 个文本产物检查通过，草稿/私密夹具未进产物及搜索，公开对照存在 |
| `SITE=https://os233.github.io BASE_PATH=/flow-ledger npm run build`，再跑链接、可见性 | 0 / 0 / 0 | Pages 子路径构建通过；同样为 32 页、36 链接、82 个文本产物 |
| 本地 Astro 生产预览 + HTTP 检查 | 0 | `/flow-ledger/projects/` 返回 200；3 张卡片，自身不带日期，外部有绝对日期，链接含正确 base；产物无原始快照或临时文件 |
| `git diff --check`、`git status --short`、`git diff --stat` | 0 / 0 / 0 | 差异无空白错误；完成后核对全部文件及工作树 |

工作流保留原有权限、锁定的 Actions、Pages 和显式 Deploy 机制。未修改真实内容、项目缓存或锁文件。现行说明与 `status` schema、About 路由和 `npm test` 一致；历史验收文件保留。

## 待验与发布边界

1. **Windows 实机：使用合成样例的归档闭环已通过。** 按[开发计划 §5.2](development-plan.md#52-windows-上验证真实归档闭环待用户执行)操作。PowerShell 7 使用可公开资料走剪贴板归档、本地浏览器预览；备份并在干净检出中预演及恢复；以同一正文和来源验证去重；最后验证生产页面及搜索不包含草稿。只有样例实际含 HTML 快照或公开附件并成功恢复时，才勾选对应项目。记录 Git SHA、Windows/PowerShell/Node 版本和脱敏结果，不提交真实链接、正文、快照或备份。
2. **PR CI：待授权。** 本轮未推送或开 PR。同仓 PR 会触发既有 PR Preview 工作流并部署预览，须在允许触发部署后再开；届时核对 Linux CI 和 Windows/Linux 备份矩阵的实际结果。
3. **真实刷新、缓存提交、Deploy、线上网站：分别待验。** 此轮不手动触发，未验证合并后的线上产物。获授权后再各自记录运行链接、是否产生缓存提交、部署状态及线上页面证据。
4. **版本：未冻结、未发布。** 人工审查、实机与相关线上检查完成后再决定是否冻结；是否发布 `v1.0.0` 单独决定。

## Windows 实机补充（2026-12-19）

- 环境：用户连接的 Windows 实机（NT build 26300），PowerShell 7.6.9、Node 24.19.0、npm 11.17.0、Chrome 159.0.8154.59。两份临时检出以 `d6613f414f9a13926862561667263ffbe00ada64` 为基线，校验并应用原补丁，未改用户原工作区。
- 本轮发现原补丁 `595bb6a` 在 Windows 的 `npm.cmd test` 退出 1（33 通过、9 失败）：Node ESM 的 `--import` 不接受裸 `C:\\…` 路径。只在 `tests/github-cache.test.mjs` 用 `pathToFileURL(preload).href` 修正 test preload，不改产品代码或测试断言。修正后 Windows 与 Linux 均为 **42/42，退出 0**。
- Windows 源检出 `npm ci` 退出 0。用 PowerShell 7 将合成 Markdown 通过标准输入归档为唯一草稿，退出 0；开发预览返回 HTTP 200，实际 Windows Chrome 以独立无头配置渲染正文与人工编辑内容。未触碰用户常用浏览器。
- 备份退出 0，纳入 13 个文件；第二份检出先预演（未写入），再恢复，均退出 0。恢复稿和源编辑稿字节一致。再次导入同样来源和原文后明确提示跳过，退出 0，草稿仍只有一份，SHA 未变，人工编辑保留。
- Windows Pages 子路径生产 `build`、`check:links`、`check:visibility` 均退出 0：32 页、30 页被 Pagefind 索引、36 个站内链接、82 个文本产物检查通过；草稿路由不存在，测试标记未进入 HTML/XML，草稿未进索引。
- 剪贴板补验：用户确认复制指定合成样例后，在 Windows 读取一次，只匹配指定文字。PowerShell 剪贴板 → stdin → CLI 成功生成一条草稿，退出 0；没有改写剪贴板。
- 默认浏览器补验：对该草稿执行实际 `--preview`，退出 0；从本地服务独立观测到浏览器访问正确草稿，HTTP 200，页面包含预期样例。未检查其他标签页或历史。
- **未验：** 未使用真实分享内容，未单独验证 HTML 原始快照和公开附件的本机恢复。未推送、开 PR、部署或验证线上。
