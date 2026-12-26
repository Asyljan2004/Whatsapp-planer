export interface CityConfig {
  id: string;
  name: string;
  aliases: string[];
  isPrimary: boolean;
  sortOrder: number;
}

export type TruckColorStatus =
  | 'loading'
  | 'waiting'
  | 'planned'
  | 'planned-tomorrow'
  | 'cancelled'
  | 'other'
  | 'unassigned';

export type DateScopeMode = 'today-tomorrow' | 'today' | 'tomorrow';

export interface SheetTruckRecord {
  id: string;
  rowNumber: number;
  sheetName: string;
  dayBucket: 'today' | 'tomorrow';
  cityId: string;
  hubName: string;
  route: string;
  rawRoute: string;
  carrier: string;
  vehicle: string;
  driver: string;
  status: TruckColorStatus;
  fillColorHex: string | null;
}

export interface PlannerRow {
  id: string;
  cityId: string;
  hubName: string;
  route: string;
  loadingCount: number;
  waitingCount: number;
  unloadingCount: number;
  plannedCount?: number;
  cancelledCount?: number;
  note: string;
  updatedAt: string;
}

export interface SheetSyncMeta {
  spreadsheetUrl: string;
  spreadsheetId: string;
  dateScope: DateScopeMode;
  todaySheetName: string | null;
  tomorrowSheetName: string | null;
  todayDateLabel: string;
  tomorrowDateLabel: string;
  activeSheetName: string;
  availableDateSheets: string[];
  lastSyncedAt: string | null;
  lastSyncedKzDateKey: number | null;
  totalParsedTrucks: number;
  loadingTotal: number;
  waitingTotal: number;
  plannedTotal: number;
  tomorrowPlannedExcluded: number;
  cancelledTotal: number;
  lastError: string | null;
}

export interface BotFormatSettings {
  loadingEmoji: string;
  waitingEmoji: string;
  unloadingEmoji: string;
  plannedEmoji: string;
  showUnloadingEmojiWhenOnlyUnloading: boolean;
  includeEmptyRoutes: boolean;
  showTotalsFooter: boolean;
  separateCargoParcel: boolean;
  includePlannedInReply: boolean;
  sheetsCsvUrl: string;
}

export interface WebhookLogEntry {
  id: string;
  timestamp: string;
  source:
    | 'simulator'
    | 'phone-webhook'
    | 'green-api'
    | 'meta-webhook'
    | 'waha-webhook'
    | 'free-bot-api';
  sender: string;
  command: string;
  matchedCities: string[];
  replyPreview: string;
  status: 'ok' | 'not-found' | 'help';
}

export interface PlannerStoreData {
  cities: CityConfig[];
  rows: PlannerRow[];
  trucks: SheetTruckRecord[];
  sheetSync: SheetSyncMeta;
  settings: BotFormatSettings;
  logs: WebhookLogEntry[];
}

export type ParsedCommandType =
  | 'data'
  | 'cities'
  | 'direction'
  | 'help'
  | 'unknown';

export interface BotCommandResult {
  commandType: ParsedCommandType;
  reply: string;
  matchedCityNames: string[];
  matchedHubNames: string[];
  status: 'ok' | 'not-found' | 'help';
}
