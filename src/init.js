// 轻舟导航核心运行时初始化脚本 - 纯本地环境支撑、存储竞态消除与全局网络容灾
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

window.addEventListener('unhandledrejection', function(event) {
    event.preventDefault();
});

// 2. 清理旧版可能遗留的服务端凭证
try {
    localStorage.removeItem('user_id');
    localStorage.removeItem('token');
} catch (e) {}

// 3. 纯本地离线服务驱动：智能拦截并本地处理 todo、topSearch、用户等无服务端接口，杜绝 404
(function() {
    function handleLocalTodoApi(url, postData) {
        var payload = postData;
        if (typeof postData === 'string') {
            try { payload = JSON.parse(postData); } catch(e) {}
        }
        if (url.indexOf('getFolderAndToDo') !== -1) {
            var f = [];
            var td = [];
            try { f = JSON.parse(localStorage.getItem('toDoFolders') || '[]'); } catch(e) {}
            try { td = JSON.parse(localStorage.getItem('toDoList') || '[]'); } catch(e) {}
            return { code: 1, msg: 'ok', data: { folder: f, todo: td } };
        }
        if (url.indexOf('createToDo') !== -1) {
            var tdList = [];
            try { tdList = JSON.parse(localStorage.getItem('toDoList') || '[]'); } catch(e) {}
            if (payload) {
                if (!payload.id) {
                    payload.id = Date.now().toString(36) + Math.random().toString(36).substr(2, 5);
                }
                var existIdx = -1;
                for (var i = 0; i < tdList.length; i++) {
                    if (String(tdList[i].id) === String(payload.id)) {
                        existIdx = i;
                        break;
                    }
                }
                if (existIdx >= 0) {
                    tdList[existIdx] = Object.assign(tdList[existIdx], payload);
                } else {
                    tdList.unshift(payload);
                }
                localStorage.setItem('toDoList', JSON.stringify(tdList));
            }
            return { code: 1, msg: '保存成功', data: payload };
        }
        if (url.indexOf('delToDo') !== -1) {
            var tdList2 = [];
            try { tdList2 = JSON.parse(localStorage.getItem('toDoList') || '[]'); } catch(e) {}
            var delId = payload ? (payload.id || payload.ids) : null;
            if (delId) {
                tdList2 = tdList2.filter(function(item) {
                    return String(item.id) !== String(delId);
                });
                localStorage.setItem('toDoList', JSON.stringify(tdList2));
            }
            return { code: 1, msg: '删除成功', data: [] };
        }
        if (url.indexOf('createFolder') !== -1) {
            var fList = [];
            try { fList = JSON.parse(localStorage.getItem('toDoFolders') || '[]'); } catch(e) {}
            if (payload) {
                if (!payload.id) {
                    payload.id = Date.now().toString(36) + Math.random().toString(36).substr(2, 5);
                }
                var existF = -1;
                for (var j = 0; j < fList.length; j++) {
                    if (String(fList[j].id) === String(payload.id)) {
                        existF = j;
                        break;
                    }
                }
                if (existF >= 0) {
                    fList[existF] = Object.assign(fList[existF], payload);
                } else {
                    fList.push(payload);
                }
                localStorage.setItem('toDoFolders', JSON.stringify(fList));
            }
            return { code: 1, msg: '保存成功', data: payload };
        }
        if (url.indexOf('delFolder') !== -1) {
            var fList2 = [];
            try { fList2 = JSON.parse(localStorage.getItem('toDoFolders') || '[]'); } catch(e) {}
            var delFId = payload ? (payload.id || payload.ids) : null;
            if (delFId) {
                fList2 = fList2.filter(function(item) {
                    return String(item.id) !== String(delFId);
                });
                localStorage.setItem('toDoFolders', JSON.stringify(fList2));
            }
            return { code: 1, msg: '删除成功', data: [] };
        }
        return { code: 1, msg: 'local_ok', data: [] };
    }

    var origFetch = window.fetch;
    if (origFetch) {
        window.fetch = function(input, init) {
            var url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
            if (url && url.indexOf('/apps.todo.') !== -1) {
                var body = init ? init.body : null;
                var res = handleLocalTodoApi(url, body);
                return Promise.resolve(new Response(JSON.stringify(res), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' }
                }));
            }
            if (url && (
                url.startsWith('/apps.topSearch.') ||
                url.startsWith('/apps.announcement.') ||
                url.startsWith('/apps.ai.') ||
                url.startsWith('/User/') ||
                url.startsWith('/File/') ||
                url.startsWith('/admin') ||
                url.startsWith('/Admin/') ||
                url.startsWith('/Setting/delExt') ||
                url.startsWith('/Link/refreshWebAppCache') ||
                url.startsWith('/fankui/api.php')
            )) {
                return Promise.resolve(new Response(JSON.stringify({ code: 1, msg: "local_ok", data: [] }), {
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
        this.__url = url;
        return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function(data) {
        var url = this.__url || '';
        if (typeof url === 'string') {
            if (url.indexOf('/apps.todo.') !== -1) {
                var selfTodo = this;
                var resData = handleLocalTodoApi(url, data);
                setTimeout(function() {
                    try {
                        Object.defineProperty(selfTodo, 'readyState', { value: 4, writable: true });
                        Object.defineProperty(selfTodo, 'status', { value: 200, writable: true });
                        Object.defineProperty(selfTodo, 'statusText', { value: 'OK', writable: true });
                        var jsonStr = JSON.stringify(resData);
                        Object.defineProperty(selfTodo, 'responseText', { value: jsonStr, writable: true });
                        Object.defineProperty(selfTodo, 'response', { value: jsonStr, writable: true });
                        if (typeof selfTodo.onreadystatechange === 'function') selfTodo.onreadystatechange();
                        if (typeof selfTodo.onload === 'function') selfTodo.onload();
                    } catch(err) {}
                }, 10);
                return;
            }
            if (
                url.startsWith('/apps.topSearch.') ||
                url.startsWith('/apps.announcement.') ||
                url.startsWith('/apps.ai.') ||
                url.startsWith('/User/') ||
                url.startsWith('/File/') ||
                url.startsWith('/admin') ||
                url.startsWith('/Admin/') ||
                url.startsWith('/Setting/delExt') ||
                url.startsWith('/Link/refreshWebAppCache') ||
                url.startsWith('/fankui/api.php')
            ) {
                var self = this;
                setTimeout(function() {
                    try {
                        Object.defineProperty(self, 'readyState', { value: 4, writable: true });
                        Object.defineProperty(self, 'status', { value: 200, writable: true });
                        Object.defineProperty(self, 'statusText', { value: 'OK', writable: true });
                        var jsonStr2 = JSON.stringify({ code: 1, msg: "local_ok", data: [] });
                        Object.defineProperty(self, 'responseText', { value: jsonStr2, writable: true });
                        Object.defineProperty(self, 'response', { value: jsonStr2, writable: true });
                        if (typeof self.onreadystatechange === 'function') self.onreadystatechange();
                        if (typeof self.onload === 'function') self.onload();
                    } catch(err) {}
                }, 10);
                return;
            }
        }
        return origSend.apply(this, arguments);
    };
})();

// 4. 双向持久化保障：劫持 localStorage.setItem，自动同步至 chrome.storage.local
(function() {
    var rawSetItem = localStorage.setItem.bind(localStorage);
    var rawRemoveItem = localStorage.removeItem.bind(localStorage);
    var syncTimer = null;
    var pendingSync = {};

    function flushStorageSync() {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            var keysToSet = pendingSync;
            pendingSync = {};
            try {
                chrome.storage.local.set(keysToSet);
            } catch(e) {}
        }
    }

    localStorage.setItem = function(key, value) {
        rawSetItem(key, value);
        try {
            var parsedVal;
            try {
                parsedVal = JSON.parse(value);
            } catch(e) {
                parsedVal = String(value);
            }
            pendingSync[key] = parsedVal;
            clearTimeout(syncTimer);
            syncTimer = setTimeout(flushStorageSync, 50);
        } catch(e) {}
    };

    localStorage.removeItem = function(key) {
        rawRemoveItem(key);
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            try {
                chrome.storage.local.remove(key);
            } catch(e) {}
        }
    };
})();

// 5. 存储预热与应用安全挂载（消除首次/冷启动读取数据异步竞态）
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
        // 设置 200ms 超时保底，确保不会因为任何存储异常阻塞启动
        var timeoutId = setTimeout(function() {
            launchApp();
        }, 200);

        chrome.storage.local.get(null, function(items) {
            clearTimeout(timeoutId);
            if (!chrome.runtime.lastError && items && typeof items === 'object') {
                for (var key in items) {
                    try {
                        var val = items[key];
                        var strVal = typeof val === 'object' ? JSON.stringify(val) : String(val);
                        if (localStorage.getItem(key) !== strVal) {
                            localStorage.setItem(key, strVal);
                        }
                    } catch(err) {}
                }
            }
            launchApp();
        });
    } else {
        launchApp();
    }
})();

// 6. 全局生产力快捷键支持（Alt + W 随机秒切壁纸，/ 键聚焦主搜索栏）
(function() {
    window.addEventListener('keydown', function(event) {
        var activeTag = document.activeElement ? document.activeElement.tagName : '';
        var isInput = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || (document.activeElement && document.activeElement.isContentEditable);

        // Alt + W: 随机切换壁纸
        if (event.altKey && (event.key === 'w' || event.key === 'W')) {
            event.preventDefault();
            var pool = [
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
            var curUrl = '';
            try {
                var c = JSON.parse(localStorage.getItem('config') || '{}');
                if (c.theme && c.theme.backgroundImage) curUrl = c.theme.backgroundImage;
            } catch(e) {}
            var candidates = pool.filter(function(x) { return x !== curUrl; });
            var chosen = (candidates.length > 0 ? candidates : pool)[Math.floor(Math.random() * (candidates.length > 0 ? candidates.length : pool.length))];
            try {
                var cfg = JSON.parse(localStorage.getItem('config') || '{}');
                if (!cfg.theme) cfg.theme = {};
                cfg.theme.backgroundImage = chosen;
                cfg.theme.backgroundMime = 0;
                localStorage.setItem('config', JSON.stringify(cfg));
                location.reload();
            } catch(e) {}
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
