#!/usr/bin/env node
/**
 * 轻舟导航 —— 扩展运行时冒烟回归（零依赖，Node ≥ 22 全局 WebSocket）
 *
 *   node scripts/smoke.mjs                     # 自动启动 headless Chromium 跑全量断言
 *   node scripts/smoke.mjs --keep              # 保留临时 profile 与日志便于排查
 *   node scripts/smoke.mjs --ext /tmp/unzipped # 改测打包产物解包后的目录
 *   node scripts/smoke.mjs --only icons,todo   # 只跑指定用例
 *   QZ_BROWSER=/usr/bin/chromium node scripts/smoke.mjs
 *
 * 覆盖：首屏挂载 / 图标零缺失 / 待办字段规范化 / 记事本无 [object Object] /
 *       全量备份导出→抹键→导入往返 / Alt+W 免刷新换壁纸 / 壁纸上传 draft 持久化 /
 *       游戏中心离线提示 / 便签+倒数重渲染（守 dynamicProps 缺失导致的 Vue 崩溃）/
 *       Ctool 卡片三档形态（无按钮磁贴、渐变+鎏金、无裁切） /
 *       云同步引擎默认关闭 + 同步设置页无 CSP 违规 /
 *       本地资源零失败 / 未捕获异常为零
 * 退出码：0 全通过；1 有失败；2 环境或启动问题
 */
import { mkdtempSync, rmSync, writeFileSync, createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 注意：不能用 new URL(import.meta.url).pathname —— 含非 ASCII 的目录会被 URL 编码，
// 导致 --load-extension 指向不存在的路径、扩展静默不加载。必须用 fileURLToPath。
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const KEEP = argv.includes('--keep');
const ONLY = (arg('only', '') || '').split(',').filter(Boolean);
// 默认自检工作区；--ext <目录> 可自检“打包产物解包后的目录”，确保发出去的东西本身能跑
const ROOT = path.resolve(arg('ext', path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')));
let PORT = Number(arg('port', 0));   // 0 = 让 Chrome 自选空闲端口，避免与残留实例串台
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const BROWSERS = [process.env.QZ_BROWSER, 'chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable', 'microsoft-edge'].filter(Boolean);
async function which(cmd) {
  if (cmd.startsWith('/')) return cmd;
  return new Promise(res => { const p = spawn('which', [cmd]); let o = ''; p.stdout.on('data', d => o += d); p.on('close', () => res(o.trim() || null)); });
}

let BIN = null;
for (const b of BROWSERS) { const w = await which(b); if (w) { BIN = w; break; } }
if (!BIN) { console.error('✗ 未找到 Chromium/Chrome/Edge，可用 QZ_BROWSER=/path/to/browser 指定'); process.exit(2); }

const profile = mkdtempSync(path.join(tmpdir(), 'qz-smoke-'));
const killAll = async () => {
  try { chrome.kill('SIGKILL'); } catch { }
  await sleep(1200);
  if (KEEP) return;
  for (let i = 0; i < 4; i++) { try { rmSync(profile, { recursive: true, force: true }); return; } catch (e) { if (i === 3) console.log('（临时 profile 未能删除，可手动清理：' + profile + '）'); else await sleep(1000); } }
};
process.on('exit', () => { try { chrome.kill('SIGKILL'); } catch { } });
const logFile = path.join(profile, 'browser.log');
const CHROME_ARGS = ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  `--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`, 'about:blank'];
if (process.env.QZ_DEBUG) console.log('launch:', BIN, CHROME_ARGS.join(' '));
const chrome = spawn(BIN, CHROME_ARGS, { stdio: ['ignore', 'ignore', 'pipe'] });
chrome.stderr.on('data', (d) => {
  const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(String(d));
  if (m && !PORT) { PORT = Number(m[1]); console.log('DevTools 端口', PORT); }
});
chrome.stderr.pipe(createWriteStream(logFile));
chrome.on('exit', (code) => { if (!KEEP) console.log(`(chromium exited ${code})`); });

async function targets() { if (!PORT) return []; try { return (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).filter(t => t.webSocketDebuggerUrl); } catch { return []; } }
let extId = null, page = null;
for (let i = 0; i < 160 && !page; i++) {
  const ts = await targets();
  const hit = ts.find(t => t.type === 'page' && /chrome-extension:\/\/[a-p]+\/dist\/index\.html/.test(t.url));
  if (hit) { page = hit; extId = hit.url.match(/chrome-extension:\/\/([a-p]+)/)[1]; break; }
  await sleep(250);
}
if (!page) {
  const seen = (await targets()).map(t => `${t.type}:${(t.url || '').slice(0, 60)}`).join(', ') || '（无 target）';
  console.error('✗ 扩展页面未出现；当前 targets：' + seen);
  console.error('  日志见', logFile, KEEP ? '' : '（本次已随 profile 删除）');
  await killAll(); process.exit(2);
}
const EXT = `chrome-extension://${extId}/dist/index.html`;
console.log(`浏览器 ${path.basename(BIN)} · 扩展 ID ${extId} · profile ${profile}`);

/* ---------------- CDP 客户端 ---------------- */
async function attach(match) {
  let t;
  for (let i = 0; i < 60; i++) { const ts = await targets(); t = ts.find(match); if (t) break; await sleep(200); }
  if (!t) throw new Error('no target');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pend = new Map(); const events = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { const { r, j } = pend.get(m.id); pend.delete(m.id); m.error ? j(new Error(JSON.stringify(m.error))) : r(m.result); }
    else if (m.method) events.push(m);
  };
  const send = (method, params = {}) => new Promise((r, j) => { const k = ++id; pend.set(k, { r, j }); ws.send(JSON.stringify({ id: k, method, params })); });
  await send('Runtime.enable'); await send('Log.enable'); await send('Network.enable'); await send('Page.enable');
  return {
    ws, send, events,
    async eval(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error('eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
      return r.result.value;
    },
    async navigate(url) { await send('Page.navigate', { url }); },
    problems() {
      const reqUrl = new Map(); const bad = [];
      for (const e of events) {
        if (e.method === 'Network.requestWillBeSent') reqUrl.set(e.params.requestId, e.params.request.url);
        if (e.method === 'Network.responseReceived' && e.params.response.status >= 400) bad.push('HTTP' + e.params.response.status + ' ' + e.params.response.url);
        if (e.method === 'Network.loadingFailed') bad.push('FAIL ' + e.params.errorText + ' ' + (reqUrl.get(e.params.requestId) || ''));
        if (e.method === 'Runtime.exceptionThrown') bad.push('EX ' + (e.params.exceptionDetails.exception?.description || '').split('\n')[0]);
        if (e.method === 'Log.entryAdded' && e.params.entry.level === 'error') bad.push('ERR ' + (e.params.entry.text || '').slice(0, 120) + ' ' + (e.params.entry.url || ''));
      }
      return bad;
    },
    close() { try { ws.close(); } catch { } }
  };
}

/* ---------------- 断言框架 ---------------- */
const results = [];
const run = async (name, fn) => {
  if (ONLY.length && !ONLY.some(k => name.includes(k))) return;
  const t0 = Date.now();
  try { const detail = await fn(); results.push({ name, pass: true, detail, ms: Date.now() - t0 }); console.log(`✓ ${name}${detail ? '  · ' + detail : ''}`); }
  catch (e) { results.push({ name, pass: false, detail: String(e.message || e).slice(0, 300), ms: Date.now() - t0 }); console.log(`✗ ${name}  · ${String(e.message || e).slice(0, 220)}`); }
};
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}：期望 ${JSON.stringify(b)}，实得 ${JSON.stringify(a)}`); };
const ok = (v, what) => { if (!v) throw new Error(what); };
const ASSUME_EXT = `(() => { window.__seedDone = 1; return 1 })()`;

const c = await attach(t => t.type === 'page' && t.url.startsWith(EXT));
await c.navigate(EXT); await sleep(5000);

/* 1. 首屏挂载 */
await run('首屏挂载', async () => {
  const r = await c.eval(`(() => { const a = document.querySelector('#app'); return { m: !!(a && a.children.length), n: a ? a.children.length : 0 } })()`);
  ok(r.m, '#app 未挂载'); return `子节点 ${r.n}`;
});

/* 2. 桌面种子：铺满 24 个应用卡与 6 个系统卡（含 1x1 图标与 2x4 待办卡） */
await run('桌面种子写入', async () => {
  const n = await c.eval(`(() => {
    const link = JSON.parse(localStorage.getItem('link') || '[]');
    const grp = (link.find(x => x && x.type === 'pageGroup') || {}).id;
    const apps = ['todo','noteApp','poetry','food','muyu','weather','topSearch','ai','imageConversion','amountConversion','jsonFormat','announcement','gameCenter','pomodoro','lifeProgress','ctool','countdown','commemorate','quickMemo','dailyQuote','calendar','birthday','wallpaper','addIcon'];
    const tabs = [['批量编辑','tab://editAll','/static/editAll.png'],['添加标签','tab://addicon','/static/addIco.png'],['壁纸','tab://background','/static/backgroundIco.png'],['书签管理','tab://bookmark','/static/bookmark.svg'],['打赏','tab://tip','/static/tip.svg'],['设置','tab://setting','/static/setting.png']];
    let i = 0;
    apps.forEach(a => { if (!link.some(x => x && x.name_en === a)) link.push({ id: 'sm_' + a, sort: 100 + (i++), name: a, name_en: a, size: ['todo', 'quickMemo', 'lifeProgress'].includes(a) ? '2x4' : '1x1', src: '/static/app/' + a + '/ico.png', url: '', type: 'component', component: 'plugins', app: 1, pageGroup: grp, bgColor: 'rgba(255,255,255,1)' }); });
    ['2x2', '2x4'].forEach((sz, k) => { if (!link.some(x => x && x.id === 'sm_ctool_' + sz)) link.push({ id: 'sm_ctool_' + sz, sort: 200 + k, name: '开发常用工具', name_en: 'ctool', size: sz, src: '/dist/assets/ctool_icon.ico', url: '', type: 'component', component: 'plugins', app: 1, pageGroup: grp, bgColor: 'rgba(255,255,255,1)' }); });
    tabs.forEach(([name, url, src]) => { if (!link.some(x => x && x.url === url)) link.push({ id: 'smt_' + url, sort: 300 + (i++), name, name_en: url, size: '1x1', src, url, type: 'icon', app: 0, pageGroup: grp, bgColor: 'rgba(255,255,255,1)', pid: '' }); });
    localStorage.setItem('link', JSON.stringify(link));
    localStorage.setItem('toDoList', JSON.stringify([{ id: 's1', todo: '回归-待办甲', status: '1', folder: 'f9' }, { id: 's2', todo: '回归-待办乙', status: 0, folder: 'f9' }, { id: 's3' }]));
    localStorage.setItem('toDoFolders', JSON.stringify([{ id: 'f9', name: '回归清单' }]));
    localStorage.removeItem('toDoStatus');
    localStorage.removeItem('LocalQuickMemoText');
    localStorage.setItem('LocalCountdowns', JSON.stringify([{ id: 1, title: '回归元旦', date: '2027-01-01' }, { id: 2, title: '回归发布日', date: '2027-06-01' }]));
    return link.length;
  })()`);
  await c.navigate(EXT); await sleep(5500);
  return `${n} 个桌面项`;
});

/* 3. 图标完整性（批次2 的核心断言） */
await run('图标零缺失', async () => {
  const r = await c.eval(`(() => {
    const imgs = [...document.querySelectorAll('img')].map(i => ({ s: i.getAttribute('src') || '', ok: i.complete && i.naturalWidth > 0 }));
    const local = imgs.filter(x => !/^https?:|^data:/.test(x.s));
    return { total: local.length, broken: local.filter(x => !x.ok).map(b => b.s), rawStatic: imgs.filter(x => /\\/static\\//.test(x.s)).length,
             distinct: new Set(local.filter(x => x.ok).map(x => x.s)).size };
  })()`);
  eq(r.rawStatic, 0, '仍有未被 TU 解析的 /static 请求');
  eq(r.broken.length, 0, '本地图片加载失败：' + r.broken.slice(0, 4).join(', '));
  ok(r.distinct >= 20, `图标去重度过低（${r.distinct} 种）`);
  return `${r.total} 张本地图全在，${r.distinct} 种不同资源`;
});

/* 4. 待办字段规范化与三处口径一致 */
await run('待办计数一致', async () => {
  const r = await c.eval(`(async () => {
    const card = document.querySelector('.todo-card');
    if (!card) throw new Error('待办 2x4 卡片未渲染');
    const head = (card.innerText || '').replace(/\\s+/g, ' ');
    const items = [...document.querySelectorAll('.todo-card-item')].map(e => (e.innerText || '').trim());
    card.click();
    await new Promise(res => setTimeout(res, 1500));
    const side = [...document.querySelectorAll('[class*=sidebar] *, [class*=nav-item]')].map(e => (e.innerText || '').trim().replace(/\\s+/g, ' ')).filter(t => /^(所有待办|已完成)\\s*\\d+$/.test(t)).slice(0, 2);
    const done = [...document.querySelectorAll('.filter-tab')].find(e => (e.innerText || '').trim() === '已完成');
    if (done) { done.click(); await new Promise(res => setTimeout(res, 900)); }
    const rows = [...document.querySelectorAll('.todo-list [class*=item]')].map(e => (e.innerText || '').trim()).filter(t => /回归-待办/.test(t)).length;
    const stored = JSON.parse(localStorage.getItem('toDoList') || '[]');
    return { head, items, side, doneRows: rows, stored };
  })()`);
  ok(/已完成 1\/2/.test(r.head), '卡片进度未按规范化计数：' + r.head);
  eq(r.items, ['回归-待办乙'], '卡片待办列表不符');
  ok(r.side.includes('所有待办 2') && r.side.includes('已完成 1'), '侧栏计数不符：' + r.side.join(','));
  ok(r.doneRows > 0, '「已完成」标签未列出字符串 status 的条目');
  ok(!r.stored.some(x => !x.todo), '脏行未被剔除/自愈');
  ok(r.stored.every(x => typeof x.status === 'number'), 'status 未被规范化为数字');
  return '卡片/侧栏/标签三处一致，脏行已自愈';
});

/* 5. 记事本无 [object Object] 污染 */
await run('记事本内容健康', async () => {
  const r = await c.eval(`(() => {
    const raw = localStorage.getItem('LocalNoteAppList');
    const body = (document.body.innerText || '');
    return { raw, polluted: /\\[object Object\\]/.test(body) };
  })()`);
  ok(!r.polluted, '页面出现 [object Object] 污染');
  return r.raw ? '本地笔记键存在' : '尚无笔记（跳过内容检查）';
});

/* 6. Alt+W 免刷新换壁纸 */
await run('Alt+W 换壁纸', async () => {
  const r = await c.eval(`(async () => {
    window.__probe = 7;
    const before = JSON.parse(localStorage.getItem('config') || '{}').theme.backgroundImage;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', altKey: true, bubbles: true }));
    await new Promise(res => setTimeout(res, 1400));
    const after = JSON.parse(localStorage.getItem('config') || '{}').theme.backgroundImage;
    return { before, after, alive: window.__probe };
  })()`);
  ok(r.alive === 7, 'Alt+W 触发了整页刷新（应走事件总线）');
  ok(r.before !== r.after, '壁纸未变化');
  return `${(r.before || '').split('/').pop()} → ${(r.after || '').split('/').pop()}（无刷新）`;
});

/* 7. 壁纸上传 draft 持久化（批次2 核心断言） */
await run('壁纸 draft 持久化', async () => {
  await c.eval(`(async () => {
    window.emitterBus.emit('openApp', { name_en: 'wallpaper', name: '壁纸', id: 'sm_wall', app: 1, window: 1, size: '2x4',
      custom: { immersion: 1, maximize: 1, minimization: 1, width: 1024, height: 630, HeadHeight: 50 }, system: true });
    await new Promise(r => setTimeout(r, 1500));
    const cw = [...document.querySelectorAll('.custom, [class*=custom]')].find(e => /自定义壁纸/.test((e.innerText || '')));
    cw && cw.click();
    await new Promise(r => setTimeout(r, 1200));
    const mk = (w, h, col, nm) => new Promise(res => { const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const x = cv.getContext('2d'); x.fillStyle = col; x.fillRect(0, 0, w, h); cv.toBlob(b => res(new File([b], nm + '.png', { type: 'image/png' })), 'image/png'); });
    const dt = new DataTransfer();
    for (const [w, h, col, nm] of [[800, 600, '#c0392b', 'QZA'], [1000, 700, '#2980b9', 'QZB'], [600, 600, '#27ae60', 'QZC']]) dt.items.add(await mk(w, h, col, nm));
    const inp = [...document.querySelectorAll('input[type=file]')].pop();
    if (!inp) throw new Error('壁纸窗口内找不到文件输入框');
    inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 3200));
    return 1;
  })()`);
  const before = await c.eval(`document.querySelectorAll('.thumb').length`);
  ok(before === 3, `上传后缩略图数 ${before}，期望 3`);
  await c.navigate(EXT); await sleep(5500);
  const after = await c.eval(`(async () => {
    window.emitterBus.emit('openApp', { name_en: 'wallpaper', name: '壁纸', id: 'sm_wall2', app: 1, window: 1, size: '2x4',
      custom: { immersion: 1, maximize: 1, minimization: 1, width: 1024, height: 630, HeadHeight: 50 }, system: true });
    await new Promise(r => setTimeout(r, 1500));
    const cw = [...document.querySelectorAll('.custom, [class*=custom]')].find(e => /自定义壁纸/.test((e.innerText || '')));
    cw && cw.click();
    await new Promise(r => setTimeout(r, 1500));
    const th = [...document.querySelectorAll('.thumb')];
    const cfg = localStorage.getItem('config') || '';
    const mirror = await new Promise(res => chrome.storage.local.get(null, res));
    const leak = Object.keys(mirror).filter(k => String(mirror[k]).includes('data:image'));
    return { thumbs: th.length, dataURLs: th.filter(t => ((t.querySelector('img') || {}).src || '').startsWith('data:')).length, configLeak: cfg.includes('data:image'), mirrorLeak: leak };
  })()`);
  ok(after.thumbs === 3, `刷新后 draft 未恢复（缩略图 ${after.thumbs}，期望 3）`);
  eq(after.dataURLs, 3, '恢复的图片不是可用 dataURL');
  ok(!after.configLeak, 'dataURL 泄漏进 config');
  eq(after.mirrorLeak, [], 'dataURL 泄漏进 chrome.storage 镜像');
  return '3 张图刷新全恢复，config/镜像零 data:image 泄漏';
});

/* 8. 游戏中心：不存在的小游戏应给出明确提示而非空白 iframe */
await run('游戏中心离线提示', async () => {
  const r = await c.eval(`(async () => {
    window.emitterBus.emit('openApp', { name_en: 'gameCenter', name: '游戏中心', id: 'sm_gc', app: 1, window: 1,
      custom: { width: 900, height: 640, HeadHeight: 46 }, system: true });
    await new Promise(r => setTimeout(r, 1600));
    const btn = document.querySelector('.gcCard');
    if (!btn) throw new Error('游戏中心未渲染卡片列表');
    btn.click();
    await new Promise(r => setTimeout(r, 900));
    const ifr = document.querySelector('.gcIframe');
    return { iframe: !!ifr, text: ((document.querySelector('.gcBody') || document.body).innerText || '').replace(/\\s+/g, ' ').slice(0, 60) };
  })()`);
  ok(!r.iframe, '仍在渲染指向不存在路径的空白 iframe');
  ok(/未内置离线版本/.test(r.text), '未显示离线提示：' + r.text);
  return r.text.slice(0, 40);
});

/* 9. 全量备份导出 → 抹键 → 导入往返 */
await run('备份往返', async () => {
  await c.eval(`(() => {
    const oc = URL.createObjectURL.bind(URL);
    URL.createObjectURL = function (b) { window.__cap = b; return oc(b) };
    const ac = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { if (this.download) return; return ac.apply(this, arguments) };
    localStorage.setItem('LocalQuickMemoText', '回归便签');
    localStorage.setItem('SearchEngineHistory', JSON.stringify([{ key: '回归词' }]));
    localStorage.setItem('muyuClickNum', '9');
    return 1;
  })()`);
  const exp = await c.eval(`(async () => {
    window.emitterBus.emit('openController');
    await new Promise(r => setTimeout(r, 1000));
    const tab = [...document.querySelectorAll('.control-center *')].filter(e => e.children.length <= 2 && (e.innerText || '').trim() === '重置与备份').pop();
    if (!tab) throw new Error('设置面板缺「重置与备份」');
    tab.click(); await new Promise(r => setTimeout(r, 900));
    const b = [...document.querySelectorAll('#backupResetBox *')].filter(e => (e.innerText || '').trim() === '导出全量数据备份').pop();
    if (!b) throw new Error('缺导出按钮'); b.click(); b.parentElement && b.parentElement.click();
    await new Promise(r => setTimeout(r, 1800));
    if (!window.__cap) throw new Error('未捕获到导出内容');
    const txt = await window.__cap.text();
    window.__payload = txt;
    const o = JSON.parse(txt);
    return { cats: Object.keys(o).length, local: Object.keys(o.localState || {}).length, fmt: o.format };
  })()`);
  eq(exp.fmt, 'qingzhou_full_backup', '备份 format 标记不符');
  const disp = await c.eval(`(async () => {
    ['LocalQuickMemoText','muyuClickNum','SearchEngineHistory','toDoList'].forEach(k => localStorage.removeItem(k));
    const inp = document.querySelector('#backupResetBox input[type=file]') || document.querySelector('input[type=file]');
    if (!inp) throw new Error('缺导入用的 file input');
    const dt = new DataTransfer(); dt.items.add(new File([window.__payload], 'smoke.json', { type: 'application/json' }));
    inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
    return 1;
  })()`);
  void disp;
  await sleep(4200);
  const post = await c.eval(`(() => ({ memo: localStorage.getItem('LocalQuickMemoText'), hist: localStorage.getItem('SearchEngineHistory'), muyu: localStorage.getItem('muyuClickNum'), snap: !!localStorage.getItem('LocalBackupSnapshot') }))()`);
  eq(post.memo, '回归便签', '便签未恢复');
  ok(post.hist && post.hist.includes('回归词'), '搜索历史未恢复（批次1 修的那条不对称）');
  eq(post.muyu, '9', 'localState 键未恢复');
  ok(post.snap, '恢复前快照未写入');
  return `${exp.cats} 类 + ${exp.local} 个本地状态键全部还原`;
});

/* 10. 便签与倒数渲染：这两个 vnode 曾因缺 dynamicProps 让 Vue patch 崩溃 */
await run('便签与倒数渲染', async () => {
  const r = await c.eval(`(async () => {
    const ta = [...document.querySelectorAll('textarea')].find(t => /随手记录/.test(t.getAttribute('placeholder') || ''));
    if (!ta) throw new Error('便签 textarea 未渲染（桌面便签卡需 2x4）');
    const st = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    ta.focus();
    const initial = ta.value || '';
    const cur = [];
    for (const ch of '轻舟已过万重山') {
      st.call(ta, ta.value + ch); ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(res => setTimeout(res, 80)); cur.push(ta.selectionStart);
    }
    await new Promise(res => setTimeout(res, 800));
    const stored = localStorage.getItem('LocalQuickMemoText');
    const db = [...document.querySelectorAll('button')].find(e => (e.innerText || '').trim() === '倒数');
    if (!db) throw new Error('时光进度「倒数」页签未渲染（该卡需 2x4）');
    const titles = new Set();
    for (let i = 0; i < 6; i++) {
      db.click(); await new Promise(res => setTimeout(res, 200));
      [...document.querySelectorAll('span[title]')].forEach(x => x.getAttribute('title') && titles.add(x.getAttribute('title')));
      const pb = [...document.querySelectorAll('button')].find(e => (e.innerText || '').trim() === '进度');
      pb && pb.click(); await new Promise(res => setTimeout(res, 200));
    }
    return { stored, initial, cursor: cur, titles: [...titles] };
  })()`);
  eq(r.stored, (r.initial || '') + '轻舟已过万重山', '便签未在防抖后落盘');
  ok(r.cursor.every((v, i) => v === (r.initial || '').length + i + 1), '连续输入时光标被打断：' + r.cursor.join(','));
  ok(r.titles.length >= 2, '倒数网格 span[title] 未渲染：' + JSON.stringify(r.titles));
  const dyn = [...new Set(c.problems())].filter(x => /Cannot read properties of null/.test(x));
  eq(dyn.length, 0, '便签/倒数 patch 路径仍存在 dynamicProps 为 null 的渲染崩溃');
  return '便签落盘、光标连续、倒数 ' + r.titles.length + ' 条标题渲染，零渲染崩溃';
});

/* 12. Ctool 卡片：三档尺寸应为描述卡形态且不被裁切 */
await run('Ctool 卡片形态', async () => {
  const r = await c.eval(`(() => {
    const out = { cards: [], legacy: 0 };
    for (const card of document.querySelectorAll('.qzCtool')) {
      const cr = card.getBoundingClientRect();
      const cs = getComputedStyle(card);
      const padT = parseFloat(cs.paddingTop), padB = parseFloat(cs.paddingBottom);
      let used = 0;
      for (const el of card.querySelectorAll(':scope > *:not(.qzCtool-mark)')) {
        const b = el.getBoundingClientRect();
        if (b.height > 0) used = Math.max(used, b.bottom - cr.top - padT);
      }
      const clipped = [...card.querySelectorAll('.qzCtool-title,.qzCtool-sub,.qzCtool-stat,.qzCtool-go,.qzCtool-term div')]
        .filter(e => e.scrollWidth > e.clientWidth + 1).length;
      out.cards.push({ size: Math.round(cr.width) + 'x' + Math.round(cr.height),
        serif: /Songti|Noto Serif|SimSun|serif/.test(cs.fontFamily) || !!card.querySelector('.qzCtool-title'),
        ink: cs.backgroundImage.includes('gradient'), gold: card.querySelectorAll('.qzCtool-chip--gold,.qzCtool-glyph,.qzCtool-stat b').length,
        slack: Math.round(cr.height - padT - padB - used), clipped });
      if (card.querySelector('.grid-cols-4')) out.legacy++;
    }
    return out;
  })()`);
  ok(r.cards.length >= 3, `只找到 ${r.cards.length} 张 Ctool 卡（应有 1x1/2x2/2x4 三张）`);
  eq(r.legacy, 0, '仍残留旧的功能按钮磁贴网格');
  for (const k of r.cards) {
    ok(k.ink, `${k.size} 卡片缺少渐变底`);
    ok(k.gold > 0, `${k.size} 卡片缺少鎏金元素`);
    ok(k.slack >= 0, `${k.size} 卡片纵向溢出 ${-k.slack}px`);
    eq(k.clipped, 0, `${k.size} 卡片有文字被横向截断`);
  }
  return r.cards.map(k => `${k.size}(余 ${k.slack}px)`).join(' ');
});

/* 12. 云同步引擎：默认必须完全关闭，且不产生任何请求 */
await run('同步引擎默认关闭', async () => {
  const r = await c.eval(`(() => {
    if (typeof window.QZSync !== 'object') throw new Error('QZSync 未加载到导航页');
    const c = window.QZSync.cfg();
    const p = window.QZSync.collect();
    return { on: c.on, channel: c.channel, auto: c.auto, enc: c.enc,
             missing: window.QZSync.TOP_KEYS.filter(k => !(k in p)),
             fmt: p.format === window.QZSync.FORMAT, file: window.QZSync.FILE_NAME,
             ls: window.QZSync.LS_STATE.length + window.QZSync.LS_RAW.length };
  })()`);
  eq(r.on, false, '云同步默认应为关闭');
  eq(r.channel, 'off', '默认通道应为 off');
  eq(r.auto, false, '默认不应开启定时上传');
  eq(r.missing, [], 'collect() 顶层键缺失（与导出逻辑不一致）');
  ok(r.fmt, '备份 format 标记不一致');
  ok(r.ls >= 28, '状态键覆盖数异常：' + r.ls);
  return `on=${r.on} channel=${r.channel} 顶层键齐备 状态键 ${r.ls} 个`;
});

/* 13. 同步设置页：能加载、无 CSP 违规、控件齐全 */
await run('同步设置页', async () => {
  let page;
  try { page = await attach(x => x.type === 'page' && x.url === 'about:blank'); }
  catch (e) { page = await attach(x => x.type === 'page' && !x.url.startsWith(EXT)); }
  await page.navigate(`chrome-extension://${extId}/dist/qzsync.html`);
  await sleep(4200);
  const r = await page.eval(`(() => {
    const ids = ['qzOn','qzChannel','qzEnc','qzAuto','qzEvery','qzPush','qzPull','qzPreview','qzFsPick','qzWtest','qzGtest','qzUnlock'];
    return {
      title: document.title,
      engine: typeof window.QZSync,
      ready: ids.filter(i => document.getElementById(i)).length,
      total: ids.length,
      cards: document.querySelectorAll('.card').length,
      localShown: (document.getElementById('qzLocal') || {}).textContent,
      paneHidden: ['fs','webdav','gist'].every(k => (document.getElementById('p-' + k) || {}).style === undefined || document.getElementById('p-' + k).style.display === 'none')
    };
  })()`);
  eq(r.engine, 'object', '页面未加载同步引擎');
  eq(r.ready, r.total, `控件缺失：仅 ${r.ready}/${r.total}`);
  ok(/\d+/.test(String(r.localShown)), '状态未渲染，说明内联脚本被 CSP 拦截（应使用外部 js）');
  ok(r.cards >= 5, '页面区块数异常：' + r.cards);
  const bad = [...new Set(page.events.filter(e => e.method === 'Log.entryAdded')
    .map(e => e.params.entry))].filter(x => x.level === 'error' && /inline script|Content Security Policy/.test(x.text || ''));
  eq(bad.length, 0, '存在 CSP 违规（内联脚本未外置）：' + (bad[0] || {}).text?.slice(0, 90));
  page.close();
  return `引擎已挂载、${r.ready}/${r.total} 控件可用、无 CSP 违规`;
});

/* 11. 全程无本地资源失败 / 无未捕获异常（外链不计入） */
await run('无本地错误', async () => {
  // 只关心扩展自身（chrome-extension://）的失败与未捕获异常；外网站点库链接的网络错误属正常
  const all = [...new Set(c.problems())];
  const local = all.filter(x => /chrome-extension:\/\//.test(x));
  const fatal = local.filter(x => /EX |HTTP[45]\d|FAIL /.test(x));
  eq(fatal.length, 0, '扩展内存在未捕获异常或本地资源失败：' + fatal.slice(0, 3).join(' | ').slice(0, 300));
  return `零未捕获异常、零扩展内资源失败（覆盖便签/倒数/壁纸/待办的重渲染路径）`;
});

c.close();
await killAll();

const fail = results.filter(r => !r.pass);
console.log(`\n合计 ${results.length} 项，通过 ${results.length - fail.length}，失败 ${fail.length}`);
writeFileSync(path.join(tmpdir(), 'qz-smoke-last.json'), JSON.stringify({ extId, results }, null, 1));
process.exit(fail.length ? 1 : 0);
