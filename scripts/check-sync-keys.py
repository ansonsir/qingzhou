"""静态防漂移：src/qzsync.js 的键清单必须与 home.js 的实际导出逻辑一致。
若日后有人改了导出字段而忘了同步引擎，这里会立刻报错。"""
import re
import sys
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
h = open(os.path.join(ROOT, 'dist/assets/home.fc4a5ef8.1796000079383.js'), encoding='utf-8', errors='ignore').read()
q = open(os.path.join(ROOT, 'src/qzsync.js'), encoding='utf-8').read()


def arr(name, src):
    i = src.find(name)
    if i < 0:
        return None
    j = src.find('[', i)
    d = 0
    k = j
    while k < len(src):
        if src[k] == '[':
            d += 1
        elif src[k] == ']':
            d -= 1
            if d == 0:
                break
        k += 1
    return re.findall(r"['\"]([^'\"]+)['\"]", src[j:k + 1])


ks = arr('const KS=', h)
kn = arr('KN=', h)
ls_state = arr('var LS_STATE =', q)
ls_raw = arr('var LS_RAW =', q)
top = arr('var TOP_KEYS =', q)

fail = []
if not (ks and kn and ls_state and ls_raw and top):
    print('  ✗ 无法解析键清单（home.js 或 qzsync.js 结构变化）')
    sys.exit(1)

sync_all = set(ls_state) | set(ls_raw)
app_all = set(ks) | set(kn)
missing = sorted(app_all - sync_all)
extra = sorted(sync_all - app_all)

# 顶层分类键应在导出字面量里出现
export_body = h[h.find('const e={'):h.find('localState:') + 12] if 'const e={' in h else ''
top_missing = [k for k in top if k not in ('format', 'version', 'appName', 'backupTime') and (k + ':') not in export_body and ('"%' + k) not in export_body]

print(f"  ✓ 键清单可比对：home KS={len(ks)} KN={len(kn)} | 引擎 LS={len(sync_all)} 顶层={len(top)}")
if missing:
    fail.append(f'导出用到但引擎未同步的键：{missing}')
if extra:
    fail.append(f'引擎多出的未知键：{extra}')
if top_missing:
    fail.append(f'顶层分类在导出体里找不到：{top_missing}')
if fail:
    for f in fail:
        print('  ✗ ' + f)
    sys.exit(1)
print('  ✓ 同步引擎与导出逻辑键清单完全一致（无遗漏、无夹带）')
sys.exit(0)
