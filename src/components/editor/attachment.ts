import { Node, mergeAttributes } from '@tiptap/core';

/**
 * 附件标签节点（粘贴的截图 / 文件）。
 *
 * 渲染为真实链接 `<a data-attachment href="/api/files/:id/raw">存储文件名</a>`：
 *   · inline atom：嵌在文字里也能读通，复制出来的纯文本仍是文件名；
 *   · 标签只显示「存储文件名+后缀」，样式与交互由 [data-attachment] 与
 *     useAttachmentPreview 统一负责（图片 hover 缩略图 / 点击原图，文件 hover 信息且无点击）；
 *   · 正文只存 prompt_files 元数据，文件本体在项目专属文件夹里。
 *
 * 兼容历史 `<span data-attachment>`：解析时按 mime 补出 kind 与链接。
 */
const IMAGE_MIME = /^image\/(png|jpeg|webp|gif|bmp|avif)$/i;

function readKind(element: HTMLElement, mime: string): 'image' | 'file' {
  const declared = element.getAttribute('data-kind');
  if (declared === 'image' || declared === 'file') return declared;
  return IMAGE_MIME.test(mime) ? 'image' : 'file';
}

export const Attachment = Node.create({
  name: 'attachment',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    const hidden = { default: '', rendered: false };
    return {
      /** prompt_files.id */
      file: { default: 0, rendered: false },
      /** 落盘后的存储文件名（含后缀），也是标签文本 */
      name: hidden,
      size: { default: 0, rendered: false },
      mime: hidden,
      kind: { default: 'file', rendered: false },
      /** 文件链接：/api/files/{id}/raw */
      url: hidden,
      /** 相对数据目录的存储路径：projects/12/files/xxx.png */
      path: hidden,
      /** 业务编号：PF-000001 */
      code: hidden,
    };
  },

  parseHTML() {
    return [
      {
        tag: 'a[data-attachment]',
        getAttrs: (element) => parseAttachment(element as HTMLElement),
      },
      {
        tag: 'span[data-attachment]',
        getAttrs: (element) => parseAttachment(element as HTMLElement),
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    const name = String(node.attrs.name || '附件');
    const file = Number(node.attrs.file ?? 0) || 0;
    const url = String(node.attrs.url || (file > 0 ? `/api/files/${file}/raw` : ''));
    const kind = node.attrs.kind === 'image' ? 'image' : 'file';
    return [
      'a',
      mergeAttributes(HTMLAttributes, {
        'data-attachment': '',
        'data-file': String(file),
        'data-name': name,
        'data-size': String(Number(node.attrs.size ?? 0) || 0),
        'data-mime': String(node.attrs.mime ?? ''),
        'data-kind': kind,
        'data-url': url,
        'data-path': String(node.attrs.path ?? ''),
        'data-code': String(node.attrs.code ?? ''),
        href: url,
      }),
      name,
    ];
  },
});

function parseAttachment(el: HTMLElement): Record<string, unknown> {
  const file = Number(el.getAttribute('data-file') ?? 0) || 0;
  const mime = el.getAttribute('data-mime') ?? '';
  const name = el.getAttribute('data-name') || (el.textContent || '').trim() || '附件';
  const url = el.getAttribute('data-url') || el.getAttribute('href') || (file > 0 ? `/api/files/${file}/raw` : '');
  return {
    file,
    name,
    size: Number(el.getAttribute('data-size') ?? 0) || 0,
    mime,
    kind: readKind(el, mime),
    url,
    path: el.getAttribute('data-path') ?? '',
    code: el.getAttribute('data-code') ?? '',
  };
}
