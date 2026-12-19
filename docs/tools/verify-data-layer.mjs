/**
 * 验证数据层接线：/users/me 查询是否真的驱动了外壳文案。
 *   mock 模式：文案来自 src/api/mock/users.ts，不应有任何 /api/ 网络请求
 *   http 模式：应看到 /api/users/me 请求；后端不存在时应降级而不是白屏
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BASE = process.argv[2]
const CHROME = process.argv[3]
const OUT = process.argv[4] || tmpdir()
const DEBUG_PORT = Number(process.argv[5] || 9411)
const MODE = process.argv[6] || 'mock'

const profile = mkdtempSync(join(tmpdir(), 'cdp-api-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitForDevtools() {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`)).ok) return } catch { /* retry */ }
    await sleep(300)
  }
  throw new Error('CDP 端口未就绪')
}

const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--no-proxy-server', '--proxy-bypass-list=*',
  '--hide-scrollbars', '--window-size=1440,900',
  `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, `${BASE}/`,
])

const results = { mode: MODE, assertions: [] }
const assert = (name, pass, detail = {}) => results.assertions.push({ name, pass, ...detail })

try {
  await waitForDevtools()
  const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json()
  const page = list.find((t) => t.type === 'page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  const pending = new Map()
  let id = 0
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result) }
  })
  await new Promise((r) => ws.addEventListener('open', r))
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mid = ++id; pending.set(mid, { resolve, reject }); ws.send(JSON.stringify({ id: mid, method, params }))
  })
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(`EVAL_FAIL ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description || ''}`)
    return r.result.value
  }

  await send('Page.enable'); await send('Runtime.enable')
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__errs = [];
      window.addEventListener('error', e => window.__errs.push('error: ' + (e.message || e.type)));
      window.addEventListener('unhandledrejection', e => window.__errs.push('rejection: ' + String(e.reason)));
      const ce = console.error.bind(console);
      console.error = (...a) => { window.__errs.push('console.error: ' + a.map(String).join(' ').slice(0, 240)); ce(...a); };`,
  })
  await send('Page.navigate', { url: `${BASE}/` })
  for (let i = 0; i < 60; i++) {
    if (await evaluate(`!!document.body`).catch(() => false)) break
    await sleep(200)
  }

  // 等查询落地：mock 280ms，http 模式等更久
  const wait = MODE === 'mock' ? 3000 : 5000
  await sleep(wait)

  const snap = JSON.parse(await evaluate(`JSON.stringify({
    sidebar: (document.querySelector('aside')?.innerText || '').replace(/\\s+/g, ' ').trim(),
    avatar: [...document.querySelectorAll('header span, aside span')].map(s => s.textContent.trim()).filter(t => /^[A-Z]{1,2}$/.test(t)),
    greeting: [...document.querySelectorAll('p')].map(p => p.innerText).find(t => t.includes('Welcome back')) || '',
    footer: (document.querySelector('footer')?.innerText || '').replace(/\\s+/g, ' ').trim(),
    hasKpi: /monthly recurring revenue/i.test(document.body.innerText),
    apiCalls: performance.getEntriesByType('resource').map(r => r.name)
      .filter(n => !n.includes('/src/') && n.includes('/api/')),
    errs: window.__errs
  })`))

  if (MODE === 'mock') {
    assert('侧边栏显示 mock 用户名 Ava Reyes', snap.sidebar.includes('Ava Reyes'), { sidebar: snap.sidebar.slice(0, 120) })
    assert('侧边栏显示 workspace 名与套餐', /acme inc\./i.test(snap.sidebar) && /scale/i.test(snap.sidebar), { sidebar: snap.sidebar.slice(0, 160) })
    assert('头像首字母由用户名派生', snap.avatar.includes('AR'), { avatar: snap.avatar })
    assert('概览问候语使用用户名与 workspace', snap.greeting.includes('Ava') && snap.greeting.includes('Acme Inc.'), { greeting: snap.greeting })
    assert('页脚使用 workspace 名', snap.footer.includes('Acme Inc. workspace'), { footer: snap.footer })
    assert('KPI 仍然渲染（查询不阻塞看板）', snap.hasKpi === true, {})
    assert('mock 模式未发出任何 /api/ 请求', snap.apiCalls.length === 0, { apiCalls: snap.apiCalls })
    assert('无运行期错误', snap.errs.length === 0, { errs: snap.errs })
  } else {
    assert('http 模式确实请求了 /api/users/me', snap.apiCalls.some((n) => n.includes('/users/me')), { apiCalls: snap.apiCalls.slice(0, 5) })
    assert('后端缺失时不白屏，KPI 仍渲染', snap.hasKpi === true, {})
    assert('查询失败后问候语降级而非崩溃', snap.greeting.length > 0, { greeting: snap.greeting })
  }

  const shot = await send('Page.captureScreenshot', { format: 'png' })
  const p = join(OUT, `api-${MODE}.png`)
  writeFileSync(p, Buffer.from(shot.data, 'base64'))
  results.screenshot = p

  ws.close()
} catch (err) {
  results.fatal = err.message
} finally {
  chrome.kill()
}

console.log(JSON.stringify(results, null, 2))
