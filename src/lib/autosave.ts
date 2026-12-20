/**
 * 自动保存的统一节拍（单元格弹窗与记事本共用）。
 *
 * 防抖 900ms：连续敲字只发一次请求；太短会在 1–3 秒的云往返上排队，太长又不像"实时"。
 * 心跳 10s：一直在敲字时防抖永远不触发，兜底把已有改动写下去。
 * 关闭前 flush 由各弹窗自己负责（等在途请求 + 补一次保存）。
 */
export const SAVE_DEBOUNCE_MS = 900;
export const AUTOSAVE_INTERVAL_MS = 10_000;

/** 弹窗最大化时距浏览器四边的留白 */
export const EXPANDED_MARGIN = 44;
