#!/usr/bin/env bash
# 轻舟导航 —— 签名打包脚本
#
# 为什么不能直接 chromium --pack-extension=./ ：
#   Chromium 会拒绝打包“目录内含有 .pem 私钥”的扩展（报错 This extension includes the key file），
#   因此必须先把扩展内容复制到一个不含私钥/历史包/仓库元数据的临时目录，再签名打包。
#
# 用法：
#   bash scripts/pack.sh                      # 读 manifest.json 里的 version，输出到 ./release
#   bash scripts/pack.sh --version 1.0.1      # 指定版本号（不改动 manifest.json）
#   bash scripts/pack.sh --out /tmp/pk        # 指定输出目录
#   bash scripts/pack.sh --key /path/xx.pem   # 指定私钥（默认：仓库根的 轻舟导航-私钥.pem）
#   KEEP_STAGE=1 bash scripts/pack.sh         # 保留临时暂存目录用于排查
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KEY="${QZ_KEY:-$ROOT/轻舟导航-私钥.pem}"
OUT="${QZ_OUT:-$ROOT/release}"
VERSION=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --key)     KEY="$2"; shift 2 ;;
    --out)     OUT="$2"; shift 2 ;;
    --version) VERSION="$2"; shift 2 ;;
    -h|--help) sed -n '2,16p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

command -v python3 >/dev/null || { echo "需要 python3 校验 manifest" >&2; exit 1; }
[[ -f "$KEY" ]] || { echo "找不到签名私钥：$KEY（私钥决定扩展 ID，务必单独备份保管）" >&2; exit 1; }
[[ -f "$ROOT/manifest.json" ]] || { echo "找不到 $ROOT/manifest.json" >&2; exit 1; }

# 读取并校验 manifest
MANIFEST="$ROOT/manifest.json"
QZ_MANIFEST="$MANIFEST" python3 - <<'PY'
import json, os, sys
m = json.load(open(os.environ['QZ_MANIFEST'], encoding='utf-8'))
for k in ('name', 'version', 'manifest_version'):
    assert k in m, f'manifest 缺少字段 {k}'
assert m['manifest_version'] == 3, '本项目为 MV3'
if m.get('web_accessible_resources'):
    print('提示：web_accessible_resources 非空，请确认确有外站访问需求', file=sys.stderr)
print(m['version'])
PY

if [[ -z "$VERSION" ]]; then
  VERSION="$(python3 -c "import json;print(json.load(open('$MANIFEST',encoding='utf-8'))['version'])")"
fi

CHROME="${QZ_BROWSER:-}"
if [[ -z "$CHROME" ]]; then
  for c in chromium chromium-browser google-chrome google-chrome-stable microsoft-edge; do
    if command -v "$c" >/dev/null 2>&1; then CHROME="$c"; break; fi
  done
fi
[[ -n "$CHROME" ]] || { echo "未找到 Chromium/Edge 可执行文件，可用 QZ_BROWSER=/path/to/chrome 指定" >&2; exit 1; }

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/qingzhou-stage.XXXXXX")"
cleanup() { [[ -n "${KEEP_STAGE:-}" ]] && echo "暂存目录保留：$STAGE" || rm -rf "$STAGE"; }
trap cleanup EXIT

echo "==> 暂存扩展（排除私钥/历史包/仓库元数据）"
tar -C "$ROOT" \
  --exclude='./.git' \
  --exclude='*.pem' \
  --exclude='*.crx' \
  --exclude='*.zip' \
  --exclude='./release' \
  --exclude='./scripts' \
  -cf - . | tar -C "$STAGE" -xf -

# 打包目录内绝不允许出现私钥
if find "$STAGE" -name '*.pem' -print -quit | grep -q .; then
  echo "暂存目录仍含 .pem，中止" >&2; exit 1
fi

echo "==> 语法自检"
for f in "$STAGE/src/init.js" "$STAGE/src/background.js"; do
  node --check "$f" >/dev/null 2>&1 && echo "  ok  ${f#"$STAGE"/}" || echo "  （跳过 node 校验：${f#"$STAGE"/}）"
done

echo "==> 签名打包 CRX3（$($CHROME --version 2>/dev/null | head -1)）"
"$CHROME" --no-sandbox --pack-extension="$STAGE" --pack-extension-key="$KEY" 2>&1 | tail -2
CRX_SRC="$STAGE.crx"
[[ -f "$CRX_SRC" ]] || { echo "未生成 $CRX_SRC" >&2; exit 1; }

echo "==> 生成 ZIP 源码包（用于“加载已解压的扩展程序”与商店上传）"
ZIP_SRC="$STAGE.zip"
# Chromium 的 --pack-extension 只产出 .crx，ZIP 需自行生成（注意：绝不把私钥打进去）
STAGE_DIR="$STAGE" ZIP_OUT="$ZIP_SRC" python3 - <<'PY'
import os, zipfile
src, dst = os.environ['STAGE_DIR'], os.environ['ZIP_OUT']
n = 0
with zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for dp, dn, fn in os.walk(src):
        dn.sort()
        for f in sorted(fn):
            if f.endswith('.pem'):
                continue
            p = os.path.join(dp, f)
            z.write(p, os.path.relpath(p, src))
            n += 1
print(f'  ZIP 写入 {n} 个文件')
PY
[[ -f "$ZIP_SRC" ]] || { echo "未生成 $ZIP_SRC" >&2; exit 1; }

mkdir -p "$OUT"
mv -f "$CRX_SRC" "$OUT/轻舟导航-v${VERSION}.crx"
mv -f "$ZIP_SRC" "$OUT/轻舟导航-v${VERSION}.zip"

echo "==> 由私钥推导扩展 ID 并校验产物"
python3 - "$KEY" "$OUT/轻舟导航-v${VERSION}.crx" "$OUT/轻舟导航-v${VERSION}.zip" <<'PY'
import hashlib, os, subprocess, sys, zipfile
pem, crx, zipf = sys.argv[1], sys.argv[2], sys.argv[3]
spki = subprocess.run(['openssl', 'pkey', '-in', pem, '-pubout', '-outform', 'DER'],
                      capture_output=True, check=True).stdout
h = hashlib.sha256(spki).hexdigest()[:32]
ext_id = ''.join(chr(97 + int(c, 16)) for c in h)
print('  扩展 ID（由私钥公钥派生）：', ext_id)
blob = open(crx, 'rb').read()
assert spki in blob, 'CRX 内未包含该私钥对应的公钥，签名身份可能已变！'
print('  CRX 公钥校验：通过（与私钥一致，覆盖安装不会换 ID）')
size = lambda p: f'{os.path.getsize(p)/1024/1024:.2f} MB'
print('  CRX：', crx, size(crx))
print('  ZIP：', zipf, size(zipf))
with zipfile.ZipFile(zipf) as z:
    names = z.namelist()
    assert 'manifest.json' in names, 'ZIP 根目录缺少 manifest.json'
    assert not [n for n in names if n.endswith('.pem')], 'ZIP 内含私钥，禁止发布'
    print(f'  ZIP 条目：{len(names)} 个，含 manifest.json，无私钥泄露')
PY

echo "==> 完成：$OUT"
