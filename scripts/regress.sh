#!/usr/bin/env bash
# 轻舟导航 —— 全量自检：静态检查 + 运行时冒烟回归
#
#   bash scripts/regress.sh            # 静态 + 运行时
#   bash scripts/regress.sh --static   # 只跑静态（无需浏览器）
#   bash scripts/regress.sh --runtime  # 只跑运行时冒烟
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
fail=0
hr(){ printf '%s\n' "----------------------------------------------------------------"; }
pass(){ printf '  \033[32m✓\033[0m %s\n' "$1"; }
bad(){ printf '  \033[31m✗\033[0m %s\n' "$1"; fail=1; }

MODE="${1:-all}"
if [ "$MODE" = "--runtime" ]; then
  hr; echo "运行时冒烟（Chromium + CDP）"; hr
  node scripts/smoke.mjs "${@:2}"; exit $?
fi
if [ "$MODE" != "--static" ]; then MODE=all; fi

hr; echo "静态检查"; hr

# 1) JS 语法
for f in src/qzsync.js src/init.js src/background.js dist/assets/index.92d6e19e.*.js dist/assets/app.93158b06.*.js dist/assets/home.fc4a5ef8.*.js dist/assets/onlineMall.*.js; do
  for g in $f; do
    cp "$g" /tmp/qz-check.$([ "${g##*.}" = js ] && echo mjs)
    if node --check /tmp/qz-check.mjs >/dev/null 2>&1; then pass "语法 $g"; else bad "语法 $g"; fi
    rm -f /tmp/qz-check.mjs
  done
done

# 2) manifest 结构与收紧项
python3 - <<'PY' || fail=1
import json, sys
m = json.load(open('manifest.json', encoding='utf-8'))
csp = m['content_security_policy']['extension_pages']
checks = [
    ('manifest_version == 3', m.get('manifest_version') == 3),
    ('web_accessible_resources 已清空', m.get('web_accessible_resources', []) == []),
    ("CSP 含 worker-src 'self'", "worker-src 'self'" in csp),
    ("CSP 无 blob:/unsafe-eval", 'blob:' not in csp and 'unsafe-eval' not in csp),
    ('声明 minimum_chrome_version', bool(m.get('minimum_chrome_version'))),
    ('background.service_worker 就位', m.get('background', {}).get('service_worker') == 'src/background.js'),
    ('权限最小化（无 unlimitedStorage/notifications）', not ({'unlimitedStorage','notifications'} & set(m.get('permissions', [])))),
]
bad = 0
for name, okv in checks:
    print(f"  {'\033[32m✓\033[0m' if okv else '\033[31m✗\033[0m'} manifest · {name}")
    bad |= (not okv)
sys.exit(1 if bad else 0)
PY

# 3) 产物内所有 /dist/assets/ 引用必须真实存在（这一条能抓住整类“缺图”缺陷）
python3 - <<'PY' || fail=1
import re, os, glob, sys
missing, total = [], 0
for f in glob.glob('dist/assets/*.js') + glob.glob('src/*.js') + glob.glob('dist/*.html'):
    t = open(f, encoding='utf-8', errors='ignore').read()
    for m in re.finditer(r'/dist/assets/([A-Za-z0-9_.@%-]+\.(?:svg|png|jpg|jpeg|gif|ico|webp|woff2?|ttf|css|js))', t):
        total += 1
        p = 'dist/assets/' + m.group(1)
        if not os.path.isfile(p):
            missing.append((f.split('/')[-1][:30], m.group(1)))
uniq = sorted(set(missing))
if uniq:
    for f, n in uniq[:12]:
        print(f'  \033[31m✗\033[0m 资源缺失 {n}  ← {f}')
    print(f'  共 {len(uniq)} 个缺失引用（总引用 {total}）')
    sys.exit(1)
print(f'  \033[32m✓\033[0m 资源存在性 · {total} 处 /dist/assets 引用全部命中真实文件')
PY

# 4) 站点库健康：条目数与 url 唯一性
python3 - <<'PY' || fail=1
import json, sys
s = open('dist/assets/onlineMall.cb254f90.1796000079383.js', encoding='utf-8').read()
h = 'const DB=['; i = s.index(h) + len(h) - 1
d = 0; j = i
while True:
    if s[j] == '[': d += 1
    elif s[j] == ']':
        d -= 1
        if d == 0: break
    j += 1
db = json.loads(s[i:j+1])
urls = [e['url'].rstrip('/') for e in db]
ids = [e['id'] for e in db]
ok = len(db) == len(set(urls)) == len(set(ids)) and ids == sorted(ids)
print(f"  {'\033[32m✓\033[0m' if ok else '\033[31m✗\033[0m'} 站点库 · {len(db)} 条，url/id 唯一且未重编号")
sys.exit(0 if ok else 1)
PY

# 5) SVG 合法性
python3 - <<'PY' || fail=1
import glob, sys
from xml.dom import minidom
bad = []
for f in glob.glob('dist/assets/*.svg'):
    try:
        if minidom.parse(f).documentElement.tagName != 'svg': bad.append(f)
    except Exception: bad.append(f)
print(f"  {'\033[32m✓\033[0m' if not bad else '\033[31m✗\033[0m'} SVG 合法性 · {len(glob.glob('dist/assets/*.svg'))} 个文件"
      + ('' if not bad else '，异常：' + ', '.join(bad[:5])))
sys.exit(1 if bad else 0)
PY

# 6) 同步引擎与导出逻辑的键清单一致性（防漂移）
python3 scripts/check-sync-keys.py || fail=1

# 7) 权限手势守卫：chrome.permissions.request 之前不得出现 await（否则用户手势被消耗，静默拒绝）
python3 - <<'PYEOF' || fail=1
import re, sys
src = open('src/qzsync.js', encoding='utf-8').read()
i = src.find('function requestOrigin')
j = src.find('\n  }', i)
body = src[i:j]
req = body.find('chrome.permissions.request')
assert req > 0, '未找到 chrome.permissions.request'
head = body[:req]
bad = re.search(r'\bawait\b', head)
print(('  \033[31m✗\033[0m 权限申请前有 await，会因失去用户手势被静默拒绝' if bad
       else '  \033[32m✓\033[0m 权限申请在手势内同步发起（request 前无 await）'))
sys.exit(1 if bad else 0)
PYEOF
python3 - <<'PYEOF' || fail=1
import json, sys
m = json.load(open('manifest.json', encoding='utf-8'))
ok = 'optional_host_permissions' in m and 'optional_permissions' not in m
print(('  \033[32m✓\033[0m MV3 主机权限走 optional_host_permissions'
       if ok else '  \033[31m✗\033[0m MV3 应使用 optional_host_permissions 声明可选主机权限'))
sys.exit(0 if ok else 1)
PYEOF

# 8) 仓库卫生：源码目录内不得有私钥
if ls dist src icon manifest.json 2>/dev/null | grep -qi '\.pem$' || find dist src icon -name '*.pem' 2>/dev/null | grep -q .; then
  bad 'dist/src/icon 内发现 .pem 私钥'
else
  pass '仓库卫生 · 打包目录内无私钥'
fi

if [ "$MODE" = "all" ]; then
  hr; echo "运行时冒烟（Chromium + CDP）"; hr
  node scripts/smoke.mjs || fail=1
fi

hr
if [ "$fail" -eq 0 ]; then echo "全部通过 ✅"; else echo "存在失败项 ❌"; fi
exit $fail
