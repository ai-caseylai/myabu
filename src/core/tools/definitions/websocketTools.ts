import { invoke } from '@tauri-apps/api/core';
import type { ToolDefinition } from '@/types';
import { TOOL_NAMES } from '../toolNames';

// ── ws_connect ──

export const wsConnectTool: ToolDefinition = {
  name: TOOL_NAMES.WS_CONNECT,
  description:
    '連接到一個 WebSocket 伺服器。指定 URL（ws:// 或 wss://）和別名，連接成功後伺服器推送的訊息會自動顯示在對話中。',
  inputSchema: {
    type: 'object',
    properties: {
      alias: { type: 'string', description: '連線別名，後續用此名稱引用（如 "tradingview"、"chat"）' },
      url: { type: 'string', description: 'WebSocket URL，如 ws://127.0.0.1:8080/ws 或 wss://example.com/socket' },
    },
    required: ['alias', 'url'],
  },
  execute: async (input) => {
    try {
      const result = await invoke<string>('ws_connect', {
        alias: input.alias as string,
        url: input.url as string,
      });
      return result;
    } catch (err) {
      return `Error connecting WebSocket: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
  isConcurrencySafe: false,
};

// ── ws_send ──

export const wsSendTool: ToolDefinition = {
  name: TOOL_NAMES.WS_SEND,
  description:
    '透過已開啟的 WebSocket 連線發送文字訊息。需要先用 ws_connect 建立連線。',
  inputSchema: {
    type: 'object',
    properties: {
      alias: { type: 'string', description: '連線別名（與 ws_connect 時指定的相同）' },
      data: { type: 'string', description: '要發送的文字訊息' },
    },
    required: ['alias', 'data'],
  },
  execute: async (input) => {
    try {
      const result = await invoke<string>('ws_send', {
        alias: input.alias as string,
        data: input.data as string,
      });
      return result;
    } catch (err) {
      return `Error sending via WebSocket: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
  isConcurrencySafe: false,
};

// ── ws_server_start ──

export const wsServerStartTool: ToolDefinition = {
  name: TOOL_NAMES.WS_SERVER_START,
  description:
    '在 Abu 內啟動一個 WebSocket 伺服器，監聽指定埠口。外部客戶端可以連線進來，發送訊息給 Abu 的 Agent 處理並自動回覆。啟動後會顯示 ws://127.0.0.1:{port} 位址。',
  inputSchema: {
    type: 'object',
    properties: {
      port: { type: 'number', description: '監聽埠口，如 18081' },
    },
    required: ['port'],
  },
  execute: async (input) => {
    try {
      const result = await invoke<string>('ws_server_start', {
        port: Number(input.port),
      });
      return result;
    } catch (err) {
      return `Error starting WebSocket server: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
  isConcurrencySafe: false,
};

// ── ws_server_stop ──

export const wsServerStopTool: ToolDefinition = {
  name: TOOL_NAMES.WS_SERVER_STOP,
  description:
    '停止 Abu 內建的 WebSocket 伺服器，中斷所有已連線的客戶端。',
  inputSchema: {
    type: 'object',
    properties: {},
    required: [],
  },
  execute: async () => {
    try {
      const result = await invoke<string>('ws_server_stop');
      return result;
    } catch (err) {
      return `Error stopping WebSocket server: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
  isConcurrencySafe: false,
};

// ── ws_server_send ──

export const wsServerSendTool: ToolDefinition = {
  name: TOOL_NAMES.WS_SERVER_SEND,
  description:
    '向連接到 Abu WebSocket 伺服器的特定客戶端發送訊息。alias 是客戶端連線時自動分配的名稱（如 client-1、client-2）。',
  inputSchema: {
    type: 'object',
    properties: {
      alias: { type: 'string', description: '客戶端別名（如 client-1）' },
      data: { type: 'string', description: '要發送的文字訊息' },
    },
    required: ['alias', 'data'],
  },
  execute: async (input) => {
    try {
      const result = await invoke<string>('ws_server_send', {
        alias: input.alias as string,
        data: input.data as string,
      });
      return result;
    } catch (err) {
      return `Error sending to client: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
  isConcurrencySafe: false,
};

// ── ws_disconnect ──

export const wsDisconnectTool: ToolDefinition = {
  name: TOOL_NAMES.WS_DISCONNECT,
  description:
    '中斷 WebSocket 連線。使用完畢後應關閉以釋放資源。',
  inputSchema: {
    type: 'object',
    properties: {
      alias: { type: 'string', description: '要中斷的連線別名' },
    },
    required: ['alias'],
  },
  execute: async (input) => {
    try {
      const result = await invoke<string>('ws_disconnect', {
        alias: input.alias as string,
      });
      return result;
    } catch (err) {
      return `Error disconnecting WebSocket: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
  isConcurrencySafe: true,
};
