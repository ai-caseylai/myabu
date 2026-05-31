/**
 * WebSocket auto-reply — monitors ws-message Tauri events and automatically
 * runs the Agent to respond to incoming WebSocket messages.
 *
 * Flow:
 *   ws-message event → create conversation → runAgentLoop → ws_send reply
 */

import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { useChatStore } from '@/stores/chatStore';
import { runAgentLoop } from '@/core/agent/agentLoop';

let unlisten: UnlistenFn | null = null;

interface WsMessagePayload {
  alias: string;
  data: string;
}

export async function startWsAutoReply(): Promise<void> {
  if (unlisten) return;

  console.log('[WsAutoReply] Starting...');

  unlisten = await listen<WsMessagePayload>('ws-message', async (event) => {
    console.log('[WsAutoReply] EVENT received:', event.payload.alias, event.payload.data.slice(0, 50));
    const { alias, data } = event.payload;

    // Skip system messages (close, error signals)
    if (data.startsWith('[connection closed') || data.startsWith('[error]') || data.startsWith('[binary')) {
      return;
    }

    // Skip empty messages
    if (!data.trim()) return;

    console.log(`[WsAutoReply] Received on "${alias}": ${data.slice(0, 100)}`);

    try {
      // Create a hidden conversation (same pattern as scheduler / trigger engine)
      const chatStore = useChatStore.getState();
      const convId = chatStore.createConversation(null, { skipActivate: true });
      chatStore.renameConversation(convId, `WS:${alias}: ${data.slice(0, 40)}`);

      // Run the agent loop
      const result = await runAgentLoop(convId, data);

      // Get the latest conversation state (after agent loop added messages)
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
            // Handle content blocks: concat text blocks
            const parts = msg.content
              .filter((b: { type: string; text?: string }) => b.type === 'text')
              .map((b: { type: string; text?: string }) => b.text || '')
              .join('\n');
            if (parts) replyText = parts;
          }
          break;
        }
      }

      // Send the reply back via WebSocket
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
  console.log('[WsAutoReply] Stopped');
}
