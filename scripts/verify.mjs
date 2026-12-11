// 待字校样端到端核验 harness（Playwright + Chromium）。
//
// 严格按题目条件执行：
//   - 720×640 视口、全新持久化 profile（空缓存）
//   - CDP CPU 4× 降速
//   - CDP 网络节流：下载 300 KiB/s、往返 100 ms
//   - 由项目根 serve.py 提供 dist，并对 /fonts/B-* 施加额外 300ms 延时
//
// 场景顺序（与题面一致，同一次会话内完成全部验收）：
//   1) 打开后以起初正确显示的 A 版为基准：等 A-0 实绘（36px），记录 A 版首看等待；
//   2) 换 B：B-0 等待期站码/中阿文案仍可读、符号隐藏且不挂任何 Board 族
//      （A 版符号不算 B 版呈现）、签认按钮硬禁用；
//   3) B 版正确出画（60px、同码位不同轮廓）后才可签认，记录换版→可签认等待；
//   4) 签认 B → 退回本稿：有效签认被撤掉；
//   5) 回 A：字体命中缓存不再请求，A 重新出画可继续核对并再次签认；
//   6) 全程几何采样：站码等待→出画横向位移 ≤ 4 CSS px；
//   7) 全程字形流量：仅 A-0/B-0 各 1 次，响应体合计 ≤ 115 KiB；
//   8) 关页重开、浏览器同 profile 重启，核对签认记录持久化。
//
// 用法：
//   node scripts/verify.mjs                 # 自动启动 serve.py
//   VERIFY_BASE_URL=http://127.0.0.1:8765 node scripts/verify.mjs  # 复用已运行服务器
//   PYTHON_BIN=/opt/python-3.12/bin/python3 node scripts/verify.mjs

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPORT_DIR = join(ROOT, 'reports');
const PROFILE_DIR = join(ROOT, '.verify-profile');
const PYTHON_BIN = process.env.PYTHON_BIN || 'python3';
const EXECUTABLE_PATH = process.env.VERIFY_EXECUTABLE_PATH || undefined;
const PLAYWRIGHT_VERSION = JSON.parse(readFileSync(join(ROOT, 'node_modules/playwright/package.json'), 'utf8')).version;

const CFG = {
  viewport: { width: 720, height: 640 },
  deviceScaleFactor: 1,
  cpuRate: 4,
  downloadThroughputBytesPerSec: 300 * 1024, // 300 KiB/s
  uploadThroughputBytesPerSec: 300 * 1024,
  rttMs: 100,
  bFontExtraDelayMs: 300,
  glyphBudgetBytes: 115 * 1024, // 115 KiB
  maxStationShiftPx: 4,
  glyphWidthTolerancePx: 1.5,
  expected: {
    A: { font: 'A-0', file: 'A-0.woff2', fileBytes: 18152, widthAt40: 36, codepoints: ['U+E100', 'U+E105'] },
    B: { font: 'B-0', file: 'B-0.woff2', fileBytes: 18596, widthAt40: 60, codepoints: ['U+E100', 'U+E105'] },
  },
  stationCode: 'B12',
  wording: '出口 B12 · المخرج',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolvePort(port));
    });
    server.on('error', reject);
  });
}

// 页面文档起点注入：50ms 间隔记录站码、符号槽与符号元素的几何/样式，
// 用于计算“等待 → 正确出画”期间站码文字的最大横向位移，并留存等待期样式证据。
const GEOMETRY_INIT_SCRIPT = `
(() => {
  window.__GEOM_SAMPLES__ = [];
  const t0 = performance.now();
  const tick = () => {
    const t = performance.now() - t0;
    const card = document.querySelector('article#proof');
    const code = card?.querySelector('[data-station-code]');
    const slot = card?.querySelector('[data-mark-slot]');
    const glyph = card?.querySelector('[data-glyph]');
    if (!card || !code) return;
    const cr = code.getBoundingClientRect();
    const sr = slot ? slot.getBoundingClientRect() : null;
    const gr = glyph ? glyph.getBoundingClientRect() : null;
    const glyphStyle = glyph ? getComputedStyle(glyph) : null;
    window.__GEOM_SAMPLES__.push({
      t: Math.round(t),
      edition: card.getAttribute('data-edition'),
      state: card.getAttribute('data-state'),
      codeX: Math.round(cr.x * 1000) / 1000,
      codeW: Math.round(cr.width * 1000) / 1000,
      slotW: sr ? Math.round(sr.width * 1000) / 1000 : null,
      glyphBoxW: gr ? Math.round(gr.width * 1000) / 1000 : null,
      glyphVisibility: glyphStyle ? glyphStyle.visibility : null,
      glyphFamily: glyphStyle ? glyphStyle.fontFamily : null,
      glyphReady: glyph ? glyph.getAttribute('data-glyph-ready') : null,
      approveDisabled: document.querySelector('#approve')?.disabled ?? null,
    });
  };
  tick();
  setInterval(tick, 50);
})();
`;

const checkResults = [];
function check(name, pass, detail = '') {
  checkResults.push({ name, pass: !!pass, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
  const tag = pass ? 'PASS' : 'FAIL';
  console.log(`[${tag}] ${name}${detail ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
  if (!pass) throw new Error(`断言失败：${name} ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
}

async function applyEmulation(cdp) {
  await cdp.send('Network.enable');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CFG.cpuRate });
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: CFG.rttMs,
    downloadThroughput: CFG.downloadThroughputBytesPerSec,
    uploadThroughput: CFG.uploadThroughputBytesPerSec,
  });
}

async function attachTraffic(page) {
  const requests = new Map();
  const responses = [];
  const bodyJobs = [];
  page.on('request', (req) => {
    const u = req.url();
    if (u.includes('/fonts/') && /\.woff2(\?|$)/.test(u)) {
      requests.set(u, (requests.get(u) || 0) + 1);
    }
  });
  page.on('response', (res) => {
    const u = res.url();
    if (u.includes('/fonts/') && /\.woff2(\?|$)/.test(u)) {
      const job = res
        .body()
        .then((buf) => responses.push({ url: u, status: res.status(), bytes: buf.length }))
        .catch((err) => responses.push({ url: u, status: res.status(), bytes: 0, error: String(err) }));
      bodyJobs.push(job);
    }
  });
  return {
    requests,
    responses,
    async settle() {
      await Promise.allSettled(bodyJobs);
    },
  };
}

/** 独立 canvas 审计当前版次符号：族名、码位、实绘宽度、fonts.check */
async function glyphAudit(page, edition) {
  return page.evaluate((ed) => {
    const expected = { A: { family: 'Board-A-0', width: 36 }, B: { family: 'Board-B-0', width: 60 } }[ed];
    const glyphEl = document.querySelector('[data-glyph]');
    const pair = glyphEl?.textContent || '';
    const computedFamily = glyphEl ? getComputedStyle(glyphEl).fontFamily : '';
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    let canvasWidth = NaN;
    let checkPassed = false;
    if (ctx) {
      ctx.font = `40px "${expected.family}", monospace`;
      canvasWidth = ctx.measureText(pair).width;
      try {
        checkPassed = document.fonts.check(`40px "${expected.family}"`, pair);
      } catch {
        checkPassed = false;
      }
    }
    return {
      edition: ed,
      family: expected.family,
      computedFamily,
      boardApplied: computedFamily.includes(expected.family),
      pairCodepoints: Array.from(pair).map((c) => 'U+' + c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')),
      canvasWidth: Math.round(canvasWidth * 100) / 100,
      expectedWidth: expected.width,
      checkPassed,
      glyphReady: glyphEl?.getAttribute('data-glyph-ready'),
      visibility: glyphEl ? getComputedStyle(glyphEl).visibility : null,
    };
  }, edition);
}

/** 等待期快照：文案可读性、符号隐藏、字体栈不含任何 Board 族、签认门禁 */
async function waitingSnapshot(page) {
  return page.evaluate(() => {
    const card = document.querySelector('article#proof');
    const code = card?.querySelector('[data-station-code]');
    const wording = card?.querySelector('.wording');
    const glyph = card?.querySelector('[data-glyph]');
    const approve = document.querySelector('#approve');
    const gs = glyph ? getComputedStyle(glyph) : null;
    return {
      edition: card?.getAttribute('data-edition'),
      state: card?.getAttribute('data-state'),
      stationText: code?.textContent?.trim() || '',
      stationVisible: code ? getComputedStyle(code).visibility !== 'hidden' && code.getBoundingClientRect().width > 0 : false,
      wordingText: wording?.textContent?.trim() || '',
      wordingVisible: wording ? getComputedStyle(wording).visibility !== 'hidden' && wording.getBoundingClientRect().width > 0 : false,
      glyphVisibility: gs?.visibility || null,
      glyphFamily: gs?.fontFamily || null,
      glyphReady: glyph?.getAttribute('data-glyph-ready') || null,
      approveDisabled: approve?.disabled ?? null,
    };
  });
}

function analyzeGeometry(samples) {
  if (samples.length === 0) return { samples: 0, maxShiftPx: null, baselineX: null };
  const baselineX = samples[0].codeX;
  let maxShift = 0;
  let maxShiftAt = null;
  for (const s of samples) {
    const d = Math.abs(s.codeX - baselineX);
    if (d > maxShift) {
      maxShift = d;
      maxShiftAt = s.t;
    }
  }
  return {
    samples: samples.length,
    baselineX,
    maxShiftPx: Math.round(maxShift * 1000) / 1000,
    maxShiftAtMs: maxShiftAt,
    slotWidthsByEdition: ['A', 'B'].reduce((acc, ed) => {
      acc[ed] = [...new Set(samples.filter((s) => s.edition === ed).map((s) => s.slotW))];
      return acc;
    }, {}),
  };
}

function renderMarkdown(report) {
  const lines = [];
  lines.push('# 待字校样端到端核验报告');
  lines.push('');
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 结论：**${report.ok ? 'ALL CHECKS PASSED' : 'HAS FAILURES'}**`);
  lines.push(`- 环境：${report.environment.browser} / ${report.environment.ua}`);
  lines.push(`- Node：${report.environment.node}；Playwright：${report.environment.playwright}`);
  lines.push('');
  lines.push('## 题设条件');
  lines.push('');
  lines.push(`- 视口：${CFG.viewport.width}×${CFG.viewport.height} CSS px，deviceScaleFactor=${CFG.deviceScaleFactor}，全新 profile 空缓存`);
  lines.push(`- CPU 降速：${CFG.cpuRate}×；网络：下载 ${CFG.downloadThroughputBytesPerSec / 1024} KiB/s、往返 ${CFG.rttMs} ms`);
  lines.push(`- B 版字形服务端额外延时：${CFG.bFontExtraDelayMs} ms（serve.py）`);
  lines.push(`- 字形响应体预算：${CFG.glyphBudgetBytes} 字节（${CFG.glyphBudgetBytes / 1024} KiB）；站码位移上限：${CFG.maxStationShiftPx} CSS px`);
  lines.push('');
  lines.push('## 断言结果');
  lines.push('');
  lines.push('| # | 检查 | 结果 | 细节 |');
  lines.push('| --- | --- | --- | --- |');
  checkResults.forEach((c, i) => {
    lines.push(`| ${i + 1} | ${c.name} | ${c.pass ? '✅ PASS' : '❌ FAIL'} | ${String(c.detail || '').replace(/\|/g, '\\|').slice(0, 220)} |`);
  });
  lines.push('');
  lines.push('## 等待度量');
  lines.push('');
  lines.push('| 指标 | 页面遥测 (ms) | harness 实测 (ms) |');
  lines.push('| --- | --- | --- |');
  lines.push(`| A 版首看（打开→A 正确出画） | ${report.waits?.telemetryAFirstPaint ?? '—'} | ${report.waits?.harnessAFirstPaint ?? '—'} |`);
  lines.push(`| 换 B→可签认 | ${report.waits?.telemetryBSwitchWait ?? '—'} | ${report.waits?.harnessBSwitchWait ?? '—'} |`);
  lines.push('');
  lines.push('## 字形网络流量（打开 → 返回 A 版，同一会话）');
  lines.push('');
  lines.push(`- 字形响应体合计：**${report.traffic.totalBytes} 字节（${(report.traffic.totalBytes / 1024).toFixed(2)} KiB）**，预算 ${CFG.glyphBudgetBytes} 字节（${CFG.glyphBudgetBytes / 1024} KiB）：${report.traffic.budgetPass ? '✅ 成立' : '❌ 超支'}`);
  lines.push(`- 字形请求总数：${report.traffic.requestCount}`);
  lines.push('');
  lines.push('| URL | 请求次数 | 响应字节 |');
  lines.push('| --- | --- | --- |');
  for (const r of report.traffic.responses) lines.push(`| ${r.url.replace(report.server.baseUrl, '')} | ${r.requestCount} | ${r.bytes} |`);
  lines.push('');
  lines.push('## 几何位移');
  lines.push('');
  lines.push(`- 站码基线 x=${report.geometry?.baselineX}，最大横向位移 **${report.geometry?.maxShiftPx} CSS px**（上限 ${CFG.maxStationShiftPx}）`);
  lines.push(`- 各版符号槽实测宽度集合：${JSON.stringify(report.geometry?.slotWidthsByEdition)}`);
  lines.push('');
  lines.push('## 证据截图');
  lines.push('');
  for (const s of report.screenshots) lines.push(`- [${s.name}](./${s.name}.png)`);
  lines.push('');
  lines.push('## 复现命令');
  lines.push('');
  lines.push('```bash');
  lines.push('npm install');
  lines.push('npm run build');
  lines.push('npm run verify   # 自动启动 serve.py（含 B 字形 +300ms 延时）并执行本场景');
  lines.push('```');
  lines.push('');
  return lines.join('\n');
}

async function main() {
  mkdirSync(REPORT_DIR, { recursive: true });
  rmSync(PROFILE_DIR, { recursive: true, force: true });

  const screenshots = [];
  const screenshot = async (page, name, opts = {}) => {
    const file = join(REPORT_DIR, `${name}.png`);
    await page.screenshot({ path: file, fullPage: opts.fullPage ?? true });
    screenshots.push({ name, file: `reports/${name}.png` });
    console.log(`[shot] reports/${name}.png`);
  };

  // ---- 启动题给条件服务器（或复用外部 BASE_URL） ----
  const baseUrl = process.env.VERIFY_BASE_URL?.replace(/\/$/, '') || null;
  let serverProc = null;
  let actualBase = baseUrl;
  if (!baseUrl) {
    const port = await getFreePort();
    serverProc = spawn(PYTHON_BIN, ['serve.py', '--port', String(port)], {
      cwd: ROOT,
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const serverLog = [];
    const logStream = createWriteStream(join(REPORT_DIR, 'server.log'));
    serverProc.stdout.on('data', (d) => { serverLog.push(d.toString()); logStream.write(d); });
    serverProc.stderr.on('data', (d) => { serverLog.push(d.toString()); logStream.write(d); });
    actualBase = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 20000;
    for (;;) {
      try {
        const res = await fetch(`${actualBase}/`, { signal: AbortSignal.timeout(1000) });
        if (res.ok) break;
      } catch {
        if (Date.now() > deadline) throw new Error('serve.py 启动超时：\n' + serverLog.join(''));
        await sleep(200);
      }
    }
    console.log(`[server] ${actualBase} (serve.py, B-font +${CFG.bFontExtraDelayMs}ms)`);
  } else {
    console.log(`[server] 复用外部服务器 ${actualBase}`);
  }

  const report = {
    generatedAt: new Date().toISOString(),
    ok: false,
    conditions: CFG,
    server: { baseUrl: actualBase, spawned: !!serverProc, bFontExtraDelayMs: CFG.bFontExtraDelayMs },
    environment: {},
    checks: checkResults,
    waits: null,
    traffic: { responses: [], totalBytes: 0, requestCount: 0, budgetPass: false },
    geometry: null,
    reopen: { ok: false },
    restart: { ok: false },
    screenshots,
    consoleErrors: [],
    pageErrors: [],
    failures: [],
  };

  let context = null;
  let page = null;

  try {
    // ---- 全新持久化 profile（空缓存）启动 Chromium ----
    context = await chromium.launchPersistentContext(PROFILE_DIR, {
      headless: true,
      ...(EXECUTABLE_PATH ? { executablePath: EXECUTABLE_PATH } : {}),
      viewport: CFG.viewport,
      deviceScaleFactor: CFG.deviceScaleFactor,
      args: ['--no-first-run', '--no-default-browser-check'],
    });
    context.on('page', (p) => p.on('pageerror', (e) => report.pageErrors.push(String(e))));
    await context.addInitScript(GEOMETRY_INIT_SCRIPT);

    page = context.pages()[0] || (await context.newPage());
    page.on('pageerror', (e) => report.pageErrors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') report.consoleErrors.push(m.text()); });

    const ua = await page.evaluate(() => navigator.userAgent);
    const chromeVersion = ua.match(/(?:Headless)?Chrome\/([\d.]+)/)?.[1] || 'unknown';
    report.environment = {
      node: process.version,
      playwright: PLAYWRIGHT_VERSION,
      executablePath: EXECUTABLE_PATH || chromium.executablePath(),
      browser: `Chromium ${chromeVersion} (${ua.includes('HeadlessChrome') ? 'headless-shell' : 'full'})`,
      ua,
      platform: process.platform,
    };
    console.log(`[browser] ${report.environment.browser} | ${ua}`);

    const cdp = await context.newCDPSession(page);
    await applyEmulation(cdp);
    await cdp.send('Network.clearBrowserCache').catch(() => {});

    const traffic = await attachTraffic(page);

    // ---- 导航（节流条件在导航前已生效） ----
    const navStart = Date.now();
    await page.goto(`${actualBase}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    console.log(`[nav] domcontentloaded after ${Date.now() - navStart}ms`);

    const waitState = (edition, state, timeout = 60000) =>
      page.waitForSelector(`article#proof[data-edition="${edition}"][data-state="${state}"]`, { timeout });

    // ========== 阶段 1：A 版首看（基准） ==========
    // 首帧先抓到一次“未就绪”证据（按钮禁用、符号隐藏）
    const earlyA = await waitingSnapshot(page);
    check('A 版等待期签认按钮禁用且符号未呈现（首帧门禁）',
      earlyA.approveDisabled === true && earlyA.glyphVisibility === 'hidden' && earlyA.glyphReady === 'false',
      earlyA);
    check('A 版等待期站码与中阿对照文字已可读（不依赖字形到货）',
      earlyA.stationText === CFG.stationCode && earlyA.stationVisible
      && earlyA.wordingText.includes(CFG.stationCode) && earlyA.wordingText.includes('المخرج') && earlyA.wordingVisible,
      earlyA);

    await waitState('A', 'ready', 45000);
    const harnessAFirstPaint = Date.now() - navStart;
    await sleep(300); // 等若干采样帧
    const auditA = await glyphAudit(page, 'A');
    const teleA = await page.evaluate(() => window.__PROOF_TELEMETRY__().A);
    check('A 版正确出画：Board-A-0 已应用、fonts.check 通过、canvas 成对宽 36px（容差 1.5）',
      auditA.boardApplied && auditA.checkPassed
      && Math.abs(auditA.canvasWidth - CFG.expected.A.widthAt40) <= CFG.glyphWidthTolerancePx
      && auditA.glyphReady === 'true' && auditA.visibility === 'visible',
      auditA);
    check('A 版符号码位为 U+E100/U+E105（与 B 版同码位、轮廓不同）',
      JSON.stringify(auditA.pairCodepoints) === JSON.stringify(CFG.expected.A.codepoints), auditA.pairCodepoints);
    check('A 版首看等待已记录（遥测 firstPaintMs > 0）', (teleA.firstPaintMs ?? 0) > 0,
      { telemetry: teleA.firstPaintMs, harness: harnessAFirstPaint });
    const aReadyBtn = await page.locator('#approve').isDisabled();
    check('A 版出画后签认按钮启用', aReadyBtn === false);
    await screenshot(page, '01-a-first-look-ready');

    // A 首看阶段只允许请求 A-0，B 版字体不得预取
    await traffic.settle();
    const fontsAtA = [...traffic.requests.keys()].map((u) => u.split('/').pop());
    check('A 版首看阶段只请求 A-0.woff2（不预取 B 版/full 字体）',
      fontsAtA.length === 1 && fontsAtA[0] === 'A-0.woff2', fontsAtA);

    // ========== 阶段 2：换 B，等待期门禁 ==========
    await page.click('[data-revision="B"]');
    const switchStart = Date.now();

    // 快速轮询，必须抓到 B 的等待帧（未 ready 且按钮禁用）
    let sawBWaiting = false;
    let waitingEvidence = null;
    const waitDeadline = Date.now() + 8000;
    while (Date.now() < waitDeadline) {
      const snap = await waitingSnapshot(page);
      if (snap.edition === 'B' && snap.state !== 'ready') {
        sawBWaiting = true;
        waitingEvidence = snap;
        break;
      }
      await sleep(20);
    }
    check('换 B 后捕获到字形等待帧（B 版符号尚未成形）', sawBWaiting, waitingEvidence);
    check('B 版等待期签认按钮硬禁用', waitingEvidence?.approveDisabled === true, waitingEvidence);
    check('B 版等待期站码与中阿对照文字仍完整可读',
      waitingEvidence?.stationText === CFG.stationCode && waitingEvidence?.stationVisible === true
      && waitingEvidence?.wordingText.includes('المخرج') && waitingEvidence?.wordingVisible === true,
      waitingEvidence);
    check('B 版等待期符号隐藏（visibility=hidden、data-glyph-ready=false）',
      waitingEvidence?.glyphVisibility === 'hidden' && waitingEvidence?.glyphReady === 'false', waitingEvidence);
    check('B 版等待期字体栈不含任何 Board 族（A 版符号不能算作 B 版呈现）',
      !!waitingEvidence && !/Board-/.test(waitingEvidence.glyphFamily), waitingEvidence?.glyphFamily);

    // 硬闸门：等待期程序化点击禁用按钮不得产生签认
    await page.evaluate(() => document.querySelector('#approve').click());
    await sleep(300);
    const recordWhileWaiting = await page.evaluate(() => window.__PROOF_RECORD__());
    check('B 版等待期对禁用签认按钮点击不产生记录（硬闸门有效）', recordWhileWaiting === null,
      recordWhileWaiting);
    await screenshot(page, '02-b-waiting-gated');

    // ========== 阶段 3：B 版正确出画 ==========
    await waitState('B', 'ready', 45000);
    const harnessBSwitchWait = Date.now() - switchStart;
    await sleep(300);
    const auditB = await glyphAudit(page, 'B');
    const teleB = await page.evaluate(() => window.__PROOF_TELEMETRY__().B);
    check('B 版正确出画：Board-B-0 已应用、fonts.check 通过、canvas 成对宽 60px（容差 1.5）',
      auditB.boardApplied && auditB.checkPassed
      && Math.abs(auditB.canvasWidth - CFG.expected.B.widthAt40) <= CFG.glyphWidthTolerancePx
      && auditB.glyphReady === 'true' && auditB.visibility === 'visible',
      auditB);
    check('B 版与 A 版同码位但实测宽度不同（36→60），证明 A 符号未冒充 B 版',
      JSON.stringify(auditB.pairCodepoints) === JSON.stringify(CFG.expected.B.codepoints)
      && Math.abs(auditB.canvasWidth - auditA.canvasWidth) > 20,
      { A: auditA.canvasWidth, B: auditB.canvasWidth });
    check('换版→可签认等待已记录（遥测 switchWaitMs > 0）', (teleB.switchWaitMs ?? 0) > 0,
      { telemetry: teleB.switchWaitMs, harness: harnessBSwitchWait });
    const bReadyBtn = await page.locator('#approve').isDisabled();
    check('B 版出画后签认按钮才启用', bReadyBtn === false);
    await screenshot(page, '03-b-ready');

    report.waits = {
      telemetryAFirstPaint: teleA.firstPaintMs,
      harnessAFirstPaint,
      telemetryBSwitchWait: teleB.switchWaitMs,
      harnessBSwitchWait,
    };

    // ========== 阶段 4：签认 B → 退回本稿 ==========
    await page.click('#approve');
    await page.waitForSelector('#record-table tr[data-record-edition="B"]', { timeout: 10000 });
    const signedB = await page.evaluate(() => window.__PROOF_RECORD__());
    check('签认后生成 B 版有效签认记录（含站码、字形材料、两项等待）',
      signedB && signedB.edition === 'B' && signedB.stationCode === CFG.stationCode
      && signedB.fontStem === 'B-0' && signedB.firstPaintMs > 0 && signedB.switchWaitMs > 0,
      signedB);
    const receiptAfterSign = await page.locator('#receipt').getAttribute('data-receipt-edition');
    check('回执标记为 B 版且退回按钮变为可用',
      receiptAfterSign === 'B' && (await page.locator('#reject').isDisabled()) === false);
    await screenshot(page, '04-b-signed');

    await page.click('#reject');
    await page.waitForSelector('[data-records-empty="true"]', { timeout: 10000 });
    const afterReject = await page.evaluate(() => window.__PROOF_RECORD__());
    const receiptAfterReject = await page.locator('#receipt').getAttribute('data-receipt-edition');
    check('退回本稿后有效签认被撤掉（记录为空、回执置空、退回按钮禁用）',
      afterReject === null && receiptAfterReject === ''
      && (await page.locator('#reject').isDisabled()) === true,
      { afterReject, receiptAfterReject });
    check('退回后 B 版正确出画状态保留（仍可重新核对/签认）',
      (await page.getAttribute('article#proof', 'data-state')) === 'ready'
      && (await page.locator('#approve').isDisabled()) === false);
    await screenshot(page, '05-after-reject');

    // ========== 阶段 5：回 A 继续核对 ==========
    const requestsBeforeBackA = new Map(traffic.requests);
    await page.click('[data-revision="A"]');
    await waitState('A', 'ready', 20000);
    await sleep(300);
    const auditABack = await glyphAudit(page, 'A');
    check('回到 A 版后正确符号重新出画（Board-A-0、36px），可继续核对',
      auditABack.boardApplied && auditABack.checkPassed
      && Math.abs(auditABack.canvasWidth - CFG.expected.A.widthAt40) <= CFG.glyphWidthTolerancePx,
      auditABack);
    await traffic.settle();
    const newFontRequests = [...traffic.requests.entries()].filter(([u, n]) => (requestsBeforeBackA.get(u) || 0) < n);
    check('回 A 命中字体缓存，不再发起字形请求', newFontRequests.length === 0,
      newFontRequests.map(([u]) => u.split('/').pop()));

    // 退回后回 A 可再次签认，验证完整闭环
    await page.click('#approve');
    await page.waitForSelector('#record-table tr[data-record-edition="A"]', { timeout: 10000 });
    const signedA2 = await page.evaluate(() => window.__PROOF_RECORD__());
    check('回 A 后可再次签认（记录版次为 A，闭环恢复）',
      signedA2 && signedA2.edition === 'A' && signedA2.fontStem === 'A-0', signedA2);
    await screenshot(page, '06-back-to-a-resigned');

    // ========== 阶段 6：几何位移（全程采样） ==========
    const samples = await page.evaluate(() => window.__GEOM_SAMPLES__ || []);
    const geometry = analyzeGeometry(samples);
    report.geometry = geometry;
    check(`站码文字全程横向位移 ≤ ${CFG.maxStationShiftPx} CSS px（实测最大 ${geometry.maxShiftPx}px，基线 x=${geometry.baselineX}）`,
      geometry.maxShiftPx !== null && geometry.maxShiftPx <= CFG.maxStationShiftPx, geometry);
    check('符号槽宽度按版次契约预留（A=36px、B=60px，容差 0.6）',
      (geometry.slotWidthsByEdition.A || []).every((w) => Math.abs(w - 36) <= 0.6)
      && (geometry.slotWidthsByEdition.B || []).every((w) => Math.abs(w - 60) <= 0.6),
      geometry.slotWidthsByEdition);

    // 几何采样中的门禁证据：B 等待帧全部禁用且无 Board 族
    const bWaitingRows = samples.filter((s) => s.edition === 'B' && s.state !== 'ready');
    check('几何采样留存 B 版等待帧且全部为签认禁用、符号隐藏、无 Board 族',
      bWaitingRows.length > 0
      && bWaitingRows.every((s) => s.approveDisabled === true)
      && bWaitingRows.every((s) => s.glyphVisibility === 'hidden')
      && bWaitingRows.every((s) => !/Board-/.test(s.glyphFamily || '')),
      { frames: bWaitingRows.length });

    // ========== 阶段 7：传输预算（打开 → 返回 A，同一会话） ==========
    await traffic.settle();
    const respByUrl = new Map();
    for (const r of traffic.responses) {
      const cur = respByUrl.get(r.url) || { bytes: 0, statuses: [] };
      cur.bytes += r.bytes;
      cur.statuses.push(r.status);
      respByUrl.set(r.url, cur);
    }
    const trafficRows = [];
    let totalBytes = 0;
    let requestCount = 0;
    for (const [url, count] of traffic.requests) {
      const resp = respByUrl.get(url);
      const bytes = resp?.bytes || 0;
      totalBytes += bytes;
      requestCount += count;
      trafficRows.push({ url: url.replace(actualBase, ''), requestCount: count, bytes, status: resp?.statuses?.[0] });
    }
    report.traffic = {
      responses: trafficRows,
      totalBytes,
      totalKiB: Math.round((totalBytes / 1024) * 100) / 100,
      requestCount,
      budgetPass: totalBytes <= CFG.glyphBudgetBytes,
    };
    check(`打开至返回 A 版字形响应体实收 ${totalBytes} 字节（${(totalBytes / 1024).toFixed(2)} KiB）≤ 115 KiB`,
      totalBytes <= CFG.glyphBudgetBytes, { totalBytes, budget: CFG.glyphBudgetBytes });
    check('字形请求恰为 2 个本区子集（A-0/B-0 各 1 次，无 full 字体、无重复）',
      trafficRows.length === 2 && trafficRows.every((r) => r.requestCount === 1)
      && trafficRows.some((r) => r.url.endsWith('/fonts/A-0.woff2'))
      && trafficRows.some((r) => r.url.endsWith('/fonts/B-0.woff2')),
      trafficRows);
    for (const ed of ['A', 'B']) {
      const e = CFG.expected[ed];
      const row = trafficRows.find((r) => r.url.endsWith(`/fonts/${e.file}`));
      check(`${ed} 版字形流量与样本一致：${e.file} ${row?.bytes} 字节 / 请求 ${row?.requestCount} 次`,
        row?.bytes === e.fileBytes && row?.requestCount === 1,
        { rowBytes: row?.bytes, fileBytes: e.fileBytes });
    }

    // Resource Timing 交叉核对
    report.resourceTimingFonts = await page.evaluate(() =>
      performance.getEntriesByType('resource')
        .filter((e) => e.name.includes('/fonts/') && e.name.endsWith('.woff2'))
        .map((e) => ({ name: e.name.split('/').pop(), encodedBodySize: e.encodedBodySize, transferSize: e.transferSize, durationMs: Math.round(e.duration) })));

    check('会话期间无未捕获页面错误', report.pageErrors.length === 0, report.pageErrors);
    const meaningfulConsoleErrors = report.consoleErrors.filter((t) => !/favicon|Failed to load resource.*404/i.test(t));
    check('会话期间无控制台错误（favicon 404 除外）', meaningfulConsoleErrors.length === 0, meaningfulConsoleErrors.slice(0, 5));

    // ========== 阶段 8：关页重开（同一持久化 profile） ==========
    await page.close();
    page = await context.newPage();
    page.on('pageerror', (e) => report.pageErrors.push(String(e)));
    // 上下文级 addInitScript 对同一 context 的新页面同样生效，无需重复注册
    const cdp2 = await context.newCDPSession(page);
    await applyEmulation(cdp2);
    await page.goto(`${actualBase}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('article#proof[data-edition="A"][data-state="ready"]', { timeout: 45000 });
    const reopenRecord = await page.evaluate(() => window.__PROOF_RECORD__());
    report.reopen = { ok: true, record: reopenRecord };
    check('关页重开后仍查到 A 版有效签认（版次/站码/字形材料完整）',
      reopenRecord && reopenRecord.edition === 'A' && reopenRecord.stationCode === CFG.stationCode
      && reopenRecord.fontStem === 'A-0', reopenRecord);
    await screenshot(page, '07-reopen-record');

    // ---- 彻底关闭浏览器，同一 profile 重启再查 ----
    await context.close();
    context = null;
    context = await chromium.launchPersistentContext(PROFILE_DIR, {
      headless: true,
      ...(EXECUTABLE_PATH ? { executablePath: EXECUTABLE_PATH } : {}),
      viewport: CFG.viewport,
      deviceScaleFactor: CFG.deviceScaleFactor,
      args: ['--no-first-run', '--no-default-browser-check'],
    });
    page = context.pages()[0] || (await context.newPage());
    const cdp3 = await context.newCDPSession(page);
    await applyEmulation(cdp3);
    await page.goto(`${actualBase}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('#record-table tr[data-record-edition="A"]', { timeout: 45000 });
    const restartRecord = await page.evaluate(() => ({
      record: window.__PROOF_RECORD__(),
      storage: localStorage.getItem('waiting-proof-record-v1'),
      legacy: localStorage.getItem('sign-approved'),
    }));
    report.restart = { ok: true, ...restartRecord };
    check('浏览器同 profile 重启后 localStorage 中签认记录仍可查到',
      restartRecord.record?.edition === 'A' && restartRecord.storage?.includes('A-0')
      && restartRecord.legacy === 'A-0', restartRecord);
    await screenshot(page, '08-browser-restart-record');
  } catch (err) {
    report.failures.push(String(err?.stack || err));
    console.error('[ERROR] 场景中断：', err?.message || err);
    try {
      if (page && !page.isClosed()) await screenshot(page, 'error-state').catch(() => {});
    } catch {
      // ignore
    }
  } finally {
    report.checks = checkResults;
    report.ok = report.failures.length === 0 && checkResults.every((c) => c.pass);
    try { if (context) await context.close(); } catch { /* ignore */ }
    if (serverProc) {
      serverProc.kill('SIGTERM');
      await sleep(300);
      try { serverProc.kill('SIGKILL'); } catch { /* ignore */ }
    }
    writeFileSync(join(REPORT_DIR, 'verification-report.json'), JSON.stringify(report, null, 2));
    writeFileSync(join(REPORT_DIR, 'VERIFICATION.md'), renderMarkdown(report));
    console.log('\n================ 核验汇总 ================');
    console.log(`断言 ${checkResults.filter((c) => c.pass).length}/${checkResults.length} 通过；总体 ${report.ok ? 'PASS' : 'FAIL'}`);
    console.log('报告：reports/verification-report.json / reports/VERIFICATION.md');
    process.exit(report.ok ? 0 : 1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
