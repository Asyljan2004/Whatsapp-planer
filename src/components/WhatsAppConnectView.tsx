import { useState } from 'react';
import { Check, Copy, Play, RefreshCw, ShieldCheck, Smartphone } from 'lucide-react';
import {
  fetchEvolutionStatus,
  requestEvolutionPairingCode,
  type WebhookInfo,
  type WebhookTestTarget,
} from '../api/client';
import type { WebhookLogEntry } from '../shared/types';

interface WhatsAppConnectViewProps {
  webhookInfo: WebhookInfo;
  logs: WebhookLogEntry[];
  onTestWebhook: (
    target: WebhookTestTarget,
    command: string
  ) => Promise<{
    ok: boolean;
    sentToWhatsApp: boolean;
    reply: string;
    status: string;
  }>;
}

type ConnectMode = 'evolution-free' | 'phone-free' | 'green-free' | 'meta-free';

const SOURCE_LABELS: Record<WebhookLogEntry['source'], string> = {
  simulator: 'Симулятор',
  'waha-webhook': 'Evolution API',
  'phone-webhook': 'Телефон Webhook',
  'green-api': 'Green-API',
  'meta-webhook': 'Meta Webhook',
  'free-bot-api': 'Внешний API',
};

export function WhatsAppConnectView({
  webhookInfo,
  logs,
  onTestWebhook,
}: WhatsAppConnectViewProps) {
  const [mode, setMode] = useState<ConnectMode>('evolution-free');
  const [evoDeployTab, setEvoDeployTab] = useState<'oracle' | 'gcp' | 'env'>('oracle');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [testCommand, setTestCommand] = useState('/данные Астана');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const [pairingPhone, setPairingPhone] = useState('');
  const [pairingLoading, setPairingLoading] = useState(false);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [pairingConnected, setPairingConnected] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [evoStatusText, setEvoStatusText] = useState<string | null>(null);

  const apiBase =
    webhookInfo.appUrl && !webhookInfo.appUrl.includes('MY_APP_URL')
      ? webhookInfo.appUrl.replace(/\/+$/, '')
      : typeof window !== 'undefined'
        ? window.location.origin
        : 'http://localhost:3000';

  const evolutionWebhookUrl = `${apiBase}/api/whatsapp/evolution`;
  const phoneWebhookUrl = `${apiBase}/api/whatsapp/autoresponder`;
  const plainTextUrl = `${apiBase}/api/whatsapp/plain?q=/данные Астана`;
  const greenWebhookUrl = `${apiBase}/api/whatsapp/green-api`;
  const metaWebhookUrl = `${apiBase}/api/whatsapp/webhook`;

  const evolutionOracleScript = [
    '# 1. Проверяем свободную память и что порты 3010 и 8085 не заняты вашим сайтом',
    'free -h && sudo ss -tulpn | grep -E ":(3010|8085)\\b" || echo "Порты 3010 и 8085 свободны"',
    '',
    '# 2. Клонируем проект в ОТДЕЛЬНУЮ папку (ваш текущий сайт не затрагивается)',
    'git clone https://github.com/<ВАШ_ЛОГИН>/<ВАШ_РЕПОЗИТОРИЙ>.git ~/whatsapp-planner-bot',
    'cd ~/whatsapp-planner-bot',
    '',
    '# 3. Создаём случайный ключ доступа и запускаем 2 изолированных контейнера (лимит по 512MB RAM)',
    'echo "EVOLUTION_API_KEY=$(openssl rand -hex 16)" > .env.oracle',
    'sudo docker compose --env-file .env.oracle -f docker-compose.oracle.yml up -d --build',
    '',
    '# 4. После запуска откройте планер на телефоне: http://<IP_ORACLE>:3010',
    '# Перейдите в «Подключение WhatsApp», введите номер телефона и получите 8-значный код (без QR!).',
  ].join('\n');

  const evolutionGcpScript = [
    '# Вставьте в Google Cloud → VM instances → кнопка SSH (прямо в браузере)',
    'set -e',
    'if [ ! -f /swapfile ]; then',
    '  sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile',
    '  echo "/swapfile none swap sw 0 0" | sudo tee -a /etc/fstab >/dev/null',
    'fi',
    'command -v docker >/dev/null || (curl -fsSL https://get.docker.com | sudo sh)',
    'EVO_KEY=$(openssl rand -hex 16)',
    'sudo docker rm -f evolution-planner 2>/dev/null || true',
    'sudo docker run -d --name evolution-planner --restart unless-stopped \\',
    '  -p 8080:8080 \\',
    '  -v evolution_instances:/evolution/instances \\',
    '  -e SERVER_PORT=8080 \\',
    '  -e AUTHENTICATION_API_KEY="$EVO_KEY" \\',
    '  -e DATABASE_ENABLED=false \\',
    '  -e CACHE_REDIS_ENABLED=false \\',
    '  -e CACHE_LOCAL_ENABLED=true \\',
    '  -e WEBHOOK_GLOBAL_ENABLED=true \\',
    `  -e WEBHOOK_GLOBAL_URL="${evolutionWebhookUrl}" \\`,
    '  -e WEBHOOK_GLOBAL_WEBHOOK_BY_EVENTS=false \\',
    '  -e WEBHOOK_EVENTS_MESSAGES_UPSERT=true \\',
    '  evoapicloud/evolution-api:v2.2.3',
    'EXT_IP=$(curl -s -H "Metadata-Flavor: Google" http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip)',
    'echo "========================================"',
    'echo "Manager (QR):       http://${EXT_IP}:8080/manager"',
    'echo "EVOLUTION_API_URL:  http://${EXT_IP}:8080"',
    'echo "EVOLUTION_API_KEY:  ${EVO_KEY}"',
    'echo "EVOLUTION_INSTANCE: planner"',
    'echo "========================================"',
  ].join('\n');

  const evolutionCloudEnv = [
    '# Образ контейнера: evoapicloud/evolution-api:v2.2.3 (порт 8080)',
    '# Работает в 1 лёгком контейнере без внешней БД и без Redis',
    'SERVER_PORT=8080',
    'AUTHENTICATION_API_KEY=zamenite_na_sluchaynyy_klyuch',
    'DATABASE_ENABLED=false',
    'CACHE_REDIS_ENABLED=false',
    'CACHE_LOCAL_ENABLED=true',
    'WEBHOOK_GLOBAL_ENABLED=true',
    `WEBHOOK_GLOBAL_URL=${evolutionWebhookUrl}`,
    'WEBHOOK_GLOBAL_WEBHOOK_BY_EVENTS=false',
    'WEBHOOK_EVENTS_MESSAGES_UPSERT=true',
  ].join('\n');

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      // Ignore clipboard restriction
    }
  };

  const switchMode = (nextMode: ConnectMode) => {
    setMode(nextMode);
    setTestResult(null);
    setTestError(null);
  };

  const runWebhookTest = async (target: WebhookTestTarget) => {
    setTesting(true);
    setTestResult(null);
    setTestError(null);
    try {
      const res = await onTestWebhook(
        target,
        testCommand.trim() || '/данные Астана'
      );
      setTestResult(res.reply);
    } catch (err) {
      setTestError(
        err instanceof Error ? err.message : 'Ошибка проверки вебхука.'
      );
    } finally {
      setTesting(false);
    }
  };

  const handleRequestPairingCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setPairingLoading(true);
    setPairingError(null);
    setPairingCode(null);
    setPairingConnected(false);
    try {
      const res = await requestEvolutionPairingCode(pairingPhone);
      if (res.connected) {
        setPairingConnected(true);
        setEvoStatusText(`WhatsApp подключён (инстанс ${res.instance})`);
      } else {
        setPairingCode(res.pairingCode);
      }
    } catch (err) {
      setPairingError(
        err instanceof Error ? err.message : 'Не удалось получить 8-значный код.'
      );
    } finally {
      setPairingLoading(false);
    }
  };

  const handleCheckEvoStatus = async () => {
    setCheckingStatus(true);
    setPairingError(null);
    try {
      const res = await fetchEvolutionStatus();
      if (!res.configured) {
        setEvoStatusText('EVOLUTION_API_URL ещё не задан на сервере');
      } else if (res.connected) {
        setPairingConnected(true);
        setEvoStatusText(`Подключено (${res.instance})`);
      } else {
        setPairingConnected(false);
        setEvoStatusText(`Не подключено (статус: ${res.state})`);
      }
    } catch {
      setEvoStatusText('Не удалось проверить статус Evolution API');
    } finally {
      setCheckingStatus(false);
    }
  };

  const activeEvoSnippet =
    evoDeployTab === 'oracle'
      ? evolutionOracleScript
      : evoDeployTab === 'gcp'
        ? evolutionGcpScript
        : evolutionCloudEnv;

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Подключение WhatsApp без Meta API и без установки на корпоративный ПК (0 ₽ навсегда)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5 max-w-3xl leading-relaxed">
            Все основные варианты работают с обычным WhatsApp по QR-коду или прямо с телефона, поддерживают групповые чаты и не требуют ставить программы на рабочий компьютер.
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
            aria-selected={mode === 'evolution-free'}
            onClick={() => switchMode('evolution-free')}
            className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mode === 'evolution-free'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            1. Evolution API (Oracle Cloud · 0 ₽ 24/7)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'phone-free'}
            onClick={() => switchMode('phone-free')}
            className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mode === 'phone-free'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            2. С телефона Android (без сервера · 0 ₽)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'green-free'}
            onClick={() => switchMode('green-free')}
            className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mode === 'green-free'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            3. Green-API (облачный QR · до 3 чатов)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'meta-free'}
            onClick={() => switchMode('meta-free')}
            className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mode === 'meta-free'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            4. Meta Cloud API (если есть)
          </button>
        </div>

        {/* Mode 1: Evolution API v2 on Existing Oracle Cloud (Isolated Side-by-Side via GitHub) */}
        {mode === 'evolution-free' && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-slate-900">
                Evolution API v2 + этот планер на вашем Oracle Cloud — рядом с вашим сайтом, 0 ₽ и 24/7
              </h3>
              <p className="text-xs text-slate-600 max-w-3xl leading-relaxed">
                Ставится через GitHub в отдельную папку и 2 изолированных Docker-контейнера (<span className="font-mono text-slate-800">docker-compose.oracle.yml</span>) на отдельные порты <span className="font-mono text-slate-800">3010</span> и <span className="font-mono text-slate-800">8085</span> с лимитом памяти по 512 МБ. Ваш текущий сайт, Nginx и порты 80/443/3000 вообще не затрагиваются, а вебхук работает внутри приватной сети Docker без настройки SSL.
              </p>
            </div>

            {/* Fast 8-Digit Pairing Code Block (No QR Scanning Needed) */}
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                    <Smartphone className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span>Привязка WhatsApp по 8-значному коду (быстрее, без QR)</span>
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    После запуска на Oracle Cloud введите номер телефона бота — сервер сразу выдаст 8-значный код. В WhatsApp откройте <span className="font-medium text-slate-800">Связанные устройства → Привязка устройства → Связать по номеру телефона</span> и введите этот код.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={checkingStatus}
                  onClick={handleCheckEvoStatus}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checkingStatus ? 'animate-spin' : ''}`} />
                  <span>Проверить статус</span>
                </button>
              </div>

              <form
                onSubmit={handleRequestPairingCode}
                className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
              >
                <label htmlFor="evo-pairing-phone" className="sr-only">
                  Номер телефона WhatsApp для 8-значного кода
                </label>
                <input
                  id="evo-pairing-phone"
                  type="tel"
                  value={pairingPhone}
                  onChange={(e) => setPairingPhone(e.target.value)}
                  placeholder="+7 701 123 45 67"
                  className="flex-1 h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                />
                <button
                  type="submit"
                  disabled={pairingLoading || !pairingPhone.trim()}
                  className="h-9 px-4 inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <span>
                    {pairingLoading ? 'Запрос кода...' : 'Получить 8-значный код'}
                  </span>
                </button>
              </form>

              {evoStatusText && (
                <p
                  className={`text-xs font-medium ${
                    pairingConnected ? 'text-emerald-700' : 'text-slate-600'
                  }`}
                >
                  Статус: {evoStatusText}
                </p>
              )}

              {pairingError && (
                <p className="text-xs text-red-700 leading-relaxed">{pairingError}</p>
              )}

              {pairingCode && (
                <div className="p-3 bg-white border border-emerald-200 rounded-lg flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <span className="block text-[11px] text-slate-500">
                      Введите этот код в WhatsApp (действует ~60 сек):
                    </span>
                    <span className="block text-xl font-mono font-bold tracking-widest tabular-nums text-slate-900">
                      {pairingCode}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyText('pairing-code', pairingCode)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-300 rounded-lg hover:bg-slate-100 whitespace-nowrap"
                  >
                    {copiedKey === 'pairing-code' ? 'Код скопирован' : 'Копировать код'}
                  </button>
                </div>
              )}
            </div>

            {/* 4-Step Safe Side-by-Side Oracle Cloud Guide */}
            <ol className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-slate-100 text-xs">
              <li className="space-y-1">
                <span className="font-semibold text-slate-900">
                  01. Сохраните этот проект в свой GitHub
                </span>
                <p className="text-slate-600 leading-relaxed">
                  В AI Studio выгрузите проект в новый репозиторий GitHub (в корне уже лежат готовые <span className="font-mono text-slate-800">Dockerfile</span> и <span className="font-mono text-slate-800">docker-compose.oracle.yml</span>).
                </p>
              </li>
              <li className="space-y-1">
                <span className="font-semibold text-slate-900">
                  02. Откройте порт 3010 в Oracle Cloud
                </span>
                <p className="text-slate-600 leading-relaxed">
                  В Oracle Cloud → Networking → Security Lists → Add Ingress Rule добавьте TCP-порт <span className="font-mono text-slate-800">3010</span> (планер). Порт <span className="font-mono text-slate-800">8085</span> даже открывать наружу не обязательно — код запрашивается прямо отсюда!
                </p>
              </li>
              <li className="space-y-1">
                <span className="font-semibold text-slate-900">
                  03. Клонируйте в отдельную папку и запустите Docker Compose
                </span>
                <p className="text-slate-600 leading-relaxed">
                  Выполните команды ниже на вашем Oracle-сервере: сначала проверяются свободная память и порты, затем поднимаются 2 изолированных контейнера с сохранением сессии WhatsApp на диске.
                </p>
              </li>
              <li className="space-y-1">
                <span className="font-semibold text-slate-900">
                  04. Привяжите WhatsApp по 8-значному коду выше
                </span>
                <p className="text-slate-600 leading-relaxed">
                  Откройте <span className="font-mono text-slate-800">http://IP_ORACLE:3010</span> на телефоне, введите номер WhatsApp в поле выше, скопируйте 8-значный код и введите его в WhatsApp (Связанные устройства → Связать по номеру телефона).
                </p>
              </li>
            </ol>

            {/* Copyable Installer Script / Env Toggle */}
            <div className="space-y-2.5 pt-2 border-t border-slate-100">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex flex-wrap items-center gap-1 p-0.5 bg-slate-100 rounded-lg text-xs">
                  <button
                    type="button"
                    onClick={() => setEvoDeployTab('oracle')}
                    className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap ${
                      evoDeployTab === 'oracle'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Oracle Cloud (рядом с вашим сайтом)
                  </button>
                  <button
                    type="button"
                    onClick={() => setEvoDeployTab('gcp')}
                    className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap ${
                      evoDeployTab === 'gcp'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Google Cloud (SSH)
                  </button>
                  <button
                    type="button"
                    onClick={() => setEvoDeployTab('env')}
                    className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap ${
                      evoDeployTab === 'env'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Переменные .env
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => copyText(`evo-${evoDeployTab}`, activeEvoSnippet)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                >
                  {copiedKey === `evo-${evoDeployTab}`
                    ? 'Скопировано'
                    : 'Копировать команды'}
                </button>
              </div>
              <pre className="p-3.5 bg-slate-950 text-slate-100 rounded-lg text-xs font-mono overflow-x-auto leading-relaxed">
                <code>{activeEvoSnippet}</code>
              </pre>
            </div>

            {/* Read-only Server Secret Readiness */}
            <div className="pt-2 border-t border-slate-100 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-800">
                <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>Переменные окружения на этом сервере (.env / Secrets)</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
                  <div className="font-mono text-[11px] font-medium text-slate-900">
                    EVOLUTION_API_URL · EVOLUTION_API_KEY · EVOLUTION_INSTANCE
                  </div>
                  <div
                    className={
                      webhookInfo.evolutionConfigured
                        ? 'text-emerald-700 font-medium'
                        : 'text-slate-500'
                    }
                  >
                    {webhookInfo.evolutionConfigured
                      ? 'Заданы (отправка ответов в Evolution API активна)'
                      : 'Не заданы (вебхук работает в тестовом режиме ответа)'}
                  </div>
                </div>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
                  <div className="font-mono text-[11px] font-medium text-slate-900">
                    WHATSAPP_WEBHOOK_SECRET (опционально)
                  </div>
                  <div
                    className={
                      webhookInfo.webhookSecretProtected
                        ? 'text-emerald-700 font-medium'
                        : 'text-slate-500'
                    }
                  >
                    {webhookInfo.webhookSecretProtected
                      ? 'Защита входящего вебхука включена'
                      : 'Не задан (можно защитить через заголовок x-webhook-secret)'}
                  </div>
                </div>
              </div>
            </div>

            {/* Interactive Evolution Webhook Self-Test */}
            <div className="pt-3 border-t border-slate-100 space-y-3">
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <label htmlFor="evo-test-cmd" className="sr-only">
                  Тестовая команда для Evolution API Webhook
                </label>
                <input
                  id="evo-test-cmd"
                  type="text"
                  value={testCommand}
                  onChange={(e) => setTestCommand(e.target.value)}
                  className="flex-1 h-9 px-3 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg"
                />
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => runWebhookTest('evolution')}
                  className="h-9 px-4 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{testing ? 'Отправка...' : 'Проверить Evolution Webhook'}</span>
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

        {/* Mode 2: Zero-PC, Zero-VPS Android Phone Webhook (AutoResponder for WA / WhatsAuto) */}
        {mode === 'phone-free' && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-slate-900">
                Прямо с Android-телефона через Webhook — 0 ₽ навсегда, без VPS и без ПК
              </h3>
              <p className="text-xs text-slate-600 max-w-3xl leading-relaxed">
                Самый быстрый способ за 2 минуты, если не хочется настраивать даже облачный Evolution API: установите на рабочий/запасной Android-телефон бесплатное приложение <span className="font-medium text-slate-800">AutoResponder for WA</span> или <span className="font-medium text-slate-800">WhatsAuto</span> и вставьте URL ниже. Работает в обычном WhatsApp (включая все группы), не требует официального API и вообще не касается корпоративного ПК.
              </p>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-700">
                Webhook URL для AutoResponder for WA / WhatsAuto (POST JSON или Form)
              </label>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-slate-800 overflow-x-auto whitespace-nowrap">
                  {phoneWebhookUrl}
                </code>
                <button
                  type="button"
                  onClick={() => copyText('phone-url', phoneWebhookUrl)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                >
                  {copiedKey === 'phone-url' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-700" />
                      <span>Скопировано</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Копировать URL</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <ol className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 border-t border-slate-100 text-xs">
              <li className="space-y-1">
                <span className="font-semibold text-slate-900">
                  01. Установите приложение из Google Play
                </span>
                <p className="text-slate-600 leading-relaxed">
                  Откройте Google Play на Android и скачайте <span className="font-medium text-slate-800">AutoResponder for WA</span> (или <span className="font-medium text-slate-800">WhatsAuto</span>). Разрешите доступ к уведомлениям WhatsApp.
                </p>
              </li>
              <li className="space-y-1">
                <span className="font-semibold text-slate-900">
                  02. Создайте правило на команды
                </span>
                <p className="text-slate-600 leading-relaxed">
                  В поле «Полученное сообщение» выберите «Все» (или шаблон <span className="font-mono text-slate-800">/данные*</span>). Наш сервер сам игнорирует обычную переписку в группах и отвечает только на команды.
                </p>
              </li>
              <li className="space-y-1">
                <span className="font-semibold text-slate-900">
                  03. Включите Connect Web Server
                </span>
                <p className="text-slate-600 leading-relaxed">
                  Вставьте URL выше в поле Web Server URL, выберите «Группы и личные чаты» и сохраните. Сводки сразу будут приходить из живой Google Таблицы.
                </p>
              </li>
            </ol>

            <div className="space-y-2 pt-2 border-t border-slate-100">
              <label className="block text-xs font-medium text-slate-700">
                Также доступен чистый текст (для MacroDroid и «Быстрых команд» на iPhone):
              </label>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-slate-700 overflow-x-auto whitespace-nowrap">
                  {plainTextUrl}
                </code>
                <button
                  type="button"
                  onClick={() => copyText('plain-url', plainTextUrl)}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                >
                  {copiedKey === 'plain-url' ? 'Скопировано' : 'Копировать'}
                </button>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 space-y-3">
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <label htmlFor="phone-test-cmd" className="sr-only">
                  Тестовая команда для Webhook телефона
                </label>
                <input
                  id="phone-test-cmd"
                  type="text"
                  value={testCommand}
                  onChange={(e) => setTestCommand(e.target.value)}
                  className="flex-1 h-9 px-3 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg"
                />
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => runWebhookTest('phone')}
                  className="h-9 px-4 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{testing ? 'Отправка...' : 'Проверить Webhook телефона'}</span>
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
                Green-API Developer (облачный QR-вебхук · 0 ₽ до 3 чатов / групп)
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Удобно, если у вас iPhone и заблокированный корпоративный ПК: ничего не нужно разворачивать или устанавливать — регистрируетесь в браузере на green-api.com, сканируете QR-код и вставляете этот Webhook URL. На бесплатном тарифе работает до 3 выбранных чатов/групп.
              </p>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-700">
                Готовый Webhook URL для Green-API
              </label>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-slate-800 overflow-x-auto whitespace-nowrap">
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
                  onClick={() => runWebhookTest('green-api')}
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

        {/* Mode 4: Official Meta WhatsApp Cloud API (Optional) */}
        {mode === 'meta-free' && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-slate-900">
                Официальный Meta WhatsApp Cloud API (если позже появится бизнес-аккаунт)
              </h3>
              <p className="text-xs text-slate-600 max-w-3xl leading-relaxed">
                Эндпоинт уже готов и поддерживает проверку подписи X-Hub-Signature-256 и Graph API v22.0. Работает только в личных чатах 1-на-1.
              </p>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-700">
                Callback URL для Meta Developers
              </label>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-slate-800 overflow-x-auto whitespace-nowrap">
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
              <p className="font-mono text-[11px] text-slate-700">
                WHATSAPP_VERIFY_TOKEN · WHATSAPP_ACCESS_TOKEN · WHATSAPP_PHONE_NUMBER_ID · WHATSAPP_APP_SECRET
              </p>
              <p className="text-slate-500">
                Статус:{' '}
                {webhookInfo.metaConfigured
                  ? 'Токены заданы на сервере'
                  : 'Не заданы'}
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
                  onClick={() => runWebhookTest('meta')}
                  className="h-9 px-4 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{testing ? 'Отправка...' : 'Проверить Meta Webhook'}</span>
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
              Запросов пока нет. Отправьте команду в симуляторе или проверьте вебхук выше.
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
