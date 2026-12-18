import {
  forwardRef,
  useImperativeHandle,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import Image from '@tiptap/extension-image';
import { Attachment } from './attachment';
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
import { prepareImage } from '@/lib/image';
import { downloadAttachment, isAttachmentAllowed, uploadAttachment } from '@/cloud/attachments';
import { cn } from '@/lib/utils';
import { tr } from '@/lib/i18n';

/**
 * 提示词富文本编辑器（Tiptap + shadcn 按钮）。
 *
 * 只做提示词真正需要的格式：加粗 / 斜体 / 删除线 / 行内代码 / 列表 / 引用 / 撤销，
 * 外加粘贴或拖入的截图（压缩成 data URL 内联进内容）。
 * 不引入标题层级、颜色、链接——提示词会被复制进各种 AI 工具，格式越简单越不容易变形。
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
   * 附件挂在哪条提示词下（prompt_files.prompt_id）。
   * 记事本等没有宿主提示词的场景可不传：图片仍可内联，其它文件会明确提示不支持。
   */
  promptId?: number;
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
  /** 图片处理中=true：调用方据此拦住保存，避免图片还没插入就提交 */
  onBusyChange?: (busy: boolean) => void;
}

/**
 * 从剪贴板/拖拽事件里取出所有文件。
 *
 * 图片走内联压缩，其它类型走对象存储 —— 分流在 insertFiles 里做，
 * 这里不过滤，否则 zip/pdf 会在入口就被丢掉（正是之前的缺陷）。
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

/** 可内联的图片类型；svg 不在其中（作为附件下载，避免内联脚本） */
const INLINE_IMAGE = /^image\/(png|jpeg|webp|gif|bmp|avif)$/i;

export const RichTextEditor = forwardRef<RichTextEditorHandle, RichTextEditorProps>(function RichTextEditor(
  { promptId, initialHtml, placeholder, onChange, minHeight = 240, maxHeight, fill = false, onSubmit, onBusyChange },
  ref,
) {
  const [, force] = useReducer((value: number) => value + 1, 0);
  const [uploading, setUploading] = useState(0);

  /** 配置只创建一次，回调必须走 ref，否则会拿到首次渲染的旧闭包 */
  const busyRef = useRef(onBusyChange);
  busyRef.current = onBusyChange;

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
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
       * 粘贴图片（含截图）：拦下默认行为，压缩后按当前位置插入。
       * 纯文本粘贴返回 false，交回 Tiptap 默认处理。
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
   * 顺序插入：图片压缩成 data URL，其它文件上传到对象存储后插入附件节点。
   * 位置逐项后移，避免多张全部叠在同一处。
   */
  async function insertFiles(files: File[], at?: number): Promise<void> {
    const instance = editorRef.current;
    if (!instance) return;
    setUploading((value) => value + files.length);
    busyRef.current?.(true);

    let cursor = at ?? instance.state.selection.from;
    for (const file of files) {
      try {
        if (INLINE_IMAGE.test(file.type)) {
          const prepared = await prepareImage(file);
          instance
            .chain()
            .focus()
            .insertContentAt(cursor, {
              type: 'image',
              attrs: {
                src: prepared.dataUrl,
                alt: file.name || tr('粘贴的图片'),
                title: `${prepared.width}×${prepared.height}`,
              },
            })
            .run();
        } else {
          if (promptId === undefined) {
            throw new Error(tr('这里不支持添加附件；请把文件放进提示词正文，图片仍可直接粘贴'));
          }
          if (!isAttachmentAllowed(file)) {
            throw new Error(`不支持 ${file.name} 这种文件，请换用 PDF / 文档 / 压缩包 / 图片`);
          }
          const meta = await uploadAttachment(file, promptId);
          instance
            .chain()
            .focus()
            .insertContentAt(cursor, [
              {
                type: 'attachment',
                attrs: { file: meta.id, name: meta.name, size: meta.size, mime: meta.mime },
              },
              { type: 'text', text: ' ' },
            ])
            .run();
        }
        cursor = instance.state.selection.to;
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : tr('文件插入失败'));
      } finally {
        setUploading((value) => {
          const next = value - 1;
          if (next <= 0) busyRef.current?.(false);
          return Math.max(0, next);
        });
      }
    }
  }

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
      onClick={(event) => {
        // 点附件节点直接下载：正文里只存路径，签名地址在这里现签
        const chip = (event.target as HTMLElement).closest('[data-attachment]');
        if (!chip) return;
        event.preventDefault();
        const id = Number(chip.getAttribute('data-file') ?? 0);
        const name = chip.getAttribute('data-name') ?? tr('附件');
        void downloadAttachment(id, name).catch((cause) => {
          toast.error(cause instanceof Error ? cause.message : tr('附件下载失败'));
        });
      }}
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
    </div>
  );
});
