use super::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct UnboundChatRefusal {
    pub run_id: String,
    pub error_code: String,
    pub message: String,
}

#[derive(Debug, Clone)]
pub(crate) struct StoredRoleDraft {
    pub identity: String,
    pub request_json: String,
    pub conversation_id: String,
    pub post: Option<String>,
}

pub(crate) enum RoleDraftOperation {
    Admit { request_json: String, run_id: String, conversation_id: String },
    RecordPost { run_id: String, post: String },
    Restore,
}

impl ChatIngressMirror {
    pub(crate) async fn role_drafts(&self, identity: String, operation: RoleDraftOperation) -> Result<Vec<StoredRoleDraft>, String> {
        let (reply, rx) = oneshot::channel();
        self.enqueue(ChatIngressCommand::RoleDraft { identity, operation, reply })?;
        rx.await.map_err(|_| "gateway chat ingress actor dropped role draft reply".to_string())?
    }

    pub(crate) async fn store_refusal(
        &self,
        identity: String,
        refusal: UnboundChatRefusal,
    ) -> Result<(), String> {
        let (reply, rx) = oneshot::channel();
        self.enqueue(ChatIngressCommand::StoreRefusal { identity, refusal, reply })?;
        rx.await.map_err(|_| "gateway chat ingress actor dropped refusal reply".to_string())?
    }

    pub(crate) async fn pending_refusals(&self, identity: String) -> Result<Vec<UnboundChatRefusal>, String> {
        let (reply, rx) = oneshot::channel();
        self.enqueue(ChatIngressCommand::PendingRefusals { identity, reply })?;
        rx.await.map_err(|_| "gateway chat ingress actor dropped pending refusals reply".to_string())?
    }

    pub(crate) async fn ack_refusal(&self, identity: String, run_id: String) -> Result<(), String> {
        let (reply, rx) = oneshot::channel();
        self.enqueue(ChatIngressCommand::AckRefusal { identity, run_id, reply })?;
        rx.await.map_err(|_| "gateway chat ingress actor dropped refusal ACK reply".to_string())?
    }
}

impl ChatIngressJournal {
    pub(super) fn role_drafts(&self, identity: &str, operation: RoleDraftOperation) -> rusqlite::Result<Vec<StoredRoleDraft>> {
        let run_id = match operation {
            RoleDraftOperation::Admit { request_json, run_id, conversation_id } => {
                self.conn.execute(
                    "INSERT OR IGNORE INTO unbound_chat_commands(identity, run_id, request_json, conversation_id)
                     SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (SELECT 1 FROM unbound_chat_refusals WHERE identity=?1 AND run_id=?2)
                     AND NOT EXISTS (SELECT 1 FROM ingress_runs WHERE identity=?1 AND run_id=?2 AND terminal_committed=1)
                     AND NOT EXISTS (SELECT 1 FROM ingress_records WHERE identity=?1 AND run_id=?2 AND kind='terminal')",
                    params![identity, run_id, request_json, conversation_id],
                )?;
                Some(run_id)
            }
            RoleDraftOperation::RecordPost { run_id, post } => {
                let updated = self.conn.execute(
                    "UPDATE unbound_chat_commands SET post=?3 WHERE identity=?1 AND run_id=?2 AND (post IS NULL OR post=?3)",
                    params![identity, run_id, post],
                )?;
                if updated != 1 { return Err(rusqlite::Error::QueryReturnedNoRows); }
                return Ok(Vec::new());
            }
            RoleDraftOperation::Restore => None,
        };
        let mut statement = self.conn.prepare(
            "SELECT request_json, conversation_id, post FROM unbound_chat_commands
             WHERE identity=?1 AND (?2 IS NULL OR run_id=?2) ORDER BY rowid",
        )?;
        let rows = statement.query_map(params![identity, run_id], |row| Ok(StoredRoleDraft {
            identity: identity.to_string(), request_json: row.get(0)?, conversation_id: row.get(1)?, post: row.get(2)?,
        }))?;
        rows.collect()
    }

    pub(super) fn store_refusal(&self, identity: &str, refusal: &UnboundChatRefusal) -> Result<(), String> {
        self.conn.execute(
            "INSERT INTO unbound_chat_refusals(identity, run_id, error_code, message) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(identity, run_id) DO NOTHING",
            params![identity, refusal.run_id, refusal.error_code, refusal.message],
        ).map(|_| ()).map_err(|error| format!("store unbound chat refusal: {error}"))
    }

    pub(super) fn pending_refusals(&self, identity: &str) -> Result<Vec<UnboundChatRefusal>, String> {
        let mut statement = self.conn.prepare(
            "SELECT run_id, error_code, message FROM unbound_chat_refusals WHERE identity = ?1 ORDER BY rowid",
        ).map_err(|error| format!("prepare unbound chat refusals: {error}"))?;
        let rows = statement.query_map([identity], |row| Ok(UnboundChatRefusal {
            run_id: row.get(0)?, error_code: row.get(1)?, message: row.get(2)?,
        })).map_err(|error| format!("read unbound chat refusals: {error}"))?;
        rows.collect::<Result<_, _>>().map_err(|error| format!("decode unbound chat refusals: {error}"))
    }

    pub(super) fn ack_refusal(&self, identity: &str, run_id: &str) -> Result<(), String> {
        self.conn.execute(
            "DELETE FROM unbound_chat_refusals WHERE identity = ?1 AND run_id = ?2",
            params![identity, run_id],
        ).map(|_| ()).map_err(|error| format!("acknowledge unbound chat refusal: {error}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::tests::{checkpoint_input, durable_record, journal};

    #[test]
    fn unbound_role_refusals_survive_restart_until_the_issuing_gateway_acknowledges() {
        let (dir, first) = journal();
        let refusal = UnboundChatRefusal {
            run_id: "role-run".into(), error_code: "session_role_unavailable".into(), message: "role disabled".into(),
        };
        first.store_refusal("issuer", &refusal).unwrap();
        first.store_refusal("issuer", &refusal).unwrap();
        drop(first);
        let reopened = ChatIngressJournal::open(dir.path().join("chat-sync.sqlite3")).unwrap();
        assert!(reopened.pending_refusals("other").unwrap().is_empty());
        reopened.ack_refusal("other", &refusal.run_id).unwrap();
        assert_eq!(reopened.pending_refusals("issuer").unwrap(), vec![refusal.clone()]);
        reopened.ack_refusal("issuer", &refusal.run_id).unwrap();
        reopened.ack_refusal("issuer", &refusal.run_id).unwrap();
        assert!(reopened.pending_refusals("issuer").unwrap().is_empty());
    }

    #[test]
    fn role_command_restart_restores_original_draft_and_immutable_post_until_outcome() {
        let (dir, first) = journal();
        let admit = |id: &str| RoleDraftOperation::Admit {
            request_json: "original request".into(), run_id: "role-run".into(), conversation_id: id.into(),
        };
        let post = |body: &str| RoleDraftOperation::RecordPost { run_id: "role-run".into(), post: body.into() };
        first.role_drafts("issuer", admit("draft-id")).unwrap();
        drop(first);
        let path = dir.path().join("chat-sync.sqlite3");
        let second = ChatIngressJournal::open(path.clone()).unwrap();
        let restored = second.role_drafts("issuer", admit("another-id")).unwrap().pop().unwrap();
        assert_eq!(restored.conversation_id, "draft-id");
        assert_eq!(restored.request_json, "original request");
        assert!(restored.post.is_none());
        assert!(second.role_drafts("other", RoleDraftOperation::Restore).unwrap().is_empty());
        second.role_drafts("issuer", post("original POST")).unwrap();
        second.role_drafts("issuer", post("original POST")).unwrap();
        assert!(second.role_drafts("issuer", post("different POST")).is_err());
        drop(second);
        let mut third = ChatIngressJournal::open(path.clone()).unwrap();
        let restored = third.role_drafts("issuer", RoleDraftOperation::Restore).unwrap().pop().unwrap();
        assert_eq!(restored.post.as_deref(), Some("original POST"));
        third.role_drafts("other", admit("another-id")).unwrap();
        third.store_refusal("other", &UnboundChatRefusal { run_id: "role-run".into(), error_code: "invalid_role".into(), message: "unavailable".into() }).unwrap();
        assert!(third.role_drafts("other", admit("another-id")).unwrap().is_empty());
        let seq = third.ensure_and_next_seq("issuer", "role-run", "draft-id").unwrap();
        drop(third);
        let mut fourth = ChatIngressJournal::open(path.clone()).unwrap();
        let mut input = checkpoint_input("terminal");
        input.run_id = "role-run".into();
        input.conversation_id = "draft-id".into();
        // Force failure after inserting the terminal, before the transaction commits.
        fourth.conn.execute_batch("CREATE TEMP TRIGGER fail_terminal BEFORE UPDATE OF next_seq ON ingress_runs BEGIN SELECT RAISE(ABORT,'fixture failure'); END;").unwrap();
        assert!(fourth.commit_checkpoint("issuer", &input, durable_record("issuer", &input, seq)).is_err());
        drop(fourth);
        let mut last = ChatIngressJournal::open(path).unwrap();
        let restored = last.role_drafts("issuer", admit("another-id")).unwrap().pop().unwrap();
        assert_eq!(restored.conversation_id, "draft-id");
        assert_eq!(restored.post.as_deref(), Some("original POST"));
        assert!(last.existing_terminal("issuer", "role-run").unwrap().is_none());
        last.commit_checkpoint("issuer", &input, durable_record("issuer", &input, seq)).unwrap();
        assert!(last.role_drafts("issuer", admit("another-id")).unwrap().is_empty());
    }
}
