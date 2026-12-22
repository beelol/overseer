//! Bounded line transport and ownership of a Pi child process.
use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, Command};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::time::{Duration, Instant};

pub(crate) const MAX_LINE: u64 = 8 * 1024 * 1024;
const RPC_DEADLINE: Duration = Duration::from_secs(15);

pub(crate) enum Frame {
    Pi(Value),
    Supervisor(Value),
    PiClosed,
    SupervisorClosed,
}

pub(crate) struct Process {
    child: Child,
    input: ChildStdin,
    pub(crate) frames: Receiver<Frame>,
}

impl Process {
    pub(crate) fn start(command: &mut Command) -> Result<Self> {
        let mut child = command.spawn().context("starting isolated Pi RPC")?;
        let input = child
            .stdin
            .take()
            .ok_or_else(|| anyhow!("Pi RPC stdin is missing"))?;
        let output = child
            .stdout
            .take()
            .ok_or_else(|| anyhow!("Pi RPC stdout is missing"))?;
        let (send, frames) = mpsc::sync_channel(64);

        let from_pi = send.clone();
        std::thread::spawn(move || {
            read_lines(BufReader::new(output), from_pi, Frame::Pi, Frame::PiClosed)
        });
        std::thread::spawn(move || {
            read_lines(
                std::io::stdin().lock(),
                send,
                Frame::Supervisor,
                Frame::SupervisorClosed,
            );
        });
        Ok(Self {
            child,
            input,
            frames,
        })
    }

    pub(crate) fn send(&mut self, message: Value) -> Result<()> {
        serde_json::to_writer(&mut self.input, &message)?;
        self.input.write_all(b"\n")?;
        self.input.flush()?;
        Ok(())
    }

    pub(crate) fn cancel_dialog(&mut self, id: &str) -> Result<()> {
        self.send(json!({"type":"extension_ui_response","id":id,"cancelled":true}))
    }

    pub(crate) fn stop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }

    pub(crate) fn call(&mut self, command: &str) -> Result<Value> {
        self.send(json!({"type":command,"id":command}))?;
        let deadline = Instant::now() + RPC_DEADLINE;
        loop {
            let remaining = deadline
                .checked_duration_since(Instant::now())
                .ok_or_else(|| anyhow!("Pi did not answer {command}"))?;
            let frame = self
                .frames
                .recv_timeout(remaining)
                .with_context(|| format!("Pi did not answer {command}"))?;
            match frame {
                Frame::Pi(value) if value["type"] == "response" && value["id"] == command => {
                    if value["command"] != command || value["success"] != true {
                        bail!("Pi refused {command}");
                    }
                    return Ok(value["data"].clone());
                }
                Frame::Pi(value) if blocking_ui_request(&value) => {
                    if let Some(id) = dialog_id(&value) {
                        self.cancel_dialog(id)?;
                    }
                    bail!("Pi requested an unsupported interaction during {command}");
                }
                Frame::Pi(_) => {}
                Frame::Supervisor(value) if value["type"] == "abort" => {
                    self.send(json!({"type":"abort","id":"abort"}))?;
                    bail!("Pi turn interrupted");
                }
                Frame::Supervisor(_) => {}
                Frame::PiClosed => bail!("Pi RPC closed while waiting for {command}"),
                Frame::SupervisorClosed => bail!("Pi supervisor disconnected"),
            }
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.stop();
    }
}

pub(crate) fn blocking_ui_request(value: &Value) -> bool {
    value["type"] == "extension_ui_request"
        && !matches!(
            value["method"].as_str(),
            Some("notify" | "setStatus" | "setWidget" | "setTitle" | "set_editor_text")
        )
}

pub(crate) fn dialog_id(value: &Value) -> Option<&str> {
    value["id"]
        .as_str()
        .filter(|id| !id.is_empty() && id.len() <= 128)
}

fn read_lines(
    mut reader: impl BufRead,
    output: SyncSender<Frame>,
    frame: impl Fn(Value) -> Frame,
    closed: Frame,
) {
    let mut line = Vec::new();
    loop {
        line.clear();
        match reader
            .by_ref()
            .take(MAX_LINE + 1)
            .read_until(b'\n', &mut line)
        {
            Ok(size) if size > 0 && size as u64 <= MAX_LINE => {}
            _ => break,
        }
        let Ok(value) = serde_json::from_slice(&line) else {
            break;
        };
        if output.send(frame(value)).is_err() {
            return;
        }
    }
    let _ = output.send(closed);
}
