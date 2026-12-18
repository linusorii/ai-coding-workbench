import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Cloud, Layers, ShieldCheck } from 'lucide-react';
import { PRODUCT_NAME, PRODUCT_TAGLINE } from '@/lib/product';
import { tr } from '@/lib/i18n';

/**
 * 登录 / 注册共用的外壳。
 *
 * 左侧只讲产品真实具备的三件事（多项目、单元格直改、平台侧独立视角），
 * 不放任何演示数字 —— 认证页的每个字都应当是真的。
 */
export default function AuthShell({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="min-h-[100dvh] bg-canvas">
      <div className="grid min-h-[100dvh] lg:grid-cols-[1.02fr_1fr]">
        <aside className="relative hidden overflow-hidden bg-[#141414] p-10 text-white lg:flex lg:flex-col lg:justify-between">
          <div
            aria-hidden
            className="pointer-events-none absolute -left-24 top-1/3 h-[420px] w-[420px] rounded-full opacity-30 blur-[90px]"
            style={{ background: 'radial-gradient(circle, var(--brand-wind-mid) 0%, transparent 70%)' }}
          />
          <div
            aria-hidden
            className="pointer-events-none absolute -right-16 -top-16 h-[300px] w-[300px] rounded-full opacity-25 blur-[80px]"
            style={{ background: 'radial-gradient(circle, var(--brand-wind-to) 0%, transparent 70%)' }}
          />

          <Link to="/login" className="relative z-10 flex items-center gap-2.5">
            <img src="/logo.svg" alt="" className="h-9 w-9" />
            <div>
              <div className="text-[15px] font-semibold tracking-[-0.01em]">{PRODUCT_NAME}</div>
              <div className="text-[11px] text-white/50">{PRODUCT_TAGLINE}</div>
            </div>
          </Link>

          <div className="relative z-10 max-w-[440px]">
            <h2 className="text-[30px] font-semibold leading-[1.28] tracking-[-0.02em]">
              {tr('把反复打磨的提示词，')}
              <br />
              {tr('留在它该在的地方。')}
            </h2>
            <p className="mt-4 text-[13.5px] leading-6 text-white/60">
              {tr('按项目归档、在表格里直接改、随时回看某一句为什么这么写。')}
              {tr('一个账号可以建多个项目，项目之间互不可见。')}
            </p>
            <ul className="mt-8 space-y-4">
              {[
                { icon: Layers, title: tr('一个账号，多个项目'), desc: tr('项目是隔离边界：列表里只看得到自己的项目与提示词。') },
                { icon: Cloud, title: tr('双击就能改'), desc: tr('模块、内容、工具、模型四列直接在单元格内编辑，失焦即保存。') },
                { icon: ShieldCheck, title: tr('平台侧独立视角'), desc: tr('平台总后台按租户查看项目与提示词，不参与业务编辑。') },
              ].map(({ icon: Icon, title: itemTitle, desc }) => (
                <li key={itemTitle} className="flex gap-3">
                  <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-white/[0.08] ring-1 ring-white/10">
                    <Icon size={15} className="text-white/80" />
                  </span>
                  <span>
                    <span className="block text-[13.5px] font-medium text-white/90">{itemTitle}</span>
                    <span className="mt-0.5 block text-[12.5px] leading-5 text-white/50">{desc}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className="relative z-10 text-[11.5px] text-white/35">
            多租户 SaaS · 数据按租户隔离存储
          </div>
        </aside>

        <main className="flex items-center justify-center px-5 py-10">
          <div className="w-full max-w-[404px]">
            <div className="mb-6 flex items-center gap-2.5 lg:hidden">
              <img src="/logo.svg" alt="" className="h-9 w-9" />
              <div>
                <div className="text-[15px] font-semibold text-ink-1">{PRODUCT_NAME}</div>
                <div className="text-[11px] text-ink-3">{PRODUCT_TAGLINE}</div>
              </div>
            </div>

            <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-ink-1">{title}</h1>
            <p className="mt-1.5 text-[13px] leading-5 text-ink-2">{subtitle}</p>

            <div className="mt-7">{children}</div>

            {footer ? <div className="mt-6 text-[13px] text-ink-2">{footer}</div> : null}
          </div>
        </main>
      </div>
    </div>
  );
}
