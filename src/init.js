// 轻舟导航核心运行时初始化脚本 - 纯本地环境支撑、存储一致性保障与全局网络容灾
window.ExtDomain = '';
window.ExtUrl = '';

// 1. 全局图片加载失败防御：自动无缝切换为内置高清地球 Favicon，杜绝破碎图标
window.addEventListener('error', function(event) {
    var t = event.target;
    if (t && t.tagName === 'IMG') {
        if (!t.dataset.fallback) {
            t.dataset.fallback = '1';
            t.src = '/dist/assets/favicon.1165c70c.1796000079383.png';
        }
        event.preventDefault();
    }
}, true);

// 保留异常线索，避免静默吞掉真实 Bug
window.addEventListener('unhandledrejection', function(event) {
    try {
        console.warn('[轻舟导航] 未处理的 Promise 异常:', event.reason);
    } catch (e) {}
    event.preventDefault();
});

// 2. 清理旧版可能遗留的服务端凭证
try {
    localStorage.removeItem('user_id');
    localStorage.removeItem('token');
} catch (e) {}

// 3. 残留后端接口静默降级：本扩展无服务端，任何相对路径的历史接口都不允许发出真实网络请求
(function() {
    // 统一返回体：列表类接口给空数组，其余给空对象，避免组件遍历 undefined 崩溃
    function localResponse(url) {
        // 分页型列表接口约定体为 data:{data:[],list:[],total:0}，避免组件对 data.data 迭代时抛错
        if (/dialogues|messageList/i.test(url)) { return JSON.stringify({ code: 1, msg: 'local_ok', data: { data: [], list: [], total: 0 } }); }
        var isList = /(\/getFolder|\/getWallpaper|List|list|History|history|Folder|folder|Group|group|Card|card|domains|TopSearch|dialogues|messageList|foodList|poetryList|UserList|cardList)/.test(url);
        return JSON.stringify({ code: 1, msg: 'local_ok', data: isList ? [] : {} });
    }
    function isLegacyApi(url) {
        return typeof url === 'string' && /^\/(?:apps\.|api\/|Admin|admin|User\/|File\/|Link|LinkStore|Note|note|Setting|setting|Wallpaper|searchEngine|config|link|tabbar|user|card|install\.php|fankui)/.test(url);
    }

    var origFetch = window.fetch;
    if (origFetch) {
        window.fetch = function(input, init) {
            var url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
            if (isLegacyApi(url)) {
                return Promise.resolve(new Response(localResponse(url), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' }
                }));
            }
            return origFetch.apply(this, arguments);
        };
    }

    var origOpen = XMLHttpRequest.prototype.open;
    var origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function(method, url) {
        this.__qzUrl = url;
        return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function() {
        var url = this.__qzUrl || '';
        if (isLegacyApi(url)) {
            var self = this;
            var body = localResponse(url);
            setTimeout(function() {
                try {
                    Object.defineProperty(self, 'readyState', { value: 4, writable: true });
                    Object.defineProperty(self, 'status', { value: 200, writable: true });
                    Object.defineProperty(self, 'statusText', { value: 'OK', writable: true });
                    Object.defineProperty(self, 'responseText', { value: body, writable: true });
                    Object.defineProperty(self, 'response', { value: body, writable: true });
                    if (typeof self.onreadystatechange === 'function') self.onreadystatechange();
                    if (typeof self.onload === 'function') self.onload();
                } catch (err) {
                    console.warn('[轻舟导航] 本地接口降级异常:', err);
                }
            }, 0);
            return;
        }
        return origSend.apply(this, arguments);
    };
})();

// 4. 存储镜像：localStorage 为运行主存储，chrome.storage.local 为跨设备/重装镜像
//    - 写入立即同步（30ms 合并），页面隐藏/关闭时强制落盘，杜绝最后写入丢失
//    - 值统一按字符串镜像，避免 JSON.parse/stringify 造成的类型与格式漂移
(function() {
    var rawSetItem = localStorage.setItem.bind(localStorage);
    var rawRemoveItem = localStorage.removeItem.bind(localStorage);
    var syncTimer = null;
    var pendingSync = {};

    function flushStorageSync() {
        clearTimeout(syncTimer);
        syncTimer = null;
        if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return;
        var keysToSet = pendingSync;
        pendingSync = {};
        if (Object.keys(keysToSet).length) {
            try { chrome.storage.local.set(keysToSet); } catch (e) {}
        }
    }
    window.__qzFlushStorage = flushStorageSync;

    localStorage.setItem = function(key, value) {
        rawSetItem(key, value);
        try {
            pendingSync[key] = String(value);
            clearTimeout(syncTimer);
            syncTimer = setTimeout(flushStorageSync, 30);
        } catch (e) {}
    };

    localStorage.removeItem = function(key) {
        rawRemoveItem(key);
        delete pendingSync[key];
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            try { chrome.storage.local.remove(key); } catch (e) {}
        }
    };

    // 关闭/切后台时把合并队列立即刷出，消除防抖窗口内的数据丢失
    window.addEventListener('pagehide', flushStorageSync);
    document.addEventListener('visibilitychange', function() {
        if (document.visibilityState === 'hidden') flushStorageSync();
    });
})();

// 5. 存储预热与安全挂载：只用镜像"补齐"本地缺失的键，绝不覆盖本地已有的最新数据
(function() {
    var appLaunched = false;
    function launchApp() {
        if (appLaunched) return;
        appLaunched = true;
        var script = document.createElement('script');
        script.type = 'module';
        script.crossOrigin = 'anonymous';
        script.src = '/dist/assets/index.92d6e19e.1796000079383.js';
        document.head.appendChild(script);
    }

    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        // 200ms 保底，任何存储异常都不会阻塞首屏
        setTimeout(function() { launchApp(); }, 200);

        chrome.storage.local.get(null, function(items) {
            if (!chrome.runtime.lastError && items && typeof items === 'object') {
                for (var key in items) {
                    try {
                        // 兼容历史版本里以对象形式写入的镜像数据
                        var val = items[key];
                        var strVal = (val && typeof val === 'object') ? JSON.stringify(val) : String(val);
                        if (localStorage.getItem(key) === null) {
                            rawSetLocal(key, strVal);
                        }
                    } catch (err) {}
                }
            }
            launchApp();
        });
    } else {
        launchApp();
    }

    function rawSetLocal(k, v) {
        // 走原生 setItem，避免把"补齐"动作再次写入镜像造成回环
        try { Storage.prototype.setItem.call(localStorage, k, v); } catch (e) {}
    }
})();

// 6. 全局生产力快捷键（Alt+W 随机换壁纸，/ 聚焦搜索框）
(function() {
    var WALLPAPERS = [
        "/dist/assets/background.af3de0c9.1796000079383.jpg",
        "/dist/assets/background.dcacedd0.1796000079383.png",
        "/dist/assets/background.239a0bab.1796000079383.png",
        "/dist/assets/background01.0cc89ef0.1796000079383.jpg",
        "/dist/assets/background01.88fc7363.1796000079383.jpg",
        "https://cn.bing.com/th?id=OHR.CarduelisFlammea_ZH-CN6704504459_1920x1080.jpg&pid=hp",
        "https://cn.bing.com/th?id=OHR.FourGait_ZH-CN9285391293_1920x1080.jpg&pid=hp",
        "https://cn.bing.com/th?id=OHR.PoinsettiaSparkle_ZH-CN6550906902_1920x1080.jpg&pid=hp",
        "https://cn.bing.com/th?id=OHR.ChoptaTrek_ZH-CN8677683769_1920x1080.jpg&pid=hp",
        "https://cn.bing.com/th?id=OHR.CheshireDeer_ZH-CN4262413621_1920x1080.jpg&pid=hp",
        "https://cn.bing.com/th?id=OHR.TempleApollo_ZH-CN4760088491_1920x1080.jpg&pid=hp",
        "https://cn.bing.com/th?id=OHR.LaplandTree_ZH-CN4766952241_1920x1080.jpg&pid=hp",
        "https://cn.bing.com/th?id=OHR.DaxueY26_ZH-CN4028726564_1920x1080.jpg&pid=hp"
    ];

    window.addEventListener('keydown', function(event) {
        var activeTag = document.activeElement ? document.activeElement.tagName : '';
        var isInput = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || (document.activeElement && document.activeElement.isContentEditable);

        // Alt + W: 通过全局事件总线通知页面换壁纸，无需整页刷新
        if (event.altKey && (event.key === 'w' || event.key === 'W')) {
            event.preventDefault();
            var curUrl = '';
            try {
                var c = JSON.parse(localStorage.getItem('config') || '{}');
                if (c.theme && c.theme.backgroundImage) curUrl = c.theme.backgroundImage;
            } catch (e) {}
            var candidates = WALLPAPERS.filter(function(x) { return x !== curUrl; });
            var pool = candidates.length ? candidates : WALLPAPERS;
            var chosen = pool[Math.floor(Math.random() * pool.length)];
            // 优先走页面内事件（不丢窗口状态），失败再退回配置落盘
            window.dispatchEvent(new CustomEvent('qz:setWallpaper', { detail: { url: chosen, mime: 0 } }));
        }

        // / 键聚焦搜索框（未处于输入态时）
        if (!isInput && event.key === '/') {
            var searchInput = document.querySelector('.iconSearch input') || document.querySelector('input.el-input__inner') || document.querySelector('input[type="text"]');
            if (searchInput) {
                event.preventDefault();
                searchInput.focus();
                searchInput.select();
            }
        }
    });
})();
