export function generateFreeWhatsAppBotScript(apiBaseUrl: string): string {
  const cleanUrl = (apiBaseUrl || 'http://localhost:3000').replace(/\/+$/, '');
  return `// Бесплатный WhatsApp-бот для планера (0 ₽/мес)
// Работает через обычный WhatsApp / WhatsApp Business по QR-коду (библиотека whatsapp-web.js).
//
// Быстрый запуск на ПК или бесплатном сервере:
//   1. Установите Node.js 20+ (https://nodejs.org)
//   2. В папке с этим файлом выполните:
//        npm init -y
//        npm install whatsapp-web.js qrcode-terminal
//   3. Запустите бота:
//        node bot.mjs
//   4. Отсканируйте QR-код в WhatsApp -> Связанные устройства.
//
// После запуска пишите в любой чат или группу:
//   /данные
//   /данные Астана
//   /данные Депо
//   /данные Алматы
//   /данные Шымкент
//   /города

import pkg from 'whatsapp-web.js';
import qrcode from 'qrcode-terminal';

const { Client, LocalAuth } = pkg;

const PLANNER_API_URL = process.env.PLANNER_API_URL || '${cleanUrl}';
const BOT_API_SECRET = process.env.BOT_API_SECRET || '';
// Опционально: ограничьте работу только конкретными чатами через запятую (ID чатов)
const ALLOWED_CHATS = (process.env.ALLOWED_CHATS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const COMMAND_PREFIXES = ['/данные', 'данные', '/города', '/помощь', '/направление', '/сводка'];

function isBotCommand(text) {
  const lower = text.trim().toLowerCase();
  return COMMAND_PREFIXES.some(
    (prefix) => lower === prefix || lower.startsWith(prefix + ' ')
  );
}

const client = new Client({
  authStrategy: new LocalAuth({ clientId: 'planner-vitaly-bot' }),
  puppeteer: {
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  },
});

client.on('qr', (qr) => {
  console.log('\\nОтсканируйте QR-код в WhatsApp (Настройки -> Связанные устройства):\\n');
  qrcode.generate(qr, { small: true });
});

client.on('ready', () => {
  console.log('WhatsApp-бот планера подключён и готов к командам (/данные, /данные Астана, /города).');
});

client.on('message_create', async (message) => {
  try {
    const body = (message.body || '').trim();
    if (!body || !isBotCommand(body)) return;

    // Не зацикливаемся на собственных ответах бота
    if (message.fromMe && !body.startsWith('/')) return;

    if (ALLOWED_CHATS.length > 0 && !ALLOWED_CHATS.includes(message.from)) {
      return;
    }

    const headers = { 'Content-Type': 'application/json' };
    if (BOT_API_SECRET) {
      headers['Authorization'] = 'Bearer ' + BOT_API_SECRET;
    }

    const res = await fetch(PLANNER_API_URL + '/api/bot/command', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        command: body,
        sender: message._data?.notifyName || message.from || 'WhatsApp',
        source: 'free-bot-api',
      }),
    });

    if (!res.ok) {
      throw new Error('HTTP ' + res.status);
    }

    const data = await res.json();
    if (data?.reply) {
      await message.reply(data.reply);
    }
  } catch (err) {
    console.error('Ошибка обработки команды:', err?.message || err);
  }
});

client.initialize();
`;
}
