import { config } from './config.js';
import { readJsonFile, writeJsonFileAtomic } from './json-store.js';
import type { CreatedTaskRecord, TodoDirection } from './types.js';

interface CreatedTasksFile {
  version: number;
  items: CreatedTaskRecord[];
}

function loadHistory(): CreatedTasksFile {
  return readJsonFile(config.createdTasksPath, { version: 1, items: [] });
}

function saveHistory(data: CreatedTasksFile): void {
  writeJsonFileAtomic(config.createdTasksPath, data);
}

export function normalizeTaskText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '')
    .trim();
}

function diceSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;

  const grams = (value: string) => {
    const result: string[] = [];
    for (let i = 0; i < value.length - 1; i++) {
      result.push(value.slice(i, i + 2));
    }
    return result;
  };

  const left = grams(a);
  const right = grams(b);
  const counts = new Map<string, number>();
  for (const gram of left) counts.set(gram, (counts.get(gram) || 0) + 1);

  let matches = 0;
  for (const gram of right) {
    const count = counts.get(gram) || 0;
    if (count > 0) {
      matches++;
      counts.set(gram, count - 1);
    }
  }

  return (2 * matches) / (left.length + right.length);
}

export function recordCreatedTask(record: Omit<CreatedTaskRecord, 'normalizedSummary' | 'createdAt' | 'updatedAt' | 'status'>): CreatedTaskRecord {
  const data = loadHistory();
  const now = new Date().toISOString();
  const existing = data.items.find((item) => item.taskGuid === record.taskGuid);

  if (existing) {
    Object.assign(existing, record, {
      normalizedSummary: normalizeTaskText(record.summary),
      updatedAt: now,
    });
    saveHistory(data);
    return existing;
  }

  const item: CreatedTaskRecord = {
    ...record,
    normalizedSummary: normalizeTaskText(record.summary),
    createdAt: now,
    updatedAt: now,
    status: 'todo',
  };
  data.items.push(item);
  saveHistory(data);
  return item;
}

export function findSimilarTask(input: {
  summary: string;
  direction: TodoDirection;
  dueDate: string | null;
  assignee: string | null;
  chatId: string | null;
  windowHours?: number;
}): CreatedTaskRecord | null {
  const data = loadHistory();
  const normalized = normalizeTaskText(input.summary);
  const cutoff = Date.now() - (input.windowHours ?? config.semanticDedupWindowHours) * 60 * 60 * 1000;

  let best: { item: CreatedTaskRecord; score: number } | null = null;
  for (const item of data.items) {
    if (item.status !== 'todo') continue;
    if (item.direction !== input.direction) continue;
    if (new Date(item.createdAt).getTime() < cutoff) continue;

    let score = diceSimilarity(normalized, item.normalizedSummary);
    if (input.chatId && item.chatId === input.chatId) score += 0.1;
    if (input.dueDate && item.dueDate === input.dueDate) score += 0.1;
    if (input.assignee && item.assignee === input.assignee) score += 0.1;

    if (score >= 0.82 && (!best || score > best.score)) {
      best = { item, score };
    }
  }

  return best?.item ?? null;
}

export function findTaskByHint(hint: string): CreatedTaskRecord | null {
  const data = loadHistory();
  const normalizedHint = normalizeTaskText(hint);
  return (
    data.items.find((item) => item.taskGuid === hint || item.sourceMessageId === hint) ||
    data.items.find((item) => item.status === 'todo' && diceSimilarity(normalizedHint, item.normalizedSummary) >= 0.75) ||
    null
  );
}

export function updateTaskRecord(taskGuid: string, updates: Partial<Pick<CreatedTaskRecord, 'dueDate' | 'assignee' | 'status' | 'summary'>>): CreatedTaskRecord | null {
  const data = loadHistory();
  const item = data.items.find((record) => record.taskGuid === taskGuid);
  if (!item) return null;

  Object.assign(item, updates);
  if (updates.summary) item.normalizedSummary = normalizeTaskText(updates.summary);
  item.updatedAt = new Date().toISOString();
  saveHistory(data);
  return item;
}

export function getTaskHistory(): CreatedTaskRecord[] {
  return loadHistory().items;
}
