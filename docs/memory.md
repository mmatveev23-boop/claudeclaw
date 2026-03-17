# Two-Layer Memory System

## Architecture

4 layers of memory:

1. **Session context** — Claude API context window (200k tokens)
2. **Layer 1** — `memories` SQLite table (compressed 120-char facts, FTS5, salience decay)
3. **Layer 2** — `conversation_history` SQLite table (full text up to 8k, 30 days, FTS5)
4. **pgvector** — Supabase semantic search (optional, for meaning-based recall)

## Layer 1: Summary Memory

- Compressed facts stored in `memories` table
- FTS5 full-text search with auto-sync triggers
- Salience decay (0.95 factor per interaction)
- Always injected as `[Memory]` block (top 3 bullets)

## Layer 2: Deep Conversation History

- Full messages stored in `conversation_history` table
- Content hash deduplication (first 64 chars)
- FTS5 search with fallback to recency
- Only injected on recall-intent detection as `[Deep History]` block
- Auto-cleanup after 30 days (configurable)

## Context Monitoring

Reads real token usage from Claude Code JSONL files:

| Threshold | Action |
|-----------|--------|
| >= 70% | Internal log |
| >= 80% | Silent auto-checkpoint |
| >= 85% | Auto-checkpoint + user notification |

## Recall Intent Detection

15+ patterns in Russian and English trigger Layer 2 injection.

## Commands

| Command | Description |
|---------|-------------|
| `/convolife` | Check context usage (native, reads JSONL) |
| `/recall <query>` | FTS search in conversation_history |
| `/checkpoint [tag]` | Save checkpoint with optional topic tag |
| `/forget <query>` | Delete matching entries from Layer 2 |
| `/export` | Export all memory as JSON file |
| `/stats` | Memory statistics |
| `/semantic <query>` | Semantic search via pgvector (if enabled) |

## Configuration

All parameters configurable via `.env`. See `.env.example`.

## Supabase Setup (pgvector)

1. Create a Supabase project
2. Run the SQL from `src/semantic.ts` comments to create the table and function
3. Set `ENABLE_SEMANTIC_SEARCH=true`, `SUPABASE_URL`, `SUPABASE_KEY` in `.env`
4. Optionally set `OPENAI_API_KEY` for embeddings
