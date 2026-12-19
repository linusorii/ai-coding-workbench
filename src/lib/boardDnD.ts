/**
 * 卡片看板通用命中计算：按行分组，指针落在哪一行就插到那一行的两卡之间。
 * 网格是三列，必须同时看 y（行）与 x（列），只用其中一个都会插错。
 *
 * 用选择器参数化，供「AI编程项目」与「网站链接集合」两个看板共用，避免维护两份易漂移的几何逻辑。
 */
export function dropIndexAt(container: HTMLElement, selector: string, clientX: number, clientY: number): number {
  const cards = Array.from(container.querySelectorAll<HTMLElement>(selector));
  if (cards.length === 0) return 0;

  const rects = cards.map((card) => card.getBoundingClientRect());
  const rows: Array<{ top: number; bottom: number; items: Array<{ index: number; left: number; right: number }> }> = [];

  rects.forEach((rect, index) => {
    const row = rows.find((item) => Math.abs(item.top - rect.top) < 8);
    const entry = { index, left: rect.left, right: rect.right };
    if (row) row.items.push(entry);
    else rows.push({ top: rect.top, bottom: rect.bottom, items: [entry] });
  });

  const last = rows[rows.length - 1];
  if (clientY > last.bottom) return cards.length;

  const row = rows.find((item) => clientY < item.bottom) ?? last;
  const hit = row.items.find((item) => clientX < (item.left + item.right) / 2);
  return hit ? hit.index : row.items[row.items.length - 1].index + 1;
}
