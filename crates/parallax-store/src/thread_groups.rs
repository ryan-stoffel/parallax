//! Thread groups (0109, PLX-1681): named groups of threads, in the user's order, each holding its
//! threads in order. A thread is in at most one group, and leaves it when the thread is deleted.

use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension, params};
use uuid::Uuid;

use crate::error::StoreError;
use crate::{Store, ids, timestamp};

/// A thread group's row, with its threads in order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadGroup {
    pub id: Uuid,
    pub name: String,
    pub threads: Vec<Uuid>,
    pub created_at: Timestamp,
}

/// Group `group`'s threads, in order.
fn members(conn: &Connection, group: Uuid) -> Result<Vec<Uuid>, StoreError> {
    ids(
        &mut conn.prepare(
            "SELECT thread_id FROM thread_group_members WHERE group_id = ?1 ORDER BY position",
        )?,
        params![group.to_string()],
    )
}

/// Every group's id, in order.
fn group_ids(conn: &Connection) -> Result<Vec<Uuid>, StoreError> {
    ids(
        &mut conn.prepare("SELECT id FROM thread_groups ORDER BY position, id")?,
        [],
    )
}

/// `list` with `items` taken out, then put back together at `index`, or last when that is absent
/// or past the end.
fn place<T: PartialEq + Copy>(list: &mut Vec<T>, items: &[T], index: Option<usize>) {
    list.retain(|kept| !items.contains(kept));
    let at = index.map_or(list.len(), |index| index.min(list.len()));
    list.splice(at..at, items.iter().copied());
}

impl Store {
    /// Every thread group, in order.
    ///
    /// # Errors
    ///
    /// A database error, or an error if a stored id or time is corrupt.
    pub fn thread_groups(&self) -> Result<Vec<ThreadGroup>, StoreError> {
        let rows: Vec<(String, String, String)> = self
            .conn
            .prepare_cached("SELECT id, name, created_at FROM thread_groups ORDER BY position, id")?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
            .collect::<Result<_, _>>()?;
        rows.into_iter()
            .map(|(id, name, created)| {
                let id = Uuid::parse_str(&id)?;
                Ok(ThreadGroup {
                    id,
                    name,
                    threads: members(&self.conn, id)?,
                    created_at: timestamp::parse(&created)?,
                })
            })
            .collect()
    }

    /// Group `id`'s name, or `None` when there is no such group.
    ///
    /// # Errors
    ///
    /// A database error.
    pub fn thread_group_name(&self, id: Uuid) -> Result<Option<String>, StoreError> {
        Ok(self
            .conn
            .prepare_cached("SELECT name FROM thread_groups WHERE id = ?1")?
            .query_row(params![id.to_string()], |row| row.get(0))
            .optional()?)
    }

    /// Makes group `id`, named `name`, last among the groups.
    ///
    /// # Errors
    ///
    /// A database error, as when `id` is taken.
    pub fn add_thread_group(&self, id: Uuid, name: &str) -> Result<(), StoreError> {
        self.conn
            .prepare_cached(
                "INSERT INTO thread_groups (id, name, position, created_at)
                 VALUES (?1, ?2, (SELECT COALESCE(MAX(position), -1) + 1 FROM thread_groups), ?3)",
            )?
            .execute(params![id.to_string(), name, timestamp::now()])?;
        Ok(())
    }

    /// Renames group `id`. Returns whether its name changed.
    ///
    /// # Errors
    ///
    /// A database error.
    pub fn rename_thread_group(&self, id: Uuid, name: &str) -> Result<bool, StoreError> {
        let changed = self.conn.execute(
            "UPDATE thread_groups SET name = ?2 WHERE id = ?1 AND name != ?2",
            params![id.to_string(), name],
        )?;
        Ok(changed > 0)
    }

    /// Moves group `id` to `index` among the groups, or last when that is past the end. Returns
    /// whether the order changed.
    ///
    /// # Errors
    ///
    /// A database error, or an error if a stored id is corrupt.
    pub fn move_thread_group(&mut self, id: Uuid, index: usize) -> Result<bool, StoreError> {
        let tx = self.conn.savepoint()?;
        let before = group_ids(&tx)?;
        let mut order = before.clone();
        place(&mut order, &[id], Some(index));
        for (position, group) in order.iter().enumerate() {
            tx.execute(
                "UPDATE thread_groups SET position = ?2 WHERE id = ?1",
                params![group.to_string(), position],
            )?;
        }
        tx.commit()?;
        Ok(order != before)
    }

    /// Deletes group `id`, leaving its threads in no group. Returns whether it existed.
    ///
    /// # Errors
    ///
    /// A database error.
    pub fn delete_thread_group(&self, id: Uuid) -> Result<bool, StoreError> {
        let deleted = self.conn.execute(
            "DELETE FROM thread_groups WHERE id = ?1",
            params![id.to_string()],
        )?;
        Ok(deleted > 0)
    }

    /// Puts `threads` in group `group` at `index` among its other threads, or last when `index`
    /// is `None` or past the end, each leaving the group it was in. With no `group`, takes them
    /// out of their groups. The threads and the group must exist.
    ///
    /// # Errors
    ///
    /// A database error, as for a thread or group that doesn't exist, or an error if a stored id
    /// is corrupt.
    pub fn set_thread_group(
        &mut self,
        threads: &[Uuid],
        group: Option<Uuid>,
        index: Option<usize>,
    ) -> Result<(), StoreError> {
        let tx = self.conn.savepoint()?;
        for thread in threads {
            tx.execute(
                "DELETE FROM thread_group_members WHERE thread_id = ?1",
                params![thread.to_string()],
            )?;
        }
        if let Some(group) = group {
            let mut order = members(&tx, group)?;
            place(&mut order, threads, index);
            for (position, thread) in order.iter().enumerate() {
                tx.execute(
                    "INSERT INTO thread_group_members (thread_id, group_id, position)
                     VALUES (?1, ?2, ?3)
                     ON CONFLICT (thread_id) DO UPDATE SET position = excluded.position",
                    params![thread.to_string(), group.to_string(), position],
                )?;
            }
        }
        tx.commit()?;
        Ok(())
    }
}
