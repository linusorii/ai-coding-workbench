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
 */
export const publicConfig = {
  endpoint: 'https://promptdesk-76162.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: 'wbpk_R02ysNJWC26WbRQyuQ6kHr_FalHcfVmxQwHJCwNOqKgKhMIcP0gWZg4',
} as const;

/** 全应用共用的云端客户端：auth / database 共用一个 session。 */
export const cloud = createWorkBuddyCloud<Database>({ ...publicConfig });
