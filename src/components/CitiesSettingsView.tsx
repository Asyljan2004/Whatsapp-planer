import { useState, type FormEvent } from 'react';
import { ArrowRight, Plus, Trash2 } from 'lucide-react';
import { executeBotCommand } from '../shared/plannerEngine';
import type {
  BotFormatSettings,
  CityConfig,
  PlannerRow,
} from '../shared/types';

interface CitiesSettingsViewProps {
  cities: CityConfig[];
  rows: PlannerRow[];
  settings: BotFormatSettings;
  onAddCity: (payload: {
    name: string;
    aliases: string;
    isPrimary: boolean;
  }) => Promise<void>;
  onUpdateCity: (
    id: string,
    payload: Partial<{ name: string; aliases: string; isPrimary: boolean }>
  ) => Promise<void>;
  onDeleteCity: (id: string) => Promise<void>;
  onUpdateSettings: (payload: Partial<BotFormatSettings>) => Promise<void>;
  onTestCityCommand: (cityName: string) => void;
}

export function CitiesSettingsView({
  cities,
  rows,
  settings,
  onAddCity,
  onUpdateCity,
  onDeleteCity,
  onUpdateSettings,
  onTestCityCommand,
}: CitiesSettingsViewProps) {
  const [newName, setNewName] = useState('');
  const [newAliases, setNewAliases] = useState('');
  const [newPrimary, setNewPrimary] = useState(false);
  const [cityError, setCityError] = useState('');
  const [addingCity, setAddingCity] = useState(false);

  const [editingAliasId, setEditingAliasId] = useState<string | null>(null);
  const [aliasInput, setAliasInput] = useState('');

  const sortedCities = [...cities].sort((a, b) => a.sortOrder - b.sortOrder);

  const handleCreateCity = async (e: FormEvent) => {
    e.preventDefault();
    setCityError('');
    if (!newName.trim()) {
      setCityError('Введите название города (например, Павлодар).');
      return;
    }
    setAddingCity(true);
    try {
      await onAddCity({
        name: newName.trim(),
        aliases: newAliases.trim(),
        isPrimary: newPrimary,
      });
      setNewName('');
      setNewAliases('');
      setNewPrimary(false);
    } catch (err) {
      setCityError(
        err instanceof Error ? err.message : 'Не удалось добавить город.'
      );
    } finally {
      setAddingCity(false);
    }
  };

  const previewText = executeBotCommand(
    '/данные Астана',
    rows,
    cities,
    settings
  ).reply;

  return (
    <div className="space-y-8">
      {/* Section 1: Cities & Command Filters */}
      <section aria-label="Города и фильтры команд" className="space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Города и фильтры команд /данные
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Основные города выводятся по общей команде /данные. Дополнительные города открываются через фильтр: /данные &lt;город&gt; или по сокращению.
          </p>
        </div>

        {/* Add City Form */}
        <form
          onSubmit={handleCreateCity}
          className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
        >
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-4">
              <label
                htmlFor="new-city-name"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Новый город
              </label>
              <input
                id="new-city-name"
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Например: Павлодар или Костанай"
                className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div className="md:col-span-4">
              <label
                htmlFor="new-city-aliases"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Сокращения / синонимы через запятую
              </label>
              <input
                id="new-city-aliases"
                type="text"
                value={newAliases}
                onChange={(e) => setNewAliases(e.target.value)}
                placeholder="Например: пвл, pavlodar"
                className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div className="md:col-span-2 flex items-center h-10">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newPrimary}
                  onChange={(e) => setNewPrimary(e.target.checked)}
                  className="w-4 h-4 accent-emerald-700 rounded"
                />
                <span>В общий /данные</span>
              </label>
            </div>

            <div className="md:col-span-2">
              <button
                type="submit"
                disabled={addingCity}
                className="w-full h-10 px-4 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                <span>Добавить</span>
              </button>
            </div>
          </div>

          {cityError && (
            <p role="alert" className="text-xs text-red-700">
              {cityError}
            </p>
          )}
        </form>

        {/* Cities Table */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 pl-4 pr-3">Город</th>
                  <th className="py-3 px-3">Режим выдачи</th>
                  <th className="py-3 px-3">Команда и сокращения</th>
                  <th className="py-3 px-3 text-right">Строк в планере</th>
                  <th className="py-3 pl-3 pr-4 text-right">Действия</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {sortedCities.map((city) => {
                  const rowCount = rows.filter((r) => r.cityId === city.id).length;
                  const isEditingAlias = editingAliasId === city.id;

                  return (
                    <tr
                      key={city.id}
                      className="hover:bg-slate-50/80 transition-colors"
                    >
                      <td className="py-3 pl-4 pr-3 font-medium text-slate-900 whitespace-nowrap">
                        {city.name}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateCity(city.id, { isPrimary: !city.isPrimary })
                          }
                          className={`text-xs font-medium px-2.5 py-1 rounded-md border transition-colors ${
                            city.isPrimary
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-900 hover:bg-emerald-100'
                              : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          {city.isPrimary
                            ? 'Основной (в /данные)'
                            : 'Дополнительный (фильтр)'}
                        </button>
                      </td>
                      <td className="py-3 px-3">
                        {isEditingAlias ? (
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              aria-label={`Синонимы для ${city.name}`}
                              value={aliasInput}
                              onChange={(e) => setAliasInput(e.target.value)}
                              className="h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-md w-56"
                            />
                            <button
                              type="button"
                              onClick={async () => {
                                await onUpdateCity(city.id, {
                                  aliases: aliasInput,
                                });
                                setEditingAliasId(null);
                              }}
                              className="text-xs font-semibold text-emerald-700 hover:underline"
                            >
                              Сохранить
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingAliasId(null)}
                              className="text-xs text-slate-500 hover:text-slate-800"
                            >
                              Отмена
                            </button>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                            <code className="font-mono text-slate-800">
                              /данные {city.name}
                            </code>
                            <span className="text-slate-300" aria-hidden="true">
                              ·
                            </span>
                            <span className="text-slate-500">
                              {city.aliases.join(', ')}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingAliasId(city.id);
                                setAliasInput(city.aliases.join(', '));
                              }}
                              className="text-emerald-700 hover:underline ml-1"
                            >
                              ред.
                            </button>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700">
                        {rowCount}
                      </td>
                      <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onTestCityCommand(city.name)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:text-emerald-900 mr-3"
                        >
                          <span>Тест</span>
                          <ArrowRight className="w-3 h-3" />
                        </button>
                        {!city.isPrimary && (
                          <button
                            type="button"
                            onClick={() => onDeleteCity(city.id)}
                            aria-label={`Удалить город ${city.name}`}
                            className="inline-flex items-center text-slate-400 hover:text-red-600 align-middle"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Section 2: WhatsApp Format Settings + Live Preview */}
      <section
        aria-label="Формат сообщения WhatsApp"
        className="pt-6 border-t border-slate-200 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start"
      >
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Формат ответа WhatsApp
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Настроено под шаблон Виталия. Можно изменить маркеры или включить строку «Итого».
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label
                htmlFor="emoji-loading"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Погрузка
              </label>
              <select
                id="emoji-loading"
                value={settings.loadingEmoji}
                onChange={(e) =>
                  onUpdateSettings({ loadingEmoji: e.target.value })
                }
                className="w-full h-10 px-2.5 text-sm bg-white border border-slate-300 rounded-lg"
              >
                <option value="🟢">🟢 Зелёный</option>
                <option value="🟩">🟩 Квадрат</option>
                <option value="✅">✅ Галочка</option>
                <option value="">Без значка</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="emoji-waiting"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Ожидание
              </label>
              <select
                id="emoji-waiting"
                value={settings.waitingEmoji}
                onChange={(e) =>
                  onUpdateSettings({ waitingEmoji: e.target.value })
                }
                className="w-full h-10 px-2.5 text-sm bg-white border border-slate-300 rounded-lg"
              >
                <option value="🔵">🔵 Синий</option>
                <option value="🟦">🟦 Квадрат</option>
                <option value="⏳">⏳ Часы</option>
                <option value="">Без значка</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="emoji-planned"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Запланировано
              </label>
              <select
                id="emoji-planned"
                value={settings.plannedEmoji ?? '⚪'}
                onChange={(e) =>
                  onUpdateSettings({ plannedEmoji: e.target.value })
                }
                className="w-full h-10 px-2.5 text-sm bg-white border border-slate-300 rounded-lg"
              >
                <option value="⚪">⚪ Серый</option>
                <option value="🔘">🔘 Серый круг</option>
                <option value="⚫">⚫ Тёмный</option>
                <option value="">Без значка</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="emoji-unloading"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Выгрузка
              </label>
              <select
                id="emoji-unloading"
                value={settings.unloadingEmoji}
                onChange={(e) =>
                  onUpdateSettings({ unloadingEmoji: e.target.value })
                }
                className="w-full h-10 px-2.5 text-sm bg-white border border-slate-300 rounded-lg"
              >
                <option value="">Без значка</option>
                <option value="🔵">🔵 Синий</option>
                <option value="🟠">🟠 Оранжевый</option>
                <option value="📦">📦 Коробка</option>
              </select>
            </div>
          </div>

          <div className="space-y-3 pt-2 border-t border-slate-100">
            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.showUnloadingEmojiWhenOnlyUnloading}
                onChange={(e) =>
                  onUpdateSettings({
                    showUnloadingEmojiWhenOnlyUnloading: e.target.checked,
                  })
                }
                className="mt-0.5 w-4 h-4 accent-emerald-700"
              />
              <span>
                Добавлять маркер ожидания к строке, где есть только выгрузка (например, «Алматы 2 на выгрузке 🔵»)
              </span>
            </label>

            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.showTotalsFooter}
                onChange={(e) =>
                  onUpdateSettings({ showTotalsFooter: e.target.checked })
                }
                className="mt-0.5 w-4 h-4 accent-emerald-700"
              />
              <span>Добавлять в конце сводки строку «Итого» по всем машинам</span>
            </label>

            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.separateCargoParcel}
                onChange={(e) =>
                  onUpdateSettings({ separateCargoParcel: e.target.checked })
                }
                className="mt-0.5 w-4 h-4 accent-emerald-700"
              />
              <span>
                Разделять направления «Алматы Cargo» и «Алматы Parcel» отдельными строками
              </span>
            </label>

            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.includePlannedInReply}
                onChange={(e) =>
                  onUpdateSettings({ includePlannedInReply: e.target.checked })
                }
                className="mt-0.5 w-4 h-4 accent-emerald-700"
              />
              <span>
                Показывать в ответе /данные «запланировано» за сегодня (завтрашние запланированные до 23:59 не добавляются)
              </span>
            </label>

            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.includeEmptyRoutes}
                onChange={(e) =>
                  onUpdateSettings({ includeEmptyRoutes: e.target.checked })
                }
                className="mt-0.5 w-4 h-4 accent-emerald-700"
              />
              <span>Показывать направления с нулевыми показателями</span>
            </label>
          </div>
        </div>

        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-800">
              Предпросмотр ответа на /данные Астана
            </span>
            <span className="text-xs text-slate-500">Обновляется мгновенно</span>
          </div>
          <div className="p-4 bg-[#EFEAE2]">
            <div className="bg-white border border-slate-200/80 rounded-xl px-4 py-3 text-[13px] leading-relaxed text-slate-900 whitespace-pre-wrap">
              {previewText}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
