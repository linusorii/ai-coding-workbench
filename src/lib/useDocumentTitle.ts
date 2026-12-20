import { useEffect } from 'react';
import { useI18n } from '@/lib/i18n';

/** 总后台浏览器标签标题（固定中文，不随界面语言变化） */
export const ADMIN_DOCUMENT_TITLE = 'AI创作工作栈-管理后台';

/**
 * 页面级标题：挂载时写入，卸载时恢复工作台默认标题。
 * 与 i18n 的语言切换逻辑配合：切换语言时若仍在 /admin* 路由，applyLanguage 也会保留后台标题。
 */
export function useDocumentTitle(title: string | null): void {
  const { t } = useI18n();
  useEffect(() => {
    if (!title) return;
    document.title = title;
    return () => {
      document.title = `${t.product.name} — ${t.product.tagline}`;
    };
  }, [title, t.product.name, t.product.tagline]);
}
