/** 审计动作码 → 中文名。前端只做展示映射，不参与任何权限判断。 */
const ACTION_LABEL: Record<string, string> = {
  'tenant.status': '租户状态变更',
  'shared_notebook.share': '分享共享记事本',
  'shared_notebook.review': '审核共享记事本',
  'shared_notebook.update': '编辑共享记事本',
  'shared_notebook.create_platform': '新建平台共享记事本',
  'shared_website_link.share': '分享共享网站链接',
  'shared_website_link.review': '审核共享网站链接',
  'shared_website_link.update': '编辑共享网站链接',
  'shared_website_link.create_platform': '新建平台共享网站链接',
};

export function actionLabel(action: string): string {
  return ACTION_LABEL[action] ?? action;
}
