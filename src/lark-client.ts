/**
 * Type-safe Promise-based wrapper for lark-cli subprocess calls.
 * All commands run with --as user identity by default.
 */

import { spawn } from 'child_process';
import { config } from './config.js';
import type {
  Chat,
  Flag,
  Message,
  MessageEvent,
  Task,
  Tasklist,
} from './types.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface LarkResponse<T> {
  ok: boolean;
  identity?: string;
  data?: T;
  error?: {
    type: string;
    message: string;
    hint?: string;
    detail?: unknown;
  };
}

function runCommand(
  args: string[],
  options?: { stdin?: string; timeout?: number }
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(config.larkCliPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (data: Buffer) => {
      stdout += data.toString('utf-8');
    });

    child.stderr.on('data', (data: Buffer) => {
      stderr += data.toString('utf-8');
    });

    const timer = options?.timeout
      ? setTimeout(() => {
          child.kill('SIGTERM');
          reject(new Error(`Command timed out after ${options.timeout}ms`));
        }, options.timeout)
      : null;

    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code ?? 0 });
    });

    if (options?.stdin) {
      child.stdin.write(options.stdin);
      child.stdin.end();
    } else {
      child.stdin.end();
    }
  });
}

async function callLark<T>(args: string[]): Promise<T> {
  const { stdout, stderr, exitCode } = await runCommand(args, { timeout: 60000 });

  if (exitCode !== 0 && exitCode !== 10) {
    let errorMsg = stderr || stdout;
    try {
      const parsed = JSON.parse(stderr || stdout);
      if (parsed.error) {
        errorMsg = `[${parsed.error.type}] ${parsed.error.message}`;
        if (parsed.error.hint) errorMsg += ` (hint: ${parsed.error.hint})`;
      }
    } catch {
      // not JSON
    }
    throw new Error(`lark-cli failed (exit ${exitCode}): ${errorMsg}`);
  }

  // Handle exit code 10 (confirmation required for high-risk operations)
  if (exitCode === 10) {
    const parsed = JSON.parse(stderr || stdout);
    throw new Error(
      `Confirmation required for ${parsed.error?.risk?.action}: ${parsed.error?.message}`
    );
  }

  let response: LarkResponse<T>;
  try {
    response = JSON.parse(stdout);
  } catch {
    throw new Error(`Failed to parse lark-cli response: ${stdout.slice(0, 200)}`);
  }

  if (!response.ok) {
    const err = response.error;
    throw new Error(
      err ? `[${err.type}] ${err.message}` : 'lark-cli returned ok: false'
    );
  }

  return response.data as T;
}

// ---------------------------------------------------------------------------
// Lark Client
// ---------------------------------------------------------------------------

export class LarkClient {
  // -------------------------------------------------------------------------
  // Auth / User
  // -------------------------------------------------------------------------

  async getAuthStatus(): Promise<{
    identity: string;
    user?: {
      openId: string;
      userName: string;
      scope: string;
      expiresAt: string;
    };
  }> {
    const args = ['auth', 'status'];
    const { stdout } = await runCommand(args, { timeout: 15000 });
    const parsed = JSON.parse(stdout) as {
      identity: string;
      identities?: {
        user?: {
          openId: string;
          userName: string;
          scope: string;
          expiresAt: string;
        };
      };
    };
    return {
      identity: parsed.identity,
      user: parsed.identities?.user,
    };
  }

  // -------------------------------------------------------------------------
  // IM - Chats
  // -------------------------------------------------------------------------

  async listChats(options?: {
    types?: string[];
    pageSize?: number;
    excludeMuted?: boolean;
  }): Promise<{ chats: Chat[]; page_token?: string; has_more?: boolean }> {
    const args = ['im', '+chat-list', '--as', 'user', '--json'];
    if (options?.types) {
      args.push('--types', options.types.join(','));
    }
    if (options?.pageSize) {
      args.push('--page-size', String(options.pageSize));
    }
    if (options?.excludeMuted) {
      args.push('--exclude-muted');
    }
    return callLark(args);
  }

  async searchChats(query: string): Promise<{ chats: Chat[] }> {
    const args = ['im', '+chat-search', '--as', 'user', '--json', '--query', query];
    return callLark(args);
  }

  // -------------------------------------------------------------------------
  // IM - Messages
  // -------------------------------------------------------------------------

  async listMessages(
    chatId: string,
    options?: {
      pageSize?: number;
      startTime?: string;
      endTime?: string;
    }
  ): Promise<{ items: Message[]; page_token?: string; has_more?: boolean }> {
    const args = [
      'im',
      '+chat-messages-list',
      '--as',
      'user',
      '--json',
      '--chat-id',
      chatId,
    ];
    if (options?.pageSize) {
      args.push('--page-size', String(options.pageSize));
    }
    if (options?.startTime) {
      args.push('--start', options.startTime);
    }
    if (options?.endTime) {
      args.push('--end', options.endTime);
    }
    return callLark(args);
  }

  async searchMessages(
    query: string,
    options?: {
      chatId?: string;
      senderId?: string;
      startTime?: string;
      endTime?: string;
      pageLimit?: number;
    }
  ): Promise<{ items: Message[] }> {
    const args = ['im', '+messages-search', '--as', 'user', '--json', '--query', query];
    if (options?.chatId) {
      args.push('--chat-id', options.chatId);
    }
    if (options?.senderId) {
      args.push('--sender-id', options.senderId);
    }
    if (options?.startTime) {
      args.push('--start', options.startTime);
    }
    if (options?.endTime) {
      args.push('--end', options.endTime);
    }
    if (options?.pageLimit) {
      args.push('--page-limit', String(options.pageLimit));
    }
    return callLark(args);
  }

  async getMessages(messageIds: string[]): Promise<{ items: Message[] }> {
    const args = [
      'im',
      '+messages-mget',
      '--as',
      'user',
      '--json',
      ...messageIds.flatMap((id) => ['--message-id', id]),
    ];
    return callLark(args);
  }

  async sendMessage(
    chatId: string,
    content: string,
    options?: { msgType?: string }
  ): Promise<{ message_id: string }> {
    const args = [
      'im',
      '+messages-send',
      '--as',
      'user',
      '--json',
      '--chat-id',
      chatId,
      '--content',
      content,
    ];
    if (options?.msgType) {
      args.push('--msg-type', options.msgType);
    }
    return callLark(args);
  }

  async replyMessage(
    messageId: string,
    content: string,
    options?: { msgType?: string; replyInThread?: boolean }
  ): Promise<{ message_id: string }> {
    const args = [
      'im',
      '+messages-reply',
      '--as',
      'user',
      '--json',
      '--message-id',
      messageId,
      '--content',
      content,
    ];
    if (options?.msgType) {
      args.push('--msg-type', options.msgType);
    }
    if (options?.replyInThread) {
      args.push('--reply-in-thread');
    }
    return callLark(args);
  }

  // -------------------------------------------------------------------------
  // IM - Flags
  // -------------------------------------------------------------------------

  async listFlags(options?: {
    pageSize?: number;
    pageAll?: boolean;
  }): Promise<{ items: Flag[]; page_token?: string; has_more?: boolean }> {
    const args = ['im', '+flag-list', '--as', 'user', '--json'];
    if (options?.pageSize) {
      args.push('--page-size', String(options.pageSize));
    }
    if (options?.pageAll) {
      args.push('--page-all');
    }
    return callLark(args);
  }

  async createFlag(messageId: string): Promise<void> {
    const args = [
      'im',
      '+flag-create',
      '--as',
      'user',
      '--json',
      '--message-id',
      messageId,
    ];
    await callLark(args);
  }

  // -------------------------------------------------------------------------
  // Task - Tasks
  // -------------------------------------------------------------------------

  async createTask(data: {
    summary: string;
    description?: string;
    due?: { date?: string; timestamp?: string; timezone?: string };
    start?: { date?: string; timestamp?: string; timezone?: string };
    tasklistGuid?: string;
    origin?: { href?: string; platform_i18n_name?: string };
  }): Promise<Task> {
    const args = ['task', '+create', '--as', 'user', '--json'];

    args.push('--summary', data.summary);

    if (data.description) {
      args.push('--description', data.description);
    }
    if (data.due?.date) {
      args.push('--due-date', data.due.date);
    }
    if (data.due?.timestamp) {
      args.push('--due-timestamp', data.due.timestamp);
    }
    if (data.start?.date) {
      args.push('--start-date', data.start.date);
    }
    if (data.tasklistGuid) {
      args.push('--tasklist-guid', data.tasklistGuid);
    }
    if (data.origin?.href) {
      args.push('--origin-href', data.origin.href);
    }

    return callLark(args);
  }

  async getMyTasks(options?: {
    completed?: boolean;
    pageSize?: number;
  }): Promise<{ items: Task[]; page_token?: string; has_more?: boolean }> {
    const args = ['task', '+get-my-tasks', '--as', 'user', '--json'];
    if (options?.completed !== undefined) {
      args.push(`--complete=${options.completed}`);
    }
    if (options?.pageSize) {
      args.push('--page-size', String(options.pageSize));
    }
    return callLark(args);
  }

  async getRelatedTasks(options?: {
    completed?: boolean;
    pageSize?: number;
  }): Promise<{ items: Task[]; page_token?: string; has_more?: boolean }> {
    const args = ['task', '+get-related-tasks', '--as', 'user', '--json'];
    if (options?.completed !== undefined) {
      args.push(`--include-complete=${options.completed}`);
    }
    if (options?.pageSize) {
      args.push('--page-size', String(options.pageSize));
    }
    return callLark(args);
  }

  async searchTasks(query: string): Promise<{ items: Task[] }> {
    const args = ['task', '+search', '--as', 'user', '--json', '--query', query];
    return callLark(args);
  }

  async assignTask(taskGuid: string, members: string[]): Promise<void> {
    const args = [
      'task',
      '+assign',
      '--as',
      'user',
      '--json',
      '--guid',
      taskGuid,
      ...members.flatMap((m) => ['--member-id', m]),
    ];
    await callLark(args);
  }

  async completeTask(taskGuid: string): Promise<void> {
    const args = ['task', '+complete', '--as', 'user', '--json', '--guid', taskGuid];
    await callLark(args);
  }

  async reopenTask(taskGuid: string): Promise<void> {
    const args = ['task', '+reopen', '--as', 'user', '--json', '--guid', taskGuid];
    await callLark(args);
  }

  // -------------------------------------------------------------------------
  // Task - Tasklists
  // -------------------------------------------------------------------------

  async createTasklist(name: string): Promise<Tasklist> {
    const args = [
      'task',
      '+tasklist-create',
      '--as',
      'user',
      '--json',
      '--name',
      name,
    ];
    return callLark(args);
  }

  async searchTasklists(query: string): Promise<{ items: Tasklist[] }> {
    const args = [
      'task',
      '+tasklist-search',
      '--as',
      'user',
      '--json',
      '--query',
      query,
    ];
    return callLark(args);
  }

  async addTaskToTasklist(taskGuid: string, tasklistGuid: string): Promise<void> {
    const args = [
      'task',
      '+tasklist-task-add',
      '--as',
      'user',
      '--json',
      '--tasklist-guid',
      tasklistGuid,
      '--task-guid',
      taskGuid,
    ];
    await callLark(args);
  }

  // -------------------------------------------------------------------------
  // Contact
  // -------------------------------------------------------------------------

  async searchContacts(query: string): Promise<{
    users?: Array<{
      open_id: string;
      name: string;
      en_name?: string;
      email?: string;
    }>;
  }> {
    // Use schema approach for contact search since there's no shortcut
    const args = [
      'schema',
      'contact.users.search',
      '--format',
      'json',
    ];
    // This is schema inspection, not actual call
    const { stdout } = await runCommand(args, { timeout: 15000 });
    const schema = JSON.parse(stdout);

    // Now call the actual API
    const callArgs = [
      'contact',
      'users',
      'search',
      '--as',
      'user',
      '--json',
      '--params',
      JSON.stringify({ query }),
    ];
    return callLark(callArgs);
  }
}

// ---------------------------------------------------------------------------
// Singleton
// ---------------------------------------------------------------------------

export const larkClient = new LarkClient();
