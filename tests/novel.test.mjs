import test from 'node:test';
import assert from 'node:assert/strict';
import novelUtils from '../src/utils/novel.js';

const {
  cleanDescriptionHtml,
  parsePixivNovelContent,
  formatNovelAsTxt,
  formatNovelAsMarkdown
} = novelUtils;

test('cleanDescriptionHtml 正确将 br 与 a 标签转为易读文本', () => {
  const html = '第一行<br />第二行 <a href="https://example.com">参考链接</a> &amp; 说明';
  assert.equal(cleanDescriptionHtml(html), '第一行\n第二行 参考链接 (https://example.com) & 说明');
});

test('parsePixivNovelContent 正确转换 Pixiv 专有章节、注音、分页与插画标签', () => {
  const sample = [
    '[chapter:序章]',
    '少年抬头看着[[rb:星空 > ほしぞら]]，点开了[[jumpuri:官网 > https://example.com]]。',
    '[newpage]',
    '[pixivimage:12345678]',
    '[uploadedimage:9988]'
  ].join('\n');

  const txtBody = parsePixivNovelContent(sample, {
    mode: 'txt',
    keepRuby: true,
    embeddedImages: {
      9988: { urls: { original: 'https://i.pximg.net/novel-image/9988.jpg' } }
    }
  });
  assert.match(txtBody, /════════ 序章 ════════/);
  assert.match(txtBody, /星空\(ほしぞら\)/);
  assert.match(txtBody, /官网 \(https:\/\/example\.com\)/);
  assert.match(txtBody, /----------------------------------------/);
  assert.match(txtBody, /https:\/\/www\.pixiv\.net\/artworks\/12345678/);
  assert.match(txtBody, /\[插图 9988: https:\/\/i\.pximg\.net\/novel-image\/9988\.jpg\]/);

  const mdNoRuby = parsePixivNovelContent(sample, {
    mode: 'md',
    keepRuby: false,
    embeddedImages: {
      9988: { urls: { original: 'https://i.pximg.net/novel-image/9988.jpg' } }
    }
  });
  assert.match(mdNoRuby, /^## 序章/m);
  assert.match(mdNoRuby, /看着星空，点开了\[官网\]\(https:\/\/example\.com\)/);
  assert.match(mdNoRuby, /\n---\n/);
  assert.match(mdNoRuby, /!\[插图 9988\]\(https:\/\/i\.pximg\.net\/novel-image\/9988\.jpg\)/);
});

test('formatNovelAsTxt 与 formatNovelAsMarkdown 生成完整元信息头与正文', () => {
  const novelData = {
    id: '556677',
    title: '白猫物语',
    userName: '猫猫作者',
    userId: '10086',
    createDate: '2026-12-06T12:00:00+09:00',
    description: '短篇测试<br>欢迎阅读',
    tags: { tags: [{ tag: '日常' }, { tag: '治愈' }] },
    seriesNavData: { title: '猫猫合集' },
    content: '[chapter:第一话]\n喵呜~'
  };

  const txt = formatNovelAsTxt(novelData, { keepRuby: true });
  assert.match(txt, /^白猫物语/m);
  assert.match(txt, /作者：猫猫作者 \(UID: 10086\)/);
  assert.match(txt, /所属系列：猫猫合集/);
  assert.match(txt, /标签：日常 \/ 治愈/);
  assert.match(txt, /【简介】\n短篇测试\n欢迎阅读/);

  const md = formatNovelAsMarkdown(novelData, { keepRuby: true });
  assert.match(md, /^# 白猫物语/m);
  assert.match(md, /\*\*作者\*\*：\[猫猫作者\]\(https:\/\/www\.pixiv\.net\/users\/10086\)/);
  assert.match(md, /`日常` `治愈`/);
  assert.match(md, /## 简介\n\n> 短篇测试\n> 欢迎阅读/);
});
