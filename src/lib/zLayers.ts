/**
 * 浮层层级唯一真源（Tailwind z-index 工具类）。
 *
 * 层级阶梯（从低到高）：
 *   0     页面内容
 *   50    Radix Dialog / AlertDialog / Drawer（以及 PromptEditDialog 等通用弹窗）
 *   80-90 业务自建弹窗：项目 / 集合信息、原图预览触发器、记事本面板、最大化编辑器
 *   100   内嵌浏览器全屏弹窗
 *   120   登录门槛（工作台之上）
 *   160+  浮层基准层级（Popover / DropdownMenu / Select / ContextMenu / HoverCard / Tooltip /
 *         Menubar / Dialog / AlertDialog 与业务自建浮层）——**不再固定**，由 `src/lib/layerDepth.ts`
 *         按嵌套深度分配（160 + depth×10）：容器浮层里的子弹窗/菜单自动高一层。
 *         新浮层请用 `useLayerZIndex()`，不要自己写死 z 值（否则会出现「子层被容器遮挡」）。
 *   190   附件 hover 缩略图 / 文件信息卡
 *   200   附件原图预览（最高层弹窗）
 *
 * 新加浮层时：引用这里的常量，不要在组件里再手写 z-50 之类的魔数。
 */
export const Z_FLOATING_MENU = 'z-[160]';
