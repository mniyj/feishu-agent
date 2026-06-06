/**
 * Task management: create, assign, and organize Feishu tasks into tasklists.
 */

import { larkClient } from './lark-client.js';
import { config } from './config.js';
import { readJsonFile, writeJsonFileAtomic } from './json-store.js';
import type { Task, TodoDirection, Priority } from './types.js';

// ---------------------------------------------------------------------------
// Tasklist ID Cache
// ---------------------------------------------------------------------------

interface TasklistCache {
  version: number;
  inboundGuid?: string;
  outboundGuid?: string;
  updatedAt: string;
}

function loadCache(): TasklistCache {
  return readJsonFile(config.tasklistIdsPath, { version: 1, updatedAt: new Date().toISOString() });
}

function saveCache(cache: TasklistCache): void {
  cache.updatedAt = new Date().toISOString();
  writeJsonFileAtomic(config.tasklistIdsPath, cache);
}

async function ensureTasklists(): Promise<{
  inboundGuid: string;
  outboundGuid: string;
}> {
  const cache = loadCache();

  // Validate cached IDs still exist
  let inboundGuid = cache.inboundGuid;
  let outboundGuid = cache.outboundGuid;

  if (inboundGuid) {
    try {
      // Verify it exists by searching
      const result = await larkClient.searchTasklists(config.inboundTasklistName);
      const found = result.items?.find((t) => t.guid === inboundGuid);
      if (!found) inboundGuid = undefined;
    } catch {
      inboundGuid = undefined;
    }
  }

  if (outboundGuid) {
    try {
      const result = await larkClient.searchTasklists(config.outboundTasklistName);
      const found = result.items?.find((t) => t.guid === outboundGuid);
      if (!found) outboundGuid = undefined;
    } catch {
      outboundGuid = undefined;
    }
  }

  // Create missing tasklists
  if (!inboundGuid) {
    const tasklist = await larkClient.createTasklist(config.inboundTasklistName);
    inboundGuid = tasklist.guid;
    console.log(`Created tasklist: ${config.inboundTasklistName} (${inboundGuid})`);
  }

  if (!outboundGuid) {
    const tasklist = await larkClient.createTasklist(config.outboundTasklistName);
    outboundGuid = tasklist.guid;
    console.log(`Created tasklist: ${config.outboundTasklistName} (${outboundGuid})`);
  }

  saveCache({ version: 1, inboundGuid, outboundGuid, updatedAt: new Date().toISOString() });

  return { inboundGuid, outboundGuid };
}

// ---------------------------------------------------------------------------
// Task Creation
// ---------------------------------------------------------------------------

export interface CreateTodoInput {
  description: string;
  dueDate: string | null;
  assignee: string | null;
  assigneeName?: string | null;
  priority: Priority;
  direction: TodoDirection;
  sourceMessageId?: string;
  sourceChatId?: string;
  sourceChatName?: string | null;
  sourceSenderName?: string | null;
  sourceContent?: string | null;
  sourceMessageUrl?: string | null;
  confidence?: number;
  reasoning?: string | null;
}

export async function createTodo(input: CreateTodoInput): Promise<Task> {
  const { inboundGuid, outboundGuid } = await ensureTasklists();

  const tasklistGuid = input.direction === 'outbound' ? outboundGuid : inboundGuid;

  const task = await larkClient.createTask({
    summary: input.description,
    description: buildTaskDescription(input),
    due: input.dueDate ? { date: input.dueDate } : undefined,
    tasklistGuid,
  });

  // If assignee is specified, assign the task
  if (input.assignee) {
    try {
      await larkClient.assignTask(task.guid, [input.assignee]);
    } catch (err) {
      console.warn(`Failed to assign task ${task.guid} to ${input.assignee}:`, err);
    }
  }

  return task;
}

function buildTaskDescription(input: CreateTodoInput): string | undefined {
  const lines: string[] = [];

  if (input.sourceMessageId) {
    lines.push(`来源消息: ${input.sourceMessageId}`);
    lines.push(`来源会话: ${input.sourceChatName || input.sourceChatId || 'unknown'}`);
    if (input.sourceSenderName) lines.push(`发送人: ${input.sourceSenderName}`);
    if (input.sourceMessageUrl) lines.push(`消息链接: ${input.sourceMessageUrl}`);
  }

  lines.push(`方向: ${input.direction}`);
  lines.push(`优先级: ${input.priority}`);
  if (input.assigneeName || input.assignee) {
    lines.push(`负责人: ${input.assigneeName || input.assignee}`);
  }
  if (input.confidence !== undefined) {
    lines.push(`识别置信度: ${Math.round(input.confidence * 100)}%`);
  }
  if (input.reasoning) {
    lines.push(`识别原因: ${input.reasoning}`);
  }
  if (input.sourceContent) {
    lines.push('');
    lines.push('原始消息摘要:');
    lines.push(input.sourceContent.slice(0, 500));
  }

  return lines.length > 0 ? lines.join('\n') : undefined;
}

export async function createTodoFromConfirmed(
  description: string,
  dueDate: string | null,
  assignee: string | null,
  direction: TodoDirection,
  sourceMessageId?: string,
  sourceChatId?: string
): Promise<Task> {
  return createTodo({
    description,
    dueDate,
    assignee,
    priority: 'medium',
    direction,
    sourceMessageId,
    sourceChatId,
  });
}

// ---------------------------------------------------------------------------
// Task Queries
// ---------------------------------------------------------------------------

export async function getInboundTasks(options?: {
  completed?: boolean;
}): Promise<Task[]> {
  const result = await larkClient.getMyTasks({ completed: options?.completed });
  return result.items || [];
}

export async function getOutboundTasks(options?: {
  completed?: boolean;
}): Promise<Task[]> {
  const result = await larkClient.getRelatedTasks({ completed: options?.completed });
  return result.items || [];
}

export async function completeTaskByGuid(guid: string): Promise<void> {
  await larkClient.completeTask(guid);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function getTasklistGuids(): { inboundGuid?: string; outboundGuid?: string } {
  const cache = loadCache();
  return {
    inboundGuid: cache.inboundGuid,
    outboundGuid: cache.outboundGuid,
  };
}

export function formatTaskForDisplay(task: Task): string {
  const lines: string[] = [];
  lines.push(`[${task.status === 'done' ? 'x' : ' '}] ${task.summary}`);
  if (task.due?.date) {
    lines.push(`  截止: ${task.due.date}`);
  }
  if (task.members && task.members.length > 0) {
    lines.push(`  负责人: ${task.members.map((m) => m.id).join(', ')}`);
  }
  if (task.url) {
    lines.push(`  链接: ${task.url}`);
  }
  return lines.join('\n');
}
