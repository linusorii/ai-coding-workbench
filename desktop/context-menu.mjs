import { createRequire } from 'node:module';

/**
 * 窗口层右键菜单。
 *
 * Electron 不提供默认右键菜单：不注册 `context-menu` 就没有任何复制/剪切入口
 * （可编辑区、只读富文本、内嵌浏览都一样）。这里按点击目标给出「编辑 / 选区 / 链接 / 图片」
 * 菜单项，点击一律走显式 `webContents` 方法——不依赖菜单 role 对焦点目标的推断，
 * 也不受「菜单打开时焦点是否还在页面」影响。
 *
 * `menuTemplate` 是不 import electron 的纯函数，验收脚本可在 Node 里直接断言菜单结构；
 * Menu 构建与 popup 只发生在 `attachContextMenu` 内。
 */

const SEPARATOR = { type: 'separator' };
/** 相对链接（/api/files/...）只在应用内有效，不提供「在浏览器中打开」 */
const EXTERNAL_LINK = /^https?:\/\//i;
/** 主进程内置模块按需解析：本文件被验收脚本 import 时（纯 Node）不能依赖 electron 可加载 */
const require = createRequire(import.meta.url);

/**
 * @param {{ selectionText?: string, isEditable?: boolean, linkURL?: string, mediaType?: string, hasImageContents?: boolean }} params
 * @param {{ reload?: boolean, hasLink?: boolean, externalLink?: boolean, hasImage?: boolean }} options
 */
export function menuTemplate(params, options = {}) {
  const hasSelection = Boolean(String(params.selectionText ?? '').trim());
  const editable = Boolean(params.isEditable);
  const items = [];

  if (editable) {
    items.push(
      { id: 'cut', label: '剪切', enabled: hasSelection },
      { id: 'copy', label: '复制', enabled: hasSelection },
      { id: 'paste', label: '粘贴', enabled: true },
      { id: 'selectAll', label: '全选', enabled: true },
    );
  } else if (hasSelection) {
    items.push(
      { id: 'copy', label: '复制', enabled: true },
      { id: 'selectAll', label: '全选', enabled: true },
    );
  }

  if (options.hasLink) {
    if (items.length) items.push(SEPARATOR);
    items.push({ id: 'copyLink', label: '复制链接地址', enabled: true });
    if (options.externalLink) items.push({ id: 'openLink', label: '在浏览器中打开', enabled: true });
  }

  if (options.hasImage) {
    if (items.length) items.push(SEPARATOR);
    items.push({ id: 'copyImage', label: '复制图片', enabled: true });
  }

  if (options.reload) {
    if (items.length) items.push(SEPARATOR);
    items.push({ id: 'reload', label: '重新加载', enabled: true });
  }

  return items;
}

/**
 * 注册右键菜单。`window` 用于菜单的归属窗口（多窗口时保证弹在正确位置）；
 * `reload` 只给内嵌浏览视图——它有自己的页面刷新语义，主窗口刷新由应用菜单负责。
 */
export function attachContextMenu(webContents, { window, reload = false } = {}) {
  const { Menu, clipboard, shell } = require('electron');

  webContents.on('context-menu', (_event, params) => {
    const linkURL = typeof params.linkURL === 'string' ? params.linkURL : '';
    const hasLink = linkURL.length > 0;
    const hasImage = params.mediaType === 'image' && Boolean(params.hasImageContents);
    const template = menuTemplate(params, {
      reload,
      hasLink,
      externalLink: hasLink && EXTERNAL_LINK.test(linkURL),
      hasImage,
    });
    if (!template.length) return;

    const actions = {
      cut: () => webContents.cut(),
      copy: () => webContents.copy(),
      paste: () => webContents.paste(),
      selectAll: () => webContents.selectAll(),
      copyLink: () => void clipboard.writeText(linkURL),
      openLink: () => void shell.openExternal(linkURL),
      copyImage: () => webContents.copyImageAt(params.x, params.y),
      reload: () => webContents.reload(),
    };
    const withClicks = template.map((item) =>
      item.type === 'separator' ? item : { ...item, click: actions[item.id] },
    );
    Menu.buildFromTemplate(withClicks).popup({ window });
  });
}
