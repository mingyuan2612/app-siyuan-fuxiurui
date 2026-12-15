# patches/

本迁移 **没有对 SiYuan 上游源码打补丁**。

原因：SiYuan 内核自带 HTTP 服务并托管网页（`stage/`），迁移所需的全部适配都在应用层完成，不需要改内核源码：

- **平台选择内核**：在 `src/server.ts` 的 `pickKernel()` 里按 `process.platform/arch` 选 linux-x86_64 或 darwin-arm64 内核，不改内核。
- **工作空间路径**：通过启动参数 `--workspace` 指向 `ACDE_APP_DATA`，不改内核。
- **去掉桌面壳**：不打包 Electron，直接用内核托管的网页模式，不改内核。
- **反代**：薄 JS 后端把浏览器请求原样反代给内核，不改内核。

所以 `upstream/` 只是作为 git 子模块固定在 `v3.9.0`（commit `b490d02338e40b2e3b48f92120b0db8f63d99c82`），用来标明原项目版本与来源，构建时并不从源码编译——内核与网页资源由 `scripts/fetch-assets.sh` 从官方 release 拉取并校验 SHA256。

如果以后需要改内核行为，按「一个补丁一件事」放 `.patch` 文件到这里，并在 README 的「改了什么」里对应说明。
