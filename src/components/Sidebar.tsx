import {
  MapPin,
  MessageSquare,
  Plug,
  Table2,
  X,
} from 'lucide-react';
import type { CityConfig, PlannerRow } from '../shared/types';

export type ActiveTab = 'overview' | 'planner' | 'cities' | 'connect';

interface SidebarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  cities: CityConfig[];
  rows: PlannerRow[];
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: { id: ActiveTab; label: string; icon: typeof MessageSquare }[] = [
  { id: 'overview', label: 'Сводка и бот', icon: MessageSquare },
  { id: 'planner', label: 'Планер рейсов', icon: Table2 },
  { id: 'cities', label: 'Города и фильтры', icon: MapPin },
  { id: 'connect', label: 'Подключение WhatsApp', icon: Plug },
];

export function Sidebar({
  activeTab,
  onSelectTab,
  cities,
  rows,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const totalLoading = rows.reduce((s, r) => s + r.loadingCount, 0);
  const totalWaiting = rows.reduce((s, r) => s + r.waitingCount, 0);
  const totalPlanned = rows.reduce((s, r) => s + (r.plannedCount ?? 0), 0);
  const totalUnloading = rows.reduce((s, r) => s + r.unloadingCount, 0);
  const primaryCount = cities.filter((c) => c.isPrimary).length;
  const extraCount = cities.length - primaryCount;

  const content = (
    <div className="flex h-full flex-col bg-white border-r border-slate-200">
      <div className="flex items-center justify-between h-16 px-5 border-b border-slate-200">
        <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
          Планер Бот
        </span>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Закрыть меню"
          className="lg:hidden p-2 -mr-2 text-slate-500 hover:text-slate-900 rounded-lg focus-visible:outline-2 focus-visible:outline-emerald-600"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav aria-label="Основная навигация" className="flex-1 px-3 py-4 space-y-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectTab(item.id);
                onCloseMobile();
              }}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap text-left focus-visible:outline-2 focus-visible:outline-emerald-600 ${
                isActive
                  ? 'bg-emerald-50 text-emerald-900'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Icon
                className={`w-4 h-4 shrink-0 ${
                  isActive ? 'text-emerald-700' : 'text-slate-400'
                }`}
              />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="px-5 py-4 border-t border-slate-200 space-y-3">
        <p className="text-xs font-medium text-slate-500">Сейчас в планере</p>
        <dl className="space-y-1.5 text-xs">
          <div className="flex items-center justify-between text-slate-600">
            <dt>Грузится</dt>
            <dd className="font-mono tabular-nums font-semibold text-emerald-700">
              {totalLoading}
            </dd>
          </div>
          <div className="flex items-center justify-between text-slate-600">
            <dt>Ожидают погрузку</dt>
            <dd className="font-mono tabular-nums font-semibold text-blue-700">
              {totalWaiting}
            </dd>
          </div>
          <div className="flex items-center justify-between text-slate-600">
            <dt>Запланировано</dt>
            <dd className="font-mono tabular-nums font-semibold text-slate-800">
              {totalPlanned}
            </dd>
          </div>
          <div className="flex items-center justify-between text-slate-600">
            <dt>На выгрузке</dt>
            <dd className="font-mono tabular-nums font-semibold text-slate-600">
              {totalUnloading}
            </dd>
          </div>
        </dl>
        <div className="pt-2 border-t border-slate-100 text-xs text-slate-500">
          Города: <span className="font-mono tabular-nums text-slate-700">{primaryCount}</span> осн. ·{' '}
          <span className="font-mono tabular-nums text-slate-700">{extraCount}</span> доп.
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block lg:w-64 lg:shrink-0">
        <div className="sticky top-0 h-screen">{content}</div>
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-50 w-72 max-w-[85vw] h-full shadow-xl">
            {content}
          </div>
        </div>
      )}
    </>
  );
}
