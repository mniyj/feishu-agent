/**
 * Periodic tracking report generator.
 * Summarizes outbound task progress and generates reports.
 */

import { larkClient } from './lark-client.js';
import { config } from './config.js';
import { getInboundTasks, getOutboundTasks } from './task-manager.js';
import { getTaskHistory } from './task-history.js';
import type { Task, TrackingReport, TaskSummary } from './types.js';

// ---------------------------------------------------------------------------
// Report Generation
// ---------------------------------------------------------------------------

export async function generateTrackingReport(
  daysBack = 7
): Promise<TrackingReport> {
  const since = new Date();
  since.setDate(since.getDate() - daysBack);

  const [inbound, outbound] = await Promise.all([
    getInboundTasks({ completed: false }),
    getOutboundTasks({ completed: false }),
  ]);

  const inboundSummaries = inbound.map((t) => summarizeTask(t));
  const outboundSummaries = outbound.map((t) => summarizeTask(t));

  return {
    generatedAt: new Date().toISOString(),
    period: `${since.toISOString().split('T')[0]} to ${new Date().toISOString().split('T')[0]}`,
    inboundTasks: inboundSummaries,
    outboundTasks: outboundSummaries,
    groups: buildGroups(inboundSummaries, outboundSummaries, daysBack),
  };
}

function summarizeTask(task: Task): TaskSummary {
  const createdAt = task.created_at ? new Date(task.created_at) : new Date();
  const daysSinceCreated = Math.floor(
    (Date.now() - createdAt.getTime()) / (1000 * 60 * 60 * 24)
  );

  return {
    guid: task.guid,
    summary: task.summary,
    status: (task.status as 'todo' | 'done') || 'todo',
    dueDate: task.due?.date,
    assignee: task.members?.find((m) => m.role === 'assignee')?.id,
    daysSinceCreated,
    hasRecentActivity: false, // Would need additional API calls to determine
    isOverdue: isOverdue(task.due?.date),
    isDueToday: isDueToday(task.due?.date),
  };
}

function buildGroups(inbound: TaskSummary[], outbound: TaskSummary[], daysBack: number) {
  const all = [...inbound, ...outbound];
  const history = getTaskHistory();
  const cutoff = Date.now() - daysBack * 24 * 60 * 60 * 1000;
  const highPriorityGuids = new Set(history.filter((item) => item.priority === 'high').map((item) => item.taskGuid));

  return {
    dueToday: all.filter((task) => task.isDueToday),
    overdue: all.filter((task) => task.isOverdue),
    waitingOnOthers: outbound,
    needsMyAction: inbound,
    highPriority: all.filter((task) => highPriorityGuids.has(task.guid)),
    newThisWeek: all.filter((task) => {
      const record = history.find((item) => item.taskGuid === task.guid);
      return record ? new Date(record.createdAt).getTime() >= cutoff : task.daysSinceCreated <= daysBack;
    }),
    completedThisWeek: history
      .filter((item) => item.status === 'done' && new Date(item.updatedAt).getTime() >= cutoff)
      .map((item) => ({
        guid: item.taskGuid,
        summary: item.summary,
        status: 'done' as const,
        dueDate: item.dueDate || undefined,
        assignee: item.assignee || undefined,
        daysSinceCreated: Math.floor((Date.now() - new Date(item.createdAt).getTime()) / (1000 * 60 * 60 * 24)),
        hasRecentActivity: true,
        isOverdue: false,
        isDueToday: false,
      })),
  };
}

function isDueToday(date?: string): boolean {
  if (!date) return false;
  return date === new Date().toISOString().split('T')[0];
}

function isOverdue(date?: string): boolean {
  if (!date) return false;
  return date < new Date().toISOString().split('T')[0];
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export function formatReport(report: TrackingReport): string {
  const lines: string[] = [];
  lines.push('📊 待办追踪报告');
  lines.push(`生成时间: ${new Date(report.generatedAt).toLocaleString('zh-CN')}`);
  lines.push(`统计周期: ${report.period}`);
  lines.push('');

  appendTaskGroup(lines, '今日到期', report.groups.dueToday);
  appendTaskGroup(lines, '已逾期', report.groups.overdue);
  appendTaskGroup(lines, '我需要行动', report.groups.needsMyAction);
  appendTaskGroup(lines, '等待别人', report.groups.waitingOnOthers);
  appendTaskGroup(lines, '高优先级/高置信', report.groups.highPriority);
  appendTaskGroup(lines, '本周新增', report.groups.newThisWeek);
  appendTaskGroup(lines, '本周完成', report.groups.completedThisWeek);
  lines.push('');

  return lines.join('\n');
}

function appendTaskGroup(lines: string[], title: string, tasks: TaskSummary[]): void {
  lines.push(`${title} (${tasks.length})`);
  if (tasks.length === 0) {
    lines.push('  无');
  } else {
    for (const task of tasks.slice(0, 20)) {
      const dueStr = task.dueDate ? ` (截止: ${task.dueDate})` : '';
      const ageStr = task.daysSinceCreated > 0 ? ` [${task.daysSinceCreated}天]` : '';
      lines.push(`  [${task.status === 'done' ? 'x' : ' '}] ${task.summary}${dueStr}${ageStr}`);
    }
    if (tasks.length > 20) lines.push(`  ... 还有 ${tasks.length - 20} 项`);
  }
  lines.push('');
}

// ---------------------------------------------------------------------------
// Scheduled Report
// ---------------------------------------------------------------------------

let reportTimer: NodeJS.Timeout | null = null;

export function startScheduledReports(
  time: string = config.dailyReportTime,
  onReport?: (report: string) => void
): void {
  stopScheduledReports();

  const [hourStr, minuteStr] = time.split(':');
  const targetHour = parseInt(hourStr, 10);
  const targetMinute = parseInt(minuteStr, 10);

  function scheduleNext(): void {
    const now = new Date();
    const next = new Date();
    next.setHours(targetHour, targetMinute, 0, 0);

    if (next <= now) {
      next.setDate(next.getDate() + 1);
    }

    const delay = next.getTime() - now.getTime();

    console.log(`[report] Next report scheduled at ${next.toLocaleString('zh-CN')}`);

    reportTimer = setTimeout(async () => {
      try {
        const report = await generateTrackingReport();
        const formatted = formatReport(report);
        console.log(formatted);

        if (onReport) {
          onReport(formatted);
        }

        // Optionally send to a chat
        if (config.reportChatId) {
          await larkClient.sendMessage(config.reportChatId, formatted);
        }
      } catch (err) {
        console.error('[report] Failed to generate report:', err);
      }

      scheduleNext();
    }, delay);
  }

  scheduleNext();
}

export function stopScheduledReports(): void {
  if (reportTimer) {
    clearTimeout(reportTimer);
    reportTimer = null;
  }
}

// ---------------------------------------------------------------------------
// Quick Stats
// ---------------------------------------------------------------------------

export async function getQuickStats(): Promise<{
  inboundTotal: number;
  inboundDone: number;
  outboundTotal: number;
  outboundDone: number;
  pendingConfirmations: number;
}> {
  const [inboundAll, outboundAll] = await Promise.all([
    larkClient.getMyTasks().then((r) => r.items || []),
    larkClient.getRelatedTasks().then((r) => r.items || []),
  ]);

  return {
    inboundTotal: inboundAll.length,
    inboundDone: inboundAll.filter((t) => t.status === 'done').length,
    outboundTotal: outboundAll.length,
    outboundDone: outboundAll.filter((t) => t.status === 'done').length,
    pendingConfirmations: 0, // Will be filled by caller
  };
}
