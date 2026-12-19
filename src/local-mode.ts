/**
 * 运行模式开关。
 *
 * `true`  = 本机单机版：数据存 `data/db.json`，无登录、无租户、无平台后台。
 * `false` = 云端多租户版：走 WorkBuddy 云服务（登录、RLS、平台后台）。
 *
 * 切换只影响数据与身份两处实现，页面代码不变；云端实现留档在
 * `docs/legacy/data.cloud.ts.txt`，切换时按它还原 `src/cloud/data.ts` 与 `attachments.ts`。
 */
export const LOCAL_MODE = true;
