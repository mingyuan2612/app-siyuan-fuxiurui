#!/usr/bin/env bash
# 仅用于 Mac M1 本地 acdev dev 预览：编译 darwin-arm64 内核。
# Dopame OS 验收用的是 linux-x86_64 内核（由 fetch-assets.sh 拉取），与这里无关。
# 用法：bash scripts/fetch-darwin-kernel.sh
#
# 行为：每次运行都从 upstream/kernel 源码重新编译，不复用旧二进制。
# 这样可以确保本地预览的内核始终是最新源码构建的。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
DEST="bin/siyuan-kernel-darwin-arm64"
KERNEL_SRC="upstream/kernel"

# 前置检查：需要完整源码和 Go 工具链
if [ ! -f "$KERNEL_SRC/go.mod" ] || [ ! -f "$KERNEL_SRC/main.go" ]; then
  echo "[darwin] 缺少内核源码 $KERNEL_SRC（go.mod/main.go）。" >&2
  echo "[darwin] 请先执行：git submodule update --init upstream" >&2
  exit 1
fi
if ! command -v go >/dev/null 2>&1; then
  echo "[darwin] 未找到 Go 工具链，无法编译。请先安装 Go（brew install go）。" >&2
  exit 1
fi

# 编译到临时文件，成功后原子替换，避免中途失败破坏已有可用内核
mkdir -p "$(dirname "$DEST")"
TMP="$(mktemp "$ROOT/bin/.siyuan-kernel-darwin-arm64.XXXXXX")"
trap 'rm -f "$TMP"' EXIT

echo "[darwin] 从源码重新编译 darwin-arm64 内核（每次运行都编译）..."
echo "[darwin]   源码目录: $KERNEL_SRC"
echo "[darwin]   目标文件: $DEST"
(
  cd "$KERNEL_SRC"
  GOTOOLCHAIN=auto go build -tags "fts5 sqlcipher" -ldflags "-s -w" -o "$TMP" .
)

chmod +x "$TMP"
mv -f "$TMP" "$DEST"
trap - EXIT

echo "[darwin] 编译完成: $(ls -lh "$DEST" | awk '{print $5}')"
file -b "$DEST" | head -1
