import JSZip from 'jszip';
import { normalizeToken, slugifyCityId } from './plannerEngine.ts';
import type {
  CityConfig,
  DateScopeMode,
  PlannerRow,
  SheetTruckRecord,
  TruckColorStatus,
} from './types.ts';

export const DEFAULT_PLANNER_SHEET_URL =
  'https://docs.google.com/spreadsheets/d/1XCb0jeW814pYldeu-yKt2X4RcALdDlryK7DGHEjQQXU/edit?usp=drivesdk';

export function extractSpreadsheetId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (/^[A-Za-z0-9_-]{20,80}$/.test(trimmed)) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.hostname.toLowerCase() !== 'docs.google.com') return null;
    const match = parsed.pathname.match(
      /\/spreadsheets\/d\/([A-Za-z0-9_-]{20,80})/
    );
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export function buildXlsxExportUrl(spreadsheetId: string): string {
  return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/export?format=xlsx`;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  switch (max) {
    case rn:
      h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
      break;
    case gn:
      h = ((bn - rn) / d + 2) * 60;
      break;
    default:
      h = ((rn - gn) / d + 4) * 60;
      break;
  }
  return [h, s, l];
}

/**
 * Classifies an Excel ARGB/RGB cell fill hex into planner color semantics:
 * - Салатовый / зелёный (e.g. FF00FF00, B6D7A8, 93C47D) -> 'loading' (грузится)
 * - Бирюзовый / голубой (e.g. FF00FFFF, 4DD0E1, A2C4C9) -> 'waiting' (ожидают погрузку)
 * - Красный (e.g. FFFF0000, EA9999, E06666) -> 'cancelled' (поломка / отказ — не считаем)
 * - Белый / светло-серый / без заливки -> 'uncolored' (запланировано)
 * - Прочие цвета (оранжевый, жёлтый, фиолетовый) -> 'other'
 */
export function classifyFillColor(
  rawHex: string | null | undefined
): 'loading' | 'waiting' | 'cancelled' | 'uncolored' | 'other' {
  if (!rawHex) return 'uncolored';
  const clean = rawHex.replace(/^#/, '').trim().toUpperCase();
  const rgbHex = clean.length === 8 ? clean.slice(2) : clean;
  if (!/^[0-9A-F]{6}$/.test(rgbHex)) return 'uncolored';

  if (
    rgbHex === 'FFFFFF' ||
    rgbHex === 'F6F8F9' ||
    rgbHex === 'F3F3F3' ||
    rgbHex === 'F9F9F9' ||
    rgbHex === 'EEEEEE' ||
    rgbHex === '000000'
  ) {
    return 'uncolored';
  }
  if (rgbHex === '00FF00') return 'loading';
  if (rgbHex === '00FFFF') return 'waiting';
  if (rgbHex === 'FF0000') return 'cancelled';

  const r = Number.parseInt(rgbHex.slice(0, 2), 16);
  const g = Number.parseInt(rgbHex.slice(2, 4), 16);
  const b = Number.parseInt(rgbHex.slice(4, 6), 16);
  const [h, s, l] = rgbToHsl(r, g, b);

  if (s < 0.16 || l > 0.94 || l < 0.08) {
    return 'uncolored';
  }

  if ((h <= 18 || h >= 338) && s >= 0.3) {
    return 'cancelled';
  }

  if (h >= 72 && h <= 155 && s >= 0.22) {
    return 'loading';
  }

  if (h >= 162 && h <= 215 && s >= 0.22) {
    return 'waiting';
  }

  return 'other';
}

function isFilledTruckField(value: string | undefined): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^[-—–_./\\]+$/.test(trimmed)) return false;
  // Ignore tender placeholders like "Tender", "TENDER TENDER", "Tender (380789789789)"
  if (/^tender(\b|\s|\()/i.test(trimmed)) return false;
  return true;
}

/**
 * Vitaly's rule: count a row ONLY when real carrier, vehicle plate, AND driver are all present.
 */
export function hasCompleteTruckDetails(
  carrier: string | undefined,
  vehicle: string | undefined,
  driver: string | undefined
): boolean {
  return (
    isFilledTruckField(carrier) &&
    isFilledTruckField(vehicle) &&
    isFilledTruckField(driver)
  );
}

export function evaluateTruckRowColor(
  colors: (string | null | undefined)[],
  cellValues: [string, string, string] | string[]
): { status: TruckColorStatus; dominantHex: string | null } {
  const [carrier = '', vehicle = '', driver = ''] = cellValues;

  // Require all three columns (carrier, vehicle number, driver info) to be filled
  if (!hasCompleteTruckDetails(carrier, vehicle, driver)) {
    return { status: 'unassigned', dominantHex: null };
  }

  const classified = colors.map((hex) => ({
    hex: hex || null,
    kind: classifyFillColor(hex),
  }));

  // Red takes highest precedence (breakdown / refusal -> exclude)
  const red = classified.find((c) => c.kind === 'cancelled');
  if (red) return { status: 'cancelled', dominantHex: red.hex };

  // Lime / green -> loading
  const loading = classified.find((c) => c.kind === 'loading');
  if (loading) return { status: 'loading', dominantHex: loading.hex };

  // Turquoise / cyan -> waiting in queue
  const waiting = classified.find((c) => c.kind === 'waiting');
  if (waiting) return { status: 'waiting', dominantHex: waiting.hex };

  // Other color (e.g. orange empty repositioning)
  const other = classified.find((c) => c.kind === 'other');
  if (other) return { status: 'other', dominantHex: other.hex };

  // No fill with complete carrier + vehicle + driver -> planned ("запланировано")
  return { status: 'planned', dominantHex: null };
}

function mapStopToShortLabel(
  stopRaw: string,
  separateCargoParcel = false
): string {
  const clean = stopRaw
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\bhub2?\b/gi, ' ')
    .replace(/\bdepo\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const norm = normalizeToken(clean);

  if (
    norm.includes('ustkamenogorsk') ||
    norm.includes('ust kamenogorsk') ||
    norm.includes('усть каменогорск') ||
    norm === 'ук' ||
    norm === 'оскемен'
  ) {
    return 'Ук';
  }
  if (norm.includes('aktobe') || norm.includes('актобе')) return 'Актобе';
  if (norm.includes('karagand') || norm.includes('караганд') || norm === 'крг') {
    return 'Крг';
  }
  if (norm.includes('shymkent') || norm.includes('шымкент') || norm === 'шым') {
    return 'Шым';
  }
  if (norm.includes('almaty') || norm.includes('алматы')) {
    if (separateCargoParcel) {
      if (norm.includes('cargo')) return 'Алматы Cargo';
      if (norm.includes('parcel')) return 'Алматы Parcel';
    }
    return 'Алматы';
  }
  if (norm.includes('semey') || norm.includes('семей')) return 'Семей';
  if (norm.includes('astana') || norm.includes('астана')) return 'Астана';
  if (norm.includes('taraz') || norm.includes('тараз')) return 'Тараз';
  if (norm.includes('pavlodar') || norm.includes('павлодар')) return 'Павлодар';
  if (norm.includes('kostanay') || norm.includes('костанай')) return 'Костанай';
  if (norm.includes('uralsk') || norm.includes('уральск')) return 'Уральск';
  if (norm.includes('kyzylorda') || norm.includes('кызылорда')) return 'Кызылорда';
  if (norm.includes('atyrau') || norm.includes('атырау')) return 'Атырау';
  if (norm.includes('aktau') || norm.includes('актау')) return 'Актау';
  if (norm.includes('petropavl') || norm.includes('петропавл')) return 'Петропавловск';
  if (norm.includes('kokshetau') || norm.includes('кокшетау')) return 'Кокшетау';

  return clean || stopRaw.trim();
}

export function parseRouteDestination(
  routeText: string,
  lastPointText: string,
  separateCargoParcel = false
): string {
  const withoutNum = routeText.trim().replace(/^\d+\s+/, '');
  const protectedStr = withoutNum
    .replace(/Ust\s*-\s*Kamenogorsk/gi, 'UstKamenogorsk')
    .replace(/Усть\s*-\s*Каменогорск/gi, 'UstKamenogorsk')
    .replace(/Нур\s*-\s*Султан/gi, 'Astana');

  const hops = protectedStr
    .split(/\s*[-–—]\s*/)
    .map((h) => h.trim())
    .filter(Boolean);

  if (hops.length >= 2) {
    const destinations = hops.slice(1);
    const mapped: string[] = [];
    for (const dest of destinations) {
      const label = mapStopToShortLabel(dest, separateCargoParcel);
      if (label && mapped[mapped.length - 1] !== label) {
        mapped.push(label);
      }
    }
    if (mapped.length > 0) {
      return mapped.join('-');
    }
  }

  if (lastPointText.trim()) {
    const protectedLast = lastPointText
      .replace(/Ust\s*-\s*Kamenogorsk/gi, 'UstKamenogorsk')
      .replace(/Усть\s*-\s*Каменогорск/gi, 'UstKamenogorsk');
    return mapStopToShortLabel(protectedLast, separateCargoParcel);
  }

  return withoutNum || 'Без направления';
}

export function cleanHubHeaderName(rawHeader: string): string {
  return rawHeader
    .replace(/^Первая\s+точка\s*[:：]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const KNOWN_HUB_CITY_RULES: {
  pattern: RegExp;
  id: string;
  name: string;
  aliases: string[];
  isPrimary: boolean;
  sortOrder: number;
}[] = [
  {
    pattern: /\bdepo\b|депо/i,
    id: 'depo',
    name: 'Депо',
    aliases: ['депо', 'depo', 'depo almaty', 'депо алматы'],
    isPrimary: true,
    sortOrder: 2,
  },
  {
    pattern: /astana|астана/i,
    id: 'astana',
    name: 'Астана',
    aliases: ['аст', 'astana', 'астана', 'нур-султан'],
    isPrimary: true,
    sortOrder: 1,
  },
  {
    pattern: /almaty|алматы/i,
    id: 'almaty',
    name: 'Алматы',
    aliases: ['алм', 'almaty', 'алматы', 'ала'],
    isPrimary: true,
    sortOrder: 3,
  },
  {
    pattern: /shymkent|шымкент|чимкент/i,
    id: 'shymkent',
    name: 'Шымкент',
    aliases: ['шым', 'shymkent', 'шымкент', 'чимкент'],
    isPrimary: true,
    sortOrder: 4,
  },
  {
    pattern: /karagand|караганд/i,
    id: 'karaganda',
    name: 'Караганда',
    aliases: ['крг', 'karaganda', 'караганда'],
    isPrimary: false,
    sortOrder: 5,
  },
  {
    pattern: /aktobe|актобе/i,
    id: 'aktobe',
    name: 'Актобе',
    aliases: ['акт', 'aktobe', 'актобе'],
    isPrimary: false,
    sortOrder: 6,
  },
  {
    pattern: /ust\s*-?\s*kamenogorsk|усть\s*-?\s*каменогорск/i,
    id: 'ust-kamenogorsk',
    name: 'Усть-Каменогорск',
    aliases: ['ук', 'ука', 'оскемен', 'усть-каменогорск', 'uk'],
    isPrimary: false,
    sortOrder: 7,
  },
  {
    pattern: /semey|семей/i,
    id: 'semey',
    name: 'Семей',
    aliases: ['сем', 'semey', 'семей'],
    isPrimary: false,
    sortOrder: 8,
  },
  {
    pattern: /pavlodar|павлодар/i,
    id: 'pavlodar',
    name: 'Павлодар',
    aliases: ['пвл', 'pavlodar', 'павлодар'],
    isPrimary: false,
    sortOrder: 9,
  },
  {
    pattern: /kostanay|костанай/i,
    id: 'kostanay',
    name: 'Костанай',
    aliases: ['кст', 'kostanay', 'костанай'],
    isPrimary: false,
    sortOrder: 10,
  },
  {
    pattern: /taraz|тараз/i,
    id: 'taraz',
    name: 'Тараз',
    aliases: ['трз', 'taraz', 'тараз'],
    isPrimary: false,
    sortOrder: 11,
  },
  {
    pattern: /uralsk|уральск/i,
    id: 'uralsk',
    name: 'Уральск',
    aliases: ['урл', 'uralsk', 'уральск'],
    isPrimary: false,
    sortOrder: 12,
  },
];

export function resolveCityForHub(
  hubName: string,
  workingCities: CityConfig[]
): CityConfig {
  for (const rule of KNOWN_HUB_CITY_RULES) {
    if (rule.pattern.test(hubName)) {
      const existing = workingCities.find((c) => c.id === rule.id);
      if (existing) return existing;
      const created: CityConfig = {
        id: rule.id,
        name: rule.name,
        aliases: rule.aliases,
        isPrimary: rule.isPrimary,
        sortOrder: rule.sortOrder,
      };
      workingCities.push(created);
      return created;
    }
  }

  const short = mapStopToShortLabel(hubName, false);
  const normShort = normalizeToken(short);
  const byName = workingCities.find(
    (c) =>
      normalizeToken(c.name) === normShort ||
      c.aliases.some((a) => normalizeToken(a) === normShort)
  );
  if (byName) return byName;

  const created: CityConfig = {
    id: slugifyCityId(short),
    name: short,
    aliases: [normShort],
    isPrimary: false,
    sortOrder: workingCities.length + 1,
  };
  workingCities.push(created);
  return created;
}

export function parseDateSheetSortKey(sheetName: string): number | null {
  const m = sheetName.trim().match(/^(\d{2})\.?(\d{2})\.?(\d{2})$/);
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = 2000 + Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return year * 10000 + month * 100 + day;
}

export function formatDateKeyToDDMMYY(dateKey: number): string {
  const year = Math.floor(dateKey / 10000);
  const month = Math.floor((dateKey % 10000) / 100);
  const day = dateKey % 100;
  return `${String(day).padStart(2, '0')}${String(month).padStart(2, '0')}${String(year % 100).padStart(2, '0')}`;
}

export function formatDateKeyHuman(dateKey: number): string {
  const year = Math.floor(dateKey / 10000);
  const month = Math.floor((dateKey % 10000) / 100);
  const day = dateKey % 100;
  return `${String(day).padStart(2, '0')}.${String(month).padStart(2, '0')}.${year}`;
}

export const NIGHT_CARRYOVER_CUTOFF_HOUR_KZ = 8;

/**
 * Computes Kazakhstan (UTC+5, Asia/Almaty) "yesterday", "today", and "tomorrow" dates
 * plus the current KZ hour (0–23) used for the night-shift carryover window (00:00–07:59).
 */
export function getKazakhstanTodayTomorrow(now = new Date()): {
  yesterdayKey: number;
  todayKey: number;
  tomorrowKey: number;
  yesterdayCode: string;
  todayCode: string;
  tomorrowCode: string;
  yesterdayDateLabel: string;
  todayDateLabel: string;
  tomorrowDateLabel: string;
  kzHour: number;
} {
  const kzNow = new Date(now.getTime() + 5 * 60 * 60 * 1000);
  const y = kzNow.getUTCFullYear();
  const m = kzNow.getUTCMonth();
  const d = kzNow.getUTCDate();
  const kzHour = kzNow.getUTCHours();

  const todayKey = y * 10000 + (m + 1) * 100 + d;

  const kzYesterday = new Date(Date.UTC(y, m, d - 1));
  const yesterdayKey =
    kzYesterday.getUTCFullYear() * 10000 +
    (kzYesterday.getUTCMonth() + 1) * 100 +
    kzYesterday.getUTCDate();

  const kzTomorrow = new Date(Date.UTC(y, m, d + 1));
  const tomorrowKey =
    kzTomorrow.getUTCFullYear() * 10000 +
    (kzTomorrow.getUTCMonth() + 1) * 100 +
    kzTomorrow.getUTCDate();

  return {
    yesterdayKey,
    todayKey,
    tomorrowKey,
    yesterdayCode: formatDateKeyToDDMMYY(yesterdayKey),
    todayCode: formatDateKeyToDDMMYY(todayKey),
    tomorrowCode: formatDateKeyToDDMMYY(tomorrowKey),
    yesterdayDateLabel: formatDateKeyHuman(yesterdayKey),
    todayDateLabel: formatDateKeyHuman(todayKey),
    tomorrowDateLabel: formatDateKeyHuman(tomorrowKey),
    kzHour,
  };
}

export function getTodayKazakhstanDateKey(now = new Date()): number {
  return getKazakhstanTodayTomorrow(now).todayKey;
}

export interface TodayTomorrowResolution {
  yesterdayKey: number;
  todayKey: number;
  tomorrowKey: number;
  yesterdayDateLabel: string;
  todayDateLabel: string;
  tomorrowDateLabel: string;
  yesterdaySheetName: string | null;
  todaySheetName: string | null;
  tomorrowSheetName: string | null;
  isNightCarryoverWindow: boolean;
  availableDateSheets: string[];
}

/**
 * Resolves calendar yesterday/today/tomorrow DDMMYY sheets (e.g. 261226 = 26.12.2026).
 * Between 00:00 and 07:59 KZ, yesterday's sheet may remain active if it still has
 * non-green trucks; starting at 08:00 KZ, only today and tomorrow are used.
 */
export function resolveTodayTomorrowSheets(
  sheetNames: string[],
  now = new Date()
): TodayTomorrowResolution {
  const kz = getKazakhstanTodayTomorrow(now);
  const dateSheets = sheetNames
    .map((name) => ({ name, key: parseDateSheetSortKey(name) }))
    .filter((item): item is { name: string; key: number } => item.key !== null)
    .sort((a, b) => b.key - a.key);

  const exactYesterday =
    dateSheets.find((d) => d.key === kz.yesterdayKey) || null;
  const exactToday = dateSheets.find((d) => d.key === kz.todayKey) || null;
  const exactTomorrow =
    dateSheets.find((d) => d.key === kz.tomorrowKey) || null;

  const yesterdaySheetName = exactYesterday ? exactYesterday.name : null;
  let todaySheetName = exactToday ? exactToday.name : null;
  const tomorrowSheetName = exactTomorrow ? exactTomorrow.name : null;

  // Fallback only when neither exact today nor exact tomorrow exists yet in the workbook
  if (!todaySheetName && !tomorrowSheetName && dateSheets.length > 0) {
    const latestNotFuture = dateSheets.find((d) => d.key <= kz.todayKey);
    todaySheetName = (latestNotFuture || dateSheets[0]).name;
  }

  const availableDateSheets: string[] = [];
  if (todaySheetName) availableDateSheets.push(todaySheetName);
  if (tomorrowSheetName) availableDateSheets.push(tomorrowSheetName);

  return {
    yesterdayKey: kz.yesterdayKey,
    todayKey: kz.todayKey,
    tomorrowKey: kz.tomorrowKey,
    yesterdayDateLabel: kz.yesterdayDateLabel,
    todayDateLabel: kz.todayDateLabel,
    tomorrowDateLabel: kz.tomorrowDateLabel,
    yesterdaySheetName,
    todaySheetName,
    tomorrowSheetName,
    isNightCarryoverWindow: kz.kzHour < NIGHT_CARRYOVER_CUTOFF_HOUR_KZ,
    availableDateSheets,
  };
}

// Lightweight XML helpers for OOXML parsing
function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9A-Fa-f]+);/g, (_, hex) =>
      String.fromCodePoint(Number.parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_, dec) =>
      String.fromCodePoint(Number.parseInt(dec, 10))
    );
}

function getAttr(tag: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${name}="([^"]*)"`);
  const m = tag.match(re);
  return m ? decodeXmlEntities(m[1]) : undefined;
}

function parseSharedStrings(xml: string): string[] {
  const result: string[] = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const block = siMatch[1];
    const parts: string[] = [];
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRegex.exec(block)) !== null) {
      parts.push(decodeXmlEntities(tMatch[1]));
    }
    result.push(parts.join(''));
  }
  return result;
}

function parseStylesFillMap(xml: string): (string | null)[] {
  const fills: (string | null)[] = [];
  const fillsBlock = xml.match(/<fills\b[^>]*>([\s\S]*?)<\/fills>/);
  if (fillsBlock) {
    const fillRegex = /<fill\b[^>]*>([\s\S]*?)<\/fill>/g;
    let fMatch: RegExpExecArray | null;
    while ((fMatch = fillRegex.exec(fillsBlock[1])) !== null) {
      const inner = fMatch[1];
      const pfMatch = inner.match(
        /<patternFill\b([^>]*)>([\s\S]*?)<\/patternFill>/
      );
      if (pfMatch) {
        const patternType = getAttr(pfMatch[1], 'patternType');
        if (patternType && patternType !== 'none') {
          const fgTag = pfMatch[2].match(/<fgColor\b([^>]*)\/?>/);
          const rgb = fgTag ? getAttr(fgTag[1], 'rgb') || null : null;
          fills.push(rgb);
          continue;
        }
      }
      fills.push(null);
    }
  }

  const xfs: (string | null)[] = [];
  const cellXfsBlock = xml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/);
  if (cellXfsBlock) {
    const xfRegex = /<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g;
    let xfMatch: RegExpExecArray | null;
    while ((xfMatch = xfRegex.exec(cellXfsBlock[1])) !== null) {
      const fillIdRaw = getAttr(xfMatch[1], 'fillId');
      const fillId = fillIdRaw ? Number.parseInt(fillIdRaw, 10) : 0;
      xfs.push(fills[fillId] ?? null);
    }
  }

  return xfs;
}

interface ParsedSheetRow {
  rowNumber: number;
  values: Record<string, string>;
  fills: Record<string, string | null>;
}

function parseWorksheetRows(
  sheetXml: string,
  sharedStrings: string[],
  xfFills: (string | null)[]
): ParsedSheetRow[] {
  const rows: ParsedSheetRow[] = [];
  const rowRegex = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const rowAttrs = rowMatch[1];
    const rowContent = rowMatch[2];
    const rowNumber = Number.parseInt(getAttr(rowAttrs, 'r') || '0', 10);
    const values: Record<string, string> = {};
    const fills: Record<string, string | null> = {};

    const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = cellRegex.exec(rowContent)) !== null) {
      const cAttrs = cMatch[1];
      const cBody = cMatch[2] || '';
      const ref = getAttr(cAttrs, 'r') || '';
      const col = ref.replace(/\d+/g, '');
      if (!col) continue;

      const styleIdxRaw = getAttr(cAttrs, 's');
      const styleIdx = styleIdxRaw ? Number.parseInt(styleIdxRaw, 10) : 0;
      const bg = xfFills[styleIdx] ?? null;
      if (bg) fills[col] = bg;

      const cellType = getAttr(cAttrs, 't');
      let val = '';
      if (cellType === 's') {
        const vMatch = cBody.match(/<v>([\s\S]*?)<\/v>/);
        if (vMatch) {
          const idx = Number.parseInt(vMatch[1], 10);
          val = sharedStrings[idx] ?? '';
        }
      } else if (cellType === 'inlineStr') {
        const parts: string[] = [];
        const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tMatch: RegExpExecArray | null;
        while ((tMatch = tRegex.exec(cBody)) !== null) {
          parts.push(decodeXmlEntities(tMatch[1]));
        }
        val = parts.join('');
      } else {
        const vMatch = cBody.match(/<v>([\s\S]*?)<\/v>/);
        if (vMatch) {
          val = decodeXmlEntities(vMatch[1]);
        }
      }

      if (val) {
        values[col] = val.trim();
      }
    }

    if (Object.keys(values).length > 0 || Object.keys(fills).length > 0) {
      rows.push({ rowNumber, values, fills });
    }
  }

  return rows;
}

export interface ParsedXlsxPlannerResult {
  dateScope: DateScopeMode;
  sheetName: string;
  todaySheetName: string | null;
  tomorrowSheetName: string | null;
  todayDateLabel: string;
  tomorrowDateLabel: string;
  todayDateKey: number;
  availableDateSheets: string[];
  cities: CityConfig[];
  rows: PlannerRow[];
  trucks: SheetTruckRecord[];
  stats: {
    totalParsedTrucks: number;
    loadingTotal: number;
    waitingTotal: number;
    plannedTotal: number;
    tomorrowPlannedExcluded: number;
    cancelledTotal: number;
  };
}

function sheetHasUnfinishedNonGreenTrucks(
  sheetXml: string,
  sharedStrings: string[],
  xfFills: (string | null)[]
): boolean {
  if (!sheetXml) return false;
  const rawRows = parseWorksheetRows(sheetXml, sharedStrings, xfFills);

  let routeCol = 'B';
  let carrierCol = 'G';
  let vehicleCol = 'H';
  let driverCol = 'I';

  const headerRow = rawRows.find((r) => r.rowNumber === 1) || rawRows[0];
  if (headerRow) {
    for (const [col, text] of Object.entries(headerRow.values)) {
      const norm = normalizeToken(text);
      if (norm.includes('маршрут')) routeCol = col;
      else if (norm.includes('перевозчик')) carrierCol = col;
      else if (
        norm.includes('автомобил') ||
        norm === 'авто' ||
        norm === 'транспорт'
      ) {
        vehicleCol = col;
      } else if (norm.includes('водител')) driverCol = col;
    }
  }

  for (const row of rawRows) {
    if (row.rowNumber === 1) continue;
    const colA = row.values['A'] || '';
    const colAFill = (row.fills['A'] || '').toUpperCase();
    const isYellowSection =
      colAFill.endsWith('FFFF00') || /^Первая\s+точка\s*[:：]/i.test(colA);
    if (isYellowSection && colA) continue;

    const routeRaw = row.values[routeCol] || '';
    if (!routeRaw) continue;

    const carrier = row.values[carrierCol] || '';
    const vehicle = row.values[vehicleCol] || '';
    const driver = row.values[driverCol] || '';

    const evaluated = evaluateTruckRowColor(
      [row.fills[carrierCol], row.fills[vehicleCol], row.fills[driverCol]],
      [carrier, vehicle, driver]
    );

    if (evaluated.status === 'waiting' || evaluated.status === 'planned') {
      return true;
    }
  }

  return false;
}

export async function parseGoogleSheetXlsxBuffer(
  buffer: ArrayBuffer | Buffer,
  options: {
    existingCities: CityConfig[];
    existingRows?: PlannerRow[];
    dateScope?: DateScopeMode;
    separateCargoParcel?: boolean;
    now?: Date;
  }
): Promise<ParsedXlsxPlannerResult> {
  const zip = await JSZip.loadAsync(buffer);

  const wbXml = await zip.file('xl/workbook.xml')?.async('string');
  const relsXml = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');
  if (!wbXml || !relsXml) {
    throw new Error('Некорректный XLSX-файл: отсутствует workbook.xml');
  }

  const relMap = new Map<string, string>();
  const relRegex = /<Relationship\b([^>]*?)\/?>/g;
  let rMatch: RegExpExecArray | null;
  while ((rMatch = relRegex.exec(relsXml)) !== null) {
    const id = getAttr(rMatch[1], 'Id');
    const target = getAttr(rMatch[1], 'Target');
    if (id && target) {
      relMap.set(id, `xl/${target.replace(/^\/+/, '').replace(/^xl\//, '')}`);
    }
  }

  const sheetTargetMap = new Map<string, string>();
  const sheetNames: string[] = [];
  const sheetTagRegex = /<sheet\b([^>]*?)\/?>/g;
  let sMatch: RegExpExecArray | null;
  while ((sMatch = sheetTagRegex.exec(wbXml)) !== null) {
    const name = getAttr(sMatch[1], 'name');
    const rId = getAttr(sMatch[1], 'r:id');
    if (name && rId && relMap.has(rId)) {
      sheetNames.push(name);
      sheetTargetMap.set(name, relMap.get(rId)!);
    }
  }

  const resolved = resolveTodayTomorrowSheets(sheetNames, options.now);
  const dateScope: DateScopeMode = options.dateScope || 'today-tomorrow';

  const [sstXml, stylesXml] = await Promise.all([
    zip.file('xl/sharedStrings.xml')?.async('string') ?? Promise.resolve(''),
    zip.file('xl/styles.xml')?.async('string') ?? Promise.resolve(''),
  ]);
  const sharedStrings = sstXml ? parseSharedStrings(sstXml) : [];
  const xfFills = stylesXml ? parseStylesFillMap(stylesXml) : [];

  // Night-shift rule: between 00:00 and 07:59 KZ, keep yesterday's sheet active
  // as long as it still has trucks that are not green yet (waiting or planned).
  // Once all non-cancelled trucks turn green OR at 08:00 KZ, switch to calendar today.
  let activeTodaySheetName = resolved.todaySheetName;
  let activeTomorrowSheetName = resolved.tomorrowSheetName;
  let activeTodayDateLabel = resolved.todayDateLabel;
  let activeTomorrowDateLabel = resolved.tomorrowDateLabel;
  let activeTodayDateKey = resolved.todayKey;

  const preloadedSheetXml = new Map<string, string>();

  if (
    resolved.isNightCarryoverWindow &&
    resolved.yesterdaySheetName &&
    sheetTargetMap.has(resolved.yesterdaySheetName)
  ) {
    const yesterdayXml =
      (await zip
        .file(sheetTargetMap.get(resolved.yesterdaySheetName)!)
        ?.async('string')) ?? '';
    preloadedSheetXml.set(resolved.yesterdaySheetName, yesterdayXml);

    if (sheetHasUnfinishedNonGreenTrucks(yesterdayXml, sharedStrings, xfFills)) {
      activeTodaySheetName = resolved.yesterdaySheetName;
      activeTodayDateLabel = resolved.yesterdayDateLabel;
      activeTodayDateKey = resolved.yesterdayKey;
      activeTomorrowSheetName =
        resolved.todaySheetName !== resolved.yesterdaySheetName
          ? resolved.todaySheetName
          : null;
      activeTomorrowDateLabel = resolved.todayDateLabel;
    }
  }

  const activeAvailableSheets: string[] = [];
  if (activeTodaySheetName) activeAvailableSheets.push(activeTodaySheetName);
  if (activeTomorrowSheetName) activeAvailableSheets.push(activeTomorrowSheetName);

  const sheetsToRead: { sheetName: string; dayBucket: 'today' | 'tomorrow' }[] =
    [];
  if (
    (dateScope === 'today-tomorrow' || dateScope === 'today') &&
    activeTodaySheetName &&
    sheetTargetMap.has(activeTodaySheetName)
  ) {
    sheetsToRead.push({
      sheetName: activeTodaySheetName,
      dayBucket: 'today',
    });
  }
  if (
    (dateScope === 'today-tomorrow' || dateScope === 'tomorrow') &&
    activeTomorrowSheetName &&
    sheetTargetMap.has(activeTomorrowSheetName)
  ) {
    sheetsToRead.push({
      sheetName: activeTomorrowSheetName,
      dayBucket: 'tomorrow',
    });
  }

  if (sheetsToRead.length === 0) {
    throw new Error(
      dateScope === 'tomorrow'
        ? `Лист на завтра (${activeTomorrowDateLabel}) ещё не создан в Google Таблице.`
        : `В таблице не найдены листы за сегодня (${activeTodayDateLabel}) или завтра (${activeTomorrowDateLabel}).`
    );
  }

  const sheetXmlList = await Promise.all(
    sheetsToRead.map(async (item) => {
      const cached = preloadedSheetXml.get(item.sheetName);
      if (cached !== undefined) return cached;
      return (
        (await zip.file(sheetTargetMap.get(item.sheetName)!)?.async('string')) ??
        ''
      );
    })
  );

  const workingCities: CityConfig[] = options.existingCities.map((c) => ({
    ...c,
    aliases: [...c.aliases],
  }));

  const existingUnloadingMap = new Map<string, number>();
  for (const prev of options.existingRows || []) {
    if (prev.unloadingCount > 0) {
      existingUnloadingMap.set(
        `${normalizeToken(prev.hubName)}||${normalizeToken(prev.route)}`,
        prev.unloadingCount
      );
    }
  }

  const trucks: SheetTruckRecord[] = [];
  const aggMap = new Map<
    string,
    {
      cityId: string;
      hubName: string;
      route: string;
      loadingCount: number;
      waitingCount: number;
      plannedCount: number;
      cancelledCount: number;
    }
  >();

  let loadingTotal = 0;
  let waitingTotal = 0;
  let plannedTotal = 0;
  let tomorrowPlannedExcluded = 0;
  let cancelledTotal = 0;

  for (let sheetIdx = 0; sheetIdx < sheetsToRead.length; sheetIdx++) {
    const { sheetName, dayBucket } = sheetsToRead[sheetIdx];
    const sheetXml = sheetXmlList[sheetIdx];
    if (!sheetXml) continue;

    const rawRows = parseWorksheetRows(sheetXml, sharedStrings, xfFills);

    let routeCol = 'B';
    let lastPointCol = 'C';
    let carrierCol = 'G';
    let vehicleCol = 'H';
    let driverCol = 'I';

    const headerRow = rawRows.find((r) => r.rowNumber === 1) || rawRows[0];
    if (headerRow) {
      for (const [col, text] of Object.entries(headerRow.values)) {
        const norm = normalizeToken(text);
        if (norm.includes('маршрут')) routeCol = col;
        else if (norm.includes('последн') && norm.includes('точк')) {
          lastPointCol = col;
        } else if (norm.includes('перевозчик')) carrierCol = col;
        else if (
          norm.includes('автомобил') ||
          norm === 'авто' ||
          norm === 'транспорт'
        ) {
          vehicleCol = col;
        } else if (norm.includes('водител')) driverCol = col;
      }
    }

    let currentHubName = '';

    for (const row of rawRows) {
      if (row.rowNumber === 1) continue;

      const colA = row.values['A'] || '';
      const colAFill = (row.fills['A'] || '').toUpperCase();
      const routeRaw = row.values[routeCol] || '';
      const lastPointRaw = row.values[lastPointCol] || '';

      const isYellowSection =
        colAFill.endsWith('FFFF00') || /^Первая\s+точка\s*[:：]/i.test(colA);
      if (isYellowSection && colA) {
        currentHubName = cleanHubHeaderName(colA);
        continue;
      }

      if (!routeRaw) continue;

      let hubName = currentHubName;
      if (!hubName) {
        const firstHop = routeRaw
          .replace(/^\d+\s+/, '')
          .split(/\s*-\s*/)[0]
          ?.trim();
        hubName = firstHop || 'Общий хаб';
      }

      const city = resolveCityForHub(hubName, workingCities);
      const route = parseRouteDestination(
        routeRaw,
        lastPointRaw,
        Boolean(options.separateCargoParcel)
      );

      const carrier = row.values[carrierCol] || '';
      const vehicle = row.values[vehicleCol] || '';
      const driver = row.values[driverCol] || '';

      const evaluated = evaluateTruckRowColor(
        [row.fills[carrierCol], row.fills[vehicleCol], row.fills[driverCol]],
        [carrier, vehicle, driver]
      );

      // Tomorrow's uncolored trucks are scheduled for tomorrow (after 23:59) -> DO NOT add to /данные!
      const effectiveStatus: TruckColorStatus =
        dayBucket === 'tomorrow' && evaluated.status === 'planned'
          ? 'planned-tomorrow'
          : evaluated.status;

      const key = `${hubName}||${route}`;
      let agg = aggMap.get(key);
      if (!agg) {
        agg = {
          cityId: city.id,
          hubName,
          route,
          loadingCount: 0,
          waitingCount: 0,
          plannedCount: 0,
          cancelledCount: 0,
        };
        aggMap.set(key, agg);
      }

      if (effectiveStatus === 'loading') {
        agg.loadingCount++;
        loadingTotal++;
      } else if (effectiveStatus === 'waiting') {
        agg.waitingCount++;
        waitingTotal++;
      } else if (effectiveStatus === 'planned') {
        // Only TODAY's planned rows are counted in data
        agg.plannedCount++;
        plannedTotal++;
      } else if (effectiveStatus === 'planned-tomorrow') {
        tomorrowPlannedExcluded++;
      } else if (effectiveStatus === 'cancelled') {
        agg.cancelledCount++;
        cancelledTotal++;
      }

      if (effectiveStatus !== 'unassigned') {
        trucks.push({
          id: `tr-${sheetName}-${row.rowNumber}`,
          rowNumber: row.rowNumber,
          sheetName,
          dayBucket,
          cityId: city.id,
          hubName,
          route,
          rawRoute: routeRaw,
          carrier,
          vehicle,
          driver,
          status: effectiveStatus,
          fillColorHex: evaluated.dominantHex,
        });
      }
    }
  }

  const nowIso = (options.now || new Date()).toISOString();
  const aggregatedRows: PlannerRow[] = [];

  for (const agg of aggMap.values()) {
    const unloadingKey = `${normalizeToken(agg.hubName)}||${normalizeToken(agg.route)}`;
    const unloadingCount = existingUnloadingMap.get(unloadingKey) || 0;

    const noteParts: string[] = [];
    if (agg.plannedCount > 0) {
      noteParts.push(`запланировано: ${agg.plannedCount}`);
    }
    if (agg.cancelledCount > 0) {
      noteParts.push(`отказ/поломка: ${agg.cancelledCount}`);
    }

    aggregatedRows.push({
      id: `gs-${slugifyCityId(agg.hubName)}-${slugifyCityId(agg.route)}`,
      cityId: agg.cityId,
      hubName: agg.hubName,
      route: agg.route,
      loadingCount: agg.loadingCount,
      waitingCount: agg.waitingCount,
      unloadingCount,
      plannedCount: agg.plannedCount,
      cancelledCount: agg.cancelledCount,
      note: noteParts.join(' · '),
      updatedAt: nowIso,
    });
  }

  const activeSheetLabel = sheetsToRead.map((s) => s.sheetName).join(' + ');

  return {
    dateScope,
    sheetName: activeSheetLabel,
    todaySheetName: activeTodaySheetName,
    tomorrowSheetName: activeTomorrowSheetName,
    todayDateLabel: activeTodayDateLabel,
    tomorrowDateLabel: activeTomorrowDateLabel,
    todayDateKey: activeTodayDateKey,
    availableDateSheets: activeAvailableSheets,
    cities: workingCities,
    rows: aggregatedRows,
    trucks,
    stats: {
      totalParsedTrucks: trucks.length,
      loadingTotal,
      waitingTotal,
      plannedTotal,
      tomorrowPlannedExcluded,
      cancelledTotal,
    },
  };
}
