# 飞书个人助理 (Feishu Personal Assistant)

基于飞书 CLI 的智能个人助理，自动从消息中提取待办事项并同步到飞书任务。

## 功能

- **智能识别待办**：从飞书消息中用 LLM 判断哪些是需要处理的事项
- **方向判定**：区分 inbound（别人发给我的待办）vs outbound（我要求别人的待办，需追踪）
- **标记消息处理**：标记/收藏的消息自动转为待办
- **确认机制**：信息不完整、置信度低、负责人不明确时放入待确认队列，用户手动确认后创建
- **飞书内确认摘要**：可把待确认事项推送到指定会话，支持用简短回复确认或忽略
- **上下文识别**：分析消息时携带同会话前后文，减少“这个你跟一下”这类短句误判
- **语义去重与更新识别**：按任务描述、会话、截止日期、负责人做相似去重；识别完成/取消/改期类后续消息
- **追踪报告**：按今日到期、已逾期、等待别人、我需要行动等维度汇总

## 架构

由于飞书 IM 事件只支持 bot 身份，个人助理采用**轮询模式**：
- 每 60 秒扫描一次近期消息（user 身份）
- 分析含待办意图的消息，自动创建任务
- 同时轮询标记消息列表

```
轮询层 → 分析层 (OpenAI-compatible LLM) → 执行层 (飞书任务) → 确认/报告层
```

## 快速开始

### 1. 配置环境变量

复制 `.env.example` 为 `.env` 并填写：

```bash
cp .env.example .env
```

编辑 `.env`：

```env
LLM_API_KEY=your-api-key-here     # 必需，用于消息分析
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_MODEL=deepseek-chat
```

### 2. 启动守护进程

```bash
npm run build
npm start
```

或使用 tsx 直接运行（开发模式）：

```bash
npm run dev
```

### 3. 常用命令

```bash
# 查看待确认事项
node dist/index.js --review-pending

# 确认创建待办（补充截止日期）
node dist/index.js --confirm pending_xxx --due-date 2026-06-10

# 忽略待办
node dist/index.js --dismiss pending_xxx

# 查看统计
node dist/index.js --stats

# 扫描最近 48 小时的消息
node dist/index.js --scan --hours 48

# 单次轮询
node dist/index.js --poll-once

# 查看待确认摘要
node dist/index.js --pending-digest

# 发送待确认摘要到 REPORT_CHAT_ID
node dist/index.js --pending-digest --send

# 查看逾期任务
node dist/index.js --overdue

# 生成催办草稿（不会自动发送）
node dist/index.js --followups

# 自然语言查看任务状态
node dist/index.js --ask "今天我有什么必须处理的？"
```

## 项目结构

```
src/
  index.ts              # 入口：CLI 解析 + 守护进程
  config.ts             # 环境变量配置
  types.ts              # 共享类型定义
  lark-client.ts        # lark-cli 子进程封装
  message-poller.ts     # 消息轮询（核心，替代事件监听）
  message-analyzer.ts   # OpenAI-compatible LLM 消息语义分析
  task-manager.ts       # 飞书任务 CRUD
  confirmation-queue.ts # 待确认队列（本地 JSON）
  event-consumer.ts     # 事件监听（备用，bot 身份）
  flag-handler.ts       # 标记消息处理
  report-generator.ts   # 追踪报告生成
data/
  processed-messages.json     # 已处理消息去重
  pending-confirmations.json  # 待确认队列
  tasklist-ids.json           # 任务清单 ID 缓存
  created-tasks.json          # 本地任务历史和语义去重索引
```

## 任务清单

自动创建两个任务清单：
- **我的待办**：inbound 待办（别人要求我做的事）
- **我追踪的待办**：outbound 待办（我要求别人做的事，需要追踪）

## 配置选项

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `LLM_API_KEY` | OpenAI-compatible API Key（必需） | - |
| `LLM_BASE_URL` | LLM API Base URL | `https://api.deepseek.com/v1` |
| `LARK_CLI_PATH` | lark-cli 路径 | 自动检测 |
| `REPORT_CHAT_ID` | 日报发送到的会话 ID | - |
| `DAILY_REPORT_TIME` | 日报时间 | 09:00 |
| `ENABLE_KEYWORD_FILTER` | 关键词预过滤（降低 API 成本） | true |
| `KEYWORD_FILTER` | 过滤关键词列表 | 见 .env.example |
| `LLM_MODEL` | 分析模型 | deepseek-chat |
| `MIN_AUTO_CREATE_CONFIDENCE` | 自动创建最低置信度百分比 | 75 |
| `AUTO_CREATE_TODOS` | 满足条件时自动创建任务 | true |
| `ALWAYS_CONFIRM` | 所有待办都先进确认队列 | false |
| `AUTO_ASSIGN_OUTBOUND` | outbound 任务自动解析并分配负责人 | true |
| `REQUIRE_DUE_DATE_FOR_AUTO_CREATE` | 自动创建必须有截止日期 | true |
| `SEND_PENDING_DIGEST_AFTER_POLL` | 每轮新增待确认后发送摘要 | false |
| `CONTEXT_BEFORE_MESSAGES` | 分析时携带前文消息数 | 3 |
| `CONTEXT_AFTER_MESSAGES` | 分析时携带后文消息数 | 1 |
| `SEMANTIC_DEDUP_WINDOW_HOURS` | 语义去重时间窗口 | 72 |
| `SCAN_GROUP_CHATS` | 扫描群聊 | true |
| `SCAN_P2P_CHATS` | 扫描私聊 | true |
| `IGNORED_CHAT_IDS` | 忽略的会话 ID，逗号分隔 | - |
| `IGNORED_USER_IDS` | 忽略的用户 open_id，逗号分隔 | - |
| `IGNORED_SENDER_TYPES` | 忽略的发送者类型 | bot |

## 飞书内确认回复

当设置 `REPORT_CHAT_ID` 后，可以运行：

```bash
node dist/index.js --pending-digest --send
```

在对应会话中回复：

```text
1 2026-06-10
2 2026-06-12 张三
3 忽略
```

系统会在后续轮询该会话时处理这些回复。

## 安全边界

- 负责人无法唯一解析时不会自动分配，会进入确认队列或要求用户提供更明确的信息。
- 催办只生成草稿，不会自动发送给对方。
- 当前任务改期只更新本地任务历史或进入确认队列；是否调用飞书任务改期 API 取决于 `lark-cli` 是否提供稳定封装。

## 技术约束

- **IM 事件监听**：飞书 IM 事件 (`im.message.receive_v1`) 仅支持 **bot 身份**，不支持 user 身份。因此个人消息无法通过事件实时监听，采用轮询替代。
- **Bot 事件增强**：如需在群聊中实时监听消息，可将 bot 加入群聊并启用 bot 事件模式。
- **Flag 事件**：飞书未提供标记消息的事件通知，标记消息通过定期轮询 `+flag-list` 获取。
