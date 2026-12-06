/**
 * Pixiv 小说文本解析与格式化工具（支持 TXT 与 Markdown 导出）
 * 处理 [newpage]、[chapter:...]、[[rb:汉字 > 注音]]、[[jumpuri:...]] 等 Pixiv 专有语法
 */
(function initPixivNovelUtils(globalScope) {
  'use strict';

  const HTML_ENTITY_MAP = {
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&#039;': "'",
    '&nbsp;': ' '
  };

  /**
   * 解码常见 HTML 实体
   * @param {string} text 原始文本
   * @returns {string} 解码后文本
   */
  function decodeHtmlEntities(text) {
    return String(text || '').replace(
      /&(?:amp|lt|gt|quot|nbsp|#0?39);/gi,
      (entity) => HTML_ENTITY_MAP[entity.toLowerCase()] || entity
    );
  }

  /**
   * 清理 Pixiv 小说简介（description）中的 HTML 标签为纯文本段落
   * @param {string} rawHtml 简介 HTML
   * @returns {string} 清洗后的简介文本
   */
  function cleanDescriptionHtml(rawHtml) {
    if (!rawHtml) return '';

    let text = String(rawHtml)
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => {
        const cleanLabel = decodeHtmlEntities(label.replace(/<[^>]+>/g, '').trim());
        const cleanHref = decodeHtmlEntities(href.trim());
        if (!cleanLabel || cleanLabel === cleanHref) {
          return cleanHref;
        }
        return `${cleanLabel} (${cleanHref})`;
      })
      .replace(/<[^>]+>/g, '');

    text = decodeHtmlEntities(text)
      .replace(/\r\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    return text;
  }

  /**
   * 将 Pixiv 小说正文专有标记清洗并转换为目标格式正文
   * @param {string} rawContent 原始小说正文
   * @param {{mode?: 'txt'|'md', keepRuby?: boolean, embeddedImages?: Record<string, object>}} [options] 格式化选项
   * @returns {string} 转换后的正文内容
   */
  function parsePixivNovelContent(rawContent, options = {}) {
    const mode = options.mode === 'md' ? 'md' : 'txt';
    const keepRuby = options.keepRuby !== false;
    const embeddedImages = options.embeddedImages || {};

    let text = String(rawContent || '').replace(/\r\n/g, '\n');

    // 1. 注音标签：[[rb:汉字 > ふりがな]]
    text = text.replace(/\[\[rb:([^\n\]>]+?)\s*>\s*([^\n\]]+?)\]\]/gi, (_, base, ruby) => {
      const cleanBase = base.trim();
      const cleanRuby = ruby.trim();
      return keepRuby ? `${cleanBase}(${cleanRuby})` : cleanBase;
    });

    // 2. 外链标签：[[jumpuri:标题 > https://...]]
    text = text.replace(/\[\[jumpuri:([^\n\]>]+?)\s*>\s*([^\n\]]+?)\]\]/gi, (_, label, url) => {
      const cleanLabel = label.trim();
      const cleanUrl = url.trim();
      return mode === 'md' ? `[${cleanLabel}](${cleanUrl})` : `${cleanLabel} (${cleanUrl})`;
    });

    // 3. 章节标题：[chapter:章节名称]
    text = text.replace(/\[chapter:([^\n\]]+)\]/gi, (_, chapterTitle) => {
      const title = chapterTitle.trim();
      if (mode === 'md') {
        return `\n\n## ${title}\n\n`;
      }
      return `\n\n════════ ${title} ════════\n\n`;
    });

    // 4. 分页符：[newpage]
    text = text.replace(/\[newpage\]/gi, () => {
      return mode === 'md' ? '\n\n---\n\n' : '\n\n----------------------------------------\n\n';
    });

    // 5. 页内跳转：[jump:12]
    text = text.replace(/\[jump:(\d+)\]/gi, (_, pageNum) => `[跳转至第 ${pageNum} 页]`);

    // 6. 嵌入插画/上传图片：[pixivimage:12345] / [uploadedimage:67890]
    text = text.replace(/\[(pixivimage|uploadedimage):([^\]]+)\]/gi, (_, tagType, refId) => {
      const cleanRef = refId.trim();
      const imgMeta = embeddedImages[cleanRef];
      const imgUrl =
        imgMeta && imgMeta.urls && (imgMeta.urls.original || imgMeta.urls['1200x1200'] || imgMeta.urls.medium);
      if (imgUrl) {
        return mode === 'md' ? `\n\n![插图 ${cleanRef}](${imgUrl})\n\n` : `\n[插图 ${cleanRef}: ${imgUrl}]\n`;
      }
      if (tagType.toLowerCase() === 'pixivimage') {
        const pid = cleanRef.split('-')[0];
        const link = `https://www.pixiv.net/artworks/${pid}`;
        return mode === 'md' ? `\n\n[关联插画 #${cleanRef}](${link})\n\n` : `\n[关联插画 #${cleanRef}: ${link}]\n`;
      }
      return `\n[内嵌图片 #${cleanRef}]\n`;
    });

    return text.replace(/\n{3,}/g, '\n\n').trim();
  }

  /**
   * 规范化标签数组为字符串列表
   * @param {object} novelData Pixiv 小说详情对象
   * @returns {string[]} 标签名数组
   */
  function extractTagNames(novelData) {
    const rawTags = novelData && novelData.tags && Array.isArray(novelData.tags.tags)
      ? novelData.tags.tags
      : Array.isArray(novelData && novelData.tags)
        ? novelData.tags
        : [];

    return rawTags
      .map((item) => (typeof item === 'string' ? item : item && item.tag ? item.tag : ''))
      .filter(Boolean);
  }

  /**
   * 将 Pixiv 小说对象格式化为纯文本（.txt）内容
   * @param {object} novelData /ajax/novel/<id> 返回的 body 对象
   * @param {{keepRuby?: boolean}} [options] 格式化选项
   * @returns {string} 完整 TXT 文本
   */
  function formatNovelAsTxt(novelData, options = {}) {
    const id = novelData.id || '';
    const title = novelData.title || `小说 ${id}`;
    const author = novelData.userName || '未知作者';
    const url = id ? `https://www.pixiv.net/novel/show.php?id=${id}` : '';
    const tags = extractTagNames(novelData);
    const seriesTitle = novelData.seriesNavData && novelData.seriesNavData.title
      ? novelData.seriesNavData.title
      : '';
    const description = cleanDescriptionHtml(novelData.description || '');
    const body = parsePixivNovelContent(novelData.content || '', {
      mode: 'txt',
      keepRuby: options.keepRuby,
      embeddedImages: novelData.textEmbeddedImages || {}
    });

    const headerLines = [
      title,
      `作者：${author}${novelData.userId ? ` (UID: ${novelData.userId})` : ''}`
    ];
    if (seriesTitle) {
      headerLines.push(`所属系列：${seriesTitle}`);
    }
    if (url) {
      headerLines.push(`原文链接：${url}`);
    }
    if (novelData.createDate) {
      headerLines.push(`发布时间：${novelData.createDate}`);
    }
    if (tags.length > 0) {
      headerLines.push(`标签：${tags.join(' / ')}`);
    }

    const sections = [headerLines.join('\n')];
    if (description) {
      sections.push(`【简介】\n${description}`);
    }
    sections.push('========================================');
    sections.push(body);

    return `${sections.join('\n\n')}\n`;
  }

  /**
   * 将 Pixiv 小说对象格式化为 Markdown（.md）内容
   * @param {object} novelData /ajax/novel/<id> 返回的 body 对象
   * @param {{keepRuby?: boolean}} [options] 格式化选项
   * @returns {string} 完整 Markdown 文本
   */
  function formatNovelAsMarkdown(novelData, options = {}) {
    const id = novelData.id || '';
    const title = novelData.title || `小说 ${id}`;
    const author = novelData.userName || '未知作者';
    const authorLink = novelData.userId ? `https://www.pixiv.net/users/${novelData.userId}` : '';
    const url = id ? `https://www.pixiv.net/novel/show.php?id=${id}` : '';
    const tags = extractTagNames(novelData);
    const seriesTitle = novelData.seriesNavData && novelData.seriesNavData.title
      ? novelData.seriesNavData.title
      : '';
    const description = cleanDescriptionHtml(novelData.description || '');
    const body = parsePixivNovelContent(novelData.content || '', {
      mode: 'md',
      keepRuby: options.keepRuby,
      embeddedImages: novelData.textEmbeddedImages || {}
    });

    const metaLines = [
      `# ${title}`,
      '',
      `- **作者**：${authorLink ? `[${author}](${authorLink})` : author}`
    ];
    if (seriesTitle) {
      metaLines.push(`- **系列**：${seriesTitle}`);
    }
    if (url) {
      metaLines.push(`- **原文**：${url}`);
    }
    if (novelData.createDate) {
      metaLines.push(`- **时间**：${novelData.createDate}`);
    }
    if (tags.length > 0) {
      metaLines.push(`- **标签**：${tags.map((t) => `\`${t}\``).join(' ')}`);
    }

    const sections = [metaLines.join('\n')];
    if (description) {
      const quotedDesc = description
        .split('\n')
        .map((line) => (line.trim() ? `> ${line}` : '>'))
        .join('\n');
      sections.push(`## 简介\n\n${quotedDesc}`);
    }
    sections.push('---');
    sections.push(body);

    return `${sections.join('\n\n')}\n`;
  }

  const exported = {
    decodeHtmlEntities,
    cleanDescriptionHtml,
    parsePixivNovelContent,
    extractTagNames,
    formatNovelAsTxt,
    formatNovelAsMarkdown
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
  if (globalScope) {
    globalScope.PixivNovelUtils = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
