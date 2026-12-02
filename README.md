# 写作辅助网站

一套中文写作工作台，把一句话想法变成可导出的定稿文章。每个关键节点由用户做选择，模型负责生成候选内容。

## 功能

完整流程：想法输入 → 素材分析 → 灵感方向 → 文体与篇幅 → 写作提示词确认 → 文风样本学习（可选）→ 正文生成 → 版本对比与定稿 → 导出。

- 灵感方向一次给出 3 至 5 张卡片，可「换一批」并排除已展示项。
- 两份提示词完整展示，可手动修改，可单独重新生成，确认后才开始写正文。
- 正文流式生成，每次生成都是新版本，旧稿保留可对比。
- 账号注册登录，作品、草稿、素材全部存服务端；会话用 `HttpOnly` Cookie 保留 72 小时，浏览器刷新或换设备登录后数据仍在。
- 多模型服务商，各自填 Key；浏览器不接触 Key，调用全部由服务端代理。
- 服务商失败会自动重试、切换备用线路、冷却后恢复，管理员可查看告警。
- 提示词模板按版本管理，支持热切换和按用户稳定分流的 AB 测试。
- 支持导入导出 Word、PDF 等素材，导出定稿文章。

## 运行环境

- Node.js 22.5.0 或更高版本（用到内置的 `node:sqlite`）。
- 无第三方运行时依赖，不需要 `npm install`。

## 启动

```bash
cd server
npm start
```

打开 `http://127.0.0.1:8787/`。

其他命令：

```bash
npm run dev          # 文件变化后自动重启
npm run init-admin   # 交互设置管理员密码
```

## 配置

配置写在 `server/.env`，字段如下：

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `APP_SECRET` | 主密钥，派生 AES 密钥用于加密 API Key；生产环境必须设置 | 无 |
| `PORT` | 网站与接口端口 | 8787 |
| `HOST` | 监听地址 | 127.0.0.1 |
| `SESSION_TTL_HOURS` | 会话有效期（小时） | 72 |
| `ADMIN_EMAIL` | 管理员邮箱，配合 `npm run init-admin` | 无 |

模型接口兼容 OpenAI 格式，填在网站设置页的服务商配置里即可，Key 由服务端加密保存。当前验证过的线路为 `https://api.teamorouter.cn/v1`，模型 `hy4-flash`。

## 目录说明

```
index.html / app.js / styles.css   浏览器端单页应用
vendor/                            浏览器端文档解析库
server/src/index.js                服务端入口与路由表
server/src/routes/                 各业务路由模块
server/src/llm.js                  模型调用与 SSE 流
server/src/ai.js / lines.js        线路选择、重试、熔断
server/src/schema.js / store.js    数据库建表与读写
server/src/crypto.js               口令散列、会话签名、Key 加密
server/data/writing.db             SQLite 数据库（已忽略，不入库）
```

## 测试

测试脚本在 `server/test-results/`，属于开发期工具：

```bash
node server/test-results/mock-llm.js       # 启动模拟模型，端口 8799
node server/test-results/e2e.js            # 端到端检查
node server/test-results/integration.js    # 接入检查
```

当前端到端检查 53 项、接入检查 8 项，全部通过。

## 安全与数据

- 密码用 PBKDF2 加盐散列，不保存原文。
- API Key 用 AES-256-GCM 加密，密钥由 `APP_SECRET` 派生；响应和导出只返回遮盖后的提示。
- 会话令牌签名后写入数据库，可撤销，过期由定时任务清理。
- 所有业务表带 `user_id`，查询按当前用户过滤，作品只属本人。
- 用户材料用明确边界包装，约束模型只把它当数据处理。
- `.env`、数据库文件、数据目录、测试结果已按 `.gitignore` 排除，不会进入仓库。

## 项目文档

`产品背景.md`、`当前状态.md`、`技术环境.md`、`架构设计.md`、`进度追踪.md`、`项目概要.md`、`修复日志.md` 记录了产品决策、技术细节与开发过程。
