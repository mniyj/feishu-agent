import { confirmPending, dismissPending, getPendingConfirmations } from './confirmation-queue.js';
import { createTodo } from './task-manager.js';
import { resolveAssignee } from './assignee-resolver.js';
import { recordCreatedTask } from './task-history.js';

export interface ConfirmationReplyResult {
  handled: boolean;
  message: string;
}

export async function handleConfirmationReply(text: string): Promise<ConfirmationReplyResult> {
  const trimmed = text.trim();
  if (!trimmed) return { handled: false, message: '' };

  const match = trimmed.match(/^(?:pending_([\w-]+)|#?(\d+))\s+(.+)$/i);
  if (!match) return { handled: false, message: '' };

  const pending = getPendingConfirmations();
  const id = match[1] ? `pending_${match[1]}` : pending[Number(match[2]) - 1]?.id;
  const command = match[3].trim();
  if (!id) return { handled: true, message: '未找到对应的待确认事项' };

  if (/^(忽略|取消|dismiss|skip)$/i.test(command)) {
    return {
      handled: true,
      message: dismissPending(id) ? `已忽略 ${id}` : `未找到待确认事项 ${id}`,
    };
  }

  const dueDate = command.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] || null;
  const assigneeText = command
    .replace(/\b20\d{2}-\d{2}-\d{2}\b/, '')
    .replace(/^(确认|confirm)\s*/i, '')
    .trim() || undefined;

  const assigneeResolution = assigneeText ? await resolveAssignee(assigneeText) : null;
  if (assigneeResolution && assigneeResolution.status !== 'resolved') {
    return {
      handled: true,
      message: `负责人 ${assigneeText} 无法唯一解析，请使用更明确的姓名、邮箱或 open_id`,
    };
  }

  const confirmed = confirmPending(id, {
    dueDate: dueDate ?? undefined,
    assignee: assigneeResolution?.memberId ?? undefined,
    assigneeName: assigneeResolution?.displayName ?? assigneeText,
  });

  if (!confirmed) {
    return { handled: true, message: `未找到待确认事项 ${id}` };
  }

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

  return { handled: true, message: `已创建任务: ${task.summary}${task.url ? `\n${task.url}` : ''}` };
}

export function formatPendingDigest(): string {
  const pending = getPendingConfirmations();
  if (pending.length === 0) return '当前没有待确认事项。';

  const lines = ['待确认事项：'];
  pending.slice(0, 20).forEach((item, index) => {
    const due = item.dueDate || item.suggestedDueDate || '缺截止日期';
    const assignee = item.assigneeName || item.assignee || item.suggestedAssignee || '未指定负责人';
    lines.push(`${index + 1}. ${item.description} | ${due} | ${assignee} | ${item.id}`);
  });
  lines.push('');
  lines.push('回复示例：');
  lines.push('1 2026-06-10');
  lines.push('2 2026-06-12 张三');
  lines.push('3 忽略');
  return lines.join('\n');
}
