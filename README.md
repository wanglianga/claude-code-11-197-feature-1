# 多语导向牌待字校样台（A/B 同名版次换版）

车站入口单块导向牌的**待字校样、签认与退回**应用，使用 **React 19 + TypeScript + Vite 6** 实现。
同一块牌存在 A / B 两个同名版次：区域、站码 `B12`、中阿对照文案“出口 B12 · المخرج”与符号 PUA 码位
（`U+E100/U+E105`）两版完全一致，只有字形轮廓与前进宽度不同——40 CSS px 字号下成对符号
**A 版宽 36 px、B 版宽 60 px**。

| 版次 | 字形子集（区域 0） | 成对符号契约宽 @40px | 符号码位 |
| --- | --- | --- | --- |
| A | `fonts/A-0.woff2`（18,152 B） | 36 px | `U+E100 / U+E105` |
| B | `fonts/B-0.woff2`（18,596 B） | 60 px | `U+E100 / U+E105`（同码位、不同轮廓） |

题目附件 `/task-input/fixture.zip`（根目录 feature=1「待字校样」）中的两个本区字形子集已纳入本工程
`public/fonts/`，构建时原样发布到 `dist/fonts/`。

## 修订点（相对题给旧台）

旧实现 `fixture/src/main.tsx`（`VITE_SIGN_CASE=1`）的问题与本修订的对应处理：

1. **符号尚未成形就放行签认**：旧台在 `Promise.all` 字体加载期间签认按钮始终可点。
   → 签认硬门禁：仅当本版字形子集加载完成、`document.fonts.check` 通过 **且** Canvas 实测成对宽度
   与版次契约一致（A=36/B=60，容差 1.5px）后，按钮才启用；`onClick` 内再做一次状态兜底，
   禁用按钮的程序化点击也不会产生记录。
2. **字形到达后把正在读的文字挤走**：旧 CSS 的 `--mark-space` 从未赋值，符号槽宽度随回退字形变化。
   → 符号槽绝对定位在左侧固定保留区，文案整体使用固定左留白（最大槽宽 60px + 12px 间距）；
   槽宽按当前版次契约首帧预留（A=36/B=60），换版与字体到达都不改变站码横向起点。
   实测出口编号文字全程最大横向位移 **0 CSS px**（上限 4px）。
3. **A 版符号可能被算作 B 版呈现**：旧台首屏就并发加载 A-full、B-full 两个全量字体。
   → 每版只加载自己的本区子集（`A-0` / `B-0`），**绝不预取另一版、不加载 full 字体**；
   B 版等待期符号元素 `visibility:hidden` 且字体栈只含系统回退族、不含任何 `Board-*` 族，
   A 版字体此时根本不在文档中，无从冒充。客观验宽（36≠60）是第二道保险。
4. **等待期间无文字可核对**：旧台未成形时界面只剩回退方块。
   → 站码与中阿对照文案使用系统字体，字形到货前后始终完整可读、位置不变，等待期即可先行核对。
5. **退回语义缺失**：旧台“退回”只清 localStorage，不约束当前稿状态。
   → 退回本稿撤掉**当前稿唯一一份有效签认**（结构化记录与兼容回执键一并清除、回执置空、退回按钮禁用），
   已正确出画的校样状态保留；回到 A 版后命中字体缓存、立即重新出画，可继续核对并再次签认。
6. **传输预算无管控**：旧流程加载两个 full 字体（逾 100 KiB）。
   → 全程仅 `A-0`、`B-0` 两个子集各请求 1 次，打开到返回 A 版字形响应体实收
   **36,748 字节（35.89 KiB）**，远低于 **115 KiB** 预算；回 A 命中缓存零请求。

## 技术栈与目录

- React 19.1、TypeScript 5.9（strict）、Vite 6.3、`@vitejs/plugin-react` 4.4
- 验证：Playwright 1.55 + Chromium 140（Headless Shell）
- 复现服务器：Python 3 标准库 `serve.py`（托管 `dist/`，对 `/fonts/B-*` 施加额外 300ms 延时）

```
├── index.html                  # 入口 HTML
├── package.json / package-lock.json
├── tsconfig.json / vite.config.ts
├── Dockerfile / docker-compose.yml / .dockerignore
├── serve.py                    # 题给条件静态服务器（B 字形 +300ms）
├── public/fonts/               # A-0.woff2 / B-0.woff2（仅两个本区子集）
├── src/
│   ├── main.tsx / App.tsx / styles.css
│   ├── domain.ts               # A/B 版次契约、码位、槽宽、预算、签认记录类型
│   ├── hooks/useWaitingProof.ts# 换版状态机：加载→客观验宽→ready，签认/退回/竞态保护
│   ├── components/             # ProofCard（校样/门禁/退回）、TelemetryPanel（等待与预算）
│   └── lib/                    # urls / fontLoader / glyphVerify / records / telemetry
├── scripts/verify.mjs          # Playwright 端到端核验 harness（题设节流 + 规定顺序）
└── reports/                    # 验证产物：VERIFICATION.md、verification-report.json、截图
```

## 本地启动命令

环境已预装 Node 22.14（`/opt/node-22/bin/node`）与 Python 3.12（`/opt/python-3.12/bin/python3`）；
npm 已配置国内镜像。

```bash
# 1) 安装依赖（Playwright 浏览器二进制见“验证方式”）
npm install

# 2) 类型检查 + 生产构建（静态发布版输出到 dist/，相对基址可任意子路径托管）
npm run build

# 3a) 按随题条件复现：启动带 B 版字形 300ms 延时的静态服务器
python3 serve.py --port 8765          # 或 npm run serve:fixture
# 打开 http://127.0.0.1:8765/

# 3b) 或用 Vite 预览构建产物（无 300ms 服务端延时）
npm run preview                       # http://127.0.0.1:4173/

# 4) 开发模式（热更新）
npm run dev                           # http://127.0.0.1:5173/
```

### 一键 Docker / Compose

```bash
docker compose up --build
# 然后打开 http://127.0.0.1:8765/
```

镜像为多阶段构建：`node:22-alpine` 内 `npm ci && npm run build`（构建阶段设置
`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`，应用镜像不需要浏览器），运行时 `python:3.12-slim`
仅托管 `dist/` 并运行 `serve.py`（监听 `0.0.0.0:8765`，保留 B 字形 +300ms 延时与健康检查）。
本交付容器内无 Docker 守护进程，因此**未在本机实际构建镜像**；等价的运行/验证路径
（`npm run build` + `serve.py` + Chromium harness）已实际执行，见下。

## 测试账号

本项目是**纯前端校样台，没有注册、登录、角色或后端鉴权**，不存在测试账号/密码，
核验与手工操作均无需凭据。签认记录只保存在当前浏览器的 `localStorage`
（结构化键 `waiting-proof-record-v1`，兼容旧台回执键 `sign-approved`）；
点击“退回本稿”即清空当前稿有效签认。

## 验证方式

### 自动化端到端核验（已实际执行）

```bash
npm install
npm run build
npx playwright install chromium     # 首次运行需要；国内可加
                                     # PLAYWRIGHT_DOWNLOAD_HOST=https://cdn.npmmirror.com/binaries/playwright
npm run verify                       # 自动在随机端口启动 serve.py 并执行完整场景
```

`scripts/verify.mjs` 严格按题设条件驱动 **Chromium 140**：

- 视口 **720×640**、全新持久化 profile（空缓存）+ `Network.clearBrowserCache`；
- CDP `Emulation.setCPUThrottlingRate({ rate: 4 })`（**4 倍 CPU 降速**）；
- CDP `Network.emulateNetworkConditions`：下载 **300 KiB/s**（307200 B/s）、往返 **100 ms**；
- 由 `serve.py` 对 `/fonts/B-*` 施加**额外 300ms** 延时。

场景顺序与题面完全一致，且所有断言在**同一次浏览器会话**内完成：

1. 打开后以**起初正确显示的 A 版**为基准：先抓首帧门禁（按钮禁用、符号隐藏、文案已可读），
   等 `A-0` 实绘并客观验宽 36px，记录 **A 版首看等待**；
2. **换 B**：在 B 版字形等待帧内断言站码/中阿文案可读、符号 `hidden` 且字体栈不含任何 `Board-*`
   族（A 符号不算 B 呈现）、签认按钮硬禁用，程序化点击禁用按钮不产生记录；
3. B 版正确出画（`Board-B-0`、60px、同码位）后按钮才启用，记录**换版→可签认等待**；
4. **签认 B → 退回本稿**：有效签认被撤掉、回执置空，出画状态保留；
5. **回 A**：命中缓存不再发字形请求，A 重新出画并可再次签认（闭环恢复）；
6. 以 50ms 间隔的页面内几何采样核算站码全程横向位移与各版符号槽宽度；
7. 通过 Playwright 网络事件统计打开→返回 A 的字形请求数与响应体字节（115 KiB 预算）；
8. 关页重开、浏览器同 profile 重启，两次核对签认记录持久化。

也可复用已运行的服务器：`VERIFY_BASE_URL=http://127.0.0.1:8765 npm run verify`。
若 `python3` 不在 PATH，可用 `PYTHON_BIN=/opt/python-3.12/bin/python3 npm run verify`。

### 最近一次实测结论（2026-12-11，本容器内执行 `npm run verify`）

**35/35 断言全部通过，进程退出码 0**（完整明细见 [`reports/VERIFICATION.md`](reports/VERIFICATION.md)
与机器可读的 [`reports/verification-report.json`](reports/verification-report.json)，截图在 `reports/*.png`）：

| 验收项 | 实测结果 | 题面要求 |
| --- | --- | --- |
| A 版首看等待（页面遥测，自应用挂载起） | **311 ms** | 记录即可 |
| A 版首看等待（harness 墙钟，自导航起） | 1452 ms | 记录即可 |
| 换版 B → 可签认等待（遥测 / harness） | **446 ms / 452 ms** | 记录即可 |
| A / B 实际字形（canvas 成对宽） | 36.0 px / 60.0 px，`fonts.check` 通过 | 36 / 60（容差 1.5） |
| B 等待期签认门禁 | 按钮全程禁用，强制点击无记录 | 出画后才能签认 |
| B 等待期字体栈 | 仅系统回退族，无任何 `Board-*`，符号隐藏 | A 符号不算 B 呈现 |
| 退回结果 | 记录清空、回执置空、退回按钮禁用；回 A 可再签 | 撤掉本稿有效签认 |
| 站码横向位移（等待→正确出画全程） | **0 CSS px**（49 个采样帧） | ≤ 4 CSS px |
| 符号槽宽度 | A 恒 36px、B 恒 60px | 按版次契约预留 |
| 字形响应体（打开→返回 A） | **36,748 B = 35.89 KiB**（A-0/B-0 各 1 次） | ≤ 115 KiB |
| 回 A 字形请求 | 0 次（进程内缓存命中） | 不重复计费 |
| 持久化 | 关页重开、浏览器重启后记录均在 | 关页重开可查 |
| 页面/控制台错误 | 0 / 0 | 无未捕获错误 |

> 说明：等待毫秒随机器负载与调度略有波动，所有验收断言均基于阈值与确定性的
> 几何/字节/记录条件，不依赖固定耗时。页面遥测的 `firstPaintMs` 自 React 挂载起算，
> harness 墙钟值自导航起算，两者在报告中同时列出。

### 手工核对路径

1. `npm run build && python3 serve.py --port 8765`，浏览器以 720×640 打开
   `http://127.0.0.1:8765/`（DevTools 可设 CPU 4×、网络 300KiB/s + 100ms RTT；服务器已自带 B 字形 300ms 延时）。
2. A 版自动出画（成对宽 36px）后“签认当前校样”可用；点“切换到 B 版”，观察等待期
   站码 `B12` 与中阿文案始终可读、左侧符号槽留空、签认按钮灰色禁用。
3. B 版符号实际出画（更宽，60px）后按钮启用，可签认；点“退回本稿”，签认回执消失。
4. 点“切换到 A 版”，A 版符号立即恢复且站码位置不动，可再次签认；刷新/重开页面记录仍在。

## 页面内可观测接口

- `window.__PROOF_TELEMETRY__()`：每版阶段、`firstPaintMs`（A 版首看）、`switchWaitMs`
  （换版→可签认）、字形 URL/请求数/`encodedBodySize` 字节、实测宽度。
- `window.__PROOF_RECORD__()`：当前稿有效签认记录（无签认时为 `null`）。
- DOM 钩子：`article#proof[data-edition][data-state][data-signed]`、`[data-revision="A|B"]`、
  `#approve`、`#reject`、`#receipt[data-receipt-edition]`、`[data-station-code]`、
  `[data-mark-slot]`、`[data-glyph][data-glyph-ready]`、`#record-table`、`#telemetry-table`。

## 故障排查

- **Playwright 启动失败/缺系统库**：执行 `npx playwright install chromium`，必要时
  `npx playwright install-deps chromium`（需 root）。本容器中 Playwright 默认解析到的
  **Chromium Headless Shell 可直接运行，本交付全部验收均基于它**（同为 Chromium 140，
  CDP 节流/缓存清理/截图/字体行为与完整版一致）；同目录下的完整 Chromium 构建在本容器存在
  crashpad 启动异常（`Target page, context or browser has been closed`），故不要用
  `VERIFY_EXECUTABLE_PATH` 指向它，保持默认即可。
- **`serve.py` 提示找不到 dist**：先执行 `npm run build`。
- **端口 8765 被占用**：`python3 serve.py --port <其他端口>`，或用 `VERIFY_BASE_URL` 指向已有服务。
- **字体在本机显示为方块**：安装中文字体（本容器已有文泉驿正黑 `fonts-wqy-zenhei`）与
  覆盖阿拉伯文的字体（DejaVu）；站码与中阿文案使用系统字体栈，不依赖 Board 字体，到货前后始终完整可读。
