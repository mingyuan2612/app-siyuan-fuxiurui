#!/usr/bin/env bash
# 拉取 SiYuan v3.9.0 官方发布包，校验 SHA256，提取内核与网页资源到工作目录。
# 内核 143M/171M 超过 GitHub 单文件 100MB 限制，不能进仓库，故用本脚本按需拉取。
# 用法：bash scripts/fetch-assets.sh [--force]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

VERSION="3.9.0"
TARBALL="siyuan-${VERSION}-linux.tar.gz"
URL="https://github.com/siyuan-note/siyuan/releases/download/v${VERSION}/${TARBALL}"
# 官方 SHA256SUMS.txt 中 siyuan-3.9.0-linux.tar.gz 的校验值
EXPECTED_SHA="dc0dcc6137604942661d53d03fc82a085825b54fc7d36f0e3f267e0fecb4bf8c"
CACHE=".cache/${TARBALL}"
FORCE="${1:-}"

mkdir -p .cache bin stage appearance conf

# 1) 拿到 tarball：若工作区 upstream/ 已有同一份则直接复用，省流量
if [ ! -f "$CACHE" ]; then
  LOCAL_TAR="../upstream/${TARBALL}"
  if [ -f "$LOCAL_TAR" ]; then
    echo "[fetch] 复用本地已有 tarball: $LOCAL_TAR"
    cp "$LOCAL_TAR" "$CACHE"
  else
    echo "[fetch] 从 GitHub release 下载 $URL (约 272MB)"
    curl -fL --retry 3 --connect-timeout 30 -o "$CACHE" "$URL"
  fi
fi

# 2) 校验 SHA256（防止下载到损坏或被篡改的包）
ACTUAL_SHA="$(shasum -a 256 "$CACHE" | awk '{print $1}')"
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  echo "[fetch] SHA256 不匹配！期望 $EXPECTED_SHA，实际 $ACTUAL_SHA" >&2
  echo "[fetch] 删除损坏文件，请重试或使用 --force 重新下载" >&2
  rm -f "$CACHE"
  exit 1
fi
echo "[fetch] SHA256 校验通过: $ACTUAL_SHA"

# 3) 只从 tarball 解压需要的文件（内核 + stage + appearance），跳过 Electron/pandoc 等无用大件
#    注意：stage/build/export 是导出模块（不在核心功能清单里），且部分公司/沙箱环境会拦截
#    该目录里的打包 JS；用 --exclude 直接不解压它，包体也更小。
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
echo "[fetch] 解压 ${TARBALL}（排除 export 导出模块）..."
tar xzf "$CACHE" -C "$TMP" \
  --exclude="*/stage/build/export/*" \
  --exclude="*/stage/build/export"
RES="$TMP/siyuan-${VERSION}-linux/resources"

if [ ! -f "$RES/kernel/SiYuan-Kernel" ]; then
  echo "[fetch] 发布包结构异常：找不到 resources/kernel/SiYuan-Kernel" >&2
  exit 1
fi

# Linux x86_64 内核 —— Dopame OS 验收环境用（static-pie，无系统依赖）
cp "$RES/kernel/SiYuan-Kernel" bin/siyuan-kernel-linux-x86_64
chmod +x bin/siyuan-kernel-linux-x86_64

# 网页资源：内核自带 HTTP 服务会托管它们
rsync -a --exclude="build/export" "$RES/stage/" stage/
rsync -a "$RES/appearance/" appearance/

echo "[fetch] 完成："
ls -lh bin/siyuan-kernel-linux-x86_64
echo "  stage:     $(find stage -type f | wc -l | tr -d ' ') 个文件"
echo "  appearance: $(find appearance -type f | wc -l | tr -d ' ') 个文件"
echo ""
echo "[fetch] 如需在 Mac M1 本地 acdev dev 预览，还需 darwin-arm64 内核（本仓库不含，见 TESTING.md）"
