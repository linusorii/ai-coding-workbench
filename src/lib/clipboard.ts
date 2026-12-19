import { toast } from 'sonner';
import { loadAttachmentBlob } from '@/cloud/attachments';
import { tr } from './i18n';

/**
 * 富文本剪贴板：把「附件引用」物化为「自包含内容」。
 *
 * 正文本体只存引用（`<a data-attachment href="/api/files/:id/raw">`），这是正确的存储形态；
 * 但剪贴板是跨应用的「内容载体」——目标应用读不到本地服务、也拿不到会话，引用必须在这一层
 * 变成自包含内容，否则复制出去只剩文件名（本次需求的核心缺陷）：
 *   · 图片 → `<img src="data:image/...">`（富文本目标直接显示）+ 第一张的 PNG 位图
 *     （AI 对话框等按「图片文件」接收的通道）；
 *   · 非图片文件 → 文件名文本（Electron 45 / Web 剪贴板均不提供写 CF_HDROP 任意文件的通道，
 *     这是平台边界；文件本体仍在项目附件目录，不伪装成已复制文件）。
 *
 * 复制时序：调用方先让默认序列化写入文字基线，本模块随后异步覆盖为完整载荷。
 * 这样物化尚未完成时粘贴仍能得到文字（与改前一致），不会出现「剪贴板是空的」。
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
  /** 选区克隆出的 HTML（尚未物化） */
  html: string;
  /** 面向纯文本目标的文本：图片为 `[图片: 存储名]`，文件为存储名 */
  text: string;
}

export interface ClipboardPayload {
  /** 物化后的 HTML：图片内联 data URL，附件链接已换成文件名文本 */
  html: string;
  text: string;
  /** 第一张图片的 PNG 位图（系统位图通道）；无图或无法转码时为 null */
  png: Blob | null;
  images: number;
  files: number;
  /** 读取失败被跳过的附件数 */
  missing: number;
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
 * 选区 → 自包含文本。
 * 不依赖 innerText（离线节点没有布局），按节点语义手工换行：
 * 块级元素收尾换行、br 换行、图片给 `[图片: 名]`、附件按类型给文件名或图片占位。
 */
function selectionText(root: HTMLElement): string {
  let out = '';
  const walk = (node: Node): void => {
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
    for (const child of Array.from(element.childNodes)) walk(child);
    if (BLOCK_TAGS.has(tag)) out += '\n';
  };
  for (const child of Array.from(root.childNodes)) walk(child);
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 克隆当前选区。选区折叠、为空、或完全不在 root 内时返回 null（调用方保持默认行为）。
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
  const html = holder.innerHTML;
  if (!html.replace(/<br\s*\/?>/gi, '').trim()) return null;
  return { html, text: selectionText(holder) };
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
      image: attachmentKind(element, mime) === 'image',
    });
  });
  return pending;
}

/**
 * 物化：附件按文档顺序读取原始字节；图片替换为内联 `<img>`，文件替换为文件名文本。
 * 单个附件失败只跳过自己（替换为可读占位并计入 missing），不影响其余内容。
 */
export async function materializeRichClipboard(
  snapshot: RichSelectionSnapshot,
): Promise<ClipboardPayload> {
  const holder = document.createElement('div');
  holder.innerHTML = snapshot.html;
  const pending = collectAttachments(holder);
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
      try {
        const blob = await loadAttachmentBlob(item.id);
        if (item.image) {
          const dataUrl = await blobToDataUrl(blob);
          const image = document.createElement('img');
          image.setAttribute('src', dataUrl);
          image.setAttribute('alt', item.name);
          image.setAttribute('style', 'max-width:100%;height:auto');
          item.element.replaceWith(image);
          blobs[index] = blob;
          images += 1;
        } else {
          item.element.replaceWith(document.createTextNode(item.name));
          files += 1;
        }
      } catch {
        item.element.replaceWith(
          document.createTextNode(item.image ? `[图片: ${item.name}]` : item.name),
        );
        missing += 1;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(LOAD_CONCURRENCY, pending.length)) }, worker),
  );

  const firstImage = blobs.find((blob): blob is Blob => blob !== null) ?? null;
  const png = firstImage ? await toPngBlob(firstImage) : null;
  return { html: holder.innerHTML, text: snapshot.text, png, images, files, missing };
}

/** 写入系统剪贴板：text/plain + text/html（+ 有图片时的 image/png 位图），一次原子提交 */
export async function writeRichClipboard(payload: ClipboardPayload): Promise<void> {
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
 * 复制整条链路（快照 → 物化 → 写入）。返回 null 表示选区为空、不归本模块管辖。
 * 写剪贴板失败会抛错，由调用方显式提示——不允许静默失败。
 */
export async function copyRichSelection(root: HTMLElement | null): Promise<ClipboardPayload | null> {
  const snapshot = snapshotRichSelection(root);
  if (!snapshot) return null;
  const payload = await materializeRichClipboard(snapshot);
  await writeRichClipboard(payload);
  return payload;
}

/** 复制结果的用户提示：失败附件报错优先；含文件时说明平台边界，不假装文件已复制 */
export function reportClipboardCopy(payload: ClipboardPayload): void {
  if (payload.missing > 0) {
    toast.error(tr('{count} 个附件读取失败，已跳过', { count: payload.missing }));
    return;
  }
  if (payload.files > 0) {
    toast.info(tr('非图片附件只复制文件名，文件本体仍在项目附件中'), { id: 'pd-clipboard-file-boundary' });
  }
}

/** 编辑器/只读视图共用的错误提示 */
export function clipboardErrorText(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : '';
  if (!message) return tr('复制失败');
  return tr('复制失败：{reason}', { reason: message });
}
