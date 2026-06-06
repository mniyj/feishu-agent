import 'dotenv/config';
import { existsSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');

function getEnv(key: string, defaultValue?: string): string {
  const value = process.env[key];
  if (value === undefined && defaultValue === undefined) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value ?? defaultValue!;
}

function getEnvBool(key: string, defaultValue: boolean): boolean {
  const value = process.env[key];
  if (value === undefined) return defaultValue;
  return value.toLowerCase() === 'true';
}

function getEnvNumber(key: string, defaultValue: number): number {
  const value = process.env[key];
  if (value === undefined) return defaultValue;
  const parsed = parseInt(value, 10);
  return isNaN(parsed) ? defaultValue : parsed;
}

function getEnvList(key: string, defaultValue = ''): string[] {
  return getEnv(key, defaultValue)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export const config = {
  // LLM API (DeepSeek / OpenAI compatible)
  llmApiKey: process.env.LLM_API_KEY || '',
  llmBaseUrl: getEnv('LLM_BASE_URL', 'https://api.deepseek.com/v1'),
  llmModel: getEnv('LLM_MODEL', 'deepseek-chat'),

  // Lark CLI
  larkCliPath: getEnv(
    'LARK_CLI_PATH',
    '/Users/pegasus/.hermes/node/lib/node_modules/@larksuite/cli/bin/lark-cli'
  ),

  // Reporting
  reportChatId: process.env.REPORT_CHAT_ID || undefined,
  dailyReportTime: getEnv('DAILY_REPORT_TIME', '09:00'),
  sendPendingDigestAfterPoll: getEnvBool('SEND_PENDING_DIGEST_AFTER_POLL', false),

  // Filtering
  enableKeywordFilter: getEnvBool('ENABLE_KEYWORD_FILTER', true),
  // 关键词分层：强信号词（高召回）+ 原有关键词
  keywordFilter: getEnv('KEYWORD_FILTER',
    '待办,todo,记得,别忘了,别忘,麻烦,帮忙,帮一下,' +
    '完成,deadline,截止,明天,本周,尽快,review,check,确认,处理,跟进,核实,' +
    '周报,日报,月报,报告,汇报,方案,文档,会议纪要,' +
    '准备,整理,提交,回复,发,写,做,弄,搞')
    .split(',')
    .map(k => k.trim())
    .filter(Boolean),
  // P2P 消息跳过关键词过滤（私聊通常更有针对性）
  bypassFilterForP2P: getEnvBool('BYPASS_FILTER_FOR_P2P', true),
  // 短消息跳过过滤（短消息更可能是指令/提醒）
  bypassFilterForShortMessages: getEnvBool('BYPASS_FILTER_FOR_SHORT_MESSAGES', true),
  shortMessageThreshold: getEnvNumber('SHORT_MESSAGE_THRESHOLD', 30),
  minAutoCreateConfidence: getEnvNumber('MIN_AUTO_CREATE_CONFIDENCE', 75) / 100,
  autoCreateTodos: getEnvBool('AUTO_CREATE_TODOS', true),
  alwaysConfirm: getEnvBool('ALWAYS_CONFIRM', false),
  autoAssignOutbound: getEnvBool('AUTO_ASSIGN_OUTBOUND', true),
  requireDueDateForAutoCreate: getEnvBool('REQUIRE_DUE_DATE_FOR_AUTO_CREATE', true),
  contextBeforeMessages: getEnvNumber('CONTEXT_BEFORE_MESSAGES', 3),
  contextAfterMessages: getEnvNumber('CONTEXT_AFTER_MESSAGES', 1),

  // Limits
  maxProcessedHistory: getEnvNumber('MAX_PROCESSED_HISTORY', 10000),
  semanticDedupWindowHours: getEnvNumber('SEMANTIC_DEDUP_WINDOW_HOURS', 72),

  // Directories
  dataDir: join(rootDir, 'data'),
  processedMessagesPath: join(rootDir, 'data', 'processed-messages.json'),
  pendingConfirmationsPath: join(rootDir, 'data', 'pending-confirmations.json'),
  tasklistIdsPath: join(rootDir, 'data', 'tasklist-ids.json'),
  createdTasksPath: join(rootDir, 'data', 'created-tasks.json'),

  // Tasklist names
  inboundTasklistName: '我的待办',
  outboundTasklistName: '我追踪的待办',

  // Scanning rules
  scanGroupChats: getEnvBool('SCAN_GROUP_CHATS', true),
  scanP2PChats: getEnvBool('SCAN_P2P_CHATS', true),
  ignoredChatIds: getEnvList('IGNORED_CHAT_IDS'),
  ignoredUserIds: getEnvList('IGNORED_USER_IDS'),
  ignoredSenderTypes: getEnvList('IGNORED_SENDER_TYPES', 'bot'),

  // User identity
  get userOpenId(): string {
    // Lazily loaded from lark-cli auth status
    return loadUserOpenId();
  },
};

let cachedUserOpenId: string | undefined;

function loadUserOpenId(): string {
  if (cachedUserOpenId) return cachedUserOpenId;

  // Try to read from auth status file or config
  const configPath = join(
    process.env.HOME || '',
    '.lark-cli',
    'config.json'
  );

  if (existsSync(configPath)) {
    try {
      const content = readFileSync(configPath, 'utf-8');
      const parsed = JSON.parse(content);
      // We can't get open_id from config, will be fetched at runtime
    } catch {
      // ignore
    }
  }

  // Return a placeholder - will be resolved at runtime by LarkClient
  return '';
}

export function setUserOpenId(openId: string): void {
  cachedUserOpenId = openId;
}
