import fs from 'fs';
import { exportAllData } from './db';

const chatId = process.argv[2];
const outputPath = process.argv[3] ?? `./export_${chatId ?? 'all'}_${Date.now()}.json`;

if (!chatId) {
  console.error('Usage: tsx src/export.ts <chat_id> [output_path]');
  process.exit(1);
}

const data = exportAllData(chatId);
fs.writeFileSync(outputPath, JSON.stringify(data, null, 2), 'utf-8');

console.log(`Exported ${data.memories.length} memories + ${data.conversationHistory.length} history entries`);
console.log(`Saved to: ${outputPath}`);
