import test from 'node:test';
import assert from 'node:assert/strict';
import pixivUtils from '../src/utils/pixiv.js';

const {
  sanitizeFilenameSegment,
  sanitizeFolderName,
  parsePixivUrl,
  extractImageExtension,
  buildIllustFilename,
  buildIllustZipFilename,
  buildNovelFilename,
  formatFileSize
} = pixivUtils;

test('parsePixivUrl 准确识别插画、小说、系列、画师与外部链接', () => {
  assert.deepEqual(parsePixivUrl('https://www.pixiv.net/artworks/123456789'), {
    type: 'illust',
    id: '123456789',
    normalizedUrl: 'https://www.pixiv.net/artworks/123456789'
  });

  assert.deepEqual(parsePixivUrl('https://www.pixiv.net/en/artworks/98765432#1'), {
    type: 'illust',
    id: '98765432',
    normalizedUrl: 'https://www.pixiv.net/artworks/98765432'
  });

  assert.deepEqual(parsePixivUrl('https://www.pixiv.net/novel/show.php?id=22334455#2'), {
    type: 'novel',
    id: '22334455',
    normalizedUrl: 'https://www.pixiv.net/novel/show.php?id=22334455'
  });

  assert.equal(parsePixivUrl('https://www.pixiv.net/novel/series/888999').type, 'novel_series');
  assert.equal(parsePixivUrl('https://www.pixiv.net/users/10010').type, 'user');
  assert.equal(parsePixivUrl('https://example.com/artworks/123').type, 'other');
});

test('sanitizeFilenameSegment 过滤非法路径字符并避开 Windows 保留名', () => {
  assert.equal(sanitizeFilenameSegment('标题: 测试/斜杠*问号?'), '标题_ 测试_斜杠_问号_');
  assert.equal(sanitizeFilenameSegment('CON'), '_CON');
  assert.equal(sanitizeFilenameSegment('   ...  ', 'fallback'), 'fallback');
});

test('sanitizeFolderName 清理多级相对目录并防目录穿越', () => {
  assert.equal(sanitizeFolderName('Pixiv/../My:Works\\Sub'), 'Pixiv/My_Works/Sub');
  assert.equal(sanitizeFolderName('///', 'Pixiv'), 'Pixiv');
});

test('buildIllustFilename 正确区分单图与多图补零格式', () => {
  const single = buildIllustFilename(
    { id: '1001', title: '星空猫', userName: '画师A', pageCount: 1 },
    0,
    'https://i.pximg.net/img-original/img/2026/01/01/1001_p0.png',
    { downloadFolder: 'Pixiv', splitByType: true }
  );
  assert.equal(single, 'Pixiv/Illustrations/[画师A] 星空猫 (1001).png');

  const multi = buildIllustFilename(
    { id: '1002', title: '漫画集', userName: '画师B', pageCount: 12 },
    3,
    'https://i.pximg.net/img-original/img/2026/01/01/1002_p3.jpg',
    { downloadFolder: 'Pixiv', splitByType: true, authorSubfolder: true }
  );
  assert.equal(multi, 'Pixiv/Illustrations/画师B/[画师B] 漫画集 (1002)_p03.jpg');
});

test('buildIllustZipFilename 与 buildNovelFilename 构造合法路径', () => {
  const zipPath = buildIllustZipFilename(
    { id: '1003', title: '图包', userName: '作者C' },
    { downloadFolder: 'Pixiv', splitByType: true }
  );
  assert.equal(zipPath, 'Pixiv/Illustrations/[作者C] 图包 (1003).zip');

  const novelMd = buildNovelFilename(
    { id: '2001', title: '夜行记', userName: '写手D' },
    'md',
    { downloadFolder: 'Pixiv', splitByType: true }
  );
  assert.equal(novelMd, 'Pixiv/Novels/[写手D] 夜行记 (2001).md');
});

test('extractImageExtension 与 formatFileSize 返回预期格式', () => {
  assert.equal(extractImageExtension('https://i.pximg.net/abc.jpeg?x=1'), 'jpg');
  assert.equal(extractImageExtension('https://i.pximg.net/abc.png'), 'png');
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(2048), '2.0 KB');
});
