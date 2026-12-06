/**
 * Pixiv 插画小说快捷下载助手 - 页面内容脚本
 * 负责：同源 Ajax 作品数据拉取、详情页悬浮下载条、列表卡片快捷按钮与 Alt 悬停秒下、页面扫描
 */
(function initPixivContentScript() {
  'use strict';

  const { parsePixivUrl } = window.PixivUtils || {};
  if (!parsePixivUrl) return;

  const FLOATING_BAR_ID = 'pqd-floating-bar';
  const CARD_BTN_CLASS = 'pqd-card-dl-btn';
  const TOAST_ID = 'pqd-toast';

  const metaCache = {
    illust: new Map(),
    novel: new Map()
  };

  let currentSettings = {
    showHoverBar: true,
    altHoverDownload: true,
    novelFormat: 'both'
  };
  let downloadedKeys = {};
  let lastUrl = location.href;
  let activeHoverBtn = null;
  let activeHoverTarget = null;
  let lastAltWorkKey = '';
  let lastAltTime = 0;

  /**
   * 同步扩展设置与已下载去重表
   */
  async function syncStateFromBackground() {
    try {
      const [settingsRes, historyRes] = await Promise.all([
        chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }),
        chrome.runtime.sendMessage({ type: 'GET_HISTORY' })
      ]);
      if (settingsRes?.ok && settingsRes.settings) {
        currentSettings = settingsRes.settings;
      }
      if (historyRes?.ok && historyRes.keys) {
        downloadedKeys = historyRes.keys;
      }
    } catch {
      // 忽略扩展重载瞬间的通信错误
    }
  }

  /**
   * 在页面右下角显示短暂提示 Toast
   * @param {string} message 提示文字
   * @param {'info'|'success'|'error'} [level='info'] 提示级别
   */
  function showToast(message, level = 'info') {
    let toast = document.getElementById(TOAST_ID);
    if (!toast) {
      toast = document.createElement('div');
      toast.id = TOAST_ID;
      document.documentElement.appendChild(toast);
    }
    toast.textContent = message;
    toast.dataset.level = level;
    toast.classList.add('pqd-toast-visible');
    clearTimeout(toast._hideTimer);
    toast._hideTimer = setTimeout(() => {
      toast.classList.remove('pqd-toast-visible');
    }, 2600);
  }

  /**
   * 请求 Pixiv 同源 JSON 接口
   * @param {string} apiPath 相对 API 路径
   * @returns {Promise<any>} Pixiv body 数据
   */
  async function fetchPixivJson(apiPath) {
    const resp = await fetch(apiPath, {
      credentials: 'include',
      headers: {
        Accept: 'application/json'
      }
    });
    if (!resp.ok) {
      throw new Error(`Pixiv 接口响应异常 (${resp.status})`);
    }
    const json = await resp.json();
    if (json.error) {
      throw new Error(json.message || '作品不存在或当前账号无权限查看');
    }
    return json.body;
  }

  /**
   * 获取并规范化插画作品元数据（含全部原图直链）
   * @param {string} illustId 插画 ID
   * @returns {Promise<object>} 插画元信息
   */
  async function getIllustMeta(illustId) {
    const id = String(illustId);
    if (metaCache.illust.has(id)) {
      return metaCache.illust.get(id);
    }

    const [detail, pagesBody] = await Promise.all([
      fetchPixivJson(`/ajax/illust/${id}`),
      fetchPixivJson(`/ajax/illust/${id}/pages`)
    ]);

    const pages = Array.isArray(pagesBody)
      ? pagesBody.map((p) => p?.urls?.original || p?.urls?.regular).filter(Boolean)
      : [];

    if (pages.length === 0 && detail?.urls?.original) {
      pages.push(detail.urls.original);
    }

    const tags = Array.isArray(detail?.tags?.tags)
      ? detail.tags.tags.map((t) => t.tag).filter(Boolean)
      : [];

    const meta = {
      id,
      kind: pages.length > 1 ? 'manga' : 'illust',
      title: detail?.illustTitle || detail?.title || `illust_${id}`,
      userName: detail?.userName || 'unknown_artist',
      userId: detail?.userId ? String(detail.userId) : '',
      pageCount: pages.length || Number(detail?.pageCount) || 1,
      illustType: Number(detail?.illustType) || 0,
      thumbUrl: detail?.urls?.thumb || detail?.urls?.small || '',
      tags,
      pages
    };

    metaCache.illust.set(id, meta);
    return meta;
  }

  /**
   * 获取并规范化小说作品完整内容
   * @param {string} novelId 小说 ID
   * @returns {Promise<object>} 小说详情对象
   */
  async function getNovelMeta(novelId) {
    const id = String(novelId);
    if (metaCache.novel.has(id)) {
      return metaCache.novel.get(id);
    }

    const body = await fetchPixivJson(`/ajax/novel/${id}`);
    metaCache.novel.set(id, body);
    return body;
  }

  /**
   * 触发单作品下载并给出页面反馈
   * @param {'illust'|'novel'} kind 作品类型
   * @param {string} id 作品 ID
   * @param {object} [options] 附加参数
   */
  async function triggerQuickDownload(kind, id, options = {}) {
    try {
      showToast(kind === 'novel' ? `正在抓取小说 #${id}...` : `正在抓取作品 #${id}...`, 'info');
      if (kind === 'novel') {
        const novelData = await getNovelMeta(id);
        const res = await chrome.runtime.sendMessage({
          type: 'DOWNLOAD_NOVEL',
          novelId: id,
          novelData,
          format: options.format || 'auto',
          force: options.force !== false
        });
        if (!res?.ok) throw new Error(res?.error || '小说下载失败');
        if (res.skipped) {
          showToast(`小说 #${id} 已在下载记录中`, 'info');
        } else {
          downloadedKeys[`novel_${id}_txt`] = Date.now();
          downloadedKeys[`novel_${id}_md`] = Date.now();
          downloadedKeys[`novel_${id}_txt+md`] = Date.now();
          showToast(`小说《${novelData.title || id}》已保存！`, 'success');
        }
      } else {
        const meta = await getIllustMeta(id);
        const res = await chrome.runtime.sendMessage({
          type: 'DOWNLOAD_ILLUST',
          illustId: id,
          meta,
          mode: options.mode || 'auto',
          force: options.force !== false
        });
        if (!res?.ok) throw new Error(res?.error || '插画下载失败');
        if (res.skipped) {
          showToast(`插画 #${id} 已在下载记录中`, 'info');
        } else {
          downloadedKeys[`illust_${id}`] = Date.now();
          const tip = meta.pageCount > 1 ? `（共 ${meta.pageCount}P）` : '';
          showToast(`《${meta.title}》${tip}下载完成！`, 'success');
        }
      }
      renderFloatingBar();
    } catch (err) {
      showToast(err.message || '下载失败，请检查登录状态', 'error');
    }
  }

  /**
   * 创建带统一样式的按钮元素
   * @param {string} label 按钮文字
   * @param {string} className CSS 类名
   * @param {() => void} onClick 点击事件回调
   * @returns {HTMLButtonElement} 按钮元素
   */
  function createActionButton(label, className, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.textContent = label;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  /**
   * 在作品详情页渲染右下角悬浮操作条
   */
  async function renderFloatingBar() {
    const existing = document.getElementById(FLOATING_BAR_ID);
    const parsed = parsePixivUrl(location.href);

    if (!currentSettings.showHoverBar || (parsed.type !== 'illust' && parsed.type !== 'novel')) {
      if (existing) existing.remove();
      return;
    }

    const bar = existing || document.createElement('div');
    bar.id = FLOATING_BAR_ID;
    bar.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'pqd-bar-header';
    const badge = document.createElement('span');
    badge.className = 'pqd-bar-badge';
    badge.textContent = parsed.type === 'novel' ? 'Pixiv 小说' : 'Pixiv 插画';
    header.appendChild(badge);

    const statusSpan = document.createElement('span');
    statusSpan.className = 'pqd-bar-status';
    header.appendChild(statusSpan);
    bar.appendChild(header);

    const actions = document.createElement('div');
    actions.className = 'pqd-bar-actions';

    if (parsed.type === 'illust') {
      const downloaded = Boolean(downloadedKeys[`illust_${parsed.id}`]);
      statusSpan.textContent = downloaded ? '已保存过 ✓' : `#${parsed.id}`;

      actions.appendChild(
        createActionButton('下原图', 'pqd-btn pqd-btn-primary', () =>
          triggerQuickDownload('illust', parsed.id, { mode: 'individual', force: true })
        )
      );
      actions.appendChild(
        createActionButton('打包 ZIP', 'pqd-btn pqd-btn-secondary', () =>
          triggerQuickDownload('illust', parsed.id, { mode: 'zip', force: true })
        )
      );
    } else {
      const downloaded = Boolean(
        downloadedKeys[`novel_${parsed.id}_txt+md`] ||
          downloadedKeys[`novel_${parsed.id}_txt`] ||
          downloadedKeys[`novel_${parsed.id}_md`]
      );
      statusSpan.textContent = downloaded ? '已保存过 ✓' : `#${parsed.id}`;

      actions.appendChild(
        createActionButton('下 TXT', 'pqd-btn pqd-btn-primary', () =>
          triggerQuickDownload('novel', parsed.id, { format: 'txt', force: true })
        )
      );
      actions.appendChild(
        createActionButton('下 MD', 'pqd-btn pqd-btn-secondary', () =>
          triggerQuickDownload('novel', parsed.id, { format: 'md', force: true })
        )
      );
      actions.appendChild(
        createActionButton('双格式', 'pqd-btn pqd-btn-ghost', () =>
          triggerQuickDownload('novel', parsed.id, { format: 'both', force: true })
        )
      );
    }

    bar.appendChild(actions);

    if (!existing) {
      document.documentElement.appendChild(bar);
    }

    // 异步补全页数或字数提示（不阻塞首屏按钮显示）
    try {
      if (parsed.type === 'illust') {
        const meta = await getIllustMeta(parsed.id);
        if (location.href.includes(parsed.id)) {
          statusSpan.textContent = `${meta.pageCount}P · ${downloadedKeys[`illust_${parsed.id}`] ? '已保存 ✓' : `#${parsed.id}`}`;
        }
      } else {
        const novel = await getNovelMeta(parsed.id);
        if (location.href.includes(parsed.id)) {
          const chars = novel.characterCount || (novel.content ? novel.content.length : 0);
          statusSpan.textContent = `${chars} 字`;
        }
      }
    } catch {
      // 静默忽略后台预览请求错误
    }
  }

  /**
   * 定位并隐藏卡片右上角快捷悬浮按钮
   */
  function hideCardHoverBtn() {
    if (activeHoverBtn) {
      activeHoverBtn.style.display = 'none';
    }
    activeHoverTarget = null;
  }

  /**
   * 绑定列表卡片悬停快捷按钮与 Alt 秒下
   */
  function attachHoverListeners() {
    document.addEventListener('mouseover', (event) => {
      if (!currentSettings.showHoverBar && !currentSettings.altHoverDownload) return;
      const anchor = event.target?.closest?.('a[href*="/artworks/"], a[href*="/novel/show.php"]');
      if (!anchor) return;
      // 忽略当前悬浮条内部元素
      if (anchor.closest(`#${FLOATING_BAR_ID}`)) return;

      const parsed = parsePixivUrl(anchor.href);
      if (parsed.type !== 'illust' && parsed.type !== 'novel') return;

      // Alt 悬停直接触发秒下
      if (event.altKey && currentSettings.altHoverDownload) {
        const key = `${parsed.type}_${parsed.id}`;
        const now = Date.now();
        if (key !== lastAltWorkKey || now - lastAltTime > 1800) {
          lastAltWorkKey = key;
          lastAltTime = now;
          triggerQuickDownload(parsed.type, parsed.id, { force: false });
        }
      }

      if (!currentSettings.showHoverBar) return;

      const rect = anchor.getBoundingClientRect();
      if (rect.width < 64 || rect.height < 64) return;

      if (!activeHoverBtn) {
        activeHoverBtn = document.createElement('button');
        activeHoverBtn.type = 'button';
        activeHoverBtn.className = CARD_BTN_CLASS;
        activeHoverBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (activeHoverTarget) {
            triggerQuickDownload(activeHoverTarget.type, activeHoverTarget.id, { force: true });
          }
        });
        document.documentElement.appendChild(activeHoverBtn);
      }

      activeHoverTarget = parsed;
      activeHoverBtn.textContent = parsed.type === 'novel' ? '↓ 小说' : '↓ 原图';
      activeHoverBtn.style.top = `${Math.max(6, rect.top + 8)}px`;
      activeHoverBtn.style.left = `${Math.max(6, rect.right - 68)}px`;
      activeHoverBtn.style.display = 'inline-flex';
    });

    document.addEventListener('scroll', hideCardHoverBtn, { passive: true });
  }

  /**
   * 扫描当前网页可识别的插画与小说作品清单（用于弹窗批量操作）
   * @returns {Promise<object>} 页面信息与扫描清单
   */
  async function scanCurrentPage() {
    const current = parsePixivUrl(location.href);
    let primaryWork = null;

    if (current.type === 'illust') {
      try {
        primaryWork = await getIllustMeta(current.id);
      } catch (err) {
        primaryWork = { id: current.id, kind: 'illust', title: `作品 #${current.id}`, error: err.message };
      }
    } else if (current.type === 'novel') {
      try {
        const novel = await getNovelMeta(current.id);
        primaryWork = {
          id: current.id,
          kind: 'novel',
          title: novel.title || `小说 #${current.id}`,
          userName: novel.userName || '未知作者',
          characterCount: novel.characterCount || (novel.content ? novel.content.length : 0)
        };
      } catch (err) {
        primaryWork = { id: current.id, kind: 'novel', title: `小说 #${current.id}`, error: err.message };
      }
    }

    const seen = new Set();
    const items = [];
    const anchors = document.querySelectorAll('a[href*="/artworks/"], a[href*="/novel/show.php"]');

    for (const anchor of anchors) {
      if (anchor.closest(`#${FLOATING_BAR_ID}`)) continue;
      const parsed = parsePixivUrl(anchor.href);
      if (parsed.type !== 'illust' && parsed.type !== 'novel') continue;

      const key = `${parsed.type}_${parsed.id}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const img = anchor.querySelector('img');
      const rawTitle =
        anchor.getAttribute('title') ||
        img?.getAttribute('alt') ||
        anchor.textContent?.trim() ||
        `${parsed.type === 'novel' ? '小说' : '作品'} #${parsed.id}`;

      items.push({
        kind: parsed.type,
        id: parsed.id,
        title: rawTitle.slice(0, 80),
        thumbUrl: img?.currentSrc || img?.src || '',
        url: parsed.normalizedUrl
      });

      if (items.length >= 200) break;
    }

    return {
      pageUrl: location.href,
      pageType: current.type,
      primaryWork,
      items
    };
  }

  /**
   * 监听 SPA URL 变动，自动刷新详情页悬浮操作条
   */
  function watchUrlChanges() {
    setInterval(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        hideCardHoverBtn();
        renderFloatingBar();
      }
    }, 500);
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    (async () => {
      switch (message?.type) {
        case 'FETCH_ILLUST_META': {
          const data = await getIllustMeta(message.illustId);
          sendResponse({ ok: true, data });
          break;
        }
        case 'FETCH_NOVEL_META': {
          const data = await getNovelMeta(message.novelId);
          sendResponse({ ok: true, data });
          break;
        }
        case 'SCAN_PAGE': {
          const scanResult = await scanCurrentPage();
          sendResponse({ ok: true, data: scanResult });
          break;
        }
        case 'REFRESH_SETTINGS': {
          await syncStateFromBackground();
          renderFloatingBar();
          sendResponse({ ok: true });
          break;
        }
        default:
          sendResponse({ ok: false, error: 'Content Script 未知消息' });
      }
    })().catch((err) => {
      sendResponse({ ok: false, error: err?.message || '页面读取失败' });
    });

    return true;
  });

  syncStateFromBackground().then(() => {
    renderFloatingBar();
    attachHoverListeners();
    watchUrlChanges();
  });
})();
