import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import {
  executeBotCommand,
  normalizeToken,
  parsePlannerImport,
  slugifyCityId,
} from './src/shared/plannerEngine.ts';
import { createInitialStoreData } from './src/shared/seedData.ts';
import { generateFreeWhatsAppBotScript } from './src/shared/freeBotTemplate.ts';
import {
  buildXlsxExportUrl,
  DEFAULT_PLANNER_SHEET_URL,
  extractSpreadsheetId,
  getTodayKazakhstanDateKey,
  parseGoogleSheetXlsxBuffer,
} from './src/shared/xlsxPlannerParser.ts';
import {
  createMessageDeduplicator,
  isAllowedWahaBaseUrl,
  normalizeWhatsAppPhoneNumber,
  parseEvolutionConnectResponse,
  parseMetaWebhookPayload,
  parsePhoneAutoResponderPayload,
  parseWahaOrEvolutionPayload,
  shouldHandleWhatsAppMessage,
  verifyMetaSignature,
} from './src/shared/whatsappWebhook.ts';
import { DirectWhatsAppManager } from './src/server/directWhatsApp.ts';
import { renderLiteDashboardHtml } from './src/server/liteDashboard.ts';
import type {
  BotFormatSettings,
  CityConfig,
  DateScopeMode,
  PlannerRow,
  PlannerStoreData,
  WebhookLogEntry,
} from './src/shared/types.ts';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';
const DATA_DIR = path.resolve(process.cwd(), 'data');
const DATA_FILE = path.resolve(DATA_DIR, 'planner-store.json');

function loadStore(): PlannerStoreData {
  const defaults = createInitialStoreData();
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = fs.readFileSync(DATA_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<PlannerStoreData>;
      if (
        Array.isArray(parsed.cities) &&
        Array.isArray(parsed.rows) &&
        parsed.settings
      ) {
        return {
          cities: parsed.cities,
          rows: parsed.rows,
          trucks: Array.isArray(parsed.trucks) ? parsed.trucks : [],
          sheetSync: {
            ...defaults.sheetSync,
            ...(parsed.sheetSync || {}),
          },
          settings: {
            ...defaults.settings,
            ...parsed.settings,
          },
          logs: Array.isArray(parsed.logs) ? parsed.logs.slice(0, 50) : [],
        };
      }
    }
  } catch (err) {
    console.error('Failed to read planner store, falling back to seed:', err);
  }
  saveStore(defaults);
  return defaults;
}

let pendingSaveTimer: ReturnType<typeof setTimeout> | null = null;

function saveStore(data: PlannerStoreData, immediate = false): void {
  const writeNow = () => {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      const serialized = JSON.stringify(data);
      if (immediate) {
        fs.writeFileSync(DATA_FILE, serialized, 'utf-8');
      } else {
        void fs.promises.writeFile(DATA_FILE, serialized, 'utf-8').catch((err) => {
          console.error('Failed to persist planner store:', err);
        });
      }
    } catch (err) {
      console.error('Failed to persist planner store:', err);
    }
  };

  if (immediate) {
    if (pendingSaveTimer) {
      clearTimeout(pendingSaveTimer);
      pendingSaveTimer = null;
    }
    writeNow();
    return;
  }

  if (pendingSaveTimer) {
    clearTimeout(pendingSaveTimer);
  }
  pendingSaveTimer = setTimeout(() => {
    pendingSaveTimer = null;
    writeNow();
  }, 250);
}

let store: PlannerStoreData = loadStore();

function clampCount(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.min(Math.floor(num), 999);
}

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function appendLog(entry: Omit<WebhookLogEntry, 'id' | 'timestamp'>): WebhookLogEntry {
  const full: WebhookLogEntry = {
    id: `log-${crypto.randomUUID().slice(0, 8)}`,
    timestamp: new Date().toISOString(),
    ...entry,
  };
  store.logs = [full, ...store.logs].slice(0, 50);
  saveStore(store);
  return full;
}

function timingSafeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyOptionalBotSecret(req: express.Request): boolean {
  const expected = process.env.BOT_API_SECRET?.trim();
  if (!expected) return true;
  const authHeader = req.header('authorization') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!bearer) return false;
  return timingSafeCompare(bearer, expected);
}

function isAllowedGoogleSheetsUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    const allowedHosts = new Set([
      'docs.google.com',
      'sheets.googleapis.com',
    ]);
    if (!allowedHosts.has(host)) return null;
    if (parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function fetchGoogleSheetsCsv(url: URL): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(url.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: { Accept: 'text/csv,text/plain' },
    });

    // Follow at most one safe redirect to googleusercontent.com (Google Sheets export CDN)
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error('Пустой редирект Google Таблиц');
      const nextUrl = new URL(location, url);
      const nextHost = nextUrl.hostname.toLowerCase();
      if (
        nextUrl.protocol !== 'https:' ||
        (!nextHost.endsWith('.googleusercontent.com') &&
          nextHost !== 'docs.google.com')
      ) {
        throw new Error('Заблокирован редирект на сторонний домен');
      }
      const redirected = await fetch(nextUrl.toString(), {
        method: 'GET',
        redirect: 'error',
        signal: controller.signal,
      });
      if (!redirected.ok) {
        throw new Error(`Google Таблица вернула статус ${redirected.status}`);
      }
      const text = await redirected.text();
      if (text.length > 1_000_000) throw new Error('Файл таблицы превышает 1 МБ');
      return text;
    }

    if (!response.ok) {
      throw new Error(`Google Таблица вернула статус ${response.status}`);
    }
    const text = await response.text();
    if (text.length > 1_000_000) throw new Error('Файл таблицы превышает 1 МБ');
    return text;
  } finally {
    clearTimeout(timer);
  }
}

const AUTO_SYNC_INTERVAL_MS = 3 * 60 * 1000;
const XLSX_CACHE_TTL_MS = AUTO_SYNC_INTERVAL_MS;
const MAX_WARM_SNAPSHOT_AGE_MS = 10 * 60 * 1000;
const BACKGROUND_REFRESH_DEBOUNCE_MS = 45 * 1000;
const MAX_COMMAND_SYNC_WAIT_MS = 3_000;
let xlsxBufferCache: {
  spreadsheetId: string;
  buffer: Buffer;
  fetchedAt: number;
} | null = null;
let activeSyncPromise: Promise<void> | null = null;

async function fetchGoogleSheetXlsxBuffer(
  spreadsheetId: string,
  forceRefresh = false
): Promise<Buffer> {
  if (
    !forceRefresh &&
    xlsxBufferCache &&
    xlsxBufferCache.spreadsheetId === spreadsheetId &&
    Date.now() - xlsxBufferCache.fetchedAt < XLSX_CACHE_TTL_MS
  ) {
    return xlsxBufferCache.buffer;
  }

  let currentUrl = new URL(buildXlsxExportUrl(spreadsheetId));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);

  try {
    for (let hops = 0; hops < 3; hops++) {
      const response = await fetch(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) throw new Error('Пустой редирект Google Таблиц');
        const nextUrl = new URL(location, currentUrl);
        const nextHost = nextUrl.hostname.toLowerCase();
        if (
          nextUrl.protocol !== 'https:' ||
          (!nextHost.endsWith('.googleusercontent.com') &&
            nextHost !== 'docs.google.com')
        ) {
          throw new Error('Заблокирован редирект на сторонний домен');
        }
        currentUrl = nextUrl;
        continue;
      }

      if (!response.ok) {
        throw new Error(
          `Google Таблица вернула HTTP ${response.status}. Проверьте, что открыт доступ по ссылке.`
        );
      }

      const arrayBuf = await response.arrayBuffer();
      if (arrayBuf.byteLength > 30_000_000) {
        throw new Error('Размер таблицы превышает 30 МБ');
      }
      const buffer = Buffer.from(arrayBuf);
      xlsxBufferCache = {
        spreadsheetId,
        buffer,
        fetchedAt: Date.now(),
      };
      return buffer;
    }
    throw new Error('Слишком много редиректов при загрузке Google Таблицы');
  } finally {
    clearTimeout(timer);
  }
}

function normalizeDateScope(value: unknown): DateScopeMode {
  if (value === 'today' || value === 'tomorrow' || value === 'today-tomorrow') {
    return value;
  }
  return 'today-tomorrow';
}

async function syncFromGoogleSheetXlsx(params: {
  url?: string;
  dateScope?: DateScopeMode;
  forceRefresh?: boolean;
}): Promise<void> {
  const targetUrl =
    params.url?.trim() ||
    store.sheetSync.spreadsheetUrl ||
    DEFAULT_PLANNER_SHEET_URL;
  const spreadsheetId = extractSpreadsheetId(targetUrl);
  if (!spreadsheetId) {
    throw new Error(
      'Укажите корректную HTTPS-ссылку Google Таблицы (https://docs.google.com/spreadsheets/d/...).'
    );
  }

  const targetScope: DateScopeMode =
    params.dateScope || store.sheetSync.dateScope || 'today-tomorrow';

  try {
    const buffer = await fetchGoogleSheetXlsxBuffer(
      spreadsheetId,
      Boolean(params.forceRefresh)
    );
    const currentKzDateKey = getTodayKazakhstanDateKey();
    const parsed = await parseGoogleSheetXlsxBuffer(buffer, {
      existingCities: store.cities,
      existingRows: [],
      dateScope: targetScope,
      separateCargoParcel: store.settings.separateCargoParcel,
    });
    const preserveManualUnloading =
      Boolean(store.sheetSync.lastSyncedAt) &&
      store.sheetSync.todaySheetName === parsed.todaySheetName &&
      store.sheetSync.dateScope === targetScope;

    if (preserveManualUnloading) {
      const prevUnloadingMap = new Map<string, number>();
      for (const prev of store.rows) {
        if (prev.unloadingCount > 0) {
          prevUnloadingMap.set(
            `${normalizeToken(prev.hubName)}||${normalizeToken(prev.route)}`,
            prev.unloadingCount
          );
        }
      }
      for (const row of parsed.rows) {
        const key = `${normalizeToken(row.hubName)}||${normalizeToken(row.route)}`;
        row.unloadingCount = prevUnloadingMap.get(key) || 0;
      }
    }

    store.cities = parsed.cities;
    store.rows = parsed.rows;
    store.trucks = parsed.trucks;
    store.sheetSync = {
      spreadsheetUrl: targetUrl,
      spreadsheetId,
      dateScope: parsed.dateScope,
      todaySheetName: parsed.todaySheetName,
      tomorrowSheetName: parsed.tomorrowSheetName,
      todayDateLabel: parsed.todayDateLabel,
      tomorrowDateLabel: parsed.tomorrowDateLabel,
      activeSheetName: parsed.sheetName,
      availableDateSheets: parsed.availableDateSheets,
      lastSyncedAt: new Date().toISOString(),
      lastSyncedKzDateKey: currentKzDateKey,
      totalParsedTrucks: parsed.stats.totalParsedTrucks,
      loadingTotal: parsed.stats.loadingTotal,
      waitingTotal: parsed.stats.waitingTotal,
      plannedTotal: parsed.stats.plannedTotal,
      tomorrowPlannedExcluded: parsed.stats.tomorrowPlannedExcluded,
      cancelledTotal: parsed.stats.cancelledTotal,
      lastError: null,
    };
    store.settings.sheetsCsvUrl = targetUrl;
    saveStore(store);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Не удалось синхронизировать Google Таблицу.';
    store.sheetSync = {
      ...store.sheetSync,
      lastError: message,
    };
    saveStore(store);
    throw new Error(message);
  }
}

async function ensureFreshSheetIfStale(force = false): Promise<void> {
  if (!store.sheetSync.spreadsheetId) return;
  const lastSyncMs = store.sheetSync.lastSyncedAt
    ? Date.parse(store.sheetSync.lastSyncedAt)
    : 0;
  const kzDateChanged =
    store.sheetSync.lastSyncedKzDateKey !== getTodayKazakhstanDateKey();
  const isStale =
    !lastSyncMs || kzDateChanged || Date.now() - lastSyncMs > XLSX_CACHE_TTL_MS;
  if (!force && !isStale) return;

  if (!activeSyncPromise) {
    activeSyncPromise = syncFromGoogleSheetXlsx({
      url: store.sheetSync.spreadsheetUrl,
      dateScope: store.sheetSync.dateScope || 'today-tomorrow',
      forceRefresh: force || kzDateChanged,
    })
      .catch((err) => {
        console.error('Auto-sync Google Sheet warning:', err?.message || err);
      })
      .finally(() => {
        activeSyncPromise = null;
      });
  }
  await activeSyncPromise;
}

function triggerBackgroundSheetRefresh(force = false): void {
  if (!store.sheetSync.spreadsheetId || activeSyncPromise) return;
  const lastSyncMs = store.sheetSync.lastSyncedAt
    ? Date.parse(store.sheetSync.lastSyncedAt)
    : 0;
  if (!force && lastSyncMs && Date.now() - lastSyncMs < BACKGROUND_REFRESH_DEBOUNCE_MS) {
    return;
  }
  void ensureFreshSheetIfStale(true);
}

async function runCommandWithOptionalDate(command: string, autoRefresh: boolean) {
  let effectiveCommand = command.trim();
  const explicitRefreshMatch = effectiveCommand.match(
    /^\/?(обновить|refresh|sync)(?:\s+(.*))?$/i
  );

  if (explicitRefreshMatch) {
    await ensureFreshSheetIfStale(true);
    const rest = (explicitRefreshMatch[2] || '').trim();
    effectiveCommand = rest ? `/данные ${rest}` : '/данные';
  } else if (autoRefresh && store.sheetSync.spreadsheetId) {
    const lastSyncMs = store.sheetSync.lastSyncedAt
      ? Date.parse(store.sheetSync.lastSyncedAt)
      : 0;
    const snapshotAgeMs = lastSyncMs ? Date.now() - lastSyncMs : Infinity;
    const hasWarmSnapshot =
      Boolean(lastSyncMs) &&
      store.rows.length > 0 &&
      snapshotAgeMs < MAX_WARM_SNAPSHOT_AGE_MS;

    if (hasWarmSnapshot) {
      // Reply instantaneously from RAM and defer background Google Sheets refresh so CPU stays free for sending the reply
      setTimeout(() => triggerBackgroundSheetRefresh(false), 1500);
    } else {
      // Cold start or stale >5 min: wait up to 3.5s so WhatsApp never hangs
      await Promise.race([
        ensureFreshSheetIfStale(true),
        new Promise<void>((resolve) =>
          setTimeout(resolve, MAX_COMMAND_SYNC_WAIT_MS)
        ),
      ]);
    }
  } else if (!autoRefresh && store.sheetSync.spreadsheetId) {
    triggerBackgroundSheetRefresh(false);
  }

  // Optional "сегодня" / "завтра" modifier inside WhatsApp commands (only today & tomorrow allowed)
  const tomorrowMatch = effectiveCommand.match(/(?:^|\s)(завтра)(?=$|\s|,)/i);
  const todayMatch = effectiveCommand.match(/(?:^|\s)(сегодня)(?=$|\s|,)/i);
  const requestedScope: DateScopeMode | null = tomorrowMatch
    ? 'tomorrow'
    : todayMatch
      ? 'today'
      : null;

  if (requestedScope && store.sheetSync.spreadsheetId) {
    const cleanCommand = effectiveCommand
      .replace(/(?:^|\s)(завтра|сегодня)(?=$|\s|,)/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    try {
      const buffer = await fetchGoogleSheetXlsxBuffer(
        store.sheetSync.spreadsheetId,
        false
      );
      const parsed = await parseGoogleSheetXlsxBuffer(buffer, {
        existingCities: store.cities,
        existingRows: [],
        dateScope: requestedScope,
        separateCargoParcel: store.settings.separateCargoParcel,
      });
      const result = executeBotCommand(
        cleanCommand || '/данные',
        parsed.rows,
        parsed.cities,
        store.settings
      );
      if (result.status === 'ok') {
        const headerLabel =
          requestedScope === 'tomorrow'
            ? `Завтра (${parsed.tomorrowDateLabel}, лист ${parsed.tomorrowSheetName} — только на погрузке/в очереди)`
            : `Сегодня (${parsed.todayDateLabel}, лист ${parsed.todaySheetName})`;
        return {
          ...result,
          reply: `${headerLabel}\n\n${result.reply}`,
        };
      }
      return result;
    } catch (err) {
      if (requestedScope === 'tomorrow') {
        return {
          commandType: 'data' as const,
          reply:
            err instanceof Error
              ? err.message
              : 'Лист на завтра ещё не создан в Google Таблице.',
          matchedCityNames: [],
          matchedHubNames: [],
          status: 'not-found' as const,
        };
      }
    }
  }

  return executeBotCommand(
    effectiveCommand,
    store.rows,
    store.cities,
    store.settings
  );
}

interface RawBodyRequest extends express.Request {
  rawBody?: Buffer;
}

const webhookDeduplicator = createMessageDeduplicator(500);

function verifyOptionalWebhookSecret(req: express.Request): boolean {
  const expected = process.env.WHATSAPP_WEBHOOK_SECRET?.trim();
  if (!expected) return true;
  const headerSecret = sanitizeText(req.header('x-webhook-secret'), 200);
  const querySecret = sanitizeText(req.query.secret, 200);
  const provided = headerSecret || querySecret;
  if (!provided) return false;
  return timingSafeCompare(provided, expected);
}

async function sendMetaWhatsAppReply(
  to: string,
  body: string,
  incomingMessageId?: string
): Promise<boolean> {
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  if (!accessToken || !phoneNumberId) return false;
  if (!/^\d{5,20}$/.test(phoneNumberId)) return false;

  const endpoint = `https://graph.facebook.com/v22.0/${phoneNumberId}/messages`;
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  };

  // Mark incoming message as read (best effort, non-blocking)
  if (incomingMessageId) {
    fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: incomingMessageId,
      }),
    }).catch(() => {});
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'text',
      text: { preview_url: false, body },
    }),
  });
  return res.ok;
}

async function sendWahaOrEvolutionReply(
  provider: 'waha' | 'evolution',
  chatId: string,
  text: string,
  session: string
): Promise<boolean> {
  const rawBaseUrl =
    provider === 'evolution'
      ? process.env.EVOLUTION_API_URL?.trim() || process.env.WAHA_API_URL?.trim()
      : process.env.WAHA_API_URL?.trim() || process.env.EVOLUTION_API_URL?.trim();
  if (!rawBaseUrl) return false;
  const baseUrl = isAllowedWahaBaseUrl(rawBaseUrl);
  if (!baseUrl) return false;

  const apiKey =
    provider === 'evolution'
      ? process.env.EVOLUTION_API_KEY?.trim() || process.env.WAHA_API_KEY?.trim()
      : process.env.WAHA_API_KEY?.trim() || process.env.EVOLUTION_API_KEY?.trim();
  const targetSession =
    session ||
    (provider === 'evolution'
      ? process.env.EVOLUTION_INSTANCE?.trim() || 'planner'
      : process.env.WAHA_SESSION?.trim() || 'default');

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers['X-Api-Key'] = apiKey;
    headers['apikey'] = apiKey;
  }

  const url =
    provider === 'evolution'
      ? `${baseUrl}/message/sendText/${encodeURIComponent(targetSession)}`
      : `${baseUrl}/api/sendText`;

  const payload =
    provider === 'evolution'
      ? { number: chatId, text, delay: 0, linkPreview: false }
      : { chatId, text, session: targetSession };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    return res.ok;
  } finally {
    clearTimeout(timer);
  }
}

async function sendGreenApiReply(chatId: string, message: string): Promise<boolean> {
  const idInstance = process.env.GREEN_API_ID_INSTANCE?.trim();
  const apiToken = process.env.GREEN_API_TOKEN?.trim();
  if (!idInstance || !apiToken) return false;
  if (!/^\d{4,15}$/.test(idInstance)) return false;

  const res = await fetch(
    `https://api.green-api.com/waInstance${idInstance}/sendMessage/${encodeURIComponent(apiToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId, message }),
    }
  );
  return res.ok;
}

const directWhatsApp = new DirectWhatsAppManager({
  authDir: path.resolve(DATA_DIR, 'wa-auth'),
  enabled: process.env.WHATSAPP_DIRECT_BAILEYS === 'true',
  onCommand: async (ctx) => {
    const result = await runCommandWithOptionalDate(ctx.text, true);
    appendLog({
      source: 'waha-webhook',
      sender: ctx.isGroup ? `${ctx.senderName} (группа)` : ctx.senderName,
      command: ctx.text,
      matchedCities: result.matchedCityNames,
      replyPreview: result.reply.replace(/\n+/g, ' · ').slice(0, 120),
      status: result.status,
    });
    return {
      reply: result.reply,
      matchedCityNames: result.matchedCityNames,
      status: result.status,
    };
  },
});

function getPublicState(req: express.Request) {
  const proto = req.header('x-forwarded-proto') || req.protocol || 'http';
  const host = req.header('x-forwarded-host') || req.get('host') || `localhost:${PORT}`;
  const appUrl = process.env.APP_URL?.trim() || `${proto}://${host}`;
  return {
    cities: store.cities,
    rows: store.rows,
    trucks: store.trucks,
    sheetSync: store.sheetSync,
    settings: store.settings,
    logs: store.logs,
    webhookInfo: {
      appUrl,
      evolutionConfigured:
        directWhatsApp.isEnabled() ||
        Boolean(
          process.env.EVOLUTION_API_URL &&
            isAllowedWahaBaseUrl(process.env.EVOLUTION_API_URL)
        ),
      metaConfigured: Boolean(
        process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID
      ),
      metaVerifyTokenConfigured: Boolean(process.env.WHATSAPP_VERIFY_TOKEN?.trim()),
      metaAppSecretConfigured: Boolean(process.env.WHATSAPP_APP_SECRET?.trim()),
      wahaConfigured: Boolean(
        process.env.WAHA_API_URL && isAllowedWahaBaseUrl(process.env.WAHA_API_URL)
      ),
      webhookSecretProtected: Boolean(process.env.WHATSAPP_WEBHOOK_SECRET?.trim()),
      greenApiConfigured: Boolean(
        process.env.GREEN_API_ID_INSTANCE && process.env.GREEN_API_TOKEN
      ),
      botSecretProtected: Boolean(process.env.BOT_API_SECRET),
    },
  };
}

async function createApp() {
  const app = express();
  app.set('trust proxy', 1);

  // Immediately acknowledge non-message Evolution API webhook events without parsing huge JSON payloads
  app.post('/api/whatsapp/evolution/:event', (req, res, next) => {
    const ev = String(req.params.event || '').toLowerCase().replace(/_/g, '-');
    if (ev && ev !== 'messages-upsert' && ev !== 'pairing-code') {
      res.status(200).json({ ok: true, ignored: `evolution-route-${ev}` });
      return;
    }
    next();
  });

  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as RawBodyRequest).rawBody = Buffer.from(buf);
      },
    })
  );
  app.use(express.urlencoded({ extended: false, limit: '256kb' }));

  // Full state endpoint: responds immediately from RAM if synced, refreshing in background
  app.get('/api/state', async (req, res) => {
    if (store.sheetSync.spreadsheetId) {
      if (!store.sheetSync.lastSyncedAt) {
        await Promise.race([
          ensureFreshSheetIfStale(false),
          new Promise<void>((resolve) =>
            setTimeout(resolve, MAX_COMMAND_SYNC_WAIT_MS)
          ),
        ]);
      } else {
        triggerBackgroundSheetRefresh(false);
      }
    }
    res.json(getPublicState(req));
  });

  // Live Google Sheets XLSX sync with color-coded cell parsing (today + tomorrow only)
  app.post('/api/planner/sync-google-xlsx', async (req, res) => {
    const url = sanitizeText(req.body?.url, 500) || undefined;
    const dateScope =
      req.body?.dateScope !== undefined
        ? normalizeDateScope(req.body.dateScope)
        : undefined;
    const forceRefresh = Boolean(req.body?.forceRefresh);

    try {
      await syncFromGoogleSheetXlsx({ url, dateScope, forceRefresh });
      res.json(getPublicState(req));
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error
            ? err.message
            : 'Ошибка синхронизации с Google Таблицей.',
      });
    }
  });

  // Create planner row
  app.post('/api/rows', (req, res) => {
    const cityId = sanitizeText(req.body?.cityId, 60);
    const hubName = sanitizeText(req.body?.hubName, 60);
    const route = sanitizeText(req.body?.route, 60);

    if (!cityId || !hubName || !route) {
      res.status(400).json({ error: 'Укажите город, хаб и направление.' });
      return;
    }

    const cityExists = store.cities.some((c) => c.id === cityId);
    if (!cityExists) {
      res.status(400).json({ error: 'Выбранный город не найден.' });
      return;
    }

    const row: PlannerRow = {
      id: `row-${crypto.randomUUID().slice(0, 8)}`,
      cityId,
      hubName,
      route,
      loadingCount: clampCount(req.body?.loadingCount),
      waitingCount: clampCount(req.body?.waitingCount),
      unloadingCount: clampCount(req.body?.unloadingCount),
      note: sanitizeText(req.body?.note, 140),
      updatedAt: new Date().toISOString(),
    };

    store.rows.push(row);
    saveStore(store);
    res.status(201).json({ row, rows: store.rows });
  });

  // Update planner row
  app.patch('/api/rows/:id', (req, res) => {
    const id = sanitizeText(req.params.id, 60);
    const idx = store.rows.findIndex((r) => r.id === id);
    if (idx === -1) {
      res.status(404).json({ error: 'Запись планера не найдена.' });
      return;
    }

    const current = store.rows[idx];
    const nextCityId =
      req.body?.cityId !== undefined
        ? sanitizeText(req.body.cityId, 60)
        : current.cityId;
    if (!store.cities.some((c) => c.id === nextCityId)) {
      res.status(400).json({ error: 'Указанный город не существует.' });
      return;
    }

    const nextHubName =
      req.body?.hubName !== undefined
        ? sanitizeText(req.body.hubName, 60)
        : current.hubName;
    const nextRoute =
      req.body?.route !== undefined
        ? sanitizeText(req.body.route, 60)
        : current.route;

    if (!nextHubName || !nextRoute) {
      res.status(400).json({ error: 'Хаб и направление не могут быть пустыми.' });
      return;
    }

    const updated: PlannerRow = {
      ...current,
      cityId: nextCityId,
      hubName: nextHubName,
      route: nextRoute,
      loadingCount:
        req.body?.loadingCount !== undefined
          ? clampCount(req.body.loadingCount)
          : current.loadingCount,
      waitingCount:
        req.body?.waitingCount !== undefined
          ? clampCount(req.body.waitingCount)
          : current.waitingCount,
      unloadingCount:
        req.body?.unloadingCount !== undefined
          ? clampCount(req.body.unloadingCount)
          : current.unloadingCount,
      note:
        req.body?.note !== undefined
          ? sanitizeText(req.body.note, 140)
          : current.note,
      updatedAt: new Date().toISOString(),
    };

    store.rows[idx] = updated;
    saveStore(store);
    res.json({ row: updated, rows: store.rows });
  });

  // Delete planner row
  app.delete('/api/rows/:id', (req, res) => {
    const id = sanitizeText(req.params.id, 60);
    const before = store.rows.length;
    store.rows = store.rows.filter((r) => r.id !== id);
    if (store.rows.length === before) {
      res.status(404).json({ error: 'Запись не найдена.' });
      return;
    }
    saveStore(store);
    res.json({ ok: true, rows: store.rows });
  });

  // Reset planner to initial Kazakhstan seed data
  app.post('/api/rows/reset', (_req, res) => {
    const fresh = createInitialStoreData();
    store = {
      ...fresh,
      logs: store.logs,
    };
    saveStore(store);
    res.json({ cities: store.cities, rows: store.rows, settings: store.settings });
  });

  // Import TSV/CSV pasted from Excel or Google Sheets
  app.post('/api/planner/import', (req, res) => {
    const rawText = typeof req.body?.text === 'string' ? req.body.text : '';
    const mode = req.body?.mode === 'replace' ? 'replace' : 'append';
    if (!rawText.trim()) {
      res.status(400).json({ error: 'Вставьте строки таблицы для импорта.' });
      return;
    }

    const parsed = parsePlannerImport(rawText, store.cities);
    if (parsed.rows.length === 0) {
      res.status(400).json({
        error:
          'Не удалось распознать строки. Ожидается формат: Город, Хаб, Направление, Грузится, Ожидают, Выгрузка.',
      });
      return;
    }

    if (parsed.newCities.length > 0) {
      store.cities = [...store.cities, ...parsed.newCities];
    }

    const now = new Date().toISOString();
    const createdRows: PlannerRow[] = parsed.rows.map((r) => ({
      ...r,
      id: `row-${crypto.randomUUID().slice(0, 8)}`,
      updatedAt: now,
    }));

    store.rows =
      mode === 'replace' ? createdRows : [...store.rows, ...createdRows];
    saveStore(store);

    res.json({
      importedCount: createdRows.length,
      skippedLines: parsed.skippedLines,
      addedCities: parsed.newCities.map((c) => c.name),
      cities: store.cities,
      rows: store.rows,
    });
  });

  // Sync directly from a public Google Sheets CSV URL (SSRF-hardened)
  app.post('/api/planner/sync-sheets', async (req, res) => {
    const rawUrl = sanitizeText(req.body?.url, 500);
    const mode = req.body?.mode === 'append' ? 'append' : 'replace';
    const validUrl = isAllowedGoogleSheetsUrl(rawUrl);
    if (!validUrl) {
      res.status(400).json({
        error:
          'Разрешены только HTTPS-ссылки Google Таблиц (https://docs.google.com/spreadsheets/.../export?format=csv).',
      });
      return;
    }

    try {
      const csvText = await fetchGoogleSheetsCsv(validUrl);
      const parsed = parsePlannerImport(csvText, store.cities);
      if (parsed.rows.length === 0) {
        res.status(400).json({
          error:
            'В Google Таблице не найдено строк формата: Город, Хаб, Направление, Грузится, Ожидают, Выгрузка.',
        });
        return;
      }

      if (parsed.newCities.length > 0) {
        store.cities = [...store.cities, ...parsed.newCities];
      }

      const now = new Date().toISOString();
      const createdRows: PlannerRow[] = parsed.rows.map((r) => ({
        ...r,
        id: `row-${crypto.randomUUID().slice(0, 8)}`,
        updatedAt: now,
      }));

      store.rows =
        mode === 'replace' ? createdRows : [...store.rows, ...createdRows];
      store.settings.sheetsCsvUrl = validUrl.toString();
      saveStore(store);

      res.json({
        importedCount: createdRows.length,
        skippedLines: parsed.skippedLines,
        addedCities: parsed.newCities.map((c) => c.name),
        cities: store.cities,
        rows: store.rows,
        settings: store.settings,
      });
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error
            ? `Ошибка загрузки Google Таблицы: ${err.message}`
            : 'Не удалось загрузить Google Таблицу.',
      });
    }
  });

  // Add city
  app.post('/api/cities', (req, res) => {
    const name = sanitizeText(req.body?.name, 50);
    if (!name) {
      res.status(400).json({ error: 'Введите название города.' });
      return;
    }

    const normName = normalizeToken(name);
    if (store.cities.some((c) => normalizeToken(c.name) === normName)) {
      res.status(409).json({ error: 'Такой город уже есть в списке.' });
      return;
    }

    const rawAliases = Array.isArray(req.body?.aliases)
      ? req.body.aliases
      : typeof req.body?.aliases === 'string'
        ? req.body.aliases.split(',')
        : [];
    const aliases = Array.from(
      new Set(
        [normName, ...rawAliases.map((a: unknown) => sanitizeText(a, 30).toLowerCase())]
          .filter(Boolean)
      )
    ).slice(0, 12);

    let id = slugifyCityId(name);
    if (store.cities.some((c) => c.id === id)) {
      id = `${id}-${crypto.randomUUID().slice(0, 4)}`;
    }

    const city: CityConfig = {
      id,
      name,
      aliases,
      isPrimary: Boolean(req.body?.isPrimary),
      sortOrder: store.cities.length + 1,
    };

    store.cities.push(city);
    saveStore(store);
    res.status(201).json({ city, cities: store.cities });
  });

  // Update city
  app.patch('/api/cities/:id', (req, res) => {
    const id = sanitizeText(req.params.id, 60);
    const idx = store.cities.findIndex((c) => c.id === id);
    if (idx === -1) {
      res.status(404).json({ error: 'Город не найден.' });
      return;
    }

    const current = store.cities[idx];
    const nextName =
      req.body?.name !== undefined
        ? sanitizeText(req.body.name, 50)
        : current.name;
    if (!nextName) {
      res.status(400).json({ error: 'Название города не может быть пустым.' });
      return;
    }

    let nextAliases = current.aliases;
    if (req.body?.aliases !== undefined) {
      const list = Array.isArray(req.body.aliases)
        ? req.body.aliases
        : typeof req.body.aliases === 'string'
          ? req.body.aliases.split(',')
          : [];
      nextAliases = Array.from(
        new Set(
          [normalizeToken(nextName), ...list.map((a: unknown) => sanitizeText(a, 30).toLowerCase())]
            .filter(Boolean)
        )
      ).slice(0, 12);
    }

    const updated: CityConfig = {
      ...current,
      name: nextName,
      aliases: nextAliases,
      isPrimary:
        req.body?.isPrimary !== undefined
          ? Boolean(req.body.isPrimary)
          : current.isPrimary,
    };

    store.cities[idx] = updated;
    saveStore(store);
    res.json({ city: updated, cities: store.cities });
  });

  // Delete city
  app.delete('/api/cities/:id', (req, res) => {
    const id = sanitizeText(req.params.id, 60);
    const exists = store.cities.some((c) => c.id === id);
    if (!exists) {
      res.status(404).json({ error: 'Город не найден.' });
      return;
    }
    store.cities = store.cities.filter((c) => c.id !== id);
    store.rows = store.rows.filter((r) => r.cityId !== id);
    saveStore(store);
    res.json({ ok: true, cities: store.cities, rows: store.rows });
  });

  // Update bot format settings
  app.patch('/api/settings', async (req, res) => {
    const prevSeparate = store.settings.separateCargoParcel;
    const next: BotFormatSettings = {
      ...store.settings,
      loadingEmoji:
        req.body?.loadingEmoji !== undefined
          ? sanitizeText(req.body.loadingEmoji, 8)
          : store.settings.loadingEmoji,
      waitingEmoji:
        req.body?.waitingEmoji !== undefined
          ? sanitizeText(req.body.waitingEmoji, 8)
          : store.settings.waitingEmoji,
      unloadingEmoji:
        req.body?.unloadingEmoji !== undefined
          ? sanitizeText(req.body.unloadingEmoji, 8)
          : store.settings.unloadingEmoji,
      plannedEmoji:
        req.body?.plannedEmoji !== undefined
          ? sanitizeText(req.body.plannedEmoji, 8)
          : store.settings.plannedEmoji,
      showUnloadingEmojiWhenOnlyUnloading:
        req.body?.showUnloadingEmojiWhenOnlyUnloading !== undefined
          ? Boolean(req.body.showUnloadingEmojiWhenOnlyUnloading)
          : store.settings.showUnloadingEmojiWhenOnlyUnloading,
      includeEmptyRoutes:
        req.body?.includeEmptyRoutes !== undefined
          ? Boolean(req.body.includeEmptyRoutes)
          : store.settings.includeEmptyRoutes,
      showTotalsFooter:
        req.body?.showTotalsFooter !== undefined
          ? Boolean(req.body.showTotalsFooter)
          : store.settings.showTotalsFooter,
      separateCargoParcel:
        req.body?.separateCargoParcel !== undefined
          ? Boolean(req.body.separateCargoParcel)
          : store.settings.separateCargoParcel,
      includePlannedInReply:
        req.body?.includePlannedInReply !== undefined
          ? Boolean(req.body.includePlannedInReply)
          : store.settings.includePlannedInReply,
      sheetsCsvUrl:
        req.body?.sheetsCsvUrl !== undefined
          ? sanitizeText(req.body.sheetsCsvUrl, 500)
          : store.settings.sheetsCsvUrl,
    };

    store.settings = next;
    saveStore(store);

    // If Cargo/Parcel grouping changed and Google Sheet is connected, re-parse cleanly from cache
    if (
      prevSeparate !== next.separateCargoParcel &&
      store.sheetSync.spreadsheetId
    ) {
      try {
        await syncFromGoogleSheetXlsx({
          url: store.sheetSync.spreadsheetUrl,
          dateScope: store.sheetSync.dateScope || 'today-tomorrow',
          forceRefresh: false,
        });
      } catch {
        // Ignore if offline
      }
    }

    res.json({
      settings: store.settings,
      rows: store.rows,
      trucks: store.trucks,
      sheetSync: store.sheetSync,
    });
  });

  // Execute bot command (used by Simulator and Free Self-Hosted Bot)
  app.post('/api/bot/command', async (req, res) => {
    const sourceRaw = sanitizeText(req.body?.source, 30);
    const source: WebhookLogEntry['source'] =
      sourceRaw === 'free-bot-api' ||
      sourceRaw === 'meta-webhook' ||
      sourceRaw === 'green-api'
        ? sourceRaw
        : 'simulator';

    if (source === 'free-bot-api' && !verifyOptionalBotSecret(req)) {
      res.status(401).json({ error: 'Неверный BOT_API_SECRET.' });
      return;
    }

    const command = sanitizeText(req.body?.command, 200);
    const sender = sanitizeText(req.body?.sender, 60) || 'Виталий';

    const result = await runCommandWithOptionalDate(
      command,
      source !== 'simulator'
    );

    const logEntry = appendLog({
      source,
      sender,
      command: command || '/помощь',
      matchedCities: result.matchedCityNames,
      replyPreview: result.reply.replace(/\n+/g, ' · ').slice(0, 120),
      status: result.status,
    });

    res.json({
      ...result,
      logEntry,
      logs: store.logs,
    });
  });

  // GET shorthand for external free bot queries: /api/bot/command?q=/данные+Астана
  app.get('/api/bot/command', async (req, res) => {
    if (!verifyOptionalBotSecret(req)) {
      res.status(401).json({ error: 'Неверный BOT_API_SECRET.' });
      return;
    }
    const q = sanitizeText(req.query.q, 200) || '/данные';
    const result = await runCommandWithOptionalDate(q, true);
    res.json(result);
  });

  // Download ready-to-run 100% free Node.js WhatsApp bot script
  app.get('/api/bot/download-free-script', (req, res) => {
    const state = getPublicState(req);
    const script = generateFreeWhatsAppBotScript(state.webhookInfo.appUrl);
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="planner-whatsapp-bot.mjs"'
    );
    res.send(script);
  });

  // Meta WhatsApp Cloud API Webhook Verification (GET)
  app.get('/api/whatsapp/webhook', (req, res) => {
    const mode = sanitizeText(req.query['hub.mode'], 40);
    const token = sanitizeText(req.query['hub.verify_token'], 200);
    const challenge = sanitizeText(req.query['hub.challenge'], 200);
    const expected = process.env.WHATSAPP_VERIFY_TOKEN?.trim();

    if (mode === 'subscribe' && expected && timingSafeCompare(token, expected)) {
      res.status(200).type('text/plain').send(challenge);
      return;
    }
    res.status(403).type('text/plain').send('Verification failed');
  });

  // Meta WhatsApp Cloud API Incoming Message Webhook (POST) — 0 ₽ forever for incoming service replies
  app.post('/api/whatsapp/webhook', async (req, res) => {
    try {
      const appSecret = process.env.WHATSAPP_APP_SECRET?.trim();
      if (appSecret) {
        const rawBody =
          (req as RawBodyRequest).rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
        const signature = req.header('x-hub-signature-256');
        if (!verifyMetaSignature(rawBody, signature, appSecret)) {
          res.status(401).json({ error: 'Неверная подпись X-Hub-Signature-256.' });
          return;
        }
      }

      const parsed = parseMetaWebhookPayload(req.body);
      if (parsed.kind === 'status') {
        res.status(200).json({ ok: true, ignored: 'status' });
        return;
      }
      if (parsed.kind === 'ignored') {
        res.status(200).json({ ok: true, ignored: parsed.reason });
        return;
      }

      if (!shouldHandleWhatsAppMessage(parsed.text, false, false)) {
        res.status(200).json({ ok: true, ignored: 'not-a-command' });
        return;
      }

      if (parsed.messageId && !webhookDeduplicator.markIfNew(`meta:${parsed.messageId}`)) {
        res.status(200).json({ ok: true, deduplicated: true });
        return;
      }

      const result = await runCommandWithOptionalDate(parsed.text, true);

      let sentToWhatsApp = false;
      if (parsed.from && process.env.WHATSAPP_ACCESS_TOKEN) {
        sentToWhatsApp = await sendMetaWhatsAppReply(
          parsed.from,
          result.reply,
          parsed.messageId
        );
      }

      appendLog({
        source: 'meta-webhook',
        sender: parsed.senderName || parsed.from || 'WhatsApp',
        command: parsed.text,
        matchedCities: result.matchedCityNames,
        replyPreview: result.reply.replace(/\n+/g, ' · ').slice(0, 120),
        status: result.status,
      });

      res.status(200).json({
        ok: true,
        sentToWhatsApp,
        reply: result.reply,
        status: result.status,
        logs: store.logs,
      });
    } catch (err) {
      console.error('Meta webhook error:', err);
      res.status(500).json({ error: 'Ошибка обработки вебхука WhatsApp.' });
    }
  });

  // Forever-Free Unlimited Evolution API v2 & WAHA Webhook (POST) — no Meta API, works in groups
  const handleEvolutionOrWahaWebhook: express.RequestHandler = async (req, res) => {
    try {
      if (!verifyOptionalWebhookSecret(req)) {
        res.status(401).json({ error: 'Неверный WHATSAPP_WEBHOOK_SECRET.' });
        return;
      }

      const parsed = parseWahaOrEvolutionPayload(req.body);
      if (parsed.kind === 'ignored') {
        res.status(200).json({ ok: true, ignored: parsed.reason });
        return;
      }

      if (!shouldHandleWhatsAppMessage(parsed.text, parsed.fromMe, parsed.isGroup)) {
        res.status(200).json({ ok: true, ignored: 'not-a-command' });
        return;
      }

      if (
        parsed.messageId &&
        !webhookDeduplicator.markIfNew(`${parsed.provider}:${parsed.messageId}`)
      ) {
        res.status(200).json({ ok: true, deduplicated: true });
        return;
      }

      const startedAt = Date.now();
      const result = await runCommandWithOptionalDate(parsed.text, true);
      const genMs = Date.now() - startedAt;

      let sentToWhatsApp = false;
      const hasTargetApi =
        parsed.provider === 'evolution'
          ? Boolean(process.env.EVOLUTION_API_URL || process.env.WAHA_API_URL)
          : Boolean(process.env.WAHA_API_URL || process.env.EVOLUTION_API_URL);
      const sendStartedAt = Date.now();
      if (parsed.chatId && hasTargetApi) {
        sentToWhatsApp = await sendWahaOrEvolutionReply(
          parsed.provider,
          parsed.chatId,
          result.reply,
          parsed.session
        );
      }
      const sendMs = Date.now() - sendStartedAt;
      console.log(
        `[WA] cmd="${parsed.text.slice(0, 40)}" gen=${genMs}ms send=${sendMs}ms sent=${sentToWhatsApp}`
      );

      appendLog({
        source: 'waha-webhook',
        sender: parsed.isGroup ? `${parsed.senderName} (группа)` : parsed.senderName,
        command: parsed.text,
        matchedCities: result.matchedCityNames,
        replyPreview: result.reply.replace(/\n+/g, ' · ').slice(0, 120),
        status: result.status,
      });

      res.status(200).json({
        ok: true,
        provider: parsed.provider,
        sentToWhatsApp,
        reply: result.reply,
        status: result.status,
        logs: store.logs,
      });
    } catch (err) {
      console.error('Evolution/WAHA webhook error:', err);
      res.status(500).json({ error: 'Ошибка обработки вебхука Evolution API.' });
    }
  };

  app.post('/api/whatsapp/evolution', handleEvolutionOrWahaWebhook);
  app.post('/api/whatsapp/evolution/:event', (req, res, next) => {
    if (req.params.event === 'pairing-code') {
      next();
      return;
    }
    return handleEvolutionOrWahaWebhook(req, res, next);
  });
  app.post('/api/whatsapp/waha', handleEvolutionOrWahaWebhook);

  // Zero-PC, Zero-VPS Phone AutoResponder Webhook (AutoResponder for WA & WhatsAuto) — 0 ₽ forever, unlimited groups
  app.post('/api/whatsapp/autoresponder', async (req, res) => {
    try {
      if (!verifyOptionalWebhookSecret(req)) {
        res.status(401).json({ error: 'Неверный WHATSAPP_WEBHOOK_SECRET.' });
        return;
      }

      const parsed = parsePhoneAutoResponderPayload(req.body);
      if (parsed.kind === 'ignored') {
        res.status(200).json({ replies: [], reply: '' });
        return;
      }

      // In group chats, reply strictly to bot commands (ignore normal chatter silently)
      if (
        !parsed.isTestMessage &&
        !shouldHandleWhatsAppMessage(parsed.text, false, parsed.isGroup)
      ) {
        res.status(200).json({ replies: [], reply: '' });
        return;
      }

      const result = await runCommandWithOptionalDate(parsed.text, true);

      appendLog({
        source: 'phone-webhook',
        sender: parsed.isGroup ? `${parsed.senderName} (группа)` : parsed.senderName,
        command: parsed.text,
        matchedCities: result.matchedCityNames,
        replyPreview: result.reply.replace(/\n+/g, ' · ').slice(0, 120),
        status: result.status,
      });

      // Return compatible payload for both AutoResponder for WA (replies[]) and WhatsAuto (reply)
      res.status(200).json({
        replies: [{ message: result.reply }],
        reply: result.reply,
      });
    } catch (err) {
      console.error('Phone AutoResponder webhook error:', err);
      res.status(500).json({ replies: [], reply: '' });
    }
  });

  // Plain-text GET endpoint for MacroDroid / iOS Shortcuts / quick phone checks
  app.get('/api/whatsapp/plain', async (req, res) => {
    if (!verifyOptionalWebhookSecret(req)) {
      res.status(401).type('text/plain').send('Unauthorized');
      return;
    }
    const q = sanitizeText(req.query.q, 200) || '/данные';
    const result = await runCommandWithOptionalDate(q, true);
    res.status(200).type('text/plain; charset=utf-8').send(result.reply);
  });

  // Green-API Free Developer Tier Incoming Webhook (POST)
  app.post('/api/whatsapp/green-api', async (req, res) => {
    try {
      if (!verifyOptionalWebhookSecret(req)) {
        res.status(401).json({ error: 'Неверный WHATSAPP_WEBHOOK_SECRET.' });
        return;
      }

      const chatId = sanitizeText(
        req.body?.senderData?.chatId ?? req.body?.chatId ?? 'GreenAPI-тест',
        80
      );
      const senderName = sanitizeText(
        req.body?.senderData?.senderName ?? req.body?.sender ?? chatId,
        60
      );
      const textBody = sanitizeText(
        req.body?.messageData?.textMessageData?.textMessage ??
          req.body?.messageData?.extendedTextMessageData?.text ??
          req.body?.command,
        200
      );

      if (!textBody) {
        res.status(200).json({ ok: true, ignored: true });
        return;
      }

      const isGroup = chatId.endsWith('@g.us');
      if (!shouldHandleWhatsAppMessage(textBody, false, isGroup)) {
        res.status(200).json({ ok: true, ignored: 'not-a-command' });
        return;
      }

      const result = await runCommandWithOptionalDate(textBody, true);

      let sentToWhatsApp = false;
      if (
        req.body?.senderData?.chatId &&
        process.env.GREEN_API_ID_INSTANCE &&
        process.env.GREEN_API_TOKEN
      ) {
        sentToWhatsApp = await sendGreenApiReply(chatId, result.reply);
      }

      appendLog({
        source: 'green-api',
        sender: senderName,
        command: textBody,
        matchedCities: result.matchedCityNames,
        replyPreview: result.reply.replace(/\n+/g, ' · ').slice(0, 120),
        status: result.status,
      });

      res.status(200).json({
        ok: true,
        sentToWhatsApp,
        reply: result.reply,
        status: result.status,
        logs: store.logs,
      });
    } catch (err) {
      console.error('Green-API webhook error:', err);
      res.status(500).json({ error: 'Ошибка обработки вебхука Green-API.' });
    }
  });

  // Safe local webhook self-test endpoint for the dashboard UI (never bypasses production HMAC on real webhooks)
  app.post('/api/whatsapp/test', async (req, res) => {
    try {
      const target = sanitizeText(req.body?.target, 30);
      const command = sanitizeText(req.body?.command, 200) || '/данные Астана';

      if (target === 'evolution' || target === 'waha') {
        const parsed = parseWahaOrEvolutionPayload(
          target === 'evolution'
            ? {
                event: 'MESSAGES_UPSERT',
                instance: process.env.EVOLUTION_INSTANCE?.trim() || 'planner',
                data: {
                  key: {
                    id: `test-evo-${Date.now()}`,
                    remoteJid: '120363000000@g.us',
                    fromMe: false,
                  },
                  pushName: 'Виталий (тест Evolution)',
                  message: { conversation: command },
                },
              }
            : {
                event: 'message',
                session: 'default',
                payload: {
                  id: `test-waha-${Date.now()}`,
                  from: '120363000000@g.us',
                  body: command,
                  fromMe: false,
                  _data: { notifyName: 'Виталий (тест)' },
                },
              }
        );
        if (parsed.kind !== 'message') {
          res.status(400).json({ error: 'Некорректная тестовая команда.' });
          return;
        }
        if (!shouldHandleWhatsAppMessage(parsed.text, parsed.fromMe, parsed.isGroup)) {
          res.json({
            ok: true,
            sentToWhatsApp: false,
            reply:
              'В групповых чатах бот отвечает только на команды (/данные, /данные Астана, /города, /помощь), чтобы не мешать обычной переписке.',
            status: 'help',
            logs: store.logs,
          });
          return;
        }
        const result = await runCommandWithOptionalDate(parsed.text, true);
        appendLog({
          source: 'waha-webhook',
          sender: `${parsed.senderName} (группа)`,
          command: parsed.text,
          matchedCities: result.matchedCityNames,
          replyPreview: result.reply.replace(/\n+/g, ' · ').slice(0, 120),
          status: result.status,
        });
        res.json({
          ok: true,
          sentToWhatsApp: false,
          reply: result.reply,
          status: result.status,
          logs: store.logs,
        });
        return;
      }

      if (target === 'phone') {
        const parsed = parsePhoneAutoResponderPayload({
          query: {
            sender: 'Диспетчерская КЗ',
            groupParticipant: 'Виталий (тест)',
            message: command,
            isGroup: true,
            isTestMessage: false,
          },
          appPackageName: 'com.whatsapp',
        });
        if (parsed.kind !== 'message') {
          res.status(400).json({ error: 'Некорректная тестовая команда.' });
          return;
        }
        if (!shouldHandleWhatsAppMessage(parsed.text, false, parsed.isGroup)) {
          res.json({
            ok: true,
            sentToWhatsApp: false,
            reply:
              'В групповых чатах автоответчик молчит на обычные сообщения и отвечает только на команды (/данные, /данные Астана, /города, /помощь).',
            status: 'help',
            logs: store.logs,
          });
          return;
        }
        const result = await runCommandWithOptionalDate(parsed.text, true);
        appendLog({
          source: 'phone-webhook',
          sender: `${parsed.senderName} (группа)`,
          command: parsed.text,
          matchedCities: result.matchedCityNames,
          replyPreview: result.reply.replace(/\n+/g, ' · ').slice(0, 120),
          status: result.status,
        });
        res.json({
          ok: true,
          sentToWhatsApp: false,
          reply: result.reply,
          status: result.status,
          logs: store.logs,
        });
        return;
      }

      if (target === 'meta') {
        const parsed = parseMetaWebhookPayload({
          object: 'whatsapp_business_account',
          entry: [
            {
              changes: [
                {
                  value: {
                    contacts: [{ profile: { name: 'Виталий (тест Meta)' } }],
                    messages: [
                      {
                        id: `test-meta-${Date.now()}`,
                        from: '77010000000',
                        type: 'text',
                        text: { body: command },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        });
        if (parsed.kind !== 'message') {
          res.status(400).json({ error: 'Некорректная тестовая команда.' });
          return;
        }
        const result = await runCommandWithOptionalDate(parsed.text, true);
        appendLog({
          source: 'meta-webhook',
          sender: parsed.senderName,
          command: parsed.text,
          matchedCities: result.matchedCityNames,
          replyPreview: result.reply.replace(/\n+/g, ' · ').slice(0, 120),
          status: result.status,
        });
        res.json({
          ok: true,
          sentToWhatsApp: false,
          reply: result.reply,
          status: result.status,
          logs: store.logs,
        });
        return;
      }

      if (target === 'green-api') {
        const result = await runCommandWithOptionalDate(command, true);
        appendLog({
          source: 'green-api',
          sender: 'Виталий (тест Green-API)',
          command,
          matchedCities: result.matchedCityNames,
          replyPreview: result.reply.replace(/\n+/g, ' · ').slice(0, 120),
          status: result.status,
        });
        res.json({
          ok: true,
          sentToWhatsApp: false,
          reply: result.reply,
          status: result.status,
          logs: store.logs,
        });
        return;
      }

      res
        .status(400)
        .json({ error: 'Укажите target: evolution, phone, green-api или meta.' });
    } catch (err) {
      console.error('Webhook self-test error:', err);
      res.status(500).json({ error: 'Ошибка проверки вебхука.' });
    }
  });

  // Request an 8-digit WhatsApp Pairing Code from Evolution API v2 (faster than QR, works from 1 phone)
  app.post('/api/whatsapp/evolution/pairing-code', async (req, res) => {
    const rawPhone = sanitizeText(req.body?.phone, 40);
    const digits = normalizeWhatsAppPhoneNumber(rawPhone);
    if (!digits) {
      res.status(400).json({
        error:
          'Введите номер телефона WhatsApp с кодом страны (например, +7 701 123 45 67).',
      });
      return;
    }

    if (directWhatsApp.isEnabled()) {
      try {
        const directRes = await directWhatsApp.requestPairingCode(digits);
        res.json({
          ok: true,
          connected: directRes.connected,
          pairingCode: directRes.pairingCode,
          phone: digits,
          instance: 'direct',
        });
      } catch (err) {
        res.status(502).json({
          error:
            err instanceof Error
              ? err.message
              : 'Не удалось получить 8-значный код WhatsApp. Повторите через 3 секунды.',
        });
      }
      return;
    }

    const rawBaseUrl = process.env.EVOLUTION_API_URL?.trim();
    const baseUrl = rawBaseUrl ? isAllowedWahaBaseUrl(rawBaseUrl) : null;
    if (!baseUrl) {
      res.status(400).json({
        error:
          'EVOLUTION_API_URL ещё не задан на сервере. После запуска docker-compose.oracle.yml на Oracle Cloud эта кнопка заработает автоматически.',
      });
      return;
    }

    const apiKey = process.env.EVOLUTION_API_KEY?.trim() || '';
    const instanceName =
      sanitizeText(req.body?.instance, 40).replace(/[^A-Za-z0-9_-]/g, '') ||
      process.env.EVOLUTION_INSTANCE?.trim() ||
      'planner';

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (apiKey) headers['apikey'] = apiKey;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25_000);
    try {
      // 0. Check if already connected; if stuck in close/connecting, recreate cleanly for the requested number
      const stateRes = await fetch(
        `${baseUrl}/instance/connectionState/${encodeURIComponent(instanceName)}`,
        { headers, signal: controller.signal }
      ).catch(() => null);

      if (stateRes && stateRes.ok) {
        const stateData = (await stateRes.json().catch(() => ({}))) as Record<
          string,
          unknown
        >;
        const stateVal = sanitizeText(
          (stateData.instance as Record<string, unknown> | undefined)?.state ??
            stateData.state,
          30
        ).toLowerCase();
        if (stateVal === 'open') {
          res.json({
            ok: true,
            connected: true,
            pairingCode: null,
            phone: digits,
            instance: instanceName,
          });
          return;
        }
        // Reset stale/connecting instance so Evolution API generates a fresh pairing code for any new number
        await fetch(
          `${baseUrl}/instance/delete/${encodeURIComponent(instanceName)}`,
          { method: 'DELETE', headers, signal: controller.signal }
        ).catch(() => null);
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }

      // 1. Create fresh instance; Evolution API v2 returns pairingCode directly here
      const createRes = await fetch(`${baseUrl}/instance/create`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          instanceName,
          integration: 'WHATSAPP-BAILEYS',
          qrcode: true,
          number: digits,
        }),
        signal: controller.signal,
      }).catch(() => null);

      if (createRes && createRes.ok) {
        const createData = await createRes.json().catch(() => ({}));
        const createdParsed = parseEvolutionConnectResponse(createData);
        if (createdParsed.connected || createdParsed.pairingCode) {
          res.json({
            ok: true,
            connected: createdParsed.connected,
            pairingCode: createdParsed.pairingCode,
            phone: digits,
            instance: instanceName,
          });
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }

      // 2. Request 8-digit pairing code for the phone number
      const connectRes = await fetch(
        `${baseUrl}/instance/connect/${encodeURIComponent(instanceName)}?number=${encodeURIComponent(digits)}`,
        {
          method: 'GET',
          headers,
          signal: controller.signal,
        }
      );

      const data = await connectRes.json().catch(() => ({}));
      if (!connectRes.ok) {
        res.status(502).json({
          error: `Evolution API вернул HTTP ${connectRes.status}. Проверьте EVOLUTION_API_KEY и что контейнер evolution-api запущен.`,
        });
        return;
      }

      const parsed = parseEvolutionConnectResponse(data);
      if (parsed.connected) {
        res.json({
          ok: true,
          connected: true,
          pairingCode: null,
          phone: digits,
          instance: instanceName,
        });
        return;
      }

      if (!parsed.pairingCode) {
        res.status(502).json({
          error:
            'Evolution API не вернул 8-значный код (возможно, инстанс ещё инициализируется — повторите запрос через 3 секунды).',
        });
        return;
      }

      res.json({
        ok: true,
        connected: false,
        pairingCode: parsed.pairingCode,
        phone: digits,
        instance: instanceName,
      });
    } catch (err) {
      console.error('Evolution pairing code error:', err);
      res.status(502).json({
        error:
          'Не удалось связаться с Evolution API. Проверьте, что контейнер запущен и доступен по EVOLUTION_API_URL.',
      });
    } finally {
      clearTimeout(timer);
    }
  });

  // Check WhatsApp connection status (direct Baileys or external Evolution API)
  app.get('/api/whatsapp/evolution/status', async (_req, res) => {
    if (directWhatsApp.isEnabled()) {
      const st = directWhatsApp.getStatus();
      res.json({
        configured: true,
        connected: st.connected,
        state: st.state,
        phone: st.phone,
        instance: 'direct',
        mode: st.mode,
      });
      return;
    }

    const rawBaseUrl = process.env.EVOLUTION_API_URL?.trim();
    const baseUrl = rawBaseUrl ? isAllowedWahaBaseUrl(rawBaseUrl) : null;
    const instanceName = process.env.EVOLUTION_INSTANCE?.trim() || 'planner';
    if (!baseUrl) {
      res.json({
        configured: false,
        connected: false,
        state: 'unconfigured',
        instance: instanceName,
      });
      return;
    }

    const headers: Record<string, string> = {};
    const apiKey = process.env.EVOLUTION_API_KEY?.trim();
    if (apiKey) headers['apikey'] = apiKey;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const statusRes = await fetch(
        `${baseUrl}/instance/connectionState/${encodeURIComponent(instanceName)}`,
        { headers, signal: controller.signal }
      );
      const data = (await statusRes.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const instanceObj = data.instance as Record<string, unknown> | undefined;
      const state = sanitizeText(instanceObj?.state ?? data.state, 30) || 'close';
      res.json({
        configured: true,
        connected: state.toLowerCase() === 'open',
        state,
        instance: instanceName,
      });
    } catch {
      res.json({
        configured: true,
        connected: false,
        state: 'unreachable',
        instance: instanceName,
      });
    } finally {
      clearTimeout(timer);
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexPath = path.resolve(distDir, 'index.html');
    if (fs.existsSync(indexPath)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(indexPath);
      });
    } else {
      const liteHtml = renderLiteDashboardHtml();
      app.get('*', (_req, res) => {
        res.status(200).type('text/html; charset=utf-8').send(liteHtml);
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Planner WhatsApp Bot server listening on http://0.0.0.0:${PORT}`);
    // Auto-reconnect saved direct WhatsApp session (0% CPU until paired)
    if (directWhatsApp.isEnabled()) {
      directWhatsApp.autoStartIfPaired().catch(() => {});
    }
    // Trigger initial non-blocking sync from the configured Google Sheet
    if (store.sheetSync.spreadsheetId) {
      ensureFreshSheetIfStale(true).catch(() => {});
    }
    // Automatically refresh Google Sheet planner every 3 minutes in the background
    setInterval(() => {
      if (store.sheetSync.spreadsheetId) {
        ensureFreshSheetIfStale(true).catch(() => {});
      }
    }, AUTO_SYNC_INTERVAL_MS);
  });
}

createApp();
