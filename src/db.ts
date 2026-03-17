import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { MEMORY_CONFIG } from './config';

let db: Database.Database;

export function getDb(): Database.Database {
  if (db) return db;

  const dbPath = path.resolve(MEMORY_CONFIG.sqliteDbPath);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  initTables();
  return db;
}

function initTables() {
  // Layer 1 — Summary Memory
  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      content TEXT NOT NULL,
      topic_key TEXT,
      salience REAL NOT NULL DEFAULT 1.0,
      tags TEXT DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  // Layer 1 FTS5
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts
    USING fts5(content, topic_key, tags, content='memories', content_rowid='id');
  `);

  // Layer 1 FTS triggers
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
      INSERT INTO memories_fts(rowid, content, topic_key, tags)
      VALUES (new.id, new.content, new.topic_key, new.tags);
    END;
  `);
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, content, topic_key, tags)
      VALUES ('delete', old.id, old.content, old.topic_key, old.tags);
    END;
  `);
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, content, topic_key, tags)
      VALUES ('delete', old.id, old.content, old.topic_key, old.tags);
      INSERT INTO memories_fts(rowid, content, topic_key, tags)
      VALUES (new.id, new.content, new.topic_key, new.tags);
    END;
  `);

  // Layer 2 — Deep Conversation History
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversation_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      session_id TEXT,
      role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);

  // Layer 2 FTS5
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS conversation_history_fts
    USING fts5(content, content='conversation_history', content_rowid='id');
  `);

  // Layer 2 FTS triggers
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS ch_ai AFTER INSERT ON conversation_history BEGIN
      INSERT INTO conversation_history_fts(rowid, content)
      VALUES (new.id, new.content);
    END;
  `);
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS ch_ad AFTER DELETE ON conversation_history BEGIN
      INSERT INTO conversation_history_fts(conversation_history_fts, rowid, content)
      VALUES ('delete', old.id, old.content);
    END;
  `);
}

// ─── Layer 1: Summary Memory ───

export function saveMemory(chatId: string, content: string, topicKey?: string, salience = 1.0, tags = ''): number {
  const now = Date.now();
  const stmt = getDb().prepare(`
    INSERT INTO memories (chat_id, content, topic_key, salience, tags, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const result = stmt.run(chatId, content.slice(0, 120), topicKey ?? null, salience, tags, now, now);
  return result.lastInsertRowid as number;
}

export function searchMemories(chatId: string, query: string, limit = 3): MemoryRow[] {
  const ftsQuery = query.replace(/[^\p{L}\p{N}\s]/gu, '').trim();
  if (!ftsQuery) return getRecentMemories(chatId, limit);

  const stmt = getDb().prepare(`
    SELECT m.* FROM memories m
    JOIN memories_fts f ON m.id = f.rowid
    WHERE f.memories_fts MATCH ? AND m.chat_id = ?
    ORDER BY m.salience DESC, m.created_at DESC
    LIMIT ?
  `);
  const results = stmt.all(ftsQuery, chatId, limit) as MemoryRow[];
  return results.length > 0 ? results : getRecentMemories(chatId, limit);
}

export function getRecentMemories(chatId: string, limit = 3): MemoryRow[] {
  return getDb().prepare(`
    SELECT * FROM memories WHERE chat_id = ?
    ORDER BY salience DESC, created_at DESC LIMIT ?
  `).all(chatId, limit) as MemoryRow[];
}

export function decayMemories(chatId: string, factor = 0.95): void {
  getDb().prepare(`
    UPDATE memories SET salience = salience * ?, updated_at = ?
    WHERE chat_id = ? AND salience > 0.1
  `).run(factor, Date.now(), chatId);
}

// ─── Layer 2: Deep Conversation History ───

export function saveMessage(chatId: string, sessionId: string | null, role: 'user' | 'assistant', content: string): number | null {
  const trimmed = content.slice(0, MEMORY_CONFIG.maxContentLength);
  const hash = trimmed.slice(0, 64);

  // Deduplicate
  const existing = getDb().prepare(`
    SELECT id FROM conversation_history WHERE chat_id = ? AND content_hash = ? AND role = ?
    ORDER BY created_at DESC LIMIT 1
  `).get(chatId, hash, role) as { id: number } | undefined;
  if (existing) return null;

  const stmt = getDb().prepare(`
    INSERT INTO conversation_history (chat_id, session_id, role, content, content_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const result = stmt.run(chatId, sessionId, role, trimmed, hash, Date.now());
  return result.lastInsertRowid as number;
}

export function searchHistory(chatId: string, query: string, limit?: number): HistoryRow[] {
  const maxChunks = limit ?? MEMORY_CONFIG.maxRetrievedChunks;
  const ftsQuery = query.replace(/[^\p{L}\p{N}\s]/gu, '').trim();

  if (!ftsQuery) return getRecentHistory(chatId, maxChunks);

  const stmt = getDb().prepare(`
    SELECT h.* FROM conversation_history h
    JOIN conversation_history_fts f ON h.id = f.rowid
    WHERE f.conversation_history_fts MATCH ? AND h.chat_id = ?
    ORDER BY h.created_at DESC
    LIMIT ?
  `);
  const results = stmt.all(ftsQuery, chatId, maxChunks) as HistoryRow[];
  return results.length > 0 ? results : getRecentHistory(chatId, maxChunks);
}

export function getRecentHistory(chatId: string, limit = 5): HistoryRow[] {
  return getDb().prepare(`
    SELECT * FROM conversation_history WHERE chat_id = ?
    ORDER BY created_at DESC LIMIT ?
  `).all(chatId, limit) as HistoryRow[];
}

export function deleteHistoryByIds(chatId: string, ids: number[]): number {
  if (ids.length === 0) return 0;
  const placeholders = ids.map(() => '?').join(',');
  const stmt = getDb().prepare(`
    DELETE FROM conversation_history WHERE chat_id = ? AND id IN (${placeholders})
  `);
  const result = stmt.run(chatId, ...ids);
  return result.changes;
}

export function deleteHistoryByQuery(chatId: string, query: string): number {
  const rows = searchHistory(chatId, query, 50);
  if (rows.length === 0) return 0;
  return deleteHistoryByIds(chatId, rows.map(r => r.id));
}

export function cleanupOldHistory(): number {
  const cutoff = Date.now() - MEMORY_CONFIG.historyKeepDays * 24 * 60 * 60 * 1000;
  const result = getDb().prepare(`
    DELETE FROM conversation_history WHERE created_at < ?
  `).run(cutoff);
  return result.changes;
}

export function getHistoryStats(chatId: string): { totalMessages: number; oldestDate: number | null; newestDate: number | null } {
  const row = getDb().prepare(`
    SELECT COUNT(*) as total, MIN(created_at) as oldest, MAX(created_at) as newest
    FROM conversation_history WHERE chat_id = ?
  `).get(chatId) as { total: number; oldest: number | null; newest: number | null };
  return { totalMessages: row.total, oldestDate: row.oldest, newestDate: row.newest };
}

// ─── Export ───

export function exportAllData(chatId: string): ExportData {
  const memories = getDb().prepare('SELECT * FROM memories WHERE chat_id = ? ORDER BY created_at').all(chatId) as MemoryRow[];
  const history = getDb().prepare('SELECT * FROM conversation_history WHERE chat_id = ? ORDER BY created_at').all(chatId) as HistoryRow[];
  return {
    version: '1.0',
    exportedAt: new Date().toISOString(),
    chatId,
    memories,
    conversationHistory: history,
  };
}

// ─── Types ───

export interface MemoryRow {
  id: number;
  chat_id: string;
  content: string;
  topic_key: string | null;
  salience: number;
  tags: string;
  created_at: number;
  updated_at: number;
}

export interface HistoryRow {
  id: number;
  chat_id: string;
  session_id: string | null;
  role: 'user' | 'assistant';
  content: string;
  content_hash: string;
  created_at: number;
}

export interface ExportData {
  version: string;
  exportedAt: string;
  chatId: string;
  memories: MemoryRow[];
  conversationHistory: HistoryRow[];
}
