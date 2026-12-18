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
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import Image from '@tiptap/extension-image';
import { Attachment } from './attachment';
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
import { fileExtension, uploadAttachment } from '@/cloud/attachments';
import { cn } from '@/lib/utils';
import { tr } from '@/lib/i18n';

/**
 * 提示词富文本编辑器（Tiptap + shadcn 按钮）。
 *
 * 只做提示词真正需要的格式：加粗 / 斜体 / 删除线 / 行内代码 / 列表 / 引用 / 撤销，
 * 外加粘贴或拖入的截图与文件：统一上传到项目专属文件夹后，正文里只插入一个
 * 附件标签（文件名+后缀的链接），hover / 点击预览由 useAttachmentPreview 统一负责。
 * 不引入标题层级、颜色——提示词会被复制进各种 AI 工具，格式越简单越不容易变形。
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

const MIME_EXTENSION: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'application/pdf': 'pdf',
};
/** 剪贴板截图常见无意义名（image.png / blob）→ 换成带时间戳的可读存储名 */
const GENERIC_CLIPBOARD_NAME = /^(image|blob|untitled)(\.\w+)?$/i;

function fallbackPastedName(file: File): string | undefined {
  if (file.name && !GENERIC_CLIPBOARD_NAME.test(file.name)) return undefined;
  const mime = (file.type || '').toLowerCase();
  const ext = MIME_EXTENSION[mime] || fileExtension(file.name || '') || 'bin';
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${mime.startsWith('image/') ? '截图' : '粘贴文件'}-${stamp}.${ext}`;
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
       * 粘贴截图或文件（快捷键与右键粘贴都走 paste 事件）：拦下默认行为，
       * 上传到项目文件夹后按当前位置插入标签。纯文本粘贴返回 false，交回 Tiptap 默认处理。
       */
      handlePaste: (_view, event) => {
        const files = filesFrom(event.clipboardData);
        if (!files.length) return false;
        event.preventDefault();
        void insertFiles(files);
        return true;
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
            {
              type: 'attachment',
              attrs: {
                file: meta.id,
                name: meta.name,
                size: meta.size,
                mime: meta.mime,
                kind: meta.kind,
                url: meta.url,
                path: meta.storage_path,
                code: meta.code,
              },
            },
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
   * 外层兜底：某些环境右键粘贴不会进入 ProseMirror 的 handlePaste，
   * 但同一 paste 事件仍会冒泡到这里；defaultPrevented 时说明上面已处理，不重复插入。
   */
  const onWrapperPaste = (event: ReactClipboardEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented) return;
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
