import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Minus,
  Plus,
  RefreshCw,
  Send,
} from 'lucide-react';
import { executeBotCommand } from '../shared/plannerEngine';
import type {
  BotFormatSettings,
  CityConfig,
  DateScopeMode,
  PlannerRow,
  SheetSyncMeta,
} from '../shared/types';

export interface ChatMessage {
  id: string;
  role: 'user' | 'bot';
  text: string;
  time: string;
  commandRef?: string;
}

interface OverviewBotViewProps {
  cities: CityConfig[];
  rows: PlannerRow[];
  settings: BotFormatSettings;
  sheetSync: SheetSyncMeta;
  syncingSheet: boolean;
  chatMessages: ChatMessage[];
  sendingCommand: boolean;
  onSendCommand: (command: string) => Promise<void>;
  onClearChat: () => void;
  onSyncSheet: (params: {
    dateScope?: DateScopeMode;
    forceRefresh?: boolean;
  }) => Promise<void>;
  onUpdateRowCount: (
    row: PlannerRow,
    field: 'loadingCount' | 'waitingCount' | 'unloadingCount',
    delta: number
  ) => Promise<void>;
  onOpenAddModal: (cityId?: string) => void;
}

export function OverviewBotView({
  cities,
  rows,
  settings,
  sheetSync,
  syncingSheet,
  chatMessages,
  sendingCommand,
  onSendCommand,
  onClearChat,
  onSyncSheet,
  onUpdateRowCount,
  onOpenAddModal,
}: OverviewBotViewProps) {
  const [cityFilter, setCityFilter] = useState<string>('primary');
  const [commandInput, setCommandInput] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyRowKey, setBusyRowKey] = useState<string | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [chatMessages.length]);

  const sortedCities = [...cities].sort((a, b) => a.sortOrder - b.sortOrder);
  const primaryCities = sortedCities.filter((c) => c.isPrimary);
  const extraCities = sortedCities.filter((c) => !c.isPrimary);
  const primaryIdSet = new Set(primaryCities.map((c) => c.id));

  const visibleRows = rows.filter((row) => {
    if (cityFilter === 'primary') return primaryIdSet.has(row.cityId);
    if (cityFilter === 'extra') return !primaryIdSet.has(row.cityId);
    if (cityFilter === 'all') return true;
    if (cityFilter === 'depo') {
      return row.cityId === 'depo' || /\bhub2\b/i.test(row.hubName);
    }
    return row.cityId === cityFilter;
  });

  // Group visible rows by hubName preserving city sortOrder
  const cityOrderMap = new Map<string, number>();
  sortedCities.forEach((c, idx) => cityOrderMap.set(c.id, idx));

  const cityNameMap = new Map<string, string>();
  sortedCities.forEach((c) => cityNameMap.set(c.id, c.name));

  const hubMap = new Map<
    string,
    { hubName: string; cityId: string; cityName: string; order: number; rows: PlannerRow[] }
  >();
  for (const r of visibleRows) {
    const existing = hubMap.get(r.hubName);
    if (existing) {
      existing.rows.push(r);
    } else {
      const baseCityName = cityNameMap.get(r.cityId) || r.cityId;
      hubMap.set(r.hubName, {
        hubName: r.hubName,
        cityId: r.cityId,
        cityName: /\bhub2\b/i.test(r.hubName)
          ? `${baseCityName} · Депо Астаны`
          : baseCityName,
        order: cityOrderMap.get(r.cityId) ?? 999,
        rows: [r],
      });
    }
  }
  const hubGroups = Array.from(hubMap.values()).sort((a, b) => a.order - b.order);

  const totalLoading = visibleRows.reduce((s, r) => s + r.loadingCount, 0);
  const totalWaiting = visibleRows.reduce((s, r) => s + r.waitingCount, 0);
  const totalPlanned = visibleRows.reduce((s, r) => s + (r.plannedCount ?? 0), 0);
  const totalUnloading = visibleRows.reduce((s, r) => s + r.unloadingCount, 0);

  const quickCommands = [
    '/данные',
    ...primaryCities.slice(0, 4).map((c) => `/данные ${c.name}`),
    ...(extraCities.length > 0 ? [`/данные ${extraCities[0].name}`] : []),
    '/города',
  ];

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // Clipboard fallback ignored silently if restricted
    }
  };

  const handleFormSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cmd = commandInput.trim();
    if (!cmd || sendingCommand) return;
    setCommandInput('');
    await onSendCommand(cmd);
  };

  const handleStep = async (
    row: PlannerRow,
    field: 'loadingCount' | 'waitingCount' | 'unloadingCount',
    delta: number
  ) => {
    const key = `${row.id}-${field}`;
    if (busyRowKey === key) return;
    if (delta < 0 && row[field] <= 0) return;
    setBusyRowKey(key);
    try {
      await onUpdateRowCount(row, field, delta);
    } finally {
      setBusyRowKey(null);
    }
  };

  // Compute live preview of current filter for one-click copy
  const currentFilterCommand =
    cityFilter === 'primary'
      ? '/данные'
      : cityFilter === 'all'
        ? '/данные все'
        : cityFilter === 'extra'
          ? '/города'
          : `/данные ${cityNameMap.get(cityFilter) || ''}`;

  const liveFilterSummary = executeBotCommand(
    currentFilterCommand,
    rows,
    cities,
    settings
  ).reply;

  const lastSyncedLabel = sheetSync.lastSyncedAt
    ? new Date(sheetSync.lastSyncedAt).toLocaleTimeString('ru-RU', {
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'не синхронизировано';

  return (
    <div className="space-y-5">
      {/* Connected Google Sheet Live Sync Strip */}
      <section
        aria-label="Синхронизация с Google Таблицей планера"
        className="bg-white border border-slate-200 rounded-xl px-4 sm:px-5 py-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3"
      >
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span className="font-semibold text-slate-900">
              Google Таблица планера
            </span>
            <span className="text-slate-300" aria-hidden="true">
              ·
            </span>
            <span className="text-slate-600">
              Обновлено: <span className="font-mono tabular-nums">{lastSyncedLabel}</span>
            </span>
            {sheetSync.spreadsheetUrl && (
              <>
                <span className="text-slate-300" aria-hidden="true">
                  ·
                </span>
                <a
                  href={sheetSync.spreadsheetUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-emerald-700 hover:underline font-medium"
                >
                  <span>Открыть таблицу</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </>
            )}
          </div>
          <p className="text-xs text-slate-600">
            Сегодня:{' '}
            <span className="font-mono tabular-nums font-medium text-slate-900">
              {sheetSync.todayDateLabel || '—'}
            </span>
            {sheetSync.todaySheetName ? ` (${sheetSync.todaySheetName})` : ' (нет листа)'}{' '}
            · Завтра:{' '}
            <span className="font-mono tabular-nums font-medium text-slate-900">
              {sheetSync.tomorrowDateLabel || '—'}
            </span>
            {sheetSync.tomorrowSheetName
              ? ` (${sheetSync.tomorrowSheetName} — только на погрузке/в очереди)`
              : ' (лист ещё не создан)'}
          </p>
          <p className="text-xs text-slate-500">
            Цвета (только с перевозчиком, авто и водителем): салатовый — грузится (
            <span className="font-mono tabular-nums text-emerald-700 font-semibold">
              {sheetSync.loadingTotal}
            </span>
            ) · бирюзовый — в очереди (
            <span className="font-mono tabular-nums text-blue-700 font-semibold">
              {sheetSync.waitingTotal}
            </span>
            ) · без заливки — запланировано сегодня (
            <span className="font-mono tabular-nums text-slate-700 font-semibold">
              {sheetSync.plannedTotal}
            </span>
            )
            {sheetSync.tomorrowPlannedExcluded > 0 && (
              <>
                {' '}
                · завтра запланировано (до 23:59 скрыто):{' '}
                <span className="font-mono tabular-nums text-slate-600">
                  {sheetSync.tomorrowPlannedExcluded}
                </span>
              </>
            )}{' '}
            · красный — исключено (
            <span className="font-mono tabular-nums text-red-700">
              {sheetSync.cancelledTotal}
            </span>
            )
          </p>
          {sheetSync.lastError && (
            <p className="text-xs text-red-700">{sheetSync.lastError}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex items-center gap-1.5">
            <label
              htmlFor="active-date-sheet-select"
              className="text-xs text-slate-600 whitespace-nowrap"
            >
              Даты:
            </label>
            <select
              id="active-date-sheet-select"
              value={sheetSync.dateScope || 'today-tomorrow'}
              disabled={syncingSheet}
              onChange={(e) =>
                onSyncSheet({
                  dateScope: e.target.value as DateScopeMode,
                  forceRefresh: false,
                })
              }
              className="h-9 px-2.5 text-xs bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:bg-white focus:outline-none focus:border-emerald-600"
            >
              <option value="today-tomorrow">
                Сегодня + завтра
              </option>
              <option value="today" disabled={!sheetSync.todaySheetName}>
                Только сегодня ({sheetSync.todaySheetName || 'нет'})
              </option>
              <option value="tomorrow" disabled={!sheetSync.tomorrowSheetName}>
                Только завтра ({sheetSync.tomorrowSheetName || 'нет листа'})
              </option>
            </select>
          </div>

          <button
            type="button"
            disabled={syncingSheet}
            onClick={() => onSyncSheet({ forceRefresh: true })}
            className="h-9 px-3.5 inline-flex items-center gap-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-emerald-700 ${syncingSheet ? 'animate-spin' : ''}`}
            />
            <span>{syncingSheet ? 'Читаем цвета...' : 'Обновить из таблицы'}</span>
          </button>
        </div>
      </section>

      {/* Top 4-column unboxed tabular KPI strip */}
      <section
        aria-label="Сводные показатели"
        className="bg-slate-200 border border-slate-200 rounded-xl overflow-hidden grid grid-cols-2 lg:grid-cols-4 gap-px"
      >
        <div className="bg-white px-4 sm:px-5 py-3.5">
          <p className="text-xs font-medium text-slate-500">На погрузке</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700">
            {totalLoading}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">Салатовый · грузится</p>
        </div>
        <div className="bg-white px-4 sm:px-5 py-3.5">
          <p className="text-xs font-medium text-slate-500">Ожидают погрузку</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-blue-700">
            {totalWaiting}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">Бирюзовый · в очереди</p>
        </div>
        <div className="bg-white px-4 sm:px-5 py-3.5">
          <p className="text-xs font-medium text-slate-500">Запланировано</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {totalPlanned}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">Без заливки · только сегодня</p>
        </div>
        <div className="bg-white px-4 sm:px-5 py-3.5">
          <p className="text-xs font-medium text-slate-500">На выгрузке</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {totalUnloading}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            Хабов: {hubGroups.length} · направл.: {visibleRows.length}
          </p>
        </div>
      </section>

      {/* Main 2-column split: Live Planner Editor (Left) + WhatsApp Simulator (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Live Hub Editor */}
        <section className="xl:col-span-7 space-y-4" aria-label="Оперативный планер по хабам">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Оперативный планер по хабам
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Изменяйте счётчики машин — бот WhatsApp сразу выдаст обновлённую сводку.
              </p>
            </div>
            <button
              type="button"
              onClick={() => handleCopy('filter-summary', liveFilterSummary)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
            >
              {copiedId === 'filter-summary' ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Сводка скопирована</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-slate-500" />
                  <span>Копировать текущую сводку</span>
                </>
              )}
            </button>
          </div>

          {/* Segmented city filter controls */}
          <div
            role="tablist"
            aria-label="Фильтр городов в планере"
            className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto"
          >
            <button
              type="button"
              role="tab"
              aria-selected={cityFilter === 'primary'}
              onClick={() => setCityFilter('primary')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                cityFilter === 'primary'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Основные ({primaryCities.length})
            </button>
            {primaryCities.map((city) => (
              <button
                key={city.id}
                type="button"
                role="tab"
                aria-selected={cityFilter === city.id}
                onClick={() => setCityFilter(city.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  cityFilter === city.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {city.name}
              </button>
            ))}
            {extraCities.length > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={cityFilter === 'extra'}
                onClick={() => setCityFilter('extra')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  cityFilter === 'extra'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Доп. города ({extraCities.length})
              </button>
            )}
          </div>

          {hubGroups.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl px-6 py-10 text-center space-y-3">
              <p className="text-sm font-medium text-slate-900">
                По выбранному городу записей в планере пока нет
              </p>
              <p className="text-xs text-slate-500">
                Добавьте хаб и направление, чтобы команда /данные возвращала данные по этому городу.
              </p>
              <button
                type="button"
                onClick={() =>
                  onOpenAddModal(
                    cityFilter !== 'primary' && cityFilter !== 'extra' && cityFilter !== 'all'
                      ? cityFilter
                      : undefined
                  )
                }
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Добавить запись</span>
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {hubGroups.map((hub) => {
                const hubLoading = hub.rows.reduce((s, r) => s + r.loadingCount, 0);
                const hubWaiting = hub.rows.reduce((s, r) => s + r.waitingCount, 0);
                const hubUnloading = hub.rows.reduce((s, r) => s + r.unloadingCount, 0);

                return (
                  <div
                    key={hub.hubName}
                    className="bg-white border border-slate-200 rounded-xl overflow-hidden"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-200 bg-slate-50/70">
                      <div className="flex items-center gap-2 min-w-0">
                        <h3 className="text-sm font-semibold text-slate-900 truncate">
                          {hub.hubName}
                        </h3>
                        <span className="text-xs text-slate-400" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-xs text-slate-600 whitespace-nowrap">
                          {hub.cityName}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 text-xs text-slate-600 font-mono tabular-nums">
                        <span>
                          груз.: <strong className="text-emerald-700">{hubLoading}</strong>
                        </span>
                        <span>
                          ожид.: <strong className="text-blue-700">{hubWaiting}</strong>
                        </span>
                        <span>
                          выгр.: <strong className="text-slate-800">{hubUnloading}</strong>
                        </span>
                        <button
                          type="button"
                          onClick={() => onSendCommand(`/данные ${hub.hubName}`)}
                          className="font-sans text-xs font-medium text-emerald-700 hover:text-emerald-900 hover:underline whitespace-nowrap"
                        >
                          Проверить в боте
                        </button>
                      </div>
                    </div>

                    {/* Mobile stacked rows (< sm) for zero horizontal clipping */}
                    <div className="sm:hidden divide-y divide-slate-100">
                      {hub.rows.map((row) => (
                        <div key={row.id} className="px-4 py-3 space-y-2.5">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="text-sm font-medium text-slate-900">
                              {row.route}
                            </span>
                            {row.note && (
                              <span className="text-xs text-slate-500 truncate max-w-[180px]">
                                {row.note}
                              </span>
                            )}
                          </div>
                          <div className="grid grid-cols-3 gap-2">
                            {(
                              [
                                {
                                  field: 'loadingCount' as const,
                                  shortLabel: 'Грузится',
                                  label: 'погрузку',
                                  textClass: 'text-emerald-700',
                                },
                                {
                                  field: 'waitingCount' as const,
                                  shortLabel: 'Ожидают',
                                  label: 'ожидание погрузки',
                                  textClass: 'text-blue-700',
                                },
                                {
                                  field: 'unloadingCount' as const,
                                  shortLabel: 'Выгрузка',
                                  label: 'выгрузку',
                                  textClass: 'text-slate-800',
                                },
                              ] as const
                            ).map((col) => {
                              const val = row[col.field];
                              return (
                                <div key={col.field} className="space-y-1">
                                  <div className="text-[11px] text-slate-500 text-center">
                                    {col.shortLabel}
                                  </div>
                                  <div className="flex items-center justify-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => handleStep(row, col.field, -1)}
                                      disabled={val <= 0 || busyRowKey === `${row.id}-${col.field}`}
                                      aria-label={`Уменьшить ${col.label} для ${row.route} в ${hub.hubName}`}
                                      className="w-7 h-7 inline-flex items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-30"
                                    >
                                      <Minus className="w-3.5 h-3.5" />
                                    </button>
                                    <span
                                      className={`w-5 text-center font-mono tabular-nums text-xs font-semibold ${
                                        val > 0 ? col.textClass : 'text-slate-300'
                                      }`}
                                    >
                                      {val}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleStep(row, col.field, 1)}
                                      disabled={busyRowKey === `${row.id}-${col.field}`}
                                      aria-label={`Увеличить ${col.label} для ${row.route} в ${hub.hubName}`}
                                      className="w-7 h-7 inline-flex items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-30"
                                    >
                                      <Plus className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Desktop & tablet table (>= sm) */}
                    <div className="hidden sm:block overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-100 text-xs font-medium text-slate-500">
                            <th className="py-2 pl-4 pr-3">Направление</th>
                            <th className="py-2 px-2 text-center whitespace-nowrap">
                              Грузится
                            </th>
                            <th className="py-2 px-2 text-center whitespace-nowrap">
                              Ожидают
                            </th>
                            <th className="py-2 pl-2 pr-4 text-center whitespace-nowrap">
                              На выгрузке
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-sm">
                          {hub.rows.map((row) => (
                            <tr
                              key={row.id}
                              className="hover:bg-slate-50/80 transition-colors"
                            >
                              <td className="py-2.5 pl-4 pr-3">
                                <div className="font-medium text-slate-900">
                                  {row.route}
                                </div>
                                {row.note && (
                                  <div className="text-xs text-slate-500 truncate max-w-[200px]">
                                    {row.note}
                                  </div>
                                )}
                              </td>

                              {(
                                [
                                  {
                                    field: 'loadingCount' as const,
                                    label: 'погрузку',
                                    textClass: 'text-emerald-700',
                                  },
                                  {
                                    field: 'waitingCount' as const,
                                    label: 'ожидание погрузки',
                                    textClass: 'text-blue-700',
                                  },
                                  {
                                    field: 'unloadingCount' as const,
                                    label: 'выгрузку',
                                    textClass: 'text-slate-800',
                                  },
                                ] as const
                              ).map((col) => {
                                const val = row[col.field];
                                return (
                                  <td
                                    key={col.field}
                                    className="py-2 px-2 text-center"
                                  >
                                    <div className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => handleStep(row, col.field, -1)}
                                        disabled={val <= 0 || busyRowKey === `${row.id}-${col.field}`}
                                        aria-label={`Уменьшить ${col.label} для ${row.route} в ${hub.hubName}`}
                                        className="w-7 h-7 inline-flex items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-30 transition-colors focus-visible:outline-2 focus-visible:outline-emerald-600"
                                      >
                                        <Minus className="w-3.5 h-3.5" />
                                      </button>
                                      <span
                                        className={`w-6 text-center font-mono tabular-nums text-sm font-semibold ${
                                          val > 0 ? col.textClass : 'text-slate-300'
                                        }`}
                                      >
                                        {val}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => handleStep(row, col.field, 1)}
                                        disabled={busyRowKey === `${row.id}-${col.field}`}
                                        aria-label={`Увеличить ${col.label} для ${row.route} в ${hub.hubName}`}
                                        className="w-7 h-7 inline-flex items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-30 transition-colors focus-visible:outline-2 focus-visible:outline-emerald-600"
                                      >
                                        <Plus className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Right: Interactive WhatsApp Bot Simulator */}
        <section
          aria-label="Симулятор WhatsApp-бота"
          className="xl:col-span-5 xl:sticky xl:top-6 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col"
        >
          {/* WhatsApp Header */}
          <div className="flex items-center justify-between gap-3 px-4 py-3.5 bg-[#075E54] text-white">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate">
                WhatsApp Бот — Планер (Виталий)
              </h2>
              <p className="text-xs text-emerald-100/90 truncate">
                Команды: /данные · /данные Астана · /города
              </p>
            </div>
            <button
              type="button"
              onClick={onClearChat}
              className="text-xs text-emerald-100 hover:text-white hover:underline whitespace-nowrap shrink-0"
            >
              Очистить
            </button>
          </div>

          {/* Chat Thread */}
          <div
            data-testid="whatsapp-chat-log"
            className="bg-[#EFEAE2] p-3.5 space-y-2.5 min-h-[300px] max-h-[395px] overflow-y-auto"
          >
            {chatMessages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <div
                  key={msg.id}
                  className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[97%] rounded-xl px-3 py-2 text-[12.5px] leading-snug shadow-xs border ${
                      isUser
                        ? 'bg-[#D9FDD3] border-emerald-200/70 text-slate-900'
                        : 'bg-white border-slate-200/80 text-slate-900'
                    }`}
                  >
                    <div className="whitespace-pre-wrap break-words font-sans">
                      {msg.text}
                    </div>
                    <div className="mt-1.5 pt-1 border-t border-slate-900/5 flex items-center justify-between gap-3 text-[11px] text-slate-500">
                      <span className="font-mono tabular-nums">{msg.time}</span>
                      {!isUser && (
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => handleCopy(msg.id, msg.text)}
                            className="inline-flex items-center gap-1 text-slate-600 hover:text-emerald-700 font-medium transition-colors"
                          >
                            {copiedId === msg.id ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-700" />
                                <span>Скопировано</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>Копировать</span>
                              </>
                            )}
                          </button>
                          <a
                            href={`https://wa.me/?text=${encodeURIComponent(msg.text)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-emerald-700 hover:text-emerald-900 font-medium transition-colors"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>В WhatsApp</span>
                          </a>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            <div ref={chatEndRef} />
          </div>

          {/* Quick Command Triggers */}
          <div className="px-3 py-2 bg-slate-50 border-t border-slate-200">
            <div className="flex flex-wrap gap-1.5">
              {quickCommands.map((cmd) => (
                <button
                  key={cmd}
                  type="button"
                  disabled={sendingCommand}
                  onClick={() => onSendCommand(cmd)}
                  className="px-2 py-1 text-[11px] font-mono font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:border-emerald-600 hover:text-emerald-800 transition-colors whitespace-nowrap disabled:opacity-50"
                >
                  {cmd}
                </button>
              ))}
            </div>
          </div>

          {/* Message Input */}
          <form
            onSubmit={handleFormSubmit}
            className="flex items-center gap-2 p-3 bg-white border-t border-slate-200"
          >
            <label htmlFor="wa-command-input" className="sr-only">
              Команда для WhatsApp-бота
            </label>
            <input
              id="wa-command-input"
              type="text"
              value={commandInput}
              onChange={(e) => setCommandInput(e.target.value)}
              placeholder="Введите команду, например: /данные Астана"
              className="flex-1 min-w-0 h-10 px-3 text-sm bg-slate-50 border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
            />
            <button
              type="submit"
              disabled={sendingCommand || !commandInput.trim()}
              aria-label="Отправить команду в WhatsApp-бот"
              className="h-10 px-4 inline-flex items-center gap-1.5 text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Send className="w-4 h-4" />
              <span className="hidden sm:inline">Отправить</span>
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
