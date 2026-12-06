import test from 'node:test';
import assert from 'node:assert/strict';
import zipUtils from '../src/utils/zip.js';

const { crc32, createZipBytes, uint8ArrayToBase64, toDataUrl } = zipUtils;

test('crc32 与标准 IEEE 802.3 测试向量一致', () => {
  const input = new TextEncoder().encode('123456789');
  assert.equal(crc32(input), 0xcbf43926);
});

test('createZipBytes 生成合法 ZIP 字节并自动处理文本和重名文件', () => {
  const zip = createZipBytes([
    { name: 'note.txt', data: '你好 Pixiv' },
    { name: 'note.txt', data: new Uint8Array([1, 2, 3, 4]) }
  ]);

  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // 验证 Local File Header 签名 PK\x03\x04
  assert.equal(view.getUint32(0, true), 0x04034b50);
  // 验证结尾 EOCD 签名 PK\x05\x06 与条目总数 2
  const eocdOffset = zip.length - 22;
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50);
  assert.equal(view.getUint16(eocdOffset + 8, true), 2);
});

test('uint8ArrayToBase64 与 toDataUrl 正确编码二进制与文本', () => {
  const b64 = uint8ArrayToBase64(new TextEncoder().encode('hello'));
  assert.equal(b64, 'aGVsbG8=');
  assert.equal(toDataUrl('hello', 'text/plain;charset=utf-8'), 'data:text/plain;charset=utf-8;base64,aGVsbG8=');
});
