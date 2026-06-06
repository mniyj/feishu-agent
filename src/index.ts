#!/usr/bin/env node
/**
 * Feishu Personal Assistant
 *
 * Usage:
 *   node dist/index.js                          # Start daemon (polling mode)
 *   node dist/index.js --review-pending         # View pending confirmations
 *   node dist/index.js --confirm <id> [--due-date YYYY-MM-DD] [--assignee <name>]
 *   node dist/index.js --dismiss <id>           # Dismiss a pending item
 *   node dist/index.js --stats                  # Show quick stats
 *   node dist/index.js --scan [--hours N]       # Retroactive scan of recent messages
 *   node dist/index.js --poll-once              # Run one poll cycle and exit
 *   node dist/index.js --poll-flags             # Poll flagged messages once
 */

import 'dotenv/config';
import { config, setUserOpenId } from './config.js';
import { larkClient } from './lark-client.js';
import { analyzeMessage, shouldAnalyze } from './message-analyzer.js';
import { createTodo } from './task-manager.js';
import { resolveAssignee } from './assignee-resolver.js';
import { recordCreatedTask, getTaskHistory } from './task-history.js';
import { formatPendingDigest } from './confirmation-replies.js';
import {
  confirmPending,
  dismissPending,
  getPendingConfirmations,
  getPendingCount,
  formatPendingForDisplay,
  markMessageProcessed,
  isMessageProcessed,
  getProcessedStats,
} from './confirmation-queue.js';
import {
  startScheduledPolling,
  stopScheduledPolling,
  pollMessages,
  pollFlags,
} from './message-poller.js';
import {
  stopAllConsumers,
} from './event-consumer.js';
import { generateTrackingReport, formatReport, startScheduledReports, stopScheduledReports } from './report-generator.js';
import type { MessageEvent } from './types.js';

// ---------------------------------------------------------------------------
// Parse CLI args
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);

function getArg(name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx !== -1 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

function hasArg(name: string): boolean {
  return args.includes(name);
}

// ---------------------------------------------------------------------------
// Get user identity
// ---------------------------------------------------------------------------

async function resolveUserIdentity(): Promise<string> {
  const auth = await larkClient.getAuthStatus();
  const openId = auth.user?.openId || '';
  const userName = auth.user?.userName || 'unknown';
  setUserOpenId(openId);
  console.log(`Identity: ${userName} (${openId})`);
  return openId;
}

// ---------------------------------------------------------------------------
// Command handlers
// ---------------------------------------------------------------------------

async function cmdReviewPending(): Promise<void> {
  const items = getPendingConfirmations();
  if (items.length === 0) {
    console.log('没有待确认的事项');
    return;
  }

  console.log(`待确认事项 (${items.length}):\n`);
  for (const item of items) {
    console.log(formatPendingForDisplay(item));
    console.log('---');
  }

  console.log(
    `\n使用 --confirm <id> --due-date YYYY-MM-DD --assignee <name> 确认创建`
  );
  console.log(`使用 --dismiss <id> 忽略`);
}

async function cmdConfirm(): Promise<void> {
  const id = getArg('--confirm');
  if (!id) {
    console.error('Usage: --confirm <id> [--due-date YYYY-MM-DD] [--assignee <name>]');
    process.exit(1);
  }

  const dueDate = getArg('--due-date');
  const assignee = getArg('--assignee');
  const assigneeResolution = assignee ? await resolveAssignee(assignee) : null;
  if (assigneeResolution && assigneeResolution.status !== 'resolved') {
    console.error(`负责人无法唯一解析: ${assignee}`);
    if (assigneeResolution.candidates.length > 0) {
      console.error(`候选: ${assigneeResolution.candidates.map((c) => `${c.name}(${c.id})`).join(', ')}`);
    }
    process.exit(1);
  }

  const confirmed = confirmPending(id, {
    dueDate: dueDate ?? undefined,
    assignee: assigneeResolution?.memberId ?? assignee ?? undefined,
    assigneeName: assigneeResolution?.displayName ?? assignee ?? undefined,
  });
  if (!confirmed) {
    console.error(`未找到待确认的事项: ${id}`);
    process.exit(1);
  }

  // Create the task
  const task = await createTodo({
    description: confirmed.description,
    dueDate: confirmed.dueDate,
    assignee: confirmed.assignee,
    assigneeName: confirmed.assigneeName,
    priority: confirmed.priority,
    direction: confirmed.direction,
    sourceMessageId: confirmed.messageId,
    sourceChatId: confirmed.chatId,
    sourceChatName: confirmed.chatName,
    sourceSenderName: confirmed.senderName,
    sourceContent: confirmed.content,
    sourceMessageUrl: confirmed.sourceMessageUrl,
    confidence: confirmed.confidence,
    reasoning: confirmed.reasoning,
  });
  recordCreatedTask({
    taskGuid: task.guid,
    summary: confirmed.description,
    direction: confirmed.direction,
    dueDate: confirmed.dueDate,
    assignee: confirmed.assignee,
    priority: confirmed.priority,
    chatId: confirmed.chatId,
    sourceMessageId: confirmed.messageId,
    confidence: confirmed.confidence,
  });

  console.log(`已创建任务: ${task.summary}`);
  if (task.url) {
    console.log(`任务链接: ${task.url}`);
  }
}

async function cmdDismiss(): Promise<void> {
  const id = getArg('--dismiss');
  if (!id) {
    console.error('Usage: --dismiss <id>');
    process.exit(1);
  }

  const dismissed = dismissPending(id);
  if (dismissed) {
    console.log(`已忽略: ${id}`);
  } else {
    console.error(`未找到待确认的事项: ${id}`);
    process.exit(1);
  }
}

async function cmdStats(): Promise<void> {
  const pendingCount = getPendingCount();
  const processed = getProcessedStats();

  console.log('飞书个人助理统计');
  console.log('==================');
  console.log(`待确认事项: ${pendingCount}`);
  console.log(`已处理消息: ${processed.total}`);
  console.log(`  自动创建: ${processed.byResult.auto_created || 0}`);
  console.log(`  已加入队列: ${processed.byResult.queued || 0}`);
  console.log(`  无待办: ${processed.byResult.no_todo || 0}`);
  console.log(`  错误: ${processed.byResult.error || 0}`);
  console.log('');

  try {
    const report = await generateTrackingReport();
    console.log(`我的待办: ${report.inboundTasks.length} 项`);
    console.log(`我追踪的待办: ${report.outboundTasks.length} 项`);
  } catch (err) {
    console.error('获取任务统计失败:', err);
  }
}

async function cmdPendingDigest(): Promise<void> {
  const digest = formatPendingDigest();
  if (hasArg('--send') && config.reportChatId) {
    await larkClient.sendMessage(config.reportChatId, digest);
    console.log('已发送待确认摘要');
    return;
  }
  console.log(digest);
}

async function cmdOverdue(): Promise<void> {
  const report = await generateTrackingReport();
  if (report.groups.overdue.length === 0) {
    console.log('没有逾期任务');
    return;
  }
  console.log('逾期任务:');
  for (const task of report.groups.overdue) {
    console.log(`- ${task.summary}${task.dueDate ? ` (截止: ${task.dueDate})` : ''}`);
  }
}

async function cmdFollowups(): Promise<void> {
  const report = await generateTrackingReport();
  if (report.groups.waitingOnOthers.length === 0) {
    console.log('没有需要催办的 outbound 任务');
    return;
  }
  console.log('催办草稿（不会自动发送）:');
  for (const task of report.groups.waitingOnOthers) {
    const overdue = task.isOverdue ? '已经逾期' : task.dueDate ? `截止时间是 ${task.dueDate}` : '还没有明确截止时间';
    console.log(`- ${task.summary}: 想确认下这个事项的进展，${overdue}。方便同步一下当前状态吗？`);
  }
}

async function cmdAsk(): Promise<void> {
  const query = getArg('--ask') || '';
  const report = await generateTrackingReport();
  const pending = getPendingConfirmations();
  const history = getTaskHistory();
  const lower = query.toLowerCase();

  if (lower.includes('逾期') || lower.includes('overdue')) {
    await cmdOverdue();
    return;
  }
  if (lower.includes('催') || lower.includes('follow')) {
    await cmdFollowups();
    return;
  }
  if (lower.includes('今天') || lower.includes('today')) {
    console.log('今天需要关注:');
    for (const task of report.groups.dueToday) console.log(`- ${task.summary}`);
    if (pending.length > 0) console.log(`待确认事项: ${pending.length} 个`);
    return;
  }

  console.log('助理摘要:');
  console.log(`今日到期: ${report.groups.dueToday.length}`);
  console.log(`已逾期: ${report.groups.overdue.length}`);
  console.log(`等待别人: ${report.groups.waitingOnOthers.length}`);
  console.log(`我需要行动: ${report.groups.needsMyAction.length}`);
  console.log(`待确认: ${pending.length}`);
  console.log(`本地历史任务: ${history.length}`);
}

async function cmdScan(): Promise<void> {
  const hours = parseInt(getArg('--hours') || '24', 10);
  const userOpenId = await resolveUserIdentity();

  console.log(`正在扫描最近 ${hours} 小时的消息...`);

  const result = await pollMessages(userOpenId, {
    hoursBack: hours,
    maxChatsPerPoll: 50,
    maxMessagesPerChat: 100,
  });

  console.log(`\n扫描完成:`);
  console.log(`  扫描会话: ${result.chatsScanned}`);
  console.log(`  分析消息: ${result.messagesAnalyzed}`);
  console.log(`  创建任务: ${result.tasksCreated}`);
  console.log(`  待确认: ${result.queued}`);
  console.log(`  错误: ${result.errors}`);

  const pendingCount = getPendingCount();
  if (pendingCount > 0) {
    console.log(`\n⚠️  有 ${pendingCount} 个待确认事项，使用 --review-pending 查看`);
  }
}

async function cmdPollOnce(): Promise<void> {
  const userOpenId = await resolveUserIdentity();
  console.log('Running one poll cycle...');

  const result = await pollMessages(userOpenId, {
    hoursBack: 1,
    maxChatsPerPoll: 30,
    maxMessagesPerChat: 50,
  });

  console.log(`Poll result: ${result.chatsScanned} chats, ${result.messagesAnalyzed} analyzed, ${result.tasksCreated} created, ${result.queued} queued`);
}

async function cmdPollFlags(): Promise<void> {
  const userOpenId = await resolveUserIdentity();
  console.log('Polling flagged messages...');

  const result = await pollFlags(userOpenId);
  console.log(`Flags: ${result.processed} processed, ${result.errors} errors`);
}

// ---------------------------------------------------------------------------
// Daemon mode
// ---------------------------------------------------------------------------

async function startDaemon(): Promise<void> {
  const userOpenId = await resolveUserIdentity();

  if (!userOpenId) {
    console.error('Failed to resolve user identity. Please ensure lark-cli auth is configured.');
    process.exit(1);
  }

  console.log('Starting Feishu Personal Assistant daemon...');
  console.log('');
  console.log('Mode: Polling (IM events require bot identity)');
  console.log('');

  // Start scheduled polling for messages
  startScheduledPolling(userOpenId, {
    intervalMs: 60_000,      // Poll every 60 seconds
    hoursBack: 1,            // Look back 1 hour
    maxChatsPerPoll: 20,     // Max 20 chats per poll
    maxMessagesPerChat: 50,  // Max 50 messages per chat
  });

  // Start scheduled reports (if report chat is configured)
  if (config.reportChatId) {
    startScheduledReports(config.dailyReportTime);
  }

  console.log('Daemon running.');
  console.log('  - Message polling: every 60s');
  console.log('  - Flag polling: on each cycle');
  if (config.reportChatId) {
    console.log(`  - Daily report: ${config.dailyReportTime}`);
  }
  console.log('');

  // Handle shutdown
  const shutdown = () => {
    console.log('\nShutting down...');
    stopScheduledPolling();
    stopAllConsumers();
    stopScheduledReports();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // Keep process alive
  console.log('Press Ctrl+C to stop');
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  if (hasArg('--review-pending')) {
    await cmdReviewPending();
  } else if (hasArg('--confirm')) {
    await cmdConfirm();
  } else if (hasArg('--dismiss')) {
    await cmdDismiss();
  } else if (hasArg('--stats')) {
    await cmdStats();
  } else if (hasArg('--scan')) {
    await cmdScan();
  } else if (hasArg('--poll-once')) {
    await cmdPollOnce();
  } else if (hasArg('--poll-flags')) {
    await cmdPollFlags();
  } else if (hasArg('--pending-digest')) {
    await cmdPendingDigest();
  } else if (hasArg('--overdue')) {
    await cmdOverdue();
  } else if (hasArg('--followups')) {
    await cmdFollowups();
  } else if (hasArg('--ask')) {
    await cmdAsk();
  } else if (hasArg('--help') || hasArg('-h')) {
    printHelp();
  } else {
    await startDaemon();
  }
}

function printHelp(): void {
  console.log(`
飞书个人助理 (Feishu Personal Assistant)

Usage:
  node dist/index.js [options]

Commands:
  (default)                     Start daemon mode with periodic polling
  --review-pending              View pending todo confirmations
  --confirm <id>                Confirm and create a pending todo
    [--due-date YYYY-MM-DD]       Set due date
    [--assignee <name>]           Set assignee
  --dismiss <id>                Dismiss a pending todo
  --stats                       Show statistics
  --scan [--hours N]            Retroactively scan recent messages (default 24h)
  --poll-once                   Run one poll cycle and exit
  --poll-flags                  Poll flagged messages once
  --pending-digest [--send]     Show or send pending confirmation digest
  --overdue                     Show overdue tasks
  --followups                   Generate follow-up drafts for outbound tasks
  --ask <question>              Ask a simple task-status question
  --help, -h                    Show this help

Environment:
  LLM_API_KEY                   Required. OpenAI-compatible API key for message analysis.
  LLM_BASE_URL                  Optional. API base URL. Default: https://api.deepseek.com/v1
  LLM_MODEL                     Optional. Model name. Default: deepseek-chat
  LARK_CLI_PATH                 Path to lark-cli binary.
  REPORT_CHAT_ID                Optional. Chat ID to send daily reports to.
  DAILY_REPORT_TIME             Optional. Time for daily report (HH:MM). Default: 09:00
  ENABLE_KEYWORD_FILTER         Optional. Enable keyword pre-filter. Default: true

Examples:
  node dist/index.js                           # Start daemon
  node dist/index.js --scan --hours 48         # Scan last 48 hours
  node dist/index.js --review-pending          # Check pending todos
  node dist/index.js --confirm pending_xxx --due-date 2026-06-10
  `);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
