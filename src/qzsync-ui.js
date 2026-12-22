/* 轻舟导航 · 云端同步设置页交互逻辑（必须外部文件：MV3 CSP 禁止内联脚本）*/
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var box = $('qzLog');

  function log(msg, cls) {
    var t = new Date().toLocaleTimeString();
    var line = document.createElement('div');
    line.textContent = '[' + t + '] ';
    var s = document.createElement('span');
    s.className = cls || '';
    s.textContent = String(msg);
    line.appendChild(s);
    box.insertBefore(line, box.firstChild);
  }

  function syncUI() {
    var c = window.QZSync.cfg();
    $('qzOn').checked = c.on; $('qzChannel').value = c.channel; $('qzEnc').checked = c.enc;
    $('qzAuto').checked = c.auto; $('qzEvery').value = c.everyMin;
    $('qzWurl').value = c.webdav.url; $('qzWuser').value = c.webdav.user;
    $('qzGtoken').value = c.gist.token; $('qzGid').value = c.gist.id;
    ['fs', 'webdav', 'gist'].forEach(function (k) {
      $('p-' + k).style.display = c.channel === k ? 'block' : 'none';
    });
    window.QZSync.status().then(function (s) {
      $('qzLocal').textContent = s.local.items;
      $('qzBytes').textContent = (s.local.bytes / 1024).toFixed(1) + ' KB';
      $('qzTarget').textContent = s.target || '—';
      $('qzTime').textContent = s.lastSync ? new Date(s.lastSync).toLocaleString() : '从未';
      $('qzKey').textContent = s.hasKey ? '已解锁' : (s.enc ? '待输入口令' : '未启用加密');
      $('qzFs').textContent = s.fsReady ? '已授权' : '未授权';
      if (s.lastError) $('qzErr').textContent = s.lastError; else $('qzErr').textContent = '无';
    });
  }

  function bind(id, ev, fn) {
    var el = $(id);
    if (!el) return;
    el.addEventListener(ev, function (e) {
      try {
        var r = fn(e);
        if (r && r.then) r.catch(function (x) { log('✗ ' + (x && x.message || x), 'bad'); syncUI(); });
      } catch (x) { log('✗ ' + (x && x.message || x), 'bad'); }
    });
  }

  bind('qzOn', 'change', function () {
    var v = $('qzOn').checked;
    window.QZSync.save({ on: v });
    log(v ? '已启用云同步（仍需选择通道才会真正联网）' : '已停用云同步，此后不再产生任何请求', v ? 'ok' : '');
    syncUI();
  });
  bind('qzChannel', 'change', function () { window.QZSync.save({ channel: $('qzChannel').value }); syncUI(); });
  bind('qzEnc', 'change', function () { window.QZSync.save({ enc: $('qzEnc').checked }); syncUI(); });
  bind('qzAuto', 'change', function () { window.QZSync.save({ auto: $('qzAuto').checked }); syncUI(); });
  bind('qzEvery', 'change', function () { window.QZSync.save({ everyMin: Math.max(5, Number($('qzEvery').value) || 30) }); syncUI(); });

  [['qzWurl', 'url'], ['qzWuser', 'user']].forEach(function (pair) {
    bind(pair[0], 'change', function () {
      var c = window.QZSync.cfg();
      c.webdav[pair[1]] = $(pair[0]).value.trim();
      window.QZSync.save({ webdav: c.webdav }); syncUI();
    });
  });
  bind('qzWpass', 'change', function () {
    var c = window.QZSync.cfg(); c.webdav.pass = $('qzWpass').value;
    window.QZSync.save({ webdav: c.webdav }); log('WebDAV 凭据已保存到本机存储');
  });
  [['qzGtoken', 'token'], ['qzGid', 'id']].forEach(function (pair) {
    bind(pair[0], 'change', function () {
      var c = window.QZSync.cfg(); c.gist[pair[1]] = $(pair[0]).value.trim();
      window.QZSync.save({ gist: c.gist }); syncUI();
    });
  });

  bind('qzFsPick', 'click', async function () { await window.QZSync.fsPick(); log('已授权本地同步文件夹', 'ok'); syncUI(); });
  bind('qzFsReset', 'click', async function () { await window.QZSync.fsReset(); log('已解除文件夹授权'); syncUI(); });
  bind('qzWtest', 'click', function (ev) {
    // 必须同步把权限弹窗发出去（先于任何 await / 先于任何日志写入的异步链）
    var url = (($('qzWurl') || {}).value || '').trim();
    if (!url) { log('请先填写 WebDAV 地址', 'bad'); return; }
    // 同步落盘当前输入（change 事件可能还没触发），且同步写不影响用户手势
    var cc = window.QZSync.cfg();
    window.QZSync.save({ webdav: { url: url, user: (($('qzWuser') || {}).value || '').trim(), pass: ($('qzWpass') || {}).value || '', host: cc.webdav.host || '' } });
    return window.QZSync.requestOrigin(url).then(function (grant) {
      if (!grant.granted) log('✗ 域名授权被拒绝：' + (grant.reason || '未确认'), 'bad');
      else log('域名授权已通过（' + grant.origin + '），正在连接…', 'ok');
      return window.QZSync.test(grant);
    }).then(function () { log('WebDAV 连接成功', 'ok'); syncUI(); });
  });
  bind('qzGtest', 'click', async function () { var r = await window.QZSync.test(); log('GitHub 令牌有效：' + r, 'ok'); });
  bind('qzUnlock', 'click', async function () {
    var p = $('qzPass').value;
    if (!p) { log('请先输入口令', 'bad'); return; }
    await window.QZSync.unlock(p);
    $('qzPass').value = '';
    log('密钥已在内存中派生（口令不落盘、不出网）', 'ok'); syncUI();
  });
  bind('qzLock', 'click', function () { return window.QZSync.unlock('').then(function () { log('已锁定'); syncUI(); }); });
  bind('qzPush', 'click', async function () {
    log('正在上传…');
    var r = await window.QZSync.push();
    log('↑ 已上传 ' + (r.bytes / 1024).toFixed(1) + ' KB' + (r.ref ? '，引用 ' + r.ref : ''), 'ok'); syncUI();
  });
  bind('qzPreview', 'click', async function () {
    var r = await window.QZSync.pull({ dryRun: true });
    log(r.ok ? '云端存在备份，含 ' + r.items + ' 个桌面条目' : ('云端情况：' + (r.reason || '无')), r.ok ? 'ok' : '');
  });
  bind('qzPull', 'click', async function () {
    if (!window.confirm('将用云端备份覆盖本机数据（覆盖前会自动留存本机快照）。继续？')) return;
    var r = await window.QZSync.pull();
    if (!r.ok) { log(r.reason || '未取到云端备份', 'bad'); return; }
    log('↓ 已恢复 ' + r.wrote + ' 项，正在打开导航页…', 'ok');
    setTimeout(function () { location.href = '/dist/index.html'; }, 900);
  });
  bind('qzOpen', 'click', function () { location.href = '/dist/index.html'; });

  syncUI();
  window.addEventListener('focus', syncUI);
})();
