# 写作辅助网站

中文写作辅助网站。用户从一句话想法出发，依次经过素材分析、灵感方向、文体选择、两份提示词确认，最后生成正文并定稿导出。每个关键节点都由用户确认后推进。

## 使用的技术

- 服务端：Node.js 原生 `http` 模块，不依赖第三方框架。引擎要求 Node >= 22.5.0，使用内置 `node:sqlite`，无需编译原生模块。
- 浏览器端：原生 HTML / CSS / JavaScript，无构建步骤，单页应用通过 hash 路由切换页面。
- 加密：API Key 用 AES-256-GCM；密码用 PBKDF2 加随机盐；会话令牌用 HMAC 签名并写入数据库，可撤销。
- 模型接口：OpenAI 兼容的 `/chat/completions` 与 `/models`。正文使用 SSE 流式返回，其余任务使用普通 JSON 返回。

## 目录

- `index.html` / `styles.css` / `app.js`：浏览器端页面、样式和全部前端逻辑。`app.js` 是单文件实现，包含状态管理、各步骤页面、模型调用与校验器。
- `server/.env`：端口、会话时效、管理员邮箱、主密钥。此文件已加入 `.gitignore`，不要提交或展示其中的密钥值。
- `server/data/writing.db`：SQLite 数据库，已加入 `.gitignore`。
- `server/src/index.js`：服务入口与路由表，同时负责静态文件服务。
- `server/src/schema.js`：数据库建表与迁移；`seed.js` 提供初始提示词模板。
- `server/src/routes/`：按业务划分的接口，包含鉴权、服务商、素材、创作、草稿、反馈、导出、管理员、全量状态、模型代理。
- `server/src/llm.js`：模型调用层，处理超时、重试、JSON 解析和 SSE 流。
- `server/src/ai.js` / `lines.js`：任务路由、线路熔断、失败切备用线路、冷却恢复。
- `server/src/prompts.js` / `runtime.js`：提示词渲染、素材抽样、注入防护、模板版本与 AB 分流、配置热切换。
- `server/test-results/`：端到端与接入验证脚本、本地模拟模型服务、真实 Key 写入脚本。

## 启动与验证

- 启动后端：在 `server` 目录执行 `npm start`，地址 `http://127.0.0.1:8787/`。
- 开发模式：`npm run dev`，文件变化后自动重启。
- 健康检查：`GET /api/health`；运行指标：`GET /api/metrics`。
- 设置管理员密码：`npm run init-admin`，按提示输入至少 8 位密码。管理员邮箱取自 `.env` 的 `ADMIN_EMAIL`。
- 跑验证：先启动 `server/test-results/mock-llm.js`（端口 8799）提供模拟模型，再执行 `node server/test-results/e2e.js` 与 `node server/test-results/integration.js`。当前基线为 53 项端到端检查与 8 项接入检查全部通过。
- 验证脚本每次运行都要生成新的 id。数据库 id 是全局的，固定 id 在重复运行时会触发主键冲突。
- 验证脚本会往数据库写入测试账号和作品。需要干净环境时，单独清理这些账号，不要删除整个数据库文件。
- 更换真实模型 Key：执行 `server/test-results/apply-teamorouter.js`，它从本机配置读取 Key，加密后写入指定账号的服务商记录。保留此脚本供以后轮换使用。
- `local-test-server.mjs`（端口 8765）和 `mock-llm.js` 只用于验证，不参与正式运行。

## 架构约定

- 浏览器端所有请求统一走 `/api/*`，带 `credentials: 'same-origin'`。业务状态通过 `GET`/`PUT /api/state` 全量同步，模型调用通过 `POST /api/chat` 代理，浏览器不持有 API Key。
- 会话用 `HttpOnly` Cookie 保存，有效期 72 小时。登录后返回原页面。
- 创作状态机：`DRAFT` → `IDEA_PENDING` → `IDEA_SELECTED` → `GENRE_SET` → `PROMPT_REVIEW` → `STYLE_PENDING` → `STYLE_READY` → `DRAFTING` → `FINAL`。`STYLE_PENDING` 可以直接跳到 `DRAFTING`（用户不学文风时），定稿后允许回到 `DRAFTING` 重新生成。状态命名与合法跳转以 `app.js` 的 `FLOW` 和 `LEGAL` 为准。
- 模型任务白名单：`analyze`、`ideas`、`genre`、`writingPrompt`、`style`、`draft`。服务商按任务分配，失败时按线路熔断规则切换备用线路。
- 六个 JSON 任务先按 `server/src/validators.js` 的校验器检查结果，不合格时带错误信息重试一次。校验器与浏览器端保持同一套规则，改动时要同步两端。
- 提示词模板按版本存数据库，管理员接口修改后清内存缓存即可生效。AB 规则按任务和用户稳定分流，同一用户始终落在同一版本。
- 用户材料用明确边界包起来并要求模型只当数据看待，对应 `prompts.js` 的 `guard`。开关存在 `app_config` 的 `injectionGuard`。
- 业务表都带 `user_id`，所有查询按当前用户过滤。密码存散列，API Key 加密后只返回掩码提示，响应与导出里不出现明文。

## 推理模型的注意事项

当前真实模型是 TeamoRouter 的 `hy4-flash`，属于推理模型。调用它时遵守以下约定：

- JSON 任务不依赖 `response_format: json_object`。该模型在开启此参数时会把输出预算消耗在思考过程，`content` 返回空内容。改为用提示词约束 JSON 格式。
- `server/src/routes/chat.js` 把 token 预算放大到请求值的 3 倍，下限 3000，避免推理过程挤占正文输出空间。
- 测试连接的 `maxTokens` 设为 128。设为 1 时推理过程占满预算，连接测试会误报失败。
- 正文生成约需 60 秒以上，页面会显示逐字生成状态。这是模型本身的耗时，前端等待逻辑不要提前结束。

## 开发约定

- 标识符保持英文原名，包括变量名、函数名、类名。
- 注释使用中文，技术术语保留英文。
- 代码在出错位置直接失败，不在调用链里吞掉错误或用备选值掩盖问题。
- 修改完成后运行语法检查、健康检查和对应验证脚本，确认功能正常再交付。
- 用户可能撤回部分改动。继续编辑前重新读取文件当前内容，在现有状态上修改。
- 浏览器验证使用 Qoder 内置浏览器打开 `http://127.0.0.1:8787/`。外部浏览器验证需要先在设置里连接浏览器扩展。
- 当前前端没有管理员界面，管理员功能通过 `/api/admin/*` 接口提供。
