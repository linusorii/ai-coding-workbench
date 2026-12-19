import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, HelpCircle, Loader2, X } from "lucide-react";
import { tr } from '@/lib/i18n';

/** 轻量 UI 套件：类名与业务系统组件（app/src/components/ui.jsx）保持一致 */

/**
 * 页头：标题 + 副标题在左，操作按钮在右。
 *
 * ★ 换行兜底（三端同款，与业务系统 app/src/components/ui.jsx 的 PageHead 一致）：
 *   容器 `flex-wrap` + 文本块 `min-w-[240px]` 缺一不可 —— 只有换行没有最小宽度时，
 *   文本块（min-width:auto）会被压到极窄仍不换行；只有最小宽度没有换行时，超出会横向溢出。
 *   文本块 `flex-1` 占满剩余宽度；extra 用 `ml-auto` 保证换行到下一行时仍然靠右。
 */
export function PageHead({ title, desc, extra }: { title: string; desc?: string; extra?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 mb-[2px]">
      <div className="min-w-[240px] flex-1 break-words">
        <div className="page-title">{title}</div>
        {desc ? <div className="page-desc">{desc}</div> : null}
      </div>
      {extra ? <div className="ml-auto flex flex-wrap items-center gap-2">{extra}</div> : null}
    </div>
  );
}

export function Modal({
  title,
  onClose,
  children,
  width = "560px",
  footer,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  width?: string;
  footer?: React.ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-50 overflow-auto bg-black/40 p-6" onClick={onClose}>
      <div className="flex min-h-full items-center justify-center">
        <div
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className="v-dialog-motion-flow bg-white rounded-xl shadow-xl w-full"
          style={{ maxWidth: width }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-200">
            <div className="font-semibold text-[15px]">{title}</div>
            <button className="p-1 rounded-lg text-ink-3 hover:bg-gray-100" onClick={onClose} title={tr('关闭')}>
              <X size={16} />
            </button>
          </div>
          <div className="modal-scroll p-5 max-h-[70vh] overflow-auto">{children}</div>
          {footer ? <div className="px-5 py-3.5 border-t border-gray-200 flex justify-end gap-2">{footer}</div> : null}
        </div>
      </div>
    </div>
  );
}

/** 二次确认弹层（敏感操作） */
export function ConfirmModal({
  title,
  message,
  danger,
  confirmText = tr("确认"),
  onConfirm,
  onClose,
  requireReason,
  reason,
  onReasonChange,
}: {
  title: string;
  /** 支持富文本片段（与企业门户的 ConfirmModal 保持同一签名） */
  message: React.ReactNode;
  danger?: boolean;
  confirmText?: string;
  onConfirm: () => void;
  onClose: () => void;
  requireReason?: boolean;
  reason?: string;
  onReasonChange?: (v: string) => void;
}) {
  const blocked = Boolean(requireReason) && !(reason ?? "").trim();
  return (
    <Modal
      title={title}
      onClose={onClose}
      width="460px"
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {tr('取消')}
          </button>
          <button
            className={`btn ${danger ? "btn-danger" : "btn-primary"}`}
            disabled={blocked}
            onClick={onConfirm}
          >
            {confirmText}
          </button>
        </>
      }
    >
      <div className="text-[13px] text-ink-2 leading-6">{message}</div>
      {requireReason ? (
        <label className="flabel mt-3">
          {tr('操作原因（必填）')}
          <input
            className="input"
            value={reason ?? ""}
            placeholder={tr('请说明本次操作的原因，将写入审计')}
            onChange={(e) => onReasonChange?.(e.target.value)}
          />
        </label>
      ) : null}
    </Modal>
  );
}

/** 状态徽标：与业务系统 badge/b-* 同款配色 */
export function StatusBadge({
  status,
  label,
  tone: toneKey,
}: {
  status: string;
  /** 显示文案覆盖（着色仍按 `status`）：如库层值「待开票」在界面上一律显示「开票中」 */
  label?: string;
  tone?: string;
}) {
  const tone = toneKey
    ? toneBadge(toneKey)
    : status === "正常" || status === "已支付" || status === "已订阅" || status === "在职" || status === "已开票"
      ? "b-green"
      : status === "待审核" || status === "试用中" || status === "待支付" || status === "待确认" || status === "待开票" || status === "即将到期"
        ? "b-amber"
        : status === "驳回" || status === "欠费停服" || status === "已逾期" || status === "未支付" || status === "冻结"
          ? "b-red"
          : "b-gray";
  return <span className={`badge ${tone}`}>{label ?? status}</span>;
}

/** 色调键 → badge 类：与 `ColorSelect` 的 `toneClass` 共用同一套色调词汇，保证只读/可编辑两种形态配色一致 */
function toneBadge(tone: string): string {
  switch (tone) {
    case "green":
      return "b-green";
    case "amber":
      return "b-amber";
    case "blue":
      return "b-blue";
    case "red":
      return "b-red";
    default:
      return "b-gray";
  }
}

export function Progress({ value, max }: { value: number; max: number | null }) {
  const pct = max && max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  const tone = pct >= 90 ? "bg-red-500" : pct >= 70 ? "bg-amber-500" : "bg-brand";
  return (
    <div className="progress">
      <div className={`h-full rounded-full ${tone}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-2.5">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-10 bg-gray-50 rounded-lg shimmer" />
      ))}
    </div>
  );
}

export function Loading({ text = "加载中…" }: { text?: string }) {
  return (
    <div className="flex items-center gap-2 text-ink-3 text-[13px] py-8 justify-center">
      <Loader2 size={15} className="animate-spin" />
      {text}
    </div>
  );
}

export function Empty({ text }: { text: string }) {
  return <div className="text-center text-ink-3 text-[13px] py-10">{text}</div>;
}

/**
 * 开关（滑块）。
 *
 * 三端（总后台 / 门户 / 业务系统）形态完全一致 —— 与「账号安全」区右侧的数值、
 * 按钮同排使用（标签在左、开关在右），原生 `<input type="checkbox">` 承载不了这种排版。
 * 用 `button` + `role="switch"` 同时获得键盘可达与读屏语义（`aria-label` 由调用方给）。
 */
export function Toggle({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  /** 无障碍名称（视觉标签在开关外部，读屏需要这个） */
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
        checked ? "bg-brand" : "bg-gray-300"
      }`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
          checked ? "translate-x-[18px]" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Toast（底部居中，与业务系统一致）
// ---------------------------------------------------------------------------

const ToastCtx = createContext<(msg: string) => void>(() => undefined);
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [msg, setMsg] = useState("");
  const push = useCallback((m: string) => {
    setMsg(m);
    window.setTimeout(() => setMsg(""), 2600);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div
        className={`fixed bottom-7 left-1/2 -translate-x-1/2 bg-gray-900 text-white px-5 py-2.5 rounded-xl text-[13px] transition-all z-[60] ${
          msg ? "opacity-100 translate-y-0" : "opacity-0 translate-y-5 pointer-events-none"
        }`}
      >
        {msg}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------------------------------------------------------------------------
// 锚定浮层（下拉菜单 / 更多菜单的公共基础设施）
// ---------------------------------------------------------------------------

/**
 * ★ 为什么浮层必须 `position: fixed`（而不是 `absolute` + 相对定位的父元素）：
 *
 *   列表页的表格外层是 `<div className="overflow-x-auto">`。按 CSS 规范，
 *   **`overflow-x: auto` 与 `overflow-y: visible` 不能共存** —— 后者会被计算成 `auto`，
 *   于是这个 div 成了**两个方向的滚动容器**，它会裁剪掉一切溢出的 `absolute` 后代。
 *   表现就是"下拉面板在表格下边缘被齐刷刷切掉"，同时容器右侧莫名其妙多出一条纵向滚动条
 *   （`absolute` 浮层虽不占布局，却会撑大滚动区域）。
 *
 *   曾试过的两种"看起来能行"的写法都不成立：
 *     · 给下拉加 `z-index: 9999` —— z-index 只在**同一个层叠上下文**内比较，
 *       裁剪发生在滚动容器的 overflow 裁剪层，与 z-index 无关；
 *     · 给容器加 `overflow-y: visible` —— 浏览器按规范忽略它（仍按 auto 计算）。
 *
 *   唯一稳妥的做法是让浮层**不参与祖先的溢出计算**：用视口坐标定位（fixed）。
 *   下方空间不足时向上翻转，避免贴底被视口切掉。
 */
interface PanelPos {
  left: number;
  /** 由 `up` 决定这是"顶边"还是"底边"（向上翻转时配 `translateY(-100%)`） */
  top: number;
  minWidth: number;
  maxWidth: number;
  /** 固定面板宽度：仅当调用方声明 `panelWidth` 时存在（「更多」菜单用固定宽，右对齐才算得准） */
  width?: number;
  /**
   * ★ 面板高度上限 = 「面板上限 ∩ 所选方向可用空间」（见 measure）。
   *   必须由测量结果携带：写死 280 会在矮屏/贴底的锚点上被视口直接切掉。
   */
  maxHeight: number;
  up: boolean;
}

/** 面板最大高度（与视口做交集，保证矮屏也能完整看到最后一项） */
const PANEL_MAX_H = 280;

function useAnchoredPanel<T extends HTMLElement = HTMLElement>(
  open: boolean,
  onClose: () => void,
  opts: { align?: "left" | "right"; panelWidth?: number } = {}
) {
  const anchorRef = useRef<T | null>(null);
  const [pos, setPos] = useState<PanelPos | null>(null);
  const { align, panelWidth } = opts;

  const measure = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const PAD = 8; // 安全边（与下方 left 的 8 一致）
    const GAP = 4; // 面板与锚点的间隙（与下方 top 的 4 一致）
    /**
     * ★ 可用空间（上下两侧，已扣掉间隙与安全边）—— 面板必须**装得进所选的那一侧**。
     *   历史缺陷：翻转阈值写死 200，而面板最大高度是 280 ——
     *   当下方可用空间落在「200 ~ 视口高度」之间时，"不翻转"又"装不下"，
     *   面板底部被视口边缘切掉（"浮窗被底部遮挡、不会躲避遮挡"）。
     *   ★ 加大 z-index 没用：这不是层叠问题，是**尺寸没跟可用空间收敛**。
     */
    const spaceBelow = window.innerHeight - r.bottom - GAP - PAD;
    const spaceAbove = r.top - GAP - PAD;
    const up = spaceBelow < Math.min(PANEL_MAX_H, 200) && spaceAbove > spaceBelow;
    /** 面板宽度：声明了 `panelWidth` 时用固定宽（右对齐需要它才能算准左缘） */
    const w = panelWidth ?? Math.max(r.width, 176);
    /**
     * ★ 先按 `align` 贴锚点，再夹进视口。
     *   「更多」菜单必须**右对齐** —— 它位于表格最右侧，左对齐会被夹到视口边缘，
     *   面板反而离按钮很远，看起来"没和按钮对齐"（用户反馈的问题）。
     */
    const preferred = align === "right" ? r.right - w : r.left;
    setPos({
      left: Math.max(PAD, Math.min(preferred, window.innerWidth - PAD - w)),
      top: up ? r.top - GAP : r.bottom + GAP,
      minWidth: r.width,
      maxWidth: Math.max(176, Math.min(340, window.innerWidth - PAD * 2)),
      width: panelWidth,
      /* ★ 高度取「面板上限 ∩ 所选方向可用空间」—— 限高不跟可用空间收敛就会被视口切掉。
         面板默认带 overflow-auto（见 FloatingPanel），压矮不会藏内容。 */
      maxHeight: Math.max(0, Math.min(PANEL_MAX_H, up ? spaceAbove : spaceBelow)),
      up,
    });
  }, [align, panelWidth]);

  useEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    /** 测量，并处理"锚点已滚出视口"（此时继续显示会飘到屏幕外，看起来像卡住） */
    const sync = (): void => {
      const el = anchorRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight) {
        onClose();
        return;
      }
      measure();
    };
    sync();
    /**
     * ★ 祖先容器滚动 / 窗口缩放时**跟随锚点重新测量**，而不是直接关闭：
     *   点开浮层的那一下浏览器可能刚好在滚动（scrollIntoView、滚动惯性…），
     *   "关闭"策略会让面板一闪而过 —— 用户看到的是"点了没反应"。
     *   必须用**捕获阶段**监听（表格容器的 scroll 不冒泡到 window），
     *   并用 rAF 节流保证滚动中每帧最多测一次。
     */
    let raf = 0;
    const onScrollOrResize = (): void => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        sync();
      });
    };
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [open, measure, onClose]);

  return { anchorRef, pos };
}

/**
 * 浮层本体：遮罩（点击关闭）+ 面板。
 *
 * ★ 用 **Portal 挂到 `document.body`**（而不是就地渲染）—— 这是最后一道保险：
 *   `position: fixed` 只保证"不被祖先 `overflow` 裁剪"，但它仍会被
 *   **带 `transform` / `filter` / `perspective` / `contain` 的祖先**捕获成相对定位，
 *   一旦被捕获就重新落回那个祖先的裁剪范围。挂到 body 后，
 *   浮层的祖先链里只剩 `body`，上述影响全部消失。
 *
 * `data-ptc-floating` 是**排查锚点**：产物是否为新版、浮层是否真的走了这条实现，
 * 在 DevTools 里搜这个属性即可确认（旧实现不带它）。
 */
function FloatingPanel({
  pos,
  onClose,
  role,
  mask = true,
  panelClassName,
  onMouseEnter,
  onMouseLeave,
  children,
}: {
  pos: PanelPos;
  onClose: () => void;
  role: string;
  /** 是否需要"点击外部关闭"的遮罩（tooltip 这类不需要） */
  mask?: boolean;
  /** 覆盖面板样式（默认是下拉菜单样式） */
  panelClassName?: string;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  children: React.ReactNode;
}) {
  if (typeof document === "undefined") return null;
  return createPortal(
    <>
      {/* 遮罩层级低于面板、高于页面内容；Toast 在 z-60，不会被压住 */}
      {mask ? <div className="fixed inset-0 z-[54]" onClick={onClose} data-ptc-floating="mask" /> : null}
      <div
        role={role}
        data-ptc-floating="panel"
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        className={`fixed z-[55] ${
          panelClassName ?? "bg-white border border-gray-200 rounded-lg shadow-lg py-1 overflow-auto"
        }`}
        style={{
          left: pos.left,
          top: pos.top,
          /* 声明了固定宽度时用 width（此时忽略 minWidth，避免被锚点宽度撑开） */
          width: pos.width,
          minWidth: pos.width == null ? pos.minWidth : undefined,
          maxWidth: pos.maxWidth,
          /* ★ 用测量结果里的 maxHeight（= 面板上限 ∩ 可用空间）：写死 PANEL_MAX_H 会在
             矮屏或贴底的锚点上被视口直接切掉（"浮窗被底部遮挡"）。 */
          maxHeight: pos.maxHeight,
          transform: pos.up ? "translateY(-100%)" : undefined,
        }}
      >
        {children}
      </div>
    </>,
    document.body
  );
}

// ---------------------------------------------------------------------------
// 行内「更多」菜单（⋮）
// ---------------------------------------------------------------------------

/** 更多菜单项：`confirm` 为真时先弹二次确认再执行（危险项必须写） */
export interface KebabItem {
  label: string;
  onClick: () => void;
  /** 危险项：文字用危险色，且确认弹窗的按钮也用危险色 */
  danger?: boolean;
  confirm?: string | { title?: string; message: string; okText?: string };
}

/**
 * 行内「更多」下拉菜单（三竖点图标）。
 *
 * 与业务系统 `app/src/components/ui.jsx` 的 `Kebab` 是同款交互（按钮 + 浮层 + 点遮罩关闭），
 * 只是确认弹窗复用本套件的 `ConfirmModal`：
 *   · 菜单项文案与确认文案都写在**调用处**，组件不猜业务语义；
 *   · 危险项（如删除）声明式带 `confirm`，避免"将来新增危险菜单项忘了加确认"；
 *   · `items` 为空时不渲染（不出现一个点了没反应的 ⋮）。
 */
export function Kebab({ items = [], title = "更多操作" }: { items?: KebabItem[]; title?: string }) {
  const [open, setOpen] = useState(false);
  const [confirmItem, setConfirmItem] = useState<KebabItem | null>(null);
  /** 关闭面板（滚动/缩放时也会被回调，见 useAnchoredPanel） */
  const close = useCallback(() => setOpen(false), []);
  /* 右对齐 + 固定宽度 112：面板右缘与 ⋮ 按钮右缘齐平，宽度与另两端一致 */
  const { anchorRef, pos } = useAnchoredPanel<HTMLButtonElement>(open, close, { align: "right", panelWidth: 112 });

  const c = confirmItem?.confirm;
  const confirmTitle = typeof c === "string" ? "请确认" : c?.title ?? "请确认";
  const confirmText = typeof c === "string" ? c : c?.message ?? "";
  const confirmOk = typeof c === "string" ? "确认" : c?.okText ?? "确认";

  if (items.length === 0) return null;

  return (
    <span className="inline-block">
      <button
        ref={anchorRef}
        className="btn btn-sm px-2"
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        ⋮
      </button>
      {open && pos ? (
        <FloatingPanel pos={pos} onClose={close} role="menu">
          {items.map((it) => (
            <div
              key={it.label}
              role="menuitem"
              className={`px-3 py-1.5 text-[13px] cursor-pointer hover:bg-gray-50 whitespace-nowrap ${
                it.danger ? "text-red-600" : "text-gray-900"
              }`}
              onClick={() => {
                setOpen(false);
                /* 声明了 confirm 的菜单项先弹确认，不直接执行 */
                if (it.confirm) setConfirmItem(it);
                else it.onClick();
              }}
            >
              {it.label}
            </div>
          ))}
        </FloatingPanel>
      ) : null}
      {confirmItem ? (
        <ConfirmModal
          title={confirmTitle}
          message={confirmText}
          danger
          confirmText={confirmOk}
          onClose={() => setConfirmItem(null)}
          onConfirm={() => {
            const it = confirmItem;
            setConfirmItem(null);
            it.onClick();
          }}
        />
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// 彩色下拉选择（原生 select 的替代品）
// ---------------------------------------------------------------------------

/** 彩色下拉的一个选项：`tone` 决定文字/底色（取值见 TONE_CLASS） */
export interface ColorOption {
  value: string;
  label?: string;
  tone?: string;
}

/**
 * 色调 → 类名（**唯一映射**）：按钮与下拉面板项共用同一份，
 * 于是"下拉菜单的颜色"与"选项字体颜色"永远一致（用户口径）。
 *
 * 为什么不用原生 `<select>` + `<option style="color:…">`：
 *   Windows Chrome 会**忽略 `<option>` 的颜色**（各浏览器实现不一，属已知限制），
 *   而本页的要求正是"不同状态不同颜色、且下拉面板与当前值颜色一致"——
 *   只有自绘浮层才能跨浏览器保证。
 */
export function toneClass(tone?: string): string {
  switch (tone) {
    case "green":
      return "text-green-700";
    case "amber":
      return "text-amber-600";
    case "blue":
      return "text-blue-600";
    case "red":
      return "text-red-600";
    case "gray":
      return "text-gray-500";
    default:
      return "text-ink-2";
  }
}

/** 同上，但用于按钮（浅底 + 同色字 + 同色边框，让"当前状态"一眼可辨） */
function toneButtonClass(tone?: string): string {
  switch (tone) {
    case "green":
      return "border-green-200 bg-green-50 text-green-700";
    case "amber":
      return "border-amber-200 bg-amber-50 text-amber-700";
    case "blue":
      return "border-blue-200 bg-blue-50 text-blue-600";
    case "red":
      return "border-red-200 bg-red-50 text-red-600";
    case "gray":
      return "border-gray-200 bg-gray-50 text-gray-600";
    default:
      return "border-gray-200 bg-white text-ink-2";
  }
}

/**
 * 彩色下拉选择。
 *
 * 无障碍：按钮 `aria-haspopup="listbox"`，面板 `role="listbox"`、选项 `role="option"`；
 * 选中后立即回调（不提供"确定"按钮 —— 状态变更本就是单值选择，多一步确认反而碍事）。
 */
export function ColorSelect({
  value,
  options,
  onChange,
  disabled,
  className = "",
  title,
}: {
  value: string;
  options: ColorOption[];
  onChange: (next: string) => void;
  disabled?: boolean;
  /** 宽度等排版类（如 `w-[150px]`） */
  className?: string;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { anchorRef, pos } = useAnchoredPanel<HTMLButtonElement>(open, close);
  const current = options.find((o) => o.value === value);
  /**
   * 按钮宽度**由最长选项决定**（而不是写死宽度，也不是随当前值变宽变窄）。
   *
   * 做法：隐形渲染最长文案 + 图标撑出宽度，可见文字绝对定位覆盖在上面。
   * 为什么不直接写死宽度：写死就必然截断长文案（如「成功预约演示并已确定时间」）；
   * 为什么不随当前值自适应：列宽会随数据跳动，且展开后的面板比按钮宽得多，观感不齐。
   */
  const widest = options.reduce((m, o) => {
    const t = o.label ?? o.value;
    return t.length > m.length ? t : m;
  }, current?.label ?? current?.value ?? "");

  return (
    <span className="inline-block">
      <button
        ref={anchorRef}
        type="button"
        title={title}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`relative inline-flex items-center gap-1 px-2.5 py-[6px] rounded-lg border text-[12px] text-left outline-none transition disabled:opacity-60 disabled:cursor-not-allowed ${toneButtonClass(
          current?.tone
        )} ${className}`}
      >
        {/* 隐形撑宽层（对读屏隐藏）：只贡献宽度，不显示 */}
        <span className="invisible flex items-center gap-1 whitespace-nowrap" aria-hidden="true">
          {widest}
          <ChevronDown size={12} />
        </span>
        {/* 可见层：与按钮 padding 对齐（绝对定位的包含块是 padding box，故需重述内边距） */}
        <span className="absolute inset-0 flex items-center gap-1 px-2.5">
          <span className="truncate">{current?.label ?? current?.value ?? "—"}</span>
          <ChevronDown size={12} className="ml-auto shrink-0 opacity-70" />
        </span>
      </button>
      {open && !disabled && pos ? (
        <FloatingPanel pos={pos} onClose={close} role="listbox">
          {options.map((o) => (
            <div
              key={o.value}
              role="option"
              aria-selected={o.value === value}
              className={`px-3 py-1.5 text-[13px] cursor-pointer hover:bg-gray-50 whitespace-nowrap ${toneClass(o.tone)} ${
                o.value === value ? "font-medium" : ""
              }`}
              onClick={() => {
                setOpen(false);
                if (o.value !== value) onChange(o.value);
              }}
            >
              {o.label ?? o.value}
            </div>
          ))}
        </FloatingPanel>
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// 两行截断 + 悬停气泡
// ---------------------------------------------------------------------------

/**
 * 长文本的"两行截断 + 悬停看全文"。
 *
 * 【为什么不用原生 `title`】
 *   原生提示有约 1 秒延迟、样式完全不可控，且在部分浏览器里只显示单行、会被截断 ——
 *   而"备注 / 需求描述"里往往是客户的整段原话，看半句等于没看。
 *
 * 【为什么用锚定浮层（fixed + Portal）】
 *   与下拉面板同一个原因：就地渲染的提示会被表格滚动容器裁掉。
 *
 * 【为什么关闭要延迟 160ms】
 *   气泡通过 Portal 挂在 `body` 下，**不再是锚点的后代** —— 鼠标从文字移向气泡会让
 *   锚点先收到 `mouseleave`。不延迟就会"刚移到气泡上就消失"，长文本永远读不完。
 *   延迟窗口内进入气泡会取消关闭。
 */
export function HoverTip({
  text,
  className = "",
  children,
}: {
  /** 完整内容（同时作为气泡文案）；为空时不显示气泡 */
  text: string;
  className?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const timer = useRef<number | null>(null);
  const close = useCallback(() => setOpen(false), []);
  const { anchorRef, pos } = useAnchoredPanel<HTMLSpanElement>(open, close);

  const cancel = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);
  const schedule = useCallback(() => {
    cancel();
    timer.current = window.setTimeout(() => setOpen(false), 160);
  }, [cancel]);

  /* 卸载时清掉未触发的定时器，避免对已卸载组件 setState */
  useEffect(() => cancel, [cancel]);

  const hasText = Boolean(text && text.trim());

  return (
    <span
      ref={anchorRef}
      className={className}
      onMouseEnter={() => {
        if (!hasText) return;
        cancel();
        setOpen(true);
      }}
      onMouseLeave={hasText ? schedule : undefined}
    >
      {children}
      {open && pos && hasText ? (
        <FloatingPanel
          pos={pos}
          onClose={close}
          role="tooltip"
          mask={false}
          onMouseEnter={cancel}
          onMouseLeave={schedule}
          panelClassName="bg-gray-900 text-white text-[12px] leading-5 rounded-lg px-2.5 py-2 shadow-xl max-w-[360px] whitespace-pre-wrap break-words overflow-auto"
        >
          {text}
        </FloatingPanel>
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// 问号（?）说明浮窗 —— 统计卡片标题 / 列表表头标题的「字段口径」说明
// ---------------------------------------------------------------------------

/**
 * 问号图标 + 悬停说明气泡。
 *
 * 【与 `HoverTip` 的分工】`HoverTip` 是"长文本两行截断 → 悬停看全文"（触发在文本本身）；
 * 本组件是"字段口径说明"（触发在一个小问号图标上），专门挂在**统计卡片标题右侧**与
 * **列表表头标题右侧**，回答"这个数字 / 这一列是怎么算出来的"。
 *
 * 【为什么内容是"计算公式 + 每个因子的取值路径与条件"】
 *   只写一句"这是企业总数"没有意义；使用者真正要判断的是"我看到的数偏了没有"，
 *   所以文案必须给出公式与每个因子的来源（哪张表 / 哪个接口字段 / 什么过滤条件）。
 *
 * 【三端一致性】本组件与企业门户、业务系统的 `QuestionHint` **形态一致、实现独立**：
 *   三端构建体系互相隔离（总后台为 TS + React，业务系统为 JSX），无法共享源码，
 *   故各自实现一份 —— 但图标语义、气泡样式、160ms 延迟关闭、`role="tooltip"`
 *   无障碍角色逐项对齐，三端观感是同一个产品。
 *
 * 【为什么关闭延迟 160ms】气泡经 Portal 挂到 `body`，不再是锚点的后代 ——
 *   鼠标从图标移向气泡时锚点会先收到 `mouseleave`，不延迟就会"刚移过去就消失"。
 */
export function QuestionHint({ text, className = "" }: { text: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const timer = useRef<number | null>(null);
  const cancel = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);
  const scheduleClose = useCallback(() => {
    cancel();
    timer.current = window.setTimeout(() => setOpen(false), 160);
  }, [cancel]);
  const close = useCallback(() => setOpen(false), []);
  const { anchorRef, pos } = useAnchoredPanel<HTMLSpanElement>(open, close);
  useEffect(() => cancel, [cancel]);

  const hasText = Boolean(text && String(text).trim());

  return (
    <span
      ref={anchorRef}
      className={`inline-flex ${className}`}
      onMouseEnter={() => {
        if (!hasText) return;
        cancel();
        setOpen(true);
      }}
      onMouseLeave={hasText ? scheduleClose : undefined}
    >
      <HelpCircle size={13} className="cursor-help text-ink-3 hover:text-brand" aria-hidden="true" />
      {open && pos && hasText ? (
        <FloatingPanel
          pos={pos}
          onClose={close}
          role="tooltip"
          mask={false}
          onMouseEnter={cancel}
          onMouseLeave={scheduleClose}
          panelClassName="bg-gray-900 text-white text-[12px] leading-5 rounded-lg px-3 py-2.5 shadow-xl max-w-[360px] max-h-[240px] overflow-auto whitespace-pre-wrap break-words"
        >
          {text}
        </FloatingPanel>
      ) : null}
    </span>
  );
}
