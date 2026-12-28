# 2026年京博AI大会 · 副屏实时听记系统（Demo 工程包）

一套可本地运行的「导播台 + 75 寸副屏」实时听记方案：

- **主屏**继续播汇报 PPT；**副屏（75 寸电视）**只展示实时字幕与突然弹出的金句 / 名词卡。
- **导播台**放在操作员自己电脑上，负责开始 / 暂停 / 继续 / 停止、切换音源与分析模型、查看完整转写与分析结果。
- 语音识别走百炼 **`qwen3-asr-flash-realtime`**；智能分析可在 **`qwen3.8-flash`**（千问 3.8 Flash）与 **`deepseek-v4.1-flash`**（DeepSeek 4.1 Flash）之间切换。

---

## 1. 快速开始

环境要求：Node.js ≥ 20（已用 v22 验证）、Chrome / Edge（捕获系统音频建议用外部浏览器，不要用聊天/办公软件的内嵌预览窗口）。

### 1.1 配置密钥

```bash
# Windows
copy .env.example .env.local
# macOS / Linux
cp .env.example .env.local
```

编辑 `.env.local`，把 `DASHSCOPE_API_KEY` 换成真实的百炼 API Key。

> 本工程包**故意不包含 `.env.local`**。如果拿到的是从原开发机拷来的完整目录，请把原目录里的 `.env.local` 复制进来，或用 `.env.example` 重新生成。`.env.local` 已在 `.gitignore` 中，请勿提交到代码库或再打包外发。

### 1.2 启动

- Windows：双击 `start-demo.bat`
- 或命令行：

```bash
npm install        # 工程包已附带 node_modules/ws，可跳过；缺少依赖时再执行
npm start          # 默认监听 http://127.0.0.1:3000
```

打开 **http://127.0.0.1:3000/**（导播台）。健康检查：`GET /api/health`。

### 1.3 现场 / 演示操作

1. 在导播台右上角点击 **「打开副屏大屏 ↗」**，弹出一个 1600×900 的窗口（地址形如 `/screen.html?sid=<会话ID>`）。
2. 把这个窗口拖到 75 寸电视所在的扩展屏，按 `F11` 全屏。主屏继续放 PPT。
   - 大屏窗口与导播台共用同一个 `sid` 会话（`localStorage.jb_sid`），刷新或断线会自动从服务端快照恢复。
   - 若浏览器拦截弹窗，允许本站弹窗后重试；也可以手动把提示里的地址复制到电视那台机器的浏览器（需能访问本地服务）。
3. 导播台选择音源：
   - **系统音频**：抓取电脑播放的声音（PPT 视频、会议软件外放等）。点击「开始捕获」后，在浏览器共享弹窗中选 **「整个屏幕」**（Windows 选窗口/标签页通常没有系统声），并 **勾选「分享系统音频」**。
   - **麦克风**：拾取现场人声。选「麦克风」后，音源右侧会出现设备下拉框，可选「默认输入（跟随系统）」或指定某个麦克风（例如蓝牙耳机 Hands-Free 麦克风），选择会被记住。**戴着耳机对着麦克风说话时请选“麦克风”，不要选“系统音频”。**
   - **演示模式**：无需任何硬件，自动播放约 40 秒模拟演讲，用于验收字幕、核心观点、金句礼花与名词卡。
4. 点击 **「开始捕获 / 开始演示」**。导播台“京小博”旁有 **输入电平条**：说话或播放声音时应明显跳动；连续 4 秒全静音会弹出明确提示（会按“系统音频 / 麦克风”给出不同排查建议）。
5. 点击 **「停止」** 会补收最后一句并生成最终分析；**「清空」** 让副屏回到待机页，之后可再次点「开始 / 重新开始」，**不需要重新打开副屏窗口**。

### 1.4 切换分析模型

导播台右上角「分析模型」下拉框：

| 界面名称 | 模型 ID |
| --- | --- |
| 千问 3.8 Flash | `qwen3.8-flash` |
| DeepSeek 4.1 Flash | `deepseek-v4.1-flash` |

切换后立即用新模型重算当前内容，并写入 `runtime-settings.json`（删掉该文件或改 `.env.local` 的 `ANALYSIS_MODEL` 可恢复默认）。

---

## 2. 副屏（75 寸电视）设计规范

现场 150 人、75 寸电视，观看距离较远，原则是**大字、低密度、强互动、不常驻**。所有尺寸按 16:9 视口 `vw` 缩放，以 1920×1080 为基准：

| 元素 | 规格 | 说明 |
| --- | --- | --- |
| 顶部状态栏 | 品牌 1.85vw、状态 1.08vw | 品牌标识、LIVE 状态、时间日期；字号克制不抢戏 |
| 实时字幕 | 当前句 **3.25vw**（1600×900 约 52px；1920×1080 约 62px），上一句 2.55vw 变暗 | 最多保留上一句 + 当前句 + 绿色光标的识别中句子，自动滚动淡出 |
| 核心观点条 | 2.08vw 加粗，一次只显示 1 条 | 底部浅色卡片，固定常驻但内容轮播：有新分析翻牌切换，多条观点每 7.5s 轮换；无观点时降级显示摘要要点 |
| 金句弹窗 | 5.1vw（超长自动降到 4.2vw / 3.5vw）全屏弹出 | **不常驻**。Canvas 礼花 + 倒计时进度条，8 秒自动收起；点击 / 空格 / Esc 可提前关闭；20 秒冷却避免遮挡字幕 |
| AI 名词卡 | 术语 3.15vw、解释 1.5vw、语境 1.12vw | **不常驻**。右侧滑入，9 秒收起；与金句互不叠屏（金句优先、名词卡顺延）；导播台手动查词也会同步弹出 |
| 待机页 | 5.8vw 标题 | 未开始时显示大会主视觉 / 等待导播开始；清空后回到待机页 |
| 状态横幅 | 1.05vw | 识别波动、重连、分析重试等状态提示，恢复后自动消失 |

主要文件：`public/screen.html`、`public/screen.css`、`public/screen.js`（只读展示端，只连 WebSocket，不接触密钥）。

弹窗节奏常量在 `public/screen.js` 顶部：`QUOTE_MS = 8000`、`TERM_MS = 9000`、`QUOTE_COOLDOWN_MS = 20000`，可直接调整。

---

## 3. 导播台（操作员电脑）

`public/index.html` / `styles.css` / `app.js`，保留完整信息供操作员核对与兜底：

- 音源切换、麦克风设备下拉、输入电平条、开始 / 暂停 / 继续 / 停止 / 清空
- 完整实时转写（带时间戳、字数/段数统计、自动滚底与“回到最新”）
- 摘要 / 核心知识点 / 金句 / 名词解释四张卡片（仅导播台可见，不投到副屏）
- 「立即分析」、手动术语解释（结果同时推送到副屏弹窗）
- 分析模型下拉、识别链路 / 本地服务状态灯、告警条、Toast 提示

---

## 4. 目录结构

```
.
├── server/
│   ├── index.mjs          静态服务 + /api/* + WebSocket /ws/live（会话注册与清理）
│   ├── session.mjs        LiveSession：生命周期、转写分段、分析调度、演示脚本、重置/重启、多端广播
│   ├── asr.mjs            AsrPipeline：百炼实时 ASR 容错桥接（超时/心跳/重连/补发/强制切段/优雅收尾）
│   ├── analyzer.mjs       分析提示词、JSON 规范化、术语解释、超时重试
│   └── env.mjs            读取 .env.local、脱敏日志、模型白名单
├── public/
│   ├── index.html / styles.css / app.js     导播台
│   ├── screen.html / screen.css / screen.js 75 寸副屏（大屏 + 礼花/名词卡弹窗）
│   ├── worklet-processor.js                 浏览器音频采集与 16k 降采样 AudioWorklet
│   └── favicon.svg
├── tests/
│   ├── asr_resilience.mjs  故障注入：上游断连、后端初始不可用、长段强制切段（纯 mock，无需联网）
│   ├── e2e.mjs             PCM 流直连本地服务的真实转写 + 分析验证
│   ├── ui_demo.mjs         无头 Chrome 双页面测试（导播台 + 副屏、弹窗、切模型、暂停恢复、清空）
│   ├── ui_mic.mjs          无头 Chrome 假麦克风回放：真实拾音→转写→分析全链路
│   └── fixtures/sample_16k.pcm  测试用 16k 单声道 PCM 样例
├── docs/screenshots/       关键界面截图（待机、字幕、金句礼花、名词卡、导播台）
├── .env.example            环境变量样例（真实密钥放 .env.local）
├── .gitignore
├── package.json / package-lock.json
├── start-demo.bat / start-demo.sh
└── README.md
```

---

## 5. 稳定性设计（最高优先级）

| 层级 | 机制 |
| --- | --- |
| 浏览器音频 | AudioWorklet 音频线程持续输出 16k 单声道 PCM（100ms/帧）；每 2.5s 服务端 JSON 心跳，9s 无心跳自动重连本地 WS；重连期间 PCM 本地缓存（约 32s）并在恢复后按序补传；AudioContext 被挂起自动 `resume()`；共享/麦克风轨道 `ended` 自动收尾 |
| 浏览器→服务 | 本地 WS 断线自动重连并重新 `reattach`；恢复后先发 `start`/队列指令，再放行 PCM，避免开头丢字；`beforeunload` 清理音频 |
| 服务→百炼 ASR | 连接超时 9s、会话就绪超时 9s；WS ping/pong 心跳（8s 发一次，22s 无 pong 判死）；断连指数退避自动重连（0.4s→5s）；期间音频入队（最多 45s），就绪后自动补发；单段识别失败只跳过该段并提示；连续讲话超过 12s 无断句时主动 `input_audio_buffer.commit` 强制切段 |
| 收尾 | 暂停/停止先发 `session.finish` 并等待 `session.finished`（带超时上限），最后一句不丢；停止有 10s 总超时兜底并自动回待机 |
| 智能分析 | 单飞队列（同一时刻仅一个请求，新结果排队）；单次 16s 超时，失败保留旧结果并指数退避重试；模型切换时丢弃旧模型迟到结果并强制重跑；最终分析失败最多重试 3 次并提示手动「立即分析」 |
| 多端同步 | 导播台与副屏共用 `sid`；副屏重连收到完整 `snapshot`；服务重启后同 `sid` 可原地重新开始；`reset` 广播让两端同时回待机 |

---

## 6. 二次开发指南

### 6.1 WebSocket 协议（`/ws/live?sid=<会话ID>`）

客户端 → 服务端：

| 类型 | 载荷 | 说明 |
| --- | --- | --- |
| `start` | `{source: 'display'\|'mic'\|'demo'}` | 在同一会话上开始/重新开始一轮（会广播 `reset`） |
| `pause` / `resume` / `stop` | — | 暂停（收尾当前识别连接）/ 恢复（新建识别连接）/ 停止并生成最终分析 |
| `reset` | — | 中止当前轮并回到待机 |
| `reattach` | — | 让服务端广播当前快照 |
| `analyze.now` | — | 立刻用当前转写刷新分析 |
| `explain` | `{term}` | 手动查词，结果广播到副屏弹窗 |
| `set.model` | `{model}` | 切换分析模型并持久化 |
| 二进制帧 | PCM16 / 16kHz / 单声道，小端 | 实时音频 |

服务端 → 客户端：`snapshot`、`reset`、`status`、`transcript.partial`、`transcript.final`、`speech`、`analysis.status`、`analysis.update`、`model.changed`、`explain.status`、`explain.result`、`explain.error`、`notice`、`heartbeat`。

### 6.2 常见改动位置

| 想改什么 | 改哪里 |
| --- | --- |
| 演示模式的演讲稿 | `server/session.mjs` 顶部 `DEMO_SCRIPT` 数组（每句约 3.5s） |
| 摘要 / 知识点 / 金句 / 术语的提炼规则、数量、语气 | `server/analyzer.mjs` 的 `ANALYSIS_SYSTEM_PROMPT`、`TERM_SYSTEM_PROMPT` 及 `normalizeAnalysis` |
| 金句/名词卡弹出时长、冷却、优先级 | `public/screen.js`：`QUOTE_MS`、`TERM_MS`、`QUOTE_COOLDOWN_MS`、`queueFromAnalysis`、`pumpPopups` |
| 大屏字号、配色、布局 | `public/screen.css`（`:root` 变量与各 `vw` 数值） |
| 礼花效果 | `public/screen.js` 的 `spawnConfetti` / `startConfetti` |
| 导播台样式与交互 | `public/index.html`、`public/styles.css`、`public/app.js` |
| 识别模型 / 切段时长 | `.env.local`：`ASR_MODEL`、`ASR_WS_URL`、`ASR_FORCE_COMMIT_MS` |
| 增加分析字段（如“待办/数据”） | `server/analyzer.mjs` 提示词 + 规范化 → `session.mjs` 透传 → `public/app.js`（导播台卡片）与 `public/screen.js`（副屏展示/弹窗） |
| 部署到局域网/服务器 | `.env.local` 改 `HOST=0.0.0.0`，注意：① 当前 `server/index.mjs` 的升级握手只允许 `localhost/127.0.0.1/[::1]` 来源，需要同步放开内网域名/IP；② 建议前面加 HTTPS 反向代理，否则浏览器 `getUserMedia/getDisplayMedia` 在非 localhost 下会被禁用；③ 大屏电视与导播台需能访问同一个服务地址 |

### 6.3 主要接口

- `GET /api/health` → `{ok, uptimeSec, keyConfigured, model, asrModel, sessions, activeSessions}`
- `GET /api/config` → 模型列表、默认模型、ASR 模型名、`keyConfigured`（不返回密钥）
- `POST /api/settings` `{model}` → 修改默认分析模型并写入 `runtime-settings.json`

---

## 7. 已验证记录

- `node tests/asr_resilience.mjs`：3 个故障场景通过（上游 1s 处断连恢复、后端初始不可用后拉起、长段强制 `commit`），断连期间音频字节 **0 丢失**。
- `node tests/e2e.mjs`：真实百炼 ASR + 千问分析，3 段转写、3 次增量分析、停止后补收尾句通过。
- `node tests/ui_demo.mjs`：无头 Chrome 双页面测试通过——副屏 16:9 无溢出、字幕 52px+、金句弹窗+礼花+自动关闭、PTP 名词卡弹出、导播台与副屏 0 报错、DeepSeek↔千问切换重算、副屏刷新快照恢复、暂停/继续/停止/清空、重开同一会话。
- `node tests/ui_mic.mjs`：假麦克风回放，真实 `getUserMedia → AudioWorklet → WebSocket → ASR → 分析 → 停止收尾` 通过。
- 静音检测：用静音假麦克风验证 4 秒后弹出“没有检测到声音”提示，说话/有音频时提示自动消失。

> `ui_demo.mjs` / `ui_mic.mjs` 需要先启动本地服务，并按脚本顶部注释以远程调试端口启动 Chrome；日常开发只需 `npm start`。
> 系统音频捕获依赖浏览器共享弹窗里的「分享系统音频」，无法完全自动化验证；同一条 PCM 通道已通过假麦克风回放验证。

---

## 8. 安全与现场注意

- 真实密钥只在 `.env.local`（服务端读取），前端只拿到 `keyConfigured: true/false`；所有服务端日志统一脱敏 `sk-*` / `Bearer *`；CSP 禁止外部脚本与资源。
- 现场用 Chrome / Edge 打开 `http://127.0.0.1:3000`，不要用聊天/办公软件的内嵌预览抓系统音频（容易只能拿到静音轨）。
- 戴着耳机/麦克风说话测试时音源选 **麦克风**；抓 PPT/视频声音时选 **系统音频** 并勾选「分享系统音频」。
- PTP 等名词解释由大模型根据上下文生成并标注「AI 解读 · 仅供参考」；内部固定术语表请在导播台「术语与文档」卡片上传或填写，保存后分析会优先采用词表定义。

---

## 9. 会前词表（导播台「术语与文档」）

- 上传 `.txt` / `.md` / `.csv` 或粘贴文本 → 「智能提取」→ 核对 → 「保存到后台」，词表存 `knowledge.json`。
- 四类内容：
  - **热词**：专有名词，随下一次开始捕获作为 `corpus_text` 传给实时语音识别做上下文偏置。
  - **同音纠错**（错词=正词）：字幕与转写落库前做确定性替换，例如 `金箔=京博`。实测 `corpus_text` 单独使用并不能纠正同音错字，纠错映射才是可靠手段。
  - **名词解释**（术语：解释）：注入分析提示词，大屏名词卡优先采用词表定义。
  - **背景资料**：注入分析提示词，帮助理解语境。
- 接口：`GET/POST /api/knowledge`、`POST /api/knowledge/extract`。
- 工程包不包含任何第三方品牌的界面元素或运行时依赖，前后端均为独立可迁移代码。
