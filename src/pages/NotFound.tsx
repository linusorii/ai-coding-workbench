import { motion } from 'framer-motion';
import { ArrowLeft, Compass } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router';
import { tr } from '@/lib/i18n';

/**
 * 404 页面 —— 渲染在应用外壳内，侧边栏与顶栏保持可用，
 * 用户可以就地跳到别的页面，不必回退。
 */
export default function NotFound() {
  const location = useLocation();
  const navigate = useNavigate();

  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
        className="v-card flex w-full max-w-[560px] flex-col items-center gap-5 px-6 py-12 text-center"
      >
        <span className="grid h-14 w-14 place-items-center rounded-lg bg-surface-2 text-ink-2">
          <Compass size={24} />
        </span>

        <div>
          <p className="tnum font-mono text-[34px] font-semibold leading-none tracking-[-0.03em] text-ink-1">404</p>
          <h1 className="mt-3 text-[17px] font-semibold tracking-[-0.01em] text-ink-1">{tr('这个页面不存在')}</h1>
          <p className="mt-1.5 text-[13px] leading-5 text-ink-2">
            {tr('地址可能不完整或已被改动。检查上面的路径，或从左侧菜单进入其它页面。')}
          </p>
        </div>

        <code className="max-w-full truncate rounded-md border border-line bg-surface-2 px-3 py-1.5 font-mono text-[12px] text-ink-3">
          {(() => {
            const raw = `${location.pathname}${location.search}`;
            try {
              return decodeURI(raw);
            } catch {
              return raw;
            }
          })()}
        </code>

        <div className="flex flex-wrap items-center justify-center gap-2">
          <Link
            to="/"
            className="flex h-9 items-center rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors duration-150 hover:bg-primary-hover"
          >
            {tr('回到我的项目')}
          </Link>
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="flex h-9 items-center gap-2 rounded-md border border-line bg-surface px-3 text-[13px] font-medium text-ink-1 transition-colors duration-150 hover:bg-hover"
          >
            <ArrowLeft size={14} className="text-ink-3" />
            {tr('返回上一页')}
          </button>
        </div>
      </motion.div>
    </div>
  );
}
