import { useSyncExternalStore } from 'react';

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
    collapseSidebar: '收起侧边栏',
    expandSidebar: '展开侧边栏',
  },
  theme: {
    switchLight: '切换到浅色模式',
    switchDark: '切换到深色模式',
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
    collapseSidebar: 'Collapse sidebar',
    expandSidebar: 'Expand sidebar',
  },
  theme: {
    switchLight: 'Switch to light mode',
    switchDark: 'Switch to dark mode',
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
