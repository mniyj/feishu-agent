/**
 * Event consumer that spawns lark-cli event consume processes.
 * IMPORTANT: IM events only support --as bot. User events (vc, minutes) support --as user.
 * Handles stdout NDJSON parsing and process lifecycle management.
 */

import { spawn, type ChildProcess } from 'child_process';
import { config } from './config.js';
import type { MessageEvent, FlagEvent } from './types.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type MessageHandler = (event: MessageEvent) => void | Promise<void>;
export type FlagHandler = (event: FlagEvent) => void | Promise<void>;
export type ErrorHandler = (error: Error) => void;

interface ConsumerState {
  process: ChildProcess;
  eventKey: string;
  ready: boolean;
  restartCount: number;
  lastRestartAt: number;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAX_RESTARTS = 10;
const RESTART_WINDOW_MS = 60_000; // 1 minute
const INITIAL_RESTART_DELAY = 1000;
const MAX_RESTART_DELAY = 30000;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const activeConsumers = new Map<string, ConsumerState>();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function shouldRestart(state: ConsumerState): boolean {
  const now = Date.now();
  if (now - state.lastRestartAt > RESTART_WINDOW_MS) {
    state.restartCount = 0;
  }
  return state.restartCount < MAX_RESTARTS;
}

function calculateRestartDelay(state: ConsumerState): number {
  const delay = Math.min(
    INITIAL_RESTART_DELAY * Math.pow(2, state.restartCount),
    MAX_RESTART_DELAY
  );
  return delay;
}

// ---------------------------------------------------------------------------
// Message Consumer (requires bot identity)
// ---------------------------------------------------------------------------

export function startMessageConsumer(
  onMessage: MessageHandler,
  onError?: ErrorHandler
): string {
  const eventKey = 'im.message.receive_v1';

  if (activeConsumers.has(eventKey)) {
    throw new Error(`Message consumer already running`);
  }

  const state = startConsumer(eventKey, 'bot', onError, (data) => {
    const event = parseMessageEvent(data);
    if (event) {
      onMessage(event);
    }
  });

  activeConsumers.set(eventKey, state);
  return eventKey;
}

function parseMessageEvent(data: Record<string, unknown>): MessageEvent | null {
  if (!data.message_id || !data.chat_id || !data.sender_id) {
    return null;
  }

  return {
    message_id: String(data.message_id),
    chat_id: String(data.chat_id),
    sender_id: String(data.sender_id),
    create_time: String(data.create_time || Date.now()),
    content: String(data.content || ''),
    msg_type: String(data.msg_type || 'text'),
    chat_type: data.chat_type ? String(data.chat_type) : undefined,
    parent_id: data.parent_id ? String(data.parent_id) : undefined,
    thread_id: data.thread_id ? String(data.thread_id) : undefined,
  };
}

// ---------------------------------------------------------------------------
// Generic Consumer
// ---------------------------------------------------------------------------

function startConsumer(
  eventKey: string,
  identity: 'bot' | 'user',
  onError: ErrorHandler | undefined,
  onData: (data: Record<string, unknown>) => void
): ConsumerState {
  const state: ConsumerState = {
    process: null as unknown as ChildProcess,
    eventKey,
    ready: false,
    restartCount: 0,
    lastRestartAt: Date.now(),
  };

  function spawnProcess(): void {
    const args = [
      'event',
      'consume',
      eventKey,
      '--as',
      identity,
      '--jq',
      '.',
    ];

    console.log(`[event] Starting consumer for ${eventKey} (as ${identity})`);

    const child = spawn(config.larkCliPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    });

    state.process = child;

    // Keep stdin open with tail -f /dev/null to prevent EOF exit
    const keepAlive = spawn('tail', ['-f', '/dev/null'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    keepAlive.stdout.pipe(child.stdin);

    // Store ref to kill keepAlive on shutdown
    (child as any)._keepAlive = keepAlive;

    let buffer = '';

    child.stdout.on('data', (data: Buffer) => {
      buffer += data.toString('utf-8');

      // Process complete lines (NDJSON)
      const lines = buffer.split('\n');
      buffer = lines.pop() || ''; // Keep incomplete line in buffer

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;

        try {
          const parsed = JSON.parse(trimmed);
          onData(parsed);
        } catch (err) {
          // Might be a log line or other output
          if (trimmed.startsWith('{')) {
            console.warn(`[event] Failed to parse line: ${trimmed.slice(0, 200)}`);
          }
        }
      }
    });

    child.stderr.on('data', (data: Buffer) => {
      const text = data.toString('utf-8').trim();

      // Check for ready marker
      if (text.includes('[event] ready')) {
        state.ready = true;
        console.log(`[event] Consumer ready: ${eventKey}`);
        return;
      }

      // Check for exit reason
      if (text.includes('[event] exited')) {
        console.log(`[event] ${text}`);
        return;
      }

      // Other stderr output - check for known error patterns
      if (text) {
        try {
          const err = JSON.parse(text);
          if (err.error?.type === 'validation') {
            // Fatal error, don't restart
            console.error(`[event] Validation error for ${eventKey}: ${err.error.message}`);
            if (err.error?.hint) {
              console.error(`[event] Hint: ${err.error.hint}`);
            }
            // Prevent restart loop for config errors
            state.restartCount = MAX_RESTARTS + 1;
          }
        } catch {
          console.error(`[event] stderr: ${text}`);
        }
      }
    });

    child.on('error', (err) => {
      console.error(`[event] Process error for ${eventKey}:`, err);
      onError?.(err);
    });

    child.on('close', (code) => {
      console.log(`[event] Process closed for ${eventKey} (exit ${code})`);
      state.ready = false;

      // Kill keepAlive process
      const keepAliveProc = (child as any)._keepAlive as ChildProcess | undefined;
      if (keepAliveProc && !keepAliveProc.killed) {
        keepAliveProc.kill('SIGTERM');
      }

      if (shouldRestart(state)) {
        const delay = calculateRestartDelay(state);
        state.restartCount++;
        state.lastRestartAt = Date.now();
        console.log(`[event] Restarting ${eventKey} in ${delay}ms (attempt ${state.restartCount})`);
        setTimeout(spawnProcess, delay);
      } else {
        console.error(`[event] Max restarts reached for ${eventKey}, giving up`);
        onError?.(new Error(`Max restarts reached for ${eventKey}`));
      }
    });
  }

  spawnProcess();
  return state;
}

// ---------------------------------------------------------------------------
// Control
// ---------------------------------------------------------------------------

export function stopConsumer(eventKey: string): boolean {
  const state = activeConsumers.get(eventKey);
  if (!state) return false;

  // Prevent restart
  state.restartCount = MAX_RESTARTS + 1;

  if (state.process && !state.process.killed) {
    // Kill keepAlive first to close stdin
    const keepAlive = (state.process as any)._keepAlive as ChildProcess | undefined;
    if (keepAlive && !keepAlive.killed) {
      keepAlive.kill('SIGTERM');
    }
    state.process.kill('SIGTERM');
  }

  activeConsumers.delete(eventKey);
  return true;
}

export function stopAllConsumers(): void {
  for (const [eventKey, state] of activeConsumers) {
    state.restartCount = MAX_RESTARTS + 1;
    if (state.process && !state.process.killed) {
      const keepAlive = (state.process as any)._keepAlive as ChildProcess | undefined;
      if (keepAlive && !keepAlive.killed) {
        keepAlive.kill('SIGTERM');
      }
      state.process.kill('SIGTERM');
    }
  }
  activeConsumers.clear();
}

export function getConsumerStatus(): Array<{
  eventKey: string;
  ready: boolean;
  restartCount: number;
}> {
  return Array.from(activeConsumers.entries()).map(([eventKey, state]) => ({
    eventKey,
    ready: state.ready,
    restartCount: state.restartCount,
  }));
}

// ---------------------------------------------------------------------------
// Available EventKeys (for reference)
// ---------------------------------------------------------------------------

export const USER_EVENT_KEYS = [
  'minutes.minute.generated_v1',
  'vc.meeting.participant_meeting_ended_v1',
  'vc.note.generated_v1',
] as const;

export const BOT_EVENT_KEYS = [
  'im.message.receive_v1',
  'im.message.reaction.created_v1',
  'im.message.reaction.deleted_v1',
  'im.chat.member.bot.added_v1',
  'im.chat.member.bot.deleted_v1',
  'im.chat.member.user.added_v1',
  'im.chat.member.user.deleted_v1',
  'im.chat.updated_v1',
  'im.chat.disbanded_v1',
  'im.message.message_read_v1',
] as const;

// ---------------------------------------------------------------------------
// Sample Event (for testing)
// ---------------------------------------------------------------------------

export async function getSampleEvent(eventKey: string, identity: 'bot' | 'user' = 'user'): Promise<Record<string, unknown> | null> {
  return new Promise((resolve, reject) => {
    const args = [
      'event',
      'consume',
      eventKey,
      '--as',
      identity,
      '--max-events',
      '1',
      '--timeout',
      '30s',
      '--jq',
      '.',
    ];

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

    child.on('close', (code) => {
      if (code !== 0 && code !== null) {
        reject(new Error(`Event sampling failed: ${stderr || stdout}`));
        return;
      }

      const lines = stdout.trim().split('\n').filter(Boolean);
      if (lines.length === 0) {
        resolve(null); // No events within timeout
        return;
      }

      try {
        resolve(JSON.parse(lines[0]));
      } catch {
        reject(new Error(`Failed to parse event: ${lines[0].slice(0, 200)}`));
      }
    });

    child.on('error', reject);

    // Close stdin to let it exit after max-events or timeout
    child.stdin.end();
  });
}
