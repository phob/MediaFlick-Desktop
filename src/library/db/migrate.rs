use rusqlite::{Connection, Transaction, TransactionBehavior};

use super::OpenError;
use super::development;
use super::schema::{SCHEMA, SCHEMA_V24_ADDITIONS, SCHEMA_V25_ADDITIONS, SCHEMA_V26_ADDITIONS};

pub const SCHEMA_VERSION: i32 = 26;

pub(super) const FIRST_RELEASED_SCHEMA: i32 = 23;

pub(super) type Migration = fn(&Transaction<'_>) -> rusqlite::Result<()>;

pub(super) const MIGRATIONS: &[Migration] = &[migrate_23_to_24, migrate_24_to_25, migrate_25_to_26];

const _: () = assert!(
    MIGRATIONS.len() as i32 == SCHEMA_VERSION - FIRST_RELEASED_SCHEMA,
    "a SCHEMA_VERSION bump adds exactly one step to MIGRATIONS"
);

pub(super) fn user_version(connection: &Connection) -> rusqlite::Result<i32> {
    connection.query_row("PRAGMA user_version", [], |row| row.get(0))
}

pub(super) fn refuse_newer(connection: &Connection) -> Result<(), OpenError> {
    let version = user_version(connection)?;
    if version > SCHEMA_VERSION {
        return Err(OpenError::NewerSchema { found: version });
    }
    Ok(())
}

pub(super) fn migrate(connection: &Connection) -> Result<(), OpenError> {
    migrate_with(connection, MIGRATIONS)
}

pub(super) fn migrate_with(
    connection: &Connection,
    migrations: &[Migration],
) -> Result<(), OpenError> {
    let version = user_version(connection)?;
    let target = FIRST_RELEASED_SCHEMA
        + i32::try_from(migrations.len()).map_err(|_| OpenError::NewerSchema { found: version })?;
    if version == target {
        return Ok(());
    }
    if version > target {
        return Err(OpenError::NewerSchema { found: version });
    }
    if version >= FIRST_RELEASED_SCHEMA {
        return upgrade(connection, version, migrations, target);
    }
    if version != 0 {
        tracing::info!(
            target: "library.db",
            version,
            "recreating the development library database at schema {target}"
        );
    }
    change_schema(connection, target, |transaction| {
        if version == 0 {
            create(transaction)
        } else {
            development::recreate(transaction, version)
        }
    })
    .map_err(|error| migration_error(version, version..target, error))?;
    tracing::debug!(target: "library.db", version = target, "library schema ready");
    Ok(())
}

fn migration_error(from: i32, step: std::ops::Range<i32>, error: rusqlite::Error) -> OpenError {
    if matches!(
        error.sqlite_error_code(),
        Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked)
    ) {
        return OpenError::Sqlite(error);
    }
    OpenError::Migration { from, step, error }
}

fn upgrade(
    connection: &Connection,
    from: i32,
    migrations: &[Migration],
    to: i32,
) -> Result<(), OpenError> {
    let steps = usize::try_from(from - FIRST_RELEASED_SCHEMA)
        .ok()
        .and_then(|first| migrations.get(first..))
        .ok_or(OpenError::NewerSchema { found: from })?;
    let mut running = from..to;
    change_schema(connection, to, |transaction| {
        for (version, step) in (from..).zip(steps) {
            running = version..version + 1;
            step(transaction)?;
        }
        running = from..to;
        Ok(())
    })
    .map_err(|error| migration_error(from, running, error))?;
    tracing::info!(target: "library.db", from, to, "library schema migrated {from} → {to}");
    Ok(())
}

pub(super) fn create(transaction: &Transaction<'_>) -> rusqlite::Result<()> {
    transaction.execute_batch(SCHEMA)?;
    transaction.execute_batch(SCHEMA_V24_ADDITIONS)?;
    transaction.execute_batch(SCHEMA_V25_ADDITIONS)?;
    transaction.execute_batch(SCHEMA_V26_ADDITIONS)?;
    transaction.execute_batch(&super::super::sort_indexes())
}

fn migrate_23_to_24(transaction: &Transaction<'_>) -> rusqlite::Result<()> {
    transaction.execute_batch(SCHEMA_V24_ADDITIONS)?;
    transaction.execute_batch(super::schema::V24_BACKFILL_SQL)
}

fn migrate_24_to_25(transaction: &Transaction<'_>) -> rusqlite::Result<()> {
    transaction.execute_batch(SCHEMA_V25_ADDITIONS)
}

fn migrate_25_to_26(transaction: &Transaction<'_>) -> rusqlite::Result<()> {
    transaction.execute_batch(SCHEMA_V26_ADDITIONS)?;
    transaction.execute_batch("ANALYZE;")
}

fn change_schema(
    connection: &Connection,
    to: i32,
    change: impl FnOnce(&Transaction<'_>) -> rusqlite::Result<()>,
) -> rusqlite::Result<()> {
    connection.pragma_update(None, "foreign_keys", "OFF")?;
    let result = (|| {
        let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
        change(&transaction)?;
        check_integrity(&transaction)?;
        transaction.pragma_update(None, "user_version", to)?;
        transaction.commit()
    })();
    let restored = connection.pragma_update(None, "foreign_keys", "ON");
    result.and(restored)
}

fn check_integrity(connection: &Connection) -> rusqlite::Result<()> {
    let broken = {
        let mut statement = connection.prepare("PRAGMA foreign_key_check")?;
        statement
            .query_map([], |row| {
                Ok(format!(
                    "{} row {} has no {}",
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<i64>>(1)?
                        .map_or_else(|| "?".to_owned(), |rowid| rowid.to_string()),
                    row.get::<_, String>(2)?
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    if !broken.is_empty() {
        return Err(integrity_error(
            rusqlite::ffi::SQLITE_CONSTRAINT,
            format!("broken foreign keys: {}", broken.join("; ")),
        ));
    }
    let report = {
        let mut statement = connection.prepare("PRAGMA quick_check")?;
        statement
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    if report != ["ok"] {
        return Err(integrity_error(
            rusqlite::ffi::SQLITE_CORRUPT,
            format!("quick_check: {}", report.join("; ")),
        ));
    }
    Ok(())
}

fn integrity_error(code: std::ffi::c_int, message: String) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(code), Some(message))
}
