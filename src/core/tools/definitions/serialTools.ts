import { invoke } from '@tauri-apps/api/core';
import type { ToolDefinition } from '@/types';
import { TOOL_NAMES } from '../toolNames';

// ── Rust return types (mirrors serial.rs) ──

interface SerialPortInfo {
  name: string;
  port_type: string;
  description: string;
}

interface SerialReadResult {
  data: string;
  bytes_read: number;
}

// ── list_serial_ports ──

export const listSerialPortsTool: ToolDefinition = {
  name: TOOL_NAMES.LIST_SERIAL_PORTS,
  description:
    '枚舉系統上可用的序列埠（Serial Port）列表。當需要與硬體設備（如 Arduino、感測器、GPS 模組等）通過序列埠通訊時，先用此工具查看有哪些可用埠。',
  inputSchema: {
    type: 'object',
    properties: {},
    required: [],
  },
  execute: async () => {
    try {
      const ports = await invoke<SerialPortInfo[]>('list_serial_ports');
      if (ports.length === 0) {
        return 'No serial ports found on this system.';
      }
      const lines = ports.map(
        (p) => `- **${p.name}** (${p.port_type})${p.description.trim() ? ' — ' + p.description.trim() : ''}`,
      );
      return `Available serial ports:\n${lines.join('\n')}`;
    } catch (err) {
      return `Error listing serial ports: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
  isConcurrencySafe: true,
};

// ── serial_open ──

export const serialOpenTool: ToolDefinition = {
  name: TOOL_NAMES.SERIAL_OPEN,
  description:
    '開啟一個序列埠連線。需要指定埠名稱（如 /dev/tty.usbmodem* 或 COM3）和鮑率（baud rate，如 9600、115200）。可選參數：data_bits（5/6/7/8，預設 8）、parity（none/odd/even，預設 none）、stop_bits（1/2，預設 1）、timeout_ms（讀取超時毫秒，預設 1000）。開啟後用 serial_read 讀取資料。',
  inputSchema: {
    type: 'object',
    properties: {
      alias: { type: 'string', description: '埠的別名，後續用此名稱引用（如 "sensor"、"gps"）' },
      path: { type: 'string', description: '序列埠路徑，如 /dev/tty.usbmodem1101 或 COM3' },
      baud_rate: { type: 'number', description: '鮑率（baud rate），如 9600、115200' },
      data_bits: { type: 'number', description: '資料位元：5、6、7 或 8。預設 8' },
      parity: { type: 'string', description: '校驗位：none、odd 或 even。預設 none' },
      stop_bits: { type: 'number', description: '停止位元：1 或 2。預設 1' },
      timeout_ms: { type: 'number', description: '讀取超時（毫秒）。預設 1000' },
    },
    required: ['alias', 'path', 'baud_rate'],
  },
  execute: async (input) => {
    try {
      const result = await invoke<string>('serial_open', {
        alias: input.alias as string,
        path: input.path as string,
        baudRate: Number(input.baud_rate),
        dataBits: input.data_bits != null ? Number(input.data_bits) : null,
        parity: (input.parity as string) ?? null,
        stopBits: input.stop_bits != null ? Number(input.stop_bits) : null,
        timeoutMs: input.timeout_ms != null ? Number(input.timeout_ms) : null,
      });
      return result;
    } catch (err) {
      return `Error opening serial port: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
  isConcurrencySafe: false,
};

// ── serial_read ──

export const serialReadTool: ToolDefinition = {
  name: TOOL_NAMES.SERIAL_READ,
  description:
    '從已開啟的序列埠讀取資料。需要先用 serial_open 開啟埠並指定別名。可指定 max_bytes（預設 4096）限制讀取量。',
  inputSchema: {
    type: 'object',
    properties: {
      alias: { type: 'string', description: '序列埠別名（與 serial_open 時指定的相同）' },
      max_bytes: { type: 'number', description: '最大讀取位元組數。預設 4096' },
    },
    required: ['alias'],
  },
  execute: async (input) => {
    try {
      const result = await invoke<SerialReadResult>('serial_read', {
        alias: input.alias as string,
        maxBytes: input.max_bytes != null ? Number(input.max_bytes) : null,
      });
      if (result.bytes_read === 0) {
        return `[Serial] No data available on "${input.alias}".`;
      }
      return `[Serial ${input.alias}] ${result.bytes_read} bytes:\n${result.data}`;
    } catch (err) {
      return `Error reading serial port: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
  isConcurrencySafe: false,
};

// ── serial_write ──

export const serialWriteTool: ToolDefinition = {
  name: TOOL_NAMES.SERIAL_WRITE,
  description:
    '向已開啟的序列埠寫入資料。常用於向硬體設備發送指令（如 AT commands）。',
  inputSchema: {
    type: 'object',
    properties: {
      alias: { type: 'string', description: '序列埠別名（與 serial_open 時指定的相同）' },
      data: { type: 'string', description: '要寫入的字串資料' },
    },
    required: ['alias', 'data'],
  },
  execute: async (input) => {
    try {
      const result = await invoke<string>('serial_write', {
        alias: input.alias as string,
        data: input.data as string,
      });
      return result;
    } catch (err) {
      return `Error writing to serial port: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
  isConcurrencySafe: false,
};

// ── serial_close ──

export const serialCloseTool: ToolDefinition = {
  name: TOOL_NAMES.SERIAL_CLOSE,
  description:
    '關閉已開啟的序列埠連線。使用完畢後應關閉以釋放資源。',
  inputSchema: {
    type: 'object',
    properties: {
      alias: { type: 'string', description: '要關閉的序列埠別名' },
    },
    required: ['alias'],
  },
  execute: async (input) => {
    try {
      const result = await invoke<string>('serial_close', {
        alias: input.alias as string,
      });
      return result;
    } catch (err) {
      return `Error closing serial port: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
  isConcurrencySafe: true,
};
