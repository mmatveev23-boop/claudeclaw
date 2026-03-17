import { Telegraf, Context } from 'telegraf';
import Anthropic from '@anthropic-ai/sdk';
import fs from 'fs';
import { BOT_CONFIG, MEMORY_CONFIG } from './config';
import {
  getDb,
  saveMemory,
  searchMemories,
  decayMemories,
  searchHistory,
  deleteHistoryByQuery,
  deleteHistoryByIds,
  cleanupOldHistory,
  getHistoryStats,
  exportAllData,
  HistoryRow,
} from './db';
import {
  detectRecallIntent,
  saveMessageToHistory,
  buildDeepHistoryContext,
  checkContextUsage,
  createAutoCheckpoint,
  saveCheckpoint,
  formatConvolifeBar,
} from './memory';
import { semanticSearch, storeEmbedding } from './semantic';

// ─── Init ───

const bot = new Telegraf(BOT_CONFIG.telegramToken);
const anthropic = new Anthropic({ apiKey: BOT_CONFIG.anthropicApiKey });

// Session tracking
const sessions = new Map<string, string>();

function getSessionId(chatId: string): string {
  if (!sessions.has(chatId)) {
    sessions.set(chatId, `session_${Date.now()}`);
  }
  return sessions.get(chatId)!;
}

// ─── /start ───

bot.command('start', (ctx) => {
  ctx.reply(
    '🧠 КлаудКло — бот с двухуровневой памятью\n\n' +
    'Команды:\n' +
    '/convolife — проверка контекста\n' +
    '/recall <запрос> — поиск по истории\n' +
    '/checkpoint [тег] — сохранить чекпоинт\n' +
    '/forget <запрос> — удалить из истории\n' +
    '/export — экспорт памяти в JSON\n' +
    '/stats — статистика памяти\n' +
    '/semantic <запрос> — семантический поиск (pgvector)',
  );
});

// ─── /convolife ───

bot.command('convolife', (ctx) => {
  const usage = checkContextUsage();
  if (!usage) {
    ctx.reply('⚠️ Не удалось прочитать данные контекста');
    return;
  }
  ctx.reply(formatConvolifeBar(usage));
});

// ─── /recall <query> ───

bot.command('recall', (ctx) => {
  const query = ctx.message.text.replace(/^\/recall\s*/i, '').trim();
  if (!query) {
    ctx.reply('Использование: /recall <запрос>');
    return;
  }

  const chatId = String(ctx.chat.id);
  const results = searchHistory(chatId, query);

  if (results.length === 0) {
    ctx.reply('Ничего не найдено в истории.');
    return;
  }

  const formatted = results
    .sort((a, b) => a.created_at - b.created_at)
    .map(r => {
      const date = new Date(r.created_at).toLocaleString('ru-RU');
      const snippet = r.content.slice(0, 300);
      return `📝 [${r.role}] ${date}\n${snippet}`;
    })
    .join('\n\n');

  ctx.reply(`🔍 Найдено ${results.length} записей:\n\n${formatted}`.slice(0, 4000));
});

// ─── /checkpoint [topic_tag] ───

bot.command('checkpoint', (ctx) => {
  const chatId = String(ctx.chat.id);
  const topicTag = ctx.message.text.replace(/^\/checkpoint\s*/i, '').trim() || undefined;

  // Get recent context for summary
  const stats = getHistoryStats(chatId);
  const summary = `Checkpoint at ${stats.totalMessages} msgs`;

  const id = saveCheckpoint(chatId, summary, topicTag);
  const tagInfo = topicTag ? ` (тег: ${topicTag})` : '';
  ctx.reply(`✅ Чекпоинт сохранён${tagInfo}\nID: ${id}`);
});

// ─── /forget <query> — Feature 2 ───

bot.command('forget', (ctx) => {
  const query = ctx.message.text.replace(/^\/forget\s*/i, '').trim();
  if (!query) {
    ctx.reply('Использование: /forget <запрос>\nУдаляет записи из Layer 2, совпадающие с запросом.');
    return;
  }

  const chatId = String(ctx.chat.id);

  // First show what will be deleted
  const matches = searchHistory(chatId, query, 50);
  if (matches.length === 0) {
    ctx.reply('Ничего не найдено для удаления.');
    return;
  }

  const deleted = deleteHistoryByIds(chatId, matches.map(m => m.id));
  ctx.reply(`🗑 Удалено ${deleted} записей из истории.`);
});

// ─── /export — Feature 3 ───

bot.command('export', async (ctx) => {
  const chatId = String(ctx.chat.id);
  const data = exportAllData(chatId);

  const json = JSON.stringify(data, null, 2);
  const filePath = `/tmp/claudeclaw_export_${chatId}_${Date.now()}.json`;
  fs.writeFileSync(filePath, json, 'utf-8');

  await ctx.replyWithDocument(
    { source: filePath, filename: `memory_export_${chatId}.json` },
    { caption: `📦 Экспорт: ${data.memories.length} memories + ${data.conversationHistory.length} history entries` },
  );

  // Cleanup temp file
  fs.unlinkSync(filePath);
});

// ─── /stats ───

bot.command('stats', (ctx) => {
  const chatId = String(ctx.chat.id);
  const stats = getHistoryStats(chatId);
  const memories = searchMemories(chatId, '', 100);

  let msg = `📊 Статистика памяти\n\n`;
  msg += `Layer 1 (memories): ${memories.length} записей\n`;
  msg += `Layer 2 (history): ${stats.totalMessages} записей\n`;

  if (stats.oldestDate) {
    msg += `Самая старая: ${new Date(stats.oldestDate).toLocaleString('ru-RU')}\n`;
  }
  if (stats.newestDate) {
    msg += `Самая новая: ${new Date(stats.newestDate).toLocaleString('ru-RU')}\n`;
  }

  const usage = checkContextUsage();
  if (usage) {
    msg += `\n${formatConvolifeBar(usage)}`;
  }

  ctx.reply(msg);
});

// ─── /semantic <query> — Feature 1 ───

bot.command('semantic', async (ctx) => {
  if (!MEMORY_CONFIG.enableSemanticSearch) {
    ctx.reply('⚠️ Семантический поиск отключён. Установите ENABLE_SEMANTIC_SEARCH=true и настройте Supabase.');
    return;
  }

  const query = ctx.message.text.replace(/^\/semantic\s*/i, '').trim();
  if (!query) {
    ctx.reply('Использование: /semantic <запрос>');
    return;
  }

  const chatId = String(ctx.chat.id);
  const results = await semanticSearch(chatId, query);

  if (results.length === 0) {
    ctx.reply('Ничего не найдено через семантический поиск.');
    return;
  }

  const formatted = results
    .map(r => {
      const pct = Math.round(r.similarity * 100);
      const snippet = r.content.slice(0, 300);
      return `🎯 [${r.source_type}] ${pct}% совпадение\n${snippet}`;
    })
    .join('\n\n');

  ctx.reply(`🔮 Семантический поиск (${results.length} результатов):\n\n${formatted}`.slice(0, 4000));
});

// ─── Main message handler ───

bot.on('text', async (ctx) => {
  const chatId = String(ctx.chat.id);
  const sessionId = getSessionId(chatId);
  const userText = ctx.message.text;

  // Save user message to Layer 2
  saveMessageToHistory(chatId, sessionId, 'user', userText);

  // Decay old memories
  decayMemories(chatId);

  // Build Layer 1 context (always)
  const memoryContext = searchMemories(chatId, userText)
    .map(m => `• ${m.content}`)
    .join('\n');

  // Build Layer 2 context (only on recall intent)
  let deepHistoryContext = '';
  if (detectRecallIntent(userText)) {
    // Try semantic search first if enabled
    if (MEMORY_CONFIG.enableSemanticSearch) {
      const semResults = await semanticSearch(chatId, userText, 3);
      if (semResults.length > 0) {
        deepHistoryContext = '[Deep History (semantic)]\n' +
          semResults.map(r => `[${r.source_type}] ${r.content.slice(0, 500)}`).join('\n') +
          '\n[/Deep History]';
      }
    }
    // Fallback to FTS5
    if (!deepHistoryContext) {
      deepHistoryContext = buildDeepHistoryContext(chatId, userText);
    }
  }

  // Build system prompt
  let systemPrompt = 'Ты — КлаудКло, умный AI-ассистент с памятью.\n';

  if (memoryContext) {
    systemPrompt += `\n[Memory]\n${memoryContext}\n[/Memory]\n`;
  }
  if (deepHistoryContext) {
    systemPrompt += `\n${deepHistoryContext}\n`;
  }

  // Call Claude
  try {
    const response = await anthropic.messages.create({
      model: BOT_CONFIG.claudeModel,
      max_tokens: 4096,
      system: systemPrompt,
      messages: [{ role: 'user', content: userText }],
    });

    const assistantText =
      response.content[0].type === 'text' ? response.content[0].text : '';

    // Save assistant response to Layer 2
    saveMessageToHistory(chatId, sessionId, 'assistant', assistantText);

    // Save compressed fact to Layer 1
    const compressed = assistantText.slice(0, 120);
    saveMemory(chatId, compressed);

    // Store embeddings if semantic search enabled
    if (MEMORY_CONFIG.enableSemanticSearch) {
      storeEmbedding(chatId, 'history', Date.now(), userText).catch(() => {});
      storeEmbedding(chatId, 'history', Date.now(), assistantText).catch(() => {});
    }

    // Auto-monitoring
    const usage = checkContextUsage();
    if (usage) {
      if (usage.percentage >= MEMORY_CONFIG.thresholdNewChat) {
        createAutoCheckpoint(chatId, sessionId);
        await ctx.reply(`⚠️ Контекст заполнен на ${Math.round(usage.percentage * 100)}%! Авто-чекпоинт создан.`);
      } else if (usage.percentage >= MEMORY_CONFIG.thresholdCheckpoint) {
        createAutoCheckpoint(chatId, sessionId);
        if (MEMORY_CONFIG.enableMemoryDebug) {
          console.log(`[Memory] Auto-checkpoint at ${Math.round(usage.percentage * 100)}%`);
        }
      } else if (usage.percentage >= MEMORY_CONFIG.thresholdWarn && MEMORY_CONFIG.enableMemoryDebug) {
        console.log(`[Memory] Context at ${Math.round(usage.percentage * 100)}%`);
      }
    }

    // Reply
    await ctx.reply(assistantText.slice(0, 4096));
  } catch (err) {
    console.error('Claude API error:', err);
    ctx.reply('❌ Ошибка при обращении к Claude API');
  }
});

// ─── Startup ───

// Initialize DB
getDb();

// Cleanup old history on start
const cleaned = cleanupOldHistory();
if (cleaned > 0) {
  console.log(`[Memory] Cleaned up ${cleaned} old history entries`);
}

bot.launch().then(() => {
  console.log('🧠 КлаудКло запущен!');
});

// Graceful stop
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
