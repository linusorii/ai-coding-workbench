/**
 * 不依赖 fpm 的 Linux .deb 生成器（仅用于在 Windows / macOS 上交叉构建 Linux 包时兜底）。
 *
 * 在 Linux 上打包走 electron-builder 自带的 deb 目标（fpm）；但 fpm 在 Windows 上没有可执行文件，
 * 而 .deb 本身只是「ar 归档 = debian-binary + control.tar.gz + data.tar.gz」。
 * 这里直接读取 electron-builder 产出的 `linux-unpacked/`，按 Debian 规范写标准 USTAR tar + gzip + ar：
 *
 *   /opt/PromptDesk/…                       应用文件（含 promptdesk 可执行文件）
 *   /usr/bin/promptdesk -> /opt/PromptDesk/promptdesk
 *   /usr/share/applications/promptdesk.desktop
 *   /usr/share/icons/hicolor/<size>/apps/promptdesk.png
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const INSTALL_DIR = 'opt/PromptDesk';
const BIN_NAME = 'promptdesk';
const BLOCK = 512;

/* ---------------------------------------------------------------- tar (USTAR) */

function octal(value, length) {
  // length 含结尾 NUL：写入 length-1 位八进制 + NUL
  return `${value.toString(8).padStart(length - 1, '0')}\0`;
}

function tarHeader({ name, mode = 0o644, size = 0, mtime, type = '0', linkname = '' }) {
  const header = Buffer.alloc(BLOCK, 0);
  const nameBytes = Buffer.from(name, 'utf8');
  if (nameBytes.length > 100) throw new Error(`tar 路径过长：${name}`);
  nameBytes.copy(header, 0);
  header.write(octal(mode, 8), 100, 'ascii');
  header.write(octal(0, 8), 108, 'ascii'); // uid
  header.write(octal(0, 8), 116, 'ascii'); // gid
  header.write(octal(size, 12), 124, 'ascii');
  header.write(octal(mtime, 12), 136, 'ascii');
  header.fill(0x20, 148, 156); // checksum 先填空格
  header.write(type, 156, 'ascii');
  Buffer.from(linkname, 'utf8').copy(header, 157);
  header.write('ustar\0', 257, 'ascii');
  header.write('00', 263, 'ascii');
  header.write('root', 265, 'ascii');
  header.write('root', 297, 'ascii');
  header.write(octal(0, 8), 329, 'ascii');
  header.write(octal(0, 8), 337, 'ascii');
  let sum = 0;
  for (let i = 0; i < BLOCK; i += 1) sum += header[i];
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return header;
}

function padBlock(buffer) {
  const remainder = buffer.length % BLOCK;
  return remainder === 0 ? buffer : Buffer.concat([buffer, Buffer.alloc(BLOCK - remainder)]);
}

function createTar(entries, mtime) {
  const chunks = [];
  for (const entry of entries) {
    const isDir = entry.type === '5';
    const isLink = entry.type === '2';
    const name = isDir && !entry.name.endsWith('/') ? `${entry.name}/` : entry.name;
    const size = isDir || isLink ? 0 : entry.data.length;
    chunks.push(
      tarHeader({
        name,
        mode: entry.mode ?? (isDir ? 0o755 : 0o644),
        size,
        mtime: entry.mtime ?? mtime,
        type: entry.type ?? '0',
        linkname: entry.linkname ?? '',
      }),
    );
    if (!isDir && !isLink && size > 0) chunks.push(padBlock(entry.data));
  }
  chunks.push(Buffer.alloc(BLOCK * 2)); // 两个全零块结束
  return Buffer.concat(chunks);
}

/* --------------------------------------------------------------------- .deb */

function collectTree(sourceDir, mtime) {
  const entries = [];
  const walk = (absDir, relDir) => {
    entries.push({ name: `./${relDir ? `${relDir}/` : ''}`, type: '5', mode: 0o755, mtime });
    const names = readdirSync(absDir).sort();
    for (const name of names) {
      const abs = path.join(absDir, name);
      const rel = relDir ? `${relDir}/${name}` : name;
      const info = statSync(abs);
      if (info.isDirectory()) {
        walk(abs, rel);
      } else if (info.isFile()) {
        const isExecutable = name === BIN_NAME || name === 'chrome_crashpad_handler' || name === 'chrome-sandbox';
        entries.push({
          name: `./${rel}`,
          type: '0',
          mode: name === 'chrome-sandbox' ? 0o4755 : isExecutable ? 0o755 : 0o644,
          mtime: Math.floor(info.mtimeMs / 1000),
          data: readFileSync(abs),
        });
      }
    }
  };
  walk(sourceDir, INSTALL_DIR);
  return entries;
}

function arMember(name, data, mtime) {
  const header = Buffer.alloc(60, 0x20);
  header.write(name.padEnd(16, ' ').slice(0, 16), 0, 'ascii');
  header.write(String(mtime).padEnd(12, ' ').slice(0, 12), 16, 'ascii');
  header.write('0'.padEnd(6, ' '), 28, 'ascii');
  header.write('0'.padEnd(6, ' '), 34, 'ascii');
  header.write('100644'.padEnd(8, ' '), 40, 'ascii');
  header.write(String(data.length).padEnd(10, ' ').slice(0, 10), 48, 'ascii');
  header.write('`\n', 58, 'ascii');
  const padding = data.length % 2 === 0 ? Buffer.alloc(0) : Buffer.from('\n');
  return Buffer.concat([header, data, padding]);
}

/**
 * @param {object} params
 * @param {string} params.appDir   electron-builder 的 linux-unpacked 目录
 * @param {string} params.iconsDir desktop/build/icons（含 16x16.png … 1024x1024.png）
 * @param {string} params.outFile  目标 .deb 路径
 * @param {string} params.version  0.3.0
 */
export function buildDeb({ appDir, iconsDir, outFile, version, productName = 'PromptDesk', tagline = 'AI创作资源管理', arch = 'amd64', maintainer = 'PromptDesk <promptdesk@localhost>' }) {
  if (!existsSync(path.join(appDir, BIN_NAME))) throw new Error(`linux-unpacked 缺少可执行文件：${appDir}/${BIN_NAME}`);
  const now = Math.floor(Date.now() / 1000);

  /* data.tar.gz */
  const dataEntries = collectTree(appDir, now);
  dataEntries.push({
    name: `./usr/bin/${BIN_NAME}`,
    type: '2',
    mode: 0o777,
    linkname: `/${INSTALL_DIR}/${BIN_NAME}`,
    mtime: now,
  });
  dataEntries.push({
    name: './usr/share/applications/promptdesk.desktop',
    type: '0',
    mode: 0o644,
    mtime: now,
    data: Buffer.from(
      [
        '[Desktop Entry]',
        `Name=${productName}`,
        `Exec=/${INSTALL_DIR}/${BIN_NAME} %U`,
        'Terminal=false',
        'Type=Application',
        'Icon=promptdesk',
        'StartupWMClass=promptdesk.desktop',
        'Categories=Utility;Office;',
        `Comment=${productName} · ${tagline}`,
        '',
      ].join('\n'),
      'utf8',
    ),
  });
  const iconSizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
  for (const size of iconSizes) {
    const file = path.join(iconsDir, `${size}x${size}.png`);
    if (!existsSync(file)) continue;
    dataEntries.push({
      name: `./usr/share/icons/hicolor/${size}x${size}/apps/promptdesk.png`,
      type: '0',
      mode: 0o644,
      mtime: now,
      data: readFileSync(file),
    });
  }
  const dataTar = gzipSync(createTar(dataEntries, now), { level: 9 });

  /* control.tar.gz */
  const installedBytes = dataEntries.reduce((sum, entry) => sum + (entry.data ? entry.data.length : 0), 0);
  const installedKb = Math.ceil(installedBytes / 1024);
  const control = [
    'Package: promptdesk',
    `Version: ${version}`,
    'Section: utils',
    'Priority: optional',
    `Architecture: ${arch}`,
    `Installed-Size: ${installedKb}`,
    `Maintainer: ${maintainer}`,
    'Depends: libgtk-3-0 | libgtk-3-0t64, libnotify4, libnss3, libxss1, libxtst6, xdg-utils, libatspi2.0-0 | libatspi2.0-0t64, libuuid1, libsecret-1-0, libgbm1, libasound2 | libasound2t64, libx11-xcb1, libxdamage1, libxrandr2, libxfixes3, libxcomposite1, libxcursor1, libxi6, libdrm2, libatk1.0-0 | libatk1.0-0t64, libatk-bridge2.0-0 | libatk-bridge2.0-0t64, libcups2 | libcups2t64, libpango-1.0-0, libcairo2, libxkbcommon0, libxshmfence1',
    'Recommends: libappindicator3-1',
    'Homepage: https://promptdesk.app',
    `Description: ${productName} · ${tagline}桌面客户端`,
    ` ${productName} · ${tagline}桌面客户端：本地优先的提示词项目与记事本管理。`,
    ' 独立桌面窗口运行，数据保存在 ~/.promptdesk，支持导入导出备份与按天快照。',
    '',
  ].join('\n');
  const postinst = [
    '#!/bin/sh',
    'set -e',
    `if [ -f /${INSTALL_DIR}/chrome-sandbox ]; then chmod 4755 /${INSTALL_DIR}/chrome-sandbox || true; fi`,
    'if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database -q /usr/share/applications || true; fi',
    'if command -v gtk-update-icon-cache >/dev/null 2>&1; then gtk-update-icon-cache -q -t /usr/share/icons/hicolor || true; fi',
    '',
  ].join('\n');
  const postrm = [
    '#!/bin/sh',
    'set -e',
    'if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database -q /usr/share/applications || true; fi',
    '',
  ].join('\n');
  const controlEntries = [
    { name: './', type: '5', mode: 0o755 },
    { name: './control', type: '0', mode: 0o644, data: Buffer.from(control, 'utf8') },
    { name: './postinst', type: '0', mode: 0o755, data: Buffer.from(postinst, 'utf8') },
    { name: './postrm', type: '0', mode: 0o755, data: Buffer.from(postrm, 'utf8') },
  ];
  const controlTar = gzipSync(createTar(controlEntries, now), { level: 9 });

  /* ar 归档：!<arch>\n + 三个成员（debian-binary 必须最先） */
  const deb = Buffer.concat([
    Buffer.from('!<arch>\n', 'ascii'),
    arMember('debian-binary', Buffer.from('2.0\n', 'ascii'), now),
    arMember('control.tar.gz', controlTar, now),
    arMember('data.tar.gz', dataTar, now),
  ]);
  writeFileSync(outFile, deb);
  return { outFile, size: deb.length, installedKb, files: dataEntries.length };
}
