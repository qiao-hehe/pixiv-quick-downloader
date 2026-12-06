/**
 * Pixiv 链接解析、文件名清理与下载路径构造工具
 * 兼容 Chrome Extension Content Script / Service Worker 及 Node.js 单元测试
 */
(function initPixivUtils(globalScope) {
  'use strict';

  const WINDOWS_RESERVED_NAMES = new Set([
    'CON', 'PRN', 'AUX', 'NUL',
    'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
    'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9'
  ]);

  /**
   * 清理单段文件名中的非法字符并规避 Windows 保留文件名
   * @param {string} raw 原始片段
   * @param {string} [fallback='untitled'] 兜底名称
   * @param {number} [maxLength=80] 最大字符长度
   * @returns {string} 安全的文件名片段
   */
  function sanitizeFilenameSegment(raw, fallback = 'untitled', maxLength = 80) {
    let cleaned = String(raw || '')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/[<>:"/\\|?*]+/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[.\s]+|[.\s]+$/g, '');

    if (!cleaned) {
      cleaned = fallback;
    }

    if (cleaned.length > maxLength) {
      cleaned = cleaned.slice(0, maxLength).trim().replace(/[.\s]+$/g, '') || fallback;
    }

    if (WINDOWS_RESERVED_NAMES.has(cleaned.toUpperCase())) {
      cleaned = `_${cleaned}`;
    }

    return cleaned;
  }

  /**
   * 清理相对子目录路径（支持多级目录如 Pixiv/Illustrations）
   * @param {string} rawFolder 原始目录路径
   * @param {string} [fallback='Pixiv'] 兜底目录
   * @returns {string} 安全的相对目录路径
   */
  function sanitizeFolderName(rawFolder, fallback = 'Pixiv') {
    const segments = String(rawFolder || '')
      .split(/[/\\]+/)
      .map((seg) => sanitizeFilenameSegment(seg, '', 50))
      .filter((seg) => seg && seg !== '.' && seg !== '..');

    return segments.length > 0 ? segments.join('/') : fallback;
  }

  /**
   * 解析 Pixiv 作品或页面 URL，识别类型与 ID
   * @param {string} rawUrl 页面或链接地址
   * @returns {{type: 'illust'|'novel'|'novel_series'|'user'|'other', id: string, normalizedUrl: string}} 解析结果
   */
  function parsePixivUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') {
      return { type: 'other', id: '', normalizedUrl: '' };
    }

    let urlObj;
    try {
      urlObj = new URL(rawUrl, 'https://www.pixiv.net');
    } catch {
      return { type: 'other', id: '', normalizedUrl: '' };
    }

    const host = urlObj.hostname.toLowerCase();
    if (host !== 'www.pixiv.net' && host !== 'pixiv.net') {
      return { type: 'other', id: '', normalizedUrl: urlObj.href };
    }

    const path = urlObj.pathname;

    // 匹配 /artworks/123456 或 /en/artworks/123456
    const illustMatch = path.match(/^\/(?:en\/)?artworks\/(\d+)(?:\/|$)/);
    if (illustMatch) {
      const id = illustMatch[1];
      return {
        type: 'illust',
        id,
        normalizedUrl: `https://www.pixiv.net/artworks/${id}`
      };
    }

    // 匹配 /novel/show.php?id=123456
    if (/^\/(?:en\/)?novel\/show\.php$/i.test(path)) {
      const id = urlObj.searchParams.get('id') || '';
      if (/^\d+$/.test(id)) {
        return {
          type: 'novel',
          id,
          normalizedUrl: `https://www.pixiv.net/novel/show.php?id=${id}`
        };
      }
    }

    // 匹配 /novel/series/123456
    const seriesMatch = path.match(/^\/(?:en\/)?novel\/series\/(\d+)(?:\/|$)/);
    if (seriesMatch) {
      const id = seriesMatch[1];
      return {
        type: 'novel_series',
        id,
        normalizedUrl: `https://www.pixiv.net/novel/series/${id}`
      };
    }

    // 匹配 /users/123456 或 /en/users/123456
    const userMatch = path.match(/^\/(?:en\/)?users\/(\d+)(?:\/|$)/);
    if (userMatch) {
      const id = userMatch[1];
      return {
        type: 'user',
        id,
        normalizedUrl: `https://www.pixiv.net/users/${id}`
      };
    }

    return { type: 'other', id: '', normalizedUrl: urlObj.href };
  }

  /**
   * 从图片 URL 中提取扩展名（默认 jpg）
   * @param {string} imageUrl 图片直链
   * @param {string} [fallback='jpg'] 默认后缀
   * @returns {string} 小写文件后缀（不含点）
   */
  function extractImageExtension(imageUrl, fallback = 'jpg') {
    const match = String(imageUrl || '').match(/\.([a-z0-9]+)(?:[?#]|$)/i);
    if (!match) return fallback;
    const ext = match[1].toLowerCase();
    if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'zip'].includes(ext)) {
      return ext === 'jpeg' ? 'jpg' : ext;
    }
    return fallback;
  }

  /**
   * 根据作品信息与用户设置拼装基础相对目录
   * @param {object} meta 作品元数据
   * @param {object} [options] 目录配置
   * @returns {string} 相对下载目录（末尾不含斜杠）
   */
  function buildWorkDirectory(meta, options = {}) {
    const baseFolder = sanitizeFolderName(options.downloadFolder || 'Pixiv');
    const parts = [baseFolder];

    if (options.splitByType) {
      parts.push(meta.kind === 'novel' ? 'Novels' : 'Illustrations');
    }

    if (options.authorSubfolder && meta.userName) {
      const authorSeg = sanitizeFilenameSegment(meta.userName, 'unknown_artist', 40);
      parts.push(authorSeg);
    }

    return parts.join('/');
  }

  /**
   * 构造插画/漫画单页下载路径（相对于浏览器默认下载目录）
   * @param {object} meta 作品元数据：{ id, title, userName, pageCount }
   * @param {number} pageIndex 当前页码（从 0 开始）
   * @param {string} imageUrl 原图链接
   * @param {object} [options] 命名与目录选项
   * @returns {string} 相对文件路径
   */
  function buildIllustFilename(meta, pageIndex, imageUrl, options = {}) {
    const dir = buildWorkDirectory({ ...meta, kind: 'illust' }, options);
    const author = sanitizeFilenameSegment(meta.userName, 'artist', 32);
    const title = sanitizeFilenameSegment(meta.title, `illust_${meta.id}`, 56);
    const ext = extractImageExtension(imageUrl);
    const total = Number(meta.pageCount) || 1;
    const padWidth = total >= 100 ? 3 : 2;
    const pageSuffix = total > 1 ? `_p${String(pageIndex).padStart(padWidth, '0')}` : '';

    return `${dir}/[${author}] ${title} (${meta.id})${pageSuffix}.${ext}`;
  }

  /**
   * 构造多图插画 ZIP 压缩包下载路径
   * @param {object} meta 作品元数据：{ id, title, userName }
   * @param {object} [options] 目录选项
   * @returns {string} 相对 ZIP 路径
   */
  function buildIllustZipFilename(meta, options = {}) {
    const dir = buildWorkDirectory({ ...meta, kind: 'illust' }, options);
    const author = sanitizeFilenameSegment(meta.userName, 'artist', 32);
    const title = sanitizeFilenameSegment(meta.title, `illust_${meta.id}`, 56);

    return `${dir}/[${author}] ${title} (${meta.id}).zip`;
  }

  /**
   * 构造小说文件下载路径
   * @param {object} meta 小说元数据：{ id, title, userName }
   * @param {'txt'|'md'} format 导出格式
   * @param {object} [options] 目录选项
   * @returns {string} 相对文件路径
   */
  function buildNovelFilename(meta, format = 'txt', options = {}) {
    const dir = buildWorkDirectory({ ...meta, kind: 'novel' }, options);
    const author = sanitizeFilenameSegment(meta.userName, 'author', 32);
    const title = sanitizeFilenameSegment(meta.title, `novel_${meta.id}`, 60);
    const safeExt = format === 'md' ? 'md' : 'txt';

    return `${dir}/[${author}] ${title} (${meta.id}).${safeExt}`;
  }

  /**
   * 格式化字节大小显示
   * @param {number} bytes 字节数
   * @returns {string} 人类可读体积
   */
  function formatFileSize(bytes) {
    const size = Number(bytes) || 0;
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / (1024 * 1024)).toFixed(2)} MB`;
  }

  const exported = {
    sanitizeFilenameSegment,
    sanitizeFolderName,
    parsePixivUrl,
    extractImageExtension,
    buildWorkDirectory,
    buildIllustFilename,
    buildIllustZipFilename,
    buildNovelFilename,
    formatFileSize
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
  if (globalScope) {
    globalScope.PixivUtils = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
