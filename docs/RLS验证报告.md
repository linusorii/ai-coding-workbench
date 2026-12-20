# 云端 RLS 越权验证报告

> **已作废**：本文针对旧应用（已归属另一账号、不再使用）记录，仅作历史留档；现行线上形态见 `docs/云端发版手册.md` 与 README「部署」。

- 执行时间：2026-10-31 11:26（本地时间）
- 执行环境：本地 Vite 开发服务器（`npm run dev`），通过页面内 SDK 直连云端（`promptdesk-44591.app.workbuddy.host`）
- 执行身份：`amti6552@agent.qq.com`（`2112855776404967424`）——**平台管理员**
- 脚本：`scripts/rls-check.mjs`

## 结论（先说清楚边界）

**8 项适用断言全部通过；但"租户之间的数据隔离"这一核心目标尚未验证。**

原因是执行身份是平台管理员，按设计 `is_platform_admin()` 允许它读取全平台数据，
用它测"读不到别人的数据"只会得到假通过。因此本报告**不能**作为"多租户隔离已验证"的依据。

## 已验证（8 项，均通过）

| # | 断言 | 实测结果 |
|---|---|---|
| 1 | 匿名读 `projects` 必须失败 | 返回 0 行 |
| 2 | 匿名写 `projects` 必须失败 | `new row violates row-level security policy for table "projects"` |
| 3 | 登录成功 | uid `2112855776404967424` |
| 4 | 以**他人 owner_id** 插入 `projects` 必须被拒 | `new row violates row-level security policy for table "projects"` |
| 5 | 自行修改自己的 `tenant_status` 必须被拒 | `permission denied for table profiles`（列级 GRANT 生效，只授 `display_name`/`email`） |
| 6 | 读 `platform_admins` 必须为空或报错 | 0 行（无策略，任何角色都读不到） |
| 7 | 读 `admin_audit` 必须为空或报错 | 0 行 |
| 8 | 读自己的 `projects` 应成功（正向对照，证明不是"全拒"） | 3 行 |

第 4、5 两条最有价值：它们证明**写入路径的 WITH CHECK 与列级权限是真的在工作**，
不是把权限写成注释。

## 未验证（2 项）

| 项 | 原因 | 补齐方式 |
|---|---|---|
| 非管理员调用 `admin_overview` 必须被拒 | 当前身份是管理员，调用成功（返回 tenants 2 / projects 15 / prompts 10） | 用普通租户身份执行 |
| **A 租户读不到 B 租户的项目**（核心隔离） | 需要第二个**非管理员**账号；现有两个账号（`amti6552`、`linusorii`）都在 `platform_admins` 里 | 提供一组普通租户凭据后重跑 |

## 如何补齐隔离验证

```bash
# 需要两个不同租户的凭据；B 必须是非管理员租户
RLS_A_EMAIL=... RLS_A_PASSWORD=... \
RLS_B_EMAIL=... RLS_B_PASSWORD=... \
RLS_OTHER_UID=<A 的 uid> \
node scripts/rls-check.mjs
```

判读标准（脚本已内置）：

- `summary.failed` 必须为空；
- `summary.isolationVerified === true`（仅在提供了 B 凭据且全部适用用例通过时为 true）。

只有这两个条件同时满足，才可以说"多租户隔离已验证，可以对外提供 SaaS"。

## 已知风险与后续

1. **缺少第二个非管理员租户**是当前唯一阻塞。可选项：
   a. 提供一组已有普通租户的邮箱与密码；
   b. 新注册一个测试租户（需邮箱收验证码；本机 Agent Mail 未开通，无法自动收信）；
   c. 平台侧提供一个专用的测试租户。
2. 脚本目前只覆盖 `projects` 表。建表后应把 `project_notebooks`、`prompt_files` 一并纳入
   （这两张表的越权风险更高：一个存富文本，一个存附件）。
3. 建议把本脚本接进发布前检查清单（`docs/云端发版手册.md` 第 3 节第 13 项）。
