/**
 * 浮层层级唯一真源（Tailwind z-index 工具类）。
 *
 * 层级阶梯（从低到高）：
 *   0     页面内容
 *   50    Radix Dialog / AlertDialog / Drawer（以及 PromptEditDialog 等通用弹窗）
 *   80-90 业务自建弹窗：项目 / 集合信息、原图预览触发器、记事本面板、最大化编辑器
 *   100   内嵌浏览器全屏弹窗
 *   120   登录门槛（工作台之上）
 *   160   浮动菜单（Popover / DropdownMenu / Select / ContextMenu / HoverCard / Tooltip / Menubar）
 *          —— 任何弹窗里打开的菜单都必须压过该弹窗，因此固定高于所有弹窗层级
 *   190   附件 hover 缩略图 / 文件信息卡
 *   200   附件原图预览（最高层弹窗）
 *
 * 新加浮层时：引用这里的常量，不要在组件里再手写 z-50 之类的魔数。
 */
export const Z_FLOATING_MENU = 'z-[160]';
