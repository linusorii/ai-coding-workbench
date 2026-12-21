/**
 * 官网落地页文案字典（默认英文，可切换中文）。
 *
 * 约定：
 *   · HTML 的静态文本写英文（无 JS 时也是英文默认态），每个可翻译元素带 `data-i18n="key"`；
 *   · 运行时由 main.ts 按字典整体替换为当前语言，动态文案（版本号/状态）走同一份字典；
 *   · 产品名在两种语言下各自本地化（EN: AI Creation Workstack / ZH: AI创作工作栈）。
 */
export type Lang = 'en' | 'zh';

export const DEFAULT_LANG: Lang = 'en';
export const LANG_STORAGE_KEY = 'pd-landing-lang';

const EN = {
  'meta.title': 'AI Creation Workstack — A local-first AI creation workspace',
  'meta.description':
    'AI Creation Workstack is a local-first desktop client: organize prompts by project, manage website links and accounts in one place, and capture notes as they come. Available for Windows and macOS, with data always stored on your own computer.',

  'brand.home': 'AI Creation Workstack home',
  'brand.name': 'AI Creation Workstack',

  'nav.features': 'Features',
  'nav.privacy': 'Data & privacy',
  'nav.download': 'Download',
  'nav.label': 'Main navigation',
  'nav.cta': 'Download client',
  'lang.label': 'Language',

  'hero.eyebrowSuffix': ' · A local-first AI creation workspace',
  'hero.h1a': 'Put your AI work',
  'hero.h1b': 'into one workbench.',
  'hero.lede':
    "Keep prompts organized by project, manage website links and accounts in one place, and jot down ideas as they come. AI Creation Workstack gathers the AI resources scattered across chat logs and bookmarks into a desktop client that's ready the moment you open it — your data always stays on your own computer.",
  'hero.downloadWin': 'Download for Windows',
  'hero.downloadMac': 'Download for macOS',
  'hero.metaPlatforms': 'Windows 10 / 11 · macOS 12 or later',
  'hero.metaIntelPrefix': 'On an Intel Mac? Get the',
  'hero.metaIntelLink': 'Intel build',

  'mock.brand': 'AI Creation Workstack',
  'mock.nav1': 'AI coding projects',
  'mock.nav2': 'Website links',
  'mock.nav3': 'Data & backup',
  'mock.nav4': 'Settings',
  'mock.heading': 'My projects',
  'mock.stats': '14 projects · 17 prompts',
  'mock.card1': 'Copywriting assistant',
  'mock.card2': 'Design inspiration',
  'mock.card3': 'Weekly reports & summaries',
  'mock.count1': '6 prompts',
  'mock.count2': '4 prompts',
  'mock.count3': '3 prompts',

  'features.kicker': 'Core capabilities',
  'features.h2': 'Designed for AI creation workflows',
  'features.sub': 'From a spark of an idea to a reusable asset, every step has its place.',
  'f1.title': 'Prompts, organized by project',
  'f1.desc':
    'Each project is the boundary of a prompt group. Edit, copy and reorder right inside the table — cards show prompt counts and last-edited time.',
  'f2.title': 'Rich text & attachments',
  'f2.desc':
    "Prompts support tables, attachments and images — pasted and saved instantly. Attachments live in the project's own folder and travel with your backups.",
  'f3.title': 'Website links & accounts',
  'f3.desc':
    'Organize links in collections with passwords always masked; login detection and keep-alive, plus an embedded browser on desktop.',
  'f4.title': 'Project notebooks',
  'f4.desc':
    "Every project comes with its own notebook, and a global notebook is always one click away — ideas you jot down won't get buried in chat.",
  'f5.title': 'Local-first, your data',
  'f5.desc':
    'Data lives in ~/.promptdesk on your machine: one JSON file plus daily snapshots, with full export and import — works offline too.',
  'f6.title': 'Automatic updates',
  'f6.desc':
    'Check for updates inside the app and install with a single restart — only stable releases, never half-baked builds.',

  'privacy.kicker': 'Local-first',
  'privacy.h2a': 'Your data,',
  'privacy.h2b': 'only yours.',
  'privacy.lead':
    'Apart from the notebooks and website links you actively share to the shared pool, nothing leaves this computer. No account lock-in, no cloud dependency.',
  'privacy.check1':
    'Local storage: projects, prompts, website links and notebooks live in ~/.promptdesk',
  'privacy.check2':
    'Daily snapshots: the most recent 14 are kept, so mistakes can be undone',
  'privacy.check3':
    'Take it with you: export the whole database as one JSON file and restore by import',
  'privacy.path.comment1': '# projects, prompts, website links and notebooks',
  'privacy.path.comment2': '# daily snapshots, last 14 kept',
  'privacy.path.comment3': '# project attachments (screenshots & files)',
  'privacy.path.comment4': '# running instance registry',

  'dl.kicker': 'Download',
  'dl.h2': 'Download AI Creation Workstack',
  'dl.sub': 'Pick your platform — installers come straight from the latest stable GitHub release.',
  'dl.retry': 'Retry',
  'dl.badge': 'This device',
  'dl.win.name': 'Windows',
  'dl.win.req': 'Windows 10 / 11 · x64',
  'dl.macArm.name': 'macOS · Apple silicon',
  'dl.macArm.req': 'macOS 12 or later · arm64 (M series)',
  'dl.macX64.name': 'macOS · Intel',
  'dl.macX64.req': 'macOS 12 or later · x64',
  'dl.win.btn': 'Download for Windows',
  'dl.macArm.btn': 'Download for macOS',
  'dl.macX64.btn': 'Download Intel build',
  'dl.file.loading': 'Fetching file name…',
  'dl.file.unavailable': 'Installer unavailable',
  'dl.missing': 'No installer for this platform in the latest release',
  'dl.note':
    'Click to start downloading the installer directly (saved immediately, no GitHub page detour). Links and version follow the latest tagged release on GitHub automatically.',
  'status.loading': 'Checking the latest version…',
  'status.ready': 'Latest version {version} · released {date}',
  'status.readyNoDate': 'Latest version {version}',
  'status.error': "Couldn't fetch the latest version. Download buttons still point to the latest release.",
  'release.latest': 'Latest release',
  'toast.download': 'Starting download: {label}…',
  'label.windows': 'Windows build',
  'label.mac-arm64': 'macOS build (Apple silicon)',
  'label.mac-x64': 'macOS build (Intel)',

  'footer.nav.label': 'Footer navigation',
  'footer.open': 'Open workspace',
  'footer.admin': 'Admin',
  'footer.copy': 'AI Creation Workstack · AI creation resource management',
  'footer.note': 'Download links update automatically from the latest GitHub Release',
};

const ZH: Record<keyof typeof EN, string> = {
  'meta.title': 'AI创作工作栈 — 本地优先的 AI 创作工作台',
  'meta.description':
    'AI创作工作栈是一款本地优先的桌面客户端：按项目沉淀提示词，统一管理网站链接与账号密码，随手记下笔记。支持 Windows 与 macOS，数据始终保存在你自己的电脑上。',

  'brand.home': 'AI创作工作栈 首页',
  'brand.name': 'AI创作工作栈',

  'nav.features': '功能',
  'nav.privacy': '数据与隐私',
  'nav.download': '下载',
  'nav.label': '主导航',
  'nav.cta': '下载客户端',
  'lang.label': '语言',

  'hero.eyebrowSuffix': ' · 本地优先的 AI 创作工作台',
  'hero.h1a': '把 AI 创作资源，',
  'hero.h1b': '收进一个工作栈。',
  'hero.lede':
    '按项目沉淀提示词，统一管理网站链接与账号密码，随手记下灵感——AI创作工作栈把散落在聊天记录与收藏夹里的 AI 创作资源，收进一个打开即用的桌面客户端。数据始终保存在你自己的电脑上。',
  'hero.downloadWin': '下载 Windows 版',
  'hero.downloadMac': '下载 macOS 版',
  'hero.metaPlatforms': 'Windows 10 / 11 · macOS 12 及以上',
  'hero.metaIntelPrefix': 'Intel 芯片 Mac 请下载',
  'hero.metaIntelLink': 'Intel 芯片版',

  'mock.brand': 'AI创作工作栈',
  'mock.nav1': 'AI 编程项目',
  'mock.nav2': '网站链接',
  'mock.nav3': '数据与备份',
  'mock.nav4': '设置',
  'mock.heading': '我的项目',
  'mock.stats': '14 个项目 · 17 条提示词',
  'mock.card1': '产品文案助手',
  'mock.card2': '设计灵感库',
  'mock.card3': '周报与总结',
  'mock.count1': '6 条提示词',
  'mock.count2': '4 条提示词',
  'mock.count3': '3 条提示词',

  'features.kicker': '核心能力',
  'features.h2': '为 AI 创作工作流而设计',
  'features.sub': '从一个想法到一份可复用的资产，每一环都有它该在的位置。',
  'f1.title': '提示词，按项目沉淀',
  'f1.desc':
    '每个项目是一组提示词的边界。表格内直接编辑、复制与拖动排序，卡片上直接看到条目数与最近更新时间。',
  'f2.title': '富文本与附件',
  'f2.desc':
    '提示词支持表格、附件与图片，粘贴即存；附件放在项目自己的文件夹里，随项目一起备份、一起带走。',
  'f3.title': '网站链接与账号',
  'f3.desc':
    '链接按集合管理，密码列恒定遮罩；登录态检测与保活，桌面端还能内嵌浏览目标站点。',
  'f4.title': '项目记事本',
  'f4.desc':
    '每个项目自带记事本，全局记事本随叫随到；随手记下的灵感，不会在聊天窗口里被刷走。',
  'f5.title': '本地优先，数据自持',
  'f5.desc':
    '数据保存在本机 ~/.promptdesk：一个 JSON 文件加按天快照，支持整库导出与导入，离线也能完整使用。',
  'f6.title': '自动更新',
  'f6.desc': '客户端内检查更新，下载完成后一键重启安装；只跟随正式发布，不会把半成品推给你。',

  'privacy.kicker': '本地优先',
  'privacy.h2a': '你的数据，',
  'privacy.h2b': '只属于你。',
  'privacy.lead':
    '除了你主动分享进共享池的记事本与网站链接，其余数据都不会离开这台电脑。没有账号锁定，没有云端依赖。',
  'privacy.check1': '本机存储：项目、提示词、网站链接与记事本都在 ~/.promptdesk',
  'privacy.check2': '按天快照：滚动保留最近 14 份，误操作也能找回来',
  'privacy.check3': '一键带走：整库导出为一个 JSON 文件，换电脑导入即恢复',
  'privacy.path.comment1': '# 项目、提示词、网站链接与记事本',
  'privacy.path.comment2': '# 按天快照，保留最近 14 份',
  'privacy.path.comment3': '# 项目附件（截图与文件）',
  'privacy.path.comment4': '# 运行中实例登记',

  'dl.kicker': '下载',
  'dl.h2': '下载 AI创作工作栈',
  'dl.sub': '选择你的平台，安装包直接来自 GitHub 上最新的正式发布。',
  'dl.retry': '重试',
  'dl.badge': '当前设备',
  'dl.win.name': 'Windows',
  'dl.win.req': 'Windows 10 / 11 · x64',
  'dl.macArm.name': 'macOS · Apple 芯片',
  'dl.macArm.req': 'macOS 12 及以上 · arm64（M 系列）',
  'dl.macX64.name': 'macOS · Intel 芯片',
  'dl.macX64.req': 'macOS 12 及以上 · x64',
  'dl.win.btn': '下载 Windows 版',
  'dl.macArm.btn': '下载 macOS 版',
  'dl.macX64.btn': '下载 Intel 芯片版',
  'dl.file.loading': '正在获取文件名…',
  'dl.file.unavailable': '暂无法获取安装包名称',
  'dl.missing': '当前版本暂未提供该平台安装包',
  'dl.note':
    '点击即开始下载安装包（直接保存，不跳转 GitHub 页面）。链接与版本号自动跟随 GitHub 上最新 tag 的正式发布。',
  'status.loading': '正在获取最新版本…',
  'status.ready': '最新版本 {version} · {date} 发布',
  'status.readyNoDate': '最新版本 {version}',
  'status.error': '暂时无法获取最新版本信息，下载按钮仍指向最新发布',
  'release.latest': '最新版本',
  'toast.download': '已开始下载 {label}…',
  'label.windows': 'Windows 版',
  'label.mac-arm64': 'macOS 版（Apple 芯片）',
  'label.mac-x64': 'macOS 版（Intel 芯片）',

  'footer.nav.label': '页脚导航',
  'footer.open': '打开工作台',
  'footer.admin': '管理后台',
  'footer.copy': 'AI创作工作栈 · AI创作资源管理',
  'footer.note': '下载地址随 GitHub 最新 Release 自动更新',
};

export type MessageKey = keyof typeof EN;

const MESSAGES: Record<Lang, Record<MessageKey, string>> = { en: EN, zh: ZH };

export function isLang(value: unknown): value is Lang {
  return value === 'en' || value === 'zh';
}

/** 取某语言文案并替换 `{name}` 占位符 */
export function translate(lang: Lang, key: MessageKey, vars?: Record<string, string | number>): string {
  let text = MESSAGES[lang][key];
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
  }
  return text;
}
