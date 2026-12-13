use crate::Result;
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::TcpStream,
    os::{fd::AsRawFd, unix::net::UnixStream},
    sync::mpsc::{self, Receiver, SyncSender},
    thread,
    time::{Duration, Instant},
};
use tungstenite::{client::IntoClientRequest, Message, WebSocket};

pub struct Link {
    pub inbox: Receiver<Value>,
    pub wake: UnixStream,
    commands: SyncSender<Value>,
    notify: UnixStream,
}
impl Link {
    pub fn start() -> Result<Self> {
        let (events, inbox) = mpsc::sync_channel(32);
        let (commands, outbox) = mpsc::sync_channel(32);
        let (wake, mut writer) = UnixStream::pair()?;
        let (notify, reader) = UnixStream::pair()?;
        writer.set_nonblocking(true)?;
        notify.set_nonblocking(true)?;
        thread::spawn(move || {
            let mut emit = |event| -> Result {
                events.send(event).map_err(|_| "closed")?;
                let _ = writer.write(&[1]);
                Ok(())
            };
            let mut backoff = 1;
            loop {
                let start = Instant::now();
                if let Err(err) = session(&outbox, &reader, &mut emit) {
                    eprintln!("link: {err}");
                }
                if emit(json!({"type":"offline"})).is_err() {
                    return;
                }
                if start.elapsed().as_secs() > 10 {
                    backoff = 1
                }
                thread::sleep(Duration::from_secs(backoff));
                backoff = (backoff * 2).min(5);
            }
        });
        Ok(Self {
            inbox,
            wake,
            commands,
            notify,
        })
    }
    pub fn shutdown(&self) {
        self.send(Value::Null);
        let _ = self.inbox.recv_timeout(Duration::from_millis(180));
    }
    pub fn send(&self, msg: Value) {
        if self.commands.try_send(msg).is_ok() {
            let _ = (&self.notify).write(&[1]);
        }
    }
}
fn send(ws: &mut WebSocket<TcpStream>, msg: Value) -> Result {
    ws.send(Message::text(msg.to_string()))?;
    Ok(())
}
fn session(
    outbox: &Receiver<Value>,
    mut reader: &UnixStream,
    emit: &mut impl FnMut(Value) -> Result,
) -> Result {
    let timeout = Duration::from_secs(3);
    let stream = TcpStream::connect_timeout(&"127.0.0.1:8891".parse()?, timeout)?;
    stream.set_read_timeout(Some(timeout))?;
    stream.set_write_timeout(Some(timeout))?;
    stream.set_nodelay(true)?;
    let key = std::fs::read_to_string("/tmp/relaydeck-muse.key")?;
    let key = key.trim();
    if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Missing dashboard pairing".into());
    }
    let mut request =
        "ws://127.0.0.1:8891/ws?compact=1&device=carthing&ui=native".into_client_request()?;
    request
        .headers_mut()
        .insert("x-relaydeck-key", key.parse()?);
    let (mut ws, _) = tungstenite::client(request, stream)?;
    // Never replay input from a failed session, especially mic and share actions.
    while outbox.try_recv().is_ok() {}
    emit(json!({"type":"online"}))?;
    let mut last = Instant::now();
    let mut heartbeat = last;
    send(&mut ws, json!({"type":"ping"}))?;
    let mut buf = [0; 128];
    ws.get_ref().set_nonblocking(true)?;
    loop {
        if last.elapsed().as_secs() >= 8 {
            return Err("heartbeat timeout".into());
        }
        if heartbeat.elapsed().as_secs() >= 5 {
            send(&mut ws, json!({"type":"ping"}))?;
            heartbeat = Instant::now();
        }
        while let Ok(action) = outbox.try_recv() {
            if action.is_null() {
                ws.close(None)?;
                return Ok(());
            }
            send(&mut ws, action)?;
        }
        // Drain frames already buffered at the handshake or in a single read.
        loop {
            match ws.read() {
                Ok(frame) => {
                    last = Instant::now();
                    match frame {
                        Message::Text(s) => {
                            if let Ok(v) = serde_json::from_str::<Value>(&s) {
                                if v["type"] != "pong" {
                                    emit(v)?;
                                }
                            }
                        }
                        Message::Close(_) => return Ok(()),
                        Message::Ping(_) => ws.flush()?,
                        _ => {}
                    }
                }
                Err(tungstenite::Error::Io(e)) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    break
                }
                Err(e) => return Err(e.into()),
            }
        }
        let mut fds = [ws.get_ref().as_raw_fd(), reader.as_raw_fd()].map(|fd| libc::pollfd {
            fd,
            events: libc::POLLIN,
            revents: 0,
        });
        // Both descriptors are owned by this worker for the duration of poll.
        if unsafe { libc::poll(fds.as_mut_ptr(), 2, 1000) } < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        if fds[1].revents != 0 && reader.read(&mut buf)? == 0 {
            return Ok(());
        }
    }
}
