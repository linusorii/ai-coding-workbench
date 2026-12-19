/**
 * 列表顺序的唯一约定：`sort_order` 数值越大越靠前（倒序渲染）。
 *
 * 提示词表与网站链接表共用这一条规则，所以「视觉位置 → sort_order」和「序号」的换算
 * 只在这里定义一次：
 *   · 新建取 max+1 → 落在最上方；
 *   · 拖拽后按视觉顺序重排 → 顶部编号最大；
 *   · 序号列显示 `总数 - index`，即最上方是最大号，向下递减到 01。
 *
 * 不要在各页面里手写 `index + 1`：那会让渲染方向与落库方向相反，拖拽一次顺序就翻过来。
 */

/** 按视觉顺序（从顶到底）重写 sort_order，返回新数组，不改原数组 */
export function withDescSortOrder<T extends { sort_order: number }>(rows: T[]): T[] {
  return rows.map((row, index) => ({ ...row, sort_order: rows.length - index }));
}

/** 序号列：第 index 行（从 0 起）在倒序列表里的编号 */
export function descRowNumber(total: number, index: number): number {
  return total - index;
}
