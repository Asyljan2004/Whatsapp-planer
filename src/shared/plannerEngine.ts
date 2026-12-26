import type {
  BotCommandResult,
  BotFormatSettings,
  CityConfig,
  PlannerRow,
} from './types.ts';

export function normalizeToken(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function slugifyCityId(name: string): string {
  const map: Record<string, string> = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh',
    з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
    п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts',
    ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  };

  const lower = name.toLowerCase().trim();
  let result = '';
  for (const ch of lower) {
    if (map[ch] !== undefined) {
      result += map[ch];
    } else if (/[a-z0-9]/.test(ch)) {
      result += ch;
    } else if (/[\s_-]/.test(ch)) {
      result += '-';
    }
  }
  return result.replace(/-+/g, '-').replace(/^-|-$/g, '') || `city-${Date.now()}`;
}

export function formatRouteLine(
  row: PlannerRow,
  settings: BotFormatSettings
): string | null {
  const parts: string[] = [];

  if (row.loadingCount > 0) {
    const emoji = settings.loadingEmoji ? ` ${settings.loadingEmoji}` : '';
    parts.push(`${row.loadingCount} грузится${emoji}`);
  }

  if (row.waitingCount > 0) {
    const emoji = settings.waitingEmoji ? ` ${settings.waitingEmoji}` : '';
    parts.push(`${row.waitingCount} ожидают погрузку${emoji}`);
  }

  if (row.unloadingCount > 0) {
    const onlyUnloading = row.loadingCount === 0 && row.waitingCount === 0;
    const unloadingIcon = settings.unloadingEmoji
      ? ` ${settings.unloadingEmoji}`
      : onlyUnloading && settings.showUnloadingEmojiWhenOnlyUnloading && settings.waitingEmoji
        ? ` ${settings.waitingEmoji}`
        : '';
    parts.push(`${row.unloadingCount} на выгрузке${unloadingIcon}`);
  }

  const plannedCount = row.plannedCount ?? 0;
  if (settings.includePlannedInReply && plannedCount > 0) {
    const emoji = settings.plannedEmoji ?? '⚪';
    const plannedIcon = emoji ? ` ${emoji}` : '';
    parts.push(`${plannedCount} запланировано${plannedIcon}`);
  }

  if (parts.length === 0) {
    if (!settings.includeEmptyRoutes) {
      return null;
    }
    return `${row.route} — нет активных машин`;
  }

  return `${row.route} ${parts.join(' ')}`;
}

export function formatHubBlocks(
  rows: PlannerRow[],
  cities: CityConfig[],
  settings: BotFormatSettings
): { text: string; hubNames: string[] } {
  const cityOrder = new Map<string, number>();
  cities.forEach((c, idx) => cityOrder.set(c.id, c.sortOrder ?? idx + 1));

  // Preserve hub order grouped by city sortOrder, then appearance order
  const hubGroups = new Map<string, { cityOrder: number; rows: PlannerRow[] }>();

  for (const row of rows) {
    const key = row.hubName.trim() || 'Без хаба';
    const existing = hubGroups.get(key);
    if (existing) {
      existing.rows.push(row);
    } else {
      hubGroups.set(key, {
        cityOrder: cityOrder.get(row.cityId) ?? 999,
        rows: [row],
      });
    }
  }

  const orderedHubs = Array.from(hubGroups.entries()).sort(
    (a, b) => a[1].cityOrder - b[1].cityOrder
  );

  const blocks: string[] = [];
  const hubNames: string[] = [];

  let totalLoading = 0;
  let totalWaiting = 0;
  let totalUnloading = 0;
  let totalPlanned = 0;

  for (const [hubName, group] of orderedHubs) {
    const lines: string[] = [];
    for (const row of group.rows) {
      totalLoading += row.loadingCount;
      totalWaiting += row.waitingCount;
      totalUnloading += row.unloadingCount;
      totalPlanned += row.plannedCount ?? 0;
      const line = formatRouteLine(row, settings);
      if (line) {
        lines.push(line);
      }
    }
    if (lines.length > 0) {
      hubNames.push(hubName);
      blocks.push(`${hubName}\n${lines.join('\n')}`);
    }
  }

  if (blocks.length === 0) {
    return { text: '', hubNames: [] };
  }

  if (settings.showTotalsFooter) {
    const summaryParts: string[] = [];
    if (totalLoading > 0) summaryParts.push(`грузится: ${totalLoading}`);
    if (totalWaiting > 0) summaryParts.push(`ожидают: ${totalWaiting}`);
    if (totalUnloading > 0) summaryParts.push(`выгрузка: ${totalUnloading}`);
    if (settings.includePlannedInReply && totalPlanned > 0) {
      summaryParts.push(`запланировано: ${totalPlanned}`);
    }
    if (summaryParts.length > 0) {
      blocks.push(`Итого: ${summaryParts.join(' · ')}`);
    }
  }

  return {
    text: blocks.join('\n\n'),
    hubNames,
  };
}

function matchCitiesAndHubs(
  queryArg: string,
  cities: CityConfig[],
  rows: PlannerRow[]
): {
  matchedCities: CityConfig[];
  matchedHubNames: string[];
  unmatchedTokens: string[];
} {
  const rawSegments = queryArg
    .split(/[,;\n+]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const matchedCityMap = new Map<string, CityConfig>();
  const matchedHubSet = new Set<string>();
  const unmatchedTokens: string[] = [];

  const uniqueHubs = Array.from(new Set(rows.map((r) => r.hubName)));

  const matchSingleSegment = (segment: string): boolean => {
    const norm = normalizeToken(segment);
    if (!norm) return false;

    // 1. Exact hub match or prefix/substring hub match (e.g. "HUB2", "HUB Astana")
    const hubMatches = uniqueHubs.filter((hub) => {
      const normHub = normalizeToken(hub);
      return (
        normHub === norm ||
        normHub.startsWith(norm) ||
        (norm.includes('hub') && normHub.includes(norm))
      );
    });
    if (hubMatches.length > 0) {
      hubMatches.forEach((h) => matchedHubSet.add(h));
      return true;
    }

    // 2. Exact city name or alias match
    const exactCity = cities.find((c) => {
      if (normalizeToken(c.name) === norm || normalizeToken(c.id) === norm) {
        return true;
      }
      return c.aliases.some((alias) => normalizeToken(alias) === norm);
    });
    if (exactCity) {
      matchedCityMap.set(exactCity.id, exactCity);
      return true;
    }

    // 3. Prefix match on city name or aliases (min 3 chars to avoid noise)
    if (norm.length >= 3) {
      const prefixCity = cities.find((c) => {
        if (normalizeToken(c.name).startsWith(norm)) return true;
        return c.aliases.some((alias) => normalizeToken(alias).startsWith(norm));
      });
      if (prefixCity) {
        matchedCityMap.set(prefixCity.id, prefixCity);
        return true;
      }
    }

    return false;
  };

  for (const seg of rawSegments) {
    if (matchSingleSegment(seg)) {
      continue;
    }
    // If segment had spaces (e.g. "/данные Астана Алматы"), try individual words
    const words = seg.split(/\s+/).filter(Boolean);
    if (words.length > 1) {
      let anyMatched = false;
      const localUnmatched: string[] = [];
      for (const word of words) {
        if (matchSingleSegment(word)) {
          anyMatched = true;
        } else {
          localUnmatched.push(word);
        }
      }
      if (!anyMatched) {
        unmatchedTokens.push(seg);
      } else if (localUnmatched.length > 0) {
        unmatchedTokens.push(...localUnmatched);
      }
    } else {
      unmatchedTokens.push(seg);
    }
  }

  return {
    matchedCities: Array.from(matchedCityMap.values()),
    matchedHubNames: Array.from(matchedHubSet),
    unmatchedTokens,
  };
}

export function buildCitiesListReply(
  cities: CityConfig[],
  rows: PlannerRow[]
): string {
  const sorted = [...cities].sort((a, b) => a.sortOrder - b.sortOrder);
  const primary = sorted.filter((c) => c.isPrimary);
  const extra = sorted.filter((c) => !c.isPrimary);

  const countActiveForCity = (cityId: string): number =>
    rows
      .filter((r) => r.cityId === cityId)
      .reduce(
        (sum, r) => sum + r.loadingCount + r.waitingCount + r.unloadingCount,
        0
      );

  const formatCityItem = (c: CityConfig): string => {
    const total = countActiveForCity(c.id);
    const shortAlias = c.aliases.find(
      (a) => a.length <= 4 && normalizeToken(a) !== normalizeToken(c.name)
    );
    const aliasHint = shortAlias ? ` (${shortAlias})` : '';
    return `• ${c.name}${aliasHint} — ${total} маш.  →  /данные ${c.name}`;
  };

  const lines: string[] = ['Основные города (выводятся по команде /данные):'];
  if (primary.length > 0) {
    lines.push(...primary.map(formatCityItem));
  } else {
    lines.push('• Не настроены');
  }

  if (extra.length > 0) {
    lines.push('');
    lines.push('Дополнительные города (через фильтр):');
    lines.push(...extra.map(formatCityItem));
  }

  return lines.join('\n');
}

export function buildHelpReply(cities: CityConfig[]): string {
  const primaryNames = [...cities]
    .filter((c) => c.isPrimary)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((c) => c.name);

  const extraNames = [...cities]
    .filter((c) => !c.isPrimary)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((c) => c.name);

  const lines = [
    'Команды WhatsApp-бота планера:',
    '',
    '/данные — сводка по основным городам (' +
      (primaryNames.join(', ') || 'все') +
      ')',
    '/данные Астана — сводка только по Астане (HUB Astana, HUB2 Astana)',
    '/данные Депо — сводка по Депо',
    '/данные Алматы — сводка по Алматы',
    '/данные Шымкент — сводка по Шымкенту',
    '/данные Астана, Алматы — сразу несколько городов',
    '/данные HUB2 — фильтр по конкретному хабу',
    '/данные Астана сегодня — только сегодняшний лист',
    '/данные Астана завтра — ранние погрузки с завтрашнего листа (без запланированных)',
    '/направление Алматы — где сейчас машины на Алматы',
    '/города — список всех городов и сокращений',
  ];

  if (extraNames.length > 0) {
    lines.push('');
    lines.push(`Доп. города: ${extraNames.join(', ')}`);
  }

  return lines.join('\n');
}

export function executeBotCommand(
  rawMessage: string,
  rows: PlannerRow[],
  cities: CityConfig[],
  settings: BotFormatSettings
): BotCommandResult {
  const trimmed = rawMessage.trim();
  if (!trimmed) {
    return {
      commandType: 'help',
      reply: buildHelpReply(cities),
      matchedCityNames: [],
      matchedHubNames: [],
      status: 'help',
    };
  }

  const normalizedFull = normalizeToken(trimmed.replace(/^\//, ''));
  const firstSpaceIdx = trimmed.indexOf(' ');
  const rawHead =
    firstSpaceIdx === -1 ? trimmed : trimmed.slice(0, firstSpaceIdx);
  const rawArgs =
    firstSpaceIdx === -1 ? '' : trimmed.slice(firstSpaceIdx + 1).trim();
  const cmdHead = normalizeToken(rawHead.replace(/^\//, ''));

  // Help commands
  if (
    cmdHead === 'помощь' ||
    cmdHead === 'help' ||
    cmdHead === 'старт' ||
    cmdHead === 'start' ||
    cmdHead === 'команды'
  ) {
    return {
      commandType: 'help',
      reply: buildHelpReply(cities),
      matchedCityNames: [],
      matchedHubNames: [],
      status: 'help',
    };
  }

  // Cities list command
  if (cmdHead === 'города' || cmdHead === 'cities' || cmdHead === 'хабы') {
    return {
      commandType: 'cities',
      reply: buildCitiesListReply(cities, rows),
      matchedCityNames: [],
      matchedHubNames: [],
      status: 'ok',
    };
  }

  // Direction search command: /направление Шым
  if (
    cmdHead === 'направление' ||
    cmdHead === 'рейс' ||
    cmdHead === 'маршрут' ||
    cmdHead === 'route'
  ) {
    if (!rawArgs) {
      return {
        commandType: 'direction',
        reply: 'Укажите направление после команды. Например: /направление Алматы',
        matchedCityNames: [],
        matchedHubNames: [],
        status: 'not-found',
      };
    }
    const normTarget = normalizeToken(rawArgs);
    // Also resolve alias to city name or short alias
    const matchingCity = cities.find(
      (c) =>
        normalizeToken(c.name) === normTarget ||
        c.aliases.some((a) => normalizeToken(a) === normTarget)
    );
    const searchTerms = new Set<string>([normTarget]);
    if (matchingCity) {
      searchTerms.add(normalizeToken(matchingCity.name));
      matchingCity.aliases.forEach((a) => searchTerms.add(normalizeToken(a)));
    }

    const filtered = rows.filter((row) => {
      const routeNorm = normalizeToken(row.route);
      for (const term of searchTerms) {
        if (
          term.length >= 2 &&
          (routeNorm === term ||
            routeNorm.split(/[\s-]+/).includes(term) ||
            routeNorm.includes(term))
        ) {
          return true;
        }
      }
      return false;
    });

    const formatted = formatHubBlocks(filtered, cities, settings);
    if (!formatted.text) {
      return {
        commandType: 'direction',
        reply: `По направлению «${rawArgs}» сейчас нет активных машин в планере.`,
        matchedCityNames: [],
        matchedHubNames: [],
        status: 'not-found',
      };
    }

    return {
      commandType: 'direction',
      reply: formatted.text,
      matchedCityNames: matchingCity ? [matchingCity.name] : [rawArgs],
      matchedHubNames: formatted.hubNames,
      status: 'ok',
    };
  }

  // Main /данные command (supports "/данные", "данные", "/данные Астана", "данные все", "/данные все")
  const isDataCommand =
    cmdHead === 'данные' ||
    cmdHead === 'data' ||
    cmdHead === 'статус' ||
    cmdHead === 'сводка' ||
    cmdHead === 'планер';

  if (isDataCommand) {
    const normArgs = normalizeToken(rawArgs);

    // No filter -> primary cities (Астана, Депо, Алматы, Шымкент)
    if (!normArgs) {
      const primaryIds = new Set(
        cities.filter((c) => c.isPrimary).map((c) => c.id)
      );
      const primaryRows =
        primaryIds.size > 0
          ? rows.filter((r) => primaryIds.has(r.cityId))
          : rows;
      const formatted = formatHubBlocks(primaryRows, cities, settings);
      if (!formatted.text) {
        return {
          commandType: 'data',
          reply: 'По основным городам сейчас нет активных машин в планере.',
          matchedCityNames: [],
          matchedHubNames: [],
          status: 'not-found',
        };
      }
      return {
        commandType: 'data',
        reply: formatted.text,
        matchedCityNames: cities
          .filter((c) => primaryIds.has(c.id))
          .map((c) => c.name),
        matchedHubNames: formatted.hubNames,
        status: 'ok',
      };
    }

    // "/данные все" -> every city including extra cities
    if (normArgs === 'все' || normArgs === 'all') {
      const formatted = formatHubBlocks(rows, cities, settings);
      if (!formatted.text) {
        return {
          commandType: 'data',
          reply: 'В планере сейчас нет активных машин.',
          matchedCityNames: [],
          matchedHubNames: [],
          status: 'not-found',
        };
      }
      return {
        commandType: 'data',
        reply: formatted.text,
        matchedCityNames: cities.map((c) => c.name),
        matchedHubNames: formatted.hubNames,
        status: 'ok',
      };
    }

    // Filtered by city or hub
    const { matchedCities, matchedHubNames, unmatchedTokens } =
      matchCitiesAndHubs(rawArgs, cities, rows);

    if (matchedCities.length === 0 && matchedHubNames.length === 0) {
      const available = [...cities]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((c) => c.name)
        .join(', ');
      return {
        commandType: 'data',
        reply: `Город или хаб «${rawArgs}» не найден в планере.\nДоступные города: ${available}\n\nПример: /данные Астана`,
        matchedCityNames: [],
        matchedHubNames: [],
        status: 'not-found',
      };
    }

    const cityIdSet = new Set(matchedCities.map((c) => c.id));
    const hubNameSet = new Set(matchedHubNames);
    const includesDepo = cityIdSet.has('depo');

    const filteredRows = rows.filter(
      (r) =>
        cityIdSet.has(r.cityId) ||
        hubNameSet.has(r.hubName) ||
        (includesDepo && /\bhub2\b/i.test(r.hubName))
    );

    const formatted = formatHubBlocks(filteredRows, cities, settings);
    if (!formatted.text) {
      const labels = [
        ...matchedCities.map((c) => c.name),
        ...matchedHubNames,
      ].join(', ');
      return {
        commandType: 'data',
        reply: `По запросу «${labels}» сейчас нет активных машин на погрузке или выгрузке.`,
        matchedCityNames: matchedCities.map((c) => c.name),
        matchedHubNames,
        status: 'not-found',
      };
    }

    let replyText = formatted.text;
    if (unmatchedTokens.length > 0) {
      replyText += `\n\nНе найдены: ${unmatchedTokens.join(', ')}`;
    }

    return {
      commandType: 'data',
      reply: replyText,
      matchedCityNames: matchedCities.map((c) => c.name),
      matchedHubNames: formatted.hubNames,
      status: 'ok',
    };
  }

  // Fallback: if user typed just a city name directly without "/данные", e.g. "Астана"
  if (normalizedFull) {
    const directMatch = matchCitiesAndHubs(trimmed, cities, rows);
    if (
      directMatch.unmatchedTokens.length === 0 &&
      (directMatch.matchedCities.length > 0 ||
        directMatch.matchedHubNames.length > 0)
    ) {
      return executeBotCommand(`/данные ${trimmed}`, rows, cities, settings);
    }
  }

  return {
    commandType: 'unknown',
    reply: `Неизвестная команда «${trimmed}».\nОтправьте /данные, /данные Астана или /помощь для списка команд.`,
    matchedCityNames: [],
    matchedHubNames: [],
    status: 'not-found',
  };
}

export interface ParsedImportResult {
  rows: Omit<PlannerRow, 'id' | 'updatedAt'>[];
  newCities: CityConfig[];
  skippedLines: number;
}

function splitCsvOrTsvLine(line: string, delimiter: string): string[] {
  if (delimiter === '\t') {
    return line.split('\t').map((cell) => cell.trim());
  }
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

export function parsePlannerImport(
  rawText: string,
  existingCities: CityConfig[]
): ParsedImportResult {
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return { rows: [], newCities: [], skippedLines: 0 };
  }

  const sample = lines[0];
  const delimiter = sample.includes('\t')
    ? '\t'
    : sample.includes(';')
      ? ';'
      : ',';

  const workingCities = [...existingCities];
  const newCities: CityConfig[] = [];
  const parsedRows: Omit<PlannerRow, 'id' | 'updatedAt'>[] = [];
  let skippedLines = 0;

  const findOrCreateCity = (rawCity: string): CityConfig => {
    const norm = normalizeToken(rawCity);
    const existing = workingCities.find(
      (c) =>
        normalizeToken(c.name) === norm ||
        c.aliases.some((a) => normalizeToken(a) === norm)
    );
    if (existing) return existing;

    const created: CityConfig = {
      id: slugifyCityId(rawCity),
      name: rawCity.trim(),
      aliases: [norm],
      isPrimary: false,
      sortOrder: workingCities.length + 1,
    };
    workingCities.push(created);
    newCities.push(created);
    return created;
  };

  for (let i = 0; i < lines.length; i++) {
    const cells = splitCsvOrTsvLine(lines[i], delimiter);
    if (cells.length < 4) {
      skippedLines++;
      continue;
    }

    // Detect header row on first line
    if (i === 0) {
      const firstCellNorm = normalizeToken(cells[0]);
      const thirdCellNorm = normalizeToken(cells[2] || '');
      if (
        firstCellNorm.includes('город') ||
        firstCellNorm === 'city' ||
        thirdCellNorm.includes('направлен') ||
        thirdCellNorm === 'route'
      ) {
        continue;
      }
    }

    const cityRaw = cells[0];
    const hubName = cells[1];
    const route = cells[2];

    if (!cityRaw || !hubName || !route) {
      skippedLines++;
      continue;
    }

    const parseCount = (val?: string): number => {
      const n = Number.parseInt((val || '0').replace(/[^\d-]/g, ''), 10);
      if (Number.isNaN(n) || n < 0) return 0;
      return Math.min(n, 999);
    };

    const loadingCount = parseCount(cells[3]);
    const waitingCount = parseCount(cells[4]);
    const unloadingCount = parseCount(cells[5]);
    const note = (cells[6] || '').slice(0, 140);

    const city = findOrCreateCity(cityRaw);
    parsedRows.push({
      cityId: city.id,
      hubName: hubName.slice(0, 60),
      route: route.slice(0, 60),
      loadingCount,
      waitingCount,
      unloadingCount,
      note,
    });
  }

  return {
    rows: parsedRows,
    newCities,
    skippedLines,
  };
}
