import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { subscribeLanguage, tr } from '@/lib/i18n';

/**
 * Error boundary for the app shell and for individual routes.
 *
 * React 19 still has no hook equivalent — `componentDidCatch` on a class is the
 * only supported way to catch render-time errors. Mounted twice:
 *   - `src/main.tsx`  → global, catches shell / router / login failures.
 *   - `src/components/Layout.tsx` → route-level, keyed by pathname so navigating
 *     away clears the failed state (the shell and sidebar stay usable).
 *
 * `onReset` lets the host decide what "try again" means; without it we simply
 * clear the captured error and re-render the same subtree.
 */

interface Props {
  children: ReactNode;
  /** Short label shown in the headline, e.g. "This page". */
  scope?: string;
  onReset?: () => void;
}

interface State {
  error: Error | null;
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Full stack stays in the console; swap this for a reporter when one exists.
    console.error(`[ErrorBoundary${this.props.scope ? ` · ${this.props.scope}` : ''}]`, error, info.componentStack);
  }

  private unsubscribe?: () => void;

  componentDidMount() {
    // 语言切换时重渲染错误页（类组件没有 hook，手动订阅）
    this.unsubscribe = subscribeLanguage(() => this.forceUpdate());
  }

  componentWillUnmount() {
    this.unsubscribe?.();
  }

  private reset = () => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    /**
     * 分块加载失败和普通渲染错误的处理方式不同：
     * 前者重试同一份缓存没有意义，必须整页重载才能拿到新的 chunk；
     * 后者清掉错误状态重渲染通常就能恢复。
     */
    const chunkFailed = /preload|dynamically imported|Loading chunk|Importing a module|Failed to fetch/i.test(
      `${error.name} ${error.message}`,
    );

    return (
      <div className="flex min-h-[420px] items-center justify-center px-4 py-10">
        <div className="v-card flex w-full max-w-[520px] flex-col items-center gap-4 px-6 py-10 text-center">
          <span className="grid h-14 w-14 place-items-center rounded-lg bg-danger-soft text-danger">
            <AlertTriangle size={24} />
          </span>

          <div>
            <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink-1">
              {chunkFailed ? tr('页面资源加载失败') : tr('这一页渲染时出错了')}
            </h2>
            <p className="mt-1.5 text-[13px] leading-5 text-ink-2">
              {chunkFailed
                ? tr('通常是版本更新后，浏览器还在用旧的分块文件。重新加载一次即可载入新版本。')
                : tr('其他页面不受影响，可以重试这一页，或回到「我的项目」。')}
            </p>
          </div>

          <pre className="max-h-24 w-full overflow-auto rounded-md border border-line bg-surface-2 px-3 py-2 text-left font-mono text-[11px] leading-4 text-ink-3">
            {error.name}: {error.message}
          </pre>

          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (chunkFailed) {
                  window.location.reload();
                  return;
                }
                this.reset();
              }}
              className="flex h-9 items-center gap-2 rounded-md border border-line bg-surface px-3 text-[13px] font-medium text-ink-1 transition-colors duration-150 hover:bg-hover"
            >
              <RotateCcw size={14} className="text-ink-3" />
              {chunkFailed ? tr('重新加载页面') : tr('重试')}
            </button>
            <a
              href="/"
              className="flex h-9 items-center rounded-md bg-primary px-3 text-[13px] font-medium text-on-primary transition-colors duration-150 hover:bg-primary-hover"
            >
              {tr('回到我的项目')}
            </a>
          </div>
        </div>
      </div>
    );
  }
}
