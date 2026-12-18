import { useSyncExternalStore } from 'react';
import { EN_PHRASES, ZH_PHRASES } from './phrases';

/**
 * 界面语言：仅支持中文（默认）与 English 两种。
 *
 * 与主题 / 密度偏好同一套本机存储层（localStorage），不写云端数据库。
 * 语言切换时同步 <html lang> 与 data-language，供浏览器 / 辅助技术 / 验收脚本读取。
 */

export type Language = 'zh' | 'en';

const STORAGE_KEY = 'vantage-language';

const zh = {
  nav: {
    ai: 'AI项目',
    aiProjects: 'AI编程项目',
    local: '本机',
    dataBackup: '数据与备份',
    templates: '页面模版',
    overview: '运营概览',
    analytics: '分析',
    reports: '报表',
    customers: '客户',
    settings: '设置',
  },
  crumbs: {
    projectDetail: '项目详情',
    importCloud: '从云端导入数据',
    workspace: '工作区',
  },
  topbar: {
    breadcrumb: '面包屑',
    globalNotes: '全局记事本',
    dataBackup: '数据与备份',
    admin: '平台总后台',
    openMenu: '打开菜单',
    closeMenu: '关闭菜单',
    collapseSidebar: '收起侧边栏',
    expandSidebar: '展开侧边栏',
  },
  theme: {
    switchLight: '切换到浅色模式',
    switchDark: '切换到深色模式',
  },
  product: {
    name: 'AI创作工作栈',
    tagline: 'AI创作资源管理',
  },
  common: {
    cancel: '取消',
    retry: '重试',
    close: '关闭',
    save: '保存',
    delete: '删除',
    loading: '加载中…',
    saveFailed: '保存失败',
    deleteFailed: '删除失败',
    loadFailed: '加载失败',
  },
  account: {
    fallbackName: '我的账号',
    localOnline: '本机数据 · 不联网',
    loggedIn: '已登录',
    localClient: '本机客户端',
    admin: '平台管理员',
    tenant: '租户账号',
    exportBackup: '导出备份',
    exportSuccess: '备份已保存到 {path}',
    exportFailed: '导出失败：请确认本地服务正在运行',
    logout: '退出登录',
  },
  projects: {
    title: '我的项目',
    subtitle: '每个项目是一组提示词的边界。共 {projects} 个项目 · {prompts} 条提示词。',
    newGroup: '新建分组',
    newProject: '新建项目',
    searchPlaceholder: '搜索项目名称或描述',
    currentUser: '当前用户：',
    loadFailed: '项目加载失败',
    retry: '重试',
    noMatch: '没有匹配的项目',
    noProjects: '还没有项目',
    noMatchHint: '换个关键词试试，或清空搜索条件。',
    emptyHint: '把同一类开发场景的提示词放进一个项目，之后按项目回看、对比和迭代。',
    createFirst: '新建第一个项目',
    noMatchShort: '没有匹配的项目',
    dragGroupHint: '把项目卡片拖到这里分组',
    ungrouped: '未分组',
    dragOutHint: '把卡片拖出分组即可取消分组',
    groupCount: '{count} 个项目',
    groupCountOne: '1 个项目',
    dragGroupOrder: '拖动调整分组顺序',
    groupActions: '分组操作',
    renameGroup: '重命名分组',
    deleteGroup: '删除分组',
    deleteProjectTitle: '删除项目',
    deleteProjectDesc: '将删除项目「{name}」，以及其中的 {count} 条提示词。此操作不可撤销。',
    deleteGroupTitle: '删除分组',
    deleteGroupDesc: '只删除分组「{name}」，其中的项目会回到「未分组」，项目与提示词都不会被删除。',
    confirmDelete: '确认删除',
    noDescription: '暂无描述',
    dragProject: '拖动调整项目位置 / 分组',
    moreActions: '更多操作',
    projectInfo: '项目信息',
    editProject: '编辑项目',
    deleteProject: '删除项目',
    promptCount: '{count} 条提示词',
    promptCountOne: '1 条提示词',
    promptUnit: '条提示词',
    updatedAt: '更新于 {time}',
    orderFailed: '调整顺序失败',
    groupOrderFailed: '分组排序失败',
    projectDeleted: '项目已删除',
    deleteFailed: '删除失败',
    groupDeleted: '分组已删除，其中的项目回到未分组',
    groupDeleteFailed: '删除分组失败',
    groupRenamed: '分组已重命名',
    groupCreated: '分组已创建，把项目卡片拖进去即可',
    saveFailed: '保存失败',
    editGroupTitle: '重命名分组',
    createGroupTitle: '新建分组',
    editGroupDesc: '只改名字，不影响分组内的项目。',
    createGroupDesc: '分组是卡片列表里的一个容器，用来把同类项目放在一起。',
    groupNameRequired: '请填写分组名称',
    groupName: '分组名称',
    groupNamePlaceholder: '例如：前端 / 数据 / 写作',
    saveName: '保存名称',
    createGroup: '创建分组',
    projectUpdated: '项目已更新',
    projectCreated: '项目已创建',
    editProjectTitle: '编辑项目',
    createProjectTitle: '新建项目',
    editProjectDesc: '修改名称或描述，不会影响项目内的提示词。',
    createProjectDesc: '项目创建后即可在表格中添加提示词。',
    projectNameRequired: '请填写项目名称',
    projectName: '项目名称',
    projectNamePlaceholder: '例如：前端重构 · 代码评审',
    descriptionLabel: '描述',
    descriptionOptional: '（可选）',
    descriptionPlaceholder: '这个项目解决什么问题、提示词大致怎么用',
    saveChanges: '保存修改',
    createProject: '创建项目',
  },
  projectInfo: {
    aria: '项目信息：{name}',
    close: '关闭',
    description: '描述',
    emptyDescription: '暂无项目描述',
    prompts: '提示词',
    countUnit: '{count} 条',
    countOne: '1 条',
    group: '所属分组',
    createdAt: '创建于',
    updatedAt: '更新于',
  },
  settings: {
    title: '设置',
    subtitle: '管理外观、通知、API 密钥与计费。',
    tabs: {
      general: '通用',
      appearance: '外观',
      notifications: '通知',
      apiKeys: 'API 密钥',
      billing: '计费',
    },
    appearance: {
      themeTitle: '主题',
      themeDesc: '即时切换整个应用的明暗外观，点一下试试。',
      light: '浅色',
      lightCaption: '清爽明亮',
      dark: '深色',
      darkCaption: '护眼舒适',
      system: '跟随系统',
      systemCaption: '跟随操作系统',
      languageTitle: '语言',
      languageDesc: '界面显示语言，仅支持中文与 English。',
      zhLabel: '中文',
      zhCaption: '简体中文界面',
      enLabel: 'English',
      enCaption: '英文界面',
      densityTitle: '密度',
      densityDesc: '一屏能显示多少内容。',
      comfortable: '舒适',
      compact: '紧凑',
      densityHint: '紧凑模式会把表格行高从 44px 收到 36px，卡片内边距从 20px 收到 14px。',
      customer: '客户',
      plan: '套餐',
      interfaceTitle: '界面',
      interfaceDesc: '微调应用的交互行为。',
      reduceMotion: '减少动效',
      reduceMotionDesc: '在全局范围内尽量减少动画与实时脉冲。',
      liveIndicators: '显示实时指示器',
      liveIndicatorsDesc: '在实时卡片与动态上显示脉冲圆点。',
      weekStartsMonday: '每周从周一开始',
      weekStartsMondayDesc: '用于日历与周报。',
    },
    general: {
      workspaceTitle: '工作区',
      workspaceDesc: '团队看到的当前工作区信息。',
      workspaceName: '工作区名称',
      slug: '短标识',
      workspaceUpdated: '工作区已更新',
      save: '保存更改',
      profileTitle: '个人资料',
      profileDesc: '当前工作区内的个人资料。',
      avatarChange: '更换头像',
      avatarToast: '演示环境不提供头像上传',
      fullName: '姓名',
      email: '邮箱',
      timezone: '时区',
      timezonePlaceholder: '选择时区',
      profileUpdated: '个人资料已更新',
      dangerTitle: '删除工作区',
      dangerDesc: '永久删除 Acme Inc. 及其全部报表、客户和 API 密钥，且无法撤销。',
      dangerButton: '删除 Acme Inc.',
      dangerDialogTitle: '删除 Acme Inc.？',
      dangerDialogPrefix: '此操作会永久删除该工作区及其全部数据。输入 ',
      dangerDialogSuffix: ' 以确认。',
      dangerPlaceholder: '输入 ACME',
      dangerInputAria: '输入 ACME 以确认删除',
      cancel: '取消',
      dangerConfirm: '删除工作区',
      dangerDemoToast: '这是演示环境，没有删除任何内容',
    },
    notifications: {
      title: '通知',
      desc: '选择要接收哪些通知，以及通过哪些渠道接收。',
      channelEmail: '邮件',
      channelPush: '推送',
      channelSlack: 'Slack',
      productTitle: '产品更新',
      productDesc: '新功能与改进，大约每月一次。',
      digestTitle: '每周摘要',
      digestDesc: '每周一汇总工作区指标。',
      mentionsTitle: '提及与评论',
      mentionsDesc: '同事提及你或评论你的报表时通知。',
      securityTitle: '安全提醒',
      securityDesc: '新设备登录与密钥变更。',
      usageTitle: '用量上限提醒',
      usageDesc: '达到套餐上限的 80% 与 95% 时提醒。',
      customersTitle: '新客户提醒',
      customersDesc: '有新客户注册时实时提醒。',
      badgeRealtime: '实时',
      required: '必选',
      saved: '偏好已保存',
    },
    apiKeys: {
      title: 'API 密钥',
      desc: '用于以编程方式访问 API。完整密钥只在创建时展示一次。',
      authBefore: '使用 ',
      authCode: 'Authorization: Bearer',
      authAfter: ' 请求头进行认证。',
      createKey: '创建密钥',
      colName: '名称',
      colKey: '密钥',
      colCreated: '创建时间',
      colLastUsed: '最近使用',
      revealKey: '显示密钥',
      hideKey: '隐藏密钥',
      actionsFor: '“{name}”的操作',
      regenerate: '重新生成',
      revoke: '撤销',
      keyCreated: '密钥已创建',
      copyNow: '请立即复制，之后无法再次查看完整密钥。',
      storeSafe: '请妥善保存。密钥只展示一次。',
      copyAria: '复制 API 密钥',
      done: '完成',
      createTitle: '创建 API 密钥',
      createDesc: '为密钥命名并选择权限范围。',
      keyName: '密钥名称',
      keyNamePlaceholder: '例如：仓库同步',
      cancel: '取消',
      confirmCreate: '创建密钥',
      untitledKey: '未命名密钥',
      justNow: '刚刚',
      never: '从未使用',
      copiedToast: 'API 密钥已复制到剪贴板',
      regeneratedToast: '密钥已重新生成，请更新集成配置',
      revokedToast: '已撤销“{name}”',
      regenerateTitle: '重新生成“{name}”？',
      regenerateDesc: '当前密钥会立即失效，使用它的集成需要更新为新密钥。',
      revokeTitle: '撤销“{name}”？',
      revokeDesc: '这会永久禁用该密钥，且无法恢复。',
      revokeKey: '撤销密钥',
    },
    billing: {
      planName: 'Scale 套餐',
      current: '当前',
      perMonth: '/月',
      managePlan: '管理套餐',
      upgrade: '升级到 Enterprise',
      seats: '席位',
      usageTitle: '本周期用量',
      usageDesc: '将于 2025 年 4 月 1 日重置。',
      events: '事件',
      apiCalls: 'API 调用',
      storage: '存储',
      approaching: '接近上限',
      invoicesTitle: '发票',
      invoicesDesc: '可将历史发票下载为 PDF。',
      colInvoice: '发票',
      colDate: '日期',
      colAmount: '金额',
      colStatus: '状态',
      paid: '已支付',
      downloadAria: '下载 {id}',
      planToast: '演示环境不提供套餐管理',
      enterpriseToast: '已发送 Enterprise 咨询（演示）',
      downloadedToast: '{id} PDF 已下载',
    },
  },
};

type DeepMessages<T> = {
  [K in keyof T]: T[K] extends string ? string : DeepMessages<T[K]>;
};

export type Messages = DeepMessages<typeof zh>;

const en: Messages = {
  nav: {
    ai: 'AI Projects',
    aiProjects: 'AI Coding Projects',
    local: 'Local',
    dataBackup: 'Data & Backup',
    templates: 'Page Templates',
    overview: 'Overview',
    analytics: 'Analytics',
    reports: 'Reports',
    customers: 'Customers',
    settings: 'Settings',
  },
  crumbs: {
    projectDetail: 'Project details',
    importCloud: 'Import from cloud',
    workspace: 'Workspace',
  },
  topbar: {
    breadcrumb: 'Breadcrumb',
    globalNotes: 'Global notes',
    dataBackup: 'Data & Backup',
    admin: 'Admin console',
    openMenu: 'Open menu',
    closeMenu: 'Close menu',
    collapseSidebar: 'Collapse sidebar',
    expandSidebar: 'Expand sidebar',
  },
  theme: {
    switchLight: 'Switch to light mode',
    switchDark: 'Switch to dark mode',
  },
  product: {
    name: 'AI Creation Workstack',
    tagline: 'AI Creation Resource Management',
  },
  common: {
    cancel: 'Cancel',
    retry: 'Retry',
    close: 'Close',
    save: 'Save',
    delete: 'Delete',
    loading: 'Loading…',
    saveFailed: 'Failed to save',
    deleteFailed: 'Failed to delete',
    loadFailed: 'Failed to load',
  },
  account: {
    fallbackName: 'My account',
    localOnline: 'Local data · offline',
    loggedIn: 'Signed in',
    localClient: 'Local client',
    admin: 'Platform admin',
    tenant: 'Tenant account',
    exportBackup: 'Export backup',
    exportSuccess: 'Backup saved to {path}',
    exportFailed: 'Export failed: make sure the local service is still running',
    logout: 'Sign out',
  },
  projects: {
    title: 'My Projects',
    subtitle: 'Each project groups a set of prompts. {projects} projects · {prompts} prompts.',
    newGroup: 'New group',
    newProject: 'New project',
    searchPlaceholder: 'Search project name or description',
    currentUser: 'Current user: ',
    loadFailed: 'Failed to load projects',
    retry: 'Retry',
    noMatch: 'No matching projects',
    noProjects: 'No projects yet',
    noMatchHint: 'Try another keyword, or clear the search.',
    emptyHint: 'Group prompts for the same scenario into a project, then review, compare and iterate by project.',
    createFirst: 'Create your first project',
    noMatchShort: 'No matching projects',
    dragGroupHint: 'Drag project cards here to add them to this group',
    ungrouped: 'Ungrouped',
    dragOutHint: 'Drag a card out of a group to ungroup it',
    groupCount: '{count} projects',
    groupCountOne: '1 project',
    dragGroupOrder: 'Drag to reorder groups',
    groupActions: 'Group actions',
    renameGroup: 'Rename group',
    deleteGroup: 'Delete group',
    deleteProjectTitle: 'Delete project',
    deleteProjectDesc: 'This deletes the project "{name}" and its {count} prompts. This action cannot be undone.',
    deleteGroupTitle: 'Delete group',
    deleteGroupDesc: 'Only the group "{name}" is deleted. Its projects return to "Ungrouped"; projects and prompts are kept.',
    confirmDelete: 'Delete',
    noDescription: 'No description',
    dragProject: 'Drag to move project / change group',
    moreActions: 'More actions',
    projectInfo: 'Project info',
    editProject: 'Edit project',
    deleteProject: 'Delete project',
    promptCount: '{count} prompts',
    promptCountOne: '1 prompt',
    promptUnit: 'prompts',
    updatedAt: 'Updated {time}',
    orderFailed: 'Failed to reorder',
    groupOrderFailed: 'Failed to reorder groups',
    projectDeleted: 'Project deleted',
    deleteFailed: 'Failed to delete',
    groupDeleted: 'Group deleted; its projects are now ungrouped',
    groupDeleteFailed: 'Failed to delete group',
    groupRenamed: 'Group renamed',
    groupCreated: 'Group created — drag project cards into it',
    saveFailed: 'Failed to save',
    editGroupTitle: 'Rename group',
    createGroupTitle: 'New group',
    editGroupDesc: 'Rename only; projects in this group are unaffected.',
    createGroupDesc: 'A group is a container in the card list that keeps similar projects together.',
    groupNameRequired: 'Enter a group name',
    groupName: 'Group name',
    groupNamePlaceholder: 'e.g. Frontend / Data / Writing',
    saveName: 'Save name',
    createGroup: 'Create group',
    projectUpdated: 'Project updated',
    projectCreated: 'Project created',
    editProjectTitle: 'Edit project',
    createProjectTitle: 'New project',
    editProjectDesc: 'Update the name or description; prompts in this project are unaffected.',
    createProjectDesc: 'Once created, you can add prompts to the table.',
    projectNameRequired: 'Enter a project name',
    projectName: 'Project name',
    projectNamePlaceholder: 'e.g. Frontend refactor · Code review',
    descriptionLabel: 'Description',
    descriptionOptional: ' (optional)',
    descriptionPlaceholder: 'What this project is for and how its prompts are used',
    saveChanges: 'Save changes',
    createProject: 'Create project',
  },
  projectInfo: {
    aria: 'Project info: {name}',
    close: 'Close',
    description: 'Description',
    emptyDescription: 'No project description',
    prompts: 'Prompts',
    countUnit: '{count}',
    countOne: '1',
    group: 'Group',
    createdAt: 'Created',
    updatedAt: 'Updated',
  },
  settings: {
    title: 'Settings',
    subtitle: 'Manage appearance, notifications, API keys and billing.',
    tabs: {
      general: 'General',
      appearance: 'Appearance',
      notifications: 'Notifications',
      apiKeys: 'API Keys',
      billing: 'Billing',
    },
    appearance: {
      themeTitle: 'Theme',
      themeDesc: 'Instantly re-themes the entire app — try it.',
      light: 'Light',
      lightCaption: 'Crisp and bright',
      dark: 'Dark',
      darkCaption: 'Easy on the eyes',
      system: 'System',
      systemCaption: 'Follows your OS',
      languageTitle: 'Language',
      languageDesc: 'Display language. Only Chinese and English are supported.',
      zhLabel: '中文',
      zhCaption: 'Simplified Chinese',
      enLabel: 'English',
      enCaption: 'English interface',
      densityTitle: 'Density',
      densityDesc: 'How much data fits on a screen.',
      comfortable: 'Comfortable',
      compact: 'Compact',
      densityHint: 'Compact trims table rows 44→36px and card padding 20→14px across the app.',
      customer: 'Customer',
      plan: 'Plan',
      interfaceTitle: 'Interface',
      interfaceDesc: 'Fine-tune how the app behaves.',
      reduceMotion: 'Reduce motion',
      reduceMotionDesc: 'Minimises animations and live pulses app-wide.',
      liveIndicators: 'Show live indicators',
      liveIndicatorsDesc: 'Pulsing dots on real-time tiles and feeds.',
      weekStartsMonday: 'Week starts on Monday',
      weekStartsMondayDesc: 'Used by calendars and weekly reports.',
    },
    general: {
      workspaceTitle: 'Workspace',
      workspaceDesc: 'How your team sees this workspace.',
      workspaceName: 'Workspace name',
      slug: 'Slug',
      workspaceUpdated: 'Workspace updated',
      save: 'Save changes',
      profileTitle: 'Profile',
      profileDesc: 'Your personal details inside the Acme Inc. workspace.',
      avatarChange: 'Change avatar',
      avatarToast: 'Avatar upload is disabled in this demo',
      fullName: 'Full name',
      email: 'Email',
      timezone: 'Timezone',
      timezonePlaceholder: 'Select timezone',
      profileUpdated: 'Profile updated',
      dangerTitle: 'Delete workspace',
      dangerDesc: 'Permanently removes Acme Inc., all reports, customers and API keys. This cannot be undone.',
      dangerButton: 'Delete Acme Inc.',
      dangerDialogTitle: 'Delete Acme Inc.?',
      dangerDialogPrefix: 'This permanently deletes the workspace and all of its data. Type ',
      dangerDialogSuffix: ' to confirm.',
      dangerPlaceholder: 'Type ACME',
      dangerInputAria: 'Type ACME to confirm deletion',
      cancel: 'Cancel',
      dangerConfirm: 'Delete workspace',
      dangerDemoToast: 'This is a demo — nothing was deleted',
    },
    notifications: {
      title: 'Notifications',
      desc: 'Choose what Acme Inc. hears about, and where.',
      channelEmail: 'Email',
      channelPush: 'Push',
      channelSlack: 'Slack',
      productTitle: 'Product updates',
      productDesc: 'New features and improvements, roughly monthly.',
      digestTitle: 'Weekly digest',
      digestDesc: 'A summary of your workspace metrics every Monday.',
      mentionsTitle: 'Mentions & comments',
      mentionsDesc: 'When a teammate mentions you or comments on your reports.',
      securityTitle: 'Security alerts',
      securityDesc: 'Sign-ins from new devices and key changes.',
      usageTitle: 'Usage limit warnings',
      usageDesc: 'Heads-up at 80% and 95% of plan limits.',
      customersTitle: 'New customer alerts',
      customersDesc: 'Real-time ping when a customer signs up.',
      badgeRealtime: 'Real-time',
      required: 'Required',
      saved: 'Preference saved',
    },
    apiKeys: {
      title: 'API keys',
      desc: 'Programmatic access to the Vantage API. Keys are shown in full only once, at creation.',
      authBefore: 'Authenticate with an ',
      authCode: 'Authorization: Bearer',
      authAfter: ' header.',
      createKey: 'Create key',
      colName: 'Name',
      colKey: 'Key',
      colCreated: 'Created',
      colLastUsed: 'Last used',
      revealKey: 'Reveal key',
      hideKey: 'Hide key',
      actionsFor: 'Actions for {name}',
      regenerate: 'Regenerate',
      revoke: 'Revoke',
      keyCreated: 'Key created',
      copyNow: "Copy it now — you won't be able to see it again.",
      storeSafe: 'Store this somewhere safe. Vantage only displays a key once.',
      copyAria: 'Copy API key',
      done: 'Done',
      createTitle: 'Create API key',
      createDesc: 'Name the key and choose its scopes.',
      keyName: 'Key name',
      keyNamePlaceholder: 'e.g. Warehouse sync',
      cancel: 'Cancel',
      confirmCreate: 'Create key',
      untitledKey: 'Untitled key',
      justNow: 'Just now',
      never: 'Never',
      copiedToast: 'API key copied to clipboard',
      regeneratedToast: 'Key regenerated — update your integrations',
      revokedToast: '"{name}" revoked',
      regenerateTitle: 'Regenerate "{name}"?',
      regenerateDesc: 'The current key stops working immediately. Any integration using it will need the new key.',
      revokeTitle: 'Revoke "{name}"?',
      revokeDesc: 'This permanently disables the key. This action cannot be undone.',
      revokeKey: 'Revoke key',
    },
    billing: {
      planName: 'Scale plan',
      current: 'Current',
      perMonth: '/mo',
      managePlan: 'Manage plan',
      upgrade: 'Upgrade to Enterprise',
      seats: 'Seats',
      usageTitle: 'Usage this cycle',
      usageDesc: 'Resets Apr 1, 2025.',
      events: 'Events',
      apiCalls: 'API calls',
      storage: 'Storage',
      approaching: 'Approaching limit',
      invoicesTitle: 'Invoices',
      invoicesDesc: 'Download any past invoice as a PDF.',
      colInvoice: 'Invoice',
      colDate: 'Date',
      colAmount: 'Amount',
      colStatus: 'Status',
      paid: 'Paid',
      downloadAria: 'Download {id}',
      planToast: 'Plan management is disabled in this demo',
      enterpriseToast: 'Enterprise inquiry sent — our team will reach out (demo)',
      downloadedToast: '{id} PDF downloaded',
    },
  },
};

const MESSAGES: Record<Language, Messages> = { zh, en };

function readLanguage(): Language {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

let language: Language = readLanguage();
const listeners = new Set<() => void>();

function applyLanguage() {
  if (typeof document === 'undefined') return;
  const el = document.documentElement;
  el.lang = language === 'zh' ? 'zh-CN' : 'en';
  el.dataset.language = language;
  const m = MESSAGES[language];
  document.title = `${m.product.name} — ${m.product.tagline}`;
}

if (typeof document !== 'undefined') applyLanguage();

export function setLanguage(next: Language) {
  language = next === 'en' ? 'en' : 'zh';
  try {
    localStorage.setItem(STORAGE_KEY, language);
  } catch {
    /* 隐私模式忽略 */
  }
  applyLanguage();
  listeners.forEach((fn) => fn());
}

export function subscribeLanguage(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getLanguage(): Language {
  return language;
}

export function useI18n() {
  const current = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => language,
    () => language,
  );
  return { language: current, setLanguage, t: MESSAGES[current] };
}

/** 简单占位符替换：fmt('撤销“{name}”', { name: 'x' }) */
export function fmt(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => vars[key] ?? match);
}

/* --------------------------------------------------------------------------
 * 短语词典（中文原文 → 英文）。用于业务页 / 弹窗 / Toast 的全量英文化：
 * 源文案保持中文，中文模式原样返回，英文模式查表替换；缺词条时回退中文，
 * 自动化验收会扫描页面文本确保英文模式下没有中文残留。
 * ------------------------------------------------------------------------ */

function lookup(source: string, lang: Language): string {
  const dict = lang === 'en' ? EN_PHRASES : ZH_PHRASES;
  return dict[source] ?? source;
}

export function phrase(source: string, vars?: Record<string, string | number>): string {
  const raw = lookup(source, language);
  if (!vars) return raw;
  return raw.replace(/\{(\w+)\}/g, (match, key: string) => String(vars[key] ?? match));
}

/** 模块级翻译函数：不订阅语言变化，供页面 / 常量表 / 类组件直接使用。
 *  语言开关在设置页，切换后进入其它页面即按新语言渲染。 */
export function tr(source: string, vars?: Record<string, string | number>): string {
  return phrase(source, vars);
}

export function registerPhrases(dict: Record<string, string>) {
  Object.assign(EN_PHRASES, dict);
}

export function usePhrase() {
  const current = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => language,
    () => language,
  );
  return (source: string, vars?: Record<string, string | number>) => {
    const raw = lookup(source, current);
    if (!vars) return raw;
    return raw.replace(/\{(\w+)\}/g, (match, key: string) => String(vars[key] ?? match));
  };
}
