import { useState, useCallback, useEffect } from 'react';
import {
  ChevronDown,
  Radio,
  Send,
  PlugZap,
  Server,
  X,
  AlertCircle,
  Users,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

interface WsMessagePayload {
  alias: string;
  data: string;
}

interface WsServerEventPayload {
  event: string;
  alias: string;
}

type WsMode = 'client' | 'server';

/**
 * WebSocketPanel — client + server mode.
 */
export default function WebSocketPanel() {
  const [expanded, setExpanded] = useState(true);
  const [mode, setMode] = useState<WsMode>('client');

  // Client state
  const [alias, setAlias] = useState('mybot');
  const [url, setUrl] = useState('ws://127.0.0.1:8080/ws');
  const [isOpen, setIsOpen] = useState(false);

  // Server state
  const [serverPort, setServerPort] = useState(18081);
  const [serverRunning, setServerRunning] = useState(false);
  const [clients, setClients] = useState<string[]>([]);

  // Detect if server is already running (auto-started by Rust)
  useEffect(() => {
    const ws = new WebSocket('ws://127.0.0.1:18081');
    ws.onopen = () => {
      setServerRunning(true);
      ws.close();
    };
    ws.onerror = () => { /* not running */ };
    return () => { ws.close(); };
  }, []);

  // Shared
  const [message, setMessage] = useState('');
  const [log, setLog] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const activeAlias = mode === 'client' ? alias : (clients[0] ?? '');

  // Listen for incoming messages
  useEffect(() => {
    let unlisten: UnlistenFn | null = null;
    listen<WsMessagePayload>('ws-message', (event) => {
      setLog((prev) => prev + `↓ [${event.payload.alias}] ${event.payload.data}\n`);
    }).then((fn) => { unlisten = fn; });
    return () => { unlisten?.(); };
  }, []);

  // Listen for server events (client connect/disconnect)
  useEffect(() => {
    let unlisten: UnlistenFn | null = null;
    listen<WsServerEventPayload>('ws-server-event', (event) => {
      const { event: ev, alias: clientAlias } = event.payload;
      setLog((prev) => prev + `[${new Date().toLocaleTimeString()}] ${clientAlias} ${ev}\n`);
      if (ev === 'connected') {
        setClients((prev) => [...prev, clientAlias]);
      } else {
        setClients((prev) => prev.filter((c) => c !== clientAlias));
      }
    }).then((fn) => { unlisten = fn; });
    return () => { unlisten?.(); };
  }, []);

  // ── Client actions ──

  const handleConnect = useCallback(async () => {
    if (!url.trim()) return;
    setLoading(true);
    setError('');
    try {
      const result = await invoke<string>('ws_connect', { alias, url: url.trim() });
      setIsOpen(true);
      setLog((prev) => prev + `[${new Date().toLocaleTimeString()}] ${result}\n`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [alias, url]);

  // ── Server actions ──

  const handleServerStart = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await invoke<string>('ws_server_start', { port: serverPort });
      setServerRunning(true);
      setLog((prev) => prev + `[${new Date().toLocaleTimeString()}] ${result}\n`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [serverPort]);

  const handleServerStop = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await invoke<string>('ws_server_stop');
      setServerRunning(false);
      setClients([]);
      setLog((prev) => prev + `[${new Date().toLocaleTimeString()}] ${result}\n`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  // ── Shared actions ──

  const handleSend = useCallback(async () => {
    if (!message.trim() || !activeAlias) return;
    setLoading(true);
    setError('');
    try {
      if (mode === 'client') {
        await invoke<string>('ws_send', { alias: activeAlias, data: message });
      } else {
        await invoke<string>('ws_server_send', { alias: activeAlias, data: message });
      }
      setLog((prev) => prev + `↑ [${activeAlias}] ${message}\n`);
      setMessage('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [mode, activeAlias, message]);

  const handleDisconnect = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await invoke<string>('ws_disconnect', { alias: activeAlias });
      setIsOpen(false);
      setLog((prev) => prev + `[${new Date().toLocaleTimeString()}] ${result}\n`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [activeAlias]);

  useEffect(() => {
    return () => {
      if (isOpen) invoke('ws_disconnect', { alias }).catch(() => {});
      if (serverRunning) invoke('ws_server_stop').catch(() => {});
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const connected = mode === 'client' ? isOpen : serverRunning;

  return (
    <div className="ws-panel pb-5 border-b border-[var(--abu-border)]">
      {/* Header */}
      <button
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
        className="flex items-center justify-between w-full text-left group"
      >
        <div className="flex items-center gap-2">
          {mode === 'server' ? (
            <Server className="h-4 w-4 text-[var(--abu-text-tertiary)]" />
          ) : (
            <PlugZap className="h-4 w-4 text-[var(--abu-text-tertiary)]" />
          )}
          <span className="text-[13px] font-medium text-[var(--abu-text-primary)]">
            WebSocket
          </span>
          {connected && (
            <span className="flex items-center gap-1 text-[11px] text-green-500">
              <Radio className="h-3 w-3" />
              {mode === 'server' ? `:${serverPort}` : alias}
            </span>
          )}
        </div>
        <ChevronDown
          className={cn(
            'h-4 w-4 text-[var(--abu-text-muted)] transition-transform',
            !expanded && '-rotate-90',
          )}
        />
      </button>

      {expanded && (
        <div className="mt-3 space-y-2">
          {/* Mode toggle */}
          <div className="flex gap-1 bg-[var(--abu-bg-muted)] rounded p-0.5">
            <button
              onClick={() => setMode('client')}
              className={cn(
                'flex-1 flex items-center justify-center gap-1 py-1 rounded text-[11px] font-medium transition-colors',
                mode === 'client'
                  ? 'bg-[var(--abu-accent)] text-white'
                  : 'text-[var(--abu-text-tertiary)] hover:text-[var(--abu-text-primary)]',
              )}
            >
              <PlugZap className="h-3 w-3" /> Client
            </button>
            <button
              onClick={() => setMode('server')}
              className={cn(
                'flex-1 flex items-center justify-center gap-1 py-1 rounded text-[11px] font-medium transition-colors',
                mode === 'server'
                  ? 'bg-[var(--abu-accent)] text-white'
                  : 'text-[var(--abu-text-tertiary)] hover:text-[var(--abu-text-primary)]',
              )}
            >
              <Server className="h-3 w-3" /> Server
            </button>
          </div>

          {/* Client mode */}
          {mode === 'client' && (
            <>
              <div className="flex gap-1.5">
                <input
                  value={alias}
                  onChange={(e) => setAlias(e.target.value)}
                  disabled={isOpen}
                  placeholder="alias"
                  className="w-[70px] bg-[var(--abu-bg-muted)] border border-[var(--abu-border)] rounded px-2 py-1 text-[11px] text-[var(--abu-text-primary)] disabled:opacity-50"
                />
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  disabled={isOpen}
                  placeholder="ws://..."
                  className="flex-1 bg-[var(--abu-bg-muted)] border border-[var(--abu-border)] rounded px-2 py-1 text-[11px] text-[var(--abu-text-primary)] disabled:opacity-50"
                />
              </div>
              {!isOpen ? (
                <button
                  onClick={handleConnect}
                  disabled={!url.trim() || loading}
                  className="flex items-center gap-1.5 px-3 py-1 bg-green-600 hover:bg-green-700 disabled:opacity-40 text-white rounded text-[12px] font-medium transition-colors"
                >
                  <PlugZap className="h-3.5 w-3.5" /> Connect
                </button>
              ) : null}
            </>
          )}

          {/* Server mode */}
          {mode === 'server' && (
            <>
              <div className="flex gap-1.5 items-center">
                <span className="text-[11px] text-[var(--abu-text-tertiary)] shrink-0">Port:</span>
                <input
                  value={serverPort}
                  onChange={(e) => setServerPort(Number(e.target.value) || 18081)}
                  disabled={serverRunning}
                  type="number"
                  className="w-[80px] bg-[var(--abu-bg-muted)] border border-[var(--abu-border)] rounded px-2 py-1 text-[11px] text-[var(--abu-text-primary)] disabled:opacity-50"
                />
                {!serverRunning ? (
                  <button
                    onClick={handleServerStart}
                    disabled={loading}
                    className="flex items-center gap-1 px-3 py-1 bg-green-600 hover:bg-green-700 disabled:opacity-40 text-white rounded text-[12px] font-medium transition-colors"
                  >
                    Start
                  </button>
                ) : (
                  <button
                    onClick={handleServerStop}
                    disabled={loading}
                    className="flex items-center gap-1 px-3 py-1 bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white rounded text-[12px] font-medium transition-colors"
                  >
                    Stop
                  </button>
                )}
              </div>
              {/* Connected clients */}
              {clients.length > 0 && (
                <div className="flex items-center gap-1 text-[11px] text-[var(--abu-text-secondary)]">
                  <Users className="h-3 w-3" />
                  {clients.map((c) => (
                    <span key={c} className="bg-[var(--abu-bg-muted)] px-1.5 py-0.5 rounded">{c}</span>
                  ))}
                </div>
              )}
            </>
          )}

          {/* Send message bar (when connected) */}
          {connected && (
            <div className="flex gap-1.5">
              <input
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSend()}
                placeholder={mode === 'server' && !activeAlias ? 'Waiting for client...' : 'Type message...'}
                disabled={mode === 'server' && !activeAlias}
                className="flex-1 bg-[var(--abu-bg-muted)] border border-[var(--abu-border)] rounded px-2 py-1 text-[11px] text-[var(--abu-text-primary)]"
              />
              <button
                onClick={handleSend}
                disabled={!message.trim() || loading || (mode === 'server' && !activeAlias)}
                className="flex items-center gap-1 px-2.5 py-1 bg-[var(--abu-accent)] hover:opacity-90 disabled:opacity-40 text-white rounded text-[12px] font-medium"
              >
                <Send className="h-3 w-3" />
              </button>
              {mode === 'client' && (
                <button
                  onClick={handleDisconnect}
                  disabled={loading}
                  className="flex items-center gap-1 px-2.5 py-1 bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white rounded text-[12px] font-medium transition-colors"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          {/* Error */}
          {error && (
            <div className="flex items-start gap-1.5 text-[11px] text-red-400">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-px" />
              <span className="break-all">{error}</span>
            </div>
          )}

          {/* Message log */}
          {log && (
            <div className="bg-[var(--abu-bg-muted)] border border-[var(--abu-border)] rounded p-2 max-h-[160px] overflow-y-auto">
              <pre className="text-[11px] font-mono text-[var(--abu-text-secondary)] whitespace-pre-wrap break-all">
                {log}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
