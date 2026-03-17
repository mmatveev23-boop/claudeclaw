import fs from 'fs';
import path from 'path';
import { MEMORY_CONFIG } from './config';
import {
  saveMemory,
  saveMessage,
  searchHistory,
  getRecentMemories,
  getRecentHistory,
  HistoryRow,
} from './db';

// ─── Recall Intent Detection ───

const RECALL_PATTERNS = [
  // Russian
  /что мы решили/i,
  /помнишь как/i,
  /напомни/i,
  /ранее/i,
  /до этого/i,
  /мы обсуждали/i,
  /мы говорили/i,
  /в прошлый раз/i,
  /что было/i,
  /как мы договорились/i,
  /ты сказал/i,
  /ты говорил/i,
  // English
  /what did we decide/i,
  /you said/i,
  /remind me/i,
  /we discussed/i,
  /earlier you/i,
  /last time/i,
  /we talked about/i,
  /do you remember/i,
  /previously/i,
];

export function detectRecallIntent(text: string): boolean {
  return RECALL_PATTERNS.some(p => p.test(text));
}

// ─── Layer 2: Save Message to History ───

export function saveMessageToHistory(
  chatId: string,
  sessionId: string | null,
  role: 'user' | 'assistant',
  content: string,
): void {
  if (!MEMORY_CONFIG.enableDeepHistory) return;
  saveMessage(chatId, sessionId, role, content);
}

// ─── Build Deep History Context ───

export function buildDeepHistoryContext(chatId: string, query: string): string {
  if (!MEMORY_CONFIG.enableDeepHistory) return '';

  const chunks = searchHistory(chatId, query);
  if (chunks.length === 0) return '';

  const lines = chunks
    .sort((a, b) => a.created_at - b.created_at)
    .map(c => {
      const date = new Date(c.created_at).toISOString().slice(0, 16);
      return `[${date}] ${c.role}: ${c.content.slice(0, 500)}`;
    });

  const joined = lines.join('\n');
  // Rough token estimate: 1 token ≈ 4 chars
  const maxChars = MEMORY_CONFIG.maxDeepHistoryTokens * 4;
  const trimmed = joined.length > maxChars ? joined.slice(-maxChars) : joined;

  return `[Deep History]\n${trimmed}\n[/Deep History]`;
}

// ─── Context Usage Monitoring ───

export interface ContextUsageResult {
  percentage: number;
  tokensUsed: number;
  tokensMax: number;
  tokensRemaining: number;
}

export function checkContextUsage(): ContextUsageResult | null {
  // Read from Claude Code JSONL files
  const projectDir = path.join(
    process.env.HOME ?? '/root',
    '.claude/projects/-root-claudeclaw',
  );

  if (!fs.existsSync(projectDir)) {
    return null;
  }

  try {
    const jsonlFiles = fs
      .readdirSync(projectDir)
      .filter(f => f.endsWith('.jsonl'))
      .map(f => path.join(projectDir, f));

    if (jsonlFiles.length === 0) return null;

    // Get the most recent file
    const latestFile = jsonlFiles.sort().pop()!;
    const content = fs.readFileSync(latestFile, 'utf-8');
    const lines = content.trim().split('\n');
    const lastLine = lines[lines.length - 1];
    const data = JSON.parse(lastLine);

    const inputTokens = data.input_tokens ?? 0;
    const cacheCreation = data.cache_creation_input_tokens ?? 0;
    const cacheRead = data.cache_read_input_tokens ?? 0;
    const totalUsed = inputTokens + cacheCreation + cacheRead;

    const maxTokens = MEMORY_CONFIG.maxContextTokens;
    const percentage = totalUsed / maxTokens;

    return {
      percentage,
      tokensUsed: totalUsed,
      tokensMax: maxTokens,
      tokensRemaining: maxTokens - totalUsed,
    };
  } catch {
    return null;
  }
}

// ─── Auto Checkpoint ───

export function createAutoCheckpoint(chatId: string, sessionId: string | null): void {
  if (!MEMORY_CONFIG.enableAutoCheckpoint) return;

  const memories = getRecentMemories(chatId, 5);
  const history = getRecentHistory(chatId, 4);

  const parts: string[] = [];

  if (memories.length > 0) {
    parts.push('## Recent Memories');
    memories.forEach(m => parts.push(`- ${m.content}`));
  }

  if (history.length > 0) {
    parts.push('\n## Recent Conversation');
    history
      .sort((a, b) => a.created_at - b.created_at)
      .forEach(h => {
        const snippet = h.content.slice(0, 200);
        parts.push(`- [${h.role}] ${snippet}`);
      });
  }

  if (parts.length === 0) return;

  const now = new Date();
  const dateKey = now.toISOString().slice(0, 10);
  const content = `Auto-checkpoint: ${parts.join('\n').slice(0, 120)}`;
  const topicKey = `checkpoint_${dateKey}`;

  saveMemory(chatId, content, topicKey, 5.0, 'checkpoint,auto');
}

// ─── Save Checkpoint (native, no agent) ───

export function saveCheckpoint(chatId: string, summary: string, topicTag?: string): number {
  const dateKey = new Date().toISOString().slice(0, 10);
  const topicKey = topicTag
    ? `checkpoint_${topicTag}_${dateKey}`
    : `checkpoint_${dateKey}`;

  const tags = ['checkpoint'];
  if (topicTag) tags.push(topicTag);

  return saveMemory(chatId, summary.slice(0, 120), topicKey, 5.0, tags.join(','));
}

// ─── Format convolife bar ───

export function formatConvolifeBar(usage: ContextUsageResult): string {
  const pct = Math.round(usage.percentage * 100);
  const barLen = 20;
  const filled = Math.round((pct / 100) * barLen);
  const empty = barLen - filled;
  const bar = '█'.repeat(filled) + '░'.repeat(empty);

  const remainingK = Math.round(usage.tokensRemaining / 1000);

  let status = '🟢';
  if (usage.percentage >= MEMORY_CONFIG.thresholdNewChat) status = '🔴';
  else if (usage.percentage >= MEMORY_CONFIG.thresholdCheckpoint) status = '🟡';
  else if (usage.percentage >= MEMORY_CONFIG.thresholdWarn) status = '🟠';

  return `${status} Context: [${bar}] ${pct}%\n~${remainingK}k tokens remaining`;
}
