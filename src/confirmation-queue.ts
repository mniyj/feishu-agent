/**
 * Local JSON-based confirmation queue for incomplete todos.
 * Manages pending confirmations and processed message deduplication.
 */

import { mkdirSync } from 'fs';
import { createHash } from 'crypto';
import { config } from './config.js';
import { readJsonFile, writeJsonFileAtomic } from './json-store.js';
import type { PendingConfirmation, ProcessedMessage } from './types.js';

// Ensure data directory exists
try {
  mkdirSync(config.dataDir, { recursive: true });
} catch {
  // already exists
}

// ---------------------------------------------------------------------------
// Pending Confirmations
// ---------------------------------------------------------------------------

interface PendingConfirmationsFile {
  version: number;
  items: PendingConfirmation[];
}

function loadPending(): PendingConfirmationsFile {
  return readJsonFile(config.pendingConfirmationsPath, { version: 1, items: [] });
}

function savePending(data: PendingConfirmationsFile): void {
  writeJsonFileAtomic(config.pendingConfirmationsPath, data);
}

function generateId(): string {
  return `pending_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function hashContent(content: string): string {
  return createHash('sha256').update(content).digest('hex').slice(0, 16);
}

export function addPendingConfirmation(
  item: Omit<PendingConfirmation, 'id' | 'createdAt' | 'status'>
): PendingConfirmation {
  const data = loadPending();

  // Check for duplicates by messageId
  const existing = data.items.find(
    (i) => i.messageId === item.messageId && i.status === 'pending'
  );
  if (existing) {
    return existing;
  }

  const confirmation: PendingConfirmation = {
    ...item,
    id: generateId(),
    createdAt: new Date().toISOString(),
    status: 'pending',
  };

  data.items.push(confirmation);
  savePending(data);

  return confirmation;
}

export function getPendingConfirmations(): PendingConfirmation[] {
  const data = loadPending();
  return data.items
    .filter((i) => i.status === 'pending')
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export function getPendingById(id: string): PendingConfirmation | undefined {
  const data = loadPending();
  return data.items.find((i) => i.id === id);
}

export function confirmPending(
  id: string,
  updates: Partial<Pick<PendingConfirmation, 'dueDate' | 'assignee' | 'assigneeName' | 'priority'>>
): PendingConfirmation | null {
  const data = loadPending();
  const item = data.items.find((i) => i.id === id && i.status === 'pending');
  if (!item) return null;

  Object.assign(item, updates, { status: 'confirmed' as const });
  savePending(data);

  return item;
}

export function dismissPending(id: string): boolean {
  const data = loadPending();
  const item = data.items.find((i) => i.id === id && i.status === 'pending');
  if (!item) return false;

  item.status = 'dismissed';
  savePending(data);

  return true;
}

export function removePending(id: string): boolean {
  const data = loadPending();
  const initialLen = data.items.length;
  data.items = data.items.filter((i) => i.id !== id);
  if (data.items.length < initialLen) {
    savePending(data);
    return true;
  }
  return false;
}

export function getPendingCount(): number {
  const data = loadPending();
  return data.items.filter((i) => i.status === 'pending').length;
}

export function formatPendingForDisplay(item: PendingConfirmation): string {
  const lines: string[] = [];
  lines.push(`ID: ${item.id}`);
  lines.push(`来源: ${item.source === 'flag' ? '标记消息' : '消息分析'}`);
  lines.push(`方向: ${item.direction === 'inbound' ? '我的待办' : item.direction === 'outbound' ? '我追踪的待办' : '个人提醒'}`);
  lines.push(`描述: ${item.description}`);
  lines.push(`原始消息: ${item.content.slice(0, 100)}${item.content.length > 100 ? '...' : ''}`);
  lines.push(`来自: ${item.senderName} (${item.chatName})`);
  lines.push(`时间: ${new Date(item.createdAt).toLocaleString('zh-CN')}`);

  if (item.dueDate) {
    lines.push(`截止日期: ${item.dueDate}`);
  } else if (item.suggestedDueDate) {
    lines.push(`建议截止: ${item.suggestedDueDate}`);
  }

  if (item.assigneeName) {
    lines.push(`负责人: ${item.assigneeName}`);
  } else if (item.suggestedAssignee) {
    lines.push(`建议负责人: ${item.suggestedAssignee}`);
  }

  lines.push(`优先级: ${item.priority}`);
  lines.push(`缺失字段: ${item.missingFields.join(', ') || '无'}`);

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Processed Messages (dedup)
// ---------------------------------------------------------------------------

interface ProcessedMessagesFile {
  version: number;
  messages: ProcessedMessage[];
}

function loadProcessed(): ProcessedMessagesFile {
  return readJsonFile(config.processedMessagesPath, { version: 1, messages: [] });
}

function saveProcessed(data: ProcessedMessagesFile): void {
  // Trim to max history
  if (data.messages.length > config.maxProcessedHistory) {
    data.messages = data.messages.slice(-config.maxProcessedHistory);
  }
  writeJsonFileAtomic(config.processedMessagesPath, data);
}

export function isMessageProcessed(messageId: string): boolean {
  const data = loadProcessed();
  return data.messages.some((m) => m.messageId === messageId);
}

export function isContentProcessed(content: string): boolean {
  const hash = hashContent(content);
  const data = loadProcessed();
  return data.messages.some((m) => m.contentHash === hash);
}

export function markMessageProcessed(
  messageId: string,
  content: string,
  result: ProcessedMessage['result'],
  taskGuid?: string
): void {
  const data = loadProcessed();

  // Avoid duplicates
  if (data.messages.some((m) => m.messageId === messageId)) {
    return;
  }

  data.messages.push({
    messageId,
    contentHash: hashContent(content),
    processedAt: new Date().toISOString(),
    result,
    taskGuid,
  });

  saveProcessed(data);
}

export function getProcessedStats(): { total: number; byResult: Record<string, number> } {
  const data = loadProcessed();
  const byResult: Record<string, number> = {};
  for (const m of data.messages) {
    byResult[m.result] = (byResult[m.result] || 0) + 1;
  }
  return { total: data.messages.length, byResult };
}
