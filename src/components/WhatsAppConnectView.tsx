import { useState } from 'react';
import { Check, Copy, Download, Play } from 'lucide-react';
import type { WebhookInfo } from '../api/client';
import { generateFreeWhatsAppBotScript } from '../shared/freeBotTemplate';
import type { WebhookLogEntry } from '../shared/types';

interface WhatsAppConnectViewProps {
  webhookInfo: WebhookInfo;
  logs: WebhookLogEntry[];
  onTestWebhook: (
    endpoint: '/api/whatsapp/webhook' | '/api/whatsapp/green-api',
    command: string
  ) => Promise<{
    ok: boolean;
    sentToWhatsApp: boolean;
    reply: string;
    status: string;
  }>;
}

type ConnectMode = 'free-qr' | 'meta-free' | 'green-free';

const SOURCE_LABELS: Record<WebhookLogEntry['source'], string> = {
  simulator: 'Симулятор',
  'free-bot-api': 'Бесплатный QR-бот',
  'meta-webhook': 'Meta Webhook',
  'green-api': 'Green-API',
};

export function WhatsAppConnectView({
  webhookInfo,
  logs,
  onTestWebhook,
}: WhatsAppConnectViewProps) {
  const [mode, setMode] = useState<ConnectMode>('free-qr');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [testCommand, setTestCommand] = useState('/данные Астана');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const apiBase =
    webhookInfo.appUrl && !webhookInfo.appUrl.includes('MY_APP_URL')
      ? webhookInfo.appUrl.replace(/\/+$/, '')
      : typeof window !== 'undefined'
        ? window.location.origin
        : 'http://localhost:3000';

  const freeBotScript = generateFreeWhatsAppBotScript(apiBase);
  const metaWebhookUrl = `${apiBase}/api/whatsapp/webhook`;
  const greenWebhookUrl = `${apiBase}/api/whatsapp/green-api`;

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      // Ignore clipboard restriction
    }
  };

  const runWebhookTest = async (
    endpoint: '/api/whatsapp/webhook' | '/api/whatsapp/green-api'
  ) => {
    setTesting(true);
    setTestResult(null);
    setTestError(null);
    try {
      const res = await onTestWebhook(endpoint, testCommand.trim() || '/данные Астана');
      setTestResult(res.reply);
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Ошибка проверки вебхука.');
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Бесплатное подключение к WhatsApp (0 ₽/мес)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Выберите бесплатный способ подключения — все варианты работают с этим планером и поддерживают /данные и фильтры городов.
          </p>
        </div>

        {/* Mode Selector Tabs */}
        <div
          role="tablist"
          aria-label="Способы подключения WhatsApp"
          className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'free-qr'}
            onClick={() => setMode('free-qr')}
            className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mode === 'free-qr'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            1. Бесплатный QR-бот (рекомендуется · 0 ₽)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'meta-free'}
            onClick={() => setMode('meta-free')}
            className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mode === 'meta-free'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            2. Meta Cloud API (бесплатные ответы)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'green-free'}
            onClick={() => setMode('green-free')}
            className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mode === 'green-free'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            3. Green-API Developer (бесплатно)
          </button>
        </div>

        {/* Mode 1: 100% Free Self-Hosted QR Bot */}
        {mode === 'free-qr' && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-slate-900">
                  Локальный WhatsApp-бот через QR-код (whatsapp-web.js)
                </h3>
                <p className="text-xs text-slate-600 max-w-2xl leading-relaxed">
                  Полностью бесплатный вариант без платных подписок и модерации Meta. Подключается к обычному WhatsApp или WhatsApp Business (включая рабочие группы диспетчеров) по QR-коду и забирает актуальные данные напрямую с этого сервера.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => copyText('bot-script', freeBotScript)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                >
                  {copiedKey === 'bot-script' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-700" />
                      <span>Скопировано</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Копировать код</span>
                    </>
                  )}
                </button>
                <a
                  href="/api/bot/download-free-script"
                  download="planner-whatsapp-bot.mjs"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Скачать bot.mjs</span>
                </a>
              </div>
            </div>

            <ol className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 border-t border-slate-100 text-xs">
              <li className="space-y-1">
                <span className="font-semibold text-slate-900">
                  01. Скачайте файл bot.mjs
                </span>
                <p className="text-slate-600">
                  Адрес вашего планера уже подставлен внутрь скрипта. Откройте терминал в папке с файлом.
                </p>
              </li>
              <li className="space-y-1">
                <span className="font-semibold text-slate-900">
                  02. Установите зависимости
                </span>
                <code className="block px-2.5 py-1.5 bg-slate-100 rounded text-[11px] font-mono text-slate-800 overflow-x-auto whitespace-nowrap">
                  npm init -y && npm install whatsapp-web.js qrcode-terminal
                </code>
              </li>
              <li className="space-y-1">
                <span className="font-semibold text-slate-900">
                  03. Запустите и отсканируйте QR
                </span>
                <code className="block px-2.5 py-1.5 bg-slate-100 rounded text-[11px] font-mono text-slate-800">
                  node planner-whatsapp-bot.mjs
                </code>
              </li>
            </ol>

            <div className="space-y-1.5">
              <p className="text-xs font-medium text-slate-700">
                Готовый код скрипта (planner-whatsapp-bot.mjs):
              </p>
              <pre className="p-4 bg-slate-950 text-slate-100 rounded-lg text-xs font-mono overflow-x-auto max-h-72 leading-relaxed">
                <code>{freeBotScript}</code>
              </pre>
            </div>
          </div>
        )}

        {/* Mode 2: Meta Cloud API */}
        {mode === 'meta-free' && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-slate-900">
                Официальный Meta WhatsApp Cloud API (бесплатные входящие ответы)
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                У Meta ответы на входящие сообщения пользователей (например, когда Виталий пишет /данные) бесплатны в рамках 24-часового окна обслуживания.
              </p>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-700">
                Готовый Webhook URL (вставьте в Meta Developers → WhatsApp → Configuration)
              </label>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-slate-800 overflow-x-auto">
                  {metaWebhookUrl}
                </code>
                <button
                  type="button"
                  onClick={() => copyText('meta-url', metaWebhookUrl)}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                >
                  {copiedKey === 'meta-url' ? 'Скопировано' : 'Копировать'}
                </button>
              </div>
            </div>

            <div className="text-xs text-slate-600 space-y-1 pt-2 border-t border-slate-100">
              <p className="font-medium text-slate-800">
                Переменные окружения на сервере (.env / Secrets):
              </p>
              <p className="font-mono text-[11px] text-slate-700">
                WHATSAPP_VERIFY_TOKEN · WHATSAPP_ACCESS_TOKEN · WHATSAPP_PHONE_NUMBER_ID
              </p>
              <p className="text-slate-500">
                Текущий статус секретов:{' '}
                {webhookInfo.metaConfigured
                  ? 'Токены заданы на сервере'
                  : 'Не заданы (вебхук работает в тестовом режиме ответа)'}
              </p>
            </div>

            <div className="pt-3 border-t border-slate-100 space-y-3">
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <label htmlFor="meta-test-cmd" className="sr-only">
                  Тестовая команда для Meta Webhook
                </label>
                <input
                  id="meta-test-cmd"
                  type="text"
                  value={testCommand}
                  onChange={(e) => setTestCommand(e.target.value)}
                  className="flex-1 h-9 px-3 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg"
                />
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => runWebhookTest('/api/whatsapp/webhook')}
                  className="h-9 px-4 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{testing ? 'Отправка...' : 'Проверить Webhook'}</span>
                </button>
              </div>
              {testError && <p className="text-xs text-red-700">{testError}</p>}
              {testResult && (
                <pre className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs whitespace-pre-wrap text-slate-800">
                  {testResult}
                </pre>
              )}
            </div>
          </div>
        )}

        {/* Mode 3: Green-API Developer */}
        {mode === 'green-free' && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-slate-900">
                Green-API Developer (бесплатный тариф для 3 чатов / групп)
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Популярный в Казахстане облачный шлюз с бесплатным тарифом Разработчик: не нужно держать ПК включённым, подключается по QR-коду в личном кабинете Green-API.
              </p>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-700">
                Готовый Webhook URL для Green-API
              </label>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-slate-800 overflow-x-auto">
                  {greenWebhookUrl}
                </code>
                <button
                  type="button"
                  onClick={() => copyText('green-url', greenWebhookUrl)}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                >
                  {copiedKey === 'green-url' ? 'Скопировано' : 'Копировать'}
                </button>
              </div>
            </div>

            <div className="text-xs text-slate-600 space-y-1 pt-2 border-t border-slate-100">
              <p className="font-medium text-slate-800">
                Переменные окружения на сервере (.env / Secrets):
              </p>
              <p className="font-mono text-[11px] text-slate-700">
                GREEN_API_ID_INSTANCE · GREEN_API_TOKEN
              </p>
              <p className="text-slate-500">
                Текущий статус секретов:{' '}
                {webhookInfo.greenApiConfigured
                  ? 'Токены заданы на сервере'
                  : 'Не заданы (вебхук работает в тестовом режиме ответа)'}
              </p>
            </div>

            <div className="pt-3 border-t border-slate-100 space-y-3">
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <label htmlFor="green-test-cmd" className="sr-only">
                  Тестовая команда для Green-API Webhook
                </label>
                <input
                  id="green-test-cmd"
                  type="text"
                  value={testCommand}
                  onChange={(e) => setTestCommand(e.target.value)}
                  className="flex-1 h-9 px-3 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg"
                />
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => runWebhookTest('/api/whatsapp/green-api')}
                  className="h-9 px-4 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{testing ? 'Отправка...' : 'Проверить Green-API'}</span>
                </button>
              </div>
              {testError && <p className="text-xs text-red-700">{testError}</p>}
              {testResult && (
                <pre className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs whitespace-pre-wrap text-slate-800">
                  {testResult}
                </pre>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Real Server Request Log */}
      <section aria-label="Журнал команд бота" className="space-y-3">
        <h3 className="text-sm font-semibold text-slate-900">
          Последние запросы к боту
        </h3>
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {logs.length === 0 ? (
            <p className="p-6 text-xs text-slate-500 text-center">
              Запросов пока нет. Отправьте команду в симуляторе или через вебхук.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-2.5 pl-4 pr-3 whitespace-nowrap">Время</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Источник</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Отправитель</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Команда</th>
                    <th className="py-2.5 pl-3 pr-4">Ответ (превью)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {logs.slice(0, 15).map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 pl-4 pr-3 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {new Date(log.timestamp).toLocaleTimeString('ru-RU', {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                        {SOURCE_LABELS[log.source]}
                      </td>
                      <td className="py-2.5 px-3 text-slate-800 whitespace-nowrap">
                        {log.sender}
                      </td>
                      <td className="py-2.5 px-3 font-mono font-medium text-slate-900 whitespace-nowrap">
                        {log.command}
                      </td>
                      <td className="py-2.5 pl-3 pr-4 text-slate-600 max-w-md truncate">
                        {log.replyPreview}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
