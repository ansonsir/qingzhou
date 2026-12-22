/* 轻舟导航 · 可选云同步引擎（默认关闭，纯手动开启）
 *
 * 设计原则
 *  1. 单一数据源：备份体格式与「重置与备份 → 导出全量数据备份」完全一致，
 *     因此云端文件与本地手动导出的 .json 可以互相替换使用。
 *  2. 零常驻权限：不新增任何安装期权限。GitHub 通道依赖其原生 CORS（实测
 *     api.github.com 返回 access-control-allow-origin: *）；WebDAV 通道通过
 *     optional_permissions 精确域名在用户点「授权并测试」时按需申请。
 *  3. 不碰网盘账号密码：百度网盘无可用的第三方官方上传接口（开放平台需资质审核），
 *     因此这里不实现任何 BDUSS/账密方案——需要百度网盘请走「本地同步文件夹」通道，
 *     由百度网盘客户端的同步空间负责上传，扩展永远拿不到账号凭据。
 *  4. 端到端加密可选：口令只在内存中派生密钥，不落盘、不出网。
 */
(function () {
  'use strict';

  var CFG_KEY = 'QZSyncConfig';
  var FILE_NAME = 'qingzhou-backup.json';
  var FORMAT = 'qingzhou_full_backup';
  /* 与 home.js 导出保持一致的键清单（回归测试会断言两者产出一致，防漂移） */
  var TOP_KEYS = ['link', 'tabbar', 'config', 'notes', 'quickMemo', 'toDos', 'toDoFolders',
    'countdowns', 'favWallpapers', 'customSearchEngines', 'searchEngineLocal', 'extraStorage', 'localState'];
  var LS_STATE = ['toDoStatus', 'poetry', 'wallpaper_view_state', 'muyuClickNum', 'dgContent', 'dgSound',
    'noteList', 'noteTitleHidden', 'noteSort', 'topSearch', 'topSearchSort', 'cityWeatherV2', 'weatherV2',
    'weatherCacheTime', 'food_custom_menu_input', 'mtab_game_center_recent', 'latestPageGroup'];
  var LS_RAW = ['LocalNoteAppList', 'LocalQuickMemoText', 'toDoList', 'toDoFolders', 'LocalCountdowns',
    'LocalFavWallpapers', 'CustomSearchEngineList', 'SearchEngineLocal', 'SearchEngineHistory',
    'food_custom_menu', 'food_custom_mode'];

  var DEF = {
    on: false, channel: 'off', auto: false, everyMin: 30, enc: false,
    webdav: { url: '', user: '', pass: '' },
    gist: { token: '', id: '' },
    lastSync: 0, lastError: '', lastBytes: 0, lastDirection: ''
  };

  var memKey = null;      // 仅内存中的 AES 密钥
  var timer = null;

  function jget(k, d) { try { var v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
  function jset(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { return false; } return true; }
  function mirror(k, v) { try { if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) chrome.storage.local.set(obj(k, v)); } catch (e) { } }
  function obj(k, v) { var o = {}; o[k] = v; return o; }

  function cfg() {
    var c = jget(CFG_KEY, null);
    if (!c || typeof c !== 'object') c = {};
    return {
      on: !!c.on, channel: c.channel || 'off', auto: !!c.auto, everyMin: c.everyMin || DEF.everyMin,
      enc: !!c.enc, webdav: Object.assign({}, DEF.webdav, c.webdav || {}),
      gist: Object.assign({}, DEF.gist, c.gist || {}),
      lastSync: c.lastSync || 0, lastError: c.lastError || '', lastBytes: c.lastBytes || 0, lastDirection: c.lastDirection || ''
    };
  }
  function saveCfg(patch) {
    var c = Object.assign({}, cfg(), patch || {});
    jset(CFG_KEY, c); mirror(CFG_KEY, c);
    schedule();
    return c;
  }

  /* ---------- 备份体 ---------- */
  function collect() {
    var ls = {};
    LS_STATE.concat(LS_RAW).forEach(function (k) { var v = localStorage.getItem(k); if (v !== null) ls[k] = v; });
    return {
      format: FORMAT, version: '1.0.0', app: 'qingzhou', syncedAt: new Date().toISOString(),
      link: jget('link', []), tabbar: jget('tabbar', []), config: jget('config', {}),
      notes: jget('LocalNoteAppList', []), quickMemo: localStorage.getItem('LocalQuickMemoText') || '',
      toDos: jget('toDoList', []), toDoFolders: jget('toDoFolders', []),
      countdowns: jget('LocalCountdowns', []), favWallpapers: jget('LocalFavWallpapers', []),
      customSearchEngines: jget('CustomSearchEngineList', []), searchEngineLocal: jget('SearchEngineLocal', {}),
      extraStorage: {
        SearchEngineHistory: jget('SearchEngineHistory', []),
        food_custom_menu: localStorage.getItem('food_custom_menu') || '',
        food_custom_mode: localStorage.getItem('food_custom_mode') || ''
      },
      localState: ls
    };
  }

  function apply(p) {
    if (!p || typeof p !== 'object' || !Array.isArray(p.link)) throw new Error('备份文件结构不正确');
    var n = 0;
    var put = function (k, v) { localStorage.setItem(k, v); mirror(k, v); n++; };
    if (Array.isArray(p.link)) put('link', JSON.stringify(p.link));
    if (Array.isArray(p.tabbar)) put('tabbar', JSON.stringify(p.tabbar));
    if (p.config && typeof p.config === 'object') put('config', JSON.stringify(p.config));
    if (Array.isArray(p.notes)) put('LocalNoteAppList', JSON.stringify(p.notes));
    if (p.quickMemo != null) put('LocalQuickMemoText', String(p.quickMemo));
    if (Array.isArray(p.toDos)) put('toDoList', JSON.stringify(p.toDos));
    if (Array.isArray(p.toDoFolders)) put('toDoFolders', JSON.stringify(p.toDoFolders));
    if (Array.isArray(p.countdowns)) put('LocalCountdowns', JSON.stringify(p.countdowns));
    if (Array.isArray(p.favWallpapers)) put('LocalFavWallpapers', JSON.stringify(p.favWallpapers));
    if (Array.isArray(p.customSearchEngines)) put('CustomSearchEngineList', JSON.stringify(p.customSearchEngines));
    if (p.searchEngineLocal && typeof p.searchEngineLocal === 'object') put('SearchEngineLocal', JSON.stringify(p.searchEngineLocal));
    var ex = p.extraStorage || {};
    if (ex.SearchEngineHistory) put('SearchEngineHistory', JSON.stringify(ex.SearchEngineHistory));
    if (ex.food_custom_menu != null) put('food_custom_menu', String(ex.food_custom_menu));
    if (ex.food_custom_mode != null) put('food_custom_mode', String(ex.food_custom_mode));
    var ls = p.localState || {};
    Object.keys(ls).forEach(function (k) { if (k !== 'link' && k !== 'config' && k !== 'tabbar') put(k, String(ls[k])); });
    return n;
  }

  function localMeta() {
    var p = collect();
    var newest = 0;
    LS_RAW.concat(['link', 'config', 'tabbar']).forEach(function (k) {
      var v = localStorage.getItem(k); if (v && v.length > String(newest)) newest = v.length;
    });
    return { bytes: new Blob([JSON.stringify(p)]).size, items: (p.link || []).length, notes: (p.notes || []).length, todos: (p.toDos || []).length };
  }

  /* ---------- 可选端到端加密（AES-GCM + PBKDF2） ---------- */
  function b64(buf) { return btoa(String.fromCharCode.apply(null, new Uint8Array(buf))); }
  function unb64(s) { var bin = atob(s), a = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return a; }
  async function derive(pass, salt) {
    var base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: salt, iterations: 150000, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function unlock(pass) {
    if (!pass) { memKey = null; return false; }
    var salt = jget('QZSyncSalt', null);
    if (!salt) { salt = b64(crypto.getRandomValues(new Uint8Array(16))); jset('QZSyncSalt', salt); }
    memKey = await derive(pass, unb64(salt));
    return true;
  }
  async function seal(text) {
    if (!cfg().enc) return { format: FORMAT, payload: JSON.parse(text) };
    if (!memKey) throw new Error('已开启端到端加密，请先输入口令解锁');
    var iv = crypto.getRandomValues(new Uint8Array(12));
    var ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, memKey, new TextEncoder().encode(text));
    return { format: FORMAT, enc: 'aes-256-gcm', salt: jget('QZSyncSalt', ''), iv: b64(iv), data: b64(ct) };
  }
  async function open(env) {
    if (!env || env.enc !== 'aes-256-gcm') return env && env.payload ? env.payload : env;
    if (!memKey) throw new Error('云端文件已加密，请先输入口令解锁');
    var pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.iv) }, memKey, unb64(env.data));
    return JSON.parse(new TextDecoder().decode(pt));
  }

  /* ---------- 通道：WebDAV ---------- */
  function wvBase(u) { return String(u || '').replace(/\/+$/, ''); }
  async function wvFetch(c, method, body) {
    var url = wvBase(c.webdav.url) + '/' + FILE_NAME;
    var head = { Authorization: 'Basic ' + btoa(unescape(encodeURIComponent(c.webdav.user + ':' + c.webdav.pass))) };
    if (body != null) head['Content-Type'] = 'application/json';
    var r = await fetch(url, { method: method, headers: head, body: body, cache: 'no-store' });
    if (r.status === 401 || r.status === 403) throw new Error('WebDAV 认证被拒（请改用网盘的「应用密码」而非登录密码）');
    return r;
  }
  async function wvStat(c) {
    var r = await wvFetch(c, 'GET');
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('WebDAV 读取失败 http=' + r.status);
    return JSON.parse(await r.text());
  }
  /* 目录不存在时大多数 WebDAV（含坚果云）对 PUT 返回 409/404，需逐级 MKCOL 建目录后重试 */
  async function wvMkdirs(c) {
    var base;
    try { base = new URL(wvBase(c.webdav.url)); } catch (e) { return; }
    var head = { Authorization: 'Basic ' + btoa(unescape(encodeURIComponent(c.webdav.user + ':' + c.webdav.pass))) };
    var segs = base.pathname.split('/').filter(Boolean);
    var path = '';
    for (var i = 0; i < segs.length; i++) {
      path += '/' + segs[i];
      var u = base.origin + path + '/';
      try {
        var r = await fetch(u, { method: 'MKCOL', headers: head, cache: 'no-store' });
        // 201 新建成功；405/423/301 表示已存在；409 说明上级还没建，下一轮会补上
        if (r.status === 401 || r.status === 403) throw new Error('WebDAV 认证被拒（请改用应用密码）');
      } catch (e) { if (e && /认证/.test(e.message)) throw e; }
    }
  }
  async function wvPut(c, text) {
    var r = await wvFetch(c, 'PUT', text);
    if ((r.status === 409 || r.status === 404) && c.webdav.mkdir !== false) {
      await wvMkdirs(c);
      r = await wvFetch(c, 'PUT', text);
    }
    if (!r.ok && r.status !== 201 && r.status !== 204) {
      var tip = r.status === 409 ? '（目标目录不存在且自动创建失败，请在网盘里先建好该文件夹，或把地址改为已存在的目录）'
              : r.status === 401 || r.status === 403 ? '（认证失败，请使用应用密码而非登录密码）' : '';
      throw new Error('WebDAV 写入失败 http=' + r.status + tip);
    }
    return r.status;
  }
  /* 关键：chrome.permissions.request 必须在“用户手势的最开始”同步发起。
   * 任何先行的 await（哪怕是 contains 查询）都会消耗掉 transient user activation，
   * 导致 Chrome 直接以 “This function must be called during a user gesture” 静默拒绝。 */
  function requestOrigin(url) {
    var origin;
    try { origin = new URL(wvBase(url)).origin + '/*'; } catch (e) { return Promise.reject(new Error('WebDAV 地址不合法')); }
    if (typeof chrome === 'undefined' || !chrome.permissions || !chrome.permissions.request) {
      return Promise.resolve({ granted: true, origin: origin, reason: '' });
    }
    return new Promise(function (res) {
      chrome.permissions.request({ origins: [origin] }, function (granted) {
        res({ granted: !!granted, origin: origin, reason: (chrome.runtime.lastError && chrome.runtime.lastError.message) || '' });
      });
    });
  }

  /* ---------- 通道：GitHub Gist（实测原生 CORS，无需额外权限） ---------- */
  var GH = 'https://api.github.com/gists';
  async function ghHead(c) {
    return { 'Authorization': 'Bearer ' + c.gist.token, 'Content-Type': 'application/json', 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  }
  async function ghPush(c, text) {
    var body = JSON.stringify({ description: '轻舟导航数据备份（加密时不可读）', public: false, files: (function () { var o = {}; o[FILE_NAME] = { content: text }; return o; })() });
    var url = c.gist.id ? GH + '/' + c.gist.id : GH;
    var r = await fetch(url, { method: c.gist.id ? 'PATCH' : 'POST', headers: await ghHead(c), body: body });
    if (!r.ok) throw new Error('GitHub 写入失败 http=' + r.status + '（检查细粒度 PAT 是否含 gist 写权限）');
    var j = await r.json();
    return j.id;
  }
  async function ghPull(c) {
    if (!c.gist.id) return null;
    var r = await fetch(GH + '/' + c.gist.id, { headers: await ghHead(c), cache: 'no-store' });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('GitHub 读取失败 http=' + r.status);
    var j = await r.json();
    var f = j.files && j.files[FILE_NAME];
    if (!f) return null;
    var text = f.content != null ? f.content : await (await fetch(f.raw_url, { headers: { 'Authorization': 'Bearer ' + c.gist.token } })).text();
    return JSON.parse(text);
  }

  /* ---------- 通道：本地同步文件夹（交给网盘客户端） ---------- */
  var DBFS = 'qzsync-fs', OSFS = 'handles';
  function idb() {
    return new Promise(function (res, rej) {
      var rq = indexedDB.open(DBFS, 1);
      rq.onupgradeneeded = function () { if (!rq.result.objectStoreNames.contains(OSFS)) rq.result.createObjectStore(OSFS); };
      rq.onsuccess = function () { res(rq.result); }; rq.onerror = function () { rej(rq.error); };
    });
  }
  async function fsSaveHandle(h) { var db = await idb(); return new Promise(function (res, rej) { var tx = db.transaction(OSFS, 'readwrite'); tx.objectStore(OSFS).put(h, 'dir'); tx.oncomplete = function () { res(true); }; tx.onerror = function () { rej(tx.error); }; }); }
  async function fsGetHandle() { var db = await idb(); return new Promise(function (res) { var tx = db.transaction(OSFS, 'readonly'); var rq = tx.objectStore(OSFS).get('dir'); rq.onsuccess = function () { res(rq.result || null); }; rq.onerror = function () { res(null); }; }); }
  async function fsPick() {
    if (!window.showDirectoryPicker) throw new Error('当前浏览器不支持文件夹授权（需 Chromium 86+）');
    var h = await window.showDirectoryPicker({ mode: 'readwrite', id: 'qz-sync-dir' });
    await fsSaveHandle(h);
    return h;
  }
  async function fsDir() {
    var h = await fsGetHandle();
    if (!h) throw new Error('尚未授权同步文件夹');
    if (h.queryPermission) {
      var p = await h.queryPermission({ mode: 'readwrite' });
      if (p !== 'granted') p = await h.requestPermission({ mode: 'readwrite' });
      if (p !== 'granted') throw new Error('文件夹读写权限未授予');
    }
    return h;
  }
  async function fsPut(text) {
    var dir = await fsDir();
    var fh = await dir.getFileHandle(FILE_NAME, { create: true });
    var w = await fh.createWritable();
    await w.write(text); await w.close();
    return fh;
  }
  async function fsGet() {
    var dir = await fsDir();
    try {
      var fh = await dir.getFileHandle(FILE_NAME);
      var f = await fh.getFile();
      return JSON.parse(await f.text());
    } catch (e) { if (e && e.name === 'NotFoundError') return null; throw e; }
  }

  /* ---------- 统一入口 ---------- */
  var CHANNELS = { webdav: { push: wvPut, pull: wvStat }, gist: { push: ghPush, pull: ghPull }, fs: { push: fsPut, pull: fsGet } };

  async function push() {
    var c = cfg();
    if (!CHANNELS[c.channel]) throw new Error('未选择同步通道');
    var text = JSON.stringify(collect(), null, 2);
    var env = await seal(text);
    var wire = JSON.stringify(env);
    var out = await CHANNELS[c.channel].push(c, wire);
    saveCfg({ lastSync: Date.now(), lastError: '', lastBytes: new Blob([wire]).size, lastDirection: 'push' });
    return { ok: true, bytes: new Blob([wire]).size, ref: out || null };
  }
  async function pull(opts) {
    var c = cfg();
    if (!CHANNELS[c.channel]) throw new Error('未选择同步通道');
    var env = await CHANNELS[c.channel].pull(c);
    if (!env) return { ok: false, reason: '云端暂无备份文件' };
    var p = await open(env);
    if (!p || p.format !== FORMAT) throw new Error('云端文件格式不是轻舟全量备份');
    if ((opts || {}).dryRun) return { ok: true, dryRun: true, items: (p.link || []).length };
    /* 覆盖本地前先留一份本地快照 */
    var snap = collect();
    try { localStorage.setItem('LocalCloudSnapshot', JSON.stringify(Object.assign({ takenAt: Date.now() }, snap))); } catch (e) { }
    var n = apply(p);
    saveCfg({ lastSync: Date.now(), lastError: '', lastDirection: 'pull' });
    return { ok: true, wrote: n };
  }
  async function status() {
    var c = cfg();
    var out = { on: c.on, channel: c.channel, auto: c.auto, everyMin: c.everyMin, enc: c.enc, lastSync: c.lastSync, lastError: c.lastError, lastBytes: c.lastBytes, local: localMeta(), hasKey: !!memKey, fsReady: !!(await fsGetHandle()) };
    if (c.channel === 'webdav') out.target = wvBase(c.webdav.url) + '/' + FILE_NAME;
    if (c.channel === 'gist') out.target = c.gist.id ? 'gist:' + c.gist.id : '（尚未创建 Gist）';
    if (c.channel === 'fs') out.target = out.fsReady ? '（已授权本地文件夹）' : '（未授权）';
    return out;
  }
  async function test(prefetched) {
    var c = cfg();
    if (c.channel === 'webdav') {
      if (!prefetched || !prefetched.granted) {
        var hint = '请在 chrome://extensions → 本扩展「详情」→「网站访问权限」选「在特定网站上」，'
          + '添加 ' + ((prefetched && prefetched.origin) || '你的 WebDAV 域名') + ' 后重试。';
        throw new Error(((prefetched && prefetched.reason) ? prefetched.reason + '；' : '') + '域名授权未通过。' + hint);
      }
      return await wvStat(c) ? 'ok' : 'ok-empty';
    }
    if (c.channel === 'gist') { if (!c.gist.token) throw new Error('请填写 GitHub 细粒度令牌'); var r = await fetch('https://api.github.com/user', { headers: { Authorization: 'Bearer ' + c.gist.token } }); if (!r.ok) throw new Error('令牌无效 http=' + r.status); return 'ok:' + ((await r.json()).login || ''); }
    if (c.channel === 'fs') { await fsDir(); return 'ok'; }
    throw new Error('未选择同步通道');
  }
  function schedule() {
    if (timer) { clearInterval(timer); timer = null; }
    var c = cfg();
    if (!c.on || !c.auto || !CHANNELS[c.channel]) return;
    var ms = Math.max(5, c.everyMin || 30) * 60000;
    timer = setInterval(function () { push().catch(function (e) { saveCfg({ lastError: String(e && e.message || e) }); }); }, ms);
  }

  window.QZSync = {
    FORMAT: FORMAT, FILE_NAME: FILE_NAME, TOP_KEYS: TOP_KEYS, LS_STATE: LS_STATE, LS_RAW: LS_RAW,
    collect: collect, apply: apply, push: push, pull: pull, status: status, test: test,
    cfg: cfg, save: saveCfg, unlock: unlock, sealed: function () { return !!memKey; },
    requestOrigin: requestOrigin, fsPick: fsPick, fsReset: async function () { var db = await idb(); return new Promise(function (res) { var tx = db.transaction(OSFS, 'readwrite'); tx.objectStore(OSFS).delete('dir'); tx.oncomplete = function () { res(true); }; tx.onerror = function () { res(false); }; }); },
    schedule: schedule
  };
  try { schedule(); } catch (e) { }
})();
