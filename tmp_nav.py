import io


def patch(p, reps):
    raw = io.open(p, encoding='utf-8', newline='').read()
    crlf = '\r\n' in raw
    s = raw.replace('\r\n', '\n')
    for a, b in reps:
        assert a in s, (p, a[:90])
        s = s.replace(a, b, 1)
    io.open(p, 'w', encoding='utf-8', newline='').write(s.replace('\n', '\r\n') if crlf else s)


patch('src/components/Navbar.tsx', [
    ("""  LayoutDashboard,
  LogOut,""",
     """  LayoutDashboard,
  Loader2,
  LogOut,
  RotateCw,"""),
    ("import { fmt, useI18n } from '@/lib/i18n';",
     "import { fmt, tr, useI18n } from '@/lib/i18n';\nimport { UpdateReadyDialog, useDesktopUpdate } from '@/components/update/UpdateCenter';"),
    ("""  const { profile, session, isAdmin, signOut } = useAuth();""",
     """  const { profile, session, isAdmin, signOut } = useAuth();
  /* 自动更新入口只在桌面客户端出现；浏览器宿主没有 update 通道 */
  const update = useDesktopUpdate();"""),
    ("""                  <Download size={15} className="mr-2" /> {a.exportBackup}
                </DropdownMenuItem>""",
     """                  <Download size={15} className="mr-2" /> {a.exportBackup}
                </DropdownMenuItem>
                {update.available ? (
                  <DropdownMenuItem
                    data-update-check=""
                    onSelect={(event) => {
                      event.preventDefault();
                      if (update.state?.status === 'downloaded') {
                        update.setOpen(true);
                        return;
                      }
                      update.check();
                    }}
                  >
                    {update.state?.status === 'checking' || update.state?.status === 'downloading' ? (
                      <Loader2 size={15} className="mr-2 animate-spin" />
                    ) : (
                      <RotateCw size={15} className="mr-2" />
                    )}
                    <span className="flex-1">{tr('检查更新')}</span>
                    <span data-update-status="" className="text-[11px] text-ink-3">
                      {update.state?.status === 'downloading'
                        ? `${update.state.percent}%`
                        : update.state?.status === 'none'
                          ? tr('已是最新')
                          : update.state?.status === 'error'
                            ? tr('失败')
                            : ''}
                    </span>
                    {update.state?.status === 'downloaded' ? (
                      <button
                        type="button"
                        data-update-install=""
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          update.setOpen(true);
                        }}
                        className="ml-1 h-6 rounded bg-primary px-2 text-[11px] font-medium text-on-primary transition-opacity hover:opacity-90"
                      >
                        {tr('安装')}
                      </button>
                    ) : null}
                  </DropdownMenuItem>
                ) : null}"""),
    ("""      </DropdownMenu>
      </div>
    </div>
  );
}""",
     """      </DropdownMenu>
      </div>
    </div>
    <UpdateReadyDialog
      open={update.open}
      version={update.state?.version || ''}
      onClose={() => update.setOpen(false)}
      onInstall={() => {
        update.setOpen(false);
        update.install();
      }}
    />
    </>
  );
}"""),
])

patch('src/components/Navbar.tsx', [
    ("""  return (
    <div className={cn('themed flex h-full flex-col border-line bg-sidebar'""",
     """  return (
    <>
    <div className={cn('themed flex h-full flex-col border-line bg-sidebar'"""),
])

print('navbar patched')
