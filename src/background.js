const targetUrl = chrome.runtime.getURL("dist/index.html");

// 扩展安装或更新时安全打开轻舟导航主页
chrome.runtime.onInstalled.addListener((detail) => {
    try {
        if (detail.reason === chrome.runtime.OnInstalledReason.INSTALL) {
            chrome.tabs.create({ url: targetUrl }).catch(() => {});
        }
    } catch (e) {}
});

// 点击浏览器工具栏扩展图标直达轻舟导航页
chrome.action.onClicked.addListener(() => {
    try {
        chrome.tabs.create({ url: targetUrl }).catch(() => {});
    } catch (e) {}
});

// 拦截新标签页打开：毫秒级秒切为独立扩展导航页面，彻底消除 Chrome 强制注入的底部 newtab-footer 按钮条
chrome.tabs.onCreated.addListener((tab) => {
    try {
        if (!tab || typeof tab.id !== "number") return;
        const u = tab.pendingUrl || tab.url || "";
        if (u === "chrome://newtab/" || u === "chrome://new-tab-page/") {
            chrome.tabs.update(tab.id, { url: targetUrl }).catch(() => {});
        }
    } catch (e) {}
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    try {
        if (typeof tabId !== "number") return;
        const u = (changeInfo && changeInfo.url) ? changeInfo.url : "";
        if (u === "chrome://newtab/" || u === "chrome://new-tab-page/") {
            chrome.tabs.update(tabId, { url: targetUrl }).catch(() => {});
        }
    } catch (e) {}
});
