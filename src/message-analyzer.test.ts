import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAnalysisResult } from './message-analyzer.js';

test('parseAnalysisResult preserves conservative fields', () => {
  const parsed = parseAnalysisResult(JSON.stringify({
    has_todo: true,
    intent: 'create',
    direction: 'outbound',
    description: '让张三周五前提交报告',
    due_date: null,
    assignee: '张三',
    priority: 'high',
    is_complete: false,
    confidence: 0.63,
    reasoning: 'clear assignment but missing exact date',
    missing_fields: ['due_date'],
    suggested_due_date: '2026-06-12',
    suggested_assignee: '张三',
    target_task_hint: null,
  }));

  assert.equal(parsed.has_todo, true);
  assert.equal(parsed.intent, 'create');
  assert.equal(parsed.direction, 'outbound');
  assert.equal(parsed.priority, 'high');
  assert.deepEqual(parsed.missing_fields, ['due_date']);
  assert.equal(parsed.suggested_due_date, '2026-06-12');
  assert.equal(parsed.suggested_assignee, '张三');
});

test('parseAnalysisResult falls back to no todo on invalid JSON', () => {
  const parsed = parseAnalysisResult('not json');
  assert.equal(parsed.has_todo, false);
  assert.equal(parsed.intent, 'none');
  assert.equal(parsed.confidence, 0);
});
