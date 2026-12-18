/**
 * Lightweight client for Antigravity's local Connect ConversationService.
 * Uses ANTIGRAVITY_LS_ADDRESS, ANTIGRAVITY_CSRF_TOKEN, and ANTIGRAVITY_PROJECT_ID
 * when available in the MCP server's environment.
 */

export function hasConversationService() {
  return Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN);
}

async function callConversationRpc(method, body) {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !csrf) {
    throw new Error('ConversationService environment variables not available');
  }

  const res = await fetch(`http://${addr}/product.v1.ConversationService/${method}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': csrf,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`ConversationService.${method} failed (${res.status}): ${text}`);
  }

  return res.json();
}

/**
 * Verify if a conversation still exists and is not archived.
 * Returns null if missing/archived or if LS env is unavailable.
 */
export async function getConversationStatus(conversationId) {
  if (!conversationId || !hasConversationService()) return null;
  try {
    const data = await callConversationRpc('GetConversation', { conversationId });
    const conv = data?.conversation || data;
    if (!conv || !conv.id) return null;
    if (conv.annotations?.archived) return null;
    return {
      id: conv.id,
      title: conv.annotations?.title || conv.state?.summary || 'Linked Conversation',
      runState: conv.state?.runState || 'RUN_STATE_IDLE',
      updateTime: conv.state?.updateTime || null,
    };
  } catch {
    return null;
  }
}

/**
 * Create a new conversation in the active project with the given prompt.
 */
export async function createTaskConversation({ title, promptText, model = 'flash' }) {
  const body = {
    title,
    model,
    tags: ['todo-next-up'],
    prompt: [{ text: promptText }],
  };
  if (process.env.ANTIGRAVITY_PROJECT_ID) {
    body.projectId = process.env.ANTIGRAVITY_PROJECT_ID;
  }

  const data = await callConversationRpc('CreateConversation', body);
  const conv = data?.conversation;
  if (!conv?.id) {
    throw new Error('CreateConversation did not return a conversation ID');
  }
  return {
    id: conv.id,
    title: conv.annotations?.title || title,
    runState: conv.state?.runState || 'RUN_STATE_RUNNING',
  };
}
