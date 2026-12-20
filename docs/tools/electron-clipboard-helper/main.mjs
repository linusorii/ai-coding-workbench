/**
 * 独立 Electron 进程读取 Windows 系统剪贴板（验收用）。
 *
 * 安装版客户端的 Electron fuse 关闭了 `--inspect`（enableNodeCliInspectArguments: false），
 * 验收脚本无法连主进程调试端口；这个最小 Electron 应用从「另一个进程」读系统剪贴板，
 * 等价于目标应用（Word / 浏览器 / AI 对话框）看到的内容。
 *
 * 用法：electron <本目录>            → stdout 打印一行 `PD_CLIPBOARD_JSON {...}`
 * 输出：{ types: string[][], text: string, html: string, pngBytes: number }
 */
import { app, clipboard } from 'electron';

app.whenReady().then(async () => {
  const out = { types: [], text: '', html: '', pngBytes: 0 };
  try {
    const items = await clipboard.read();
    const asText = async (value) => {
      if (typeof value === 'string') return value;
      if (value && typeof value.text === 'function') return await value.text();
      return String(value ?? '');
    };
    out.types = items.map((item) => item.types);
    for (const item of items) {
      if (item.types.includes('text/plain')) out.text = await asText(await item.getType('text/plain'));
      if (item.types.includes('text/html')) out.html = await asText(await item.getType('text/html'));
      if (item.types.includes('image/png')) {
        const blob = await item.getType('image/png');
        out.pngBytes = blob?.size || blob?.byteLength || 0;
      }
    }
  } catch (error) {
    out.error = String((error && error.stack) || error);
  }
  console.log(`PD_CLIPBOARD_JSON ${JSON.stringify(out)}`);
  app.quit();
});
