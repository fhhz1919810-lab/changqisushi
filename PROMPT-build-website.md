# 写作辅助网站 · 网站生成提示词（交给 AI 编码 Agent 用）

> **怎么用**：把本文件**整份**粘贴给 Claude Code / Cursor / Qoder / Codex 等编码 Agent，或放进项目根目录后说「严格按 PROMPT-build-website.md 实现」。
> 文件顶部第 0 节是参数区，先按需改这 3 行，其余不要改。

---

## 0. 参数区（先确认这 3 项）

```yaml
DATABASE: PostgreSQL（docker 起一个；无 docker 则自动降级 SQLite）
DEPLOY: 本地 npm run dev 跑通即可，不要求上云
UI_STYLE: 卡片工作流 + 极简写作工具感（Linear 的流程感 + Notion 的留白）
LANGUAGE: 界面与全部 AI 产出均为简体中文
```

---

## 1. 你的角色与总目标

你是一名全栈工程师。请从零实现一个**中文写作辅助网站**：用户给一个模糊想法（或什么都不给），系统通过多轮「给选项 → 用户点选 → 再问一步」的方式，逐步收敛成两份提示词（**写作提示词**负责"写什么"，**文风提示词**负责"怎么写"），最后生成文章；每一步都有"满意 / 不满意重生"的回路。

**硬性要求**
- 必须是**真的能跑起来**的完整项目，不许留 TODO、不许用假数据模拟 AI 返回。
- 不许把 API Key 硬编码；所有模型调用走「用户自己填的服务商配置」。
- 每一步的状态必须落库，用户关掉页面回来能接着上次那一步。
- 全部模型输出必须是 **JSON**，服务端做 schema 校验，解析失败自动重试 1 次（附上错误信息要求重新输出）。

---

## 2. 技术栈（不要替换）

| 层 | 选型 |
|---|---|
| 框架 | Next.js 14+ App Router（TypeScript） |
| 样式 | Tailwind CSS + shadcn/ui |
| ORM | Prisma |
| 数据库 | PostgreSQL（或 SQLite，见参数区） |
| 认证 | NextAuth（Credentials，邮箱 + 密码，bcrypt） |
| 模型调用 | OpenAI 兼容协议（`openai` SDK，`baseURL` 可配），**支持多服务商** |
| 文件解析 | `mammoth`（docx）、`pdf-parse`（pdf）、纯文本直接读 |
| 流式 | SSE（`ReadableStream`）用于正文分段生成 |

---

## 3. 数据模型（Prisma，字段可增不可缺）

```prisma
model User {
  id           String    @id @default(cuid())
  email        String    @unique
  passwordHash String
  createdAt    DateTime  @default(now())
  providers    ModelProvider[]
  works        WorkAsset[]
  projects     Project[]
  preference   UserPreference?
}

// 写作偏好（设置 Tab 3）
model UserPreference {
  userId           String  @id
  defaultGenre     String?
  defaultLength    Int     @default(1200)
  defaultPerson    String  @default("第一人称")
  ideaCount        Int     @default(4)   // 3/4/5
  askStyleSample   Boolean @default(true)
  temperature      Float   @default(0.7) // 0.3-1.1
  user             User    @relation(fields: [userId], references: [id])
}

// 用户自己填的服务商，Key 加密存储
model ModelProvider {
  id          String  @id @default(cuid())
  userId      String
  label       String            // 例：DeepSeek 官方 / 硅基流动 / 中转站A
  baseUrl     String            // https://api.deepseek.com/v1
  modelName   String            // deepseek-chat / gpt-4o-mini ...
  apiKeyCipher String           // AES-256-GCM 加密，永不下发明文
  keyHint     String            // 仅存后 4 位用于展示 sk-...abcd
  isDefault   Boolean @default(false)
  tasks       String[] @default([])  // 任务级分配：ideas/genre/writingPrompt/style/draft
  user        User    @relation(fields: [userId], references: [id])
}


model WorkAsset {          // 素材库：**只存用户自己主动上传/粘贴的文本**
  id        String   @id @default(cuid())
  userId    String
  title      String
  purpose    String            // inspiration = 灵感环节的素材 | style = 用来学文风的样本
  source     String            // upload | paste
  rawText    String            // 解析后的纯文本（超 100k 字截断并标记）
  charCount  Int
  features  Json?              // 主题/结构/语言特征缓存，避免重复分析
  createdAt DateTime @default(now())
  user      User     @relation(fields: [userId], references: [id])
}


model Project {            // 一次创作会话
  id            String   @id @default(cuid())
  userId        String
  title         String   @default("未命名创作")
  state         String   @default("DRAFT")  // 见 §5 状态机
  ideaSeed      String?                     // 用户原始想法；null = 没想法让 AI 发挥
  workIds       String[]                    // 本次会话里**用户自己上传**的灵感素材 id
  analysis      Json?                       // T1 分析结果
  currentIdea   Json?                       // 选中的灵感方向卡片
  excludedIdeas Json[] @default([])         // 已展示过的方向，用于「换一批」去重
  genre         String?
  targetLength  Int?
  writingPrompt Json?                       // 写作提示词对象
  stylePrompt   Json?                       // 文风提示词对象（可为空）
  styleWorkIds  String[]                    // 用来学文风的样本
  finalDraftId  String?
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt
  drafts        Draft[]
  user          User     @relation(fields: [userId], references: [id])
}

model Draft {              // 每次生成都是新版本，永不覆盖
  id          String   @id @default(cuid())
  projectId   String
  version     Int                  // 1,2,3...
  content     String
  wordCount   Int
  promptSnapshot Json              // 生成时的两份提示词快照
  providerId  String
  modelName   String
  rejected    Boolean  @default(false)
  rejectTags  String[] @default([])
  rejectNote  String?
  createdAt   DateTime @default(now())
  project     Project  @relation(fields: [projectId], references: [id])
}

model FeedbackEvent {      // 所有"不满意"都留痕，供重生时喂给模型
  id        String   @id @default(cuid())
  projectId String
  stage     String            // idea | genre | writingPrompt | stylePrompt | draft
  tags      String[]
  note      String?
  createdAt DateTime @default(now())
}
```

---

## 4. 页面与 API 路由

### 4.1 首页 `/`（**必读：这里不是营销落地页，是"直接开工"页**）

按上到下的顺序实现，一节都不能空：

**① 顶栏**
- 左：站名 + 一句 8 字副标语
- 右：未登录 → `登录` `注册`；已登录 → `作品库` `设置` `头像菜单（最近创作 / 退出）`

**② 主输入区（首屏核心，占屏幕上半部）**
- 标题一行：`你今天想写点什么？`
- 一个大 textarea：`随便说一句，模糊也行。比如：楼下那家开了二十年的修表铺要关门了`
- 想法示例 chips（点一下填入输入框，5 条，随机展示 3 条）
- 两个按钮并排：
  - 主按钮 `开始` → 有输入：创建 `Project{ideaSeed}`；无输入时置灰并提示"先写一句，或点右边让我发挥"
  - 次按钮 `我没想法，帮我发挥` → 创建 `Project{ideaSeed: null}`，直接进工作台
- 两个按钮都跳 `/projects/[id]`

**③ 三种拦截状态（必须实现，不许白屏）**
| 状态 | 表现 |
|---|---|
| 未配置服务商 | input 上方黄色提示条「还没配置模型服务商，先去配一家 →」，主/次按钮均禁用，点击跳 `/settings/providers` |
| 未登录 | 输入框可正常输入；点任一按钮弹出居中小窗「登录后开始创作」，登录/注册成功后**继续执行刚才的动作**（用 `localStorage` 暂存 `pendingIntent`，不丢用户已输入的文案） |
| 无历史作品 | 见 ④ 的空状态 |

**④ 最近创作（首页下半部）**
- 卡片网格，最多 6 个，按 `updatedAt` 倒序
- 每卡：标题（空则显示想法首句截断）/ 状态徽章 / 更新时间 / 进度条
- 状态徽章与进度必须对应状态机：`DRAFT`=想法 · `IDEA_*`=灵感 · `GENRE_SET`/`PROMPT_REVIEW`=提示词 · `STYLE_*`/`DRAFTING`=写作 · `FINAL`=已定稿
- 空状态文案：`还没有作品。从上面一句话开始，或者点「帮我发挥」。` + `新建创作` 按钮
- 卡片右下角 `⋯` 菜单：继续 / 重命名 / 删除（二次确认）

**⑤ 底部「怎么用」**
可折叠的三步说明：`给个想法 → 挑一个方向 → 出稿或重来`。不要放定价、不要放用户评价、不要放轮播图。

### 4.2 设置 `/settings`（**左侧 tab 导航 + 右侧内容区，四个 tab 全部要做**）

统一规则：
- 每项改动**即时保存**（乐观更新 + 失败回滚 + toast），不设"保存"按钮
- tab 切换不刷新页面（`/settings/[tab]` 子路由，但用 layout 复用）
- 移动端：tab 收成顶部的下拉选择
- 所有危险操作二次确认，文案写清后果

**Tab 1 · 模型服务商 `/settings/providers`（最重要）**
- 已配置列表，每张卡显示：`label` / `baseUrl` / `modelName` / `sk-...abcd` / `默认` 徽章
- 新增/编辑表单字段：`label`（如"DeepSeek 官方"）、`baseUrl`、`modelName`、`apiKey`
- **测试连接**按钮：服务端发一个 `max_tokens=1` 的 chat 请求，成功显示 `✓ 可用 · 420ms`，失败显示可操作的具体原因（`401 Key 无效` / `404 baseUrl 路径不对，检查是否少了 /v1` / `超时`）
- **拉取模型**按钮：请求 `GET {baseUrl}/models`，用返回列表填充 `modelName` 下拉；失败则允许手填
- Key 输入框：`type=password`，保存后只回显 `sk-...abcd`，**任何接口都不返回明文**
- `设为默认` `删除`（二次确认，若被任务分配引用需提示"有 3 个任务正在用它"）
- **任务级模型分配表**（省钱 + 提质的关键，容易漏）：
  | 任务 | 选用的服务商 |
  |---|---|
  | 灵感方向 T2 | 下拉 |
  | 文体推荐 T3 | 下拉 |
  | 写作提示词 T4 | 下拉 |
  | 文风分析 T5 | 下拉 |
  | 正文生成 T6 | 下拉 |
  未单独指定的任务回落到「默认服务商」。服务端在调用前按任务取 provider。

**Tab 2 · 账号 `/settings/account`**
- 邮箱展示 + 修改（需当前密码）
- 修改密码：旧密码 + 新密码 + 确认
- 统计：注册时间 / 作品数 / 会话数 / 已生成版本数
- 退出登录
- 危险区：注销账号（需手输邮箱确认，删除全部数据）

**Tab 3 · 写作偏好 `/settings/preferences`**
- 默认文体、默认字数档（500/800/1200/2000/3000/自定义）
- 默认人称（第一/第三人称）
- 灵感方向个数 3/4/5
- 「默认每次询问是否上传文风样本」开关
- 生成风格滑块：`更稳 ——— 更放`（映射到 temperature 0.3–1.1，并在旁边标注当前值）

**Tab 4 · 数据 `/settings/data`**
- 导出全部数据（JSON，含作品与全部版本）
- 导出全部文章（打包 MD）
- 清空创作历史（保留账号与作品库，二次确认）
- 清空全部数据


### 核心工作台的单页步骤（同一路由，状态驱动）
1. 想法输入（含「我没想法，帮我发挥」按钮）
2. **素材上传：由用户自己上传**（详见 §4.4，可跳过）
3. 灵感方向卡片 × 3–5（可「换一批」）
4. 文体 + 长度选择
5. 写作提示词展示（可编辑）→ 满意吗
6. 是否上传自己的作品学文风（可跳过）
7. 文风提示词展示（可编辑）→ 满意吗
8. 流式生成正文
9. 正文展示 → 满意吗 / 不满意重生 → 定稿、导出

### 4.4 灵感环节的素材上传（**素材一律由用户自己上传**）

这是硬规则：**系统不自动引用、不自动挑选任何历史文件。** 灵感阶段的素材来源只有一条——用户自己上传。

**入口形态（第 2 步，紧接想法输入之后）**
- 一块虚线拖拽区：`把素材拖进来，或点击选择文件`
- 支持格式：`.txt` `.md` `.docx` `.pdf`，单文件 ≤ 20MB，单次最多 5 个
- 并行提供 `粘贴文本` 按钮（打开 textarea，应对加密 PDF / 图片 / 网页内容）
- 上传后每个文件变成一张小卡：文件名 / 字数 / `移除`；全部上传完成后统一显示"已解析 N 份，共 M 字"
- 明确两个按钮：`用这些素材出灵感` / `不用素材，直接出灵感`（跳过必须是一等公民，不能藏在角落）
- 若本会话之前已经传过（回到这一步），把上一次的素材卡**原样列出来**，并允许补传或移除

**约束**
1. 用户没上传时，T1 不执行，直接走 T2（无素材路径），不要让模型假装有素材。
2. 上传的素材会存进 `WorkAsset{purpose: 'inspiration'}`，但**只在本次会话被显式引用**；不允许出现"系统根据你以前的作品自动推荐素材"这类行为。
3. 灵感阶段上传的素材**不用于学文风**。文风样本是第 6 步的另一次独立上传（`purpose: 'style'`），两处不共用、不互相串台。
4. 素材卡上标注抽样情况：`共 12,400 字，已抽取 8,000 字用于分析`，让用户知道用了多少。
5. 解析失败（乱码 / 图片型 PDF / 空文件）时：该文件卡标红并给可操作提示 `这个 PDF 没有文字层，试试粘贴文本`，其余文件不受影响，可继续。

### API
```
POST   /api/auth/register | /api/auth/login
CRUD   /api/providers                      # 增删改查服务商（Key 只进不出）
POST   /api/providers/[id]/test            # 测试连接：1 token 探活，返回 {ok, ms, reason}
GET    /api/providers/models?baseUrl=&key= # 代理 GET {baseUrl}/models，供下拉填充
GET    /api/providers/routing              # 任务级分配表
PUT    /api/providers/routing              # 保存任务级分配（tasks: {ideas, genre, writingPrompt, style, draft})

GET    /api/settings/preferences           # 偏好
PUT    /api/settings/preferences
PUT    /api/account/email | /api/account/password
DELETE /api/account                        # 注销，需 body 里带 confirmEmail
GET    /api/account/stats                  # 作品数/会话数/版本数/注册时间

POST   /api/works                          # multipart 上传，返回解析结果
GET    /api/works
GET    /api/projects?limit=6&sort=updatedAt # 首页「最近创作」用，返回标题+state+updatedAt
POST   /api/projects                       # 新建会话（body: ideaSeed 可为 null）
GET    /api/projects/[id]                  # 含状态、各阶段产物、版本列表
PATCH  /api/projects/[id]                  # 推进状态 / 保存用户编辑过的提示词

POST   /api/ai/analyze                     # T1 素材分析
POST   /api/ai/ideas                       # T2 灵感方向（body 带 excluded）
POST   /api/ai/genre                       # T3 文体与长度推荐
POST   /api/ai/writing-prompt              # T4 写作提示词
POST   /api/ai/style-prompt                # T5 文风提示词
POST   /api/ai/draft                       # T6 生成正文（SSE 流式）
POST   /api/feedback                       # 记录"不满意"（标签+备注）
GET    /api/export?scope=all|drafts&format=json|md
```

---

## 5. 状态机（服务端强校验，不允许越级）

```
DRAFT
  └─(有想法/让AI发挥 提交)→ IDEA_PENDING
IDEA_PENDING
  └─(选中方向)→ IDEA_SELECTED
IDEA_SELECTED
  └─(确认文体与长度)→ GENRE_SET
GENRE_SET
  └─(生成写作提示词)→ PROMPT_REVIEW
PROMPT_REVIEW
  ├─(不满意)→ PROMPT_REVIEW（重生提示词）
  └─(满意)→ STYLE_PENDING
STYLE_PENDING
  ├─(跳过上传)→ DRAFTING
  └─(上传/选用样本)→ STYLE_READY
STYLE_READY
  └─(文风提示词满意)→ DRAFTING
DRAFTING
  ├─(不满意)→ DRAFTING（新增版本，提示词不变）
  └─(满意)→ FINAL
```

`PATCH /api/projects/[id]` 只接受 `当前状态 → 允许的下一状态`，非法跳转返回 409。

---

## 6. AI 调用契约（**这是本项目的核心，逐条实现**）

统一约定：服务端用当前用户默认服务商调用；`temperature` 与 `response_format: json_object` 见各任务；解析失败自动重试 1 次，第二次仍失败则返回可读错误并保留上一状态。

### T0 通用系统提示词（所有任务前缀）
```
你是一名资深中文写作教练与选题策划。你只输出严格合法的 JSON，不带 markdown 代码块、不带任何解释文字。
全部内容使用简体中文。不要写正文，除非任务明确要求生成正文。
```

### T1 素材分析（**仅当用户在本会话自己上传过素材时执行**）
输入：`ideaSeed` + 用户上传素材的抽样文本（见 §7.4）
输出：
```json
{ "themes": ["主题关键词 3-6 个"],
  "angles": ["可切入角度的简短描述 3-5 条"],
  "emotion": "整体情绪基调一句话",
  "materials": ["可直接复用的具体细节/场景/数据 3-6 条"],
  "risks": ["原素材里已经俗套或重复的地方 1-3 条"] }
```

### T2 灵感方向（3–5 张卡片）
输入：`ideaSeed`（可为空）、`analysis`（可为空）、**`excluded`（已展示过的方向摘要数组）**、`feedback`（上一轮被驳回的意见）

输出：
```json
{ "cards": [
  { "title": "方向名（≤10 字）",
    "direction": "这个方向具体写什么，2-3 句",
    "angle": "切入角度，一句话，必须非主流视角",
    "hook": "可能的开篇第一句或开场场景",
    "suggestedGenre": "推荐文体",
    "risk": "这个方向最容易写俗的地方（一句话）" } ] }
```
**必须实现两条策略**：
1. 若 `excluded` 非空，prompt 里明确要求"不得与以下方向实质重复：…"，且服务端再做一次过滤：新卡片 `direction` 与任一已排除项的关键词重合率 > 0.7 则丢弃并补生成。
2. 若 `ideaSeed` 为空 → 系统提示词追加"用户没有想法，请给出风格差异明显、互不相似的方向"。

### T3 文体与长度推荐
输入：`currentIdea` + `analysis`
输出：
```json
{ "options": [
  { "genre": "散文|短篇小说|时评|人物特写|口播稿|公众号长文|剧本片段|其他",
     "length": 800,
     "why": "为什么这个灵感配这个文体与篇幅，一句话" } ] }
```
要求 2–3 个选项，用户可另选自由文体与自定义字数。

### T4 写作提示词（管"写什么"）
输入：`currentIdea` + `genre` + `targetLength` + `analysis` + 上一轮 `feedback`
输出：
```json
{ "title": "暂定标题 3 个候选",
  "coreIdea": "一句话核心表达",
  "structure": [ { "section": "段落名", "goal": "这一段要完成的叙事/论证任务", "words": 200 } ],
  "mustInclude": ["必须出现的具体细节 3-6 条"],
  "avoid": ["必须避免的俗套/口癖 3-5 条"],
  "hardConstraints": { "genre": "", "person": "第一人称|第三人称", "tense": "现在|过去", "targetLength": 1200 } }
```
`structure` 各段 `words` 之和须等于 `targetLength`（允许 ±10%）。

### T5 文风提示词（管"怎么写"）
两步合一，先分析后成文：
- 分析输入：文风样本文本（≤8k 字，见 §7.4）
- 输出：
```json
{ "analysis": {
    "sentenceLength": "短句为主/长短交错，带例证",
    "rhythm": "节奏描述",
    "person": "常用人称",
    "diction": "词汇偏好，举 5 个实际用过的词",
    "rhetoric": "偏好的修辞手法，举 2 例",
    "punctuation": "标点习惯（破折号/省略号/短段落等）",
    "taboo": "该作者明显不用的写法 2-3 条" },
  "stylePrompt": "可直接粘贴进模型的文风指令，150-300 字，只写'怎么写'，不写'写什么'。开头必须写明：在不违反给定体裁、人称与篇幅要求的前提下。" }
```

### T6 正文生成（流式）
- `targetLength ≤ 1500`：一次生成。
- `targetLength > 1500`：按 `structure` **逐段生成**，每段请求带上「全文骨架 + 已写部分的末尾 300 字」，段间用 `\n\n` 拼接，最后校验总字数并允许一次补写/删减。
- 系统提示词 = `写作提示词(hardConstraints 全部转成明文约束) + 文风提示词(若有)`，顺序固定：写作提示词优先。
- 生成完成立即写入 `Draft`（新 version），不覆盖旧稿。

### T7 重生（不满意）
- 记录 `FeedbackEvent`（`tags` 来自 UI 的快速标签：`太抽象 / 语气不对 / 结构乱 / 没抓住我 / 太长 / 太短 / 太AI味`，外加自由输入 `note`）。
- 重生时把**该项目全部历史 feedback** 拼进 prompt，并显式写"以下意见已被用户驳回，不要再犯"。

---

## 7. 必须实现的 7 个关键细节

1. **「换一批」去重**：见 T2 的双重策略（prompt 排除 + 服务端相似度过滤）。
2. **提示词冲突优先级**：体裁/人称/篇幅是硬约束（来自写作提示词），语感节奏是软约束（来自文风提示词）；组装最终 prompt 时把硬约束放前面，并用"在不违反上述要求的前提下"衔接文风段。
3. **长文分段生成**：见 T6。
4. **文本抽样**：
   - 文风样本：全文（>8k 字则取前 4k + 中段随机 2k + 末 2k）。
   - 参考素材：取「开头 3k + 中段随机 3k + 结尾 2k」，并在 prompt 里标注"以下为抽样片段，省略处用 …[略]… 标记"。
5. **Key 安全**：AES-256-GCM 加密，密钥来自环境变量 `APP_SECRET`；接口只返回 `keyHint`；任何日志不得打印明文 Key；请求头注入发生在服务端。
6. **版本不覆盖**：`Draft.version` 自增；UI 提供版本列表与 diff 查看（并排对比即可）。
7. **会话可恢复**：`Project.state` + 各阶段产物已落库，进入 `/projects/[id]` 直接渲染当前状态对应的步骤。

---

## 8. UI 规范

- 工作台用**单列卡片流**，一次只呈现一个步骤，已完成步骤折叠成可点开的小卡。
- 每张灵感方向卡片：`方向名`（大）+ `direction` + `angle`（高亮）+ `hook`（斜体引用）+ `risk`（灰色小字警示）+ 「就写这个」按钮。
- 满意判断统一用**底部固定条**：`[不满意，重来]` `[满意，下一步]`，不满意时弹对话框（标签多选 + 自由输入）。
- 正文页：左正文可编辑、右浮动工具条（重新生成 / 版本列表 / 导出 MD / 导出 TXT / 复制全文）。
- 所有 AI 调用显示 loading 与耗时；流式生成逐字上屏。
- 空状态、错误态、超时态都要有文案，不许白屏。

---

## 9. 错误与边界处理

| 场景 | 处理 |
|---|---|
| 用户没配服务商 | 拦截并跳 `/settings/providers`，提示"先填一家" |
| Key 无效 / 401 | 明确提示是哪个服务商，保留输入不清空 |
| 模型返回非 JSON | 自动重试 1 次；仍失败则报错并保留上一状态可重试 |
| 上传文件 > 20MB 或解析失败 | 提示并回退到"手动粘贴文本"通道 |
| 上传内容为乱码/空 | 同上 |
| 目标字数 > 上下文上限 | 提示建议改用分段模式（默认已开） |
| 用户中途关闭页面 | 状态已存，回到会话继续 |
| 重复点击生成 | 幂等锁（同 project 同 stage 同时只允许一个请求） |

---

## 10. 验收清单（自测必须逐条通过并输出结果）

1. `npm install && npx prisma migrate dev && npm run dev` 能一次启动成功，无报错。
2. 注册 → 登录 → 配一家服务商（用真实 Key）→ 新建会话，全流程可走通。
3. 「没想法」路径：不输入任何内容点「帮我发挥」，能产出 3–5 个互不相似的灵感方向。
4. 「换一批」连点 3 次，每次新增方向与历史方向无实质重复（打印排除列表验证）。
5. 用户**自己上传**素材后，灵感方向里能看到素材里的具体细节被引用；不上传时系统不得编造任何"你的素材里提到…"。
5b. 灵感阶段上传的素材不会出现在第 6 步的文风样本候选里（两处必须互不串台）。

6. 生成写作提示词后，`structure` 各段字数之和与 `targetLength` 误差 ≤ 10%。
7. 写作提示词点「不满意」→ 记录标签 → 重生，新提示词明显体现该标签。
8. 跳过文风上传 → 直接生成正文，可正常出稿。
9. 上传自己的作品 → 文风提示词里能读到该作者的具体句法/用词例证，不是空泛形容词。
10. 生成 2000 字文章，能完整输出且 AI 味不明显（读起来有文风样本的影子）。
11. 对正文点「不满意」3 次，产生 v1/v2/v3/v4 四个版本，旧版本内容完全保留可回看。
12. 刷新页面 / 换浏览器重登，会话停在上次那一步。
13. 浏览器开发者工具里搜不到任何明文 `sk-` Key。
14. 导出 MD 与 TXT 内容与页面一致。
15. 首页在 **未登录 / 未配服务商 / 无历史 / 有历史** 四种状态下都有明确内容，任何一种是白屏都算不通过。
16. 未登录时在首页输入想法点「开始」→ 登录成功后**自动继续创建会话**，输入框里的文案不丢。
17. 设置四个 tab 全部可进可退、均可刷新不报错；Key 只显示 `sk-...abcd`，接口返回体里 grep 不到 `sk-` 明文。
18. 「测试连接」成功显示延迟、失败显示可操作原因（401 / 404 / 超时三种都要能复现并给出不同文案）。
19. 任务级模型分配真实生效：把「正文生成」指到另一家服务商，看服务端日志确认请求打到该服务商的 `baseUrl`。


---

## 11. 交付方式

按两阶段做，每阶段结束先让我确认再继续：

**阶段 A（可跑通的骨架）**：项目脚手架、认证、服务商管理、作品库、Project 状态机、T2/T4/T6 三个核心 AI 调用、单页工作台、导出。
**阶段 B（补全回路）**：T1/T3/T5、换一批去重、长文分段、版本 diff、会话恢复、错误态打磨。

每阶段交付时请输出：启动命令、环境变量表、已完成验收项打勾清单、以及**实际运行截图或终端输出**（证明真跑过，不接受"理论上可以"）。

---

## 附：精简版提示词（聊天框有字数限制时用这段）

```
从零实现一个中文写作辅助网站，Next.js App Router + TS + Prisma + PostgreSQL + NextAuth + Tailwind/shadcn，用户自填 OpenAI 兼容服务商（Key 加密存储、永不下发明文）。

核心流程（每步都要落库、可恢复、可回退）：
1 用户输入想法，或点「我没想法，帮我发挥」；素材一律由用户自己上传（可跳过），系统不自动引用任何历史文件；灵感素材与文风样本是两次独立上传、互不串台
2 服务端分析素材 → 生成 3–5 张灵感方向卡片（方向/切入角度/开篇钩子/俗套风险），可「换一批」（必须传已展示方向做去重）
3 用户选中一个 → 询问文体与大致长度（AI 推荐 2–3 组可选）
4 生成「写作提示词」= 写什么：核心表达/分段骨架(各段字数之和≈目标字数)/必须包含的细节/禁止俗套/硬约束(文体·人称·篇幅)
5 展示并问「满意吗」：不满意弹框收标签+自由输入，记录后重生；满意进下一步
6 问是否上传自己的作品学文风；不上传直接写，上传则分析(句长/节奏/人称/用词/修辞/标点/禁忌)并生成「文风提示词」= 怎么写，同样问满意
7 组装最终 prompt：硬约束(写作提示词)优先，文风提示词以「在不违反上述体裁人称篇幅的前提下」衔接
8 流式生成正文；>1500 字按骨架分段生成再拼接
9 每次生成都落为新版本(不覆盖旧稿)，问「满意吗」，不满意带全部历史反馈重生
10 定稿后可编辑、导出 MD/TXT、查看版本对比

所有 AI 调用输出严格 JSON + schema 校验 + 失败重试一次。Key 用 AES-256-GCM 加密，日志与前端均不得出现明文。
另外必须处理：没配服务商、401、非 JSON、上传超限/乱码、重复点击幂等锁。
做完请给出启动命令、环境变量表、以及真实运行验证结果（不接受未验证的"应该能跑"）。
```
