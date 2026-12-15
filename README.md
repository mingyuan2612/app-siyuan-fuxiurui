# SiYuan 思源笔记 for Dopame OS

> 把 SiYuan v3.9.0 完整搬进 Dopame OS：Go 内核作为原生程序随包携带，由一个很薄的 JS 后端拉起并反代，界面用 SiYuan 自带的网页模式。不连任何远程服务，数据落在应用自己的数据目录。

## 原项目

- **名称**：SiYuan / 思源笔记（https://github.com/siyuan-note/siyuan）
- **版本**：`v3.9.0`，commit `b490d02338e40b2e3b48f92120b0db8f63d99c82`（`upstream/siyuan` 子模块固定在此 tag）
- **许可证**：AGPL-3.0（见本目录 `LICENSE`，保留原署名）
- **原架构**：Go 内核（SQLite + SQLCipher + fts5）+ Electron/Tauri 桌面壳；内核自带 HTTP 服务并托管网页

## 改了什么

没有直接改写上游源码，`src/` 是新增的适配层，改动如下：

1. **`src/server.ts`（新增薄后端）**：用 `child_process.spawn` 拉起随包的 Go 内核，再把浏览器请求原样反代给它。原因是 Dopame OS 应用的后端入口是 JS，而 SiYuan 内核是 Go 程序；薄后端让两者对接，不改动内核。
   - 内核选择按 `process.platform`/`process.arch`：linux/x64 → `siyuan-kernel-linux-x86_64`（验收环境），darwin/arm64 → `siyuan-kernel-darwin-arm64`（Mac 本地预览）。对应 `src/server.ts` 的 `pickKernel()`。
   - 内核以 `serve --port 0 --wd <资源目录> --workspace <ACDE_APP_DATA> --mode prod` 启动：数据落到应用数据目录（关掉重开仍在），端口由内核自选后从 stdout 读取，避免固定端口冲突。
2. **去掉桌面壳**：界面直接用内核托管的网页模式（`stage/build/app/`），不再打包 Electron/Tauri 主进程。原因是网页模式已覆盖核心笔记功能，桌面壳在 Dopame OS 里没有意义。
3. **HTML 注入修复层**（同样在 `src/server.ts`，反代时对 HTML 注入 `<style>/<script>`，**不改动思源源码**）：acde runtime 与思源网页模式有几处兼容问题，全部用注入修复，四个注入段分别是：
   - `UI_FIX`：顶栏命中穿透（`#toolbar` 不拦点击）+ 字体宽度（`--b3-font-family-emoji-reset:emojis`，修 runtime 把空格撑成 4.5 倍、字距散架的问题）。
   - `CARET_FIX`：`mouseup` 后若选区落在 DIV 根节点，用 `caretRangeFromPoint` 重落到文本节点；runtime 不画光标时自绘一根 2px 竖条。修「点不出光标/打不出字」。
   - `MENU_FIX`：块标菜单固定弹在 `left:0;top:42` 压住侧边栏，改成跟随最后一次按键坐标并夹进视口。
   - `FOCUS_FIX`：回车与斜杠菜单关闭后 `activeElement` 掉到 `body`，按多个时间点抢回焦点，修「第一个字被吞」。
   - 这些修复由 25 条 E2E 用例守护，见 `TESTING.md`。
4. **pandoc 导出资源**：`acde.config.jsonc` 把 `pandoc/` 列入 `backend.files` 随包携带（导出 PDF/Word 用）。pandoc 主程序 zip 体积大（linux 34M / darwin 40M），不进 git，由 `scripts/` 按需放置；`pandoc-resources/`（模板/lua）随源码进仓库。导出不在核心功能清单里，缺主程序时导出功能降级，不影响笔记主功能。

### 随包的构建产物

- `bin/siyuan-kernel-linux-x86_64`：官方 release `siyuan-3.9.0-linux.tar.gz` 里的纯内核（`resources/kernel/SiYuan-Kernel`），ELF x86-64、static-pie 静态链接，无系统库依赖。
- `bin/siyuan-kernel-darwin-arm64`：本机 `go build -tags "fts5 sqlcipher"` 编译，仅用于 Mac 本地预览。
- `stage/`、`appearance/`：官方 release 的网页构建产物（前端 + 主题资源）。
- `conf/`：内核配置目录。

## 服务

**随包带的（本应用全部自带，无需现场安装）**：

| 服务 | 版本 | 通信方式 |
|---|---|---|
| SiYuan Go 内核 | 3.9.0 | 本机 HTTP：JS 后端反代到 `127.0.0.1:<内核自选端口>`；内核另外占用固定端口 6806 |
| 薄 JS 后端 | 随 acdev SDK | 监听 `PORT`（默认 3000），Dopame OS 运行时通过它加载应用 |
| SQLite + SQLCipher + fts5 | 编进内核 | 数据文件写在 `ACDE_APP_DATA`（应用数据目录），不对外监听 |

**现场安装的**：无。内核是静态链接的，不依赖外部数据库或后台服务；不需要任何 `apt`/`brew` 安装或额外配置。

## 核心功能怎么验

入口：在 Dopame OS 里打开「SiYuan 思源笔记」。以下每条给出**操作步骤 → 应看到什么**；接口验证用 `POST`（SiYuan 的 API 是 POST，GET 会 404）。

界面层的完整回归用仓库自带 E2E：25 条用例真实点击/输入/右键/插图/改图表 option，再回头查 SQLite 确认落盘。一条命令跑完，`25 passed, 0 failed` 即为通过：

```sh
CODEBUDDY_SAFE_DELETE_ENABLED=0 npm run e2e
```

（该开关必须写在命令行最前；高负载下脚本会自动放宽 reload/sql 等待。详见 `TESTING.md`。）

1. **新建笔记本和文档**
   - 操作：点「新建笔记本」，输入名称；打开它，点「新建文档」，输入标题和正文。
   - 接口：`POST /api/notebook/createNotebook {"name":"验收测试本"}` → `code:0`；`POST /api/filetree/createDocWithMd {"notebook":"<id>","path":"/迁移复验文档","markdown":"..."}` → `code:0`。
   - 应看到：笔记本出现在侧栏；`POST /api/notebook/lsNotebooks` 能列出刚建的笔记本；`POST /api/export/exportMdContent {"id":"<docId>"}` 返回包含正文的 Markdown。
   - 备注：全新工作区首次建文档可能瞬时返回 `indexUnavailable`，等索引建好（约 5 秒）重试即可，非缺陷。

2. **用块编辑标题、列表、代码块**
   - 操作：在文档里输入 `# 标题`、`- 列表项`、三反引号代码块；每个段落都是一个可独立编辑的块。
   - 接口：`POST /api/block/insertBlock {"dataType":"markdown","data":"...","parentID":"<docId>"}` → `code:0`。
   - 应看到：标题/列表/代码块按 Markdown 渲染；`POST /api/block/getBlockKramdown {"id":"<blockId>"}` 返回对应块的 kramdown 原文。

3. **用 `((` 引用另一篇文档的块，反链里出现**
   - 操作：先建「被引用文档」，在另一篇文档里输入 `((` 选中它完成引用；打开被引用文档看「反链」面板。
   - 接口：`POST /api/block/insertBlock {"data":"引用测试 ((<被引用文档ID>))",...}` → `code:0`，kramdown 里可见 `((<id>))`；`POST /api/ref/getBacklink2 {"id":"<被引用文档ID>","k":"","mk":"","keyword":""}` → `code:0`。
   - 应看到：`backlinks` 里出现引用它的那篇文档，`linkRefsCount` ≥ 1。

4. **全文搜索找到内容**
   - 操作：在文档写一段带独特关键字的正文，等索引建好，用全局搜索框搜该关键字。
   - 接口：`POST /api/search/fullTextSearchBlock {"query":"ABCXYZ","method":0}` → `code:0`。
   - 应看到：`data.blocks` 里命中该块，`content` 含 `<mark>ABCXYZ</mark>`。
   - 备注：fts5 索引是异步的，首次写完等约 8 秒再搜。

**数据不丢（优秀项）**：建好笔记本/文档后完全退出应用再打开，`lsNotebooks` 仍能列出、搜索仍能命中——数据写在 `ACDE_APP_DATA`，不在内存里。

## Linux 内核复验（在 Linux x86_64 环境实跑）

验收环境是 Linux x86_64，跑的是 `siyuan-kernel-linux-x86_64`。本机（Mac M1）只能验 darwin 内核，因此**额外用 Docker 的 `linux/amd64` 仿真跑了一遍真正的 Linux x86-64 内核**，逐项复验，结果如下：

- 环境：`docker run --platform linux/amd64 alpine:3.20`（本机 Docker Desktop 29.1.3，Apple M1 通过 Rosetta 仿真 x86-64）
- 内核日志：`arch [amd64]`、`os [alpine]`、`database [ver=202612050001]`、`kernel booted`
- 启动方式：`/kernel serve --port 16806 --wd /siyuan --workspace /data --mode prod`，配 `SIYUAN_ACCESS_AUTH_CODE_BYPASS=true`（仅测试仿真用；正式包由 Dopame OS 提供本地访问，无需此变量）

| 验收项 | 复验结果 |
|---|---|
| 网页入口 `GET /stage/build/app/` | HTTP 200 |
| ① 列/建笔记本 | `lsNotebooks` `code:0`；`createNotebook` `code:0`，`lsNotebooks` 列出「验收测试本」 |
| ① 建文档 | `createDocWithMd` `code:0`，`exportMdContent` 返回完整标题+正文 |
| ② 块编辑/插入 | `insertBlock` `code:0`，`getBlockKramdown` 返回原文 |
| ③ `((` 引用与反链 | 引用块写入成功；`getBacklink2` 返回引用它的文档，`linkRefsCount:1` |
| ④ 全文搜索 | `fullTextSearchBlock` 命中，正文含 `<mark>ABCXYZ</mark>` |
| 数据不丢 | 容器 stop→start 后笔记本仍在、搜索仍命中 |

> 说明：这是用 Docker 的 Linux x86-64 仿真环境做的内核级复验，等价于「在一台 Linux x86_64 机器上只带这个内核和随包资源跑起来」。若可在官方 Q20 测试镜像（`logs/star-hunter-rehearsal/release/dist/iso/`，账号 `tester`/`dopame-dev`）中复验，按上面同样的 `POST` 接口逐条点即可，预期结果一致。

## 新功能

无新增业务功能。相对原桌面版的两点适配（按平台选内核、网页模式）在「改了什么」里说明，不是新功能。

## 总管

当前未声明 `actions`，「总管能调用/能操作」两项加分未做。核心功能清单里的笔记操作需要走界面控件，后续可在 `acde.config.jsonc` 声明 `actions`、页面用 `acde:actions` 登记处理函数后补上。

## AI 工具

- WorkBuddy（Claude / Hy）：用于阅读源码与官方构建链、编写薄后端 `src/server.ts`、配置 `acde.config.jsonc`、编写本文档；Linux 内核复验脚本与结果分析也由其完成。
- 四个注入修复段的思路是 AI 辅助定位、人工逐帧点测确认；25 条 E2E 用例由 AI 生成框架、人工补充真实交互断言后固定下来。
- 未使用需要密钥的第三方接口。
