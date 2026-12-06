/**
 * Pixiv 插画小说快捷下载助手 - 后台 Service Worker
 * 负责：右键菜单、插画原图下载/ZIP打包、小说 TXT/MD 导出、批量任务调度、下载历史与去重
 */
importScripts('utils/pixiv.js', 'utils/novel.js', 'utils/zip.js');

const {
  parsePixivUrl,
  sanitizeFilenameSegment,
  sanitizeFolderName,
  buildIllustFilename,
  buildIllustZipFilename,
  buildNovelFilename,
  formatFileSize
} = self.PixivUtils;

const { formatNovelAsTxt, formatNovelAsMarkdown } = self.PixivNovelUtils;
const { createZipBytes, toDataUrl } = self.PixivZipUtils;

const MENU_DOWNLOAD_ILLUST = 'pixiv-quick-download-illust';
const MENU_DOWNLOAD_NOVEL = 'pixiv-quick-download-novel';

const STORAGE_SETTINGS_KEY = 'pixivUserSettings';
const STORAGE_HISTORY_KEY = 'pixivDownloadHistory';
const STORAGE_KEYS_MAP = 'pixivDownloadedKeys';

const MAX_HISTORY_ITEMS = 300;
const MAX_KEY_RECORDS = 5000;
const FETCH_CONCURRENCY = 3;
const FETCH_DELAY_MS = 160;

const DEFAULT_SETTINGS = {
  downloadFolder: 'Pixiv',
  splitByType: true,
  authorSubfolder: false,
  packMultiIllustZip: true,
  novelFormat: 'both',
  keepRuby: true,
  skipDuplicates: true,
  showHoverBar: true,
  altHoverDownload: true
};

/**
 * 当前批量下载进度状态（支持弹窗关闭后重开同步状态）
 */
const batchState = {
  running: false,
  cancelled: false,
  total: 0,
  completed: 0,
  succeeded: 0,
  skipped: 0,
  failed: 0,
  lastError: ''
};

let storageQueue = Promise.resolve();

/**
 * 串行化 chrome.storage.local 写入，避免并发更新覆盖记录
 * @param {() => Promise<any>} task 异步写入任务
 * @returns {Promise<any>} 任务返回值
 */
function enqueueStorageWrite(task) {
  const run = storageQueue.then(task, task);
  storageQueue = run.catch(() => {});
  return run;
}

/**
 * 简易异步延时函数
 * @param {number} ms 毫秒数
 * @returns {Promise<void>}
 */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 读取并合并用户配置
 * @returns {Promise<typeof DEFAULT_SETTINGS>} 完整设置对象
 */
async function getSettings() {
  try {
    const data = await chrome.storage.local.get([STORAGE_SETTINGS_KEY]);
    const saved = data[STORAGE_SETTINGS_KEY] || {};
    return {
      ...DEFAULT_SETTINGS,
      ...saved,
      downloadFolder: sanitizeFolderName(saved.downloadFolder || DEFAULT_SETTINGS.downloadFolder)
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/**
 * 保存部分或全部用户设置
 * @param {Partial<typeof DEFAULT_SETTINGS>} patch 设置补丁
 * @returns {Promise<typeof DEFAULT_SETTINGS>} 更新后的设置
 */
async function saveSettings(patch) {
  return enqueueStorageWrite(async () => {
    const current = await getSettings();
    const next = {
      ...current,
      ...(patch || {})
    };
    next.downloadFolder = sanitizeFolderName(next.downloadFolder || DEFAULT_SETTINGS.downloadFolder);
    await chrome.storage.local.set({ [STORAGE_SETTINGS_KEY]: next });
    return next;
  });
}

/**
 * 读取下载历史与已下载去重索引
 * @returns {Promise<{history: Array<object>, keys: Record<string, number>}>} 历史数据
 */
async function getHistoryData() {
  try {
    const data = await chrome.storage.local.get([STORAGE_HISTORY_KEY, STORAGE_KEYS_MAP]);
    return {
      history: Array.isArray(data[STORAGE_HISTORY_KEY]) ? data[STORAGE_HISTORY_KEY] : [],
      keys:
        data[STORAGE_KEYS_MAP] && typeof data[STORAGE_KEYS_MAP] === 'object'
          ? data[STORAGE_KEYS_MAP]
          : {}
    };
  } catch {
    return { history: [], keys: {} };
  }
}

/**
 * 写入一条成功下载记录并维护长度上限
 * @param {object} entry 下载历史条目
 */
async function recordDownloadSuccess(entry) {
  if (!entry || !entry.dedupKey) return;
  return enqueueStorageWrite(async () => {
    const { history, keys } = await getHistoryData();
    keys[entry.dedupKey] = Date.now();

    const keyEntries = Object.entries(keys);
    if (keyEntries.length > MAX_KEY_RECORDS) {
      keyEntries.sort((a, b) => a[1] - b[1]);
      for (let i = 0; i < keyEntries.length - MAX_KEY_RECORDS; i += 1) {
        delete keys[keyEntries[i][0]];
      }
    }

    const filtered = history.filter((item) => item.dedupKey !== entry.dedupKey);
    filtered.unshift({
      ...entry,
      downloadedAt: Date.now()
    });
    if (filtered.length > MAX_HISTORY_ITEMS) {
      filtered.length = MAX_HISTORY_ITEMS;
    }

    await chrome.storage.local.set({
      [STORAGE_HISTORY_KEY]: filtered,
      [STORAGE_KEYS_MAP]: keys
    });
  });
}

/**
 * 清空全部下载历史与去重索引
 */
async function clearHistoryData() {
  return enqueueStorageWrite(async () => {
    await chrome.storage.local.set({
      [STORAGE_HISTORY_KEY]: [],
      [STORAGE_KEYS_MAP]: {}
    });
  });
}

/**
 * 封装 chrome.downloads.download 为 Promise
 * @param {chrome.downloads.DownloadOptions} options 下载参数
 * @returns {Promise<number>} Chrome 下载任务 ID
 */
function downloadWithChrome(options) {
  return new Promise((resolve, reject) => {
    chrome.downloads.download(options, (downloadId) => {
      if (chrome.runtime.lastError || typeof downloadId !== 'number') {
        reject(new Error(chrome.runtime.lastError?.message || '触发浏览器下载失败'));
        return;
      }
      resolve(downloadId);
    });
  });
}

/**
 * 向指定标签页的 Content Script 发送消息并等待响应
 * @param {number} tabId 标签页 ID
 * @param {object} payload 消息内容
 * @returns {Promise<any>} 页面返回结果
 */
function sendTabMessage(tabId, payload) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, payload, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

/**
 * 查找用于向 Pixiv 同源接口拉取元数据的活动标签页
 * @param {number} [preferredTabId] 优先标签页 ID
 * @returns {Promise<number>} 可用的 Pixiv 标签页 ID
 */
async function resolvePixivTabId(preferredTabId) {
  if (typeof preferredTabId === 'number' && preferredTabId >= 0) {
    return preferredTabId;
  }
  const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTabs[0] && /^https:\/\/www\.pixiv\.net\//i.test(activeTabs[0].url || '')) {
    return activeTabs[0].id;
  }
  const anyPixivTabs = await chrome.tabs.query({ url: 'https://www.pixiv.net/*' });
  if (anyPixivTabs[0]) {
    return anyPixivTabs[0].id;
  }
  throw new Error('请先打开任意 Pixiv 网页后再执行下载');
}

/**
 * 通过页面同源 Content Script 拉取插画元数据与全页原图 URL
 * @param {string} illustId 插画作品 ID
 * @param {number} [tabId] 标签页 ID
 * @returns {Promise<object>} 插画详情与页面数组
 */
async function fetchIllustFromTab(illustId, tabId) {
  const targetTabId = await resolvePixivTabId(tabId);
  const resp = await sendTabMessage(targetTabId, {
    type: 'FETCH_ILLUST_META',
    illustId
  });
  if (!resp || !resp.ok) {
    throw new Error(resp?.error || `获取插画 ${illustId} 详情失败`);
  }
  return resp.data;
}

/**
 * 通过页面同源 Content Script 拉取小说完整数据与正文
 * @param {string} novelId 小说作品 ID
 * @param {number} [tabId] 标签页 ID
 * @returns {Promise<object>} 小说详情对象
 */
async function fetchNovelFromTab(novelId, tabId) {
  const targetTabId = await resolvePixivTabId(tabId);
  const resp = await sendTabMessage(targetTabId, {
    type: 'FETCH_NOVEL_META',
    novelId
  });
  if (!resp || !resp.ok) {
    throw new Error(resp?.error || `获取小说 ${novelId} 内容失败`);
  }
  return resp.data;
}

/**
 * 拉取单张 Pixiv 原图二进制（由 DNR 规则自动注入 Referer）
 * @param {string} url 原图 URL
 * @returns {Promise<Uint8Array>} 图片字节数组
 */
async function fetchPximgBytes(url) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`图片请求失败 (${response.status}): ${url}`);
  }
  const buffer = await response.arrayBuffer();
  return new Uint8Array(buffer);
}

/**
 * 并发抓取多张原图字节（带限速控制）
 * @param {string[]} urls 原图地址数组
 * @returns {Promise<Array<{index: number, url: string, bytes: Uint8Array}>>} 有序结果列表
 */
async function fetchAllIllustPages(urls) {
  const results = new Array(urls.length);
  let cursor = 0;

  async function worker() {
    while (cursor < urls.length) {
      const idx = cursor;
      cursor += 1;
      const bytes = await fetchPximgBytes(urls[idx]);
      results[idx] = { index: idx, url: urls[idx], bytes };
      if (FETCH_DELAY_MS > 0 && cursor < urls.length) {
        await delay(FETCH_DELAY_MS);
      }
    }
  }

  const count = Math.min(FETCH_CONCURRENCY, urls.length);
  await Promise.all(Array.from({ length: count }, () => worker()));
  return results;
}

/**
 * 构造插画 ZIP 附带的元数据说明文本
 * @param {object} meta 插画详情对象
 * @returns {string} UTF-8 说明文本
 */
function buildIllustInfoText(meta) {
  const tags = Array.isArray(meta.tags) ? meta.tags.join(', ') : '';
  return [
    `Title: ${meta.title}`,
    `Author: ${meta.userName} (UID: ${meta.userId || '-'})`,
    `Illust ID: ${meta.id}`,
    `Pages: ${meta.pageCount}`,
    `URL: https://www.pixiv.net/artworks/${meta.id}`,
    tags ? `Tags: ${tags}` : ''
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * 下载单个插画/漫画作品（支持逐张下载或打包为 ZIP）
 * @param {object} params 下载参数：{ illustId, meta?, mode?: 'auto'|'zip'|'individual', force?, tabId? }
 * @returns {Promise<{ok: boolean, skipped?: boolean, downloadId?: number, filename?: string, count?: number}>}
 */
async function downloadIllustWork(params) {
  const settings = await getSettings();
  const illustId = String(params.illustId || '').trim();
  if (!illustId) {
    throw new Error('缺少有效的插画 ID');
  }

  const dedupKey = `illust_${illustId}`;
  if (!params.force && settings.skipDuplicates) {
    const { keys } = await getHistoryData();
    if (keys[dedupKey]) {
      return { ok: true, skipped: true, reason: 'duplicate' };
    }
  }

  const meta = params.meta || (await fetchIllustFromTab(illustId, params.tabId));
  const pages = Array.isArray(meta.pages) ? meta.pages : [];
  if (pages.length === 0) {
    throw new Error(`插画 ${illustId} 未获取到有效原图链接`);
  }

  const mode = params.mode || 'auto';
  const useZip =
    mode === 'zip' || (mode === 'auto' && pages.length > 1 && settings.packMultiIllustZip);

  if (useZip) {
    const fetchedPages = await fetchAllIllustPages(pages);
    const total = pages.length;
    const padWidth = total >= 100 ? 3 : 2;
    const entries = fetchedPages.map((item) => {
      const extMatch = item.url.match(/\.([a-z0-9]+)(?:[?#]|$)/i);
      const ext = extMatch ? extMatch[1].toLowerCase() : 'jpg';
      const safeTitle = sanitizeFilenameSegment(meta.title, `illust_${illustId}`, 48);
      return {
        name: `${safeTitle}_${illustId}_p${String(item.index).padStart(padWidth, '0')}.${ext}`,
        data: item.bytes
      };
    });
    entries.push({
      name: 'info.txt',
      data: buildIllustInfoText(meta)
    });

    const zipBytes = createZipBytes(entries);
    const zipFilename = buildIllustZipFilename(meta, settings);
    const dataUrl = toDataUrl(zipBytes, 'application/zip');
    const downloadId = await downloadWithChrome({
      url: dataUrl,
      filename: zipFilename,
      conflictAction: 'uniquify',
      saveAs: false
    });

    await recordDownloadSuccess({
      dedupKey,
      kind: pages.length > 1 ? 'manga' : 'illust',
      workId: illustId,
      title: meta.title,
      userName: meta.userName,
      pageCount: pages.length,
      format: 'zip',
      sizeText: formatFileSize(zipBytes.length),
      filename: zipFilename,
      downloadId,
      url: `https://www.pixiv.net/artworks/${illustId}`,
      thumbUrl: meta.thumbUrl || ''
    });

    return { ok: true, downloadId, filename: zipFilename, count: pages.length };
  }

  // 单图或逐张原图直接下载
  let firstDownloadId = 0;
  let lastFilename = '';
  for (let i = 0; i < pages.length; i += 1) {
    const filename = buildIllustFilename(meta, i, pages[i], settings);
    const downloadId = await downloadWithChrome({
      url: pages[i],
      filename,
      conflictAction: 'uniquify',
      saveAs: false
    });
    if (i === 0) firstDownloadId = downloadId;
    lastFilename = filename;
    if (pages.length > 1 && i < pages.length - 1) {
      await delay(120);
    }
  }

  await recordDownloadSuccess({
    dedupKey,
    kind: pages.length > 1 ? 'manga' : 'illust',
    workId: illustId,
    title: meta.title,
    userName: meta.userName,
    pageCount: pages.length,
    format: pages.length > 1 ? 'images' : 'image',
    sizeText: `${pages.length} 张原图`,
    filename: lastFilename,
    downloadId: firstDownloadId,
    url: `https://www.pixiv.net/artworks/${illustId}`,
    thumbUrl: meta.thumbUrl || ''
  });

  return { ok: true, downloadId: firstDownloadId, filename: lastFilename, count: pages.length };
}

/**
 * 下载单个 Pixiv 小说（支持导出 TXT、MD 或双格式）
 * @param {object} params 下载参数：{ novelId, novelData?, format?: 'txt'|'md'|'both'|'auto', force?, tabId? }
 * @returns {Promise<{ok: boolean, skipped?: boolean, files?: string[], downloadId?: number}>}
 */
async function downloadNovelWork(params) {
  const settings = await getSettings();
  const novelId = String(params.novelId || '').trim();
  if (!novelId) {
    throw new Error('缺少有效的小说 ID');
  }

  const requestedFmt = params.format && params.format !== 'auto' ? params.format : settings.novelFormat;
  const formats = requestedFmt === 'both' ? ['txt', 'md'] : [requestedFmt === 'md' ? 'md' : 'txt'];
  const dedupKey = `novel_${novelId}_${formats.join('+')}`;

  if (!params.force && settings.skipDuplicates) {
    const { keys } = await getHistoryData();
    if (keys[dedupKey]) {
      return { ok: true, skipped: true, reason: 'duplicate' };
    }
  }

  const novelData = params.novelData || (await fetchNovelFromTab(novelId, params.tabId));
  const files = [];
  let firstDownloadId = 0;
  let totalBytes = 0;

  for (const fmt of formats) {
    const filename = buildNovelFilename(
      {
        id: novelId,
        title: novelData.title,
        userName: novelData.userName
      },
      fmt,
      settings
    );

    const rawText =
      fmt === 'md'
        ? formatNovelAsMarkdown(novelData, { keepRuby: settings.keepRuby })
        : `\uFEFF${formatNovelAsTxt(novelData, { keepRuby: settings.keepRuby })}`;

    const mime = fmt === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8';
    const dataUrl = toDataUrl(rawText, mime);
    totalBytes += new TextEncoder().encode(rawText).length;

    const downloadId = await downloadWithChrome({
      url: dataUrl,
      filename,
      conflictAction: 'uniquify',
      saveAs: false
    });

    if (!firstDownloadId) firstDownloadId = downloadId;
    files.push(filename);
    if (formats.length > 1) {
      await delay(100);
    }
  }

  await recordDownloadSuccess({
    dedupKey,
    kind: 'novel',
    workId: novelId,
    title: novelData.title || `小说 ${novelId}`,
    userName: novelData.userName || '未知作者',
    pageCount: 1,
    format: formats.join('+'),
    sizeText: formatFileSize(totalBytes),
    filename: files[0] || '',
    downloadId: firstDownloadId,
    url: `https://www.pixiv.net/novel/show.php?id=${novelId}`,
    thumbUrl: novelData.coverUrl || ''
  });

  return { ok: true, downloadId: firstDownloadId, files };
}

/**
 * 批量顺序执行多个插画与小说下载任务（防止触发 Pixiv 频率限制）
 * @param {Array<{kind: 'illust'|'novel', id: string}>} items 待下载作品列表
 * @param {object} options 选项：{ format?, illustMode?, force?, tabId? }
 */
async function runBatchWorks(items, options = {}) {
  if (batchState.running) {
    throw new Error('当前已有批量任务正在运行');
  }

  batchState.running = true;
  batchState.cancelled = false;
  batchState.total = items.length;
  batchState.completed = 0;
  batchState.succeeded = 0;
  batchState.skipped = 0;
  batchState.failed = 0;
  batchState.lastError = '';

  try {
    for (const item of items) {
      if (batchState.cancelled) break;

      try {
        const res =
          item.kind === 'novel'
            ? await downloadNovelWork({
                novelId: item.id,
                format: options.format || 'auto',
                force: Boolean(options.force),
                tabId: options.tabId
              })
            : await downloadIllustWork({
                illustId: item.id,
                mode: options.illustMode || 'auto',
                force: Boolean(options.force),
                tabId: options.tabId
              });

        if (res.skipped) {
          batchState.skipped += 1;
        } else {
          batchState.succeeded += 1;
        }
      } catch (err) {
        batchState.failed += 1;
        batchState.lastError = err.message || '未知错误';
      } finally {
        batchState.completed += 1;
      }

      if (!batchState.cancelled && batchState.completed < items.length) {
        await delay(240);
      }
    }
  } finally {
    batchState.running = false;
  }

  return { ...batchState };
}

/**
 * 初始化/刷新右键菜单项
 */
function ensureContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_DOWNLOAD_ILLUST,
      title: '下载 Pixiv 原图 / 多图作品',
      contexts: ['page', 'link', 'image'],
      documentUrlPatterns: ['https://www.pixiv.net/*']
    });
    chrome.contextMenus.create({
      id: MENU_DOWNLOAD_NOVEL,
      title: '下载 Pixiv 小说文本（TXT / MD）',
      contexts: ['page', 'link'],
      documentUrlPatterns: ['https://www.pixiv.net/*']
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  ensureContextMenus();
});

chrome.runtime.onStartup.addListener(() => {
  ensureContextMenus();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const candidateUrl = info.linkUrl || info.pageUrl || '';
  const parsed = parsePixivUrl(candidateUrl);
  const tabId = tab?.id;

  try {
    if (info.menuItemId === MENU_DOWNLOAD_ILLUST) {
      const target = parsed.type === 'illust' ? parsed : parsePixivUrl(info.pageUrl || '');
      if (target.type !== 'illust') {
        throw new Error('未在当前位置识别到 Pixiv 插画链接');
      }
      await downloadIllustWork({ illustId: target.id, force: true, tabId });
    } else if (info.menuItemId === MENU_DOWNLOAD_NOVEL) {
      const target = parsed.type === 'novel' ? parsed : parsePixivUrl(info.pageUrl || '');
      if (target.type !== 'novel') {
        throw new Error('未在当前位置识别到 Pixiv 小说链接');
      }
      await downloadNovelWork({ novelId: target.id, force: true, tabId });
    }
  } catch (err) {
    console.warn('[Pixiv助手] 右键下载失败:', err.message);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const senderTabId = sender?.tab?.id;

  (async () => {
    switch (message?.type) {
      case 'GET_SETTINGS': {
        const settings = await getSettings();
        sendResponse({ ok: true, settings });
        break;
      }
      case 'SAVE_SETTINGS': {
        const settings = await saveSettings(message.patch);
        sendResponse({ ok: true, settings });
        break;
      }
      case 'GET_HISTORY': {
        const data = await getHistoryData();
        sendResponse({ ok: true, ...data });
        break;
      }
      case 'CLEAR_HISTORY': {
        await clearHistoryData();
        sendResponse({ ok: true });
        break;
      }
      case 'SHOW_DOWNLOAD_IN_FOLDER': {
        if (typeof message.downloadId === 'number') {
          chrome.downloads.show(message.downloadId);
        }
        sendResponse({ ok: true });
        break;
      }
      case 'DOWNLOAD_ILLUST': {
        const res = await downloadIllustWork({
          illustId: message.illustId,
          meta: message.meta,
          mode: message.mode,
          force: Boolean(message.force),
          tabId: message.tabId ?? senderTabId
        });
        sendResponse(res);
        break;
      }
      case 'DOWNLOAD_NOVEL': {
        const res = await downloadNovelWork({
          novelId: message.novelId,
          novelData: message.novelData,
          format: message.format,
          force: Boolean(message.force),
          tabId: message.tabId ?? senderTabId
        });
        sendResponse(res);
        break;
      }
      case 'START_BATCH': {
        const items = Array.isArray(message.items) ? message.items : [];
        if (items.length === 0) {
          sendResponse({ ok: false, error: '未选择任何作品' });
          return;
        }
        runBatchWorks(items, {
          format: message.format,
          illustMode: message.illustMode,
          force: Boolean(message.force),
          tabId: message.tabId ?? senderTabId
        }).catch(() => {});
        sendResponse({ ok: true, state: { ...batchState } });
        break;
      }
      case 'GET_BATCH_STATUS': {
        sendResponse({ ok: true, state: { ...batchState } });
        break;
      }
      case 'CANCEL_BATCH': {
        batchState.cancelled = true;
        sendResponse({ ok: true, state: { ...batchState } });
        break;
      }
      default:
        sendResponse({ ok: false, error: `未知消息类型: ${message?.type}` });
    }
  })().catch((err) => {
    sendResponse({ ok: false, error: err?.message || '后台处理异常' });
  });

  return true;
});
