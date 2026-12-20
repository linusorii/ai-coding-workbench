import { useState } from 'react';
import type { Editor } from '@tiptap/react';
import { ChevronDown, Table2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { tr } from '@/lib/i18n';

/** 插入网格的最大范围（行 × 列）：8 列横向铺满整个菜单宽度，不再在右侧留空 */
const MAX_ROWS = 5;
const MAX_COLS = 8;
/** 自定义行列数上限（行 / 列） */
const CUSTOM_MAX_ROWS = 50;
const CUSTOM_MAX_COLS = 20;

type TableCommand =
  | 'addRowBefore'
  | 'addRowAfter'
  | 'deleteRow'
  | 'addColumnBefore'
  | 'addColumnAfter'
  | 'deleteColumn'
  | 'mergeCells'
  | 'splitCell'
  | 'toggleHeaderRow'
  | 'deleteTable';

const ROW_COMMANDS: Array<{ id: TableCommand; label: string }> = [
  { id: 'addRowBefore', label: '上方插入行' },
  { id: 'addRowAfter', label: '下方插入行' },
  { id: 'deleteRow', label: '删除行' },
];
const COLUMN_COMMANDS: Array<{ id: TableCommand; label: string }> = [
  { id: 'addColumnBefore', label: '左侧插入列' },
  { id: 'addColumnAfter', label: '右侧插入列' },
  { id: 'deleteColumn', label: '删除列' },
];
const CELL_COMMANDS: Array<{ id: TableCommand; label: string }> = [
  { id: 'mergeCells', label: '合并单元格' },
  { id: 'splitCell', label: '拆分单元格' },
];

/**
 * 工具栏「表格」菜单：
 *   · 上半部分为 5×6 网格，悬停选行列数后点击插入（首行为表头）；
 *   · 下半部分为表格内操作（增删行列、合并拆分、切换表头行、删除表格），
 *     光标不在表格内时全部禁用并给出提示。
 * 所有操作都走 Tiptap Table 命令，状态从编辑器实时读取（父组件 onTransaction 会重渲染）。
 */
export function TableMenu({ editor }: { editor: Editor }) {
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState<{ rows: number; cols: number } | null>(null);
  const [customRows, setCustomRows] = useState('3');
  const [customCols, setCustomCols] = useState('3');
  const customRowValue = Number(customRows);
  const customColValue = Number(customCols);
  const customValid =
    Number.isInteger(customRowValue) &&
    customRowValue >= 1 &&
    customRowValue <= CUSTOM_MAX_ROWS &&
    Number.isInteger(customColValue) &&
    customColValue >= 1 &&
    customColValue <= CUSTOM_MAX_COLS;

  const inTable = editor.isActive('table');
  const enabled: Record<TableCommand, boolean> = {
    addRowBefore: inTable && editor.can().addRowBefore(),
    addRowAfter: inTable && editor.can().addRowAfter(),
    deleteRow: inTable && editor.can().deleteRow(),
    addColumnBefore: inTable && editor.can().addColumnBefore(),
    addColumnAfter: inTable && editor.can().addColumnAfter(),
    deleteColumn: inTable && editor.can().deleteColumn(),
    mergeCells: inTable && editor.can().mergeCells(),
    splitCell: inTable && editor.can().splitCell(),
    toggleHeaderRow: inTable && editor.can().toggleHeaderRow(),
    deleteTable: inTable && editor.can().deleteTable(),
  };

  const insertTable = (rows: number, cols: number): void => {
    editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run();
    setOpen(false);
    setHover(null);
  };

  const runCommand = (command: TableCommand): void => {
    const run = (): boolean => {
      switch (command) {
        case 'addRowBefore':
          return editor.chain().focus().addRowBefore().run();
        case 'addRowAfter':
          return editor.chain().focus().addRowAfter().run();
        case 'deleteRow':
          return editor.chain().focus().deleteRow().run();
        case 'addColumnBefore':
          return editor.chain().focus().addColumnBefore().run();
        case 'addColumnAfter':
          return editor.chain().focus().addColumnAfter().run();
        case 'deleteColumn':
          return editor.chain().focus().deleteColumn().run();
        case 'mergeCells':
          return editor.chain().focus().mergeCells().run();
        case 'splitCell':
          return editor.chain().focus().splitCell().run();
        case 'toggleHeaderRow':
          return editor.chain().focus().toggleHeaderRow().run();
        case 'deleteTable':
          return editor.chain().focus().deleteTable().run();
      }
    };
    run();
    setOpen(false);
    setHover(null);
  };

  const itemClass = (enabledState: boolean, danger = false): string =>
    cn(
      'flex h-7 w-full items-center rounded-md px-2 text-left text-[12px] leading-4 transition-colors',
      danger ? 'text-danger hover:bg-danger-soft' : 'text-ink-1 hover:bg-hover',
      !enabledState && 'cursor-not-allowed opacity-40 hover:bg-transparent',
    );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setHover(null);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          data-table-menu-trigger=""
          variant={inTable ? 'secondary' : 'ghost'}
          size="sm"
          title={tr('表格')}
          aria-label={tr('表格')}
          aria-pressed={inTable}
          className={cn(
            'h-7 shrink-0 gap-0.5 px-1.5',
            inTable && 'bg-selected text-brand hover:bg-selected',
          )}
        >
          <Table2 size={14} />
          <ChevronDown size={10} className="opacity-70" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        aria-label={tr('表格操作')}
        data-table-popover=""
        className="w-[244px] p-2"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <div className="mb-1.5 flex items-center justify-between px-1">
          <span className="text-[11px] font-medium text-ink-2">{tr('插入表格')}</span>
          <span className="text-[11px] text-ink-3" data-table-size-label="">
            {hover
              ? tr('{rows} 行 × {cols} 列', { rows: hover.rows, cols: hover.cols })
              : tr('选择行列数')}
          </span>
        </div>
        <div
          role="group"
          aria-label={tr('选择表格行列数')}
          data-table-grid=""
          className="grid grid-cols-8 gap-1 px-1"
          onMouseLeave={() => setHover(null)}
        >
          {Array.from({ length: MAX_ROWS }, (_, rowIndex) =>
            Array.from({ length: MAX_COLS }, (_, colIndex) => {
              const rows = rowIndex + 1;
              const cols = colIndex + 1;
              const active = Boolean(hover && rows <= hover.rows && cols <= hover.cols);
              return (
                <button
                  key={`${rows}-${cols}`}
                  type="button"
                  data-table-cell={`${rows}-${cols}`}
                  aria-label={tr('插入 {rows} 行 {cols} 列表格', { rows, cols })}
                  className={cn(
                    'aspect-square w-full rounded-[3px] border bg-surface-2 p-0 outline-none transition-colors focus:outline-none focus-visible:outline-none focus-visible:ring-0',
                    active ? 'border-brand' : 'border-line-strong hover:border-brand',
                  )}
                  onMouseEnter={() => setHover({ rows, cols })}
                  onFocus={() => setHover({ rows, cols })}
                  onClick={() => insertTable(rows, cols)}
                />
              );
            }),
          )}
        </div>

        <div className="mt-2 border-t border-line-soft px-1 pt-2" data-table-custom="">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[11px] font-medium text-ink-2">{tr('自定义行列数')}</span>
            <span className="text-[10.5px] text-ink-3">{tr('1–50 行 · 1–20 列')}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <input
              type="number"
              min={1}
              max={CUSTOM_MAX_ROWS}
              inputMode="numeric"
              value={customRows}
              data-table-custom-rows=""
              aria-label={tr('行数')}
              onChange={(event) => setCustomRows(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && customValid) {
                  event.preventDefault();
                  insertTable(customRowValue, customColValue);
                }
              }}
              className="h-7 w-[52px] rounded-md border border-line-strong bg-surface-2 px-1.5 text-center text-[12px] text-ink-1 outline-none transition-colors focus:border-brand"
            />
            <span className="shrink-0 text-[11px] text-ink-3">{tr('行')}</span>
            <input
              type="number"
              min={1}
              max={CUSTOM_MAX_COLS}
              inputMode="numeric"
              value={customCols}
              data-table-custom-cols=""
              aria-label={tr('列数')}
              onChange={(event) => setCustomCols(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && customValid) {
                  event.preventDefault();
                  insertTable(customRowValue, customColValue);
                }
              }}
              className="h-7 w-[52px] rounded-md border border-line-strong bg-surface-2 px-1.5 text-center text-[12px] text-ink-1 outline-none transition-colors focus:border-brand"
            />
            <span className="shrink-0 text-[11px] text-ink-3">{tr('列')}</span>
            <Button
              type="button"
              size="sm"
              data-table-custom-insert=""
              disabled={!customValid}
              onClick={() => {
                if (!customValid) return;
                insertTable(customRowValue, customColValue);
              }}
              className="ml-auto h-7 px-3 text-[12px]"
            >
              {tr('插入')}
            </Button>
          </div>
        </div>

        <div className="my-2 h-px bg-line-soft" />

        {!inTable ? (
          <p className="mb-1 px-1 text-[11px] leading-4 text-ink-3">
            {tr('将光标置于表格内可增删行列与单元格')}
          </p>
        ) : null}

        <div className="grid grid-cols-2 gap-x-1">
          {[...ROW_COMMANDS, ...COLUMN_COMMANDS].map((command) => (
            <button
              key={command.id}
              type="button"
              data-table-action={command.id}
              disabled={!enabled[command.id]}
              className={itemClass(enabled[command.id])}
              onClick={() => runCommand(command.id)}
            >
              {tr(command.label)}
            </button>
          ))}
        </div>

        <div className="my-1.5 h-px bg-line-soft" />

        <div className="grid grid-cols-2 gap-x-1">
          {CELL_COMMANDS.map((command) => (
            <button
              key={command.id}
              type="button"
              data-table-action={command.id}
              disabled={!enabled[command.id]}
              className={itemClass(enabled[command.id])}
              onClick={() => runCommand(command.id)}
            >
              {tr(command.label)}
            </button>
          ))}
        </div>

        <button
          type="button"
          data-table-action="toggleHeaderRow"
          disabled={!enabled.toggleHeaderRow}
          className={cn(itemClass(enabled.toggleHeaderRow), 'px-2')}
          onClick={() => runCommand('toggleHeaderRow')}
        >
          {tr('切换表头行')}
        </button>

        <div className="my-1.5 h-px bg-line-soft" />

        <button
          type="button"
          data-table-action="deleteTable"
          disabled={!enabled.deleteTable}
          className={itemClass(enabled.deleteTable, true)}
          onClick={() => runCommand('deleteTable')}
        >
          {tr('删除表格')}
        </button>
      </PopoverContent>
    </Popover>
  );
}
