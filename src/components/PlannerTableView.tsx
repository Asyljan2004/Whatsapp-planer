import { useState, type FormEvent } from 'react';
import {
  FileSpreadsheet,
  Link2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Truck,
  Upload,
} from 'lucide-react';
import type {
  BotFormatSettings,
  CityConfig,
  DateScopeMode,
  PlannerRow,
  SheetSyncMeta,
  SheetTruckRecord,
  TruckColorStatus,
} from '../shared/types';

interface PlannerTableViewProps {
  cities: CityConfig[];
  rows: PlannerRow[];
  trucks: SheetTruckRecord[];
  sheetSync: SheetSyncMeta;
  syncingSheet: boolean;
  settings: BotFormatSettings;
  onUpdateRow: (
    id: string,
    payload: Partial<Omit<PlannerRow, 'id' | 'updatedAt'>>
  ) => Promise<void>;
  onDeleteRow: (id: string) => Promise<void>;
  onResetSeed: () => Promise<void>;
  onImportText: (
    text: string,
    mode: 'append' | 'replace'
  ) => Promise<{ importedCount: number; skippedLines: number; addedCities: string[] }>;
  onSyncGoogleXlsx: (params: {
    url?: string;
    dateScope?: DateScopeMode;
    forceRefresh?: boolean;
  }) => Promise<void>;
  onOpenAddModal: () => void;
}

const SAMPLE_TSV = `Город\tХаб\tНаправление\tГрузится\tОжидают\tВыгрузка\tПримечание
Астана\tHUB Astana\tКостанай\t1\t2\t0\tДоп. рейс
Павлодар\tHUB Павлодар\tАстана\t1\t1\t0\tНовый хаб`;

const TRUCK_STATUS_META: Record<
  TruckColorStatus,
  { label: string; swatchClass: string; textClass: string; ruleHint: string }
> = {
  loading: {
    label: 'Салатовый · на погрузке',
    swatchClass: 'bg-lime-400 border-lime-600',
    textClass: 'text-emerald-800',
    ruleHint: 'Считается в «грузится 🟢»',
  },
  waiting: {
    label: 'Бирюзовый · в очереди',
    swatchClass: 'bg-cyan-300 border-cyan-600',
    textClass: 'text-blue-800',
    ruleHint: 'Считается в «ожидают 🔵»',
  },
  planned: {
    label: 'Без заливки · запланировано',
    swatchClass: 'bg-white border-slate-400',
    textClass: 'text-slate-800',
    ruleHint: 'Сегодня · фура назначена',
  },
  'planned-tomorrow': {
    label: 'Завтра · запланировано',
    swatchClass: 'bg-slate-100 border-slate-300',
    textClass: 'text-slate-500',
    ruleHint: 'До 23:59 не добавляется в /данные',
  },
  cancelled: {
    label: 'Красный · поломка / отказ',
    swatchClass: 'bg-red-500 border-red-700',
    textClass: 'text-red-700',
    ruleHint: 'Исключено из расчёта',
  },
  other: {
    label: 'Другой цвет · пропуск',
    swatchClass: 'bg-amber-400 border-amber-600',
    textClass: 'text-amber-800',
    ruleHint: 'Не учитывается в сводке',
  },
  unassigned: {
    label: 'Неполные данные',
    swatchClass: 'bg-slate-200 border-slate-400',
    textClass: 'text-slate-500',
    ruleHint: 'Нет авто, перевозчика или водителя',
  },
};

export function PlannerTableView({
  cities,
  rows,
  trucks,
  sheetSync,
  syncingSheet,
  settings,
  onUpdateRow,
  onDeleteRow,
  onResetSeed,
  onImportText,
  onSyncGoogleXlsx,
  onOpenAddModal,
}: PlannerTableViewProps) {
  const [viewMode, setViewMode] = useState<'summary' | 'trucks'>('summary');
  const [search, setSearch] = useState('');
  const [cityFilter, setCityFilter] = useState('all');
  const [truckStatusFilter, setTruckStatusFilter] = useState<
    'all' | TruckColorStatus
  >('all');
  const [showImport, setShowImport] = useState(false);
  const [importTab, setImportTab] = useState<'sheets' | 'paste'>('sheets');
  const [pasteText, setPasteText] = useState('');
  const [sheetsUrl, setSheetsUrl] = useState(
    sheetSync.spreadsheetUrl || settings.sheetsCsvUrl || ''
  );
  const [importMode, setImportMode] = useState<'append' | 'replace'>('append');
  const [importFeedback, setImportFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [importing, setImporting] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{
    cityId: string;
    hubName: string;
    route: string;
    loadingCount: number;
    waitingCount: number;
    unloadingCount: number;
    note: string;
  } | null>(null);

  const cityNameMap = new Map<string, string>();
  cities.forEach((c) => cityNameMap.set(c.id, c.name));

  const filteredRows = rows.filter((row) => {
    if (cityFilter !== 'all' && row.cityId !== cityFilter) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    const cityName = (cityNameMap.get(row.cityId) || '').toLowerCase();
    return (
      row.hubName.toLowerCase().includes(q) ||
      row.route.toLowerCase().includes(q) ||
      row.note.toLowerCase().includes(q) ||
      cityName.includes(q)
    );
  });

  const filteredTrucks = trucks.filter((truck) => {
    if (cityFilter !== 'all' && truck.cityId !== cityFilter) return false;
    if (truckStatusFilter !== 'all' && truck.status !== truckStatusFilter) {
      return false;
    }
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    const cityName = (cityNameMap.get(truck.cityId) || '').toLowerCase();
    return (
      truck.hubName.toLowerCase().includes(q) ||
      truck.route.toLowerCase().includes(q) ||
      truck.rawRoute.toLowerCase().includes(q) ||
      truck.carrier.toLowerCase().includes(q) ||
      truck.vehicle.toLowerCase().includes(q) ||
      truck.driver.toLowerCase().includes(q) ||
      cityName.includes(q)
    );
  });

  const truckCountsByStatus = {
    all: trucks.length,
    loading: trucks.filter((t) => t.status === 'loading').length,
    waiting: trucks.filter((t) => t.status === 'waiting').length,
    planned: trucks.filter((t) => t.status === 'planned').length,
    plannedTomorrow: trucks.filter((t) => t.status === 'planned-tomorrow').length,
    cancelled: trucks.filter((t) => t.status === 'cancelled').length,
  };

  const startEdit = (row: PlannerRow) => {
    setEditingId(row.id);
    setDraft({
      cityId: row.cityId,
      hubName: row.hubName,
      route: row.route,
      loadingCount: row.loadingCount,
      waitingCount: row.waitingCount,
      unloadingCount: row.unloadingCount,
      note: row.note,
    });
  };

  const saveEdit = async () => {
    if (!editingId || !draft) return;
    await onUpdateRow(editingId, draft);
    setEditingId(null);
    setDraft(null);
  };

  const handlePasteSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setImportFeedback(null);
    if (!pasteText.trim()) {
      setImportFeedback({
        type: 'error',
        text: 'Вставьте строки таблицы из Excel или Google Таблиц.',
      });
      return;
    }
    setImporting(true);
    try {
      const res = await onImportText(pasteText, importMode);
      const citiesInfo =
        res.addedCities.length > 0
          ? ` Новые города: ${res.addedCities.join(', ')}.`
          : '';
      setImportFeedback({
        type: 'success',
        text: `Импортировано строк: ${res.importedCount}.${citiesInfo}`,
      });
      setPasteText('');
    } catch (err) {
      setImportFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Ошибка импорта.',
      });
    } finally {
      setImporting(false);
    }
  };

  const handleSheetsXlsxSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setImportFeedback(null);
    if (!sheetsUrl.trim()) {
      setImportFeedback({
        type: 'error',
        text: 'Укажите ссылку на Google Таблицу (docs.google.com/spreadsheets/d/...).',
      });
      return;
    }
    setImporting(true);
    try {
      await onSyncGoogleXlsx({ url: sheetsUrl.trim(), forceRefresh: true });
      setImportFeedback({
        type: 'success',
        text: 'Google Таблица синхронизирована с учётом заливки ячеек и разделения маршрутов.',
      });
    } catch (err) {
      setImportFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Ошибка загрузки Google Таблицы.',
      });
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Mode Switch + Sheet Sync Controls */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div
          role="tablist"
          aria-label="Режим отображения планера"
          className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'summary'}
            onClick={() => setViewMode('summary')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              viewMode === 'summary'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Сводка по маршрутам ({rows.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'trucks'}
            onClick={() => setViewMode('trucks')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              viewMode === 'trucks'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Truck className="w-3.5 h-3.5" />
            <span>Фуры из таблицы — цвета ({trucks.length})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <label
              htmlFor="planner-sheet-select"
              className="text-xs text-slate-500 whitespace-nowrap"
            >
              Даты:
            </label>
            <select
              id="planner-sheet-select"
              value={sheetSync.dateScope || 'today-tomorrow'}
              disabled={syncingSheet}
              onChange={(e) =>
                onSyncGoogleXlsx({
                  dateScope: e.target.value as DateScopeMode,
                  forceRefresh: false,
                })
              }
              className="h-8 px-2 text-xs bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
            >
              <option value="today-tomorrow">Сегодня + завтра</option>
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
            onClick={() => onSyncGoogleXlsx({ forceRefresh: true })}
            className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${syncingSheet ? 'animate-spin' : ''}`}
            />
            <span>
              {syncingSheet ? 'Читаем цвета...' : 'Обновить из Google Таблицы'}
            </span>
          </button>
        </div>
      </div>

      {/* Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 flex-1">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <label htmlFor="planner-search" className="sr-only">
              Поиск по хабу, направлению, перевозчику или машине
            </label>
            <input
              id="planner-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                viewMode === 'summary'
                  ? 'Поиск по хабу, направлению, примечанию...'
                  : 'Поиск по маршруту, перевозчику, номеру авто, водителю...'
              }
              className="w-full h-10 pl-9 pr-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
            />
          </div>

          <div className="sm:w-52">
            <label htmlFor="planner-city-filter" className="sr-only">
              Фильтр по городу
            </label>
            <select
              id="planner-city-filter"
              value={cityFilter}
              onChange={(e) => setCityFilter(e.target.value)}
              className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
            >
              <option value="all">
                Все города ({viewMode === 'summary' ? rows.length : trucks.length})
              </option>
              {cities.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowImport((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
              showImport
                ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Источник Google Таблицы / Excel</span>
          </button>

          {viewMode === 'summary' &&
            (confirmReset ? (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={async () => {
                    await onResetSeed();
                    setConfirmReset(false);
                  }}
                  className="px-3 py-2 text-xs font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 whitespace-nowrap"
                >
                  Подтвердить сброс
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReset(false)}
                  className="px-2.5 py-2 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                >
                  Отмена
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Сбросить пример</span>
              </button>
            ))}
        </div>
      </div>

      {/* Collapsible Import Panel */}
      {showImport && (
        <section
          aria-label="Импорт данных из планера"
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Подключение Google Таблицы (с цветами ячеек) или ручная вставка
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Салатовый → грузится 🟢 · Бирюзовый → в очереди 🔵 · Без заливки (сегодня) → запланировано · Завтра запланировано (до 23:59) и красный → не добавляются
              </p>
            </div>

            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
              <button
                type="button"
                onClick={() => setImportTab('sheets')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  importTab === 'sheets'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Link2 className="w-3.5 h-3.5" />
                <span>Google Таблица (цвета .xlsx)</span>
              </button>
              <button
                type="button"
                onClick={() => setImportTab('paste')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  importTab === 'paste'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Вставить из Excel / CSV</span>
              </button>
            </div>
          </div>

          {importFeedback && (
            <div
              role="status"
              className={`px-3.5 py-2.5 text-xs rounded-lg border ${
                importFeedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-700'
              }`}
            >
              {importFeedback.text}
            </div>
          )}

          {importTab === 'sheets' ? (
            <form onSubmit={handleSheetsXlsxSubmit} className="space-y-3">
              <div>
                <label
                  htmlFor="google-sheets-url"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Ссылка на Google Таблицу (открытую для просмотра по ссылке — без платных API и паролей)
                </label>
                <input
                  id="google-sheets-url"
                  type="url"
                  value={sheetsUrl}
                  onChange={(e) => setSheetsUrl(e.target.value)}
                  placeholder="https://docs.google.com/spreadsheets/d/..."
                  className="w-full h-10 px-3 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-slate-500">
                  Считаются только листы за сегодня и завтра (формат ДДММГГ, например 261226 = 26.12.2026) и только строки, где заполнены Перевозчик, Автомобиль и Водитель.
                </p>

                <button
                  type="submit"
                  disabled={importing || syncingSheet}
                  className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  {importing || syncingSheet
                    ? 'Синхронизация...'
                    : 'Синхронизировать с цветами'}
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handlePasteSubmit} className="space-y-3">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="planner-import-textarea"
                    className="text-xs font-medium text-slate-700"
                  >
                    Скопируйте строки из таблицы и вставьте сюда (разделитель: Tab, запятая или точка с запятой)
                  </label>
                  <button
                    type="button"
                    onClick={() => setPasteText(SAMPLE_TSV)}
                    className="text-xs font-medium text-emerald-700 hover:underline whitespace-nowrap"
                  >
                    Вставить пример
                  </button>
                </div>
                <textarea
                  id="planner-import-textarea"
                  rows={4}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder="Астана	HUB Astana	Ук	1	1	0	Ворота 2"
                  className="w-full p-3 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-4 text-xs text-slate-700">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="import-mode"
                      checked={importMode === 'append'}
                      onChange={() => setImportMode('append')}
                      className="accent-emerald-700"
                    />
                    <span>Добавить к текущим</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="import-mode"
                      checked={importMode === 'replace'}
                      onChange={() => setImportMode('replace')}
                      className="accent-emerald-700"
                    />
                    <span>Заменить весь планер</span>
                  </label>
                </div>

                <button
                  type="submit"
                  disabled={importing}
                  className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  {importing ? 'Импорт...' : 'Загрузить в планер'}
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {/* Truck Color Status Filter Bar (only in trucks view) */}
      {viewMode === 'trucks' && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 pb-3">
          {(
            [
              {
                key: 'all',
                label: 'Все фуры',
                count: truckCountsByStatus.all,
              },
              {
                key: 'loading',
                label: 'Салатовый · на погрузке',
                count: truckCountsByStatus.loading,
              },
              {
                key: 'waiting',
                label: 'Бирюзовый · в очереди',
                count: truckCountsByStatus.waiting,
              },
              {
                key: 'planned',
                label: 'Без заливки · запланировано',
                count: truckCountsByStatus.planned,
              },
              ...(truckCountsByStatus.plannedTomorrow > 0
                ? [
                    {
                      key: 'planned-tomorrow' as const,
                      label: 'Завтра запланировано (скрыто)',
                      count: truckCountsByStatus.plannedTomorrow,
                    },
                  ]
                : []),
              {
                key: 'cancelled',
                label: 'Красный · исключено',
                count: truckCountsByStatus.cancelled,
              },
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTruckStatusFilter(item.key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                truckStatusFilter === item.key
                  ? 'bg-slate-900 border-slate-900 text-white'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <span>{item.label}</span>
              <span className="ml-1.5 font-mono tabular-nums opacity-75">
                {item.count}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Main Data Grid */}
      {viewMode === 'summary' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {filteredRows.length === 0 ? (
            <div className="px-6 py-12 text-center space-y-3">
              <p className="text-sm font-medium text-slate-900">
                Записи не найдены
              </p>
              <p className="text-xs text-slate-500">
                Измените фильтр поиска или добавьте новую строку в планер.
              </p>
              <button
                type="button"
                onClick={onOpenAddModal}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Добавить запись</span>
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 pl-4 pr-3">Город</th>
                    <th className="py-3 px-3">Хаб</th>
                    <th className="py-3 px-3">Направление</th>
                    <th className="py-3 px-3 text-right whitespace-nowrap">
                      Грузится
                    </th>
                    <th className="py-3 px-3 text-right whitespace-nowrap">
                      Ожидают
                    </th>
                    <th className="py-3 px-3 text-right whitespace-nowrap">
                      На выгрузке
                    </th>
                    <th className="py-3 px-3 text-right whitespace-nowrap">
                      Заплан. / отказ
                    </th>
                    <th className="py-3 px-3">Примечание</th>
                    <th className="py-3 pl-3 pr-4 text-right">Действия</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredRows.map((row) => {
                    const isEditing = editingId === row.id && draft !== null;
                    if (isEditing) {
                      return (
                        <tr key={row.id} className="bg-emerald-50/40">
                          <td className="py-2 pl-4 pr-2">
                            <select
                              aria-label="Город"
                              value={draft.cityId}
                              onChange={(e) =>
                                setDraft({ ...draft, cityId: e.target.value })
                              }
                              className="h-8 px-2 text-xs bg-white border border-slate-300 rounded-md"
                            >
                              {cities.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2 px-2">
                            <input
                              aria-label="Хаб"
                              type="text"
                              value={draft.hubName}
                              onChange={(e) =>
                                setDraft({ ...draft, hubName: e.target.value })
                              }
                              className="w-36 h-8 px-2 text-xs bg-white border border-slate-300 rounded-md"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <input
                              aria-label="Направление"
                              type="text"
                              value={draft.route}
                              onChange={(e) =>
                                setDraft({ ...draft, route: e.target.value })
                              }
                              className="w-28 h-8 px-2 text-xs bg-white border border-slate-300 rounded-md"
                            />
                          </td>
                          <td className="py-2 px-2 text-right">
                            <input
                              aria-label="Грузится"
                              type="number"
                              min={0}
                              max={999}
                              value={draft.loadingCount}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  loadingCount: Math.max(
                                    0,
                                    Number(e.target.value) || 0
                                  ),
                                })
                              }
                              className="w-16 h-8 px-2 text-xs font-mono tabular-nums text-right bg-white border border-slate-300 rounded-md"
                            />
                          </td>
                          <td className="py-2 px-2 text-right">
                            <input
                              aria-label="Ожидают погрузку"
                              type="number"
                              min={0}
                              max={999}
                              value={draft.waitingCount}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  waitingCount: Math.max(
                                    0,
                                    Number(e.target.value) || 0
                                  ),
                                })
                              }
                              className="w-16 h-8 px-2 text-xs font-mono tabular-nums text-right bg-white border border-slate-300 rounded-md"
                            />
                          </td>
                          <td className="py-2 px-2 text-right">
                            <input
                              aria-label="На выгрузке"
                              type="number"
                              min={0}
                              max={999}
                              value={draft.unloadingCount}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  unloadingCount: Math.max(
                                    0,
                                    Number(e.target.value) || 0
                                  ),
                                })
                              }
                              className="w-16 h-8 px-2 text-xs font-mono tabular-nums text-right bg-white border border-slate-300 rounded-md"
                            />
                          </td>
                          <td className="py-2 px-2 text-right text-xs font-mono tabular-nums text-slate-400">
                            {row.plannedCount || 0} / {row.cancelledCount || 0}
                          </td>
                          <td className="py-2 px-2">
                            <input
                              aria-label="Примечание"
                              type="text"
                              value={draft.note}
                              onChange={(e) =>
                                setDraft({ ...draft, note: e.target.value })
                              }
                              className="w-40 h-8 px-2 text-xs bg-white border border-slate-300 rounded-md"
                            />
                          </td>
                          <td className="py-2 pl-2 pr-4 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={saveEdit}
                              className="text-xs font-semibold text-emerald-700 hover:underline mr-3"
                            >
                              Сохранить
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(null);
                                setDraft(null);
                              }}
                              className="text-xs text-slate-500 hover:text-slate-800"
                            >
                              Отмена
                            </button>
                          </td>
                        </tr>
                      );
                    }

                    const planned = row.plannedCount ?? 0;
                    const cancelled = row.cancelledCount ?? 0;

                    return (
                      <tr
                        key={row.id}
                        className="hover:bg-slate-50/80 transition-colors"
                      >
                        <td className="py-2.5 pl-4 pr-3 text-slate-600 whitespace-nowrap">
                          {cityNameMap.get(row.cityId) || row.cityId}
                        </td>
                        <td className="py-2.5 px-3 font-medium text-slate-900 whitespace-nowrap">
                          {row.hubName}
                        </td>
                        <td className="py-2.5 px-3 text-slate-900 whitespace-nowrap">
                          {row.route}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-emerald-700">
                          {row.loadingCount}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-blue-700">
                          {row.waitingCount}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-800">
                          {row.unloadingCount}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-xs whitespace-nowrap">
                          <span className="text-slate-700 font-medium">{planned}</span>
                          <span className="text-slate-300 mx-1">/</span>
                          <span
                            className={
                              cancelled > 0
                                ? 'text-red-600 font-semibold'
                                : 'text-slate-400'
                            }
                          >
                            {cancelled}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-xs text-slate-500 max-w-[200px] truncate">
                          {row.note || '—'}
                        </td>
                        <td className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => startEdit(row)}
                            className="text-xs font-medium text-slate-600 hover:text-emerald-700 mr-3"
                          >
                            Изменить
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteRow(row.id)}
                            aria-label={`Удалить направление ${row.route} в ${row.hubName}`}
                            className="inline-flex items-center text-slate-400 hover:text-red-600 transition-colors align-middle"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {filteredTrucks.length === 0 ? (
            <div className="px-6 py-12 text-center space-y-2">
              <p className="text-sm font-medium text-slate-900">
                Фуры по выбранному фильтру не найдены
              </p>
              <p className="text-xs text-slate-500">
                Попробуйте выбрать другой статус цвета или нажмите «Обновить из Google Таблицы».
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 pl-4 pr-2 whitespace-nowrap">Стр.</th>
                    <th className="py-3 px-3 whitespace-nowrap">Хаб</th>
                    <th className="py-3 px-3">Направление (Маршрут)</th>
                    <th className="py-3 px-3 whitespace-nowrap">
                      Цвет и статус
                    </th>
                    <th className="py-3 px-3">Перевозчик / Авто</th>
                    <th className="py-3 pl-3 pr-4">Водитель</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredTrucks.map((truck) => {
                    const meta = TRUCK_STATUS_META[truck.status];
                    return (
                      <tr
                        key={truck.id}
                        className={`hover:bg-slate-50/80 transition-colors ${
                          truck.status === 'cancelled'
                            ? 'bg-red-50/30'
                            : truck.status === 'loading'
                            ? 'bg-emerald-50/25'
                            : truck.status === 'waiting'
                            ? 'bg-cyan-50/25'
                            : ''
                        }`}
                      >
                        <td className="py-2.5 pl-4 pr-2 font-mono tabular-nums whitespace-nowrap">
                          <div className="text-slate-500">#{truck.rowNumber}</div>
                          <div className="text-[10px] text-slate-400">
                            {truck.sheetName} · {truck.dayBucket === 'today' ? 'сег.' : 'зав.'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-medium text-slate-900 whitespace-nowrap">
                          <div>{truck.hubName}</div>
                          <div className="text-[11px] font-normal text-slate-400">
                            {cityNameMap.get(truck.cityId) || truck.cityId}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 max-w-[210px]">
                          <div className="font-semibold text-slate-900">
                            {truck.route}
                          </div>
                          <div
                            className="text-[11px] text-slate-400 truncate"
                            title={truck.rawRoute}
                          >
                            {truck.rawRoute}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <span
                              aria-hidden="true"
                              className={`w-3 h-3 rounded-sm border shrink-0 ${meta.swatchClass}`}
                            />
                            <div>
                              <div className={`font-semibold ${meta.textClass}`}>
                                {meta.label}
                              </div>
                              <div className="text-[11px] text-slate-400">
                                {meta.ruleHint}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 max-w-[180px]">
                          <div
                            className="text-slate-800 font-medium truncate"
                            title={truck.carrier}
                          >
                            {truck.carrier || '—'}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500 truncate">
                            {truck.vehicle || '—'}
                          </div>
                        </td>
                        <td
                          className="py-2.5 pl-3 pr-4 text-slate-700 max-w-[160px] truncate"
                          title={truck.driver}
                        >
                          {truck.driver || '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
