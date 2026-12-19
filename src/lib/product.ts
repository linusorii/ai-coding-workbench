/**
 * 产品身份的单一真源（前端侧）。
 *
 * 名称 / 副标题来自仓库根 `product.json`：桌面打包（productName、安装包名、快捷方式）、
 * Vite 的 index.html 标题替换与桌面主进程都读同一份，避免品牌文案多处漂移。
 * 内部标识（appId、userData 目录、数据目录）刻意保持不变，见 product.json 注释与打包文档。
 */
import product from '../../product.json';

export const PRODUCT_NAME = product.name;
export const PRODUCT_TAGLINE = product.tagline;
export const PRODUCT_APP_ID = product.appId;
