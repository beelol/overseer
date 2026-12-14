//! A live host receives each request once and only that connection may complete it.
use crate::Request;
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{mpsc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

struct Pending {
    host: u64,
    result: mpsc::Sender<Result<String>>,
}

#[derive(Default)]
pub struct Broker {
    hosts: Mutex<HashMap<u64, tokio::sync::mpsc::Sender<Value>>>,
    pending: Mutex<HashMap<String, Pending>>,
}

impl Broker {
    pub fn register(&self, host: u64, sender: tokio::sync::mpsc::Sender<Value>) {
        self.hosts.lock().unwrap().insert(host, sender);
    }

    pub fn supports(&self, host: u64) -> bool {
        self.hosts.lock().unwrap().contains_key(&host)
    }

    pub fn disconnect(&self, host: u64) {
        self.hosts.lock().unwrap().remove(&host);
        self.pending.lock().unwrap().retain(|_, pending| {
            if pending.host != host {
                return true;
            }
            let _ = pending.result.send(Err(anyhow!("Desktop connection lost; launch outcome unknown. Check the desktop before retrying")));
            false
        });
    }

    pub fn open(
        &self,
        host: u64,
        id: String,
        request: &Request,
        timeout: Duration,
    ) -> Result<String> {
        request.validate()?;
        let sender = self
            .hosts
            .lock()
            .unwrap()
            .get(&host)
            .cloned()
            .ok_or_else(|| anyhow!("No supported Overseer desktop host is connected"))?;
        let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
        let expires_ms = u64::try_from(now.saturating_add(timeout.as_millis()))?;
        let (send, receive) = mpsc::channel();
        {
            let mut pending = self.pending.lock().unwrap();
            if pending.contains_key(&id) {
                bail!("Desktop request already in flight");
            }
            pending.insert(id.clone(), Pending { host, result: send });
        }
        let message = json!({"method": "desktop_open", "params": {"id": id, "request": request, "expires_ms": expires_ms}});
        if sender.try_send(message).is_err() {
            self.pending.lock().unwrap().remove(&id);
            bail!("Desktop host unavailable; no launch was sent");
        }
        let result = receive.recv_timeout(timeout);
        self.pending.lock().unwrap().remove(&id);
        result.map_err(|_| anyhow!("Desktop launch outcome unknown: no host result arrived. Check the desktop before retrying"))?
    }

    pub fn complete(&self, host: u64, id: &str, result: &Value) -> Result<()> {
        let mut pending = self.pending.lock().unwrap();
        let entry = pending
            .get(id)
            .ok_or_else(|| anyhow!("Unknown or expired desktop request"))?;
        if entry.host != host {
            bail!("Desktop result belongs to another connection");
        }
        let outcome = match (result["status"].as_str(), result["message"].as_str()) {
            (Some("accepted"), Some(message)) if !message.is_empty() && message.len() <= 8192 => {
                Ok(message.to_string())
            }
            (Some("failed"), Some(message)) if !message.is_empty() && message.len() <= 8192 => {
                Err(anyhow!("{message}"))
            }
            _ => bail!("Invalid desktop result"),
        };
        let entry = pending.remove(id).unwrap();
        entry
            .result
            .send(outcome)
            .map_err(|_| anyhow!("Desktop request already expired"))
    }
}
