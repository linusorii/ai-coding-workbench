/**
 * 网站链接表格的公共布局常量（集合详情表、共享网站链接弹窗、常用网站链接弹窗共用，保证列宽/列头一致）。
 */

export const WEBSITE_LINK_GRID = '40px 108px minmax(0, 1.25fr) minmax(0, 2.4fr) minmax(0, 1.15fr) 152px';
/** 单元格上下内边距：与 32px 最小行高配合，单行内容紧凑不空旷 */
export const WEBSITE_LINK_CELL_PAD_Y = 5;
export const WEBSITE_LINK_HEADERS: Array<{ key: string; label: string; center?: boolean; right?: boolean }> = [
  { key: 'index', label: '#', center: true },
  { key: 'login_status', label: '登录状态' },
  { key: 'name', label: '名称' },
  { key: 'url', label: '网站链接' },
  { key: 'credentials', label: '账号密码' },
  { key: 'actions', label: '操作', right: true },
];

/**
 * 共享网站链接表的列布局：共享池不携带账号密码（凭据只属于个人网站链接），
 * 因此比个人链路少一列，其余列宽与「集合详情 / 常用网站链接」保持一致。
 */
export const SHARED_WEBSITE_LINK_GRID = '40px 108px minmax(0, 1.25fr) minmax(0, 2.4fr) 152px';
export const SHARED_WEBSITE_LINK_HEADERS = WEBSITE_LINK_HEADERS.filter((header) => header.key !== 'credentials');
