import type {
  BotCommandResult,
  BotFormatSettings,
  CityConfig,
  DateScopeMode,
  PlannerRow,
  SheetSyncMeta,
  SheetTruckRecord,
  WebhookLogEntry,
} from '../shared/types';

export interface WebhookInfo {
  appUrl: string;
  evolutionConfigured: boolean;
  metaConfigured: boolean;
  metaVerifyTokenConfigured: boolean;
  metaAppSecretConfigured: boolean;
  wahaConfigured: boolean;
  webhookSecretProtected: boolean;
  greenApiConfigured: boolean;
  botSecretProtected: boolean;
}

export type WebhookTestTarget = 'evolution' | 'phone' | 'waha' | 'green-api' | 'meta';

export interface AppStateResponse {
  cities: CityConfig[];
  rows: PlannerRow[];
  trucks: SheetTruckRecord[];
  sheetSync: SheetSyncMeta;
  settings: BotFormatSettings;
  logs: WebhookLogEntry[];
  webhookInfo: WebhookInfo;
}

async function requestJson<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options?.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      typeof data?.error === 'string'
        ? data.error
        : `Ошибка запроса (HTTP ${res.status})`
    );
  }
  return data as T;
}

export function fetchAppState(): Promise<AppStateResponse> {
  return requestJson<AppStateResponse>('/api/state');
}

export function syncGoogleSheetXlsx(params: {
  url?: string;
  dateScope?: DateScopeMode;
  forceRefresh?: boolean;
}): Promise<AppStateResponse> {
  return requestJson<AppStateResponse>('/api/planner/sync-google-xlsx', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export function createPlannerRow(payload: {
  cityId: string;
  hubName: string;
  route: string;
  loadingCount: number;
  waitingCount: number;
  unloadingCount: number;
  note: string;
}): Promise<{ row: PlannerRow; rows: PlannerRow[] }> {
  return requestJson('/api/rows', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updatePlannerRow(
  id: string,
  payload: Partial<Omit<PlannerRow, 'id' | 'updatedAt'>>
): Promise<{ row: PlannerRow; rows: PlannerRow[] }> {
  return requestJson(`/api/rows/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function deletePlannerRow(
  id: string
): Promise<{ ok: boolean; rows: PlannerRow[] }> {
  return requestJson(`/api/rows/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function resetPlannerData(): Promise<{
  cities: CityConfig[];
  rows: PlannerRow[];
  settings: BotFormatSettings;
}> {
  return requestJson('/api/rows/reset', { method: 'POST' });
}

export function importPlannerText(
  text: string,
  mode: 'append' | 'replace'
): Promise<{
  importedCount: number;
  skippedLines: number;
  addedCities: string[];
  cities: CityConfig[];
  rows: PlannerRow[];
}> {
  return requestJson('/api/planner/import', {
    method: 'POST',
    body: JSON.stringify({ text, mode }),
  });
}

export function syncGoogleSheets(
  url: string,
  mode: 'append' | 'replace'
): Promise<{
  importedCount: number;
  skippedLines: number;
  addedCities: string[];
  cities: CityConfig[];
  rows: PlannerRow[];
  settings: BotFormatSettings;
}> {
  return requestJson('/api/planner/sync-sheets', {
    method: 'POST',
    body: JSON.stringify({ url, mode }),
  });
}

export function createCity(payload: {
  name: string;
  aliases: string;
  isPrimary: boolean;
}): Promise<{ city: CityConfig; cities: CityConfig[] }> {
  return requestJson('/api/cities', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateCity(
  id: string,
  payload: Partial<{ name: string; aliases: string | string[]; isPrimary: boolean }>
): Promise<{ city: CityConfig; cities: CityConfig[] }> {
  return requestJson(`/api/cities/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function deleteCity(
  id: string
): Promise<{ ok: boolean; cities: CityConfig[]; rows: PlannerRow[] }> {
  return requestJson(`/api/cities/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function updateSettings(
  payload: Partial<BotFormatSettings>
): Promise<{
  settings: BotFormatSettings;
  rows?: PlannerRow[];
  trucks?: SheetTruckRecord[];
  sheetSync?: SheetSyncMeta;
}> {
  return requestJson('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function sendBotCommand(
  command: string,
  sender = 'Виталий',
  source: WebhookLogEntry['source'] = 'simulator'
): Promise<
  BotCommandResult & { logEntry: WebhookLogEntry; logs: WebhookLogEntry[] }
> {
  return requestJson('/api/bot/command', {
    method: 'POST',
    body: JSON.stringify({ command, sender, source }),
  });
}

export function testWebhookEndpoint(
  target: WebhookTestTarget,
  command: string
): Promise<{
  ok: boolean;
  sentToWhatsApp: boolean;
  reply: string;
  status: string;
  logs: WebhookLogEntry[];
}> {
  return requestJson('/api/whatsapp/test', {
    method: 'POST',
    body: JSON.stringify({ target, command }),
  });
}

export function requestEvolutionPairingCode(phone: string): Promise<{
  ok: boolean;
  connected: boolean;
  pairingCode: string | null;
  phone: string;
  instance: string;
}> {
  return requestJson('/api/whatsapp/evolution/pairing-code', {
    method: 'POST',
    body: JSON.stringify({ phone }),
  });
}

export function fetchEvolutionStatus(): Promise<{
  configured: boolean;
  connected: boolean;
  state: string;
  instance: string;
}> {
  return requestJson('/api/whatsapp/evolution/status');
}
