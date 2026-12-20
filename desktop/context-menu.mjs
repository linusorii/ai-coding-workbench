import { createRequire } from 'node:module';

/**
 * 窗口层右键菜单。
 *
 * Electron 不提供默认右键菜单：不注册 `context-menu` 就没有任何复制/剪切入口（可编辑区、只读富文本、内嵌浏览都一样）。
 *
 * Chromium 的 context-menu 参数只描述「右键落点 + 纯文本选区」：
 *   · 附件标签是 contenteditable=false 的原子节点 → isEditable=false；
 *   · ProseMirror 节点选区没有纯文本 → selectionText 为空；
 *   · 附件 <a href="/api/files/…"> 会被当成普通外链。
 * 因此菜单状态以页面 DOM 的真实情况补全（`pageContext` 经 executeJavaScript 注入页面）：
 * 是否真的有选区（range 或 `.ProseMirror-selectednode` 节点选区）、落点是否在可编辑根内、
 * 是否点在附件标签上（附件链接只是本地引用，抑制无用的「在浏览器中打开」）。
 *
 * `pageContext` / `menuStateFromParams` / `resolveMenuState` / `menuTemplate` 不 import electron，
 * 验收脚本可在 Node 里直接调用/断言；`attachContextMenu` 才注册菜单与点击动作。
 */

const SEPARATOR = { type: 'separator' };
/** 相对链接（/api/files/...）只在应用内有效，不提供「在浏览器中打开」 */
const EXTERNAL_LINK = /^https?:\/\//i;
/** 主进程内置模块按需解析：本文件被验收脚本 import 时（纯 Node）不能依赖 electron 可加载 */
const require = createRequire(import.meta.url);

/**
 * 页面侧 DOM 探针。**必须自包含**：主进程把它序列化后在页面主世界执行，
 * 不能引用模块作用域变量；参数为右键落点（viewport CSS px，与 Electron context-menu params 同坐标）。
 */
export function pageContext(args) {
  const selection = window.getSelection();
  const rangeSelected = Boolean(selection && selection.rangeCount > 0 && !selection.isCollapsed);
  const selectedText = selection ? String(selection.toString()) : '';
  const atomSelected = Boolean(document.querySelector('.ProseMirror-selectednode'));
  const hit = document.elementFromPoint(args.x, args.y);
  const target = hit && hit.nodeType === 1 ? hit : hit && hit.parentElement;
  const editable = Boolean(
    target && target.closest('.ProseMirror, [contenteditable="true"], [contenteditable=""], input, textarea'),
  );
  const attachment = Boolean(target && target.closest('[data-attachment]'));
  return {
    hasSelection: rangeSelected || atomSelected || selectedText.trim().length > 0,
    editable,
    attachment,
  };
}

/** Chromium context-menu 参数 → 菜单状态（同步基线） */
export function menuStateFromParams(params) {
  return {
    editable: Boolean(params.isEditable),
    hasSelection: Boolean(String(params.selectionText ?? '').trim()),
    linkURL: typeof params.linkURL === 'string' ? params.linkURL : '',
    hasImage: params.mediaType === 'image' && Boolean(params.hasImageContents),
  };
}

/**
 * 用页面 DOM 探针补全菜单状态；探针失败时保持 params 基线。
 * 附件标签上的链接项一律抑制：那是本地附件引用，不是可在外打开的外链。
 */
export async function resolveMenuState(webContents, params) {
  const base = menuStateFromParams(params);
  try {
    const code = `(${pageContext.toString()})(${JSON.stringify({
      x: Number(params.x) || 0,
      y: Number(params.y) || 0,
    })})`;
    const dom = await webContents.executeJavaScript(code, true);
    if (!dom || typeof dom !== 'object') return base;
    return {
      editable: base.editable || Boolean(dom.editable),
      hasSelection: base.hasSelection || Boolean(dom.hasSelection),
      linkURL: dom.attachment ? '' : base.linkURL,
      hasImage: base.hasImage,
    };
  } catch {
    return base;
  }
}

/**
 * @param {{ editable?: boolean, hasSelection?: boolean, linkURL?: string, hasImage?: boolean }} state
 * @param {{ reload?: boolean }} [options]
 */
export function menuTemplate(state, { reload = false } = {}) {
  const hasSelection = Boolean(state.hasSelection);
  const editable = Boolean(state.editable);
  const linkURL = typeof state.linkURL === 'string' ? state.linkURL : '';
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

  if (linkURL) {
    if (items.length) items.push(SEPARATOR);
    items.push({ id: 'copyLink', label: '复制链接地址', enabled: true });
    if (EXTERNAL_LINK.test(linkURL)) items.push({ id: 'openLink', label: '在浏览器中打开', enabled: true });
  }

  if (state.hasImage) {
    if (items.length) items.push(SEPARATOR);
    items.push({ id: 'copyImage', label: '复制图片', enabled: true });
  }

  if (reload) {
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
    void (async () => {
      const state = await resolveMenuState(webContents, params);
      if (webContents.isDestroyed()) return;
      const template = menuTemplate(state, { reload });
      if (!template.length) return;

      const actions = {
        cut: () => webContents.cut(),
        copy: () => webContents.copy(),
        paste: () => webContents.paste(),
        selectAll: () => webContents.selectAll(),
        copyLink: () => void clipboard.writeText(state.linkURL),
        openLink: () => void shell.openExternal(state.linkURL),
        copyImage: () => webContents.copyImageAt(params.x, params.y),
        reload: () => webContents.reload(),
      };
      const withClicks = template.map((item) =>
        item.type === 'separator' ? item : { ...item, click: actions[item.id] },
      );
      Menu.buildFromTemplate(withClicks).popup({ window });
    })();
  });
}
