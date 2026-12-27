/**
 * Lightweight self-contained Russian control panel served in production when
 * the full React/Vite bundle (dist/) is intentionally skipped on low-RAM VMs.
 * Uses strictly textContent (no raw HTML injection) and talks to the existing API.
 */
export function renderLiteDashboardHtml(): string {
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>WhatsApp Планер Бот — Панель управления</title>
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #f5f7f6;
      color: #141c17;
      padding: 16px;
    }
    .wrap { max-width: 640px; margin: 0 auto; display: grid; gap: 14px; }
    .card {
      background: #fff;
      border: 1px solid #e1e7e3;
      border-radius: 16px;
      padding: 18px;
      box-shadow: 0 2px 8px rgba(15, 23, 18, 0.04);
    }
    h1 { margin: 0 0 6px; font-size: 20px; }
    h2 { margin: 0 0 10px; font-size: 16px; }
    p { margin: 0 0 12px; color: #526158; font-size: 14px; line-height: 1.45; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    input {
      flex: 1;
      min-width: 190px;
      padding: 11px 13px;
      border: 1px solid #cfd8d2;
      border-radius: 10px;
      font-size: 16px;
    }
    button {
      border: 0;
      border-radius: 10px;
      padding: 11px 16px;
      font-size: 15px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-primary { background: #147a49; color: #fff; }
    .btn-primary:disabled { opacity: 0.6; cursor: default; }
    .btn-secondary { background: #ebf0ed; color: #1d2b23; }
    .status {
      display: inline-block;
      padding: 5px 10px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
      background: #eef2ef;
      color: #34443b;
      margin-bottom: 10px;
    }
    .status.ok { background: #dff5e8; color: #0f693e; }
    .status.err { background: #fde8e8; color: #9b1c1c; }
    .code-box {
      margin-top: 12px;
      padding: 14px;
      border-radius: 12px;
      background: #effaf3;
      border: 1px solid #b8e6cb;
      text-align: center;
      display: none;
    }
    .code-val {
      font-size: 28px;
      font-weight: 800;
      letter-spacing: 3px;
      color: #0e6239;
      margin: 6px 0;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    pre {
      margin: 10px 0 0;
      padding: 12px;
      border-radius: 12px;
      background: #f6f8f7;
      border: 1px solid #e3e9e5;
      white-space: pre-wrap;
      font-size: 14px;
      line-height: 1.45;
      font-family: inherit;
    }
    .msg { margin-top: 10px; font-size: 14px; color: #9b1c1c; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <h1>WhatsApp Планер Бот (Лёгкий режим)</h1>
      <p>Прямое подключение без Evolution API и Postgres. Бот отвечает строго на команды со слэшем (<code>/данные</code>, <code>/данные Астана</code>, <code>/обновить</code>, <code>/города</code>, <code>/помощь</code>) и молчит на обычные сообщения.</p>
      <div id="waBadge" class="status">Проверка статуса WhatsApp...</div>
      <div class="row" style="margin-bottom:10px;">
        <button id="checkBtn" class="btn-secondary" type="button">Проверить статус</button>
      </div>
      <div class="row">
        <input id="phoneInput" type="tel" value="87755749713" placeholder="+7 775 574 97 13" />
        <button id="pairBtn" class="btn-primary" type="button">Получить 8-значный код</button>
      </div>
      <div id="pairMsg" class="msg"></div>
      <div id="codeBox" class="code-box">
        <div style="font-size:13px;color:#27533b;">Введите этот код в WhatsApp → Связанные устройства → Связать по номеру телефона:</div>
        <div id="codeVal" class="code-val"></div>
      </div>
    </div>

    <div class="card">
      <h2>Текущая сводка (/данные)</h2>
      <div class="row">
        <button id="syncBtn" class="btn-secondary" type="button">Обновить из Google Таблицы</button>
        <span id="syncInfo" style="font-size:13px;color:#526158;"></span>
      </div>
      <pre id="summaryPre">Загрузка сводки...</pre>
    </div>
  </div>

  <script>
    const waBadge = document.getElementById('waBadge');
    const phoneInput = document.getElementById('phoneInput');
    const pairBtn = document.getElementById('pairBtn');
    const checkBtn = document.getElementById('checkBtn');
    const pairMsg = document.getElementById('pairMsg');
    const codeBox = document.getElementById('codeBox');
    const codeVal = document.getElementById('codeVal');
    const syncBtn = document.getElementById('syncBtn');
    const syncInfo = document.getElementById('syncInfo');
    const summaryPre = document.getElementById('summaryPre');

    async function refreshStatus() {
      try {
        const res = await fetch('/api/whatsapp/evolution/status');
        const data = await res.json();
        if (data.connected) {
          waBadge.className = 'status ok';
          waBadge.textContent = 'WhatsApp подключён' + (data.phone ? ' (+' + data.phone + ')' : '');
          codeBox.style.display = 'none';
        } else {
          waBadge.className = 'status';
          waBadge.textContent = 'Не подключено (статус: ' + (data.state || 'close') + ')';
        }
      } catch {
        waBadge.className = 'status err';
        waBadge.textContent = 'Ошибка проверки статуса';
      }
    }

    async function refreshSummary() {
      try {
        const res = await fetch('/api/bot/command?q=' + encodeURIComponent('/данные'));
        const data = await res.json();
        summaryPre.textContent = data.reply || 'Нет данных';
      } catch {
        summaryPre.textContent = 'Не удалось загрузить сводку';
      }
    }

    pairBtn.addEventListener('click', async () => {
      pairBtn.disabled = true;
      pairMsg.textContent = '';
      codeBox.style.display = 'none';
      try {
        const res = await fetch('/api/whatsapp/evolution/pairing-code', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: phoneInput.value })
        });
        const data = await res.json();
        if (!res.ok) {
          pairMsg.textContent = data.error || 'Не удалось получить код';
        } else if (data.connected) {
          pairMsg.textContent = '';
          await refreshStatus();
        } else if (data.pairingCode) {
          codeVal.textContent = data.pairingCode;
          codeBox.style.display = 'block';
        } else {
          pairMsg.textContent = 'Код не получен, повторите через 3 секунды.';
        }
      } catch {
        pairMsg.textContent = 'Ошибка сети при запросе кода.';
      } finally {
        pairBtn.disabled = false;
      }
    });

    checkBtn.addEventListener('click', refreshStatus);

    syncBtn.addEventListener('click', async () => {
      syncBtn.disabled = true;
      syncInfo.textContent = 'Синхронизация...';
      try {
        const res = await fetch('/api/planner/sync-google-xlsx', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ forceRefresh: true })
        });
        if (res.ok) {
          syncInfo.textContent = 'Обновлено ' + new Date().toLocaleTimeString('ru-RU');
          await refreshSummary();
        } else {
          syncInfo.textContent = 'Ошибка обновления';
        }
      } catch {
        syncInfo.textContent = 'Ошибка сети';
      } finally {
        syncBtn.disabled = false;
      }
    });

    refreshStatus();
    refreshSummary();
    setInterval(refreshStatus, 10000);
  </script>
</body>
</html>`;
}
