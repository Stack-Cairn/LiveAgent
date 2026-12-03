use super::*;

impl ChatIngressJournal {
    pub(super) fn migrate(&mut self) -> Result<(), String> {
        let tx = self
            .conn
            .transaction()
            .map_err(|error| format!("begin gateway chat ingress migration failed: {error}"))?;
        let version = tx
            .query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))
            .map_err(|error| format!("read gateway chat ingress schema version failed: {error}"))?;
        if version > CHAT_INGRESS_DB_SCHEMA_VERSION {
            return Err(format!(
                "gateway chat ingress schema version {version} is newer than supported {CHAT_INGRESS_DB_SCHEMA_VERSION}"
            ));
        }
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS ingress_runs (
                identity TEXT NOT NULL,
                run_id TEXT NOT NULL,
                conversation_id TEXT NOT NULL,
                next_seq INTEGER NOT NULL,
                acked_through INTEGER NOT NULL DEFAULT 0,
                terminal_committed INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY(identity, run_id)
             );
             CREATE TABLE IF NOT EXISTS unbound_chat_refusals (
                identity TEXT NOT NULL,
                run_id TEXT NOT NULL,
                error_code TEXT NOT NULL,
                message TEXT NOT NULL,
                PRIMARY KEY(identity, run_id)
             );
             CREATE TABLE IF NOT EXISTS unbound_chat_commands (
                identity TEXT NOT NULL, run_id TEXT NOT NULL, request_json TEXT NOT NULL,
                conversation_id TEXT NOT NULL, post TEXT, PRIMARY KEY(identity, run_id)
             );
             CREATE TRIGGER IF NOT EXISTS settle_refused_role_command AFTER INSERT ON unbound_chat_refusals
             BEGIN DELETE FROM unbound_chat_commands WHERE identity=NEW.identity AND run_id=NEW.run_id; END;
             DROP TRIGGER IF EXISTS settle_accepted_role_command;
             CREATE TABLE IF NOT EXISTS ingress_records (
                identity TEXT NOT NULL,
                run_id TEXT NOT NULL,
                conversation_id TEXT NOT NULL,
                seq INTEGER NOT NULL,
                kind TEXT NOT NULL,
                event_json TEXT,
                worker_id TEXT,
                covers_through_seq INTEGER,
                revision INTEGER,
                compressed_projection BLOB,
                uncompressed_bytes INTEGER,
                sha256 TEXT,
                content_complete INTEGER,
                history_required INTEGER,
                terminal_state TEXT,
                error_code TEXT,
                error_message TEXT,
                stored_bytes INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                PRIMARY KEY(identity, run_id, seq),
                FOREIGN KEY(identity, run_id) REFERENCES ingress_runs(identity, run_id) ON DELETE CASCADE
             );
             CREATE TRIGGER IF NOT EXISTS settle_terminal_role_command AFTER INSERT ON ingress_records WHEN NEW.kind='terminal'
             BEGIN DELETE FROM unbound_chat_commands WHERE identity=NEW.identity AND run_id=NEW.run_id AND conversation_id=NEW.conversation_id; END;
             CREATE INDEX IF NOT EXISTS idx_ingress_records_pending
                ON ingress_records(identity, run_id, seq);
             PRAGMA user_version = 1;",
        )
        .map_err(|error| format!("migrate gateway chat ingress journal failed: {error}"))?;
        let has_terminal_committed_at = {
            let mut statement = tx
                .prepare("PRAGMA table_info(ingress_runs)")
                .map_err(|error| format!("inspect gateway chat ingress schema failed: {error}"))?;
            let columns = statement
                .query_map([], |row| row.get::<_, String>(1))
                .map_err(|error| format!("read gateway chat ingress columns failed: {error}"))?;
            columns
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| format!("decode gateway chat ingress columns failed: {error}"))?
                .iter()
                .any(|column| column == "terminal_committed_at")
        };
        if !has_terminal_committed_at {
            tx.execute_batch("ALTER TABLE ingress_runs ADD COLUMN terminal_committed_at INTEGER;")
                .map_err(|error| format!("migrate gateway terminal retention failed: {error}"))?;
        }
        tx.execute_batch("PRAGMA user_version = 2;")
            .map_err(|error| {
                format!("update gateway chat ingress schema version failed: {error}")
            })?;
        tx.execute(
            "DELETE FROM ingress_records WHERE kind IN ('delta', 'heartbeat')",
            [],
        )
        .map_err(|error| format!("remove legacy durable gateway chat deltas failed: {error}"))?;
        cleanup_inactive_running_checkpoints(&tx, now_unix_seconds(), &HashSet::new())?;
        cleanup_retained_terminals(&tx, now_unix_seconds())?;
        tx.commit()
            .map_err(|error| format!("commit gateway chat ingress migration failed: {error}"))
    }
}
