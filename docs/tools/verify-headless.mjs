/**
 * 验证 Vantage Dashboard（端口 42433）：
 *   1) 首屏 / 渲染 Overview
 *   2) 点击侧边栏 Customers → 懒加载 chunk 生效、路由跳转
 *   3) 访问不存在路径 → 404 页面 + 面包屑 "Not found"
 *   4) 收集运行期 console error / 未捕获异常
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BASE = process.argv[2] || 'http://localhost:42433'
const CHROME = process.argv[3] || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const OUT = process.argv[4] || tmpdir()
const DEBUG_PORT = Number(process.argv[5] || 9333)

const profile = mkdtempSync(join(tmpdir(), 'cdp-vantage-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitForDevtools() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`)
      if (res.ok) return
    } catch { /* not ready */ }
    await sleep(300)
  }
  throw new Error('CDP 调试端口未就绪')
}

async function findTarget(match) {
  for (let i = 0; i < 40; i++) {
    const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json()
    const t = list.find((x) => x.type === 'page' && (x.url || '').includes(match))
    if (t?.webSocketDebuggerUrl) return t
    await sleep(300)
  }
  throw new Error(`未找到匹配页面：${match}`)
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl)
  const pending = new Map()
  let id = 0
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data)
    if (m.id !== undefined) {
      const p = pending.get(m.id)
      if (p) { pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result) }
    }
  })
  return {
    ready: new Promise((r) => ws.addEventListener('open', r)),
    close: () => ws.close(),
    send: (method, params = {}) => new Promise((resolve, reject) => {
      const mid = ++id
      pending.set(mid, { resolve, reject })
      ws.send(JSON.stringify({ id: mid, method, params }))
    }),
  }
}

async function evaluate(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) {
    const d = r.exceptionDetails
    throw new Error(`EVAL_FAIL: ${d.text} | ${d.exception?.description || ''} | expr=${String(expression).slice(0, 160)}`)
  }
  return r.result.value
}

async function screenshot(cdp, name) {
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
  const p = join(OUT, name)
  writeFileSync(p, Buffer.from(shot.data, 'base64'))
  return p
}

/** 轮询直到页面出现指定文案 */
const waitForText = (needle, timeout = 8000) => `(async () => {
  const t0 = Date.now();
  const needle = ${JSON.stringify(needle)}.toLowerCase();
  while (Date.now() - t0 < ${timeout}) {
    if ((document.body.innerText || '').toLowerCase().includes(needle)) return { ok: true, waited: Date.now() - t0 };
    await new Promise(r => setTimeout(r, 120));
  }
  return { ok: false, waited: Date.now() - t0, sample: (document.body.innerText || '').slice(0, 200) };
})()`

const results = { assertions: [] }
const assert = (name, pass, detail) => results.assertions.push({ name, pass, ...detail })

const chrome = spawn(CHROME, [
  '--headless=new',
  '--no-sandbox',
  '--disable-gpu',
  '--no-proxy-server',
  '--proxy-bypass-list=*',
  '--hide-scrollbars',
  '--window-size=1440,900',
  `--remote-debugging-port=${DEBUG_PORT}`,
  `--user-data-dir=${profile}`,
  `${BASE}/`,
])

try {
  await waitForDevtools()
  const target = await findTarget('/')
  const cdp = connect(target.webSocketDebuggerUrl)
  await cdp.ready
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')

  // 注入错误收集器（跨 reload 生效）
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__errs = [];
      window.addEventListener('error', e => window.__errs.push('error: ' + (e.message || e.type)));
      window.addEventListener('unhandledrejection', e => window.__errs.push('rejection: ' + String(e.reason)));
      const ce = console.error.bind(console);
      console.error = (...a) => { window.__errs.push('console.error: ' + a.map(String).join(' ').slice(0, 300)); ce(...a); };`,
  })

  // 1. 首屏
  await cdp.send('Page.navigate', { url: `${BASE}/` })
  for (let i = 0; i < 60; i++) {
    const ready = await evaluate(cdp, `!!document.body && document.readyState === 'complete'`).catch(() => false)
    if (ready) break
    await sleep(200)
  }
  await sleep(1500)
  const home = JSON.parse(await evaluate(cdp, `JSON.stringify({
    path: location.pathname,
    hasTitle: /monthly recurring revenue/i.test(document.body.innerText || ''),
    navItems: [...document.querySelectorAll('nav a')].map(a => a.getAttribute('href')),
    skeletonCount: document.querySelectorAll('.v-skeleton').length,
    kpiCount: document.querySelectorAll('.v-card').length
  })`))
  assert('首屏渲染 Overview', home.hasTitle === true, { path: home.path, cards: home.kpiCount, skeletons: home.skeletonCount })
  assert('侧边栏 5 个导航项', home.navItems.length === 5, { navItems: home.navItems })
  results.screenshotHome = await screenshot(cdp, 'vantage-home.png')

  // 2. 点击 Customers（验证懒加载 chunk + 路由）
  const clicked = await evaluate(cdp, `(() => {
    const a = [...document.querySelectorAll('a')].find(x => x.getAttribute('href') === '/customers');
    if (!a) return 'no-link';
    a.click();
    return 'clicked';
  })()`)
  const custRaw = await evaluate(cdp, waitForText('Health', 8000))
  const cust = typeof custRaw === 'string' ? JSON.parse(custRaw) : custRaw
  const custPath = await evaluate(cdp, 'location.pathname')
  assert('点击 Customers 完成跳转', clicked === 'clicked' && custPath === '/customers', { clicked, path: custPath })
  assert('Customers 内容已渲染（懒加载 chunk 到达）', cust.ok === true, { waitedMs: cust.waited })
  results.screenshotCustomers = await screenshot(cdp, 'vantage-customers.png')

  // 3. 访问不存在的路径 → 404（整页 reload，模拟直接输入地址）
  await evaluate(cdp, `location.href = ${JSON.stringify(BASE + '/does-not-exist')}`)
  await sleep(2500)
  const nf = JSON.parse(await evaluate(cdp, `JSON.stringify({
    path: location.pathname,
    hasTitle: (document.body.innerText || '').includes('This page does not exist'),
    crumb: (document.querySelector('[aria-label="Breadcrumb"]')?.innerText || '').trim(),
    showsPath: (document.body.innerText || '').includes('/does-not-exist'),
    shellAlive: !!document.querySelector('nav')
  })`))
  assert('404 页面渲染', nf.hasTitle === true, { path: nf.path })
  assert('404 显示请求路径', nf.showsPath === true, {})
  assert('404 面包屑为 Not found', /Not found/i.test(nf.crumb), { crumb: nf.crumb })
  assert('404 保留应用外壳（侧边栏可用）', nf.shellAlive === true, {})
  results.screenshot404 = await screenshot(cdp, 'vantage-404.png')

  // 4. 运行期错误
  const errs = await evaluate(cdp, 'JSON.stringify(window.__errs || [])')
  results.runtimeErrors = JSON.parse(errs)

  cdp.close()
} catch (err) {
  results.fatal = err.message
} finally {
  chrome.kill()
}

console.log(JSON.stringify(results, null, 2))
