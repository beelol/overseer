//! Durable image content for owner messages, including queued and retried turns.
use crate::daemon::{Daemon, TurnOpts};
use anyhow::Result;
use base64::Engine;
use serde_json::{json, Value};

pub(super) struct OwnerMessage<'a> {
    pub text: &'a str,
    pub id: &'a str,
}

pub(super) fn image_params(images: &[(String, Vec<u8>)]) -> Value {
    let mut params = Vec::new();
    for (mime, bytes) in images {
        let data = base64::engine::general_purpose::STANDARD.encode(bytes);
        params.push(json!({"mime": mime, "data": data}));
    }
    json!(params)
}

impl Daemon {
    pub(super) fn keep_message_images(
        &self,
        message: &str,
        images: &[(String, Vec<u8>)],
    ) -> Result<()> {
        let store = self.store.lock().unwrap();
        for (position, (mime, bytes)) in images.iter().enumerate() {
            store.conn.execute("INSERT INTO overseer_message_images(message_id, position, mime, bytes) VALUES(?1, ?2, ?3, ?4)", rusqlite::params![message, position as i64, mime, bytes])?;
        }
        Ok(())
    }

    pub(super) fn message_images(&self, messages: &[String]) -> Result<Vec<(String, Vec<u8>)>> {
        let store = self.store.lock().unwrap();
        let mut statement = store.conn.prepare(
            "SELECT mime, bytes FROM overseer_message_images WHERE message_id=?1 ORDER BY position",
        )?;
        let mut images = Vec::new();
        for message in messages {
            let rows = statement.query_map([message], |row| Ok((row.get(0)?, row.get(1)?)))?;
            for row in rows {
                images.push(row?);
            }
        }
        Ok(images)
    }

    pub(crate) fn overseer_retry_images(&self, turn: &str) -> Result<Vec<(String, Vec<u8>)>> {
        let store = self.store.lock().unwrap();
        let mut statement = store.conn.prepare("SELECT i.mime, i.bytes FROM overseer_message_images i JOIN overseer_messages m ON m.id=i.message_id WHERE i.turn_id=?1 ORDER BY m.seq, i.position")?;
        let rows = statement.query_map([turn], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Image-aware entrance uses the same validation and harness delivery as agent messages.
    #[allow(clippy::too_many_arguments)]
    pub fn overseer_send_as(
        self: &std::sync::Arc<Self>,
        text: &str,
        surface: &str,
        harness: Option<&str>,
        profile_id: Option<&str>,
        model: Option<&str>,
        steer: bool,
        params: &Value,
    ) -> Result<Value> {
        let options = TurnOpts::from_params(&json!({"images": params["images"]}))?;
        self.overseer_send_wrapped(
            text,
            surface,
            harness,
            profile_id,
            model,
            steer,
            None,
            &options.images,
            params.get("expected_route"),
        )
    }
}
