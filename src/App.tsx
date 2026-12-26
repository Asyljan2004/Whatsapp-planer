import { useCallback, useEffect, useMemo, useState } from 'react';
import { Menu, Plus } from 'lucide-react';
import {
  createCity,
  createPlannerRow,
  deleteCity,
  deletePlannerRow,
  fetchAppState,
  importPlannerText,
  resetPlannerData,
  sendBotCommand,
  syncGoogleSheetXlsx,
  testWebhookEndpoint,
  updateCity,
  updatePlannerRow,
  updateSettings,
  type WebhookInfo,
  type WebhookTestTarget,
} from './api/client';
import { AddRowModal } from './components/AddRowModal';
import { CitiesSettingsView } from './components/CitiesSettingsView';
import {
  OverviewBotView,
  type ChatMessage,
} from './components/OverviewBotView';
import { PlannerTableView } from './components/PlannerTableView';
import { Sidebar, type ActiveTab } from './components/Sidebar';
import { WhatsAppConnectView } from './components/WhatsAppConnectView';
import { executeBotCommand } from './shared/plannerEngine';
import { createInitialStoreData } from './shared/seedData';
import type {
  BotFormatSettings,
  CityConfig,
  DateScopeMode,
  PlannerRow,
  SheetSyncMeta,
  SheetTruckRecord,
  WebhookLogEntry,
} from './shared/types';

const DEFAULT_SHEET_SYNC: SheetSyncMeta = createInitialStoreData().sheetSync;

const TAB_TITLES: Record<ActiveTab, string> = {
  overview: 'Сводка и бот',
  planner: 'Планер рейсов',
  cities: 'Города и фильтры',
  connect: 'Подключение WhatsApp',
};

function formatTimeNow(): string {
  return new Date().toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function buildInitialPreviewMessages(
  rows: PlannerRow[],
  cities: CityConfig[],
  settings: BotFormatSettings,
  sheetName?: string
): ChatMessage[] {
  const initialReply = executeBotCommand(
    '/данные Астана',
    rows,
    cities,
    settings
  );
  const time = sheetName ? formatTimeNow() : '21:54';
  return [
    {
      id: `init-user-${sheetName || 'default'}`,
      role: 'user',
      text: '/данные Астана',
      time,
    },
    {
      id: `init-bot-${sheetName || 'default'}`,
      role: 'bot',
      text: initialReply.reply,
      time,
      commandRef: '/данные Астана',
    },
  ];
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [cities, setCities] = useState<CityConfig[]>([]);
  const [rows, setRows] = useState<PlannerRow[]>([]);
  const [trucks, setTrucks] = useState<SheetTruckRecord[]>([]);
  const [sheetSync, setSheetSync] = useState<SheetSyncMeta>(DEFAULT_SHEET_SYNC);
  const [settings, setSettings] = useState<BotFormatSettings | null>(null);
  const [logs, setLogs] = useState<WebhookLogEntry[]>([]);
  const [webhookInfo, setWebhookInfo] = useState<WebhookInfo>({
    appUrl: '',
    evolutionConfigured: false,
    metaConfigured: false,
    metaVerifyTokenConfigured: false,
    metaAppSecretConfigured: false,
    wahaConfigured: false,
    webhookSecretProtected: false,
    greenApiConfigured: false,
    botSecretProtected: false,
  });

  const [loading, setLoading] = useState(true);
  const [syncingSheet, setSyncingSheet] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');

  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [sendingCommand, setSendingCommand] = useState(false);

  const [addModalOpen, setAddModalOpen] = useState(false);
  const [addModalCityId, setAddModalCityId] = useState<string | undefined>(
    undefined
  );

  const loadState = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const data = await fetchAppState();
      setCities(data.cities);
      setRows(data.rows);
      setTrucks(data.trucks || []);
      setSheetSync(data.sheetSync || DEFAULT_SHEET_SYNC);
      setSettings(data.settings);
      setLogs(data.logs);
      setWebhookInfo(data.webhookInfo);

      setChatMessages(
        buildInitialPreviewMessages(
          data.rows,
          data.cities,
          data.settings,
          data.sheetSync?.activeSheetName
        )
      );
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : 'Не удалось загрузить данные планера.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadState();
  }, [loadState]);

  useEffect(() => {
    let cancelled = false;
    const silentRefresh = async () => {
      try {
        const data = await fetchAppState();
        if (cancelled) return;
        setCities(data.cities);
        setRows(data.rows);
        setTrucks(data.trucks || []);
        setSheetSync(data.sheetSync || DEFAULT_SHEET_SYNC);
        setSettings(data.settings);
        setLogs(data.logs);
        setWebhookInfo(data.webhookInfo);
      } catch {
        // Keep current dashboard data on transient network error
      }
    };

    const intervalId = window.setInterval(silentRefresh, 60_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void silentRefresh();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  const existingHubs = useMemo(
    () => Array.from(new Set(rows.map((r) => r.hubName))),
    [rows]
  );

  const handleSyncGoogleXlsx = useCallback(
    async (params: {
      url?: string;
      dateScope?: DateScopeMode;
      forceRefresh?: boolean;
    }) => {
      setActionError('');
      setSyncingSheet(true);
      try {
        const data = await syncGoogleSheetXlsx(params);
        setCities(data.cities);
        setRows(data.rows);
        setTrucks(data.trucks || []);
        setSheetSync(data.sheetSync || DEFAULT_SHEET_SYNC);
        setSettings(data.settings);
        setLogs(data.logs);
        setWebhookInfo(data.webhookInfo);

        setChatMessages((prev) => {
          const isInitialOnly =
            prev.length <= 2 &&
            prev.every((m) => m.id.startsWith('init-'));
          if (isInitialOnly || params.dateScope) {
            return buildInitialPreviewMessages(
              data.rows,
              data.cities,
              data.settings,
              data.sheetSync?.activeSheetName
            );
          }
          return prev;
        });
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Не удалось синхронизировать Google Таблицу.';
        setActionError(msg);
        throw err;
      } finally {
        setSyncingSheet(false);
      }
    },
    []
  );

  const handleSendCommand = useCallback(async (command: string) => {
    const clean = command.trim();
    if (!clean) return;
    setActionError('');
    const time = formatTimeNow();
    const userMsgId = `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setChatMessages((prev) => [
      ...prev,
      { id: userMsgId, role: 'user', text: clean, time },
    ]);
    setSendingCommand(true);
    try {
      const res = await sendBotCommand(clean, 'Виталий', 'simulator');
      setLogs(res.logs);
      setChatMessages((prev) => [
        ...prev,
        {
          id: `b-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'bot',
          text: res.reply,
          time: formatTimeNow(),
          commandRef: clean,
        },
      ]);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Ошибка выполнения команды.'
      );
    } finally {
      setSendingCommand(false);
    }
  }, []);

  const handleClearChat = () => {
    if (!settings) return;
    const help = executeBotCommand('/помощь', rows, cities, settings);
    setChatMessages([
      {
        id: `b-help-${Date.now()}`,
        role: 'bot',
        text: help.reply,
        time: formatTimeNow(),
      },
    ]);
  };

  const handleUpdateRowCount = async (
    row: PlannerRow,
    field: 'loadingCount' | 'waitingCount' | 'unloadingCount',
    delta: number
  ) => {
    setActionError('');
    const nextValue = Math.max(0, Math.min(999, row[field] + delta));
    try {
      const res = await updatePlannerRow(row.id, { [field]: nextValue });
      setRows(res.rows);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Не удалось обновить счётчик.'
      );
    }
  };

  const handleUpdateRow = async (
    id: string,
    payload: Partial<Omit<PlannerRow, 'id' | 'updatedAt'>>
  ) => {
    setActionError('');
    const res = await updatePlannerRow(id, payload);
    setRows(res.rows);
  };

  const handleDeleteRow = async (id: string) => {
    setActionError('');
    try {
      const res = await deletePlannerRow(id);
      setRows(res.rows);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Не удалось удалить запись.'
      );
    }
  };

  const handleCreateRow = async (payload: {
    cityId: string;
    hubName: string;
    route: string;
    loadingCount: number;
    waitingCount: number;
    unloadingCount: number;
    note: string;
  }) => {
    const res = await createPlannerRow(payload);
    setRows(res.rows);
  };

  const handleResetSeed = async () => {
    setActionError('');
    try {
      const res = await resetPlannerData();
      setCities(res.cities);
      setRows(res.rows);
      setTrucks([]);
      setSettings(res.settings);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Не удалось сбросить планер.'
      );
    }
  };

  const handleImportText = async (text: string, mode: 'append' | 'replace') => {
    const res = await importPlannerText(text, mode);
    setCities(res.cities);
    setRows(res.rows);
    return {
      importedCount: res.importedCount,
      skippedLines: res.skippedLines,
      addedCities: res.addedCities,
    };
  };

  const handleAddCity = async (payload: {
    name: string;
    aliases: string;
    isPrimary: boolean;
  }) => {
    const res = await createCity(payload);
    setCities(res.cities);
  };

  const handleUpdateCity = async (
    id: string,
    payload: Partial<{ name: string; aliases: string; isPrimary: boolean }>
  ) => {
    setActionError('');
    try {
      const res = await updateCity(id, payload);
      setCities(res.cities);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Не удалось обновить город.'
      );
    }
  };

  const handleDeleteCity = async (id: string) => {
    setActionError('');
    try {
      const res = await deleteCity(id);
      setCities(res.cities);
      setRows(res.rows);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Не удалось удалить город.'
      );
    }
  };

  const handleUpdateSettings = async (payload: Partial<BotFormatSettings>) => {
    setActionError('');
    try {
      const res = await updateSettings(payload);
      setSettings(res.settings);
      if (res.rows) setRows(res.rows);
      if (res.trucks) setTrucks(res.trucks);
      if (res.sheetSync) setSheetSync(res.sheetSync);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Не удалось сохранить настройки.'
      );
    }
  };

  const handleTestCityCommand = (cityName: string) => {
    setActiveTab('overview');
    handleSendCommand(`/данные ${cityName}`);
  };

  const handleTestWebhook = async (
    target: WebhookTestTarget,
    command: string
  ) => {
    const res = await testWebhookEndpoint(target, command);
    setLogs(res.logs);
    return res;
  };

  const openAddModal = (cityId?: string) => {
    setAddModalCityId(cityId);
    setAddModalOpen(true);
  };

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        cities={cities}
        rows={rows}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb on left + 1 primary action on right */}
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Открыть меню навигации"
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-lg focus-visible:outline-2 focus-visible:outline-emerald-600"
            >
              <Menu className="w-5 h-5" />
            </button>
            <nav
              aria-label="Навигационная цепочка"
              className="flex items-center gap-2 text-sm min-w-0"
            >
              <span className="text-slate-500 hidden sm:inline whitespace-nowrap">
                Планер Бот
              </span>
              <span
                className="text-slate-300 hidden sm:inline"
                aria-hidden="true"
              >
                /
              </span>
              <h1 className="font-semibold text-slate-900 truncate">
                {TAB_TITLES[activeTab]}
              </h1>
            </nav>
          </div>

          <button
            type="button"
            onClick={() => openAddModal()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
          >
            <Plus className="w-4 h-4" />
            <span>Добавить запись</span>
          </button>
        </header>

        <main className="flex-1 px-4 sm:px-6 py-6 max-w-[1320px] w-full mx-auto">
          {actionError && (
            <div
              role="alert"
              className="mb-5 px-4 py-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl flex items-center justify-between gap-3"
            >
              <span>{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError('')}
                className="text-xs font-medium text-red-700 hover:underline whitespace-nowrap"
              >
                Скрыть
              </button>
            </div>
          )}

          {loading ? (
            <div
              className="space-y-6"
              aria-busy="true"
              aria-label="Загрузка планера"
            >
              <div className="bg-white border border-slate-200 rounded-xl h-24 animate-pulse" />
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
                <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl h-96 animate-pulse" />
                <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl h-96 animate-pulse" />
              </div>
            </div>
          ) : loadError || !settings ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
              <p className="text-sm font-semibold text-slate-900">
                {loadError || 'Не удалось загрузить планер'}
              </p>
              <button
                type="button"
                onClick={loadState}
                className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800"
              >
                Повторить загрузку
              </button>
            </div>
          ) : (
            <>
              {activeTab === 'overview' && (
                <OverviewBotView
                  cities={cities}
                  rows={rows}
                  settings={settings}
                  sheetSync={sheetSync}
                  syncingSheet={syncingSheet}
                  chatMessages={chatMessages}
                  sendingCommand={sendingCommand}
                  onSendCommand={handleSendCommand}
                  onClearChat={handleClearChat}
                  onSyncSheet={handleSyncGoogleXlsx}
                  onUpdateRowCount={handleUpdateRowCount}
                  onOpenAddModal={openAddModal}
                />
              )}

              {activeTab === 'planner' && (
                <PlannerTableView
                  cities={cities}
                  rows={rows}
                  trucks={trucks}
                  sheetSync={sheetSync}
                  syncingSheet={syncingSheet}
                  settings={settings}
                  onUpdateRow={handleUpdateRow}
                  onDeleteRow={handleDeleteRow}
                  onResetSeed={handleResetSeed}
                  onImportText={handleImportText}
                  onSyncGoogleXlsx={handleSyncGoogleXlsx}
                  onOpenAddModal={() => openAddModal()}
                />
              )}

              {activeTab === 'cities' && (
                <CitiesSettingsView
                  cities={cities}
                  rows={rows}
                  settings={settings}
                  onAddCity={handleAddCity}
                  onUpdateCity={handleUpdateCity}
                  onDeleteCity={handleDeleteCity}
                  onUpdateSettings={handleUpdateSettings}
                  onTestCityCommand={handleTestCityCommand}
                />
              )}

              {activeTab === 'connect' && (
                <WhatsAppConnectView
                  webhookInfo={webhookInfo}
                  logs={logs}
                  onTestWebhook={handleTestWebhook}
                />
              )}
            </>
          )}
        </main>
      </div>

      <AddRowModal
        key={`${addModalOpen ? 'open' : 'closed'}-${addModalCityId || 'default'}`}
        open={addModalOpen}
        cities={cities}
        existingHubs={existingHubs}
        defaultCityId={addModalCityId}
        onClose={() => setAddModalOpen(false)}
        onSubmit={handleCreateRow}
      />
    </div>
  );
}
