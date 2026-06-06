/**
 * Shared type definitions for Feishu Personal Assistant
 */

// ---------------------------------------------------------------------------
// Lark IM Types
// ---------------------------------------------------------------------------

export interface Chat {
  chat_id: string;
  name: string;
  chat_mode: 'group' | 'p2p';
  description?: string;
  avatar?: string;
  owner_id?: string;
  tenant_key?: string;
}

export interface Message {
  message_id: string;
  chat_id: string;
  sender: {
    sender_id: {
      open_id: string;
      union_id?: string;
      user_id?: string;
    };
    sender_type: string;
    tenant_key?: string;
  };
  create_time: string;
  update_time?: string;
  content: string;
  msg_type: string;
  parent_id?: string;
  thread_id?: string;
  reactions?: Array<{
    emoji_type: string;
    user_ids: string[];
  }>;
}

export interface Flag {
  create_time: string;
  flag_key: string;
  create_uid: string;
  flag_type: number;
  item_type: number;
  update_time: string;
  message: {
    message_id: string;
    create_time: string;
    update_time?: string;
    chat_id: string;
    sender: {
      id: string;
      id_type: string;
      name: string;
      tenant_key?: string;
    };
    content: string;
    msg_type: string;
    parent_id?: string;
    thread_id?: string;
  };
}

export interface MessageEvent {
  message_id: string;
  chat_id: string;
  sender_id: string;
  create_time: string;
  content: string;
  msg_type: string;
  chat_type?: string;
  parent_id?: string;
  thread_id?: string;
}

export interface FlagEvent {
  flag_key: string;
  create_uid: string;
  flag_type: number;
  item_type: number;
  create_time: string;
  message_id: string;
  chat_id: string;
  sender_id: string;
  content: string;
}

// ---------------------------------------------------------------------------
// Lark Task Types
// ---------------------------------------------------------------------------

export interface Task {
  guid: string;
  summary: string;
  description?: string;
  due?: {
    date?: string;
    timestamp?: string;
    timezone?: string;
    is_all_day?: boolean;
  };
  start?: {
    date?: string;
    timestamp?: string;
    timezone?: string;
  };
  completed_at?: string;
  creator?: {
    id?: string;
    type?: string;
  };
  members?: Array<{
    id?: string;
    type?: string;
    role?: string;
  }>;
  followers?: Array<{
    id?: string;
    type?: string;
  }>;
  repeat_rule?: string;
  reminder?: {
    id?: string;
    relative_fire_minutes?: number;
  };
  custom_fields?: Array<{
    guid?: string;
    value?: unknown;
  }>;
  origin?: {
    href?: string;
    platform_i18n_name?: string;
  };
  url?: string;
  created_at?: string;
  updated_at?: string;
  status?: 'todo' | 'done';
}

export interface Tasklist {
  guid: string;
  name: string;
  owner?: {
    id?: string;
    type?: string;
  };
  members?: Array<{
    id?: string;
    type?: string;
    role?: string;
  }>;
  created_at?: string;
  updated_at?: string;
}

// ---------------------------------------------------------------------------
// Analysis Types
// ---------------------------------------------------------------------------

export type TodoDirection = 'inbound' | 'outbound' | 'internal';
export type Priority = 'high' | 'medium' | 'low';
export type TaskIntent = 'create' | 'update' | 'complete' | 'cancel' | 'none';

export interface ContextMessage {
  messageId: string;
  senderId: string;
  createTime: string;
  content: string;
}

export interface TodoAnalysis {
  hasTodo: boolean;
  intent: TaskIntent;
  direction: TodoDirection;
  description: string;
  dueDate: string | null;
  assignee: string | null;
  priority: Priority;
  isComplete: boolean;
  confidence: number;
  reasoning: string;
  missingFields: string[];
  suggestedDueDate: string | null;
  suggestedAssignee: string | null;
  targetTaskHint: string | null;
}

// ---------------------------------------------------------------------------
// Queue Types
// ---------------------------------------------------------------------------

export type ConfirmationStatus = 'pending' | 'confirmed' | 'dismissed';

export interface PendingConfirmation {
  id: string;
  messageId: string;
  chatId: string;
  senderId: string;
  senderName: string;
  chatName: string;
  content: string;
  direction: TodoDirection;
  description: string;
  dueDate: string | null;
  assignee: string | null;
  assigneeName: string | null;
  priority: Priority;
  missingFields: string[];
  suggestedDueDate: string | null;
  suggestedAssignee: string | null;
  confidence?: number;
  reasoning?: string;
  sourceMessageUrl?: string | null;
  createdAt: string;
  status: ConfirmationStatus;
  source: 'message' | 'flag';
}

export interface ProcessedMessage {
  messageId: string;
  contentHash: string;
  processedAt: string;
  result: 'auto_created' | 'queued' | 'no_todo' | 'error' | 'updated' | 'duplicate';
  taskGuid?: string;
}

export interface CreatedTaskRecord {
  taskGuid: string;
  summary: string;
  normalizedSummary: string;
  direction: TodoDirection;
  dueDate: string | null;
  assignee: string | null;
  priority?: Priority;
  chatId: string | null;
  sourceMessageId: string | null;
  createdAt: string;
  updatedAt: string;
  status: 'todo' | 'done' | 'cancelled';
  confidence?: number;
}

// ---------------------------------------------------------------------------
// Report Types
// ---------------------------------------------------------------------------

export interface TrackingReport {
  generatedAt: string;
  period: string;
  inboundTasks: TaskSummary[];
  outboundTasks: TaskSummary[];
  groups: ReportGroups;
}

export interface TaskSummary {
  guid: string;
  summary: string;
  status: 'todo' | 'done';
  dueDate?: string;
  assignee?: string;
  daysSinceCreated: number;
  hasRecentActivity: boolean;
  isOverdue: boolean;
  isDueToday: boolean;
  priority?: Priority;
}

export interface ReportGroups {
  dueToday: TaskSummary[];
  overdue: TaskSummary[];
  waitingOnOthers: TaskSummary[];
  needsMyAction: TaskSummary[];
  highPriority: TaskSummary[];
  newThisWeek: TaskSummary[];
  completedThisWeek: TaskSummary[];
}
