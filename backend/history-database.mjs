import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

function ftsQuery(text) {
  return `"${text.replaceAll('"', '""')}"`;
}

export function sessionFingerprint(session) {
  const hash = createHash("sha256");
  hash.update(String(session.source || ""));
  hash.update("\u0000");
  hash.update(String(session.nativeId || ""));
  hash.update("\u0000");
  hash.update(String(session.title || ""));
  hash.update("\u0000");
  hash.update(String(session.cwd || ""));
  hash.update("\u0000");
  hash.update(String(session.updatedAt || 0));
  hash.update("\u0000");
  hash.update(String(session.sourcePath || ""));
  hash.update("\u0000");
  hash.update(String(session.hostThreadId || ""));
  hash.update("\u0000");
  hash.update(String(session.deepLink || ""));
  for (const message of session.messages || []) {
    hash.update("\u0001");
    hash.update(String(message.role || ""));
    hash.update("\u0002");
    hash.update(String(message.createdAt || 0));
    hash.update("\u0002");
    hash.update(String(message.content || ""));
  }
  return hash.digest("hex");
}

export function matchingExcerpt(content, query, maximum = 320) {
  const normalized = String(content || "").replace(/\s+/gu, " ").trim();
  const needle = query.trim();
  const matchAt = needle ? normalized.toLocaleLowerCase().indexOf(needle.toLocaleLowerCase()) : -1;
  if (normalized.length <= maximum) return normalized;
  const start = matchAt < 0 ? 0 : Math.max(0, Math.min(matchAt - 90, normalized.length - maximum));
  const excerpt = normalized.slice(start, start + maximum);
  return `${start > 0 ? "…" : ""}${excerpt}${start + maximum < normalized.length ? "…" : ""}`;
}

export const SUPPORTED_SOURCES = ["codex", "antigravity", "codebuddy", "claude-code"];

export class HistoryDatabase {
  constructor(databasePath) {
    mkdirSync(path.dirname(databasePath), { recursive: true });
    this.database = new DatabaseSync(databasePath);
    this.database.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        native_id TEXT NOT NULL,
        title TEXT NOT NULL,
        cwd TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        source_path TEXT NOT NULL,
        host_thread_id TEXT NOT NULL DEFAULT '',
        deep_link TEXT NOT NULL DEFAULT '',
        fingerprint TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        ordinal INTEGER NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        content,
        title,
        cwd,
        tokenize='trigram'
      );
      CREATE INDEX IF NOT EXISTS messages_session_idx ON messages(session_id, ordinal);
      CREATE INDEX IF NOT EXISTS sessions_updated_idx ON sessions(updated_at DESC);
    `);
    this.#ensureColumn("sessions", "host_thread_id", "TEXT NOT NULL DEFAULT ''");
    this.#ensureColumn("sessions", "deep_link", "TEXT NOT NULL DEFAULT ''");
    this.#ensureColumn("sessions", "fingerprint", "TEXT NOT NULL DEFAULT ''");
  }

  #ensureColumn(table, column, definition) {
    const columns = this.database.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some((item) => item.name === column)) {
      this.database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  #checkpointWal() {
    try {
      this.database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {
      // Another reader may momentarily hold the WAL; skip compaction until next refresh.
    }
  }

  replaceAll(sessions) {
    const insertSession = this.database.prepare(`
      INSERT INTO sessions(
        id, source, native_id, title, cwd, updated_at, source_path, host_thread_id, deep_link, fingerprint
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertMessage = this.database.prepare(`
      INSERT INTO messages(session_id, role, content, created_at, ordinal)
      VALUES (?, ?, ?, ?, ?)
    `);
    const insertFts = this.database.prepare(`
      INSERT INTO messages_fts(rowid, content, title, cwd) VALUES (?, ?, ?, ?)
    `);

    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.database.exec("DELETE FROM messages_fts; DELETE FROM messages; DELETE FROM sessions;");
      for (const session of sessions) {
        const fingerprint = sessionFingerprint(session);
        insertSession.run(
          session.id,
          session.source,
          session.nativeId,
          session.title,
          session.cwd,
          session.updatedAt,
          session.sourcePath,
          session.hostThreadId || "",
          session.deepLink || "",
          fingerprint,
        );
        session.messages.forEach((message, ordinal) => {
          const result = insertMessage.run(
            session.id,
            message.role,
            message.content,
            message.createdAt,
            ordinal,
          );
          insertFts.run(result.lastInsertRowid, message.content, session.title, session.cwd);
        });
      }
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
    this.#checkpointWal();
  }

  syncSessions(sessions) {
    const existingRows = this.database.prepare("SELECT id, fingerprint FROM sessions").all();
    const existingById = new Map(existingRows.map((row) => [row.id, row.fingerprint || ""]));
    const incomingIds = new Set();
    const toWrite = [];
    let unchanged = 0;

    for (const session of sessions) {
      incomingIds.add(session.id);
      const fingerprint = sessionFingerprint(session);
      if (existingById.has(session.id) && existingById.get(session.id) === fingerprint) {
        unchanged += 1;
        continue;
      }
      toWrite.push({ session, fingerprint, isUpdate: existingById.has(session.id) });
    }

    const toDelete = [];
    for (const id of existingById.keys()) {
      if (!incomingIds.has(id)) toDelete.push(id);
    }

    if (toWrite.length === 0 && toDelete.length === 0) {
      return { added: 0, updated: 0, removed: 0, unchanged };
    }

    const deleteFtsBySession = this.database.prepare(`
      DELETE FROM messages_fts WHERE rowid IN (SELECT id FROM messages WHERE session_id = ?)
    `);
    const deleteMessagesBySession = this.database.prepare("DELETE FROM messages WHERE session_id = ?");
    const deleteSession = this.database.prepare("DELETE FROM sessions WHERE id = ?");
    const insertSession = this.database.prepare(`
      INSERT INTO sessions(
        id, source, native_id, title, cwd, updated_at, source_path, host_thread_id, deep_link, fingerprint
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertMessage = this.database.prepare(`
      INSERT INTO messages(session_id, role, content, created_at, ordinal)
      VALUES (?, ?, ?, ?, ?)
    `);
    const insertFts = this.database.prepare(`
      INSERT INTO messages_fts(rowid, content, title, cwd) VALUES (?, ?, ?, ?)
    `);

    let added = 0;
    let updated = 0;
    this.database.exec("BEGIN IMMEDIATE");
    try {
      for (const id of toDelete) {
        deleteFtsBySession.run(id);
        deleteMessagesBySession.run(id);
        deleteSession.run(id);
      }
      for (const { session, fingerprint, isUpdate } of toWrite) {
        if (isUpdate) {
          deleteFtsBySession.run(session.id);
          deleteMessagesBySession.run(session.id);
          deleteSession.run(session.id);
          updated += 1;
        } else {
          added += 1;
        }
        insertSession.run(
          session.id,
          session.source,
          session.nativeId,
          session.title,
          session.cwd,
          session.updatedAt,
          session.sourcePath,
          session.hostThreadId || "",
          session.deepLink || "",
          fingerprint,
        );
        session.messages.forEach((message, ordinal) => {
          const result = insertMessage.run(
            session.id,
            message.role,
            message.content,
            message.createdAt,
            ordinal,
          );
          insertFts.run(result.lastInsertRowid, message.content, session.title, session.cwd);
        });
      }
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
    this.#checkpointWal();
    return { added, updated, removed: toDelete.length, unchanged };
  }

  stats() {
    return {
      sessions: Number(this.database.prepare("SELECT count(*) count FROM sessions").get().count),
      messages: Number(this.database.prepare("SELECT count(*) count FROM messages").get().count),
      bySource: this.database
        .prepare("SELECT source, count(*) count FROM sessions GROUP BY source ORDER BY source")
        .all()
        .map((row) => ({ source: row.source, count: Number(row.count) })),
    };
  }

  search(query, source = "all", limit = 50, offset = 0) {
    const pageSize = Math.max(1, Math.min(Number(limit) || 50, 101));
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const safeLimit = pageSize + safeOffset;
    const filter = SUPPORTED_SOURCES.includes(source) ? source : "all";
    const text = String(query || "").trim();
    let rows;

    if (!text) {
      rows = this.database.prepare(`
        SELECT s.*, m.role, m.content, m.created_at
        FROM sessions s
        LEFT JOIN messages m ON m.id = (
          SELECT id FROM messages WHERE session_id = s.id ORDER BY ordinal LIMIT 1
        )
        WHERE (? = 'all' OR s.source = ?)
        ORDER BY s.updated_at DESC
        LIMIT ?
      `).all(filter, filter, safeLimit);
    } else if ([...text].length < 3) {
      const pattern = `%${text.replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
      rows = this.database.prepare(`
        WITH hits AS (
          SELECT s.*, m.role, m.content, m.created_at, m.ordinal,
                 CASE WHEN m.content LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END content_priority
          FROM messages m
          JOIN sessions s ON s.id = m.session_id
          WHERE (? = 'all' OR s.source = ?)
            AND (m.content LIKE ? ESCAPE '\\' OR s.title LIKE ? ESCAPE '\\' OR s.cwd LIKE ? ESCAPE '\\')
        ), ranked AS (
          SELECT *, row_number() OVER (
            PARTITION BY id, role ORDER BY content_priority, ordinal
          ) role_rank FROM hits
        )
        SELECT * FROM ranked WHERE role_rank = 1
        ORDER BY updated_at DESC, ordinal
        LIMIT ?
      `).all(pattern, filter, filter, pattern, pattern, pattern, safeLimit * 2);
    } else {
      rows = this.database.prepare(`
        WITH hits AS (
          SELECT s.*, m.role, m.content, m.created_at, m.ordinal,
                 bm25(messages_fts, 1.0, 5.0, 2.0) rank,
                 CASE WHEN instr(lower(m.content), lower(?)) > 0 THEN 0 ELSE 1 END content_priority
          FROM messages_fts
          JOIN messages m ON m.id = messages_fts.rowid
          JOIN sessions s ON s.id = m.session_id
          WHERE messages_fts MATCH ? AND (? = 'all' OR s.source = ?)
        ), ranked AS (
          SELECT *, row_number() OVER (
            PARTITION BY id, role ORDER BY content_priority, rank, ordinal
          ) role_rank FROM hits
        )
        SELECT * FROM ranked WHERE role_rank = 1
        ORDER BY rank, updated_at DESC, ordinal
        LIMIT ?
      `).all(text, ftsQuery(text), filter, filter, safeLimit * 2);
    }

    const unique = new Map();
    for (const row of rows) {
      let result = unique.get(row.id);
      if (!result) {
        if (unique.size >= safeLimit) continue;
        result = {
          id: row.id,
          source: row.source,
          nativeId: row.native_id,
          title: row.title,
          cwd: row.cwd,
          updatedAt: Number(row.updated_at),
          role: row.role || "",
          snippet: matchingExcerpt(row.content, text),
          messageAt: Number(row.created_at || row.updated_at),
          hostThreadId: row.host_thread_id,
          deepLink: row.deep_link,
          matches: [],
        };
        unique.set(row.id, result);
      }
      if (text && row.content?.toLocaleLowerCase().includes(text.toLocaleLowerCase())) {
        result.matches.push({
          role: row.role,
          snippet: matchingExcerpt(row.content, text),
          messageAt: Number(row.created_at || row.updated_at),
        });
      }
    }
    return [...unique.values()].slice(safeOffset);
  }

  getSession(id) {
    const session = this.database.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
    if (!session) return null;
    const messages = this.database
      .prepare("SELECT role, content, created_at FROM messages WHERE session_id = ? ORDER BY ordinal")
      .all(id)
      .map((row) => ({ role: row.role, content: row.content, createdAt: Number(row.created_at) }));
    return {
      id: session.id,
      source: session.source,
      nativeId: session.native_id,
      title: session.title,
      cwd: session.cwd,
      updatedAt: Number(session.updated_at),
      sourcePath: session.source_path,
      hostThreadId: session.host_thread_id,
      deepLink: session.deep_link,
      messages,
    };
  }

  close() {
    this.database.close();
  }
}
