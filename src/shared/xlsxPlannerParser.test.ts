import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  classifyFillColor,
  evaluateTruckRowColor,
  extractSpreadsheetId,
  getKazakhstanTodayTomorrow,
  hasCompleteTruckDetails,
  parseGoogleSheetXlsxBuffer,
  parseRouteDestination,
  resolveTodayTomorrowSheets,
} from './xlsxPlannerParser.ts';
import { createInitialStoreData } from './seedData.ts';
import { executeBotCommand } from './plannerEngine.ts';

test('extractSpreadsheetId validates Google Sheets URLs and rejects unsafe domains', () => {
  assert.equal(
    extractSpreadsheetId(
      'https://docs.google.com/spreadsheets/d/1XCb0jeW814pYldeu-yKt2X4RcALdDlryK7DGHEjQQXU/edit?usp=drivesdk'
    ),
    '1XCb0jeW814pYldeu-yKt2X4RcALdDlryK7DGHEjQQXU'
  );
  assert.equal(
    extractSpreadsheetId(
      'https://evil.example.com/spreadsheets/d/1XCb0jeW814pYldeu-yKt2X4RcALdDlryK7DGHEjQQXU'
    ),
    null
  );
  assert.equal(extractSpreadsheetId('http://127.0.0.1/sheet'), null);
});

test('classifyFillColor accurately maps turquoise, lime green, red, and uncolored cells', () => {
  assert.equal(classifyFillColor('FF00FF00'), 'loading');
  assert.equal(classifyFillColor('FFB6D7A8'), 'loading');
  assert.equal(classifyFillColor('FF00FFFF'), 'waiting');
  assert.equal(classifyFillColor('FF4DD0E1'), 'waiting');
  assert.equal(classifyFillColor('FFFF0000'), 'cancelled');
  assert.equal(classifyFillColor('FFEA9999'), 'cancelled');
  assert.equal(classifyFillColor('FFFFFFFF'), 'uncolored');
  assert.equal(classifyFillColor('FFF6F8F9'), 'uncolored');
  assert.equal(classifyFillColor(null), 'uncolored');
  assert.equal(classifyFillColor('FFFF9900'), 'other');
});

test('evaluateTruckRowColor requires carrier + vehicle + driver even for colored cells', () => {
  assert.equal(hasCompleteTruckDetails('Рокос', 'DAF 123', 'Иван'), true);
  assert.equal(hasCompleteTruckDetails('Рокос', '', 'Иван'), false);
  assert.equal(hasCompleteTruckDetails('Рокос', 'DAF 123', '—'), false);
  assert.equal(hasCompleteTruckDetails('', 'DAF 123', 'Иван'), false);
  assert.equal(
    hasCompleteTruckDetails('ТОО "YEL LOGISTICS"', 'TENDER TENDER', 'Tender (380789789789)'),
    false
  );
  assert.equal(
    hasCompleteTruckDetails('Tender', 'TENDER TENDER', 'Tender (380789789789)'),
    false
  );

  // Colored green with ALL 3 fields -> loading
  assert.equal(
    evaluateTruckRowColor(
      ['FF00FF00', 'FF00FF00', 'FF00FF00'],
      ['Рокос', 'DAF 123', 'Иван']
    ).status,
    'loading'
  );

  // Colored green/turquoise/red with missing driver, vehicle, or TENDER placeholder -> unassigned (ignored!)
  assert.equal(
    evaluateTruckRowColor(
      ['FF00FF00', 'FF00FF00', 'FF00FF00'],
      ['Рокос', 'DAF 123', '']
    ).status,
    'unassigned'
  );
  assert.equal(
    evaluateTruckRowColor(
      ['FF00FF00', 'FF00FF00', 'FF00FF00'],
      ['ТОО "YEL LOGISTICS"', 'TENDER TENDER', 'Tender (380789789789)']
    ).status,
    'unassigned'
  );
  assert.equal(
    evaluateTruckRowColor(
      ['FF00FFFF', 'FF00FFFF', 'FF00FFFF'],
      ['S Logistic', '', 'Петр']
    ).status,
    'unassigned'
  );
  assert.equal(
    evaluateTruckRowColor(
      ['FFFF0000', 'FFFF0000', 'FFFF0000'],
      ['', '', '']
    ).status,
    'unassigned'
  );

  // Uncolored with all 3 fields -> planned ("запланировано")
  assert.equal(
    evaluateTruckRowColor(
      ['FFFFFFFF', null, null],
      ['FSP Cargo', 'Volvo 111', 'Алексей']
    ).status,
    'planned'
  );
});

test('parseRouteDestination splits multi-hop routes and handles Ust - Kamenogorsk hyphen', () => {
  assert.equal(
    parseRouteDestination(
      '53 HUB Astana - HUB Ust - Kamenogorsk',
      'HUB Ust - Kamenogorsk'
    ),
    'Ук'
  );
  assert.equal(
    parseRouteDestination(
      '674 HUB2 Astana - HUB Semey - HUB Ust - Kamenogorsk',
      'HUB Ust - Kamenogorsk'
    ),
    'Семей-Ук'
  );
  assert.equal(
    parseRouteDestination(
      '389 HUB Kostanay - HUB Astana - HUB Almaty Parcel',
      'HUB Almaty Parcel'
    ),
    'Астана-Алматы'
  );
  assert.equal(
    parseRouteDestination(
      '439 HUB Pavlodar - HUB Semey - HUB Almaty Parcel',
      'HUB Almaty Parcel'
    ),
    'Семей-Алматы'
  );
  assert.equal(
    parseRouteDestination(
      '437 HUB Ust - Kamenogorsk - HUB Semey - HUB Astana',
      'HUB Astana'
    ),
    'Семей-Астана'
  );
  assert.equal(
    parseRouteDestination(
      '600 HUB Almaty Parcel - Hub Aktobe - HUB Uralsk',
      'HUB Uralsk'
    ),
    'Актобе-Уральск'
  );
  assert.equal(
    parseRouteDestination('103 HUB Astana - HUB Almaty Cargo', 'HUB Almaty Cargo'),
    'Алматы'
  );
  assert.equal(
    parseRouteDestination(
      '103 HUB Astana - HUB Almaty Cargo',
      'HUB Almaty Cargo',
      true
    ),
    'Алматы Cargo'
  );
});

test('getKazakhstanTodayTomorrow and resolveTodayTomorrowSheets roll over right after 23:59 KZ time', () => {
  const sheets = ['_history', '241226', '251226', '261226', '271226'];

  // 25.12.2026 23:59 Kazakhstan (UTC+5) = 18:59 UTC
  const beforeMidnightKz = new Date('2026-12-25T18:59:00.000Z');
  const kzBefore = getKazakhstanTodayTomorrow(beforeMidnightKz);
  assert.equal(kzBefore.todayCode, '251226');
  assert.equal(kzBefore.todayDateLabel, '25.12.2026');
  assert.equal(kzBefore.tomorrowCode, '261226');
  assert.equal(kzBefore.tomorrowDateLabel, '26.12.2026');

  const resBefore = resolveTodayTomorrowSheets(sheets, beforeMidnightKz);
  assert.equal(resBefore.todaySheetName, '251226');
  assert.equal(resBefore.tomorrowSheetName, '261226');
  assert.deepEqual(resBefore.availableDateSheets, ['251226', '261226']);

  // 26.12.2026 00:00 Kazakhstan (UTC+5) = 19:00 UTC (after 23:59!)
  const afterMidnightKz = new Date('2026-12-25T19:00:00.000Z');
  const kzAfter = getKazakhstanTodayTomorrow(afterMidnightKz);
  assert.equal(kzAfter.todayCode, '261226');
  assert.equal(kzAfter.todayDateLabel, '26.12.2026');
  assert.equal(kzAfter.tomorrowCode, '271226');
  assert.equal(kzAfter.tomorrowDateLabel, '27.12.2026');

  const resAfter = resolveTodayTomorrowSheets(sheets, afterMidnightKz);
  assert.equal(resAfter.todaySheetName, '261226');
  assert.equal(resAfter.tomorrowSheetName, '271226');
  assert.deepEqual(resAfter.availableDateSheets, ['261226', '271226']);
});

async function buildSyntheticWorkbook(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
    <workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <sheets>
        <sheet name="241226" sheetId="1" r:id="rId1"/>
        <sheet name="251226" sheetId="2" r:id="rId2"/>
        <sheet name="261226" sheetId="3" r:id="rId3"/>
      </sheets>
    </workbook>`
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships>
      <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Target="worksheets/sheet2.xml"/>
      <Relationship Id="rId3" Target="worksheets/sheet3.xml"/>
    </Relationships>`
  );
  // styles: 0=none, 1=yellow(hub), 2=lime(loading), 3=cyan(waiting), 4=red(cancelled)
  zip.file(
    'xl/styles.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
    <styleSheet>
      <fills count="5">
        <fill><patternFill patternType="none"/></fill>
        <fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill>
        <fill><patternFill patternType="solid"><fgColor rgb="FF00FF00"/></patternFill></fill>
        <fill><patternFill patternType="solid"><fgColor rgb="FF00FFFF"/></patternFill></fill>
        <fill><patternFill patternType="solid"><fgColor rgb="FFFF0000"/></patternFill></fill>
      </fills>
      <cellXfs count="5">
        <xf fillId="0"/>
        <xf fillId="1"/>
        <xf fillId="2"/>
        <xf fillId="3"/>
        <xf fillId="4"/>
      </cellXfs>
    </styleSheet>`
  );

  const header = `<row r="1">
    <c r="A1" t="inlineStr"><is><t>Рейс</t></is></c>
    <c r="B1" t="inlineStr"><is><t>Маршрут</t></is></c>
    <c r="C1" t="inlineStr"><is><t>Последняя точка</t></is></c>
    <c r="G1" t="inlineStr"><is><t>Перевозчик</t></is></c>
    <c r="H1" t="inlineStr"><is><t>Автомобиль</t></is></c>
    <c r="I1" t="inlineStr"><is><t>Водитель</t></is></c>
  </row>`;

  // Yesterday (241226) — should NEVER be counted on Dec 25!
  zip.file(
    'xl/worksheets/sheet1.xml',
    `<worksheet><sheetData>${header}
      <row r="2"><c r="A2" s="1" t="inlineStr"><is><t>HUB Astana</t></is></c></row>
      <row r="3">
        <c r="B3" t="inlineStr"><is><t>10 HUB Astana - HUB Semey</t></is></c>
        <c r="G3" s="2" t="inlineStr"><is><t>OldCarrier</t></is></c>
        <c r="H3" s="2" t="inlineStr"><is><t>001AAA01</t></is></c>
        <c r="I3" s="2" t="inlineStr"><is><t>Иван</t></is></c>
      </row>
    </sheetData></worksheet>`
  );

  // Today (251226):
  // - Row 3: Almaty, green + all 3 fields -> loading (+1)
  // - Row 4: Almaty, uncolored + all 3 fields -> planned today (+1)
  // - Row 5: Almaty, green + MISSING driver -> IGNORED!
  // - Row 6: Almaty, red + all 3 fields -> cancelled (excluded)
  zip.file(
    'xl/worksheets/sheet2.xml',
    `<worksheet><sheetData>${header}
      <row r="2"><c r="A2" s="1" t="inlineStr"><is><t>HUB Astana</t></is></c></row>
      <row r="3">
        <c r="B3" t="inlineStr"><is><t>103 HUB Astana - HUB Almaty Cargo</t></is></c>
        <c r="G3" s="2" t="inlineStr"><is><t>Рокос</t></is></c>
        <c r="H3" s="2" t="inlineStr"><is><t>111AAA01</t></is></c>
        <c r="I3" s="2" t="inlineStr"><is><t>Серик</t></is></c>
      </row>
      <row r="4">
        <c r="B4" t="inlineStr"><is><t>103 HUB Astana - HUB Almaty Cargo</t></is></c>
        <c r="G4" s="0" t="inlineStr"><is><t>FSP</t></is></c>
        <c r="H4" s="0" t="inlineStr"><is><t>222BBB01</t></is></c>
        <c r="I4" s="0" t="inlineStr"><is><t>Марат</t></is></c>
      </row>
      <row r="5">
        <c r="B5" t="inlineStr"><is><t>103 HUB Astana - HUB Almaty Cargo</t></is></c>
        <c r="G5" s="2" t="inlineStr"><is><t>NoDriverCo</t></is></c>
        <c r="H5" s="2" t="inlineStr"><is><t>333CCC01</t></is></c>
        <c r="I5" s="2" t="inlineStr"><is><t></t></is></c>
      </row>
      <row r="6">
        <c r="B6" t="inlineStr"><is><t>103 HUB Astana - HUB Almaty Cargo</t></is></c>
        <c r="G6" s="4" t="inlineStr"><is><t>BrokenCo</t></is></c>
        <c r="H6" s="4" t="inlineStr"><is><t>444DDD01</t></is></c>
        <c r="I6" s="4" t="inlineStr"><is><t>Асан</t></is></c>
      </row>
    </sheetData></worksheet>`
  );

  // Tomorrow (261226):
  // - Row 3: Almaty, turquoise + all 3 fields -> waiting (+1, early arrival on tomorrow's tab!)
  // - Row 4: Almaty, uncolored + all 3 fields -> planned-tomorrow (NOT added to /данные before 23:59!)
  zip.file(
    'xl/worksheets/sheet3.xml',
    `<worksheet><sheetData>${header}
      <row r="2"><c r="A2" s="1" t="inlineStr"><is><t>HUB Astana</t></is></c></row>
      <row r="3">
        <c r="B3" t="inlineStr"><is><t>103 HUB Astana - HUB Almaty Cargo</t></is></c>
        <c r="G3" s="3" t="inlineStr"><is><t>EarlyCo</t></is></c>
        <c r="H3" s="3" t="inlineStr"><is><t>555EEE01</t></is></c>
        <c r="I3" s="3" t="inlineStr"><is><t>Тимур</t></is></c>
      </row>
      <row r="4">
        <c r="B4" t="inlineStr"><is><t>103 HUB Astana - HUB Almaty Cargo</t></is></c>
        <c r="G4" s="0" t="inlineStr"><is><t>TomorrowCo</t></is></c>
        <c r="H4" s="0" t="inlineStr"><is><t>666FFF01</t></is></c>
        <c r="I4" s="0" t="inlineStr"><is><t>Ерлан</t></is></c>
      </row>
    </sheetData></worksheet>`
  );

  return zip.generateAsync({ type: 'nodebuffer' });
}

test('parses today + tomorrow only, excludes tomorrow planned before 23:59, and rolls over at 00:00 KZ', async () => {
  const buf = await buildSyntheticWorkbook();
  const seed = createInitialStoreData();

  // At 23:59 on 25.12.2026 KZ time -> today=251226, tomorrow=261226
  const at2359 = new Date('2026-12-25T18:59:00.000Z');
  const parsedBefore = await parseGoogleSheetXlsxBuffer(buf, {
    existingCities: seed.cities,
    dateScope: 'today-tomorrow',
    now: at2359,
  });

  assert.equal(parsedBefore.todaySheetName, '251226');
  assert.equal(parsedBefore.tomorrowSheetName, '261226');
  assert.equal(parsedBefore.sheetName, '251226 + 261226');
  // Yesterday's Semey row MUST NOT be present
  assert.equal(
    parsedBefore.rows.some((r) => r.route === 'Семей'),
    false
  );

  const almatyBefore = parsedBefore.rows.find(
    (r) => r.hubName === 'HUB Astana' && r.route === 'Алматы'
  );
  assert.ok(almatyBefore);
  assert.equal(almatyBefore.loadingCount, 1); // Only row 3 on 251226 (row 5 missing driver was ignored!)
  assert.equal(almatyBefore.waitingCount, 1); // Row 3 on 261226 (tomorrow turquoise early arrival!)
  assert.equal(almatyBefore.plannedCount, 1); // ONLY today's planned (row 4 on 251226); tomorrow's row 4 excluded!
  assert.equal(almatyBefore.cancelledCount, 1);
  assert.equal(parsedBefore.stats.tomorrowPlannedExcluded, 1);

  const replyBefore = executeBotCommand(
    '/данные Астана',
    parsedBefore.rows,
    parsedBefore.cities,
    seed.settings
  );
  assert.equal(
    replyBefore.reply,
    'HUB Astana\nАлматы 🟢 1 на погрузке 🔵 1 ожидают погрузку ⚪ 1 запланировано'
  );

  // At 00:05 on 26.12.2026 KZ time (< 08:00 KZ), 251226 STILL has row 4 (planned, not green) -> 251226 stays active!
  const at0005 = new Date('2026-12-25T19:05:00.000Z');
  const parsedNightCarryover = await parseGoogleSheetXlsxBuffer(buf, {
    existingCities: seed.cities,
    dateScope: 'today-tomorrow',
    now: at0005,
  });
  assert.equal(parsedNightCarryover.todaySheetName, '251226');
  assert.equal(parsedNightCarryover.tomorrowSheetName, '261226');
  const almatyCarryover = parsedNightCarryover.rows.find(
    (r) => r.hubName === 'HUB Astana' && r.route === 'Алматы'
  );
  assert.ok(almatyCarryover);
  assert.equal(almatyCarryover.loadingCount, 1);
  assert.equal(almatyCarryover.waitingCount, 1);
  assert.equal(almatyCarryover.plannedCount, 1);

  // At 08:00 on 26.12.2026 KZ time -> cutoff reached, switches unconditionally to 261226 even if 251226 had non-green rows!
  const at0800 = new Date('2026-12-26T03:00:00.000Z');
  const parsedAfterCutoff = await parseGoogleSheetXlsxBuffer(buf, {
    existingCities: seed.cities,
    dateScope: 'today-tomorrow',
    now: at0800,
  });

  assert.equal(parsedAfterCutoff.todaySheetName, '261226');
  assert.equal(parsedAfterCutoff.tomorrowSheetName, null);
  const almatyAfter = parsedAfterCutoff.rows.find(
    (r) => r.hubName === 'HUB Astana' && r.route === 'Алматы'
  );
  assert.ok(almatyAfter);
  assert.equal(almatyAfter.loadingCount, 0);
  assert.equal(almatyAfter.waitingCount, 1);
  assert.equal(almatyAfter.plannedCount, 1); // TomorrowCo is now TODAY's planned!
  assert.equal(parsedAfterCutoff.stats.tomorrowPlannedExcluded, 0);
});

test('rolls over immediately before 08:00 KZ once all non-cancelled trucks on yesterday sheet turn green', async () => {
  const buf = await buildSyntheticWorkbook();
  const seed = createInitialStoreData();

  // At 02:30 on 25.12.2026 KZ time -> yesterday is 241226 (sheet1), where the ONLY truck is ALREADY green (s="2")!
  // So 241226 must NOT stay active — it must immediately use 251226 + 261226.
  const at0230 = new Date('2026-12-24T21:30:00.000Z');
  const parsed = await parseGoogleSheetXlsxBuffer(buf, {
    existingCities: seed.cities,
    dateScope: 'today-tomorrow',
    now: at0230,
  });

  assert.equal(parsed.todaySheetName, '251226');
  assert.equal(parsed.tomorrowSheetName, '261226');
  assert.equal(
    parsed.rows.some((r) => r.route === 'Семей'),
    false
  );
});
