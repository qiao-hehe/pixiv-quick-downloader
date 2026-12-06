# Pixiv 插画小说快捷下载助手 / Pixiv Quick Downloader (v1.0)

> **声明 / Notice**：本项目代码、图标与文档均由 **AI 辅助生成**，仅用于个人学习、灵感收藏与离线备份（仅支持下载当前浏览器登录账号自身权限范围内可浏览的作品）。

---

## 中文简介

一款基于 **Chrome Manifest V3** 的零第三方运行时依赖扩展，集成 **插画 / 多图漫画原图抓取** 与 **小说文本清洗导出（TXT / Markdown）**，提供详情页悬浮条、列表卡片一键保存、`Alt` 悬停秒下、批量队列、自动去重及多图打包 ZIP 等功能。

### 核心功能
- **高清原图 & 多图 ZIP 打包**：通过 Chrome `declarativeNetRequest` 自动为 `i.pximg.net` 附加 `Referer`，无损获取原图直链；多图漫画支持逐张保存或打包为带 `info.txt` 说明的 `.zip` 压缩包。
- **小说清洗排版（TXT + Markdown）**：自动解析 Pixiv 小说特有的 `[chapter:...]`、`[newpage]`、`[[rb:汉字 > 注音]]`、`[[jumpuri:...]]`、`[pixivimage:...]` 等排版标签，可选保留或去除注音，支持单独导出 `.txt`（UTF-8 BOM 兼容记事本与手机阅读器）、`.md` 或双格式同时保存。
- **多种快捷触发方式**：
  - 详情页右下角常驻轻量悬浮操作条；
  - 浏览推荐页 / 画师页 / 收藏页时卡片右上角快捷按钮 & 按住 `Alt` 悬停秒下；
  - 网页右键菜单直达 & 扩展弹窗批量扫描筛选。
- **智能目录归档 & 历史去重**：支持按类型（`Illustrations` / `Novels`）或作者名自动建立子文件夹，记录本地下载历史并支持一键跳过已下载作品。

### 安装与使用（Chrome / Edge）
1. 从本仓库的 [Releases](https://github.com/qiao-hehe/pixiv-quick-downloader/releases) 下载最新压缩包并解压（或克隆本仓库）。
2. 打开 `chrome://extensions/` 并开启右上角 **开发者模式（Developer mode）**。
3. 点击 **加载已解压的扩展程序（Load unpacked）**，选择扩展根目录即可使用。

### 本地运行单元测试与重新生成图标
```bash
npm test
npm run icons
```

---

## English Introduction

A lightweight, zero-dependency **Chrome Manifest V3** extension for downloading both **Pixiv illustrations/manga** (original images & bundled ZIP archives) and **Pixiv novels** (cleaned & formatted as `.txt` and `.md`).

### Features
- **Original Artwork & Multi-Page ZIP Bundler**: Uses Chrome `declarativeNetRequest` to set the required `Referer` header for `i.pximg.net` seamlessly, supporting both individual original image downloads and `.zip` archives with metadata (`info.txt`).
- **Novel Formatter (TXT & Markdown)**: Converts Pixiv novel markup (`[chapter:...]`, `[newpage]`, `[[rb:...]]`, `[[jumpuri:...]]`, `[pixivimage:...]`) into clean `.txt` and `.md` files with optional Ruby annotations.
- **Convenient Triggers**: Floating action bar on artwork/novel pages, quick hover button on feed cards, `Alt`-hover instant download, context menus, and batch selection from the popup.
- **Smart Folders & Deduplication**: Organizes downloads into `Illustrations` / `Novels` (and optional author subfolders) while tracking download history locally.

## License
[MIT](./LICENSE) © 2026 qiao-hehe
