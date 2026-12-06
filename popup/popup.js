/**
 * Pixiv 插画小说快捷下载助手 - 弹窗控制台逻辑
 */
(function initPopup() {
  'use strict';

  const tabButtons = document.querySelectorAll('.tab-btn');
  const tabPanels = document.querySelectorAll('.tab-panel');

  const nonPixivNotice = document.getElementById('non-pixiv-notice');
  const pixivWorkspace = document.getElementById('pixiv-workspace');
  const primaryCard = document.getElementById('primary-card');
  const scanList = document.getElementById('scan-list');
  const selectedCountEl = document.getElementById('selected-count');
  const batchBtn = document.getElementById('btn-batch-download');

  const progressCard = document.getElementById('batch-progress');
  const progressText = document.getElementById('batch-progress-text');
  const progressFill = document.getElementById('batch-progress-fill');
  const cancelBatchBtn = document.getElementById('btn-cancel-batch');

  const historyList = document.getElementById('history-list');
  const historySummary = document.getElementById('history-summary');
  const savedTip = document.getElementById('settings-saved-tip');

  let activeTabId = null;
  let scannedItems = [];
  let currentFilter = 'all';
  const selectedKeys = new Set();
  let downloadedKeys = {};
  let batchPollTimer = null;

  /**
   * 创建带文本内容的元素，避免拼 HTML 字符串引发 XSS
   * @param {string} tag HTML 标签名
   * @param {string} [className] 类名
   * @param {string} [text] 文本内容
   * @returns {HTMLElement} DOM 元素
   */
  function createEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  /**
   * 切换主标签页
   * @param {string} targetTab 目标标签名
   */
  function switchTab(targetTab) {
    tabButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === targetTab);
    });
    tabPanels.forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${targetTab}`);
    });

    if (targetTab === 'history') {
      loadHistory();
    }
  }

  tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.getElementById('btn-open-pixiv').addEventListener('click', () => {
    chrome.tabs.create({ url: 'https://www.pixiv.net/' });
  });

  /**
   * 渲染详情页主作品直达卡片
   * @param {object|null} work 主作品元信息
   */
  function renderPrimaryCard(work) {
    primaryCard.innerHTML = '';
    if (!work) {
      primaryCard.classList.add('hidden');
      return;
    }

    primaryCard.classList.remove('hidden');

    const top = createEl('div', 'primary-top');
    const isNovel = work.kind === 'novel';
    top.appendChild(
      createEl('span', `kind-badge ${isNovel ? 'novel' : 'illust'}`, isNovel ? '当前小说' : '当前插画')
    );
    top.appendChild(createEl('span', 'muted', `#${work.id}`));
    primaryCard.appendChild(top);

    primaryCard.appendChild(createEl('div', 'primary-title', work.title || `作品 #${work.id}`));

    if (work.error) {
      primaryCard.appendChild(createEl('div', 'primary-meta', `读取失败：${work.error}`));
      return;
    }

    const metaText = isNovel
      ? `作者：${work.userName || '-'} · ${work.characterCount || 0} 字`
      : `画师：${work.userName || '-'} · 共 ${work.pageCount || 1} 页`;
    primaryCard.appendChild(createEl('div', 'primary-meta', metaText));

    const actions = createEl('div', 'primary-actions');

    if (isNovel) {
      const btnTxt = createEl('button', 'btn btn-primary', '下载 TXT');
      const btnMd = createEl('button', 'btn btn-secondary', '下载 MD');
      const btnBoth = createEl('button', 'btn btn-ghost', '双格式');
      btnTxt.type = btnMd.type = btnBoth.type = 'button';

      const runNovel = async (fmt, triggerBtn) => {
        triggerBtn.disabled = true;
        try {
          await chrome.runtime.sendMessage({
            type: 'DOWNLOAD_NOVEL',
            novelId: work.id,
            format: fmt,
            force: true,
            tabId: activeTabId
          });
          triggerBtn.textContent = '已触发 ✓';
        } finally {
          setTimeout(() => {
            triggerBtn.disabled = false;
          }, 1200);
        }
      };

      btnTxt.addEventListener('click', () => runNovel('txt', btnTxt));
      btnMd.addEventListener('click', () => runNovel('md', btnMd));
      btnBoth.addEventListener('click', () => runNovel('both', btnBoth));
      actions.append(btnTxt, btnMd, btnBoth);
    } else {
      const btnImg = createEl('button', 'btn btn-primary', '下原图');
      const btnZip = createEl('button', 'btn btn-secondary', '打包 ZIP');
      btnImg.type = btnZip.type = 'button';

      const runIllust = async (mode, triggerBtn) => {
        triggerBtn.disabled = true;
        try {
          await chrome.runtime.sendMessage({
            type: 'DOWNLOAD_ILLUST',
            illustId: work.id,
            meta: work.pages ? work : undefined,
            mode,
            force: true,
            tabId: activeTabId
          });
          triggerBtn.textContent = '已触发 ✓';
        } finally {
          setTimeout(() => {
            triggerBtn.disabled = false;
          }, 1200);
        }
      };

      btnImg.addEventListener('click', () => runIllust('individual', btnImg));
      btnZip.addEventListener('click', () => runIllust('zip', btnZip));
      actions.append(btnImg, btnZip);
    }

    primaryCard.appendChild(actions);
  }

  /**
   * 判断扫描条目是否已在本地历史记录中
   * @param {object} item 扫描条目
   * @returns {boolean} 是否已下载过
   */
  function isItemDownloaded(item) {
    if (item.kind === 'novel') {
      return Boolean(
        downloadedKeys[`novel_${item.id}_txt+md`] ||
          downloadedKeys[`novel_${item.id}_txt`] ||
          downloadedKeys[`novel_${item.id}_md`]
      );
    }
    return Boolean(downloadedKeys[`illust_${item.id}`]);
  }

  /**
   * 刷新底部选中计数与按钮状态
   */
  function updateSelectionSummary() {
    selectedCountEl.textContent = `已选 ${selectedKeys.size} 项`;
    batchBtn.disabled = selectedKeys.size === 0;
  }

  /**
   * 根据当前筛选条件渲染扫描作品清单
   */
  function renderScanList() {
    scanList.innerHTML = '';
    const visibleItems = scannedItems.filter((item) => {
      if (currentFilter === 'all') return true;
      return item.kind === currentFilter;
    });

    if (visibleItems.length === 0) {
      const empty = createEl('div', 'empty-card');
      empty.appendChild(createEl('p', 'empty-desc', '当前视图下暂未扫描到可下载作品。'));
      scanList.appendChild(empty);
      updateSelectionSummary();
      return;
    }

    for (const item of visibleItems) {
      const key = `${item.kind}_${item.id}`;
      const row = createEl('label', 'work-item');

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selectedKeys.has(key);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) {
          selectedKeys.add(key);
        } else {
          selectedKeys.delete(key);
        }
        updateSelectionSummary();
      });

      const badge = createEl(
        'span',
        `kind-badge ${item.kind === 'novel' ? 'novel' : 'illust'}`,
        item.kind === 'novel' ? '小说' : '插画'
      );

      const info = createEl('div', 'work-info');
      info.appendChild(createEl('div', 'work-title', item.title || `#${item.id}`));
      const savedFlag = isItemDownloaded(item) ? ' · 已保存 ✓' : '';
      info.appendChild(createEl('div', 'work-sub', `#${item.id}${savedFlag}`));

      const quickBtn = createEl('button', 'btn btn-ghost', '保存');
      quickBtn.type = 'button';
      quickBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        quickBtn.disabled = true;
        quickBtn.textContent = '...';
        const msg =
          item.kind === 'novel'
            ? { type: 'DOWNLOAD_NOVEL', novelId: item.id, force: true, tabId: activeTabId }
            : { type: 'DOWNLOAD_ILLUST', illustId: item.id, force: true, tabId: activeTabId };
        const res = await chrome.runtime.sendMessage(msg);
        quickBtn.textContent = res?.ok ? '✓' : '失败';
      });

      row.append(checkbox, badge, info, quickBtn);
      scanList.appendChild(row);
    }

    updateSelectionSummary();
  }

  /**
   * 扫描当前活动 Pixiv 标签页
   */
  async function scanCurrentTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !/^https:\/\/www\.pixiv\.net\//i.test(tab.url || '')) {
      nonPixivNotice.classList.remove('hidden');
      pixivWorkspace.classList.add('hidden');
      return;
    }

    activeTabId = tab.id;
    nonPixivNotice.classList.add('hidden');
    pixivWorkspace.classList.remove('hidden');

    const historyRes = await chrome.runtime.sendMessage({ type: 'GET_HISTORY' });
    if (historyRes?.ok) {
      downloadedKeys = historyRes.keys || {};
    }

    try {
      const res = await chrome.tabs.sendMessage(activeTabId, { type: 'SCAN_PAGE' });
      if (!res?.ok) throw new Error(res?.error || '扫描失败');
      renderPrimaryCard(res.data.primaryWork);
      scannedItems = Array.isArray(res.data.items) ? res.data.items : [];
      selectedKeys.clear();
      renderScanList();
    } catch {
      renderPrimaryCard(null);
      scannedItems = [];
      scanList.innerHTML = '';
      const empty = createEl('div', 'empty-card');
      empty.appendChild(createEl('p', 'empty-desc', '页面尚未就绪，请刷新一下当前 Pixiv 网页后再试。'));
      scanList.appendChild(empty);
    }
  }

  /**
   * 轮询后台批量下载进度
   */
  function startBatchPolling() {
    clearInterval(batchPollTimer);
    batchPollTimer = setInterval(async () => {
      const res = await chrome.runtime.sendMessage({ type: 'GET_BATCH_STATUS' });
      if (!res?.ok) return;
      const st = res.state;
      if (!st.running && st.total === 0) {
        progressCard.classList.add('hidden');
        clearInterval(batchPollTimer);
        return;
      }

      progressCard.classList.remove('hidden');
      const pct = st.total > 0 ? Math.round((st.completed / st.total) * 100) : 0;
      progressFill.style.width = `${pct}%`;

      if (st.running) {
        progressText.textContent = `正在下载 ${st.completed}/${st.total}（成功 ${st.succeeded} · 跳过 ${st.skipped}）`;
        cancelBatchBtn.classList.remove('hidden');
      } else {
        progressText.textContent = `完成！成功 ${st.succeeded} · 跳过 ${st.skipped} · 失败 ${st.failed}`;
        cancelBatchBtn.classList.add('hidden');
        clearInterval(batchPollTimer);
        scanCurrentTab();
      }
    }, 450);
  }

  document.querySelectorAll('.filter-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('.filter-chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      currentFilter = chip.dataset.filter;
      renderScanList();
    });
  });

  document.getElementById('btn-select-all').addEventListener('click', () => {
    const visible = scannedItems.filter((item) => currentFilter === 'all' || item.kind === currentFilter);
    const allSelected = visible.every((item) => selectedKeys.has(`${item.kind}_${item.id}`));
    visible.forEach((item) => {
      const key = `${item.kind}_${item.id}`;
      if (allSelected) selectedKeys.delete(key);
      else selectedKeys.add(key);
    });
    renderScanList();
  });

  document.getElementById('btn-rescan').addEventListener('click', scanCurrentTab);

  batchBtn.addEventListener('click', async () => {
    const items = scannedItems
      .filter((item) => selectedKeys.has(`${item.kind}_${item.id}`))
      .map((item) => ({ kind: item.kind, id: item.id }));

    if (items.length === 0) return;

    const res = await chrome.runtime.sendMessage({
      type: 'START_BATCH',
      items,
      tabId: activeTabId
    });
    if (res?.ok) {
      startBatchPolling();
    }
  });

  cancelBatchBtn.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'CANCEL_BATCH' });
  });

  /**
   * 加载并渲染下载历史列表
   */
  async function loadHistory() {
    const res = await chrome.runtime.sendMessage({ type: 'GET_HISTORY' });
    const history = res?.ok && Array.isArray(res.history) ? res.history : [];
    historySummary.textContent = `共 ${history.length} 条记录`;
    historyList.innerHTML = '';

    if (history.length === 0) {
      const empty = createEl('div', 'empty-card');
      empty.appendChild(createEl('p', 'empty-desc', '还没有下载记录哦，快去抓几张美图或小说吧~'));
      historyList.appendChild(empty);
      return;
    }

    for (const item of history) {
      const row = createEl('div', 'history-item');
      const isNovel = item.kind === 'novel';
      row.appendChild(
        createEl('span', `kind-badge ${isNovel ? 'novel' : 'illust'}`, isNovel ? '小说' : '插画')
      );

      const info = createEl('div', 'history-info');
      info.appendChild(createEl('div', 'history-title', item.title || `#${item.workId}`));
      info.appendChild(
        createEl(
          'div',
          'history-sub',
          `${item.userName || '-'} · ${item.format || ''} · ${item.sizeText || ''}`
        )
      );

      const locateBtn = createEl('button', 'btn-link', '定位');
      locateBtn.type = 'button';
      locateBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage({
          type: 'SHOW_DOWNLOAD_IN_FOLDER',
          downloadId: item.downloadId
        });
      });

      row.append(info, locateBtn);
      historyList.appendChild(row);
    }
  }

  document.getElementById('btn-clear-history').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'CLEAR_HISTORY' });
    loadHistory();
  });

  /**
   * 读取并回填用户设置表单
   */
  async function loadSettings() {
    const res = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
    if (!res?.ok || !res.settings) return;
    const s = res.settings;

    document.getElementById('set-downloadFolder').value = s.downloadFolder || 'Pixiv';
    document.getElementById('set-splitByType').checked = Boolean(s.splitByType);
    document.getElementById('set-authorSubfolder').checked = Boolean(s.authorSubfolder);
    document.getElementById('set-packMultiIllustZip').checked = Boolean(s.packMultiIllustZip);
    document.getElementById('set-novelFormat').value = s.novelFormat || 'both';
    document.getElementById('set-keepRuby').checked = Boolean(s.keepRuby);
    document.getElementById('set-skipDuplicates').checked = Boolean(s.skipDuplicates);
    document.getElementById('set-showHoverBar').checked = Boolean(s.showHoverBar);
    document.getElementById('set-altHoverDownload').checked = Boolean(s.altHoverDownload);
  }

  /**
   * 收集表单改动并保存至后台
   */
  async function persistSettings() {
    const patch = {
      downloadFolder: document.getElementById('set-downloadFolder').value.trim() || 'Pixiv',
      splitByType: document.getElementById('set-splitByType').checked,
      authorSubfolder: document.getElementById('set-authorSubfolder').checked,
      packMultiIllustZip: document.getElementById('set-packMultiIllustZip').checked,
      novelFormat: document.getElementById('set-novelFormat').value,
      keepRuby: document.getElementById('set-keepRuby').checked,
      skipDuplicates: document.getElementById('set-skipDuplicates').checked,
      showHoverBar: document.getElementById('set-showHoverBar').checked,
      altHoverDownload: document.getElementById('set-altHoverDownload').checked
    };

    await chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', patch });
    if (activeTabId) {
      chrome.tabs.sendMessage(activeTabId, { type: 'REFRESH_SETTINGS' }).catch(() => {});
    }

    savedTip.classList.add('visible');
    clearTimeout(savedTip._timer);
    savedTip._timer = setTimeout(() => savedTip.classList.remove('visible'), 1600);
  }

  document.getElementById('settings-form').addEventListener('change', persistSettings);

  loadSettings();
  scanCurrentTab();
  startBatchPolling();
})();
