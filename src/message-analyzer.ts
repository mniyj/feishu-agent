/**
 * LLM-based message analysis for todo intent detection.
 * Uses OpenAI-compatible API (DeepSeek) to analyze message semantics.
 */

import OpenAI from 'openai';
import { config } from './config.js';
import type { ContextMessage, MessageEvent, Priority, TaskIntent, TodoAnalysis, TodoDirection } from './types.js';

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

const client = new OpenAI({
  apiKey: config.llmApiKey,
  baseURL: config.llmBaseUrl,
});

// ---------------------------------------------------------------------------
// Keyword Pre-filter
// ---------------------------------------------------------------------------

export interface FilterContext {
  isP2P?: boolean;
  messageLength?: number;
}

/**
 * Quick keyword check before sending to LLM.
 * Reduces API costs by filtering out obviously non-todo messages.
 *
 * Bypass rules (higher recall):
 * - P2P messages: private chats are more likely to contain action items
 * - Short messages (<30 chars): brief messages are more likely to be directives/reminders
 */
export function shouldAnalyze(content: string, context?: FilterContext): boolean {
  if (!config.enableKeywordFilter) return true;

  // Bypass: P2P messages are more targeted, skip keyword filter
  if (config.bypassFilterForP2P && context?.isP2P) {
    return true;
  }

  // Bypass: short messages are more likely to be directives/reminders
  if (config.bypassFilterForShortMessages &&
      context?.messageLength !== undefined &&
      context.messageLength <= config.shortMessageThreshold) {
    return true;
  }

  const lower = content.toLowerCase();
  return config.keywordFilter.some((keyword) =>
    lower.includes(keyword.toLowerCase())
  );
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

export interface AnalysisResult {
  has_todo: boolean;
  intent: 'create' | 'update' | 'complete' | 'cancel' | 'none';
  direction: 'inbound' | 'outbound' | 'internal';
  description: string;
  due_date: string | null;
  assignee: string | null;
  priority: 'high' | 'medium' | 'low';
  is_complete: boolean;
  confidence: number;
  reasoning: string;
  missing_fields: string[];
  suggested_due_date: string | null;
  suggested_assignee: string | null;
  target_task_hint: string | null;
}

export async function analyzeMessage(
  message: MessageEvent,
  userOpenId: string,
  context: ContextMessage[] = []
): Promise<TodoAnalysis> {
  const systemPrompt = `You are a personal assistant that analyzes Feishu (Lark) messages to detect todo items (action items).

Analyze the message and determine:
1. Does it contain a todo item that needs action?
2. Is this a new task, or an update/complete/cancel signal for an earlier task?
3. What is the direction relative to the current user?
   - "inbound": Someone else is asking/telling the user to do something. The user is the recipient of the request.
   - "outbound": The user is asking/telling someone else to do something. The user is delegating/assigning.
   - "internal": A self-reminder or note the user made for themselves.
4. Extract a concise description of the todo
5. Extract any due date mentioned (in YYYY-MM-DD format if possible)
6. Extract the responsible person if mentioned
7. Assess priority (high/medium/low)
8. Determine if the todo is already complete
9. Assess confidence (0-1)
10. Identify any missing critical information

Current user's open_id: ${userOpenId}
Current date: ${new Date().toISOString().split('T')[0]}

Respond ONLY with a JSON object in this exact format:
{
  "has_todo": boolean,
  "intent": "create" | "update" | "complete" | "cancel" | "none",
  "direction": "inbound" | "outbound" | "internal",
  "description": "string",
  "due_date": "YYYY-MM-DD" | null,
  "assignee": "name or null",
  "priority": "high" | "medium" | "low",
  "is_complete": boolean,
  "confidence": 0.0-1.0,
  "reasoning": "brief explanation",
  "missing_fields": ["due_date", "assignee", etc],
  "suggested_due_date": "YYYY-MM-DD" | null,
  "suggested_assignee": "name or null",
  "target_task_hint": "task summary or message reference for update/complete/cancel, otherwise null"
}

Rules:
- "inbound" = someone asks/tells/requests the user to do something
- "outbound" = user asks/tells/requests someone else to do something
- "internal" = self-reminder, note, idea the user recorded
- If a specific date is mentioned (e.g., "明天", "下周三", "6月10号"), extract it
- If the message says "已完成" / "done" / "finished", set is_complete to true
- If the message means an existing task is done, set intent to "complete"
- If the message means an existing task should not be done, set intent to "cancel"
- If the message changes due date, assignee, or scope of an existing task, set intent to "update"
- Use context messages only to resolve pronouns and missing context; do not invent tasks
- Only set has_todo to true if there's an actual action item, not just general chat
- confidence should reflect how clear the todo is from the message`;

  const contextText = context.length > 0
    ? context
        .map((item) => `- [${item.createTime}] ${item.senderId}: ${item.content}`)
        .join('\n')
    : '(none)';

  const userPrompt = `Analyze this message:

Nearby context:
${contextText}

Message content: "${message.content}"
Sender ID: ${message.sender_id}
Chat ID: ${message.chat_id}
Time: ${message.create_time}
Message Type: ${message.msg_type}

Is this a todo for the user?`;

  const response = await client.chat.completions.create({
    model: config.llmModel,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    response_format: { type: 'json_object' },
    max_tokens: 2048,
    temperature: 0.3,
  });

  const text = response.choices[0]?.message?.content || '';
  const result = parseAnalysisResult(text);

  return {
    hasTodo: result.has_todo,
    intent: result.intent,
    direction: result.direction,
    description: result.description,
    dueDate: result.due_date,
    assignee: result.assignee,
    priority: result.priority,
    isComplete: result.is_complete,
    confidence: result.confidence,
    reasoning: result.reasoning,
    missingFields: result.missing_fields,
    suggestedDueDate: result.suggested_due_date,
    suggestedAssignee: result.suggested_assignee,
    targetTaskHint: result.target_task_hint,
  };
}

export function parseAnalysisResult(text: string): AnalysisResult {
  try {
    const parsed = JSON.parse(text) as AnalysisResult;

    // Validate required fields
    if (typeof parsed.has_todo !== 'boolean') {
      throw new Error('Missing or invalid has_todo field');
    }

    return {
      has_todo: parsed.has_todo,
      intent: normalizeIntent(parsed.intent),
      direction: normalizeDirection(parsed.direction),
      description: parsed.description || '',
      due_date: parsed.due_date || null,
      assignee: parsed.assignee || null,
      priority: normalizePriority(parsed.priority),
      is_complete: parsed.is_complete || false,
      confidence: Math.max(0, Math.min(1, parsed.confidence || 0.5)),
      reasoning: parsed.reasoning || '',
      missing_fields: parsed.missing_fields || [],
      suggested_due_date: parsed.suggested_due_date || null,
      suggested_assignee: parsed.suggested_assignee || null,
      target_task_hint: parsed.target_task_hint || null,
    };
  } catch (err) {
    // Fallback: assume no todo if parsing fails
    console.warn('Failed to parse LLM response:', err);
    console.warn('Raw response:', text.slice(0, 500));

    return {
      has_todo: false,
      intent: 'none',
      direction: 'internal',
      description: '',
      due_date: null,
      assignee: null,
      priority: 'medium',
      is_complete: false,
      confidence: 0,
      reasoning: `Parse error: ${err instanceof Error ? err.message : 'unknown'}`,
      missing_fields: [],
      suggested_due_date: null,
      suggested_assignee: null,
      target_task_hint: null,
    };
  }
}

function normalizeIntent(value: string | undefined): TaskIntent {
  return value === 'create' || value === 'update' || value === 'complete' || value === 'cancel' || value === 'none'
    ? value
    : 'create';
}

function normalizeDirection(value: string | undefined): TodoDirection {
  return value === 'inbound' || value === 'outbound' || value === 'internal' ? value : 'internal';
}

function normalizePriority(value: string | undefined): Priority {
  return value === 'high' || value === 'medium' || value === 'low' ? value : 'medium';
}

// ---------------------------------------------------------------------------
// Batch Analysis (for retroactive scanning)
// ---------------------------------------------------------------------------

export async function analyzeMessagesBatch(
  messages: MessageEvent[],
  userOpenId: string
): Promise<Map<string, TodoAnalysis>> {
  const results = new Map<string, TodoAnalysis>();

  for (const message of messages) {
    if (!shouldAnalyze(message.content)) {
      results.set(message.message_id, {
        hasTodo: false,
        intent: 'none',
        direction: 'internal',
        description: '',
        dueDate: null,
        assignee: null,
        priority: 'medium',
        isComplete: false,
        confidence: 0,
        reasoning: 'Keyword filter excluded',
        missingFields: [],
        suggestedDueDate: null,
        suggestedAssignee: null,
        targetTaskHint: null,
      });
      continue;
    }

    try {
      const analysis = await analyzeMessage(message, userOpenId);
      results.set(message.message_id, analysis);
    } catch (err) {
      console.error(`Analysis failed for message ${message.message_id}:`, err);
      results.set(message.message_id, {
        hasTodo: false,
        intent: 'none',
        direction: 'internal',
        description: '',
        dueDate: null,
        assignee: null,
        priority: 'medium',
        isComplete: false,
        confidence: 0,
        reasoning: `Error: ${err instanceof Error ? err.message : 'unknown'}`,
        missingFields: [],
        suggestedDueDate: null,
        suggestedAssignee: null,
        targetTaskHint: null,
      });
    }

    // Small delay to avoid rate limiting
    await new Promise((r) => setTimeout(r, 100));
  }

  return results;
}
