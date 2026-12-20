import { toast } from 'sonner';
import { loadAttachmentBlob } from '@/cloud/attachments';
import { getClientBridge } from './native';
import { desktopBridge } from './desktop';
import { tr } from './i18n';

/**
 * 富文本剪贴板：把「附件引用」物化为「自包含内容」。
 *
 * 正文本体只存引用（`<a data-attachment href="/api/files/:id/raw">`），这是正确的存储形态；
 * 但剪贴板是跨应用的「内容载体」——目标应用读不到本地服务、也拿不到会话，引用必须在这一层
 * 变成自包含内容，否则复制出去只剩文件名（本次需求的核心缺陷）：
 *   · text/html：图片 → `<img src="data:image/...">`（富文本目标直接显示，alt 为绝对路径，
 *     目标丢弃图片时回退出来的也是可定位路径）；文件 → 绝对路径文本（HTML 没有「文件标签」）。
 *   · text/plain：AI 对话框等只读纯文本的目标拿不到内联图/附件字节；图片 `[图片: <绝对路径>]`、
 *     文件 `<绝对路径>`，让模型/用户能直接定位磁盘上的原文件（路径 = 宿主 dataDir + 附件存储路径）。
 *   · image/png：仅在「选区恰好是一张图片」时附带——混合内容里再塞一张位图，目标应用会把它
 *     追加到文本末尾（只剩一张、位置也不对）；混合内容靠 HTML 内联 + 纯文本路径完整表达。
 *
 * 写入时序（v0.14.8 起，复制链路分两条路，彻底摆脱“需要文档焦点”的异步 API）：
 *   · 无附件选区（纯文本 / 表格 / 历史内联图）：在 copy/cut 事件里**同步**写
 *     `event.clipboardData`（text/plain + text/html）并 preventDefault，零延迟、不依赖焦点，
 *     原生右键菜单与快捷键等价；
 *   · 含附件选区：先同步写「名称基线」（保证 0ms 粘贴也有文字，不会空），再把附件物化为
 *     自包含载荷后原子覆盖：桌面端走 Electron 主进程 `ClipboardItem` + `clipboard.write`
 *     （主进程写入不受窗口失焦 / 原生菜单影响），浏览器宿主持有焦点时回退 `navigator.clipboard.write`。
 *   · 每次复制/剪切领取递增序号：物化期间又发生了新的复制，旧写入直接放弃，避免迟到覆盖。
 */

const IMAGE_MIME = /^image\/(png|jpeg|webp|gif|bmp|avif)$/i;
const LOCAL_FILE_SRC = /^\/api\/files\/(\d+)\/raw$/;
/** 同时物化的附件上限：本地文件读取很快，限制并发只为避免瞬间大量请求 */
const LOAD_CONCURRENCY = 3;
/** 选区里参与物化的附件节点（附件标签 + 历史引用图片） */
const ATTACHMENT_SELECTOR = '[data-attachment], img[src]';

const BLOCK_TAGS = new Set([
  'P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'BLOCKQUOTE', 'PRE', 'HR', 'UL', 'OL', 'TABLE', 'TR',
]);

export interface RichSelectionSnapshot {
  /** 选区克隆出的 HTML（尚未物化）；纯文本在物化后统一生成，避免两份表示各自演化 */
  html: string;
}

export interface ClipboardPayload {
  /** 物化后的 HTML：图片内联 data URL（alt 为绝对路径），文件为绝对路径文本 */
  html: string;
  text: string;
  /** 仅当选区恰好为一张图片时的 PNG 位图（系统位图通道）；其余情况为 null */
  png: Blob | null;
  images: number;
  files: number;
  /** 读取失败被跳过的附件数 */
  missing: number;
}

/** 本机数据目录（宿主 hello 的唯一事实）：成功缓存一次，失败允许下次重试 */
let dataDirPromise: Promise<string> | null = null;

function loadDataDir(): Promise<string> {
  if (!dataDirPromise) {
    const task = (async () => {
      const hello = await getClientBridge().hello();
      const dataDir = String(hello?.dataDir ?? '');
      if (!dataDir) throw new Error('未取得本机数据目录');
      return dataDir;
    })();
    dataDirPromise = task;
    task.catch(() => {
      if (dataDirPromise === task) dataDirPromise = null;
    });
  }
  return dataDirPromise;
}

/** 附件存储路径（相对数据目录，正斜杠）→ 与数据目录同源分隔符的绝对路径 */
function absoluteAttachmentPath(dataDir: string, storagePath: string): string {
  const relative = storagePath.replace(/^\/+/, '');
  if (!dataDir || !relative) return '';
  const separator = dataDir.includes('\\') ? '\\' : '/';
  const base = dataDir.replace(/[\\/]+$/, '');
  return `${base}${separator}${relative.split(/[\\/]+/).join(separator)}`;
}

function attachmentKind(element: HTMLElement, mime: string): 'image' | 'file' {
  const declared = element.getAttribute('data-kind');
  if (declared === 'image' || declared === 'file') return declared;
  return IMAGE_MIME.test(mime) ? 'image' : 'file';
}

/** 选区是否落在给定根节点内（完全在外部时不接管，避免误伤其它区域的默认复制） */
function rangeInside(root: HTMLElement, range: Range): boolean {
  return root.contains(range.commonAncestorContainer);
}

/**
 * 剥离编辑器内部装饰节点：ProseMirror 会为空段落插入
 * `<img class="ProseMirror-separator">`（光标占位）与尾随 `<br>`，它们不是内容，
 * 复制出去会在目标应用里变成破图或多余空行。
 */
function stripEditorArtifacts(holder: HTMLElement): void {
  holder
    .querySelectorAll('.ProseMirror-separator, .ProseMirror-trailingBreak')
    .forEach((node) => node.remove());
}

/**
 * 选区 DOM → 自包含文本（在物化后的 DOM 上执行：图片 alt 已是绝对路径、文件已替换为绝对路径文本）。
 * 不依赖 innerText（离线节点没有布局），按节点语义手工换行：
 * 块级元素收尾换行、br 换行、图片给 `[图片: alt]`、残留附件标签按类型给占位文本。
 */
function selectionText(root: HTMLElement): string {
  let out = '';
  const walk = (node: Node, inCell: boolean): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.nodeValue ?? '';
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as HTMLElement;
    const tag = element.tagName;
    if (tag === 'BR') {
      out += '\n';
      return;
    }
    if (tag === 'IMG') {
      const alt = element.getAttribute('alt')?.trim();
      out += alt ? `[图片: ${alt}]` : '[图片]';
      return;
    }
    if (element.hasAttribute('data-attachment')) {
      const name = element.getAttribute('data-name') || (element.textContent ?? '').trim();
      const kind = attachmentKind(element, element.getAttribute('data-mime') ?? '');
      out += kind === 'image' ? (name ? `[图片: ${name}]` : '[图片]') : name;
      return;
    }
    const insideCell = inCell || tag === 'TD' || tag === 'TH';
    for (const child of Array.from(element.childNodes)) walk(child, insideCell);
    if (tag === 'TD' || tag === 'TH') {
      out += '\t';
      return;
    }
    // 单元格内段落用空格分隔（不能换行，否则会打断「行=换行、列=Tab」的表格文本结构）
    if (BLOCK_TAGS.has(tag)) out += inCell ? ' ' : '\n';
  };
  for (const child of Array.from(root.childNodes)) walk(child, false);
  return out
    .replace(/[ \t]+\t/g, '\t')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\t+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function snapshotFromHolder(holder: HTMLElement): RichSelectionSnapshot | null {
  const html = holder.innerHTML;
  if (!html.replace(/<br\s*\/?>/gi, '').trim()) return null;
  return { html };
}

/**
 * DOM 选区快照（只读富文本视图用；编辑器走 ProseMirror 选区快照，见 `snapshotFromHtml`）。
 * 选区折叠、为空、或完全不在 root 内时返回 null（调用方保持默认行为）。
 * `cloneContents()` 同步完成，因此剪切也能在删除发生前拿到完整内容。
 */
export function snapshotRichSelection(root: HTMLElement | null): RichSelectionSnapshot | null {
  if (!root || typeof window === 'undefined') return null;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!rangeInside(root, range)) return null;
  const holder = document.createElement('div');
  holder.appendChild(range.cloneContents());
  stripEditorArtifacts(holder);
  return snapshotFromHolder(holder);
}

/** 已序列化的选区 HTML → 快照（编辑器从 ProseMirror 选区序列化后走这里） */
export function snapshotFromHtml(html: string): RichSelectionSnapshot | null {
  const holder = document.createElement('div');
  holder.innerHTML = html;
  stripEditorArtifacts(holder);
  return snapshotFromHolder(holder);
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('附件读取失败'));
    reader.readAsDataURL(blob);
  });
}

/** 系统位图通道只接受 PNG：非 PNG 图片用离屏画布转一次；失败返回 null（HTML 里仍有原图） */
async function toPngBlob(blob: Blob): Promise<Blob | null> {
  if (blob.type === 'image/png') return blob;
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) {
      bitmap.close();
      return null;
    }
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  } catch {
    return null;
  }
}

interface PendingAttachment {
  element: HTMLElement;
  id: number;
  name: string;
  /** 相对数据目录的存储路径（data-path）；历史节点可能没有 → 空串 */
  storagePath: string;
  image: boolean;
}

/** 按文档顺序收集需要物化的附件：当前附件标签 + 历史 `/api/files/:id/raw` 图片 */
function collectAttachments(holder: HTMLElement): PendingAttachment[] {
  const pending: PendingAttachment[] = [];
  holder.querySelectorAll<HTMLElement>(ATTACHMENT_SELECTOR).forEach((element) => {
    if (element.tagName === 'IMG') {
      const src = element.getAttribute('src') ?? '';
      if (!src.startsWith('/api/files/')) return;
      const matched = LOCAL_FILE_SRC.exec(src);
      if (!matched) return;
      pending.push({
        element,
        id: Number(matched[1]),
        name: element.getAttribute('alt')?.trim() || '附件',
        storagePath: '',
        image: true,
      });
      return;
    }
    const id = Number(element.getAttribute('data-file') ?? 0);
    if (!Number.isFinite(id) || id <= 0) return;
    const mime = element.getAttribute('data-mime') ?? '';
    pending.push({
      element,
      id,
      name: element.getAttribute('data-name') || (element.textContent ?? '').trim() || '附件',
      storagePath: element.getAttribute('data-path') ?? '',
      image: attachmentKind(element, mime) === 'image',
    });
  });
  return pending;
}

/**
 * 物化：附件按文档顺序读取原始字节。
 *   · 图片 → `<img src="data:…" alt="<绝对路径>">`；
 *   · 文件 → `<绝对路径>` 文本；
 *   · 失败的 → 仍用绝对路径（可由 data-path 推出）占位并计入 missing；缺 data-path 的历史节点才退回名称。
 * 纯文本在物化后的 DOM 上统一生成：图片 `[图片: <绝对路径>]`、文件 `<绝对路径>`。
 * 位图通道只在「选区恰好一张图片、没有其它内容」时提供。
 */
export async function materializeRichClipboard(
  snapshot: RichSelectionSnapshot,
): Promise<ClipboardPayload> {
  const holder = document.createElement('div');
  holder.innerHTML = snapshot.html;
  const pending = collectAttachments(holder);
  let dataDir = '';
  if (pending.length) {
    try {
      dataDir = await loadDataDir();
    } catch {
      dataDir = '';
    }
  }
  const blobs: Array<Blob | null> = new Array(pending.length).fill(null);
  let images = 0;
  let files = 0;
  let missing = 0;

  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < pending.length) {
      const index = cursor;
      cursor += 1;
      const item = pending[index];
      const label = absoluteAttachmentPath(dataDir, item.storagePath) || item.name;
      try {
        const blob = await loadAttachmentBlob(item.id);
        if (item.image) {
          const dataUrl = await blobToDataUrl(blob);
          const image = document.createElement('img');
          image.setAttribute('src', dataUrl);
          image.setAttribute('alt', label);
          image.setAttribute('style', 'max-width:100%;height:auto');
          item.element.replaceWith(image);
          blobs[index] = blob;
          images += 1;
        } else {
          item.element.replaceWith(document.createTextNode(label));
          files += 1;
        }
      } catch {
        item.element.replaceWith(
          document.createTextNode(item.image ? `[图片: ${label}]` : label),
        );
        missing += 1;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(LOAD_CONCURRENCY, pending.length)) }, worker),
  );

  const text = selectionText(holder);
  const firstImage = blobs.find((blob): blob is Blob => blob !== null) ?? null;
  const singleImage =
    images === 1 &&
    files === 0 &&
    missing === 0 &&
    holder.querySelectorAll('img').length === 1 &&
    (holder.textContent ?? '').trim() === '';
  const png = singleImage && firstImage ? await toPngBlob(firstImage) : null;
  return { html: holder.innerHTML, text, png, images, files, missing };
}

/** 写入系统剪贴板：text/plain + text/html（仅选区为单张图片时再附 image/png 位图），一次原子提交。
 *
 * 两条通道：
 *   1. 桌面客户端：经 Electron 主进程 `ClipboardItem` + `clipboard.write([item])` 写入。
 *      主进程写入不依赖渲染端文档焦点——原生右键菜单弹出、窗口失焦后依然成功。
 *   2. 浏览器宿主：`navigator.clipboard.write`（仅在文档有焦点时可用）。
 */
export async function writeRichClipboard(payload: ClipboardPayload, sequence?: number): Promise<void> {
  if (sequence !== undefined && !isCurrentClipboardSequence(sequence)) return;
  const bridge = desktopBridge()?.clipboard;
  if (bridge?.writeRich) {
    const text = payload.text;
    const html = payload.html;
    let png: Uint8Array | null = null;
    if (payload.png) png = new Uint8Array(await payload.png.arrayBuffer());
    if (sequence !== undefined && !isCurrentClipboardSequence(sequence)) return;
    const result = await bridge.writeRich({ text, html, png });
    if (!result?.ok) throw new Error(result?.error || tr('主进程写入剪贴板失败'));
    return;
  }
  if (typeof navigator === 'undefined' || !navigator.clipboard?.write) {
    throw new Error(tr('当前环境不支持写入剪贴板'));
  }
  const data: Record<string, Blob> = {
    'text/plain': new Blob([payload.text], { type: 'text/plain' }),
    'text/html': new Blob([payload.html], { type: 'text/html' }),
  };
  if (payload.png) data['image/png'] = payload.png;
  await navigator.clipboard.write([new ClipboardItem(data)]);
}

/**
 * 剪贴板写入序号：每次复制/剪切领取递增序号；异步物化完成后若已有更新的复制，
 * 本次迟到的写入直接放弃，避免旧内容覆盖新选区。
 */
let writeSequence = 0;
export function nextClipboardWriteSequence(): number {
  writeSequence += 1;
  return writeSequence;
}
export function isCurrentClipboardSequence(sequence: number): boolean {
  return sequence === writeSequence;
}

/** 快照中的附件节点是否需要读取字节物化（历史内联 data URL 图不需要） */
export function snapshotNeedsMaterialization(snapshot: RichSelectionSnapshot): boolean {
  const holder = document.createElement('div');
  holder.innerHTML = snapshot.html;
  return collectAttachments(holder).length > 0;
}

/** 同步载荷：不含需物化的附件时，纯 DOM 计算即可得到完整 text/html + text/plain（不读字节、不依赖焦点） */
export function syncClipboardPayload(snapshot: RichSelectionSnapshot): ClipboardPayload {
  const holder = document.createElement('div');
  holder.innerHTML = snapshot.html;
  return { html: holder.innerHTML, text: selectionText(holder), png: null, images: 0, files: 0, missing: 0 };
}

/** 含附件选区的同步基线：附件引用先替换为名称 / `[图片: 名称]`（无死链、无悬空 href），异步物化后再原子覆盖 */
export function attachmentBaseline(snapshot: RichSelectionSnapshot): { html: string; text: string } {
  const holder = document.createElement('div');
  holder.innerHTML = snapshot.html;
  for (const item of collectAttachments(holder)) {
    item.element.replaceWith(document.createTextNode(item.image ? `[图片: ${item.name}]` : item.name));
  }
  return { html: holder.innerHTML, text: selectionText(holder) };
}

/** 在 copy/cut 事件里同步写系统剪贴板（text/plain + text/html）并清掉默认写入 */
export function writeClipboardEventData(data: DataTransfer, html: string, text: string): void {
  data.clearData();
  data.setData('text/html', html);
  data.setData('text/plain', text);
}

/**
 * 把编辑器/只读视图的选区快照写进剪贴板（copy/cut 事件共用，调用方负责 preventDefault）。
 *   · 无附件：同步写入，零延迟；返回 'sync'；
 *   · 含附件：同步写名称基线，异步物化后原子覆盖；返回 'async'；
 * 异步失败显式 toast，旧序号的迟到写入自动放弃。
 */
export function dispatchSnapshotToClipboard(
  snapshot: RichSelectionSnapshot,
  data: DataTransfer | null,
): 'sync' | 'async' | 'none' {
  if (!snapshotNeedsMaterialization(snapshot)) {
    nextClipboardWriteSequence();
    const payload = syncClipboardPayload(snapshot);
    if (!data) return 'none';
    writeClipboardEventData(data, payload.html, payload.text);
    return 'sync';
  }
  if (data) {
    const baseline = attachmentBaseline(snapshot);
    writeClipboardEventData(data, baseline.html, baseline.text);
  }
  const sequence = nextClipboardWriteSequence();
  void materializeRichClipboard(snapshot)
    .then(async (payload) => {
      if (!isCurrentClipboardSequence(sequence)) return;
      await writeRichClipboard(payload, sequence);
      reportClipboardCopy(payload);
    })
    .catch((cause) => toast.error(clipboardErrorText(cause)));
  return 'async';
}

/**
 * 只读富文本视图的 copy 事件入口：与编辑器走同一套分流（同步 / 基线 + 异步原子覆盖）。
 * 返回 true 表示已接管（调用方应 preventDefault）；无选区返回 false 保持默认行为。
 */
export function handleRichContentCopy(root: HTMLElement | null, event: ClipboardEvent): boolean {
  const snapshot = snapshotRichSelection(root);
  if (!snapshot) return false;
  const mode = dispatchSnapshotToClipboard(snapshot, event.clipboardData);
  if (mode === 'none') return false;
  event.preventDefault();
  return true;
}

/**
 * 复制整条链路（快照 → 物化 → 写入）。返回 null 表示选区为空、不归本模块管辖。
 * 写剪贴板失败会抛错，由调用方显式提示——不允许静默失败。
 */
export async function copyRichSelection(root: HTMLElement | null): Promise<ClipboardPayload | null> {
  const snapshot = snapshotRichSelection(root);
  if (!snapshot) return null;
  const payload = await materializeRichClipboard(snapshot);
  const sequence = nextClipboardWriteSequence();
  await writeRichClipboard(payload, sequence);
  return payload;
}

/** 复制结果的用户提示：失败附件报错优先；含文件时说明以绝对路径传递，不假装文件已复制 */
export function reportClipboardCopy(payload: ClipboardPayload): void {
  if (payload.missing > 0) {
    toast.error(tr('{count} 个附件读取失败，已跳过', { count: payload.missing }));
    return;
  }
  if (payload.files > 0) {
    toast.info(tr('非图片附件以绝对路径复制，文件本体仍在项目附件中'), { id: 'pd-clipboard-file-boundary' });
  }
}

/** 编辑器/只读视图共用的错误提示 */
export function clipboardErrorText(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : '';
  if (!message) return tr('复制失败');
  return tr('复制失败：{reason}', { reason: message });
}
