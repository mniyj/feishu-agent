/**
 * Flag (bookmark) message handler.
 * Flagged messages are automatically converted to todos.
 */

import { larkClient } from './lark-client.js';
import { isMessageProcessed, markMessageProcessed } from './confirmation-queue.js';
import { processTodoAnalysis } from './todo-processor.js';
import type { FlagEvent, MessageEvent } from './types.js';

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export async function handleFlagEvent(
  event: FlagEvent,
  userOpenId: string
): Promise<void> {
  console.log(`[flag] Processing flagged message: ${event.message_id}`);

  // Skip if already processed
  if (isFlagProcessed(event.message_id) || isMessageProcessed(event.message_id)) {
    console.log(`[flag] Already processed: ${event.message_id}`);
    return;
  }

  // Fetch full message content if needed
  let content = event.content;
  if (!content || content.length < 10) {
    try {
      const messages = await larkClient.getMessages([event.message_id]);
      if (messages.items?.[0]?.content) {
        content = messages.items[0].content;
      }
    } catch (err) {
      console.warn(`[flag] Failed to fetch message content:`, err);
    }
  }

  // Create a synthetic MessageEvent for analysis
  const messageEvent: MessageEvent = {
    message_id: event.message_id,
    chat_id: event.chat_id,
    sender_id: event.sender_id,
    create_time: event.create_time,
    content: content || '',
    msg_type: 'text',
  };

  // For flagged messages, we treat them as todos by default
  // But we still analyze to extract details
  try {
    // Import dynamically to avoid circular deps
    const { analyzeMessage } = await import('./message-analyzer.js');
    const analysis = await analyzeMessage(messageEvent, userOpenId);

    // For flagged messages, we trust the user's intent more
    // If analysis says no todo but user flagged it, still create a generic todo
    if (!analysis.hasTodo) {
      analysis.hasTodo = true;
      analysis.intent = 'create';
      analysis.direction = 'inbound';
      analysis.description = `处理标记消息: ${content.slice(0, 50)}${content.length > 50 ? '...' : ''}`;
      analysis.missingFields = Array.from(new Set([...analysis.missingFields, 'due_date']));
      analysis.confidence = Math.max(analysis.confidence, 0.7);
    }

    const result = await processTodoAnalysis(messageEvent, analysis, {
      source: 'flag',
      chatName: 'unknown',
      senderName: event.sender_id || 'unknown',
      sourceMessageUrl: null,
    });
    markFlagProcessed(event.message_id, result.outcome, result.taskGuid);
  } catch (err) {
    console.error(`[flag] Failed to process flag:`, err);
    markFlagProcessed(event.message_id, 'error');
  }
}

// ---------------------------------------------------------------------------
// Dedup for flags
// ---------------------------------------------------------------------------

const processedFlags = new Set<string>();

function isFlagProcessed(messageId: string): boolean {
  return processedFlags.has(messageId);
}

function markFlagProcessed(
  messageId: string,
  result: 'auto_created' | 'queued' | 'no_todo' | 'error' | 'updated' | 'duplicate',
  taskGuid?: string
): void {
  processedFlags.add(messageId);
  markMessageProcessed(messageId, '', result, taskGuid);
}
