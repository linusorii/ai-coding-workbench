import React from "react";
import { subscribeLanguage, tr } from "@/lib/i18n";

/**
 * 全局渲染错误边界。
 *
 * 【为什么必须补上（审计 D2-01）】
 *   业务系统 `app/` 一直有错误边界，而**企业门户与平台总后台没有** ——
 *   一旦某个页面在渲染期抛错（数据形状变化、字段为 null、数组越界……），
 *   表现是**整页白屏且没有任何恢复入口**：用户只能刷新，现场信息全部丢失，
 *   报障时也说不清"哪个页面、什么操作"。
 *
 * 【为什么不用 Tailwind 语义类（text-ink-3 / btn 等）】
 *   门户与总后台各自有自己的 CSS 变量与类名，业务系统那套 token 在这里不存在；
 *   兜底界面若依赖不存在的类，会在**最需要它工作的时刻**渲染成一片无样式的文字。
 *   因此这里只用内联样式，零外部依赖 —— 兜底 UI 的第一要求是"一定显示得出来"。
 *
 * 【为什么用 reload 而不是"回到首页"】
 *   两个应用的首页路由不同（`/portal/` 与 `/admin/` 的 hash 路由 key 也不同），
 *   写死某个路由会在另一个应用里跳错。整页重载是唯一在两端都正确的恢复动作。
 *
 * ⚠️ 已知重复：门户与总后台各有一份（内容一致）。
 *   根因是两个工程各自独立构建，而业务系统 `app/` 不在 npm workspaces 内、
 *   无法共享 packages/*。抽出 `packages/shared-ui` 需要同时改三端构建链，
 *   属于独立的重构批次（见审计报告 D2-03）。
 *   在抽出之前，由 `tests/static/error-boundary.test.mjs` 断言两端**都在用**，
 *   防止"某一端忘了包边界"这种静默退化。
 */
export class ErrorBoundary extends React.Component<
  { children?: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children?: React.ReactNode }) {
    super(props);
    this.state = { error: null };
    this.reset = this.reset.bind(this);
  }

  private unsubscribe?: () => void;

  componentDidMount() {
    this.unsubscribe = subscribeLanguage(() => this.forceUpdate());
  }

  componentWillUnmount() {
    this.unsubscribe?.();
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    try {
      // 记录到控制台，便于用户截图报障；不上报到外部服务（本项目没有前端监控通道）
      console.error("[ErrorBoundary] 渲染异常：", error, info?.componentStack);
    } catch {
      /* 上报本身失败不得再抛，否则会形成错误循环 */
    }
  }

  reset() {
    this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;
    const err = this.state.error;
    return (
      <div
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px",
          fontFamily:
            "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
          color: "#1f2937",
        }}
      >
        <div style={{ maxWidth: 560, textAlign: "center" }}>
          <div style={{ fontSize: 28, marginBottom: 12 }}>{tr('页面出现异常')}</div>
          <div
            style={{
              fontSize: 13,
              color: "#4b5563",
              marginBottom: 16,
              wordBreak: "break-all",
              maxHeight: 160,
              overflow: "auto",
              textAlign: "left",
              background: "rgba(0,0,0,0.05)",
              borderRadius: 6,
              padding: 10,
            }}
          >
            {String(err?.message || err)}
          </div>
          <div style={{ display: "flex", gap: 8, justifyContent: "center" }}>
            <button
              onClick={this.reset}
              style={{
                padding: "8px 16px",
                borderRadius: 6,
                border: "1px solid #d1d5db",
                background: "#111827",
                color: "#fff",
                cursor: "pointer",
              }}
            >
              {tr('重试')}
            </button>
            <button
              onClick={() => location.reload()}
              style={{
                padding: "8px 16px",
                borderRadius: 6,
                border: "1px solid #d1d5db",
                background: "#fff",
                cursor: "pointer",
              }}
            >
              {tr('重新加载')}
            </button>
            <button
              onClick={() => {
                try {
                  void navigator.clipboard.writeText(String(err?.stack || err?.message || err));
                } catch {
                  /* 剪贴板不可用时忽略 */
                }
              }}
              style={{
                padding: "8px 16px",
                borderRadius: 6,
                border: "1px solid #d1d5db",
                background: "#fff",
                cursor: "pointer",
              }}
            >
              {tr('复制错误信息')}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
