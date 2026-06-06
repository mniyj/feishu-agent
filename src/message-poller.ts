/**
 * Message poller for user-level message scanning.
 * Since IM events require bot identity, we poll messages periodically using user identity.
 */

import { createRequire } from 'module';
import { larkClient } from './lark-client.js';
import {
  isMessageProcessed,
  markMessageProcessed,
} from './confirmation-queue.js';
import { analyzeMessage, shouldAnalyze } from './message-analyzer.js';
import { config } from './config.js';
import { handleConfirmationReply, formatPendingDigest } from './confirmation-replies.js';
import { processTodoAnalysis } from './todo-processor.js';
import type { ContextMessage, Message, MessageEvent } from './types.js';

const require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PollOptions {
  intervalMs: number;
  chatTypes?: ('group' | 'p2p')[];
  maxChatsPerPoll?: number;
  maxMessagesPerChat?: number;
  hoursBack?: number;
}

export interface PollResult {
  chatsScanned: number;
  messagesAnalyzed: number;
  tasksCreated: number;
  queued: number;
  errors: number;
}

// ---------------------------------------------------------------------------
// Polling
// ---------------------------------------------------------------------------

export async function pollMessages(
  userOpenId: string,
  options: Partial<PollOptions> = {}
): Promise<PollResult> {
  const opts: PollOptions = {
    intervalMs: options.intervalMs || 60_000,
    chatTypes: options.chatTypes || getConfiguredChatTypes(),
    maxChatsPerPoll: options.maxChatsPerPoll || 20,
    maxMessagesPerChat: options.maxMessagesPerChat || 50,
    hoursBack: options.hoursBack || 1,
  };

  const result: PollResult = {
    chatsScanned: 0,
    messagesAnalyzed: 0,
    tasksCreated: 0,
    queued: 0,
    errors: 0,
  };

  try {
    const { chats } = await larkClient.listChats({ pageSize: opts.maxChatsPerPoll });
    const filteredChats = chats.filter((c) =>
      opts.chatTypes!.includes(c.chat_mode as 'group' | 'p2p') &&
      !config.ignoredChatIds.includes(c.chat_id)
    );

    for (const chat of filteredChats) {
      try {
        const chatResult = await pollChat(chat.chat_id, chat.name, chat.chat_mode, userOpenId, opts);
        result.chatsScanned++;
        result.messagesAnalyzed += chatResult.messagesAnalyzed;
        result.tasksCreated += chatResult.tasksCreated;
        result.queued += chatResult.queued;
        result.errors += chatResult.errors;
      } catch (err) {
        console.warn(`[poller] Failed to poll chat ${chat.name}:`, err);
        result.errors++;
      }

      // Brief pause between chats to avoid rate limiting
      await new Promise((r) => setTimeout(r, 500));
    }
  } catch (err) {
    console.error('[poller] Failed to list chats:', err);
    result.errors++;
  }

  return result;
}

interface ChatPollResult {
  messagesAnalyzed: number;
  tasksCreated: number;
  queued: number;
  errors: number;
}

async function pollChat(
  chatId: string,
  chatName: string,
  chatMode: string,
  userOpenId: string,
  opts: PollOptions
): Promise<ChatPollResult> {
  const result: ChatPollResult = {
    messagesAnalyzed: 0,
    tasksCreated: 0,
    queued: 0,
    errors: 0,
  };

  // Calculate time range in ISO 8601 format
  const endTime = new Date();
  const startTime = new Date(endTime.getTime() - (opts.hoursBack! * 60 * 60 * 1000));

  try {
    const { items } = await larkClient.listMessages(chatId, {
      pageSize: opts.maxMessagesPerChat,
      startTime: startTime.toISOString(),
      endTime: endTime.toISOString(),
    });

    if (!items || items.length === 0) return result;

    for (let index = 0; index < items.length; index++) {
      const msg = items[index];
      if (isMessageProcessed(msg.message_id)) continue;
      if (shouldIgnoreMessage(msg)) {
        markMessageProcessed(msg.message_id, msg.content, 'no_todo');
        continue;
      }

      if (config.reportChatId && msg.chat_id === config.reportChatId) {
        const reply = await handleConfirmationReply(msg.content);
        if (reply.handled) {
          await larkClient.replyMessage(msg.message_id, reply.message).catch((err) => {
            console.warn('[poller] Failed to reply to confirmation command:', err);
          });
          markMessageProcessed(msg.message_id, msg.content, 'updated');
          result.queued++;
          continue;
        }
      }

      const isP2P = chatMode === 'p2p';
      if (!shouldAnalyze(msg.content, { isP2P, messageLength: msg.content.length })) {
        markMessageProcessed(msg.message_id, msg.content, 'no_todo');
        continue;
      }

      result.messagesAnalyzed++;

      const event: MessageEvent = {
        message_id: msg.message_id,
        chat_id: msg.chat_id,
        sender_id: msg.sender.sender_id.open_id,
        create_time: msg.create_time,
        content: msg.content,
        msg_type: msg.msg_type,
      };

      try {
        const context = buildContext(items, index);
        const analysis = await analyzeMessage(event, userOpenId, context);
        const processed = await processTodoAnalysis(event, analysis, {
          source: 'message',
          chatName,
          senderName: msg.sender.sender_id.open_id,
          sourceMessageUrl: null,
        });

        if (processed.outcome === 'auto_created') {
          console.log(`[poller] Created task: ${analysis.description}`);
          result.tasksCreated++;
        } else if (processed.outcome === 'queued') {
          console.log(`[poller] Queued: ${analysis.description}`);
          result.queued++;
        } else if (processed.outcome === 'updated' || processed.outcome === 'duplicate') {
          console.log(`[poller] ${processed.outcome}: ${analysis.description}`);
        }
      } catch (err) {
        console.error(`[poller] Error analyzing message ${msg.message_id}:`, err);
        markMessageProcessed(msg.message_id, msg.content, 'error');
        result.errors++;
      }
    }
  } catch (err) {
    console.warn(`[poller] Failed to list messages for chat ${chatName}:`, err);
    result.errors++;
  }

  return result;
}

function getConfiguredChatTypes(): ('group' | 'p2p')[] {
  const types: ('group' | 'p2p')[] = [];
  if (config.scanGroupChats) types.push('group');
  if (config.scanP2PChats) types.push('p2p');
  return types.length > 0 ? types : ['p2p'];
}

function shouldIgnoreMessage(msg: Message): boolean {
  return (
    config.ignoredUserIds.includes(msg.sender.sender_id.open_id) ||
    config.ignoredSenderTypes.includes(msg.sender.sender_type)
  );
}

function buildContext(items: Message[], index: number): ContextMessage[] {
  const start = Math.max(0, index - config.contextBeforeMessages);
  const end = Math.min(items.length, index + config.contextAfterMessages + 1);
  return items
    .slice(start, end)
    .filter((_, offset) => start + offset !== index)
    .map((msg) => ({
      messageId: msg.message_id,
      senderId: msg.sender.sender_id.open_id,
      createTime: msg.create_time,
      content: msg.content,
    }));
}

// ---------------------------------------------------------------------------
// Flag Polling
// ---------------------------------------------------------------------------

export async function pollFlags(
  userOpenId: string,
  options: { maxFlags?: number } = {}
): Promise<{ processed: number; errors: number }> {
  const result = { processed: 0, errors: 0 };

  try {
    const { items } = await larkClient.listFlags({
      pageSize: options.maxFlags || 50,
    });

    if (!items || items.length === 0) return result;

    for (const flag of items) {
      try {
        const { handleFlagEvent } = await import('./flag-handler.js');
        await handleFlagEvent(
          {
            flag_key: flag.flag_key,
            create_uid: flag.create_uid,
            flag_type: flag.flag_type,
            item_type: flag.item_type,
            create_time: flag.create_time,
            message_id: flag.message.message_id,
            chat_id: flag.message.chat_id,
            sender_id: flag.message.sender.id,
            content: flag.message.content,
          },
          userOpenId
        );
        result.processed++;
      } catch (err) {
        console.error(`[poller] Error processing flag ${flag.flag_key}:`, err);
        result.errors++;
      }
    }
  } catch (err) {
    console.error('[poller] Failed to list flags:', err);
    result.errors++;
  }

  return result;
}

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------

interface ScheduledPoll {
  timer: NodeJS.Timeout;
  intervalMs: number;
  running: boolean;
}

let scheduledPoll: ScheduledPoll | null = null;

export function startScheduledPolling(
  userOpenId: string,
  options: Partial<PollOptions> = {}
): void {
  stopScheduledPolling();

  const intervalMs = options.intervalMs || 60_000;

  console.log(`[poller] Starting scheduled polling every ${intervalMs}ms`);

  scheduledPoll = {
    timer: setInterval(() => {
      void runScheduledPoll(userOpenId, options);
    }, intervalMs),
    intervalMs,
    running: false,
  };

  // Run immediately
  void runScheduledPoll(userOpenId, options).then((result) => {
    console.log(
      `[poller] Initial poll: ${result.chatsScanned} chats, ` +
        `${result.messagesAnalyzed} analyzed, ${result.tasksCreated} created, ${result.queued} queued`
    );
  });
}

async function runScheduledPoll(userOpenId: string, options: Partial<PollOptions>): Promise<PollResult> {
  if (!scheduledPoll || scheduledPoll.running) {
    console.warn('[poller] Previous poll still running, skipping this tick');
    return { chatsScanned: 0, messagesAnalyzed: 0, tasksCreated: 0, queued: 0, errors: 0 };
  }
  scheduledPoll.running = true;
  try {
    const result = await runPollCycle(userOpenId, options);
    if (result.messagesAnalyzed > 0 || result.tasksCreated > 0 || result.queued > 0) {
      console.log(
        `[poller] Poll: ${result.chatsScanned} chats, ` +
          `${result.messagesAnalyzed} analyzed, ${result.tasksCreated} created, ${result.queued} queued`
      );
    }
    return result;
  } finally {
    if (scheduledPoll) scheduledPoll.running = false;
  }
}

async function runPollCycle(userOpenId: string, options: Partial<PollOptions>): Promise<PollResult> {
  const result = await pollMessages(userOpenId, options);
  const flags = await pollFlags(userOpenId);
  if (flags.processed > 0 || flags.errors > 0) {
    console.log(`[poller] Flags: ${flags.processed} processed, ${flags.errors} errors`);
  }
  if (config.reportChatId && config.sendPendingDigestAfterPoll && result.queued > 0) {
    await larkClient.sendMessage(config.reportChatId, formatPendingDigest()).catch((err) => {
      console.warn('[poller] Failed to send pending digest:', err);
    });
  }
  return result;
}

export function stopScheduledPolling(): void {
  if (scheduledPoll) {
    clearInterval(scheduledPoll.timer);
    scheduledPoll = null;
  }
}

export function isPollingActive(): boolean {
  return scheduledPoll !== null;
}

export function getPollingInterval(): number | null {
  return scheduledPoll?.intervalMs ?? null;
}

// ---------------------------------------------------------------------------
// Bot Event Consumer (optional, for group chats where bot is present)
// ---------------------------------------------------------------------------

let botConsumerStarted = false;

export function startBotMessageConsumer(
  userOpenId: string,
  onMessage?: (event: MessageEvent) => void | Promise<void>
): string | null {
  if (botConsumerStarted) {
    console.log('[bot] Message consumer already running');
    return null;
  }

  try {
    const { startMessageConsumer } = require('./event-consumer.js');

    const eventKey = startMessageConsumer(
      async (event: MessageEvent) => {
        // Only process messages from group chats where bot is present
        // Skip own bot messages
        console.log(`[bot] Received message in ${event.chat_id}: ${event.content.slice(0, 50)}`);

        if (onMessage) {
          await onMessage(event);
        }
      },
      (error: Error) => {
        console.error('[bot] Consumer error:', error);
      }
    );

    botConsumerStarted = true;
    return eventKey;
  } catch (err) {
    console.warn('[bot] Failed to start bot consumer:', err);
    return null;
  }
}

export function stopBotConsumer(): void {
  if (!botConsumerStarted) return;

  try {
    const { stopConsumer } = require('./event-consumer.js');
    stopConsumer('im.message.receive_v1');
    botConsumerStarted = false;
  } catch (err) {
    console.warn('[bot] Failed to stop bot consumer:', err);
  }
}
