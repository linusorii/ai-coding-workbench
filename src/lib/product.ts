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

/**
 * 云端共享池地址（唯一来源）。
 *
 * 「共享记事本 / 共享网站链接」是唯一上云的数据：桌面客户端要把本地快照发布到线上实例，
 * 再从线上后台审核。地址与分享码随 product.json 一起走，换实例只改这一处。
 * 分享码属于托管层访问凭证，随客户端分发（当前阶段可接受；正式对外的自定义域名上线后应移除）。
 */
export const CLOUD_BASE_URL = product.cloud.baseUrl;
export const CLOUD_SHARE_CODE = product.cloud.shareCode;
