# AI创作工作栈 · AI创作资源管理

把日常与 AI 协作时反复打磨的提示词，按项目沉淀下来的本地优先客户端：
**跨平台桌面应用（Electron 外壳 + 内嵌本地 Node 宿主，与 OpenFilm 桌面端同一形态）+ 可选的浏览器启动方式**。
产品显示名为「AI创作工作栈」，内部包名 / 数据目录仍沿用 `promptdesk`（避免改名破坏已装版本与数据）。
客户端数据只保存在本机 `~/.promptdesk`；同一份代码也可切回云端多租户 SaaS 模式
（`src/local-mode.ts` 的 `LOCAL_MODE = false`，项目之间、租户之间由 RLS 隔离）。

## 桌面客户端（安装包）

| 系统 | 安装包（v0.14.3，产物统一命名 `ai-coding-workbench`） | 当前状态 |
|---|---|---|
| Windows x64 | `ai-coding-workbench-setup-0.14.3-x64.exe`（NSIS，122,260,508 字节，CI 产物） | **CI 与本地同源产出，已实测安装 / 启动 / 卸载**（安装包验收 35/35）；安装后为 `AI创作工作栈.exe` |
| macOS（Apple 芯片 / Intel） | `ai-coding-workbench-0.14.3-arm64.dmg` / `ai-coding-workbench-0.14.3-x64.dmg`（另附 `-arm64-mac.zip` / `-x64-mac.zip`） | **由 GitHub Actions 的 macOS runner 一次构建双架构**并挂到 Release；`latest-mac.yml` 同时含两个架构（x64 与 arm64 各自可更新）；未签名：首次右键打开 |
| Linux x64 | 不再发布 | 已从 CI 与发布流程移除 |

- **安装即用**：双击安装包按向导安装（Windows 默认装在当前用户目录，可改目录，自动创建桌面 / 开始菜单快捷方式），
  之后从开始菜单或桌面图标启动的是独立桌面窗口，不再打开浏览器。
- **窗口顶栏**：与 OpenFilm 同款的主题化自绘顶栏（36px，只显示产品名，页面内容与顶栏无间距）；系统标题栏已隐藏，
  右侧窗口按钮按明暗主题着色，浏览器方式不会出现假窗口按钮。
- **数据共用**：桌面客户端与 `一键启动.bat` 的浏览器宿主共用 `~/.promptdesk/data/db.json` 与按天快照；
  换用桌面版不会丢数据（安装 / 卸载都不触碰数据目录）。
- **版本改名说明**：0.4.0 起产品显示名、安装包、exe、快捷方式均为「AI创作工作栈」；若仍装有旧的 `PromptDesk` 0.3.0，
  请先卸载旧版再安装新版。`appId`、Electron `userData`（`PromptDesk`）与数据目录保持不变，升级不迁移数据。
- **产物位置**：每次 `npm run desktop:dist` 后，安装包统一复制到仓库根目录 `release/`（已 git 忽略），
  中间文件在 `desktop/.release/`。
- **签名状态**：当前构建未做代码签名——Windows 首次运行 SmartScreen 提示时选「更多信息 → 仍要运行」；
  macOS 未签名 / 未公证版本首次需右键打开。正式分发前按 `docs/桌面客户端打包.md` 配置证书即可。
- **从源码运行 / 重新打包**：

```bash
npm install
npm --prefix desktop install                        # 安装 Electron 45 与 electron-builder（首次）
node desktop/node_modules/electron/install.js       # 下载 Electron 二进制（Electron 45 起不再自动下载）
npm run desktop:dev                                 # 以桌面窗口运行源码版（调试）
npm run desktop:dist -- --win --arch=x64            # 产出 Windows 安装包 → release/
npm run desktop:dist -- --mac --arch=arm64 --arch=x64   # 仅在 macOS 上产出 dmg + zip（双架构必须一次构建；Windows 上无法构建，需推 tag 由 CI 产出）
```

> 网络受限时在命令前加 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`
> 与 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`。
> 三系统安装包的 CI 工作流见 `.github/workflows/desktop.yml`，完整说明见 `docs/桌面客户端打包.md`。
> `一键启动.bat` 保留为「无安装包的浏览器方式 / 开发备用」，日常使用推荐安装桌面包。

## 功能结构

| 区域 | 路径 | 说明 |
|---|---|---|
| AI编程项目 | `/projects` | 项目列表：新建、编辑、删除、搜索、提示词计数 |
| 项目详情 | `/projects/:id` | 提示词表格（卡片行，4px 间距）；双击单元格直接编辑 |
| 资源 › 网站链接 | `/websites` | 「我的网站链接」集合看板：新建集合 / 分组、拖拽、搜索、集合信息 / 编辑 / 删除（结构对齐 AI编程项目） |
| 网站链接集合详情 | `/websites/:id` | 网站链接表格管理：登录状态 / 名称 / 网站链接 / 账号密码 / 操作（打开网站 ▾、更多） |
| 数据与备份 | `/data` | 本地客户端：客户端信息、数据概览、导出/立即备份、按天快照恢复、从备份文件/云端导入、关闭服务 |
| 登录 / 注册 | `/login`、`/register` | 仅云端模式（`LOCAL_MODE = false`）：邮箱验证码 + 密码，注册即建立租户档案 |
| 平台总后台 | `/admin` | 仅云端模式：运营概览 / 租户管理 / 项目总览 / 提示词总览 / 操作审计；本地模式下重定向到 `/data` |
| 页面模版 | `/demo/*` | 原项目保留的 mock 数据页面，与真实业务分开 |

提示词表列：`#`、`状态`、`模块`、`提示词内容`、`提炼总结`、`使用工具`、`使用模型`、`操作`（2026-12-19 起列表不再显示编号；数据层 `code` 仍由服务端只读生成，`PATCH code` 返回 400）。
`状态` 列：创建默认「待处理」（`pending`），可选待使用 / 进行中 / 已完成 / 暂停 / 无效；
单元格显示带语义色圆点的胶囊标签，双击弹出 293px 紧凑选项弹窗，点选即保存并关闭；搜索会匹配状态中文名。
`提炼总结` 列用于存放从原始提示词提炼出的通用版本（不覆盖原文），详情弹窗里可单独复制。
「编辑提示词」弹窗（更多 → 编辑）宽 880px，字段顺序与表格列对齐（状态 / 模块 → 提示词内容 / 提炼总结 → 使用工具 / 使用模型），不显示编号；状态字段使用 Radix Select，不使用原生 `<select>`。
操作列为三点图标「更多操作」下拉菜单（与网站链接集合详情一致，`data-prompt-more`），菜单项 详情 / 编辑 / 删除（详情在编辑上方，不再单独放详情按钮）；操作列宽 45px（原 136px 的三分之一）。
搜索框在页头右侧、「新增提示词」按钮左侧（190px）；列表下方不再有新增按钮；点击右上角新增后，新行落在列表最上方。
双击任意单元格浮出居中的编辑弹窗：常规宽 880px；模块 / 状态 / 使用工具 / 使用模型为 1/3 紧凑宽 293px（模块两行多行输入，工具与模型单行且无默认提示文案）。
列宽模板：`40 / 88 / 150 / minmax(0, 6.2fr) / minmax(0, 1fr) / 100 / 112 / 45`（模块列由 224 减少约三分之一、操作列 136 → 45px，提炼总结保持约 110px，提示词内容吸收其余宽度）；列宽全部可收缩，表格不出现横向滚动条。
新增提示词后默认打开「提示词内容」编辑弹窗。
列表按 `sort_order` 倒序（数值越大越靠前）：新建提示词落在最上方，拖拽后按视觉顺序写「总数 → 1」，序号列顶部为最大号、向下递减到 01（`src/lib/sortOrder.ts` 是这条规则的唯一定义处）。

**页面框架**：桌面客户端顶部是 36px 自绘窗口顶栏（只显示产品名，与下方卡片无间距）；内容为画布色背景上的左右两张圆角卡片（左侧导航 185/48px、右侧内容卡片）；内容区为「固定顶栏 + 主区内部滚动」，页面不再整页滚动。
展开/收起按钮只保留一个，位于内容区顶栏最左侧（移动端该位置为打开抽屉按钮，侧边栏底部不再有收起按钮）。
全局提示条（sonner）统一出现在页面顶部中间，不再有左侧蓝色竖条。
所有弹窗（Radix Dialog、自建居中浮层、记事本面板、后台弹窗、原图预览）的展开动画都从用户触发它的点击 / 双击位置弹出到居中位置，关闭时回缩；原点由 `src/lib/dialogOrigin.ts` 监听指针（键盘触发取焦点元素中心）写入 `:root` 的 `--pd-origin-dx/dy`，`index.css` 的 `v-dialog-*` 关键帧把居中平移并入 transform，彻底消除旧动画首帧落在视口中心导致「从右下角滑入」的问题。

弹窗**没有取消/保存按钮**，全部自动保存：停止输入 900ms 落库、每 10 秒兜底一次、关闭弹窗前强制 flush；标题旁显示「自动保存 / 未保存 / 保存中… / 已保存 HH:MM:SS / 保存失败」。
标题右侧有最大化按钮，最大化后面板距浏览器四边各 44px，编辑区铺满，再次点击还原。

表格最下方左侧还有一个「新增提示词」按钮（与页头右上角同一个动作），长列表不用再滚回顶部。
拖动行首的**序号列**可上下调整顺序（按住显示抓手图标）；搜索过滤时禁用拖拽，避免"过滤后的下标"与全量顺序串位。顺序通过一次 RPC 重写 `sort_order`，失败回滚并提示。
富文本以 HTML 存储、DOMPurify 白名单渲染；历史纯文本按标签特征识别后转义，列表摘要/复制会转回纯文本。编辑器按需加载（Tiptap 独立 chunk 418 kB），详情页主包仅 39 kB。
附件标签（提示词内容 / 提炼总结 / 记事本等富文本编辑器与详情视图）：四周内边距统一 `2px`（紧凑贴合文件名），`vertical-align: text-bottom` 让标签底边与同行文字底部对齐（修复行内块 `overflow:hidden` + `baseline` 导致的标签偏上）。

**图片**：截图可直接粘贴（Ctrl/⌘+V）或拖入编辑区，自动压缩为 WebP 内联进正文（长边 ≤1400，单张 ≤320 KB，超限会明确提示而不是静默降质）。不走上对象存储——签名地址 1 小时过期，而 `shared/` 前缀对所有登录用户可读，会破坏租户隔离。

**附件**：PDF / Word / Excel / PPT / zip / rar / 7z / svg / psd / fig / 设计稿等可直接粘贴或拖入，插入为 `文件名 · 大小` 的胶囊，点击即下载。
文件本体存在 `prompt_files` 表（单条 ≤5 MB），正文只存 id 与元信息——列表查询不会被附件拖慢。
平台对象存储在本环境不可用（宿主注入的 `x-client-info` 头不在其 CORS 白名单里，预检直接失败），所以附件与图片都不走 COS。
操作列 = 「详情」+「更多」；更多菜单含「编辑」「删除」，删除的二次确认**从删除项左侧**弹出。

## 技术栈与数据层

- React 19 + TypeScript + Vite 7 + Tailwind 3
- **色彩体系**：用户端设计令牌取自 OpenFilm 的色彩风格体系（`src/index.css` 的 `:root` / `.dark`）——
  三级表面（地面 `#ededed`/`#141414` → 侧栏 panel `#f8f8f8`/`#191919` → 内容/弹窗 raised `#ffffff`/`#202020`）、
  主操作 = 墨色（`#1c1c1c` / `#ebebed`）、强调色只有一支青绿（`#006b73` / `#00bec8`，仅用于选中/当前/聚焦）、
  成功/警告/危险沿用 ok/warn/err；半透明字段/悬停/按下与语义浅底都在令牌层用 `color-mix` 生成
  （Tailwind 3 对 `var()` 颜色加 `/xx` 不生效，组件里禁止写 `bg-xxx/xx`）
- 本地客户端：`desktop/main.mjs`（Electron 主进程：单实例、窗口、原生对话框、外链拦截）、
  `desktop/website-browser.mjs`（网站链接内嵌浏览：WebContentsView + `persist:website-links` 持久化分区 + 同源自动登录）、
  `server/local-server.mjs`（无框架本地 Node 宿主，可独立运行也可被桌面主进程内嵌；静态页 + `/api/*` + `/host/invoke` 同源）、
  `server/local-api.mjs`（JSON 文件 + 原子写 + 快照）、`server/host-api.mjs`（原生能力通道）、
  `public/native-web.js` + `src/lib/native.ts`（预加载桥 `window.promptdeskNative`）
- 桌面打包：`desktop/scripts/stage.mjs`（整理暂存目录）、`desktop/scripts/release.mjs`（electron-builder：
  Windows NSIS / macOS dmg+zip / Linux AppImage+deb）、`desktop/scripts/deb.mjs`（无 fpm 的 .deb 兜底生成器）、
  `desktop/scripts/dev.mjs`（源码运行）
- 云服务（仅云端模式）：WorkBuddy Cloud Service（托管 PostgreSQL + Auth），前端直连数据面；
  客户端 `@tencent-ai/workbuddy-cloud-sdk`，配置集中在 `src/cloud/config.ts`

### 表结构（`public`）

| 表 | 作用 | 隔离方式 |
|---|---|---|
| `profiles` | 租户档案（显示名 / 邮箱 / 状态 / 账号类型） | `owner_id = auth.uid()`；平台管理员可读 |
| `projects` | 项目 | 读：本人或平台管理员；写：仅本人且租户为 `active` |
| `prompts` | 提示词 | 同上，且写入时校验项目归属 |
| `platform_admins` | 平台管理员名单 | 无策略、无授权，仅 `SECURITY DEFINER` 函数可读 |
| `admin_audit` | 平台敏感操作留痕 | 仅平台管理员可读；只能由函数写入 |

关键函数：`is_platform_admin()`、`is_active_tenant()`、`admin_overview()`、`admin_set_tenant_status(owner, status, reason)`。
编号 `PM-0001` 由插入触发器生成，不依赖前端。

### 认证

- 登录：邮箱 + 密码（`signInWithPassword`）
- 注册：邮箱验证码 → 设置密码（平台身份服务要求先验证邮箱归属，无纯用户名注册）
- 租户被停用：登录被拒；已登录会话刷新后进入「账号已停用」拦截页；数据库写策略同时拒绝

## 本地运行（源码 / 浏览器方式）

```bash
npm install
npm run dev     # http://localhost:42433（Vite 代理 /api 与 /host 到 42435 的本地数据服务）
npm run desktop:dev   # 以 Electron 桌面窗口运行源码版（见上一节准备 desktop 依赖）
```

不装桌面包时，也可以双击 **`一键启动.bat`** 用浏览器打开（内部仍使用同一套宿主）：

1. 自动挑一个满足 Vite 7 要求的 Node（≥20.19 / ≥22.12）；
2. 缺依赖时 `npm install`；`dist/` 缺失或比源码旧时自动 `tsc -b && vite build`（`scripts/ensure-dist.mjs`）；
3. 启动客户端宿主 `server/local-server.mjs`（127.0.0.1:42433，占用时顺延），**宿主自己打开默认浏览器**并把入口地址
   `/?key=<一次性密钥>` 换成本机会话 Cookie（`HttpOnly; SameSite=Strict`）后 302 去掉 key；
4. 已有健康实例时只打开新入口并退出（单实例）；`runtime.json` 记录在 `~/.promptdesk`。

桌面客户端（安装后）不走浏览器与 `runtime.json` 复用：Electron 单实例锁保证只开一个窗口，主进程内直接启动同一份宿主
（`startLocalHost({ openBrowser: false, dialogs, onQuit })`，原生保存 / 打开对话框接 Electron `dialog`），退出时关闭宿主并清理 `runtime.json`。

- **数据目录**：`~/.promptdesk/data/db.json`（`PD_HOME` / `PD_DATA_DIR` 可覆盖）；首次使用默认目录时会把仓库遗留的
  `data/db.json` 与 `data/backups/*.json` **复制**过去（源文件保留）。按天快照在 `~/.promptdesk/data/backups/`，保留 14 份。
- **备份 / 恢复**：在客户端侧栏「本机 → 数据与备份」（`/data`）完成——导出备份（原生保存对话框）、立即备份、
  按天快照恢复（恢复前自动另存 `db.before-restore-*.json`）、从备份文件导入（覆盖前另存 `db.before-import-*.json`）、
  在资源管理器中显示数据文件、关闭本地服务。离线恢复仍可用 `npm run restore-backup -- --list / --file <快照名>`。
- **安全边界**：宿主只监听回环地址；`/api/*`、`/host/invoke` 需会话 Cookie 或 `x-pd-key` 头（脚本 / 工具用）；
  未授权访问页面得到 401 说明页；带跨源 `Origin` 或 `Sec-Fetch-Site: cross-site` 的请求一律 403；不再下发通配 CORS。
- **测试用环境变量**：`PD_NO_BROWSER=1`（不自动开浏览器）、`PD_HOME`（独立客户端目录）、`PD_DATA_DIR`、`PD_DIST_DIR`、`PORT`。

## 平台管理员

注册账号后，在云数据库执行一次（把 `<owner_id>` 换成该账号在 `profiles.owner_id` 的值）：

```sql
INSERT INTO platform_admins (user_id, name) VALUES ('<owner_id>', '<显示名>')
ON CONFLICT (user_id) DO NOTHING;
```

之后该账号即可访问 `/admin`。移除同一行即取消平台权限。

**准入按账号判定，不按标签页**：登录态存在同源 localStorage，同一浏览器的所有标签共享同一份会话，
所以在哪个标签打开 `/admin` 结果都一样——决定因素是该账号是否在 `platform_admins` 里。
同一账号可以同时开「AI编程项目」与「平台总后台」两个标签，互不影响：
工作台只查 `owner_id = 当前 uid`，后台才跨租户读取。一个浏览器只能有一个身份（见 D-26）。

判定状态分三态（`src/cloud/auth.tsx` 的 `adminState`）：只有服务端明确返回非管理员才显示「没有平台权限」；
校验中显示进度，校验失败显示可重试的说明——网络问题不会被说成权限问题。

## 验证记录

- **2026-12-20 表格下拉浮层、网格方块样式与复制链路根治（v0.14.8）**：
  - 浮层层级唯一真源 `src/lib/zLayers.ts`：菜单类浮层（Popover / DropdownMenu / Select / ContextMenu / HoverCard / Tooltip / Menubar）统一 `z-[160]`，高于所有弹窗（50/80–90/100/120），弹窗内表格下拉不再被遮挡；附件缩略图 190 / 原图 200 保持最高。
  - 表格插入网格改为 5 行 × 8 列（40 格）铺满菜单宽度；选中态只变边框色（`border-brand`），不叠加全局焦点外框；最大化编辑器内 Esc 只关浮层不关弹窗。
  - 复制链路分流：无附件选区在 `copy/cut` 事件里**同步**写 `text/plain` + `text/html`（不依赖异步 API 与焦点）；含附件选区先同步写名称基线，再物化后用 Electron 主进程 `ClipboardItem` + `clipboard.write([item])` **原子覆盖**（`desktop:clipboard-write`，不受窗口失焦 / 原生右键菜单影响）；写序号防迟到覆盖，失败显式提示。
  - 验收：`verify-editor-tables` 32/32、`verify-clipboard` 28/28、新增 `verify-desktop-clipboard`（真机 Electron + 系统剪贴板）10/10。
- **2026-12-19 附件绝对路径、位图通道收敛、附件标签右键菜单与选中态边框（v0.14.3）**：
  - 剪贴板文本层改用绝对路径：`text/plain` 中图片为 `[图片: <绝对路径>]`、文件为 `<绝对路径>`，`text/html` 的 `img alt` 同样为绝对路径；绝对路径 = 宿主 `hello().dataDir`（缓存）+ 附件 `data-path` 按平台分隔符拼接，纯文本在物化后的 DOM 上统一生成（单一真源）；无 `data-path` 的历史节点/内联 data 图退回原名。
  - 位图通道收敛：`image/png` 仅当选区恰好一张图片时写入；图文混合/多图/文件不再写位图（避免目标端只把第一张图追加到文字末尾）。提示文案改为「非图片附件以绝对路径复制，文件本体仍在项目附件中」。
  - 右键菜单补全：主进程右键时向页面注入自包含 DOM 探针（`pageContext`）补全真实选区（range / `.ProseMirror-selectednode`）与可编辑状态，附件标签落点抑制链接项；`menuTemplate(state, { reload })` / `resolveMenuState` 可测试，点击走显式 `webContents` 方法。
  - 附件标签选中态：去掉 2px 外描边，改 `border-width: 2px; padding: 1px`（原 1px/2px 等量回收，盒尺寸不变），取消选中自动恢复；未改颜色 token。
  - 验收：`verify-clipboard` **27/27**（含 `resolveMenuState` stub 走真实代码、标签边框 computed style）；真机 Electron（隔离实例）确认混合复制无 `image/png` 且文本含绝对路径、单图复制含 `image/png`、右键附件标签弹 4 项菜单；回归弹窗与粘贴 60、项目详情 55、网站链接 59、桌面源码 31；安装包 **35/35**（`--installer=release/ai-coding-workbench-setup-0.14.3-x64.exe`，真实安装 / 启动 / 卸载）。
  - Release `v0.14.3`：Windows exe + blockmap + `latest.yml`；mac 4 包 + 4 blockmap + `latest-mac.yml`（CI 双架构单 job）。

- **2026-12-19 富文本复制/剪切带图片与窗口右键菜单（v0.14.2）**：
  - 新增 `src/lib/clipboard.ts` 作为唯一剪贴板物化层：选区快照 → 图片转内联 data URL（第一张同时转 PNG 位图）→ 文件转文件名文本 → 一次写入 `text/plain` + `text/html`（+ `image/png`）；复制/剪切后附件不再只剩文件名，粘贴到 Word / AI 对话框可直接看到图。
  - `RichTextEditor` 的 copy/cut 保留 ProseMirror 默认文字基线，再异步覆盖完整载荷；只读区抽出 `RichContentView`（项目详情 + 后台详情共用）；粘贴时 data URL 图重新上传为附件，正文不再写 base64。
  - 新增 `desktop/context-menu.mjs`：主窗口与内嵌网站视图都有右键菜单（剪切/复制/粘贴/全选、复制链接、复制图片、重新加载），已随 stage 入包。
  - 平台边界：非图片文件复制为文件名（Electron 45 无 `writeBuffer`，Web 不能写 `CF_HDROP`），文件本体仍在项目附件目录。
  - 验收：新增 `verify-clipboard` **22/22**；回归弹窗与粘贴 60、项目详情 55、网站链接 59、桌面源码 31；安装包 **35/35**（`--installer=release/ai-coding-workbench-setup-0.14.2-x64.exe`，真实安装 / 启动 / 卸载）。
  - Release `v0.14.2`：Windows exe + blockmap + `latest.yml`；mac 4 包 + 4 blockmap + `latest-mac.yml`（CI 双架构单 job）。

- **2026-12-19 产物统一命名 ai-coding-workbench、mac 双架构单次构建（v0.14.1）**：
  - 全部安装包命名统一为 `ai-coding-workbench-*`：Windows `ai-coding-workbench-setup-<version>-<arch>.exe`（`win` 与 `nsis` 两处 artifactName 都改，NSIS 覆盖 win）、mac `ai-coding-workbench-<version>-<arch>.dmg` / `-<arch>-mac.zip`；`latest.yml` / `latest-mac.yml` 的 url 自动跟随，与资产同批一致（实测 exe size 122,256,599 与清单一致）。
  - **mac 双架构改为一次构建**：`release.mjs` 支持重复 `--arch`（`archs` 集合 + `archLabel` 输出目录），CI 的 mac 合并为单 job `--mac --arch=arm64 --arch=x64`。此前 arm64 与 x64 是两个独立 job，后构建者会把 `latest-mac.yml` 覆盖成单一架构，Intel Mac 的自动更新会拿到 arm64 包。修复后 `latest-mac.yml` 同时列出 `x64-mac.zip`、`arm64-mac.zip`、`x64.dmg`、`arm64.dmg`。
  - 本地 Mac 包核对：`ai-coding-workbench-0.14.0` 时代的旧命名 dmg 与 GitHub 资产 sha256 逐字节一致；v0.14.1 新命名 dmg 同样从 Release 取回并校验。
  - 验收：安装包 **35/35**（`--installer=release/ai-coding-workbench-setup-0.14.1-x64.exe`，真实安装/启动/卸载）。
  - Release `v0.14.1`（源码快照 `54243cb`）共 12 个资产：Win exe + blockmap + `latest.yml`；mac 4 个包 + 4 个 blockmap + `latest-mac.yml`。
- **2026-12-19 登录态保活、全局记事本计数/可调尺寸、单链路 CI 发布（v0.14.0）**：- **2026-12-19 登录态保活、全局记事本计数/可调尺寸、单链路 CI 发布（v0.14.0）**：
  - **网站登录态保活（按站点）**：`website_links` 增 `keepalive_enabled / keepalive_interval_minutes / keepalive_last_at / keepalive_last_result`；全局设置 `settings.keepalive { default_interval_minutes, tray_background }`（`/api/app-settings` GET/PATCH 白名单）；设置页 › 通用新增「网站登录态保活」区（默认间隔 5–1440、托盘常驻开关）；站点编辑弹窗新增保活开关 + 间隔，保存时自动探测（Cookie 有效期的一半，夹 5–1440；检测不到跟随默认）并写入。
  - **主进程保活引擎** `desktop/keepalive.mjs`（30s tick，启动 5s 后首跑）：同分区 `session.fetch` 访问站点，判定 `ok / login_required / unreachable`，保守回写 `login_status`（`active→expired` 仅在 `login_required`，成功后 `expired→active`）；**会话级 Cookie 自动重写为 30 天持久 Cookie**；托盘常驻开关控制窗口隐藏时是否继续；数据访问走 `local-api` 同进程导出的 `keepaliveStore()`（同一 db 实例，不走 HTTP 鉴权）。
  - **全局记事本**：顶栏按钮右侧显示当前全局记事本数量（与列表同一 queryKey 共享缓存）；全局记事本弹窗可拖左边缘 / 下边缘 / 左下角 / 右下角调整尺寸并记住（`localStorage: promptdesk.global-notes-size`）。
  - **发布单链路修复（真机缺陷）**：CI（tag 触发）同时产出 exe + blockmap + `latest.yml` / `latest-mac.yml` + macOS dmg/zip，**同批一致**；此前 CI 上传的 exe 覆盖了手动上传的 exe，而 `latest.yml` 仍是旧批 → 自动更新 sha512 失配。Mac 包统一 ASCII 命名（旧的中文 productName 被 GitHub 截成 `AI.-…`）；Linux 任务与资产移除；旧命名资产已删净。
  - 验收：**保活真机 7/7**（`docs/tools/verify-keepalive.mjs`，S-01 接口校验 / S-02 自动探测 / S-03 保活成功 / S-04 空闲超时回写 / S-05 恢复 / S-06 会话 Cookie 持久化 / S-07 托盘常驻开关）、`verify-theme-client` **48/48**（T-03f 计数 / T-03g 调尺寸与记忆）、`verify-website-links` **59/59**（T-11 字段含保活/保活间隔）、`verify-project-detail` **55/55**、`verify-modal-files` **60/60**、`verify-desktop` **31/31**、`verify-desktop-website` **11/11**、`verify-client` **19/19**、安装包 **35/35**。
  - Release `v0.14.0`（源码快照 commit `9c4b824`）：Windows `promptdesk-setup-0.14.0-x64.exe` 122,256,737 字节（`latest.yml` 的 size 同批一致）；macOS `promptdesk-0.14.0-arm64.dmg` 121,759,022 / `promptdesk-0.14.0-x64.dmg` 125,940,559 / `promptdesk-0.14.0-arm64-mac.zip` 118,206,694 / `x64-mac.zip` 122,358,797。
- **2026-12-19 看板页头搜索、更新失败可重试、静默升级（v0.13.5）**：- **2026-12-19 看板页头搜索、更新失败可重试、静默升级（v0.13.5）**：
  - 项目看板与网站链接看板的搜索框收窄为 `190px` 并移入页头「新建分组」左侧（与详情页同一形态）；移除搜索框右侧「当前用户：…」文案（`i18n` 的 `currentUser` 键一并删除）。
  - **检查更新失败可手动重试**：主进程 `check()` 增加幂等保护（`checking`/`downloading`/`downloaded` 时重复触发直接返回，避免并发检查与重复下载），失败后菜单项文案变为「重试检查」，失败原因挂在该项 `title` 上；再点一次即重新发起检查。
  - **静默升级**：`quitAndInstall(true, true)`。此前传 `false` 会让 NSIS 以向导模式启动并停在「Setup」窗口等点击，更新永远不会装完（真机实测确认）；同时设 `disableWebInstaller = true`。
  - 更新模块文案补齐英文词条（检查更新/重试检查/已是最新/失败/安装/软件更新/稍后/立即重启/就绪提示）。
  - 真机闭环实测：装 `0.13.2` → 检查更新并下载 `0.13.3` → 点立即重启 → NSIS 静默安装 → 自动拉起新版本，`/api/health` 返回 `"version":"0.13.3"`。
  - 验收：`verify-theme-client` **46/46**（新增 T-03e：两页搜索框 190px、距「新建分组」8px、垂直居中、无「当前用户」）、`verify-website-links` **59/59**（B-01 改为几何 + 无「当前用户」）、`verify-project-detail` **55/55**、`verify-modal-files` **60/60**、`verify-desktop-website` **11/11**、`verify-desktop` **31/31**（D-14 按源码/安装版分支：失败给「重试检查」+ 原因，安装版真实联网给「已是最新」）、`verify-client` **19/19**、安装包 **35/35**。
  - 版本 `0.13.5`；产物：
    - `release/promptdesk-setup-0.13.5-x64.exe`，122,249,416 字节，sha256 `6476224461799c3fcdc4957ce4c1c8f5488234c976e067dabe64b19a25c68de5`。
    - `release/AI创作工作栈-0.13.5-amd64.deb`，126,680,088 字节，sha256 `409bea09515f39774b13a4e99dff85376c5247e9a182324223e7a15835fd38f0`。
  - Release：`https://github.com/lwaaron/ai-coding-workbench/releases/tag/v0.13.5`（latest.yml + exe + blockmap），源码快照同版本单提交。

- **2026-12-19 表格居中、关闭进托盘、公开仓库与自动更新（v0.13.1）**：
  - 两表单元格垂直居中：网站链接保持单行；提示词内容统一 `line-clamp-2`（最多两行），序号/操作列随行居中。
  - 原生关闭按钮改为收进系统通知区域：`desktop/main.mjs` 创建 `Tray`（打开 / 退出），`close` 事件 `preventDefault + hide`，只有 `quitting`（托盘退出、注销、`app.quit`）才真正销毁；新增 `desktop:window-control`（close/show/quit）供页面与验收共用同一条 close 事件。
  - 账号菜单新增「检查更新」：`electron-updater` + GitHub Releases。检查即自动下载，下载完成弹「软件更新」（新版本 vX 已就绪 → 立即重启）；关闭后菜单右侧保留「安装」；安装走 `quitAndInstall(false, true)`。状态机在主进程 `desktop/updater.mjs`，渲染层只读。
  - 更新模块用 esbuild 内联进 `stage/updater.mjs`：asar 内的 ESM 解析器读不到 `node_modules`（先报 `ERR_MODULE_NOT_FOUND`，改 CJS 后又报 `Cannot find module`），因此主进程不再携带运行期依赖；`latest.yml` / `blockmap` 随 Release 上传，产物名与清单统一为 `promptdesk-setup-<version>-<arch>.exe`。
  - 公开仓库 `https://github.com/lwaaron/ai-coding-workbench`（单提交快照，无历史；排除 `node_modules`/`dist`/`release`/`data`/`.workbuddy`/`docs/验收`/本地工具配置）；Release `v0.13.0`（功能版）与 `v0.13.1`（更新验证目标）。
  - 验收：verify-desktop **31/31**（新增 D-13 托盘关闭/恢复、D-14 更新入口与状态）、安装包 **35/35**、website-links **59/59**、project-detail **55/55**、modal-files **60/60**、desktop-website **11/11**、client **19/19**、theme **45/45**。

- **2026-12-19 详情页工具栏收口：底部新增按钮移除、新增落到最上、搜索框并入页头（v0.12.3）**：
  - 两个详情页（项目详情 / 网站链接集合详情）删除列表下方的「新增提示词」「新增网站链接」按钮：`PromptTable` / `WebsiteLinkTable` 的 `onAdd` / `adding` 入参一并移除，页面上只剩右上角一个新增入口。
  - 新增落在最上方：`add()` 本地插入由 `[...current, created]` 改为 `[created, ...current]`，并补 invalidate `['prompts']` / `['website-links']`，刷新前后都不会先停到列表末尾。
  - 搜索框从表格上方移到页头右侧、「新增」按钮左侧，宽度 `300 → 190px`；删除「双击单元格打开编辑弹窗」提示文案（双击行为不变）。
  - 顺带修掉 `PromptTable` 两处 `set-state-in-effect` lint（详情弹窗改为 `key={detail?.id}` 重置复制状态；聚焦 effect 注明一次性打开编辑器的用途）。
  - 验收：verify-website-links **59/59**（新增 T-03b：列表下方无新增按钮）、verify-project-detail **55/55**（T3.3 改为「底部无新增按钮」）、verify-modal-files 60/60、verify-desktop-website 11/11、verify-desktop 29/29、verify-client 19/19、verify-theme-client 45/45、安装包 33/33。
  - 产物 `release/AI创作工作栈-Setup-0.12.3-x64.exe`（122,153,917 字节，sha256 `a7cbd975…73a351de`）、`release/AI创作工作栈-0.12.3-amd64.deb`（126,564,186 字节，sha256 `12a926e0…faa178c0`）。
- **2026-12-19 内嵌浏览 OAuth 修复：Google 登录可用、关闭按钮不再误触系统最小化（v0.12.2）**：
  - Google 登录：内嵌视图此前 UA-CH 只有 `Not:A-Brand + Chromium`、缺 `window.chrome.loadTimes/csi/app`，Google 判定「This browser or app may not be secure」并重定向 `accounts.google.com/v3/signin/rejected`，且探测到平台认证器时弹 Windows Security「Insert your security key」挡路。新增 `desktop/embedded-preload.cjs`（视图专用 preload，`contextIsolation: true`、不暴露任何能力）：补齐 `Google Chrome` brand、`chrome.loadTimes/csi/app`，并让平台认证器探测返回不可用；`website-browser.mjs` 另对 Google 域名补齐 `sec-ch-ua` 请求头。真机验证：邮箱 → 密码 → 二次验证（账号自身两步验证页）全程可走通。
  - 新窗口：`setWindowOpenHandler` 由「把弹窗 URL 导航到当前视图并 deny」改为「允许独立子窗口 + 保留 window.opener」，第三方 OAuth 回调不再替换原页面。
  - 关闭按钮：内嵌浏览顶栏右侧预留由 138px 增至 `pr-[160px]`，关闭图标右侧距系统窗口按钮 ≥150px（实测 173px），避免点「关闭内嵌浏览」被系统最小化吞掉。
  - 验收：verify-desktop-website **11/11**（新增 E-11：UA-CH 含 Google Chrome、`window.chrome` 三件套、平台认证器不可用、关闭按钮右侧 ≥150px）、verify-website-links 58/58、verify-modal-files 60/60、verify-desktop 29/29、verify-client 19/19、verify-theme-client 45/45、安装包 33/33。
- **2026-12-19 UI 精修三：内嵌浏览顶栏与原生标题栏同高、表格再收紧、列表倒序（v0.12.1）**：
  - 内嵌浏览顶栏高度不再写死：主进程 `TITLEBAR_HEIGHT`（36px，与原生最小化/最大化/关闭同一条带）经 `desktop:titlebar-height` 同步注入 preload（`promptdeskDesktop.titleBarHeight`），`DesktopTitleBar` 与 `WebsiteBrowserDialog` 都按它渲染，`desktop:info` 同时返回 `titleBarHeight`；弹窗顶栏 64 → 36px，名称 12.5px、图标按钮 28px、状态胶囊 18px，网页区域紧贴顶栏。
  - 网站链接表格再收紧：单元格上下内边距 7 → 5、行内 `leading-5 → leading-4`、最小行高 40 → 32、状态胶囊 20 → 18px；行高实测 36px（改前 48px）；「打开网站」与「更多」按钮 28 → 24px。
  - 两张表统一倒序：`sort_order` 数值越大越靠前（`sortByDesc` + `src/lib/sortOrder.ts`），新建取 max+1 落在最上方，拖拽按视觉顺序写「总数 → 1」，序号列顶部为最大号；云端查询与 `reorder_*` 迁移脚本同步（`scripts/migrations/2026-12-19-sort-order-desc.sql`，云端 403 未执行）。
  - 新建网站链接默认打开「网站链接」弹窗；名称弹窗 880 → 293px（与登录状态同宽）。
  - 验收：verify-website-links 58/58（T-02 双弹窗 + T-12b 倒序序号）、verify-project-detail 55/55（T3.6 倒序）、verify-modal-files 60/60、verify-desktop-website 10/10（E-10 断言 header = 原生 titleBarHeight = 36）、verify-desktop 29/29、verify-client 19/19、verify-theme-client 45/45、安装包 33/33；产物 `release/AI创作工作栈-Setup-0.12.1-x64.exe`（122,151,816 字节，sha256 `100159f3…bada24a4`）、`release/AI创作工作栈-0.12.1-amd64.deb`（126,560,044 字节，sha256 `b44779e7…a979108`）。

- **2026-12-19 UI 精修二：网站链接内嵌全屏、弹窗顶栏对齐、项目操作列三点菜单（v0.12.0）**：
  - 网站链接列点击改为与「打开网站 → 直接打开」同一逻辑（`onOpenEmbedded` → 桌面全屏内嵌浏览；浏览器宿主 toast「内嵌浏览需要桌面客户端」，不再直接 `window.open`）。
  - 内嵌浏览顶栏 `h-12 → h-16`（64px，与系统顶栏一致）；Windows/Linux 顶栏右预留 138px + 三图标按钮右侧加 `h-4 w-px bg-line` 浅色竖分割线（与关闭图标等高 16px）。
  - 项目详情操作列 `136px → 45px`（三分之一）；操作按钮由「更多 ⌄」改为三点图标 Radix 下拉菜单（与网站链接集合详情一致：`data-prompt-more`，菜单 详情 / 编辑 / 删除，详情在编辑上方）；内容/总结列比例 `5.3:1 → 6.2:1`（提炼总结保持约 110px）。
  - 验收：verify-project-detail 54/54（T8.1 操作列 45px、T8.9 三点菜单/无文字按钮/28px 图标）、verify-website-links 57/57（T-08b 浏览器宿主提示需桌面客户端且不调用 window.open）、verify-modal-files 60/60（Radix 菜单项 selector）、verify-desktop-website **10/10**（新增 E-10：点击链接打开全屏内嵌、顶栏 64px=系统顶栏、分割线 16px=图标高且位于按钮右侧、padding-right 138px）、安装包验收 33/33；产物 `release/AI创作工作栈-Setup-0.12.0-x64.exe`（122,152,408 字节，sha256 `a891c7fc…fa0260b`）、`release/AI创作工作栈-0.12.0-amd64.deb`（126,559,816 字节，sha256 `f4baf6bb…671e152`）。
- **2026-12-19 UI 精修 + 附件标签样式 + 全站弹窗从触发点展开（v0.11.0）**：
  - 项目详情：去掉编号列（8 列：`# / 状态 / 模块 / 提示词内容 / 提炼总结 / 使用工具 / 使用模型 / 操作`，编号不在列表与弹窗显示，数据层只读保留）；模块列 `224 → 150px`；使用工具/使用模型列宽不变，单行编辑弹窗 `880 → 293px` 且去掉默认占位提示；操作列只保留「更多」（详情 / 编辑 / 删除，详情在编辑上方）；编辑弹窗 880px 字段与列对齐；无横向滚动条。
  - 网站链接集合详情：去掉编号 / 分类 / 标签三列（分类、标签从类型 / 接口 / 数据表彻底移除，云迁移 `scripts/migrations/2026-12-19-website-links-drop-category-tags.sql`，本地加载与导入自动清理旧键，`PATCH category/tags` 400，删除 `WebsiteTagsInput.tsx`）；网站链接列单行显示、悬停下划线、点击直接打开；数据卡片单行；无横向滚动条；编辑弹窗 880px 与列对齐。
  - 桌面内嵌浏览顶栏：48px，左侧 15px 纯地球图标 + 名称 + 状态（不显示网址）；外链 / 刷新 / 关闭均无边框纯图标按钮（关闭无文案）；顶栏铺满并预留系统窗口按钮区（Windows/Linux 右 138px、macOS 左 72px）。
  - 弹窗原点：新增 `src/lib/dialogOrigin.ts`（全局指针 / 键盘起点写入 `:root --pd-origin-dx/dy`）+ `index.css` `v-dialog-*` 关键帧（合并居中平移并从触发点展开、关闭回缩），覆盖所有 Radix Dialog 与自建弹窗。
  - 附件标签：`[data-attachment]` 内边距 `2px 8px → 2px`，`vertical-align: baseline → text-bottom`，标签底边与同行文字底部对齐（P-01-style 断言）。
  - 验收：verify-project-detail 54/54、verify-website-links 57/57、verify-modal-files 60/60、verify-desktop-website 9/9、verify-desktop 源码 29/29、verify-client 19/19、verify-theme-client 45/45、安装包验收 33/33；验收文档 `docs/验收/2026-12-19-UI精修-验收文档.md`。产物 `release/AI创作工作栈-Setup-0.11.0-x64.exe`（122,152,843 字节，sha256 `76bb1da6…46a88ad4`）、`release/AI创作工作栈-0.11.0-amd64.deb`（126,560,816 字节，sha256 `5d852496…c4244`）。
- **2026-12-18 资源 › 网站链接 + 编号只读 + 状态下拉重写（v0.10.0）**：
  - 一级菜单在「AI项目」下新增「资源」，二级「网站链接」→ `/websites`「我的网站链接」集合看板（新建集合 / 分组、拖拽分组与排序、搜索、集合信息 / 编辑 / 删除，结构与「AI编程项目」对齐，项目 → 集合、提示词 → 网站链接文案对齐）；集合详情 `/websites/:id` 表头严格为 `# | 编号 | 登录状态 | 名称 | 分类 | 标签 | 网站链接 | 账号密码 | 操作`，单元格自动保存弹窗（登录状态 / 分类 293px 紧凑列表，名称 / 标签 / 网址 880px）、拖拽排序、详情 / 编辑 / 删除、标签建议。
  - 数据层新增 `website_groups` / `website_collections` / `website_links` 三表（本地 `db.json` + `/api/website-*`，云端 `data.cloud.ts` / `schema.ts` / `scripts/migrations/2026-12-18-website-links.sql` 同签名）：写入时生成 `did`（`wgrp_` / `wcol_` / `wlnk_` + 24 hex）与业务编号（`WG-` / `WC-` / `WL-`），唯一性校验落库；规范化对自身编号做幂等判定（修复导入/重载时编号被重排的缺陷）；删除集合级联删链接、删除分组集合置空；整库导出 / 旧备份导入 / 缺 did/code 导入均规范化。
  - 账号密码列：独立居中管理弹窗（默认 password + 眼睛显示切换、保存 / 取消 / 清除），列表与详情永远只显示 `••••••••`，不参与搜索；服务端长度与类型校验，密码不 trim。
  - 打开网站：按钮旁弹出「直接打开 / 在默认浏览器中打开」；浏览器宿主「直接打开」禁用并说明需桌面客户端，默认浏览器走 `window.open(..., 'noopener,noreferrer')`；桌面客户端「直接打开」在全屏弹窗内用 Electron `WebContentsView` 内嵌浏览（非 iframe），`persist:website-links` 分区保存 Cookie / localStorage，关闭重开与重启客户端后保持登录；同源登录页自动填写账号密码并提交、最多 3 次、跨源登录页绝不注入；自动登录成功回写「登录态正常」，检测到登录页且原为「登录态正常」回写「登录态失效」。
  - 同步收紧提示词表格：编号列只读（无双击、无铅笔、无编辑弹窗、`PATCH code` 返回 400），「编辑提示词」弹窗移除编号输入框（编号在标题下说明展示），状态字段改为 Radix Select（表面/边框/阴影令牌，明暗模式一致，不使用原生 `<select>`）。
  - 验收：`verify-website-links` **56/56**（API / 权限隔离 / 看板 / 表格 / 凭据 / 打开网站 / 导入导出 / 双语 / 提示词编号与下拉）、`verify-desktop-website` **9/9**（真实 Electron + 本地测试站点：自动登录、跨源不注入、视图对齐、关闭重开与重启持久化、外链 dry-run）、回归 `verify-project-detail` 52/52、`verify-modal-files` 59/59、`verify-client` 19/19、`verify-theme-client` 45/45、`verify-desktop` 源码 29/29；安装包已重打并验证 **33/33**：`release/AI创作工作栈-Setup-0.10.0-x64.exe`（122,153,417 字节，sha256 `9a412da9…2298c80b`）、`release/AI创作工作栈-0.10.0-amd64.deb`（126,563,374 字节，sha256 `962faaef…0f79afd9`，ar 归档含 `data.tar.gz` 且 app.asar 内含 `website-browser.mjs`）；证据 `docs/验收/验收结果-2026-12-18-网站链接.json`、`docs/验收/验收结果-2026-12-18-桌面网站链接.json`、`docs/验收/验收结果-2026-12-18-桌面安装包.json`、`docs/验收/网站链接-01..08-*.png`，验收文档 `docs/验收/2026-12-18-资源-网站链接-验收文档.md`。打包清单修复：`release.mjs` 的 `files` 改为 `['**/*']` 并视 `stage.mjs` 暂存目录为唯一真源——此前枚举清单漏掉 `website-browser.mjs`，导致安装版主进程启动即失败（源码 / 开发模式不受影响）。
- **2026-12-18 文件标签点击定位（v0.9.0）**：文件标签的信息浮层末尾新增「点击标签打开所在文件夹并选中该文件」提示；点击标签时阻止链接跳转并请求 `POST /api/files/:id/reveal`，服务端按附件记录 `storage_path` 解析出数据目录内的绝对路径、确认文件存在后交给系统文件管理器定位（Windows `explorer.exe /select,"<path>"`、macOS `open -R`，Linux 打开所在目录），失败 toast 明确报错；`PD_REVEAL_DRY_RUN=1` 供自动化验收只校验不弹窗。连带修复 Windows 上 explorer 定位失效：必须手写 `/select,"<路径>"`（交给 Node 自动加引号会让 explorer 退回「文档」目录）并关闭 `windowsHide`（否则新窗口被隐藏），修正后本机实测新开 `files - File Explorer` 窗口指向 `projects/12/files` 并选中文件。验收：verify-modal-files **59 / 59**（文件标签点击请求断言 + 定位接口校验）、verify-project-detail 52/52、verify-client 19/19、verify-theme-client 45/45、桌面源码 29/29、安装包 33/33；产物 `release/AI创作工作栈-Setup-0.9.0-x64.exe`（122,132,878 字节，sha256 `803a7983…c2994cb`）、`release/AI创作工作栈-0.9.0-amd64.deb`（126,529,338 字节，sha256 `778d8b0d…f8cad7ea`）。
- **2026-12-18 弹窗统一居中 + 富文本粘贴文件落盘标签化（v0.8.0）**：项目详情提示词列表的单元格编辑弹窗（模块 / 提示词内容 / 提炼总结 / 使用工具 / 使用模型）、提示词详情、行操作菜单与删除确认、记事本弹窗、编辑提示词弹窗、后台弹窗全部改为视口上下左右居中显示；富文本粘贴（Ctrl+V / 右键粘贴 / 拖入）识别截图与文件，落盘到项目专属文件夹（`<dataDir>/projects/<项目id>/files/`，全局记事本 `<dataDir>/global/files/`），`prompt_files` 只存元数据（`did` / 业务编号 / 存储路径 / 创建与更新时间，写入时校验唯一性），正文以 `<a data-attachment href="/api/files/:id/raw">存储文件名+后缀</a>` 标签呈现，图片标签悬停显示缩略图、点击弹出原图弹窗（Esc / 点遮罩 / 关闭按钮，不误关下层弹窗），文件标签悬停显示类型 / 大小 / 编号等信息且无点击事件；旧 base64 附件读取与备份导入时自动物化到项目文件夹，删除项目 / 提示词 / 附件 / 记事本按记录引用清理文件，导出备份内嵌附件文件；连带修复主题快速切换竞态（函数式更新读最新队列值）与验收脚本卸载参数补 `/currentuser`（与 `/S /currentuser` 安装对称）。验收：新增 verify-modal-files 58/58（弹窗居中 + 粘贴落盘 + 标签交互 + 权限隔离 + 导入导出 + 删除清理），回归 verify-project-detail 52/52、verify-client 19/19、verify-theme-client 45/45、桌面源码 29/29、安装包 33/33；验收文档 `docs/验收/2026-12-18-弹窗居中与富文本文件粘贴-验收文档.md`，证据 `docs/验收/弹窗-01..03`、`粘贴-01..04`；产物 `release/AI创作工作栈-Setup-0.8.0-x64.exe`（122,132,154 字节，sha256 `6cb1aba9…933638bb`）、`release/AI创作工作栈-0.8.0-amd64.deb`（126,527,652 字节，sha256 `dc70b26c…74d4e2ab`）。
- **2026-12-18 全站双语补齐 + 窗口按钮透明底（v0.7.0）**：业务与后台页面（项目详情、提示词表格/编辑弹窗/详情、富文本编辑器、数据与备份、云端导入、平台总后台全部页面、登录/注册/路由守卫、错误边界）全部接入 `tr()` 词典，英文模式下运行时逐页扫描界面中文残留为 0；窗口右上角最小化/最大化/关闭按钮底色改为 `rgba(0,0,0,0)`，让页面（含登录弹窗毛玻璃）透上来，悬停高亮仍由系统绘制。源码桌面 29/29、安装包 33/33、回归 19/19 + 45/45 + 52/52；产物 `release/AI创作工作栈-Setup-0.8.0-x64.exe`（122,127,761 字节，sha256 `769666d4…d4fb6ae0`）、`release/AI创作工作栈-0.8.0-amd64.deb`（126,521,064 字节，sha256 `b5d5d0b2…736cbd52`）。
- **2026-12-18 产品改名 + 记事本删除修复（v0.6.2）**：产品名统一为「AI创作工作栈」（英文 AI Creation Workstack），安装包/客户端 exe/快捷方式/PE ProductName/界面标题同步；修复分组与记事本删除路由遗漏 `req` 参数导致的 `req is not defined`；记事本模块全部文案与提示条接入中英切换。源码桌面 29/29、安装包 33/33、项目详情回归 52/52；产物 `release/AI创作工作栈-Setup-0.6.2-x64.exe`（122,121,040 字节，sha256 `93d96ff2e0d532ea839142dd90c0a3d1690d46082c09545fac60abbd87473b86`）、`release/AI创作工作栈-0.6.2-amd64.deb`（126,514,734 字节，sha256 `13868b70baa432c95be31b72cda079b16a1beefa49de2b9e440362388a5ad66a`）。
- **2026-12-18 v0.6.1 后台搜索框修复**：管理后台 `.input` 的 `px-2.5` 覆盖了图标占位用的 `pl-8`，新增 `.padmin-root .input.input-icon-left { padding-left: 34px; }` 并应用到用户账号 / 项目统计 / 提示词搜索框；实测输入框左内边距 34px、图标右缘与文字起点间隔约 11px。源码验收 29/29、安装包 33/33；产物 `release/AI创作工作栈-Setup-0.6.2-x64.exe`（sha256 6d66053f…e0f1e8ee）、`release/AI创作工作栈-0.6.2-amd64.deb`（sha256 cfc41aba…be2a0a4e）。
- **2026-12-18 登录门槛、后台账号统计与导航修正（v0.6.0）**：
  - 首次进入客户端弹出不可关闭的居中登录弹窗，背景毛玻璃模糊可见；邮箱验证码回显自动填入输入框，或点击 Google / Microsoft 正式图标按钮直接以本机账号登录；
  - 本地账号/会话/按账号数据隔离落地（首个账号接管旧数据并成为管理员，后续账号独立）；`/admin` 本地可用，导航只保留运营概览 / 用户账号 / 项目统计，只统计账号、账号项目数与每个项目提示词数量，不读取提示词内容；
  - 「数据与备份」提为一级菜单（设置上方），移除顶栏重复按钮；后台顶栏窗口按钮区域同步为白色；
  - 验收：verify-desktop 源码 29/29、安装包 33/33；回归 verify-client 19/19、verify-theme-client 45/45、verify-project-detail 52/52；
  - 产物：`release/AI创作工作栈-Setup-0.6.2-x64.exe`（sha256 546e1a52…c9bf246）、`release/AI创作工作栈-0.6.2-amd64.deb`（sha256 b2e40216…ee1e0509）；文档 `docs/验收/2026-12-18-登录门槛与后台账号统计-验收文档.md`。
  - 未完成：全站逐页双语（项目详情/提示词表格/记事本/数据与备份/页面模版及后台自身）仍在后续轮次继续，已完成的设置页+外壳+我的项目见上一轮记录。
- **2026-12-18 设置独立一级菜单与语言模块（v0.5.0）**：
  - 「设置」从「页面模版」移出成为一级独立菜单（`/settings`，旧地址 `/demo/settings` 重定向），页面模版只剩 4 个模板页；面包屑只有「设置」；
  - Appearance 中 Theme 下方新增 Language 模块，仅中文 / English 两项，默认中文（`<html lang="zh-CN">`、未写存储也是中文）；切换即时生效并持久化到 `localStorage['vantage-language']`，刷新保持；
  - 设置页 5 个标签页与全部面板、侧栏导航、面包屑、顶栏动作随语言切换（业务页固定中文暂未逐句英文化，见验收文档边界）；
  - `verify-desktop.mjs` 源码 22/22、安装包 26/26；回归 `verify-client` 19/19、`verify-theme-client` 45/45、`verify-project-detail` 52/52；
  - 产物：`release/AI创作工作栈-Setup-0.6.2-x64.exe`（116.5 MB，sha256 7975c3cb…f210b0）、`release/AI创作工作栈-0.6.2-amd64.deb`（120.6 MB，sha256 9ea4af71…6b9970）；
  - 证据：`docs/验收/验收结果-2026-12-18-设置与语言-*.json`、`设置-05/06-*.png`、`docs/验收/2026-12-18-设置独立菜单与语言切换-验收文档.md`。
- **2026-12-18 UI 精修与品牌改名（v0.4.0，历史）**：
  - 产品名统一为「AI创作工作栈」，副标题「AI创作资源管理」；窗口改为 OpenFilm 同款自绘顶栏（36px、只显示产品名、与内容区无间距、系统按钮按主题着色），侧栏、登录页、后台与安装包 / 快捷方式 / PE ProductName 全部对齐；
  - 侧栏：宽度 185/48（原 264/68），去掉一级分组图标与选中项左侧青绿竖条；顶级「工作区」标题移除；二级菜单「AI编程项目」、一级「页面模版」；
  - 顶栏收起按钮改为 shadcn `Button ghost icon-sm` + `PanelLeft`；面包屑去掉租户名，`AI项目 › AI编程项目`（详情页多一级 `项目详情`），可点击、悬停提亮；
  - `verify-desktop.mjs` 源码模式 15/15、安装包模式 19/19（中文 PE 名、`AI创作工作栈.exe`、卸载程序、桌面 / 开始菜单快捷方式、静默安装 / 卸载、页面 / 原生桥 / 备份 / 主题同步），控制台 0 错误；
  - 回归：`verify-client.mjs` 19/19、`verify-theme-client.mjs` 45/45、`verify-project-detail.mjs` 52/52；
  - 产物：`release/AI创作工作栈-Setup-0.4.0-x64.exe`（116.5 MB，sha256 86797646…562173ad）、`release/AI创作工作栈-0.4.0-amd64.deb`（120.6 MB，sha256 fb0a9f05…d2dc60）；
  - 证据：`docs/验收/验收结果-2026-12-18-UI精修-*.json`、`桌面-*.png`、`docs/验收/2026-12-18-UI精修与品牌改名-验收文档.md`。
- **2026-12-18 桌面客户端（v0.3.0，历史）**：`verify-desktop.mjs` 9/9 + 12/12、回归 19 + 45 + 52；产物为旧名 `PromptDesk-Setup-0.3.0-x64.exe` 与 `PromptDesk-0.3.0-amd64.deb`，详见 `docs/验收/2026-12-18-桌面客户端-验收文档.md`。
- **2026-12-18 色彩体系（openfilm 风格）与本地客户端**：
  - `node docs/tools/verify-client.mjs` 19 项全部通过（数据目录与迁移、runtime 契约、401/Cookie/Origin 校验、无通配 CORS、宿主桥 export/pick/confirm/quit、快照与恢复含安全副本、单实例、端口顺延、未构建保护）；
  - `node docs/tools/verify-theme-client.mjs` 45 项全部通过（明/暗令牌值、三级表面、主按钮墨色、导航青绿强调条、表格/弹窗层级、对比度 浅色主文 17.04 / 弱文 5.74、深色主文 14.30 / 弱文 4.88、旧靛蓝/紫色残留 0、`vantage-accent` 不再覆盖 `--accent`、`/data` 页与 `/admin` 重定向、控制台 0 错误），截图 `docs/验收/色彩-*.png`；
  - `node docs/tools/verify-project-detail.mjs`（走 `PD_VERIFY_PREFIX=回归-`）52 项全部通过（深色背景断言更新为新令牌，`/admin` 断言改为重定向到 `/data`）；
  - 一键启动实测：Node 检查 → 过期构建自动重建 → 启动宿主（42433）→ 旧数据复制到 `C:\Users\PC\.promptdesk\data`（14 项目 / 17 提示词 / 9 记事本 / 3 分组，源文件保留）→ `client:quit` 后 runtime 清除、端口释放；
  - 详见 `docs/验收/2026-12-18-色彩体系与客户端-验收文档.md` 与 `docs/验收/验收结果-2026-12-18-*.json`。
- 2026-12-18 项目详情与框架优化：`node docs/tools/verify-project-detail.mjs` 52 项断言全部通过（标题关闭保存、弹窗拖拽与后端持久化、新增默认内容弹窗、模块弹窗 293px 与两行输入、列宽、状态列、左右卡片框架与唯一收起按钮、顶部提示条），控制台 0 错误；详见 `docs/验收/2026-12-18-项目详情与框架优化-验收文档.md`。
- 注册（真实邮箱验证码）、登录、会话刷新恢复：通过
- 项目创建 / 打开 / 提示词新增：通过
- 单元格双击编辑（模块 / 内容 / 提炼总结 / 工具 / 模型，富文本带加粗）+ 刷新后仍在：通过（数据库核对 `PM-0001`）
- 自动保存：停顿后 1.9s 内落库、连续输入 12s 内产生 8 次 PATCH、按 Esc 关闭时把最后一次输入 flush 下去（实测）
- 拖拽排序：序号列可抓（cursor: grab），拖动后 DOM 顺序与 `sort_order` 同步；`reorder_prompts` 一次 RPC 完成
- 最大化：1600×900 视口下四边均为 44px；输入框聚焦无外发光（`box-shadow: none`）
- 附件：一次粘贴 zip + svg + pdf，三枚胶囊全部插入（240 KB / 12 KB / 180 KB），1.8s 自动保存；下载回来 Blob 大小与源文件一致（245760 字节）
- 底部新增按钮：位于最后一行下方 16px、与表格左缘对齐，点击后行数 1 → 2
- 工作台只显示本人项目，后台可跨租户查看：通过（同一管理员账号两种范围分别断言）
- 内容区横向铺满（1600 视口下表格 1264px = 内容区宽度）、行/按钮圆角 7px：通过
- 首屏：冷启动 1.5s（两次云往返）、二次进入 0.46s（本地快照先渲染 + 后台校验）
- 删除二次确认位于删除项左侧：`confirm.right(1228) ≤ item.left(1236)`：通过
- 跨租户读取 / 修改 / 删除：`foreignVisible=false`、`affected=0/0`：通过
- 停用租户：登录拦截、页面拦截、写入 0 行：通过
- 平台后台：概览计数、租户停用 + 原因、审计落库：通过
- `npm run build`：通过

## 已知边界

- 平台管理员没有 UI 授权入口，只能按上面的 SQL 维护（见 `docs/系统开发负债记录.md` D-20）；该后台只在云端模式存在
- 演示看板现更名为「页面模版」，仍使用 mock 数据（按需求保留），不要把其中的数字当真实指标
- 桌面安装包当前**未做代码签名 / 公证**（无 Windows 代码签名证书与 Apple Developer ID）：SmartScreen / Gatekeeper 会有一次提示；
  暂无自动更新器（electron-updater），升级需重新下载安装包覆盖安装（数据目录保留）
- macOS 的 dmg/zip 只能在 macOS 上构建（本机为 Windows，未在本地产出，需 macOS 主机或 CI）；Linux AppImage 只能在 Linux 上构建；
  Linux `.deb` 已在本机用内置 `deb.mjs` 产出；自动更新与签名不在本轮范围
- 验收脚本入库存于 `docs/tools/`（`verify-client.mjs`、`verify-theme-client.mjs`、`verify-project-detail.mjs`、`verify-modal-files.mjs`、`verify-website-links.mjs`、`verify-desktop.mjs`、`verify-desktop-website.mjs`），仍未引入单元测试框架
- 网站链接自动登录为同源通用表单识别（可见密码框 + 账号输入框 + 提交，最多 3 次），不处理跨域 SSO / 验证码 / 两步验证；这类站点在内嵌视图手动登录后登录态仍持久化
- 内嵌浏览是桌面客户端原生能力；浏览器宿主（一键启动.bat / 开发预览）中「直接打开」禁用并说明原因（浏览器同源策略下不做假 iframe 内嵌）
- 账号密码按本机单机版 `db.json` 明文存储（与其它本地数据一致，备份包含）；云端模式由 RLS 隔离租户，生产启用前应结合密钥托管方案评估

## AI编程项目（卡片看板）

- 三列网格（`lg` 起三列，窄屏两列 / 单列），每张卡片显示名称、描述、提示词数量与更新时间。
- **拖动卡片左上角的字母块**（hover 变抓手）可以调整项目顺序；拖进分组容器即完成分组，拖回「未分组」即取消分组。
- **新建分组**会生成一个带标题栏的背景框；标题栏可拖动调整分组之间的先后，右侧菜单可重命名 / 删除。
- 删除分组不会删项目：`projects.group_id` 由外键置空，项目回到「未分组」。
- 所有拖拽结果一次提交（`arrange_projects` RPC 整表写 `group_id + sort_order`），失败整体回滚。
- 搜索时列表变扁平、禁用拖拽——过滤后的下标与全量顺序不对应，放开必然串位。

## 资源 › 网站链接

- **我的网站链接**（`/websites`）：卡片看板 + 分组 + 拖拽 + 搜索，结构与「AI编程项目」对齐；术语为 集合 / 网站链接（新建集合、新建分组、集合信息、编辑集合、删除集合）。
- **集合详情**（`/websites/:id`）：表格 `# | 登录状态 | 名称 | 网站链接 | 账号密码 | 操作`（2026-12-19 起列表不再显示编号、分类、标签；分类/标签字段已从界面、接口、数据表彻底删除，`PATCH category/tags` 返回 400，本地加载 / 导入自动清理历史残留键，云迁移见 `scripts/migrations/2026-12-19-website-links-drop-category-tags.sql`）。
  - 编号仍由服务端只读生成（`did` / `WL-0001` 递增、`PATCH code` 400），但界面（列表、详情、编辑、删除确认弹窗）一律不展示。
  - 登录状态：未登录 / 登录态正常 / 登录态失效（胶囊圆点，双击 293px 紧凑列表点选即保存）。
  - 名称 / 网站链接单元格双击编辑：名称 293px（单行，与登录状态同宽）、网站链接 880px；新建一行默认打开「网站链接」弹窗；编辑弹窗字段顺序与列对齐（登录状态 / 名称 → 网站链接 → 账号 / 密码），不再有编号 / 分类 / 标签。列表按 `sort_order` 倒序（最新创建在最上），序号列顶部为最大号。
  - 网站链接列表：搜索框在页头右侧、「新增网站链接」按钮左侧（190px）；列表下方不再有新增按钮；新建行落在最上方。单元格单行显示（超出省略）；悬停出现下划线，点击与操作列「打开网站 → 直接打开」同一逻辑——桌面客户端打开全屏内嵌浏览弹窗，浏览器宿主提示「内嵌浏览需要桌面客户端」（不打开外部浏览器、不打开编辑弹窗）；双击单元格留白区才进入网址编辑；只接受 http / https，缺协议自动补 `https://`，非法地址在单元格弹窗内报错并阻止关闭。
  - 所有数据卡片内容单行显示，列宽全部可收缩（`minmax(0, …)`），表格不出现横向滚动条。
  - 账号密码：操作列左侧；双击打开管理弹窗，保存 / 取消 / 清除；列表永远遮罩 `••••••••`，不参与搜索。
  - 操作：`打开网站 ▾`（直接打开 / 在默认浏览器中打开）+ `⋯`（详情 / 编辑 / 删除）。
- **桌面内嵌浏览**：`desktop/website-browser.mjs` 用 Electron `WebContentsView`（视图挂 `desktop/embedded-preload.cjs`：补 Google Chrome brand / `chrome.loadTimes|csi|app`、关闭平台认证器探测，Google 登录可用） 在弹窗占位区域承载真实 Chromium 页面（`persist:website-links` 持久化分区）；同源登录页自动填写并提交，最多 3 次；跨源登录页不注入；状态回写到行登录状态。浏览器宿主中「直接打开」禁用并提示需桌面客户端。全屏弹窗顶栏 36px（与原生标题栏同一高度，取主进程 `titleBarHeight`）：左侧小号地球图标 + 名称 + 状态（不显示网址），右侧外链 / 刷新 / 关闭均为纯图标按钮（无背景与边框、关闭无文案）；顶栏铺满窗口顶部并预留原生窗口按钮区域（Windows/Linux 右 160px，含 22px 安全间隙避免误点系统最小化；macOS 左 72px），整条可拖动；原生最小化/最大化/关闭按钮无法移到弹窗下方（系统 overlay 恒在最上层），因此在三个图标按钮右侧加一条浅色竖分割线 `w-px h-4 bg-line`（高 16px 与图标等高，仅 Windows/Linux 桌面显示），与系统窗口按钮区分隔。
- **数据**：`website_groups` / `website_collections` / `website_links`，均带 `did`、`code`、`created_at`、`updated_at`；写入时生成并查重。云表迁移见 `scripts/migrations/2026-12-18-website-links.sql`。

## 部署

**线上地址**：<https://promptdesk-56215.app.workbuddy.host/?sharecode=UPK3TDTJT7>（总后台 `/admin`）

线上实例跑的是**同一套宿主**，只是运行形态不同（见 `server/local-server.mjs` 的 `publicMode`）：页面公开、数据由账号会话与 owner 隔离保护，`/host/*`（桌面原生能力）关闭。

- **站点应用**：`wbapp_S91GeKFC3fPJfpU9y72Xn6`（域名 `promptdesk-56215`）。
- **发布目录**：`D:/my_projects/ai-coding-workbench-online`（本目录 `ashboard01` 已被平台绑定到另一个账号的旧应用，发布恒报 `SITES_ACCOUNT_MISMATCH`，故用独立副本发布）。
  - 副本由 `node scripts/publish-copy.mjs` 生成：只带运行所需源码（排除 `node_modules`/`dist`/`release`/`desktop/.release`/`data`/`docs`/`.workbuddy`）。
  - 改了源码要**重新生成副本**再发布，不要直接改副本（两份会漂移）。
- **运行时**：`scripts/production.mjs`（`dist` 缺失才构建）→ `server/public-server.mjs`（首启写入 `server/seed/db.seed.json`，数据落在 `PD_HOME/data/db.json`）。
- **启动命令**（平台 `startCmd` 单条，不依赖 shell）：

```
npm install --no-audit --no-fund --include=dev
node scripts/production.mjs
```

之所以用 Node 入口而不是 `npm run build && node …`：平台的 `startCmd` **不经过 shell 展开**，`&&` 不会被解释成两条命令；`scripts/serve.mjs`（`vite preview` 静态服务）只在「纯静态 + 云端数据库」形态下使用，不带后端 API。

- **初始数据**：`server/seed/db.seed.json` 由 `node scripts/build-cloud-seed.mjs` 生成（内置管理员拥有 14 个种子项目），仅在数据目录为空时写入，不覆盖已有数据。
- **云服务与站点是两个应用**：云服务激活在 `wbapp_R02ysNJWC26WbRQyuQ6kHr`（`promptdesk-76162`，未参与当前线上实例），`src/cloud/config.ts` 指向它。线上跑本地模式，不读该配置；切 `LOCAL_MODE=false` 前必须先把两者统一（见 `config.ts` 注释）。

`base` 必须是 `/`：相对 `./` 在 `/projects/1` 这类深层路由刷新时会把 assets 解析到 `/projects/assets`，直接 404。

**懒加载失败的兜底**：`main.tsx` 监听 `vite:preloadError`，失败时自动整页重载一次（30 秒节流，避免产物真缺失时死循环）；
`ErrorBoundary` 区分「分块加载失败」与「渲染报错」，前者主按钮是「重新加载页面」——对已失败的 `React.lazy` 按「重试」是无效的。

**数据源按模式分开**：本地客户端模式（`LOCAL_MODE = true`）数据在 `~/.promptdesk/data/db.json`，不连云数据库；
云端模式（`LOCAL_MODE = false`）本地开发与线上连的是同一个云数据库（`src/cloud/config.ts` 的 endpoint 就是线上域名）。

## 项目详情页

- 顶部只有项目名称与「新增提示词」按钮（面包屑与描述/时间等元信息已移除，集中到项目信息弹窗）。
- **项目信息**：项目卡片「更多 → 项目信息」弹出，含描述、提示词数量、所属分组、创建/更新时间。
- **记事本**：搜索框下方的分组式容器，可创建多个自定义命名的富文本便签；标签右侧三点菜单支持重命名/删除（删除连续三次确认），标签可拖动排序；点标签向下弹出编辑器，自动保存节拍与单元格弹窗一致（900ms 防抖 + 10s 心跳 + 关闭前 flush）。
- 记事本分两类：**项目记事本**（属于某个项目）与**全局记事本**（`project_id = null`，入口在顶栏「全局记事本」）。
  两者共用同一个组件与交互；项目内记事本的三点菜单可「转为全局记事本」。
- 数据存在 `data/db.json` 的 `project_notebooks` 数组里；读取失败时容器会如实显示原因，不会静默失败。
- 编辑弹窗固定为**页面水平居中、距顶 32px**（最大化时 inset 44px），自动保存节拍见 `src/lib/autosave.ts`。
- 标题内联编辑纳入「关闭前 flush」：改完标题未失焦直接点弹窗外，弹窗关闭前会先提交标题；保存失败留在弹窗并保留草稿。
- 弹窗右 / 下 / 右下角可拖拽调整大小（透明热区、`col-resize` / `row-resize` / `nwse-resize`，不改边框与圆角）；
  尺寸落库 `project_notebooks.panel_width / panel_height`（后端校验 420–2400 / 240–2000 的整数或 null），下次打开按保存值恢复并受当前视口约束。
- 模块间距统一收紧（`space-y-3`），标题到搜索框实测 28px。

## 运行方式：双模式（本地单机版 / 云端 SaaS 版）

一套代码两种形态，开关在 `src/local-mode.ts`。详细对照见 `docs/双模式说明.md`。

```ts
export const LOCAL_MODE = true;   // true = 本机单机；false = 云端多租户 SaaS
```

### 本地客户端（当前默认）

**数据只存在本机客户端目录 `~/.promptdesk`，不依赖云服务、不依赖账号。**

```
方式 A（推荐）：安装 release/ 下的桌面包 → 开始菜单 / 桌面「AI创作工作栈」→ 独立桌面窗口
方式 B（免安装）：双击 一键启动.bat → 宿主自动打开浏览器 http://127.0.0.1:42433/
两种方式共用同一数据目录与 /data「数据与备份」页（备份 / 恢复 / 导入 / 客户端信息 / 关闭服务）
```

一个进程（`server/local-server.mjs`）同时提供界面、数据与原生能力：

| 部分 | 位置 | 说明 |
|---|---|---|
| 界面 | `dist/`（`npm run build` 产物） | 静态文件 + SPA fallback；预加载 `native-web.js` 暴露 `window.promptdeskNative` |
| 数据 API | `server/local-api.mjs` | `/api/*`，JSON 文件存储 + 原子写 |
| 原生能力 | `server/host-api.mjs` → `/host/invoke` | `client:hello / reveal / export-backup / pick-backup / confirm-import / quit` |
| 数据文件 | `~/.promptdesk/data/db.json` | 首次启动从仓库 `data/db.json` 复制（源文件保留） |
| 每日快照 | `~/.promptdesk/data/backups/db-YYYY-MM-DD.json` | 每天首次写入时自动生成，保留最近 14 份 |
| 运行登记 | `~/.promptdesk/runtime.json` | pid / port / origin / key（单实例探测 + 启动器复用入口） |

**身份**：`LOCAL_MODE = true` 时没有登录——会话固定为本机用户，侧栏头像菜单提供「数据与备份 / 导出数据备份」。

**备份与恢复**：优先在客户端 `/data` 页操作（无需重启）：按天快照恢复、从备份文件导入、导出到自选路径；
覆盖前会自动留安全副本。离线恢复：`npm run restore-backup -- --list`、`npm run restore-backup -- --file db-2026-12-18.json`
（恢复前会把当前数据另存为 `db.before-restore-<时间戳>.json`，恢复后需重启客户端）。

**迁移旧数据**：`/data` →「从云端导入旧数据」（`/import`），用原来的云端账号登录一次，把项目、提示词、分组、附件整包读入本机。导入是覆盖式的，页面会先警告并留安全副本。

**开发**：`npm run dev` 同时起数据服务（42435）与 Vite（42433，已把 `/api` 与 `/host` 代理过去）；与客户端共用同一套契约。

### 云端 SaaS 版

把 `LOCAL_MODE` 改成 `false` 后重新 `npm run build` 即可——云端实现（`src/cloud/data.cloud.ts`、
`data.types.ts`）一直随仓库维护，不需要还原任何文件；`/admin` 恢复为平台总后台。发布与商业化前置条件见
`docs/双模式说明.md`（其中「建表 `project_notebooks`」与「应用归属账号」是当前两个硬阻塞）。
