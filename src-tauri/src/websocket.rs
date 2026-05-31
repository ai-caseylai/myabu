//! General-purpose WebSocket client + server for Abu Agent tools.
//!
//! Client: ws_connect / ws_send / ws_disconnect
//! Server: ws_server_start / ws_server_stop / ws_server_send
//!
//! All connections share WsState. Incoming messages emit `ws-message` events.

use std::collections::HashMap;
use std::sync::Arc;

use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tokio::net::TcpListener;
use tokio::sync::Mutex;
use tokio_tungstenite::tungstenite;

// ── Type aliases ──

type WsWrite = Arc<
    tokio::sync::Mutex<
        futures_util::stream::SplitSink<
            tokio_tungstenite::WebSocketStream<
                tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
            >,
            tungstenite::Message,
        >,
    >,
>;

/// Per-connection handle (client mode, TLS-capable).
pub(crate) struct WsHandle {
    write: WsWrite,
    read_abort: tokio::task::AbortHandle,
}

/// Server-side client connection (plain TCP).
type ServerWrite = Arc<
    tokio::sync::Mutex<
        futures_util::stream::SplitSink<
            tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>,
            tungstenite::Message,
        >,
    >,
>;

struct ServerHandle {
    write: ServerWrite,
    read_abort: tokio::task::AbortHandle,
}

pub struct WsState {
    /// Client-mode connections (ws_connect).
    pub connections: Mutex<HashMap<String, WsHandle>>,
    /// Server-mode accepted clients (ws_server_start).
    pub server_clients: Mutex<HashMap<String, ServerHandle>>,
    /// Abort handle for the server accept loop, if running.
    pub server_abort: Mutex<Option<tokio::task::AbortHandle>>,
    /// Counter for auto-generated client aliases.
    server_client_counter: Mutex<u32>,
}

impl Default for WsState {
    fn default() -> Self {
        Self {
            connections: Mutex::new(HashMap::new()),
            server_clients: Mutex::new(HashMap::new()),
            server_abort: Mutex::new(None),
            server_client_counter: Mutex::new(0),
        }
    }
}

// ── Event payloads ──

#[derive(Serialize, Clone, Debug)]
pub struct WsMessageEvent {
    pub alias: String,
    pub data: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct WsServerEvent {
    pub event: String,       // "connected" | "disconnected"
    pub alias: String,
}

// ── Shared: spawn a read task for a client connection (TLS-capable) ──

fn spawn_client_read_task(
    alias: String,
    write: WsWrite,
    mut read: futures_util::stream::SplitStream<
        tokio_tungstenite::WebSocketStream<
            tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
        >,
    >,
    app: AppHandle,
) -> tokio::task::JoinHandle<()> {
    let alias_read = alias.clone();
    let write_pong = write.clone();

    tokio::spawn(async move {
        loop {
            let msg = read.next().await;

            match msg {
                Some(Ok(tungstenite::Message::Text(text))) => {
                    let _ = app.emit(
                        "ws-message",
                        WsMessageEvent {
                            alias: alias_read.clone(),
                            data: text.to_string(),
                        },
                    );
                }
                Some(Ok(tungstenite::Message::Binary(data))) => {
                    use base64::Engine;
                    let encoded =
                        base64::engine::general_purpose::STANDARD.encode(&data);
                    let _ = app.emit(
                        "ws-message",
                        WsMessageEvent {
                            alias: alias_read.clone(),
                            data: format!("[binary {} bytes] {encoded}", data.len()),
                        },
                    );
                }
                Some(Ok(tungstenite::Message::Ping(_))) => {
                    let _ = write_pong
                        .lock()
                        .await
                        .send(tungstenite::Message::Pong(vec![].into()))
                        .await;
                }
                Some(Ok(tungstenite::Message::Close(_))) => {
                    let _ = app.emit(
                        "ws-message",
                        WsMessageEvent {
                            alias: alias_read.clone(),
                            data: "[connection closed by client]".to_string(),
                        },
                    );
                    break;
                }
                Some(Err(e)) => {
                    let _ = app.emit(
                        "ws-message",
                        WsMessageEvent {
                            alias: alias_read.clone(),
                            data: format!("[error] {e}"),
                        },
                    );
                    break;
                }
                None => break,
                _ => {}
            }
        }
    })
}

// ── Server read task (plain TCP, no TLS) ──
// This version also echoes a reply directly (server-side reply, no frontend needed).

fn spawn_server_read_task(
    alias: String,
    write: Arc<
        tokio::sync::Mutex<
            futures_util::stream::SplitSink<
                tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>,
                tungstenite::Message,
            >,
        >,
    >,
    mut read: futures_util::stream::SplitStream<
        tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>,
    >,
    app: AppHandle,
) -> tokio::task::JoinHandle<()> {
    let alias_read = alias.clone();

    tokio::spawn(async move {
        loop {
            let msg = read.next().await;

            match msg {
                Some(Ok(tungstenite::Message::Text(text))) => {
                    let _ = app.emit(
                        "ws-message",
                        WsMessageEvent {
                            alias: alias_read.clone(),
                            data: text.to_string(),
                        },
                    );
                }
                Some(Ok(tungstenite::Message::Binary(data))) => {
                    use base64::Engine;
                    let encoded =
                        base64::engine::general_purpose::STANDARD.encode(&data);
                    let _ = app.emit(
                        "ws-message",
                        WsMessageEvent {
                            alias: alias_read.clone(),
                            data: format!("[binary {} bytes] {encoded}", data.len()),
                        },
                    );
                }
                Some(Ok(tungstenite::Message::Ping(_))) => {
                    let _ = write
                        .lock()
                        .await
                        .send(tungstenite::Message::Pong(vec![].into()))
                        .await;
                }
                Some(Ok(tungstenite::Message::Close(_))) => {
                    let _ = app.emit(
                        "ws-message",
                        WsMessageEvent {
                            alias: alias_read.clone(),
                            data: "[connection closed by client]".to_string(),
                        },
                    );
                    break;
                }
                Some(Err(e)) => {
                    let _ = app.emit(
                        "ws-message",
                        WsMessageEvent {
                            alias: alias_read.clone(),
                            data: format!("[error] {e}"),
                        },
                    );
                    break;
                }
                None => break,
                _ => {}
            }
        }
    })
}

// ═══════════════════════════════════════════════════════════
//  Client commands
// ═══════════════════════════════════════════════════════════

/// Connect to a WebSocket server as a client.
#[tauri::command]
pub async fn ws_connect(
    app: AppHandle,
    state: tauri::State<'_, WsState>,
    alias: String,
    url: String,
) -> Result<String, String> {
    {
        let mut conns = state.connections.lock().await;
        if let Some(old) = conns.remove(&alias) {
            old.read_abort.abort();
            drop(old.write);
        }
    }

    let (ws_stream, _) = tokio_tungstenite::connect_async(&url)
        .await
        .map_err(|e| format!("WebSocket connect to {url} failed: {e}"))?;

    let (write, read) = ws_stream.split();
    let write: WsWrite = Arc::new(tokio::sync::Mutex::new(write));

    let read_task = spawn_client_read_task(alias.clone(), write.clone(), read, app);

    state.connections.lock().await.insert(
        alias.clone(),
        WsHandle {
            write,
            read_abort: read_task.abort_handle(),
        },
    );

    Ok(format!("Connected to {url} as \"{alias}\""))
}

/// Send a text message on an open WebSocket connection (client or server).
#[tauri::command]
pub async fn ws_send(
    state: tauri::State<'_, WsState>,
    alias: String,
    data: String,
) -> Result<String, String> {
    // Try client connections first
    {
        let conns = state.connections.lock().await;
        if let Some(handle) = conns.get(&alias) {
            handle
                .write
                .lock()
                .await
                .send(tungstenite::Message::Text(data.clone().into()))
                .await
                .map_err(|e| format!("Send error on \"{alias}\": {e}"))?;
            return Ok(format!("Sent {} bytes to \"{alias}\"", data.len()));
        }
    }

    // Try server clients
    {
        let conns = state.server_clients.lock().await;
        let handle = conns
            .get(&alias)
            .ok_or_else(|| format!("WebSocket \"{alias}\" is not connected."))?;

        handle
            .write
            .lock()
            .await
            .send(tungstenite::Message::Text(data.clone().into()))
            .await
            .map_err(|e| format!("Send error on \"{alias}\": {e}"))?;
    }

    Ok(format!("Sent {} bytes to \"{alias}\"", data.len()))
}

/// Disconnect a WebSocket connection.
#[tauri::command]
pub async fn ws_disconnect(
    state: tauri::State<'_, WsState>,
    alias: String,
) -> Result<String, String> {
    let mut conns = state.connections.lock().await;
    match conns.remove(&alias) {
        Some(handle) => {
            handle.read_abort.abort();
            drop(handle.write);
            Ok(format!("Disconnected \"{alias}\""))
        }
        None => Err(format!("WebSocket \"{alias}\" is not connected.")),
    }
}

// ═══════════════════════════════════════════════════════════
//  Server commands
// ═══════════════════════════════════════════════════════════

/// Inner implementation — reusable from both Tauri command and auto-start.
pub async fn ws_server_start_inner(
    app: AppHandle,
    state: &WsState,
    port: u16,
) -> Result<String, String> {
    // Stop existing server first
    {
        let mut abort_guard = state.server_abort.lock().await;
        if let Some(handle) = abort_guard.take() {
            handle.abort();
        }
    }

    let addr = format!("127.0.0.1:{port}");
    let listener = TcpListener::bind(&addr)
        .await
        .map_err(|e| format!("Failed to bind {addr}: {e}"))?;

    let app_server = app.clone();
    let addr_log = addr.clone();

    let server_task = tokio::spawn(async move {
        eprintln!("[WsServer] Listening on {addr_log}");

        loop {
            let (stream, peer) = match listener.accept().await {
                Ok(s) => s,
                Err(e) => {
                    eprintln!("[WsServer] Accept error: {e}");
                    break;
                }
            };

            let ws_stream = match tokio_tungstenite::accept_async(stream).await {
                Ok(ws) => ws,
                Err(e) => {
                    eprintln!("[WsServer] Handshake error from {peer}: {e}");
                    continue;
                }
            };

            // Get a fresh counter value
            let alias = {
                let ws_state = app_server.state::<WsState>();
                let mut counter = ws_state.server_client_counter.lock().await;
                *counter += 1;
                format!("client-{counter}")
            };

            eprintln!("[WsServer] Client connected: {alias} ({peer})");

            let _ = app_server.emit(
                "ws-server-event",
                WsServerEvent {
                    event: "connected".to_string(),
                    alias: alias.clone(),
                },
            );

            let (write, read) = ws_stream.split();
            let write: ServerWrite = Arc::new(tokio::sync::Mutex::new(write));

            let app_read = app_server.clone();
            let read_task = spawn_server_read_task(alias.clone(), write.clone(), read, app_read);

            let handle = ServerHandle {
                write,
                read_abort: read_task.abort_handle(),
            };

            app_server.state::<WsState>().server_clients.lock().await.insert(alias, handle);
        }
    });

    state
        .server_abort
        .lock()
        .await
        .replace(server_task.abort_handle());

    Ok(format!("WebSocket server started on ws://{addr}"))
}

/// Tauri command wrapper.
#[tauri::command]
pub async fn ws_server_start(
    app: AppHandle,
    state: tauri::State<'_, WsState>,
    port: u16,
) -> Result<String, String> {
    ws_server_start_inner(app, &state, port).await
}

/// Stop the WebSocket server and disconnect all clients.
#[tauri::command]
pub async fn ws_server_stop(
    app: AppHandle,
    state: tauri::State<'_, WsState>,
) -> Result<String, String> {
    // Stop accept loop
    let mut abort_guard = state.server_abort.lock().await;
    if let Some(handle) = abort_guard.take() {
        handle.abort();
    }
    drop(abort_guard);

    // Disconnect all server clients
    let mut conns = state.server_clients.lock().await;
    let count = conns.len();
    for (alias, handle) in conns.drain() {
        handle.read_abort.abort();
        drop(handle.write);
        let _ = app.emit(
            "ws-server-event",
            WsServerEvent {
                event: "disconnected".to_string(),
                alias,
            },
        );
    }

    Ok(format!("WebSocket server stopped (disconnected {count} clients)"))
}

/// Send a message to a specific client connected to the server.
/// Alias is the auto-generated name (e.g. "client-1").
#[tauri::command]
pub async fn ws_server_send(
    state: tauri::State<'_, WsState>,
    alias: String,
    data: String,
) -> Result<String, String> {
    let conns = state.server_clients.lock().await;
    let handle = conns
        .get(&alias)
        .ok_or_else(|| format!("Client \"{alias}\" is not connected."))?;

    handle
        .write
        .lock()
        .await
        .send(tungstenite::Message::Text(data.clone().into()))
        .await
        .map_err(|e| format!("Send error to \"{alias}\": {e}"))?;

    Ok(format!("Sent {} bytes to \"{alias}\"", data.len()))
}
