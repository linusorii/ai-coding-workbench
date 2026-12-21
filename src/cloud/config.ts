import { createWorkBuddyCloud } from '@tencent-ai/workbuddy-cloud-sdk';
import type { Database } from './schema';

/**
 * 云端接入配置（唯一来源）。
 *
 * 这四个值来自云服务激活结果 `publicConfig`，是**允许**出现在前端代码里的全部凭据：
 * publishableKey 只标识应用、本身不带权限，服务端按 Origin 精确校验；真正的环境凭据
 * 与数据库密钥始终留在服务端。
 *
 * 不在其它任何文件里再写一份 endpoint / publishableKey —— 换环境时只改这里。
 *
 * ⚠️ 应用身份现状（2026-12-20）：这里指向**云服务应用** `wbapp_R02ysNJWC26WbRQyuQ6kHr`，
 * 而线上站点跑在**另一个应用** `wbapp_S91GeKFC3fPJfpU9y72Xn6`（`ai-coding-workbench`）。
 * 线上实例使用本地模式，不读本文件，所以当前没有影响；但切 `LOCAL_MODE = false` 之前
 * 必须先把两者统一（为站点应用启用云服务并把这里换成它的 publicConfig），
 * 否则云服务的 Origin 校验会拒绝来自站点域名的请求。
 */
export const publicConfig = {
  endpoint: 'https://promptdesk-76162.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: 'wbpk_R02ysNJWC26WbRQyuQ6kHr_FalHcfVmxQwHJCwNOqKgKhMIcP0gWZg4',
} as const;

/** 全应用共用的云端客户端：auth / database 共用一个 session。 */
export const cloud = createWorkBuddyCloud<Database>({ ...publicConfig });
