import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { CityConfig } from '../shared/types';

interface AddRowModalProps {
  open: boolean;
  cities: CityConfig[];
  existingHubs: string[];
  defaultCityId?: string;
  onClose: () => void;
  onSubmit: (payload: {
    cityId: string;
    hubName: string;
    route: string;
    loadingCount: number;
    waitingCount: number;
    unloadingCount: number;
    note: string;
  }) => Promise<void>;
}

export function AddRowModal({
  open,
  cities,
  existingHubs,
  defaultCityId,
  onClose,
  onSubmit,
}: AddRowModalProps) {
  const initialCity = defaultCityId || cities[0]?.id || '';
  const [cityId, setCityId] = useState(initialCity);
  const [hubName, setHubName] = useState('');
  const [route, setRoute] = useState('');
  const [loadingCount, setLoadingCount] = useState('1');
  const [waitingCount, setWaitingCount] = useState('0');
  const [unloadingCount, setUnloadingCount] = useState('0');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  const selectedCityObj = cities.find((c) => c.id === cityId) || cities[0];
  const suggestedHub = selectedCityObj ? `HUB ${selectedCityObj.name}` : 'HUB';

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const effectiveCityId = cityId || cities[0]?.id || '';
    const trimmedHub = hubName.trim();
    const trimmedRoute = route.trim();

    if (!effectiveCityId) {
      setError('Выберите город.');
      return;
    }
    if (!trimmedHub) {
      setError('Укажите название хаба (например, HUB Astana).');
      return;
    }
    if (!trimmedRoute) {
      setError('Укажите направление (например, Алматы или Ук-Семей).');
      return;
    }

    setSubmitting(true);
    try {
      await onSubmit({
        cityId: effectiveCityId,
        hubName: trimmedHub,
        route: trimmedRoute,
        loadingCount: Math.max(0, Number.parseInt(loadingCount || '0', 10) || 0),
        waitingCount: Math.max(0, Number.parseInt(waitingCount || '0', 10) || 0),
        unloadingCount: Math.max(0, Number.parseInt(unloadingCount || '0', 10) || 0),
        note: note.trim(),
      });
      setHubName('');
      setRoute('');
      setLoadingCount('1');
      setWaitingCount('0');
      setUnloadingCount('0');
      setNote('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить запись.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-row-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl bg-white border border-slate-200 shadow-lg">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <h2 id="add-row-modal-title" className="text-base font-semibold text-slate-900">
            Добавить запись в планер
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть окно"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg focus-visible:outline-2 focus-visible:outline-emerald-600"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div
              role="alert"
              className="px-3.5 py-2.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg"
            >
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="modal-city"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Город
              </label>
              <select
                id="modal-city"
                value={cityId || cities[0]?.id || ''}
                onChange={(e) => setCityId(e.target.value)}
                className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              >
                {cities.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.isPrimary ? '' : ' (доп.)'}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="modal-hub"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Хаб / Склад
              </label>
              <input
                id="modal-hub"
                type="text"
                list="existing-hubs-datalist"
                value={hubName}
                onChange={(e) => setHubName(e.target.value)}
                placeholder={suggestedHub}
                className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
              <datalist id="existing-hubs-datalist">
                {existingHubs.map((hub) => (
                  <option key={hub} value={hub} />
                ))}
              </datalist>
            </div>
          </div>

          <div>
            <label
              htmlFor="modal-route"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Направление
            </label>
            <input
              id="modal-route"
              type="text"
              value={route}
              onChange={(e) => setRoute(e.target.value)}
              placeholder="Например: Ук, Актобе, Крг, Шым, Алматы, Ук-Семей"
              className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
            />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label
                htmlFor="modal-loading"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Грузится
              </label>
              <input
                id="modal-loading"
                type="number"
                min={0}
                max={999}
                value={loadingCount}
                onChange={(e) => setLoadingCount(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label
                htmlFor="modal-waiting"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Ожидают
              </label>
              <input
                id="modal-waiting"
                type="number"
                min={0}
                max={999}
                value={waitingCount}
                onChange={(e) => setWaitingCount(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label
                htmlFor="modal-unloading"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                На выгрузке
              </label>
              <input
                id="modal-unloading"
                type="number"
                min={0}
                max={999}
                value={unloadingCount}
                onChange={(e) => setUnloadingCount(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="modal-note"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Примечание (опционально)
            </label>
            <input
              id="modal-note"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Ворота, номер машины или время подачи"
              className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
            />
          </div>

          <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-60 transition-colors whitespace-nowrap"
            >
              {submitting ? 'Сохранение...' : 'Добавить в планер'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
