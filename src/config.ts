import dotenv from 'dotenv';
dotenv.config();

function envBool(key: string, fallback: boolean): boolean {
  const v = process.env[key];
  if (v === undefined) return fallback;
  return v === 'true' || v === '1';
}

function envNum(key: string, fallback: number): number {
  const v = process.env[key];
  if (v === undefined) return fallback;
  const n = parseFloat(v);
  return isNaN(n) ? fallback : n;
}

function envStr(key: string, fallback: string): string {
  return process.env[key] ?? fallback;
}

export const MEMORY_CONFIG = {
  // Feature flags
  enableAutoCheckpoint: envBool('ENABLE_AUTO_CHECKPOINT', true),
  enableDeepHistory: envBool('ENABLE_DEEP_HISTORY', true),
  enableMemoryDebug: envBool('ENABLE_MEMORY_DEBUG', false),
  enableSemanticSearch: envBool('ENABLE_SEMANTIC_SEARCH', false),

  // Context thresholds
  thresholdWarn: envNum('MEMORY_THRESHOLD_WARN', 0.70),
  thresholdCheckpoint: envNum('MEMORY_THRESHOLD_CHECKPOINT', 0.80),
  thresholdNewChat: envNum('MEMORY_THRESHOLD_NEW_CHAT', 0.85),

  // Limits
  maxContextTokens: envNum('MEMORY_MAX_CONTEXT_TOKENS', 200000),
  maxDeepHistoryTokens: envNum('MEMORY_MAX_DEEP_HISTORY_TOKENS', 2000),
  maxRetrievedChunks: envNum('MEMORY_MAX_RETRIEVED_CHUNKS', 5),
  historyKeepDays: envNum('MEMORY_HISTORY_KEEP_DAYS', 30),

  // Max content length for Layer 2
  maxContentLength: 8000,

  // Paths
  sqliteDbPath: envStr('SQLITE_DB_PATH', './data/claudeclaw.db'),

  // Supabase
  supabaseUrl: envStr('SUPABASE_URL', ''),
  supabaseKey: envStr('SUPABASE_KEY', ''),
};

export const BOT_CONFIG = {
  telegramToken: envStr('TELEGRAM_BOT_TOKEN', ''),
  anthropicApiKey: envStr('ANTHROPIC_API_KEY', ''),
  claudeModel: envStr('CLAUDE_MODEL', 'claude-sonnet-4-20250514'),
};
