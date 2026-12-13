//! Retire obsolete Auto waits without delivering queued work.
use crate::daemon::Daemon;
use anyhow::Result;

const AUTO_SEQUENCES: &str = "
    SELECT id, kind, run_a, run_b, first_ms, closed_ms
      FROM conflicts
     WHERE kind IN ('area_crossed','same_lines') AND state='resolved'
       AND json_valid(resolution)
       AND json_extract(resolution, '$.by')='overseer:auto'
       AND json_extract(resolution, '$.action')='sequence'
       AND json_extract(resolution, '$.first')=run_a
       AND json_extract(resolution, '$.then')=run_b";

impl Daemon {
    /// Run before clients reconnect. Release only the hold made by the matching decision.
    pub(crate) fn retire_obsolete_sequences(&self) -> Result<()> {
        let store = self.store.lock().unwrap();
        let tx = store.conn.unchecked_transaction()?;
        let messages = tx.execute(
            &format!(
                "WITH obsolete AS ({AUTO_SEQUENCES})
                 DELETE FROM queued_messages AS q
                  WHERE q.source='overseer' AND q.delivered_ms IS NULL AND json_valid(q.detail)
                    AND EXISTS (SELECT 1 FROM obsolete c WHERE c.kind='area_crossed' AND c.run_b=q.run_id
                                 AND c.id=json_extract(q.detail, '$.conflict'))"
            ),
            [],
        )?;
        // agent_release would start the next message, including unrelated owner work.
        let holds = tx.execute(
            &format!(
                "WITH obsolete AS ({AUTO_SEQUENCES})
                 DELETE FROM holds AS h
                  WHERE h.set_by='overseer:auto' AND h.card_id IS NULL
                    AND json_valid(h.release_on) AND json_extract(h.release_on, '$.kind')='agent_done'
                    AND EXISTS (SELECT 1 FROM obsolete c WHERE c.run_b=h.run_id
                                 AND c.run_a=json_extract(h.release_on, '$.id')
                                 AND h.set_ms BETWEEN c.first_ms AND c.closed_ms
                                 AND (c.kind='area_crossed' OR EXISTS (
                                     SELECT 1 FROM runs r WHERE r.id=c.run_a
                                      AND r.status IN ('completed','failed','interrupted')
                                 )))"
            ),
            [],
        )?;
        tx.commit()?;

        if messages + holds > 0 {
            crate::log(&format!(
                "retired {messages} obsolete area instructions and {holds} obsolete Auto holds"
            ));
        }

        Ok(())
    }
}
