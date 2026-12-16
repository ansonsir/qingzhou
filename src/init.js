// 轻舟导航初始化脚本 - 纯本地运行与全局图片防破图自动兜底
window.ExtDomain = '';
window.ExtUrl = '';

// 全局捕获所有 <img> 图片加载失败事件：一旦网络图标无法获取，瞬间自动无缝切换为本地内置默认高清地球 Favicon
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

// 清理可能遗留的旧凭证
try {
    localStorage.removeItem('user_id');
    localStorage.removeItem('token');
} catch (e) {}

// 从 chrome.storage.local 预热数据到 localStorage（如果存在）
if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get(null, function (items) {
        if (chrome.runtime.lastError) return;
        if (items && typeof items === 'object') {
            for (const key of Object.keys(items)) {
                try {
                    const val = items[key];
                    const strVal = typeof val === 'object' ? JSON.stringify(val) : String(val);
                    if (localStorage.getItem(key) !== strVal) {
                        localStorage.setItem(key, strVal);
                    }
                } catch (err) {}
            }
        }
    });
}
