import { larkClient } from './lark-client.js';

export interface AssigneeResolution {
  input: string | null;
  memberId: string | null;
  displayName: string | null;
  status: 'none' | 'resolved' | 'ambiguous' | 'not_found' | 'error';
  candidates: Array<{ id: string; name: string; email?: string }>;
  reason?: string;
}

export async function resolveAssignee(input: string | null): Promise<AssigneeResolution> {
  const query = input?.trim();
  if (!query) {
    return { input: null, memberId: null, displayName: null, status: 'none', candidates: [] };
  }

  if (/^(ou_|on_|[a-z0-9_-]{12,})/i.test(query)) {
    return {
      input: query,
      memberId: query,
      displayName: query,
      status: 'resolved',
      candidates: [{ id: query, name: query }],
    };
  }

  try {
    const result = await larkClient.searchContacts(query);
    const candidates = (result.users || [])
      .map((user) => ({
        id: user.open_id,
        name: user.name || user.en_name || user.email || user.open_id,
        email: user.email,
      }))
      .filter((user) => Boolean(user.id));

    if (candidates.length === 0) {
      return { input: query, memberId: null, displayName: null, status: 'not_found', candidates: [] };
    }

    const exact = candidates.filter((user) => user.name === query || user.email === query);
    const matches = exact.length > 0 ? exact : candidates;
    if (matches.length === 1) {
      return {
        input: query,
        memberId: matches[0].id,
        displayName: matches[0].name,
        status: 'resolved',
        candidates,
      };
    }

    return {
      input: query,
      memberId: null,
      displayName: null,
      status: 'ambiguous',
      candidates,
      reason: `Matched ${matches.length} contacts`,
    };
  } catch (err) {
    return {
      input: query,
      memberId: null,
      displayName: null,
      status: 'error',
      candidates: [],
      reason: err instanceof Error ? err.message : 'unknown error',
    };
  }
}
