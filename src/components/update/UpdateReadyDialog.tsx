import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { tr } from '@/lib/i18n';

/** 「软件更新」弹窗：新版本已就绪、立即重启（关闭后仍可从菜单的「安装」再次打开） */
export function UpdateReadyDialog({
  open,
  version,
  onClose,
  onInstall,
}: {
  open: boolean;
  version: string;
  onClose: () => void;
  onInstall: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent data-update-dialog="" className="sm:max-w-[440px]" showCloseButton>
        <DialogTitle className="text-center text-[14px] font-medium text-ink-1">{tr('软件更新')}</DialogTitle>
        <div className="flex items-center gap-4 py-1">
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-surface-2">
            <img src="/logo.svg" alt="" className="h-8 w-8" />
          </span>
          <p className="text-[13px] leading-6 text-ink-1">
            {tr('新版本 v{version} 已就绪，可立即更新。', { version: version || '—' })}
          </p>
        </div>
        <DialogFooter className="sm:justify-end">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] text-ink-1 transition-colors hover:bg-hover"
          >
            {tr('稍后')}
          </button>
          <button
            type="button"
            data-update-restart=""
            onClick={onInstall}
            className="h-9 rounded-md bg-primary px-4 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover"
          >
            {tr('立即重启')}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
