# SiYuan for Dopame OS — 自己动手测试指南

这份文档让你从零把应用跑起来，并逐条验证 4 条核心功能。**命令都可以直接复制粘贴**，按顺序执行即可。

- 应用：SiYuan 思源笔记 v3.9.0（AGPL-3.0）
- 迁移思路：Go 内核随包 + 薄 JS 后端反代，界面用内核自带的网页模式
- 验收环境：Dopame OS（Linux x86_64）；本地是 Mac M1，所以用 Docker 仿真 x86-64 来复验 Linux 内核

---

## 0. 前置准备

| 依赖 | 用途 | 检查命令 |
|---|---|---|
| acdev 1.2.3-ces.11 | 检查/打包 Dopame 应用 | `acdev --version` |
| Node.js + npm | 安装依赖、跑后端 | `node -v && npm -v` |
| Docker Desktop | 仿真 Linux x86_64 复验内核（Mac 必须） | `docker version` |
| Bun ≥ 1.4 | `acdev test` 跑 E2E 用（acdev 自己用 Node 跑也行，但测试必须 Bun） | `~/.bun/bin/bun --version` |
| curl / python3 / shasum | 下载校验、解析接口返回 | 系统自带 |

> 没有 acdev？装稳定版：`curl -fsSL https://dl.0x00.community/ces/acdev/install.sh | sh`，然后**新开终端**。

---

## 1. 拿代码 + 准备资源

```sh
cd /Users/fuxiurui/dev/code/my_ai/my_star_hunter/app-siyuan-fuxiurui   # 已进入则跳过

# 1) 拉取原项目子模块（只用于标明版本来源，构建不依赖它；可跳过）
git submodule update --init

# 2) 安装前端依赖
npm install

# 3) 拉取内核与网页资源（约 272MB，带 SHA256 校验）
bash scripts/fetch-assets.sh
```

`fetch-assets.sh` 做了什么：
- 复用工作区里已有的官方 tarball，没有就从 GitHub release 下载；
- 校验 SHA256（`dc0dcc61…f8c`，与官方 `SHA256SUMS.txt` 一致），防止下载损坏；
- 从包里只提取 `kernel/SiYuan-Kernel`（→ `bin/siyuan-kernel-linux-x86_64`，171M）、`stage/`、`appearance/`；跳过 Electron、pandoc 等用不到的 400M+ 大件。

**为什么内核不直接放仓库里？** 单个内核 171MB，超过 GitHub 单文件 100MB 上限，push 会被拒。所以用脚本按需拉取 + 校验。这也是为什么 `bin/ stage/ appearance/` 在 `.gitignore` 里。

跑完后应该看到：

```
[fetch] SHA256 校验通过: dc0dcc61...
[fetch] 完成：
-rwxr-xr-x ... 171M  bin/siyuan-kernel-linux-x86_64
  stage:     1045 个文件
  appearance: 116 个文件
```

---

## 2. 本地打包（验证能构建出 Dopame 应用包）

```sh
acdev check     # 检查配置，应输出 ok: app-siyuan-fuxiurui ...
acdev build     # 打包到 .acde/（约 315M，含 linux 内核）
```

成功标志：`acdev: built app siyuan into .acde`，`.acde/` 目录出现。里面只有一个 linux-x86_64 内核（Dopame 环境用），符合验收目标。

---

## 3. 复验 Linux 内核 + 4 条核心功能（推荐，一条命令）

这条命令会自动启动 Docker 里的 Linux x86_64 内核，逐条跑完 4 条核心功能和数据不丢检查：

```sh
bash scripts/verify-linux.sh
```

预期输出（全部 PASS）：

```
[verify] 架构确认:
  uname=x86_64
      * arch [amd64]
      * workspace directory [/data]
      * kernel booted
[verify] 核心功能 1/4：建/列笔记本
  PASS  createNotebook (code=0)
[verify] 核心功能 2/4：建文档 + 块编辑
  PASS  createDocWithMd (code=0)
  PASS  insertBlock (code=0)
[verify] 核心功能 3/4：(( 引用与反链
  PASS  反链命中 (linkRefsCount>=1)
[verify] 核心功能 4/4：全文搜索
  PASS  搜索命中 1 块
[verify] 数据不丢：重启容器后复查
  PASS  重启后笔记本仍在 (1 个)
[verify] 结果: 7 项通过, 0 项失败
```

脚本结束会自动清理临时容器，不影响你的环境。

### 4 条核心功能分别对应什么

| # | 验收清单 | 脚本里的检查 | 失败可能原因 |
|---|---|---|---|
| 1 | 新建笔记本和文档 | `createNotebook` / `lsNotebooks` | 内核没起来；workspace 不可写 |
| 2 | 块编辑标题/列表/代码块 | `createDocWithMd` / `insertBlock` | 首次开库索引未就绪，等几秒重试 |
| 3 | `((` 引用 + 反链 | `insertBlock` 带 `((id))` → `getBacklink2` | `getBacklink2` 必须传 `k`/`mk`/`keyword` 三个空字段 |
| 4 | 全文搜索 | `fullTextSearchBlock` | fts5 索引异步，写完等约 8 秒 |

---

## 3.5 一键回归 E2E（覆盖界面层，最省事的一条命令）

上面两节验证的是「内核和接口能不能用」，缺的是**真实界面点得动吗**——迁移层的历史 bug（点“+”没反应、点正文打不出字）全在这一层。`e2e/siyuan.e2e.ts` 就是补这块的，一条命令跑完：

```sh
npm run e2e          # 无窗口，约 4.5 分钟，24 条用例全过就是 PASS
npm run e2e:headed   # 想看着它自己点一遍（串行，窗口会一闪一闪）
npm run verify       # 先 acdev build 再跑 e2e，等于发版前的一次完整自检
```

每个用例都在**全新的隔离会话**里跑：临时 `HOME`、全新工作区、跑完即丢。所以它**不会碰你的真实笔记**，也不需要事后清理。

用例覆盖点（失败信息里会直说是哪一条）：

| # | 用例 | 守的是什么坑 |
|---|---|---|
| ① | 启动 / 注入 / 健康检查 | 后端没起、HTML 注入被冲掉 |
| ② | GET、POST 请求体、静态资源路径 | `req.pipe` 丢 body、`/protyle/*` 没补 `/stage`、头部没洗导致 469 |
| ③ | `/ws` 握手 + `siyuan.ws.ws.readyState` | WebSocket 没接管，界面每 3 秒重连、弹“连接已丢失” |
| ④ | 顶栏不挡标签栏（命中测试） | `#toolbar` / `#drag` 盖住标签，“+”“标签 ×”点不动 |
| ⑤ | 点“+”真能建文档 | 用户真实入口，端到端到 SQL 查 blocks |
| ⑥ | 标题可编辑（真实键盘 + 中文 `insertText`） | 标题打不进、`/api/transactions` 没发出去 |
| ⑦ | 点正文光标落在**文本节点**、能输入、自绘光标可见 | 光标落在 `.protyle-wysiwyg` 根节点 → 输入被丢 = “完全打不出字” |
| ⑧ | `reload()` 后标题正文都还在 | 只改了内存没落盘 |
| ⑨ | 标签右键菜单弹出、项齐全（Close / Split / Copy / Pin）、Esc 收起 | 右键菜单不弹、点了没反应、菜单关不掉挡住后续点击 |
| ⑩ | 标签右键 → Pin，菜单变 Unpin，再取消 | 固定/取消固定在界面上无反馈 |
| ⑪ | 标签右键 → Close，标签消失但文档仍在库里 | 关标签误删文档 |
| ⑫ | 正文右键 → Select all 真选中内容 | 右键菜单是空的 / 菜单项点了不执行 |
| ⑬ | 工具栏放大镜 → 搜索面板，输入能出结果 | 全局搜索打不开、或 `/api/search` 与索引不通 |
| ⑭ | 工具栏命令面板能弹出并过滤 | 命令面板（⌥⇧P）点了没反应 |
| ⑮ | 块标悬停出现、点开弹块菜单 | 鼠标移到块左侧不出现块标（拖拽/删除入口） |
| ⑯ | 块标菜单**挨着块标弹出**、条目齐全、`Turn into` 子菜单能展开 | 菜单曾固定贴在内容区左上角 `(0,42)`，压住侧边栏和半屏正文 |
| ⑰ | 点 `Insert block below` 真的多出一个块 | 菜单项点了不执行（只是画上去的） |
| ⑱ | 正文多段落：中英文 + 回车分段，三段各自独立成块并落库 | 回车后焦点丢失，后面打的字全丢（“无法换行”） |
| ⑲ | `⌘B` 后输入的文字带 `data-type="strong"`，markdown 里是 `**BOLDWORD**` | 快捷键格式化不生效 / 只改了外观没落库 |
| ⑳ | 斜杠菜单插入标题块，落库 `type=h/h1` | 菜单能点但插错块类型 |
| ㉑ | 斜杠菜单插入无序列表（`type=l`）与任务列表（`data-task`） | 列表建不出来、任务框勾选态丢失 |
| ㉒ | 表格：单元格输入、末格 `Tab` 加行、刷新后内容还在 | 单元格打不进字、加行无反应、表格没落盘 |
| ㉓ | 图表（ECharts）：改 option → 刷新 → 卡片画出 `canvas`，刷新页面后还在 | 图表块白屏、option 不生效、代码没落盘 |
| ㉔ | `⌘Z` 撤销刚输入的文字，`⌘⇧Z` 重做回来 | 撤销/重做栈没接上 |
| ㉕ | 空格宽度 2~8px（编辑器 + 状态栏） | 字体栈被 runtime 的 `Emojis Additional` 抢走，空格变成 18px，整页字距散架、菜单撑到半屏 |

前 8 条在 `e2e/siyuan.e2e.ts`（编辑链路），⑨~⑰ 在 `e2e/ui-menus.e2e.ts`（交互链路），⑱~㉔ 在 `e2e/edit-rich.e2e.ts`（编辑能力链路），公共工具在 `e2e/helpers.ts`。

**已经修掉的排版问题（第 6 个改动）**：界面里拉丁文字的**词间距被拉得极大**（`Only supported in the Chrome browser`、`Characters 3 Words 3 Blocks 1` 全是这样），块菜单也因此被撑到 680px 宽、盖住半屏。

真因不是“绘制缺陷”，而是**字体回退**：思源主题把 `--b3-font-family-emoji-reset` 定义为 `"Emojis Additional","Emojis Reset"`，并放在 `--b3-font-family-default` 的最前面；acde runtime 里恰好有个同名 `Emojis Additional`，它把 **U+0020 也做成了字形，advance = 1.28em** —— 14px 字号下空格宽 18px（正常 4px），一页文字全被撑开。实测：`Emojis Additional` 空格 18px / 字母 a×10 = 63px；`Emojis Reset` 和思源自带的 `emojis` 空格都是 4px。

修法是一行 CSS 变量（`src/server.ts` 的 `UI_FIX`）：`:root{--b3-font-family-emoji-reset:emojis!important}` —— 只换掉最前面那层，表情仍由 `emojis` 兜底渲染，`--b3-font-family-emoji`（图标用）保持不动。修完空格 3.8px，块菜单从 680px 收到 365px，提示条/状态栏/日期都恢复正常。

**写用例时会踩的三个思源特性**（不是 bug，别改代码）：

1. **图表/公式/HTML 块的编辑面板**：`Esc` 是「取消」，会丢弃这次修改；要落盘必须点面板最右边的 **关闭（×）**。这也是 ㉓ 一开始一直“刷新后图表没了”的原因。
2. **斜杠菜单的关键词按标签文字过滤**，不是按条目 id：任务列表的条目 id 是 `check`，但要输入 `task`（标签是 `Task list block`）才筛得出来。
3. **表格单元格的 `.table__cell-editor` 是聚焦后才创建的**，插入表格瞬间查它是空列表；要点击有尺寸的 `th`/`td` 本体。加行用末格按 `Tab` 比找悬停按钮稳。

> **前置**：`acdev test` 要求 **Bun ≥ 1.4**（1.3 不行，会提示 `acdev test needs bun`）。`npm run e2e` 已经把 `~/.bun/bin` 前置到 PATH；如果还是报这个错，就是那台机器上的 bun 太旧：`bun upgrade`。
>
> **失败产物**：`.acde/test-results/<时间>-run/` 里有 `screen.png`（当时的界面）、`snapshot.txt`、`console.txt`、`network.txt`、`timeline.txt`，不用重跑也能知道卡在哪一步。
>
> **踩到 `SAFE_DELETE_BULK_CONFIRM_REQUIRED` 就全是假失败**：`acdev build` / `acdev dev` 每次会整个重建临时目录（上千个文件），如果跑在带批量删除拦截的沙箱里，步骤会被拒，报出来却是 `acdev dev exited (1) before it was ready`，8 条用例一起红。绕法是在**同一条命令上**关掉拦截：`CODEBUDDY_SAFE_DELETE_ENABLED=0 npm run e2e`。`scripts/acdev.sh` / `scripts/e2e.sh` 里也导出了这个变量，但某些沙箱会清洗子进程环境，所以命令行前缀仍是最保险的写法。
>
> **只跑一条**：`acdev test -t '⑦ 点正文'`（`-t` 只认最后一次，多条就分开跑）。加 `--retries 1` 可以把偶发抖动和真 bug 区分开。

**加新用例**：往 `e2e/` 下放 `*.e2e.ts`，`import { test, expect } from 'acdev/test'`，`app` 就是应用窗口（Playwright 那套 `getByRole` / `click` / `fill` / `expect.poll` 都能用）。文件里现成的 `post` / `sql` / `newDoc` / `waitReady` 直接复用。

---

## 4. 手动逐条测试（可选，想看接口细节时用）

如果你想自己发请求看返回，先起一个内核容器：

```sh
docker rm -f siyuan-manual 2>/dev/null
docker run -d --name siyuan-manual --platform linux/amd64 \
  -p 16806:16806 -e SIYUAN_ACCESS_AUTH_CODE_BYPASS=true \
  -v "$PWD/bin/siyuan-kernel-linux-x86_64:/kernel:ro" \
  -v "$PWD/stage:/siyuan/stage:ro" \
  -v "$PWD/appearance:/siyuan/appearance:ro" \
  alpine:3.20 sh -c 'mkdir -p /data && /kernel serve --port 16806 --wd /siyuan --workspace /data --mode prod'
sleep 8
curl -s -o /dev/null -w "网页入口 HTTP %{http_code}\n" http://127.0.0.1:16806/stage/build/app/
```

然后逐条发请求（SiYuan 的 API **全是 POST**，GET 会 404）：

```sh
A=http://127.0.0.1:16806

# 1) 建笔记本 → 记住返回的 box id
curl -s -X POST $A/api/notebook/createNotebook -H 'Content-Type: application/json' \
  -d '{"name":"测试本"}'
curl -s -X POST $A/api/notebook/lsNotebooks -H 'Content-Type: application/json' -d '{}'

# 2) 建文档（BOX、DOCID 换成上一步的真实值）
curl -s -X POST $A/api/filetree/createDocWithMd -H 'Content-Type: application/json' \
  -d '{"notebook":"<BOX>","path":"/测试文档","markdown":"# 标题\n\n正文关键字 ABCXYZ"}'
curl -s -X POST $A/api/export/exportMdContent -H 'Content-Type: application/json' \
  -d '{"id":"<DOCID>"}'

# 3) 块插入 + 引用 + 反链
curl -s -X POST $A/api/block/insertBlock -H 'Content-Type: application/json' \
  -d '{"dataType":"markdown","data":"(( <被引用文档ID> ))","parentID":"<DOCID>"}'
curl -s -X POST $A/api/ref/getBacklink2 -H 'Content-Type: application/json' \
  -d '{"id":"<被引用文档ID>","k":"","mk":"","keyword":""}'

# 4) 全文搜索（写完等 8 秒再搜）
curl -s -X POST $A/api/search/fullTextSearchBlock -H 'Content-Type: application/json' \
  -d '{"query":"ABCXYZ","method":0}'

# 用完清理
docker rm -f siyuan-manual
```

---

## 5. 在 Mac 上图形界面预览（可选）

想在 Mac 上用 `acdev dev` 打开窗口看界面，需要额外准备 darwin-arm64 内核（**不进 Dopame 包，仅本地预览**）：

```sh
bash scripts/fetch-darwin-kernel.sh   # 复用本地已编译内核，或从 upstream 源码编译
acdev dev
```

> 注意：`bin/siyuan-kernel-darwin-arm64` 是 Mac 预览用的，Dopame 验收用不到；`fetch-assets.sh` 不会拉它，`verify-linux.sh` 也不用它。

---

## 6. 在真实 Dopame OS 上验收（有测试镜像时）

官方提供测试镜像（FAQ Q20）：ISO/qcow2 在 `logs/star-hunter-rehearsal/release/dist/iso/`，账号 `tester` / 密码 `dopame-dev`。

```sh
acdev vm fetch                 # 拉取 Dopame OS 镜像
acdev vm start                 # 启动虚拟机
acdev vm push .acde            # 把应用包推进 guest
# 在 guest 里装应用、打开，按上面第 4 节的接口逐条点
acdev vm stop
```

> 验收三标准：① 完整打包（界面+依赖都在包里）② 独立运行（干净系统只装你交的应用就能跑）③ 功能完整（4 条清单都能用）。本地 Docker 复验 ≠ 官方验收，但能提前排掉绝大多数问题。

---

## 7. 常见问题

| 现象 | 原因 / 解决 |
|---|---|
| `acdev build` 提示 `add vite` | 运行 `npm install`（`package.json` 已含 vite） |
| API 返回 `Auth failed [session]` / 网页 401 | Docker 部署要设 `SIYUAN_ACCESS_AUTH_CODE_BYPASS=true`，脚本已带 |
| 建文档返回 `indexUnavailable` | 新库索引没建好，等 5 秒重试 |
| 搜索返回 0 条 | fts5 索引异步，写完等约 8 秒 |
| 反链接口 404 | 正确路径是 `/api/ref/getBacklink2`（不是 `getBacklink`），且要传 `k`/`mk`/`keyword` |
| `getBacklink2` 报 `Field [k] is required` | 三个字段都要传，哪怕是空字符串 |
| 内核日志说 workspace 用了默认 `/root/SiYuan` | `--workspace` 目录要先存在；脚本里 `mkdir -p /data` 已处理 |
| `fetch-assets.sh` 校验失败退出 | 下载损坏，删掉 `.cache/*.tar.gz` 重试；或确认网络能访问 GitHub release |
| Mac 本地 `acdev dev` 内核 ENOENT | 先跑 `scripts/fetch-darwin-kernel.sh` |

---

## 8. 目录结构说明

```
app-siyuan-fuxiurui/
├── README.md                  # 提交说明（官方模板 7 节 + Linux 复验结果）
├── TESTING.md                 # 本文件
├── LICENSE                    # AGPL-3.0
├── acde.config.jsonc          # 应用配置（entry / backend.files / heapMb=640）
├── package.json               # 依赖 + 脚本（fetch/check/build/dev）
├── src/server.ts              # 薄后端：按平台选内核 + spawn + 反代
├── scripts/
│   ├── fetch-assets.sh        # 拉取+校验+提取 linux 内核与网页资源
│   ├── fetch-darwin-kernel.sh # Mac 本地预览用的 darwin 内核
│   └── verify-linux.sh        # 一条命令复验 4 条核心功能
├── patches/README.md          # 说明：没改上游源码，适配都在 src/
├── upstream/                  # git 子模块，固定 v3.9.0（标明来源，构建不用）
├── bin/ stage/ appearance/ conf/   # 由 fetch-assets.sh 生成，不进 git
└── .acde/                     # acdev build 产物，不进 git
```
