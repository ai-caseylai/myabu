use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::State;

// ── Managed state ──

/// Open serial ports keyed by a user-chosen alias.
pub struct SerialState {
    pub ports: Mutex<HashMap<String, Box<dyn serialport::SerialPort>>>,
}

impl Default for SerialState {
    fn default() -> Self {
        Self {
            ports: Mutex::new(HashMap::new()),
        }
    }
}

// ── Return types ──

#[derive(Serialize, Clone, Debug)]
pub struct SerialPortInfo {
    pub name: String,
    /// e.g. "USB", "Bluetooth", "PCI"
    pub port_type: String,
    /// Optional manufacturer / product string
    pub description: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct SerialReadResult {
    pub data: String,
    /// Number of bytes read
    pub bytes_read: usize,
}

// ── Tauri commands ──

/// Enumerate available serial ports on the system.
#[tauri::command]
pub fn list_serial_ports() -> Result<Vec<SerialPortInfo>, String> {
    let ports = serialport::available_ports().map_err(|e| format!("Failed to list ports: {e}"))?;

    Ok(ports
        .into_iter()
        .map(|p| {
            let port_type_str = format!("{:?}", p.port_type);
            // Extract manufacturer/product from UsbPortInfo if available
            let desc = match &p.port_type {
                serialport::SerialPortType::UsbPort(info) => {
                    let mfr = info.manufacturer.as_deref().unwrap_or("");
                    let prod = info.product.as_deref().unwrap_or("");
                    match (mfr.is_empty(), prod.is_empty()) {
                        (false, false) => format!("{mfr} {prod}"),
                        (false, true) => mfr.to_string(),
                        (true, false) => prod.to_string(),
                        (true, true) => String::new(),
                    }
                }
                _ => String::new(),
            };
            SerialPortInfo {
                name: p.port_name,
                port_type: port_type_str,
                description: desc,
            }
        })
        .collect())
}

/// Open a serial port and assign it an alias so later commands can refer to it.
#[tauri::command]
pub fn serial_open(
    state: State<'_, SerialState>,
    alias: String,
    path: String,
    baud_rate: u32,
    data_bits: Option<u8>,
    parity: Option<String>,
    stop_bits: Option<u8>,
    timeout_ms: Option<u64>,
) -> Result<String, String> {
    let mut ports = state.ports.lock().map_err(|e| format!("Lock error: {e}"))?;

    if ports.contains_key(&alias) {
        // Close the existing port first
        ports.remove(&alias);
    }

    let mut builder = serialport::new(&path, baud_rate);

    // Data bits
    let db = match data_bits.unwrap_or(8) {
        5 => serialport::DataBits::Five,
        6 => serialport::DataBits::Six,
        7 => serialport::DataBits::Seven,
        8 => serialport::DataBits::Eight,
        n => return Err(format!("Invalid data_bits: {n}. Valid: 5, 6, 7, 8")),
    };
    builder = builder.data_bits(db);

    // Parity
    if let Some(ref p) = parity {
        let par = match p.to_lowercase().as_str() {
            "none" => serialport::Parity::None,
            "odd" => serialport::Parity::Odd,
            "even" => serialport::Parity::Even,
            other => return Err(format!("Invalid parity: {other}. Valid: none, odd, even")),
        };
        builder = builder.parity(par);
    }

    // Stop bits
    let sb = match stop_bits.unwrap_or(1) {
        1 => serialport::StopBits::One,
        2 => serialport::StopBits::Two,
        n => return Err(format!("Invalid stop_bits: {n}. Valid: 1, 2")),
    };
    builder = builder.stop_bits(sb);

    // Timeout
    builder = builder.timeout(Duration::from_millis(timeout_ms.unwrap_or(1000)));

    let port = builder
        .open()
        .map_err(|e| format!("Failed to open {path}: {e}"))?;

    ports.insert(alias.clone(), port);
    Ok(format!("Opened {path} as \"{alias}\" at {baud_rate} baud"))
}

/// Read all available data from a previously-opened serial port.
///
/// Reads up to `max_bytes` (default 4096). Returns the data as a UTF-8
/// string if possible; non-UTF-8 bytes are lossily converted.
#[tauri::command]
pub fn serial_read(
    state: State<'_, SerialState>,
    alias: String,
    max_bytes: Option<usize>,
) -> Result<SerialReadResult, String> {
    let mut ports = state.ports.lock().map_err(|e| format!("Lock error: {e}"))?;

    let port = ports
        .get_mut(&alias)
        .ok_or_else(|| format!("Port \"{alias}\" is not open. Use serial_open first."))?;

    let cap = max_bytes.unwrap_or(4096);
    let mut buf = vec![0u8; cap];
    let n = port
        .read(&mut buf)
        .map_err(|e| format!("Read error on \"{alias}\": {e}"))?;

    buf.truncate(n);
    let data = String::from_utf8_lossy(&buf).into_owned();

    Ok(SerialReadResult {
        data,
        bytes_read: n,
    })
}

/// Write data to a previously-opened serial port.
#[tauri::command]
pub fn serial_write(
    state: State<'_, SerialState>,
    alias: String,
    data: String,
) -> Result<String, String> {
    let mut ports = state.ports.lock().map_err(|e| format!("Lock error: {e}"))?;

    let port = ports
        .get_mut(&alias)
        .ok_or_else(|| format!("Port \"{alias}\" is not open. Use serial_open first."))?;

    let bytes = data.as_bytes();
    let n = port
        .write(bytes)
        .map_err(|e| format!("Write error on \"{alias}\": {e}"))?;

    // Flush to ensure data is sent immediately
    let _ = port.flush();

    Ok(format!("Wrote {n} bytes to \"{alias}\""))
}

/// Close a previously-opened serial port and remove its alias.
#[tauri::command]
pub fn serial_close(
    state: State<'_, SerialState>,
    alias: String,
) -> Result<String, String> {
    let mut ports = state.ports.lock().map_err(|e| format!("Lock error: {e}"))?;

    match ports.remove(&alias) {
        Some(_) => Ok(format!("Closed \"{alias}\"")),
        None => Err(format!("Port \"{alias}\" is not open.")),
    }
}
