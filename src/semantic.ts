import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { MEMORY_CONFIG } from './config';
import { HistoryRow } from './db';

let supabase: SupabaseClient | null = null;

function getSupabase(): SupabaseClient | null {
  if (!MEMORY_CONFIG.enableSemanticSearch) return null;
  if (!MEMORY_CONFIG.supabaseUrl || !MEMORY_CONFIG.supabaseKey) return null;

  if (!supabase) {
    supabase = createClient(MEMORY_CONFIG.supabaseUrl, MEMORY_CONFIG.supabaseKey);
  }
  return supabase;
}

// ─── Supabase table schema (run once via SQL editor):
//
// CREATE EXTENSION IF NOT EXISTS vector;
//
// CREATE TABLE memory_embeddings (
//   id BIGSERIAL PRIMARY KEY,
//   chat_id TEXT NOT NULL,
//   source_type TEXT NOT NULL CHECK(source_type IN ('memory', 'history')),
//   source_id INTEGER NOT NULL,
//   content TEXT NOT NULL,
//   embedding VECTOR(1536),
//   created_at TIMESTAMPTZ DEFAULT NOW()
// );
//
// CREATE INDEX ON memory_embeddings USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);
//
// CREATE OR REPLACE FUNCTION match_memories(
//   query_embedding VECTOR(1536),
//   match_chat_id TEXT,
//   match_count INT DEFAULT 5
// )
// RETURNS TABLE (
//   id BIGINT,
//   source_type TEXT,
//   source_id INTEGER,
//   content TEXT,
//   similarity FLOAT
// )
// LANGUAGE plpgsql
// AS $$
// BEGIN
//   RETURN QUERY
//   SELECT
//     me.id,
//     me.source_type,
//     me.source_id,
//     me.content,
//     1 - (me.embedding <=> query_embedding) AS similarity
//   FROM memory_embeddings me
//   WHERE me.chat_id = match_chat_id
//   ORDER BY me.embedding <=> query_embedding
//   LIMIT match_count;
// END;
// $$;

// ─── Generate embedding using Anthropic ───

async function generateEmbedding(text: string): Promise<number[] | null> {
  // Use Supabase's built-in embedding or external API
  // For now, use a simple hash-based approach as placeholder
  // In production, replace with OpenAI embeddings API or Voyage AI
  try {
    const response = await fetch('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.OPENAI_API_KEY ?? ''}`,
      },
      body: JSON.stringify({
        model: 'text-embedding-3-small',
        input: text.slice(0, 8000),
      }),
    });

    if (!response.ok) return null;
    const data = await response.json();
    return data.data?.[0]?.embedding ?? null;
  } catch {
    return null;
  }
}

// ─── Store embedding ───

export async function storeEmbedding(
  chatId: string,
  sourceType: 'memory' | 'history',
  sourceId: number,
  content: string,
): Promise<boolean> {
  const client = getSupabase();
  if (!client) return false;

  const embedding = await generateEmbedding(content);
  if (!embedding) return false;

  const { error } = await client.from('memory_embeddings').insert({
    chat_id: chatId,
    source_type: sourceType,
    source_id: sourceId,
    content: content.slice(0, 8000),
    embedding,
  });

  return !error;
}

// ─── Semantic search ───

export async function semanticSearch(
  chatId: string,
  query: string,
  limit = 5,
): Promise<SemanticResult[]> {
  const client = getSupabase();
  if (!client) return [];

  const embedding = await generateEmbedding(query);
  if (!embedding) return [];

  const { data, error } = await client.rpc('match_memories', {
    query_embedding: embedding,
    match_chat_id: chatId,
    match_count: limit,
  });

  if (error || !data) return [];
  return data as SemanticResult[];
}

// ─── Batch index existing data ───

export async function indexExistingData(
  chatId: string,
  memories: { id: number; content: string }[],
  history: HistoryRow[],
): Promise<{ indexed: number; failed: number }> {
  let indexed = 0;
  let failed = 0;

  for (const m of memories) {
    const ok = await storeEmbedding(chatId, 'memory', m.id, m.content);
    if (ok) indexed++;
    else failed++;
  }

  for (const h of history) {
    const ok = await storeEmbedding(chatId, 'history', h.id, h.content);
    if (ok) indexed++;
    else failed++;
  }

  return { indexed, failed };
}

export interface SemanticResult {
  id: number;
  source_type: 'memory' | 'history';
  source_id: number;
  content: string;
  similarity: number;
}
