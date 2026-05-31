import { useState, useCallback, useEffect } from 'react';
import {
  ChevronDown,
  Cable,
  Play,
  Square,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { invoke } from '@tauri-apps/api/core';

interface PortInfo {
  name: string;
  port_type: string;
  description: string;
}

const BAUD_RATES = [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600];
const DATA_BITS_OPTS = [8, 7, 6, 5];
const PARITY_OPTS = ['none', 'odd', 'even'];
const STOP_BITS_OPTS = [1, 2];

/**
 * SerialPortPanel — minimal serial port monitor.
 * Lists available ports, lets user open/close and read data.
 */
export default function SerialPortPanel() {
  const [expanded, setExpanded] = useState(true);
  const [ports, setPorts] = useState<PortInfo[]>([]);
  const [selectedPort, setSelectedPort] = useState('');
  const [baudRate, setBaudRate] = useState(115200);
  const [dataBits, setDataBits] = useState(8);
  const [parity, setParity] = useState('none');
  const [stopBits, setStopBits] = useState(1);
  const [isOpen, setIsOpen] = useState(false);
  const alias = 'default';
  const [data, setData] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // Scan for available ports
  const scanPorts = useCallback(async () => {
    try {
      setError('');
      const result = await invoke<PortInfo[]>('list_serial_ports');
      setPorts(result);
      if (result.length > 0 && !selectedPort) {
        setSelectedPort(result[0].name);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [selectedPort]);

  useEffect(() => {
    scanPorts();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Open serial port
  const handleOpen = async () => {
    if (!selectedPort) return;
    setLoading(true);
    setError('');
    try {
      const result = await invoke<string>('serial_open', {
        alias,
        path: selectedPort,
        baudRate,
        dataBits,
        parity,
        stopBits,
        timeoutMs: 2000,
      });
      setIsOpen(true);
      setData((prev) => prev + `[${new Date().toLocaleTimeString()}] ${result}\n`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  // Read data
  const handleRead = async () => {
    setLoading(true);
    setError('');
    try {
      const result = await invoke<{ data: string; bytes_read: number }>('serial_read', {
        alias,
        maxBytes: 2048,
      });
      if (result.bytes_read > 0) {
        setData((prev) => prev + `[${new Date().toLocaleTimeString()}] ${result.data}\n`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  // Close
  const handleClose = async () => {
    setLoading(true);
    setError('');
    try {
      const result = await invoke<string>('serial_close', { alias });
      setIsOpen(false);
      setData((prev) => prev + `[${new Date().toLocaleTimeString()}] ${result}\n`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (isOpen) {
        invoke('serial_close', { alias }).catch(() => {});
      }
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="serial-panel pb-5 border-b border-[var(--abu-border)]">
      {/* Header */}
      <button
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
        className="flex items-center justify-between w-full text-left group"
      >
        <div className="flex items-center gap-2">
          <Cable className="h-4 w-4 text-[var(--abu-text-tertiary)]" />
          <span className="text-[13px] font-medium text-[var(--abu-text-primary)]">
            Serial Port
          </span>
          {isOpen && (
            <span className="flex items-center gap-1 text-[11px] text-green-500">
              <CheckCircle2 className="h-3 w-3" />
              {selectedPort.split('/').pop()}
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
        <div className="mt-3 space-y-3">
          {/* Scan + port selector */}
          <div className="flex gap-2">
            <select
              value={selectedPort}
              onChange={(e) => setSelectedPort(e.target.value)}
              disabled={isOpen}
              className="flex-1 bg-[var(--abu-bg-muted)] border border-[var(--abu-border)] rounded px-2 py-1 text-[12px] text-[var(--abu-text-primary)] disabled:opacity-50 truncate max-w-[200px]"
            >
              {ports.length === 0 && (
                <option value="">No ports found</option>
              )}
              {ports.map((p) => {
                const shortName = p.name.split('/').pop() || p.name;
                return (
                  <option key={p.name} value={p.name}>
                    {shortName} {p.description.trim() ? `(${p.description.trim()})` : ''}
                  </option>
                );
              })}
            </select>
            <button
              onClick={scanPorts}
              disabled={isOpen}
              className="p-1.5 bg-[var(--abu-bg-muted)] border border-[var(--abu-border)] rounded hover:bg-[var(--abu-bg-hover)] disabled:opacity-50"
              title="Refresh port list"
            >
              <RefreshCw className="h-3.5 w-3.5 text-[var(--abu-text-tertiary)]" />
            </button>
          </div>

          {/* Config row */}
          <div className="flex gap-1.5 flex-wrap">
            {/* Baud rate */}
            <select
              value={baudRate}
              onChange={(e) => setBaudRate(Number(e.target.value))}
              disabled={isOpen}
              className="bg-[var(--abu-bg-muted)] border border-[var(--abu-border)] rounded px-2 py-1 text-[11px] text-[var(--abu-text-primary)] disabled:opacity-50"
            >
              {BAUD_RATES.map((b) => (
                <option key={b} value={b}>{b}</option>
              ))}
            </select>

            {/* Data bits */}
            <select
              value={dataBits}
              onChange={(e) => setDataBits(Number(e.target.value))}
              disabled={isOpen}
              className="bg-[var(--abu-bg-muted)] border border-[var(--abu-border)] rounded px-2 py-1 text-[11px] text-[var(--abu-text-primary)] disabled:opacity-50"
            >
              {DATA_BITS_OPTS.map((d) => (
                <option key={d} value={d}>{d}N</option>
              ))}
            </select>

            {/* Parity */}
            <select
              value={parity}
              onChange={(e) => setParity(e.target.value)}
              disabled={isOpen}
              className="bg-[var(--abu-bg-muted)] border border-[var(--abu-border)] rounded px-2 py-1 text-[11px] text-[var(--abu-text-primary)] disabled:opacity-50"
            >
              {PARITY_OPTS.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>

            {/* Stop bits */}
            <select
              value={stopBits}
              onChange={(e) => setStopBits(Number(e.target.value))}
              disabled={isOpen}
              className="bg-[var(--abu-bg-muted)] border border-[var(--abu-border)] rounded px-2 py-1 text-[11px] text-[var(--abu-text-primary)] disabled:opacity-50"
            >
              {STOP_BITS_OPTS.map((s) => (
                <option key={s} value={s}>{s} stop</option>
              ))}
            </select>
          </div>

          {/* Action buttons */}
          <div className="flex gap-2">
            {!isOpen ? (
              <button
                onClick={handleOpen}
                disabled={!selectedPort || loading}
                className="flex items-center gap-1.5 px-3 py-1 bg-green-600 hover:bg-green-700 disabled:opacity-40 text-white rounded text-[12px] font-medium transition-colors"
              >
                <Play className="h-3.5 w-3.5" />
                Open
              </button>
            ) : (
              <>
                <button
                  onClick={handleRead}
                  disabled={loading}
                  className="flex items-center gap-1.5 px-3 py-1 bg-[var(--abu-accent)] hover:opacity-90 disabled:opacity-40 text-white rounded text-[12px] font-medium transition-colors"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
                  Read
                </button>
                <button
                  onClick={handleClose}
                  disabled={loading}
                  className="flex items-center gap-1.5 px-3 py-1 bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white rounded text-[12px] font-medium transition-colors"
                >
                  <Square className="h-3.5 w-3.5" />
                  Close
                </button>
              </>
            )}
          </div>

          {/* Error */}
          {error && (
            <div className="flex items-start gap-1.5 text-[11px] text-red-400">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-px" />
              <span className="break-all">{error}</span>
            </div>
          )}

          {/* Data output */}
          {data && (
            <div className="bg-[var(--abu-bg-muted)] border border-[var(--abu-border)] rounded p-2 max-h-[200px] overflow-y-auto">
              <pre className="text-[11px] font-mono text-[var(--abu-text-secondary)] whitespace-pre-wrap break-all">
                {data}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
