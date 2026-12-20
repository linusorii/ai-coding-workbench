import {
  forwardRef,
  useImperativeHandle,
  useReducer,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type ReactNode,
} from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import { DOMSerializer } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import Image from '@tiptap/extension-image';
import { TableKit } from '@tiptap/extension-table';
import { Attachment } from './attachment';
import { TableMenu } from './TableMenu';
import { useAttachmentPreview } from './useAttachmentPreview';
import { toast } from 'sonner';
import {
  Bold,
  Code2,
  Eraser,
  Italic,
  List,
  ListOrdered,
  Quote,
  Redo2,
  Strikethrough,
  Undo2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import {
  dataUrlToBlob,
  fallbackPastedName,
  inlineImageName,
  uploadAttachment,
  type AttachmentMeta,
} from '@/cloud/attachments';
import {
  dispatchSnapshotToClipboard,
  snapshotFromHtml,
  type RichSelectionSnapshot,
} from '@/lib/clipboard';
import { cn } from '@/lib/utils';
import { tr } from '@/lib/i18n';

/**
 * 提示词富文本编辑器（Tiptap + shadcn 按钮）。
 *
 * 只做提示词真正需要的格式：加粗 / 斜体 / 删除线 / 行内代码 / 列表 / 引用 / 表格 / 撤销，
 * 外加粘贴或拖入的截图与文件：统一上传到项目专属文件夹后，正文里只插入一个
 * 附件标签（文件名+后缀的链接），hover / 点击预览由 useAttachmentPreview 统一负责。
 * 不引入颜色——提示词会被复制进各种 AI 工具，格式越简单越不容易变形。
 * 表格用于承载对照类内容（方案对比、参数表）：结构化粘贴保留为表格节点，
 * 工具栏提供插入与增删行列 / 合并拆分 / 表头切换 / 删除表格。
 *
 * `initialHtml` 只在挂载时读取；切换编辑对象由调用方用 `key` 强制重挂载，
 * 从而避免"受控编辑器把光标顶回开头"这类问题。
 */
export interface RichTextEditorHandle {
  /** 读取编辑器此刻的 HTML —— 提交时以它为准，避免读到上一帧的受控 state。 */
  getHTML: () => string;
}

interface RichTextEditorProps {
  /**
   * 附件挂在哪条提示词下（由服务端推导所属项目）。
   * 记事本等没有宿主提示词的场景不传，改传 projectId（null = 全局记事本）。
   */
  promptId?: number;
  /** 记事本 id：决定附件归属（删除记事本时联动清理），并据此推导项目 */
  notebookId?: number;
  /** 项目 id：决定附件落盘到哪个项目文件夹（null = 全局记事本） */
  projectId?: number | null;
  initialHtml: string;
  placeholder?: string;
  onChange: (html: string) => void;
  minHeight?: number;
  /** 可视区上限：窗口矮时让编辑区内部滚动，而不是把弹窗顶出屏幕 */
  maxHeight?: number;
  /**
   * 填充模式：编辑器铺满父容器（父级须是确定高度的 flex 容器）。
   * 用于可拖动调整大小的记事本弹窗——弹窗被拉高时编辑区跟着铺满，而不是停在固定上限。
   */
  fill?: boolean;
  onSubmit?: () => void;
  /** 文件上传中=true：调用方据此拦住保存，避免文件还没落盘就提交 */
  onBusyChange?: (busy: boolean) => void;
}

/**
 * 从剪贴板/拖拽事件里取出所有文件（截图在浏览器里同样以 image/png 文件出现；
 * 右键菜单粘贴与快捷键共用同一个 paste 事件）。
 */
function filesFrom(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files: File[] = [];
  if (data.items?.length) {
    for (const item of Array.from(data.items)) {
      if (item.kind !== 'file') continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (!files.length) {
    for (const file of Array.from(data.files ?? [])) {
      if (file) files.push(file);
    }
  }
  return files;
}

/** 剪贴板 HTML 里是否含内联 base64 图片（本应用复制出的图片、或其它网页的内联图） */
function hasInlineImages(html: string): boolean {
  return /<img\b[^>]*\bsrc\s*=\s*["']?data:image\//i.test(html);
}

/** 剪贴板 HTML 里是否含表格（网页 / Word / Excel / 本应用复制出的内容） */
function hasHtmlTable(html: string): boolean {
  return /<table[\s>]/i.test(html);
}

/** 附件节点属性：正文只存引用，元数据全部来自 prompt_files */
function attachmentAttrs(meta: AttachmentMeta): Record<string, unknown> {
  return {
    file: meta.id,
    name: meta.name,
    size: meta.size,
    mime: meta.mime,
    kind: meta.kind,
    url: meta.url,
    path: meta.storage_path,
    code: meta.code,
  };
}

/** 与 Attachment.renderHTML 同构的标签 DOM（插入正文时由 schema 解析回附件节点） */
function attachmentAnchor(meta: AttachmentMeta): HTMLAnchorElement {
  const anchor = document.createElement('a');
  anchor.setAttribute('data-attachment', '');
  anchor.setAttribute('data-file', String(meta.id));
  anchor.setAttribute('data-name', meta.name);
  anchor.setAttribute('data-size', String(meta.size));
  anchor.setAttribute('data-mime', meta.mime);
  anchor.setAttribute('data-kind', meta.kind);
  anchor.setAttribute('data-url', meta.url);
  anchor.setAttribute('data-path', meta.storage_path);
  anchor.setAttribute('data-code', meta.code);
  anchor.setAttribute('href', meta.url);
  anchor.textContent = meta.name;
  return anchor;
}

/**
 * 编辑器选区 → 快照 HTML。
 * ProseMirror 的 `state.selection` 是编辑器选区的唯一真源：节点选区（选中的附件原子）
 * 在 DOM 里可能折叠且没有纯文本，靠 `window.getSelection()` 会取不到内容。
 */
function snapshotEditorSelection(view: EditorView): RichSelectionSnapshot | null {
  if (view.state.selection.empty) return null;
  const holder = document.createElement('div');
  holder.appendChild(
    DOMSerializer.fromSchema(view.state.schema).serializeFragment(view.state.selection.content().content),
  );
  return snapshotFromHtml(holder.innerHTML);
}

export const RichTextEditor = forwardRef<RichTextEditorHandle, RichTextEditorProps>(function RichTextEditor(
  { promptId, notebookId, projectId, initialHtml, placeholder, onChange, minHeight = 240, maxHeight, fill = false, onSubmit, onBusyChange },
  ref,
) {
  const [, force] = useReducer((value: number) => value + 1, 0);
  const [uploading, setUploading] = useState(0);
  const { containerProps, overlay } = useAttachmentPreview();

  /** 配置只创建一次，回调必须走 ref，否则会拿到首次渲染的旧闭包 */
  const busyRef = useRef(onBusyChange);
  busyRef.current = onBusyChange;
  const scopeRef = useRef({ promptId, notebookId, projectId });
  scopeRef.current = { promptId, notebookId, projectId };

  const editor = useEditor({
    extensions: [
      // 提示词不需要通用链接；附件标签用 <a data-attachment> 作为节点，必须关掉 StarterKit
      // 自带的 Link mark（priority 1000 会抢先把标签解析成普通链接、丢掉附件元数据）
      StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: false }),
      Placeholder.configure({ placeholder: placeholder ?? '' }),
      Image.configure({ allowBase64: true, inline: false }),
      // 表格：不启用列宽拖拽手柄，列宽由内容自适应（存库只保留表格结构与合并属性）
      TableKit.configure({ table: { resizable: false } }),
      Attachment,
    ],
    content: initialHtml,
    autofocus: 'end',
    editorProps: {
      attributes: {
        class: 'rt-content',
        'aria-label': tr('富文本编辑区'),
        style: `min-height: ${minHeight}px`,
      },
      /**
       * 粘贴：四种来源按「信息完整度」排序，先完整后部分。
       *
       * 1. 剪贴板 HTML 含内联 base64 图片（本应用复制出的内容、或其它网页的内联图）：
       *    先物化为附件再插入。这类剪贴板往往同时带一张位图 Files（系统位图通道），
       *    若先走 Files 会只剩一张图、丢掉文字与其余图片——所以 HTML 优先。
       * 2. 剪贴板 HTML 含表格（网页 / Word / Excel / 本应用复制的表格）：交回 Tiptap 默认
       *    解析为表格节点。Excel / Word 的剪贴板常同时带一张位图预览（Files），
       *    若先走 Files 会把整张表换成一张图片——所以表格也优先于 Files。
       * 3. 纯文件（系统截图 / 资源管理器复制的文件）：上传为附件。
       * 4. 其余交回 Tiptap 默认解析。
       */
      handlePaste: (_view, event) => {
        const html = event.clipboardData?.getData('text/html') ?? '';
        if (hasInlineImages(html)) {
          event.preventDefault();
          void insertInlineImages(html);
          return true;
        }
        if (hasHtmlTable(html)) return false;
        const files = filesFrom(event.clipboardData);
        if (files.length) {
          event.preventDefault();
          void insertFiles(files);
          return true;
        }
        return false;
      },
      /**
       * 复制/剪切 = 自包含的完整剪贴板（详见 `@/lib/clipboard` 顶部说明）。
       * 我们在事件里同步完成快照与写入（无附件时纯同步；含附件时先写名称基线再原子覆盖），
       * 并返回 true 接管默认处理，避免 ProseMirror 再写一份带 `/api/files/` 死链的旧内容。
       * 剪切在快照之后自行删除选区（保留可撤销历史）。
       */
      handleDOMEvents: {
        copy: (view, event) => copySelection(view, event, false),
        cut: (view, event) => copySelection(view, event, true),
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false;
        const files = filesFrom(event.dataTransfer);
        if (!files.length) return false;
        event.preventDefault();
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        void insertFiles(files, at);
        return true;
      },
    },
    onUpdate: ({ editor: instance }) => onChange(instance.getHTML()),
    onTransaction: () => force(),
  });

  const editorRef = useRef(editor);
  editorRef.current = editor;

  useImperativeHandle(ref, () => ({ getHTML: () => editorRef.current?.getHTML() ?? '' }), []);

  /**
   * 顺序插入：每个文件原始字节上传到项目文件夹 → 正文插入 `<a data-attachment>` 标签。
   * 位置逐项后移，避免多个文件叠在同一处；上传失败只报错，不插入坏节点。
   */
  async function insertFiles(files: File[], at?: number): Promise<void> {
    const instance = editorRef.current;
    if (!instance) return;
    const { promptId: scopePromptId, notebookId: scopeNotebookId, projectId: scopeProjectId } = scopeRef.current;
    setUploading((value) => value + files.length);
    busyRef.current?.(true);

    let cursor = at ?? instance.state.selection.from;
    for (const file of files) {
      try {
        const meta = await uploadAttachment(
          file,
          { promptId: scopePromptId, notebookId: scopeNotebookId, projectId: scopeProjectId },
          fallbackPastedName(file),
        );
        if (instance.isDestroyed) return;
        instance
          .chain()
          .focus()
          .insertContentAt(cursor, [
            { type: 'attachment', attrs: attachmentAttrs(meta) },
            { type: 'text', text: ' ' },
          ])
          .run();
        cursor = instance.state.selection.to;
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : tr('文件保存失败'));
      } finally {
        setUploading((value) => {
          const next = value - 1;
          if (next <= 0) busyRef.current?.(false);
          return Math.max(0, next);
        });
      }
    }
  }

  /**
   * 剪贴板 HTML 里的内联 base64 图片 → 附件。
   *
   * 复制出口把图片物化成 data URL；粘回本应用时必须反向物化，否则默认解析会把 base64
   * 写进正文（db.json 膨胀，且绕过附件落盘）。上传失败只移除该图并报错，不把 base64 留在正文。
   */
  async function insertInlineImages(html: string): Promise<void> {
    const instance = editorRef.current;
    if (!instance || instance.isDestroyed) return;
    const holder = document.createElement('div');
    holder.innerHTML = html;
    const inline = Array.from(holder.querySelectorAll<HTMLImageElement>('img[src]')).filter((image) =>
      (image.getAttribute('src') ?? '').startsWith('data:image/'),
    );
    if (!inline.length) return;

    const { promptId: scopePromptId, notebookId: scopeNotebookId, projectId: scopeProjectId } = scopeRef.current;
    const at = instance.state.selection.from;
    setUploading((value) => value + inline.length);
    busyRef.current?.(true);
    try {
      for (const image of inline) {
        try {
          const blob = dataUrlToBlob(image.getAttribute('src') ?? '');
          const file = new File([blob], inlineImageName(blob), { type: blob.type || 'image/png' });
          const meta = await uploadAttachment(file, {
            promptId: scopePromptId,
            notebookId: scopeNotebookId,
            projectId: scopeProjectId,
          });
          if (instance.isDestroyed) return;
          image.replaceWith(attachmentAnchor(meta));
        } catch (cause) {
          image.remove();
          toast.error(cause instanceof Error ? cause.message : tr('图片保存失败'));
        }
      }
      if (instance.isDestroyed) return;
      instance.chain().focus().insertContentAt(at, holder.innerHTML).run();
    } finally {
      setUploading((value) => {
        const next = value - inline.length;
        if (next <= 0) busyRef.current?.(false);
        return Math.max(0, next);
      });
    }
  }

  /**
   * 复制/剪切共用：同步快照（必须早于剪切的删除）→ 写入剪贴板。
   * 返回 true 表示已接管（阻止默认行为）；空选区返回 false 交回默认处理。
   */
  function copySelection(view: EditorView, event: ClipboardEvent, cut: boolean): boolean {
    const snapshot = snapshotEditorSelection(view);
    if (!snapshot) return false;
    const mode = dispatchSnapshotToClipboard(snapshot, event.clipboardData);
    if (mode === 'none') return false;
    event.preventDefault();
    if (cut) {
      view.dispatch(view.state.tr.deleteSelection().scrollIntoView().setMeta('uiEvent', 'cut'));
    }
    return true;
  }

  /**
   * 外层兜底：某些环境右键粘贴不会进入 ProseMirror 的 handlePaste，
   * 但同一 paste 事件仍会冒泡到这里；defaultPrevented 时说明上面已处理，不重复插入。
   */
  const onWrapperPaste = (event: ReactClipboardEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented) return;
    if (hasHtmlTable(event.clipboardData?.getData('text/html') ?? '')) return;
    const files = filesFrom(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    void insertFiles(files);
  };

  if (!editor) {
    return <div className="h-[240px] animate-pulse rounded-md border border-line bg-surface-2" />;
  }

  const tool = (
    label: string,
    active: boolean,
    disabled: boolean,
    action: () => void,
    icon: ReactNode,
  ) => (
    <Button
      key={label}
      type="button"
      variant={active ? 'secondary' : 'ghost'}
      size="sm"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={action}
      className={cn('h-7 w-7 shrink-0 p-0', active && 'bg-selected text-brand hover:bg-selected')}
    >
      {icon}
    </Button>
  );

  return (
    <div
      className={cn(
        'overflow-hidden rounded-md border border-line-strong bg-surface transition-colors focus-within:border-brand',
        fill && 'flex min-h-0 flex-1 flex-col',
      )}
      {...containerProps}
      onPaste={onWrapperPaste}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-line-soft bg-panel px-1.5 py-1">
        {tool(tr('加粗'), editor.isActive('bold'), false, () => editor.chain().focus().toggleBold().run(), <Bold size={14} />)}
        {tool(tr('斜体'), editor.isActive('italic'), false, () => editor.chain().focus().toggleItalic().run(), <Italic size={14} />)}
        {tool(
          tr('删除线'),
          editor.isActive('strike'),
          false,
          () => editor.chain().focus().toggleStrike().run(),
          <Strikethrough size={14} />,
        )}
        {tool(
          tr('行内代码'),
          editor.isActive('code'),
          false,
          () => editor.chain().focus().toggleCode().run(),
          <Code2 size={14} />,
        )}
        <Separator orientation="vertical" className="mx-1 h-4" />
        {tool(
          tr('无序列表'),
          editor.isActive('bulletList'),
          false,
          () => editor.chain().focus().toggleBulletList().run(),
          <List size={14} />,
        )}
        {tool(
          tr('有序列表'),
          editor.isActive('orderedList'),
          false,
          () => editor.chain().focus().toggleOrderedList().run(),
          <ListOrdered size={14} />,
        )}
        {tool(
          tr('引用'),
          editor.isActive('blockquote'),
          false,
          () => editor.chain().focus().toggleBlockquote().run(),
          <Quote size={14} />,
        )}
        <TableMenu editor={editor} />
        <Separator orientation="vertical" className="mx-1 h-4" />
        {tool(
          tr('清除格式'),
          false,
          false,
          () => editor.chain().focus().unsetAllMarks().clearNodes().run(),
          <Eraser size={14} />,
        )}
        {uploading > 0 ? (
          <span className="ml-2 text-[11px] text-ink-3">{tr('正在处理文件…')}</span>
        ) : null}
        <span className="ml-auto flex items-center gap-0.5">
          {tool(tr('撤销'), false, !editor.can().chain().focus().undo().run(), () => editor.chain().focus().undo().run(), <Undo2 size={14} />)}
          {tool(tr('重做'), false, !editor.can().chain().focus().redo().run(), () => editor.chain().focus().redo().run(), <Redo2 size={14} />)}
        </span>
      </div>

      <div
        className={cn('overflow-y-auto px-3 py-2.5', fill && 'min-h-0 flex-1')}
        style={!fill && maxHeight ? { maxHeight } : undefined}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            onSubmit?.();
          }
        }}
      >
        <EditorContent editor={editor} />
      </div>

      {overlay}
    </div>
  );
});
