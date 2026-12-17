import { Node, mergeAttributes } from '@tiptap/core';
import { formatBytes } from '@/cloud/attachments';

/**
 * 附件节点（PDF / zip / svg / 设计稿…）。
 *
 * 用 inline atom 而不是 block：
 *   · 粘在文字里也能读通（"参考 `资产包.zip`"），复制出来的纯文本仍是文件名；
 *   · 序列化到 HTML 就是 `<span data-attachment …>`，与历史纯文本互转不会破坏段落结构。
 *
 * 正文里只存 `prompt_files.id` 与元信息，文件本体在附件表里 —— 这样列表查询不会被附件拖慢。
 */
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
      /** prompt_files.id：正文只存这个 id，文件本体在单独的附件表里 */
      file: { default: 0, rendered: false },
      name: hidden,
      size: { default: 0, rendered: false },
      mime: { default: '', rendered: false },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-attachment]',
        getAttrs: (element) => {
          const el = element as HTMLElement;
          return {
            file: Number(el.getAttribute('data-file') ?? 0) || 0,
            name: el.getAttribute('data-name') ?? '',
            size: Number(el.getAttribute('data-size') ?? 0) || 0,
            mime: el.getAttribute('data-mime') ?? '',
          };
        },
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    const name = String(node.attrs.name ?? '附件');
    const size = Number(node.attrs.size ?? 0);
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-attachment': '',
        'data-file': String(node.attrs.file ?? 0),
        'data-name': name,
        'data-size': String(size),
        'data-mime': String(node.attrs.mime ?? ''),
        title: `${name} · ${formatBytes(size)}（点击下载）`,
      }),
      `${name} · ${formatBytes(size)}`,
    ];
  },
});
