/**
 * WebSocket auto-reply — monitors ws-message Tauri events and automatically
 * runs the Agent to respond to incoming WebSocket messages.
 *
 * Flow:
 *   ws-message event → get or create conversation for this alias → runAgentLoop → ws_send reply
 *
 * Each WebSocket client alias gets ONE persistent conversation (session).
 * Subsequent messages from the same alias continue in the same conversation.
 */

import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { useChatStore } from '@/stores/chatStore';
import { runAgentLoop } from '@/core/agent/agentLoop';

let unlisten: UnlistenFn | null = null;

/** Map client alias → conversationId for persistent sessions */
const sessions = new Map<string, string>();

interface WsMessagePayload {
  alias: string;
  data: string;
}

export async function startWsAutoReply(): Promise<void> {
  if (unlisten) return;

  console.log('[WsAutoReply] Starting...');

  unlisten = await listen<WsMessagePayload>('ws-message', async (event) => {
    const { alias, data } = event.payload;

    // Handle client disconnect — remove session
    if (data.startsWith('[connection closed')) {
      sessions.delete(alias);
      console.log(`[WsAutoReply] Session closed for "${alias}"`);
      return;
    }

    // Skip error / binary signals
    if (data.startsWith('[error]') || data.startsWith('[binary')) {
      return;
    }

    if (!data.trim()) return;

    console.log(`[WsAutoReply] Received on "${alias}": ${data.slice(0, 100)}`);

    try {
      const chatStore = useChatStore.getState();

      // Get or create conversation for this alias
      let convId = sessions.get(alias);
      if (!convId) {
        convId = chatStore.createConversation(null, { skipActivate: true });
        chatStore.renameConversation(convId, `WS:${alias}`);
        sessions.set(alias, convId);
        console.log(`[WsAutoReply] New session "${alias}" → ${convId}`);
      }

      // Run the agent loop with conversation history
      const result = await runAgentLoop(convId, data);

      // Get the latest conversation state
      const latestState = useChatStore.getState();
      const conv = latestState.conversations[convId];
      const messages = conv?.messages ?? [];
      let replyText = result.error ? `Error: ${result.error}` : '(no response)';

      // Find the last assistant text message
      for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (msg.role === 'assistant' && msg.content) {
          if (typeof msg.content === 'string') {
            replyText = msg.content;
          } else if (Array.isArray(msg.content)) {
            const parts = msg.content
              .filter((b: { type: string; text?: string }) => b.type === 'text')
              .map((b: { type: string; text?: string }) => b.text || '')
              .join('\n');
            if (parts) replyText = parts;
          }
          break;
        }
      }

      await invoke('ws_send', { alias, data: replyText });
      console.log(`[WsAutoReply] Replied to "${alias}" with ${replyText.length} chars`);
    } catch (err) {
      console.error(`[WsAutoReply] Error processing "${alias}":`, err);
    }
  });

  console.log('[WsAutoReply] Started');
}

export function stopWsAutoReply(): void {
  unlisten?.();
  unlisten = null;
  sessions.clear();
  console.log('[WsAutoReply] Stopped');
}
