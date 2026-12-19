import { useEffect, useRef, useState } from 'react';
import { desktopUpdater, type DesktopUpdateState } from '@/lib/desktop';

/**
 * 自动更新的渲染层状态机视图。
 *
 * 唯一真源在主进程（desktop/updater.mjs）：这里只订阅事件、读取快照、触发 check/install。
 * 下载完成时自动打开「软件更新」弹窗；用户关掉后，账号菜单里的「检查更新」右侧保留「安装」入口。
 */
export function useDesktopUpdate() {
  const bridge = desktopUpdater();
  const [state, setState] = useState<DesktopUpdateState | null>(null);
  const [open, setOpen] = useState(false);
  const lastStatus = useRef('');

  useEffect(() => {
    if (!bridge) return undefined;
    let alive = true;
    void bridge.state().then((next) => {
      if (alive) setState(next);
    });
    const off = bridge.onEvent((next) => {
      setState(next);
      if (next.status === 'downloaded' && lastStatus.current !== 'downloaded') setOpen(true);
      lastStatus.current = next.status;
    });
    return () => {
      alive = false;
      off();
    };
  }, [bridge]);

  return {
    available: Boolean(bridge),
    state,
    open,
    setOpen,
    check: () => {
      if (bridge) void bridge.check();
    },
    install: () => {
      if (bridge) void bridge.install();
    },
  };
}
