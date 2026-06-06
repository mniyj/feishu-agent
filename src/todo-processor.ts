import { config } from './config.js';
import {
  addPendingConfirmation,
  markMessageProcessed,
} from './confirmation-queue.js';
import { resolveAssignee } from './assignee-resolver.js';
import { createTodo, completeTaskByGuid } from './task-manager.js';
import {
  findSimilarTask,
  findTaskByHint,
  recordCreatedTask,
  updateTaskRecord,
} from './task-history.js';
import type { MessageEvent, PendingConfirmation, TodoAnalysis } from './types.js';

export interface TodoSource {
  source: 'message' | 'flag';
  chatName: string;
  senderName: string;
  sourceMessageUrl?: string | null;
}

export interface TodoProcessResult {
  outcome: 'auto_created' | 'queued' | 'no_todo' | 'updated' | 'duplicate' | 'error';
  taskGuid?: string;
  reason?: string;
}

export async function processTodoAnalysis(
  event: MessageEvent,
  analysis: TodoAnalysis,
  source: TodoSource
): Promise<TodoProcessResult> {
  try {
    if (!analysis.hasTodo || analysis.intent === 'none') {
      markMessageProcessed(event.message_id, event.content, 'no_todo');
      return { outcome: 'no_todo', reason: analysis.reasoning };
    }

    if (analysis.intent === 'complete' || analysis.intent === 'cancel' || analysis.isComplete) {
      const target = analysis.targetTaskHint ? findTaskByHint(analysis.targetTaskHint) : findSimilarTask({
        summary: analysis.description || event.content,
        direction: analysis.direction,
        dueDate: analysis.dueDate,
        assignee: analysis.assignee,
        chatId: event.chat_id,
      });

      if (target && analysis.intent !== 'cancel') {
        await completeTaskByGuid(target.taskGuid);
        updateTaskRecord(target.taskGuid, { status: 'done' });
        markMessageProcessed(event.message_id, event.content, 'updated', target.taskGuid);
        return { outcome: 'updated', taskGuid: target.taskGuid, reason: 'Marked existing task complete' };
      }

      if (target && analysis.intent === 'cancel') {
        updateTaskRecord(target.taskGuid, { status: 'cancelled' });
        markMessageProcessed(event.message_id, event.content, 'updated', target.taskGuid);
        return { outcome: 'updated', taskGuid: target.taskGuid, reason: 'Marked existing task cancelled locally' };
      }

      queueConfirmation(event, analysis, source, ['target_task']);
      markMessageProcessed(event.message_id, event.content, 'queued');
      return { outcome: 'queued', reason: 'Could not identify target task' };
    }

    if (analysis.intent === 'update') {
      const target = analysis.targetTaskHint ? findTaskByHint(analysis.targetTaskHint) : null;
      if (target && analysis.dueDate) {
        updateTaskRecord(target.taskGuid, { dueDate: analysis.dueDate });
        markMessageProcessed(event.message_id, event.content, 'updated', target.taskGuid);
        return { outcome: 'updated', taskGuid: target.taskGuid, reason: 'Updated local task metadata; Feishu due-date update needs CLI support' };
      }
      queueConfirmation(event, analysis, source, target ? ['update_requires_manual_apply'] : ['target_task']);
      markMessageProcessed(event.message_id, event.content, 'queued');
      return { outcome: 'queued', reason: 'Task update needs confirmation' };
    }

    const assigneeResolution = config.autoAssignOutbound
      ? await resolveAssignee(analysis.assignee)
      : { input: analysis.assignee, memberId: null, displayName: analysis.assignee, status: 'none' as const, candidates: [] };

    const missingFields = new Set(analysis.missingFields);
    if (config.requireDueDateForAutoCreate && !analysis.dueDate) missingFields.add('due_date');
    if (analysis.direction === 'outbound' && analysis.assignee && assigneeResolution.status !== 'resolved') {
      missingFields.add('assignee');
    }

    const duplicate = findSimilarTask({
      summary: analysis.description,
      direction: analysis.direction,
      dueDate: analysis.dueDate,
      assignee: assigneeResolution.memberId || analysis.assignee,
      chatId: event.chat_id,
    });

    if (duplicate) {
      markMessageProcessed(event.message_id, event.content, 'duplicate', duplicate.taskGuid);
      return { outcome: 'duplicate', taskGuid: duplicate.taskGuid, reason: 'Similar task already exists' };
    }

    const shouldQueue =
      config.alwaysConfirm ||
      !config.autoCreateTodos ||
      analysis.confidence < config.minAutoCreateConfidence ||
      missingFields.size > 0 ||
      analysis.direction === 'internal';

    if (shouldQueue) {
      queueConfirmation(event, analysis, source, Array.from(missingFields), assigneeResolution.displayName);
      markMessageProcessed(event.message_id, event.content, 'queued');
      return { outcome: 'queued', reason: 'Conservative queue policy' };
    }

    const task = await createTodo({
      description: analysis.description,
      dueDate: analysis.dueDate,
      assignee: assigneeResolution.memberId,
      assigneeName: assigneeResolution.displayName || analysis.assignee,
      priority: analysis.priority,
      direction: analysis.direction,
      sourceMessageId: event.message_id,
      sourceChatId: event.chat_id,
      sourceChatName: source.chatName,
      sourceSenderName: source.senderName,
      sourceContent: event.content,
      sourceMessageUrl: source.sourceMessageUrl,
      confidence: analysis.confidence,
      reasoning: analysis.reasoning,
    });

    recordCreatedTask({
      taskGuid: task.guid,
      summary: analysis.description,
      direction: analysis.direction,
      dueDate: analysis.dueDate,
      assignee: assigneeResolution.memberId || analysis.assignee,
      priority: analysis.priority,
      chatId: event.chat_id,
      sourceMessageId: event.message_id,
      confidence: analysis.confidence,
    });

    markMessageProcessed(event.message_id, event.content, 'auto_created', task.guid);
    return { outcome: 'auto_created', taskGuid: task.guid };
  } catch (err) {
    console.error(`[processor] Failed to process ${event.message_id}:`, err);
    markMessageProcessed(event.message_id, event.content, 'error');
    return { outcome: 'error', reason: err instanceof Error ? err.message : 'unknown error' };
  }
}

function queueConfirmation(
  event: MessageEvent,
  analysis: TodoAnalysis,
  source: TodoSource,
  extraMissingFields: string[] = [],
  assigneeName?: string | null
): PendingConfirmation {
  const missingFields = Array.from(new Set([...analysis.missingFields, ...extraMissingFields]));
  return addPendingConfirmation({
    messageId: event.message_id,
    chatId: event.chat_id,
    senderId: event.sender_id,
    senderName: source.senderName,
    chatName: source.chatName,
    content: event.content,
    direction: analysis.direction,
    description: analysis.description || event.content.slice(0, 80),
    dueDate: analysis.dueDate,
    assignee: analysis.assignee,
    assigneeName: assigneeName || null,
    priority: analysis.priority,
    missingFields,
    suggestedDueDate: analysis.suggestedDueDate,
    suggestedAssignee: analysis.suggestedAssignee,
    confidence: analysis.confidence,
    reasoning: analysis.reasoning,
    sourceMessageUrl: source.sourceMessageUrl || null,
    source: source.source,
  });
}
