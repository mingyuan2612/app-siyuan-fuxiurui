#!/usr/bin/env bash
# 在 Linux x86_64 环境复验内核与 4 条核心功能。
# 本机若是 Apple M1/M2，用 Docker 的 --platform linux/amd64 仿真 x86-64（需 Docker Desktop）。
# 若你已在 Dopame OS / 一台真 Linux x86_64 机器上，直接用「方式 B」手测（见 TESTING.md）。
# 用法：bash scripts/verify-linux.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
KERNEL="$ROOT/bin/siyuan-kernel-linux-x86_64"
PORT=16806
NAME="siyuan-verify-$$"

if [ ! -f "$KERNEL" ]; then
  echo "[verify] 缺少 Linux 内核，请先运行: bash scripts/fetch-assets.sh" >&2
  exit 1
fi
if ! command -v docker >/dev/null 2>&1; then
  echo "[verify] 未找到 docker，请先安装 Docker Desktop" >&2
  exit 1
fi

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

echo "[verify] 启动 Linux x86_64 内核容器 (docker --platform linux/amd64)..."
docker run -d --name "$NAME" --platform linux/amd64 \
  -p "${PORT}:${PORT}" \
  -e SIYUAN_ACCESS_AUTH_CODE_BYPASS=true \
  -v "$KERNEL:/kernel:ro" \
  -v "$ROOT/stage:/siyuan/stage:ro" \
  -v "$ROOT/appearance:/siyuan/appearance:ro" \
  alpine:3.20 \
  sh -c "mkdir -p /data && /kernel serve --port ${PORT} --wd /siyuan --workspace /data --mode prod" \
  >/dev/null 2>&1

# 等待内核就绪（最多 40 秒）
echo -n "[verify] 等待内核启动 "
ok=0
for i in $(seq 1 40); do
  code=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${PORT}/stage/build/app/" 2>/dev/null || echo 000)
  if [ "$code" = "200" ]; then ok=1; echo "就绪"; break; fi
  echo -n "."
  sleep 1
done
if [ "$ok" != "1" ]; then
  echo " 失败（超时）" >&2
  docker logs "$NAME" 2>&1 | tail -20 >&2
  exit 1
fi

A="http://127.0.0.1:${PORT}"
post() { curl -s -X POST "$A$1" -H 'Content-Type: application/json' -d "$2"; }
pass=0; fail=0
check() { # check <名称> <响应> <期望code>
  local name="$1" resp="$2" want="$3" got
  got=$(printf '%s' "$resp" | python3 -c "import sys,json; print(json.load(sys.stdin).get('code'))" 2>/dev/null || echo parse_err)
  if [ "$got" = "$want" ]; then echo "  PASS  $name (code=$got)"; pass=$((pass+1));
  else echo "  FAIL  $name (code=$got, want=$want) resp=${resp:0:120}"; fail=$((fail+1)); fi
}

echo "[verify] 架构确认:"
docker exec "$NAME" sh -c 'echo "  uname=$(uname -m)"' 2>/dev/null || true
docker logs "$NAME" 2>&1 | grep -E "arch \[|workspace directory|kernel booted" | sed 's/^/  /' || true

echo "[verify] 核心功能 1/4：建/列笔记本"
NB=$(post /api/notebook/createNotebook '{"name":"验收测试本"}')
check "createNotebook" "$NB" 0
BOX=$(printf '%s' "$NB" | python3 -c "import sys,json; print(json.load(sys.stdin)['data']['notebook']['id'])" 2>/dev/null || echo "")
[ -n "$BOX" ] && echo "  PASS  notebook id=$BOX" || { echo "  FAIL  取 notebook id"; fail=$((fail+1)); }

echo "[verify] 核心功能 2/4：建文档 + 块编辑"
sleep 3
DOC=$(post /api/filetree/createDocWithMd "{\"notebook\":\"$BOX\",\"path\":\"/迁移复验文档\",\"markdown\":\"# 迁移复验标题\n\n搜索关键字 ABCXYZ\"}")
check "createDocWithMd" "$DOC" 0
DOCID=$(printf '%s' "$DOC" | python3 -c "import sys,json; print(json.load(sys.stdin).get('data',''))" 2>/dev/null || echo "")
sleep 2
BLK=$(post /api/block/insertBlock "{\"dataType\":\"markdown\",\"data\":\"引用块测试\",\"parentID\":\"$DOCID\"}")
check "insertBlock" "$BLK" 0

echo "[verify] 核心功能 3/4：(( 引用与反链"
D2=$(post /api/filetree/createDocWithMd "{\"notebook\":\"$BOX\",\"path\":\"/被引用文档\",\"markdown\":\"# 被引用文档\n\n被引用内容。\"}")
D2ID=$(printf '%s' "$D2" | python3 -c "import sys,json; print(json.load(sys.stdin).get('data',''))" 2>/dev/null || echo "")
REF=$(post /api/block/insertBlock "{\"dataType\":\"markdown\",\"data\":\"(( ${D2ID} ))\",\"parentID\":\"$DOCID\"}")
check "insertBlock(ref)" "$REF" 0
sleep 3
BL=$(post /api/ref/getBacklink2 "{\"id\":\"$D2ID\",\"k\":\"\",\"mk\":\"\",\"keyword\":\"\"}")
got=$(printf '%s' "$BL" | python3 -c "import sys,json; d=json.load(sys.stdin); print('yes' if d.get('code')==0 and d.get('data',{}).get('linkRefsCount',0)>=1 else 'no')" 2>/dev/null || echo no)
if [ "$got" = "yes" ]; then echo "  PASS  反链命中 (linkRefsCount>=1)"; pass=$((pass+1)); else echo "  FAIL  反链未命中: ${BL:0:160}"; fail=$((fail+1)); fi

echo "[verify] 核心功能 4/4：全文搜索"
sleep 8
SRCH=$(post /api/search/fullTextSearchBlock '{"query":"ABCXYZ","method":0}')
hit=$(printf '%s' "$SRCH" | python3 -c "import sys,json; d=json.load(sys.stdin); print(len(d.get('data',{}).get('blocks',[])))" 2>/dev/null || echo 0)
if [ "$hit" -ge 1 ]; then echo "  PASS  搜索命中 $hit 块"; pass=$((pass+1)); else echo "  FAIL  搜索未命中: ${SRCH:0:160}"; fail=$((fail+1)); fi

echo "[verify] 数据不丢：重启容器后复查"
docker stop "$NAME" >/dev/null 2>&1 && docker start "$NAME" >/dev/null 2>&1
sleep 12
NB2=$(post /api/notebook/lsNotebooks '{}')
n=$(printf '%s' "$NB2" | python3 -c "import sys,json; print(len(json.load(sys.stdin).get('data',{}).get('notebooks',[])))" 2>/dev/null || echo 0)
if [ "$n" -ge 1 ]; then echo "  PASS  重启后笔记本仍在 ($n 个)"; pass=$((pass+1)); else echo "  FAIL  重启后数据丢失"; fail=$((fail+1)); fi

echo ""
echo "[verify] 结果: $pass 项通过, $fail 项失败"
[ "$fail" -eq 0 ]
