import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialStoreData } from './seedData.ts';
import {
  executeBotCommand,
  parsePlannerImport,
  slugifyCityId,
} from './plannerEngine.ts';

test('formats /данные Астана matching HUB Astana and HUB2 Astana layout', () => {
  const store = createInitialStoreData();
  const result = executeBotCommand(
    '/данные Астана',
    store.rows,
    store.cities,
    store.settings
  );

  assert.equal(result.status, 'ok');
  assert.deepEqual(result.matchedCityNames, ['Астана']);
  assert.deepEqual(result.matchedHubNames, ['HUB Astana', 'HUB2 Astana']);

  const expected = [
    'HUB Astana',
    'Ук 🟢 1 на погрузке 🔵 1 ожидают погрузку',
    'Актобе 🟢 1 на погрузке 🔵 1 ожидают погрузку',
    'Крг 🟢 1 на погрузке 🔵 1 ожидают погрузку',
    'Шым 🟢 1 на погрузке 🔵 1 ожидают погрузку 2 на выгрузке',
    'Алматы 🟢 1 на погрузке 🔵 1 ожидают погрузку 2 на выгрузке',
    'Семей 🟢 1 на погрузке',
    '',
    'HUB2 Astana',
    'Шым 🔵 1 ожидают погрузку',
    'Крг 🟢 1 на погрузке 🔵 1 ожидают погрузку',
    'Актобе 🟢 1 на погрузке',
    'Алматы 🔵 2 на выгрузке',
    'Ук-Семей 🔵 1 ожидают погрузку',
  ].join('\n');

  assert.equal(result.reply, expected);
});

test('/данные without city returns all primary cities (Астана, Депо, Алматы, Шымкент)', () => {
  const store = createInitialStoreData();
  const result = executeBotCommand(
    '/данные',
    store.rows,
    store.cities,
    store.settings
  );

  assert.equal(result.status, 'ok');
  assert.deepEqual(result.matchedCityNames, [
    'Астана',
    'Депо',
    'Алматы',
    'Шымкент',
  ]);
  assert.ok(result.reply.includes('HUB Astana'));
  assert.ok(result.reply.includes('HUB2 Astana'));
  assert.ok(result.reply.includes('Депо'));
  assert.ok(result.reply.includes('HUB Алматы'));
  assert.ok(result.reply.includes('HUB Шымкент'));
  // Extra cities should not appear in plain /данные
  assert.equal(result.reply.includes('HUB Караганда'), false);
});

test('supports case-insensitive aliases and extra city filters (/данные крг, /данные шым, /данные ук)', () => {
  const store = createInitialStoreData();

  const krg = executeBotCommand(
    '/данные крг',
    store.rows,
    store.cities,
    store.settings
  );
  assert.equal(krg.status, 'ok');
  assert.deepEqual(krg.matchedCityNames, ['Караганда']);
  assert.ok(krg.reply.startsWith('HUB Караганда\n'));

  const shym = executeBotCommand(
    'данные Шым',
    store.rows,
    store.cities,
    store.settings
  );
  assert.equal(shym.status, 'ok');
  assert.deepEqual(shym.matchedCityNames, ['Шымкент']);
  assert.ok(shym.reply.startsWith('HUB Шымкент\n'));

  const uk = executeBotCommand(
    '/данные Ук',
    store.rows,
    store.cities,
    store.settings
  );
  assert.equal(uk.status, 'ok');
  assert.deepEqual(uk.matchedCityNames, ['Усть-Каменогорск']);
});

test('supports multi-city and specific hub filters', () => {
  const store = createInitialStoreData();

  const multi = executeBotCommand(
    '/данные Астана, Депо',
    store.rows,
    store.cities,
    store.settings
  );
  assert.equal(multi.status, 'ok');
  assert.ok(multi.reply.includes('HUB Astana'));
  assert.ok(multi.reply.includes('Депо'));
  assert.equal(multi.reply.includes('HUB Шымкент'), false);

  const hubOnly = executeBotCommand(
    '/данные HUB2',
    store.rows,
    store.cities,
    store.settings
  );
  assert.equal(hubOnly.status, 'ok');
  assert.deepEqual(hubOnly.matchedHubNames, ['HUB2 Astana']);
  assert.equal(hubOnly.reply.includes('HUB Astana\n'), false);
});

test('omits zero-count routes and handles unknown city gracefully', () => {
  const store = createInitialStoreData();
  store.rows[0].loadingCount = 0;
  store.rows[0].waitingCount = 0;
  store.rows[0].unloadingCount = 0;

  const astana = executeBotCommand(
    '/данные Астана',
    store.rows,
    store.cities,
    store.settings
  );
  assert.equal(astana.reply.includes('Ук 1'), false);

  const missing = executeBotCommand(
    '/данные Антарктида',
    store.rows,
    store.cities,
    store.settings
  );
  assert.equal(missing.status, 'not-found');
  assert.ok(missing.reply.includes('не найден'));
  assert.ok(missing.reply.includes('Астана'));
});

test('supports /города, /направление, and /помощь commands', () => {
  const store = createInitialStoreData();

  const citiesRes = executeBotCommand(
    '/города',
    store.rows,
    store.cities,
    store.settings
  );
  assert.equal(citiesRes.status, 'ok');
  assert.ok(citiesRes.reply.includes('Основные города'));
  assert.ok(citiesRes.reply.includes('Дополнительные города'));

  const dirRes = executeBotCommand(
    '/направление Алматы',
    store.rows,
    store.cities,
    store.settings
  );
  assert.equal(dirRes.status, 'ok');
  assert.ok(dirRes.reply.includes('Алматы'));

  const helpRes = executeBotCommand(
    '/помощь',
    store.rows,
    store.cities,
    store.settings
  );
  assert.equal(helpRes.status, 'help');
  assert.ok(helpRes.reply.includes('/данные Астана'));
});

test('parses TSV/CSV planner paste and auto-creates unknown extra cities', () => {
  const store = createInitialStoreData();
  const pasted = [
    'Город\tХаб\tНаправление\tГрузится\tОжидают\tВыгрузка\tПримечание',
    'Астана\tHUB Astana\tУк\t2\t1\t0\tВорота 1',
    'Павлодар\tHUB Павлодар\tАстана\t1\t2\t0\tНовый хаб',
    'bad-line',
  ].join('\n');

  const parsed = parsePlannerImport(pasted, store.cities);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.skippedLines, 1);
  assert.equal(parsed.newCities.length, 1);
  assert.equal(parsed.newCities[0].name, 'Павлодар');
  assert.equal(parsed.newCities[0].id, slugifyCityId('Павлодар'));
  assert.equal(parsed.rows[0].loadingCount, 2);
  assert.equal(parsed.rows[1].waitingCount, 2);
});

test('formats today plannedCount as запланировано when enabled and hides when disabled', () => {
  const store = createInitialStoreData();
  const astanaRows = [
    {
      id: 'r1',
      cityId: 'astana',
      hubName: 'HUB Astana',
      route: 'Крг',
      loadingCount: 0,
      waitingCount: 1,
      unloadingCount: 0,
      plannedCount: 4,
      note: 'запланировано: 4',
      updatedAt: '2026-12-26T00:00:00.000Z',
    },
    {
      id: 'r2',
      cityId: 'astana',
      hubName: 'HUB Astana',
      route: 'Актобе',
      loadingCount: 0,
      waitingCount: 0,
      unloadingCount: 0,
      plannedCount: 2,
      note: 'запланировано: 2',
      updatedAt: '2026-12-26T00:00:00.000Z',
    },
  ];

  const withPlanned = executeBotCommand('/данные Астана', astanaRows, store.cities, {
    ...store.settings,
    includePlannedInReply: true,
  });
  assert.equal(
    withPlanned.reply,
    'HUB Astana\nКрг 🔵 1 ожидают погрузку ⚪ 4 запланировано\nАктобе ⚪ 2 запланировано'
  );

  const withoutPlanned = executeBotCommand('/данные Астана', astanaRows, store.cities, {
    ...store.settings,
    includePlannedInReply: false,
  });
  assert.equal(withoutPlanned.reply, 'HUB Astana\nКрг 🔵 1 ожидают погрузку');
});
