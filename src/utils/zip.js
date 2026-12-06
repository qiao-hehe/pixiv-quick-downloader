/**
 * 轻量级零依赖 ZIP 打包与字节编码工具（Store 无压缩模式）
 * 兼容 Chrome Extension Service Worker、浏览器页面及 Node.js 单元测试
 */
(function initPixivZipUtils(globalScope) {
  'use strict';

  const textEncoder = new TextEncoder();

  /**
   * 预计算标准 IEEE 802.3 CRC32 查找表
   */
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  /**
   * 计算 Uint8Array 的 IEEE 802.3 CRC32 校验值
   * @param {Uint8Array} bytes 待校验字节数组
   * @returns {number} 无符号 32 位校验值
   */
  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  /**
   * 构造 DOS 格式日期与时间（用于 ZIP 文件头）
   * @param {Date} [date] 日期对象
   * @returns {{dosTime: number, dosDate: number}} DOS 时间与日期字段
   */
  function toDosDateTime(date = new Date()) {
    const year = Math.max(1980, date.getFullYear());
    const dosTime =
      ((date.getHours() & 0x1f) << 11) |
      ((date.getMinutes() & 0x3f) << 5) |
      ((date.getSeconds() >> 1) & 0x1f);
    const dosDate =
      (((year - 1980) & 0x7f) << 9) |
      (((date.getMonth() + 1) & 0x0f) << 5) |
      (date.getDate() & 0x1f);
    return { dosTime, dosDate };
  }

  /**
   * 规范化 ZIP 内部条目路径并自动去重
   * @param {string} rawPath 原始相对路径
   * @param {Set<string>} usedNames 已占用路径集合
   * @returns {string} 唯一内部路径
   */
  function deduplicateEntryPath(rawPath, usedNames) {
    const normalized = String(rawPath || 'file.bin').replace(/^\/+/, '');
    if (!usedNames.has(normalized)) {
      usedNames.add(normalized);
      return normalized;
    }
    const dotIdx = normalized.lastIndexOf('.');
    const base = dotIdx > 0 ? normalized.slice(0, dotIdx) : normalized;
    const ext = dotIdx > 0 ? normalized.slice(dotIdx) : '';
    let idx = 2;
    while (usedNames.has(`${base}_${idx}${ext}`)) {
      idx += 1;
    }
    const unique = `${base}_${idx}${ext}`;
    usedNames.add(unique);
    return unique;
  }

  /**
   * 将多个二进制或文本条目打包为标准 UTF-8 ZIP 字节数组
   * @param {Array<{name: string, data: Uint8Array|ArrayBuffer|string, date?: Date}>} entries 条目数组
   * @returns {Uint8Array} ZIP 二进制字节
   */
  function createZipBytes(entries) {
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new Error('ZIP 打包条目不能为空');
    }

    const usedNames = new Set();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
      const name = deduplicateEntryPath(entry.name, usedNames);
      const nameBytes = textEncoder.encode(name);
      let dataBytes;
      if (typeof entry.data === 'string') {
        dataBytes = textEncoder.encode(entry.data);
      } else if (entry.data instanceof Uint8Array) {
        dataBytes = entry.data;
      } else {
        dataBytes = new Uint8Array(entry.data || 0);
      }

      const crc = crc32(dataBytes);
      const { dosTime, dosDate } = toDosDateTime(entry.date || new Date());

      // Local File Header（30 字节固定头 + 文件名）
      const localHeader = new Uint8Array(30 + nameBytes.length);
      const lView = new DataView(localHeader.buffer);
      lView.setUint32(0, 0x04034b50, true);
      lView.setUint16(4, 20, true);
      lView.setUint16(6, 0x0800, true);
      lView.setUint16(8, 0, true);
      lView.setUint16(10, dosTime, true);
      lView.setUint16(12, dosDate, true);
      lView.setUint32(14, crc, true);
      lView.setUint32(18, dataBytes.length, true);
      lView.setUint32(22, dataBytes.length, true);
      lView.setUint16(26, nameBytes.length, true);
      lView.setUint16(28, 0, true);
      localHeader.set(nameBytes, 30);

      localParts.push(localHeader, dataBytes);

      // Central Directory Header（46 字节固定头 + 文件名）
      const centralHeader = new Uint8Array(46 + nameBytes.length);
      const cView = new DataView(centralHeader.buffer);
      cView.setUint32(0, 0x02014b50, true);
      cView.setUint16(4, 20, true);
      cView.setUint16(6, 20, true);
      cView.setUint16(8, 0x0800, true);
      cView.setUint16(10, 0, true);
      cView.setUint16(12, dosTime, true);
      cView.setUint16(14, dosDate, true);
      cView.setUint32(16, crc, true);
      cView.setUint32(20, dataBytes.length, true);
      cView.setUint32(24, dataBytes.length, true);
      cView.setUint16(28, nameBytes.length, true);
      cView.setUint16(30, 0, true);
      cView.setUint16(32, 0, true);
      cView.setUint16(34, 0, true);
      cView.setUint16(36, 0, true);
      cView.setUint32(38, 0, true);
      cView.setUint32(42, offset, true);
      centralHeader.set(nameBytes, 46);

      centralParts.push(centralHeader);
      offset += localHeader.length + dataBytes.length;
    }

    let centralSize = 0;
    for (const part of centralParts) {
      centralSize += part.length;
    }

    // End of Central Directory Record（22 字节）
    const eocd = new Uint8Array(22);
    const eView = new DataView(eocd.buffer);
    eView.setUint32(0, 0x06054b50, true);
    eView.setUint16(4, 0, true);
    eView.setUint16(6, 0, true);
    eView.setUint16(8, entries.length, true);
    eView.setUint16(10, entries.length, true);
    eView.setUint32(12, centralSize, true);
    eView.setUint32(16, offset, true);
    eView.setUint16(20, 0, true);

    const totalSize = offset + centralSize + eocd.length;
    const output = new Uint8Array(totalSize);
    let cursor = 0;

    for (const part of localParts) {
      output.set(part, cursor);
      cursor += part.length;
    }
    for (const part of centralParts) {
      output.set(part, cursor);
      cursor += part.length;
    }
    output.set(eocd, cursor);

    return output;
  }

  /**
   * 分块将 Uint8Array 编码为 Base64 字符串（避免大体积字节触发调用栈溢出）
   * @param {Uint8Array} bytes 二进制字节
   * @returns {string} Base64 编码串
   */
  function uint8ArrayToBase64(bytes) {
    const chunkSize = 0x8000;
    const chunks = [];
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const slice = bytes.subarray(i, i + chunkSize);
      chunks.push(String.fromCharCode.apply(null, slice));
    }
    return btoa(chunks.join(''));
  }

  /**
   * 将字节数组或文本转换为适用于 chrome.downloads 的 Data URL
   * @param {Uint8Array|string} data 二进制或 UTF-8 文本
   * @param {string} mimeType MIME 类型
   * @returns {string} data URL
   */
  function toDataUrl(data, mimeType = 'application/octet-stream') {
    const bytes = typeof data === 'string' ? textEncoder.encode(data) : data;
    return `data:${mimeType};base64,${uint8ArrayToBase64(bytes)}`;
  }

  const exported = {
    crc32,
    createZipBytes,
    uint8ArrayToBase64,
    toDataUrl
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
  if (globalScope) {
    globalScope.PixivZipUtils = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
