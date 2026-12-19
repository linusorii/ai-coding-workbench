/** 审计动作码 → 中文名。前端只做展示映射，不参与任何权限判断。 */
const ACTION_LABEL: Record<string, string> = {
  'tenant.status': '租户状态变更',
};

export function actionLabel(action: string): string {
  return ACTION_LABEL[action] ?? action;
}
