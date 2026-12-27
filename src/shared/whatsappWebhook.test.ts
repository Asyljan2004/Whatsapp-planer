import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createMessageDeduplicator,
  isAllowedWahaBaseUrl,
  isExplicitBotCommand,
  normalizeWhatsAppPhoneNumber,
  parseEvolutionConnectResponse,
  parseMetaWebhookPayload,
  parsePhoneAutoResponderPayload,
  parseWahaOrEvolutionPayload,
  shouldHandleWhatsAppMessage,
  verifyMetaSignature,
} from './whatsappWebhook.ts';

test('verifyMetaSignature validates real HMAC-SHA256 signature and rejects tampered bodies', () => {
  const secret = 'test-meta-app-secret-123';
  const rawBody = Buffer.from(JSON.stringify({ object: 'whatsapp_business_account' }));
  const validSig =
    'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

  assert.equal(verifyMetaSignature(rawBody, validSig, secret), true);
  assert.equal(verifyMetaSignature(rawBody, 'sha256=' + '0'.repeat(64), secret), false);
  assert.equal(verifyMetaSignature(Buffer.from('{"tampered":true}'), validSig, secret), false);
  assert.equal(verifyMetaSignature(rawBody, undefined, secret), false);
});

test('parseMetaWebhookPayload extracts incoming text message with sender contact name', () => {
  const parsed = parseMetaWebhookPayload({
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            value: {
              contacts: [{ profile: { name: 'Виталий' } }],
              messages: [
                {
                  id: 'wamid.HBgLNzcwMQ==',
                  from: '77011234567',
                  type: 'text',
                  text: { body: '/данные Астана' },
                },
              ],
            },
          },
        ],
      },
    ],
  });

  assert.equal(parsed.kind, 'message');
  if (parsed.kind === 'message') {
    assert.equal(parsed.messageId, 'wamid.HBgLNzcwMQ==');
    assert.equal(parsed.from, '77011234567');
    assert.equal(parsed.senderName, 'Виталий');
    assert.equal(parsed.text, '/данные Астана');
  }
});

test('parseMetaWebhookPayload ignores status-only callbacks without errors', () => {
  const parsed = parseMetaWebhookPayload({
    entry: [
      {
        changes: [
          {
            value: {
              statuses: [{ id: 'wamid.1', status: 'delivered' }],
            },
          },
        ],
      },
    ],
  });

  assert.equal(parsed.kind, 'status');
});

test('parseWahaOrEvolutionPayload supports both WAHA and Evolution API group messages', () => {
  const waha = parseWahaOrEvolutionPayload({
    event: 'message',
    session: 'default',
    payload: {
      id: 'true_1203630@g.us_3EB0',
      from: '12036304455@g.us',
      body: '/данные Астана',
      fromMe: false,
      _data: { notifyName: 'Виталий' },
    },
  });

  assert.equal(waha.kind, 'message');
  if (waha.kind === 'message') {
    assert.equal(waha.provider, 'waha');
    assert.equal(waha.isGroup, true);
    assert.equal(waha.senderName, 'Виталий');
    assert.equal(waha.text, '/данные Астана');
  }

  const evo = parseWahaOrEvolutionPayload({
    event: 'messages.upsert',
    instance: 'planner-kz',
    data: {
      key: { id: 'EVO123', remoteJid: '77015554433@s.whatsapp.net', fromMe: false },
      pushName: 'Диспетчер',
      message: { extendedTextMessage: { text: '/данные Депо' } },
    },
  });

  assert.equal(evo.kind, 'message');
  if (evo.kind === 'message') {
    assert.equal(evo.provider, 'evolution');
    assert.equal(evo.isGroup, false);
    assert.equal(evo.text, '/данные Депо');
  }
});

test('shouldHandleWhatsAppMessage stays silent on normal messages in both 1-on-1 and group chats', () => {
  assert.equal(isExplicitBotCommand('/данные Астана'), true);
  assert.equal(isExplicitBotCommand('/обновить'), true);
  assert.equal(isExplicitBotCommand('Привет всем'), false);
  assert.equal(isExplicitBotCommand('данные водителя скинь'), false);

  // Group chat: only explicit slash commands trigger reply
  assert.equal(shouldHandleWhatsAppMessage('/данные Астана', false, true), true);
  assert.equal(shouldHandleWhatsAppMessage('Фура выехала в Актобе', false, true), false);

  // Self messages: avoid loop on bot's own reply text, allow explicit /command
  assert.equal(shouldHandleWhatsAppMessage('HUB Astana\nУк 1 грузится 🟢', true, true), false);
  assert.equal(shouldHandleWhatsAppMessage('/данные', true, true), true);

  // 1-on-1 chat on a working number: stay silent on ordinary conversation, reply ONLY to /commands
  assert.equal(shouldHandleWhatsAppMessage('Астана', false, false), false);
  assert.equal(shouldHandleWhatsAppMessage('Сейчас исправлю', false, false), false);
  assert.equal(shouldHandleWhatsAppMessage('данные скинь', false, false), false);
  assert.equal(shouldHandleWhatsAppMessage('/данные Астана', false, false), true);
  assert.equal(shouldHandleWhatsAppMessage('/обновить', false, false), true);
});

test('isAllowedWahaBaseUrl allows normal URLs and blocks cloud metadata endpoints', () => {
  assert.equal(isAllowedWahaBaseUrl('https://waha.example.kz/'), 'https://waha.example.kz');
  assert.equal(isAllowedWahaBaseUrl('http://169.254.169.254/latest'), null);
  assert.equal(isAllowedWahaBaseUrl('http://metadata.google.internal'), null);
  assert.equal(isAllowedWahaBaseUrl('ftp://example.com'), null);
});

test('createMessageDeduplicator blocks duplicate webhook retries and bounds memory', () => {
  const dedup = createMessageDeduplicator(2);
  assert.equal(dedup.markIfNew('msg-1'), true);
  assert.equal(dedup.markIfNew('msg-1'), false);
  assert.equal(dedup.markIfNew('msg-2'), true);
  assert.equal(dedup.markIfNew('msg-3'), true);
  assert.equal(dedup.size(), 2);
  // msg-1 was evicted when maxSize=2
  assert.equal(dedup.markIfNew('msg-1'), true);
});

test('parseWahaOrEvolutionPayload handles Evolution API v2 MESSAGES_UPSERT and disappearing group messages', () => {
  const parsed = parseWahaOrEvolutionPayload({
    event: 'MESSAGES_UPSERT',
    instance: 'planner-kz',
    data: {
      key: {
        id: '3EB09988',
        remoteJid: '1203630998877@g.us',
        fromMe: false,
      },
      pushName: 'Виталий',
      message: {
        ephemeralMessage: {
          message: {
            extendedTextMessage: { text: '/данные Шымкент' },
          },
        },
      },
    },
  });

  assert.equal(parsed.kind, 'message');
  if (parsed.kind === 'message') {
    assert.equal(parsed.provider, 'evolution');
    assert.equal(parsed.session, 'planner-kz');
    assert.equal(parsed.isGroup, true);
    assert.equal(parsed.senderName, 'Виталий');
    assert.equal(parsed.text, '/данные Шымкент');
  }
});

test('parsePhoneAutoResponderPayload parses AutoResponder for WA and WhatsAuto formats', () => {
  const autoResp = parsePhoneAutoResponderPayload({
    query: {
      sender: 'Логистика КЗ',
      groupParticipant: 'Виталий',
      message: '/данные Астана',
      isGroup: true,
      isTestMessage: false,
    },
    appPackageName: 'com.whatsapp',
  });
  assert.equal(autoResp.kind, 'message');
  if (autoResp.kind === 'message') {
    assert.equal(autoResp.app, 'autoresponder');
    assert.equal(autoResp.isGroup, true);
    assert.equal(autoResp.senderName, 'Виталий');
    assert.equal(autoResp.text, '/данные Астана');
  }

  const whatsAuto = parsePhoneAutoResponderPayload({
    app: 'WhatsApp',
    sender: 'Виталий',
    group_name: 'Диспетчерская',
    message: '/данные Алматы',
  });
  assert.equal(whatsAuto.kind, 'message');
  if (whatsAuto.kind === 'message') {
    assert.equal(whatsAuto.app, 'whatsauto');
    assert.equal(whatsAuto.isGroup, true);
    assert.equal(whatsAuto.text, '/данные Алматы');
  }
});

test('normalizeWhatsAppPhoneNumber normalizes KZ formats (+7 and 8) and rejects invalid phones', () => {
  assert.equal(normalizeWhatsAppPhoneNumber('+7 (701) 123-45-67'), '77011234567');
  assert.equal(normalizeWhatsAppPhoneNumber('8 707 555 44 33'), '77075554433');
  assert.equal(normalizeWhatsAppPhoneNumber('12345'), null);
});

test('parseEvolutionConnectResponse formats 8-char pairing code and detects open session', () => {
  assert.deepEqual(parseEvolutionConnectResponse({ pairingCode: 'AB12CD34' }), {
    connected: false,
    pairingCode: 'AB12-CD34',
  });
  assert.deepEqual(
    parseEvolutionConnectResponse({ instance: { state: 'open' } }),
    { connected: true, pairingCode: null }
  );
});
