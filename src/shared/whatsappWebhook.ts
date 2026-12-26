import crypto from 'node:crypto';

export type ParsedMetaWebhookEvent =
  | {
      kind: 'message';
      messageId: string;
      from: string;
      senderName: string;
      text: string;
    }
  | {
      kind: 'status';
      statusCount: number;
    }
  | {
      kind: 'ignored';
      reason: string;
    };

export type ParsedWahaWebhookEvent =
  | {
      kind: 'message';
      provider: 'waha' | 'evolution';
      messageId: string;
      chatId: string;
      senderName: string;
      text: string;
      fromMe: boolean;
      isGroup: boolean;
      session: string;
    }
  | {
      kind: 'ignored';
      reason: string;
    };

export type ParsedPhoneWebhookEvent =
  | {
      kind: 'message';
      app: 'autoresponder' | 'whatsauto' | 'generic';
      senderName: string;
      text: string;
      isGroup: boolean;
      isTestMessage: boolean;
    }
  | {
      kind: 'ignored';
      reason: string;
    };

function cleanStr(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

/**
 * Verifies Meta's X-Hub-Signature-256 header using HMAC-SHA256 and timingSafeEqual.
 */
export function verifyMetaSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  appSecret: string
): boolean {
  const secret = appSecret.trim();
  if (!secret || !signatureHeader) return false;
  const trimmedHeader = signatureHeader.trim();
  if (!trimmedHeader.startsWith('sha256=')) return false;

  const providedHex = trimmedHeader.slice(7).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) return false;

  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex');

  const bufProvided = Buffer.from(providedHex, 'hex');
  const bufExpected = Buffer.from(expectedHex, 'hex');
  if (bufProvided.length !== bufExpected.length) return false;
  return crypto.timingSafeEqual(bufProvided, bufExpected);
}

/**
 * Parses an incoming Meta WhatsApp Cloud API webhook body.
 * Properly ignores delivery/read status callbacks and supports text, button, and interactive replies.
 */
export function parseMetaWebhookPayload(body: unknown): ParsedMetaWebhookEvent {
  if (!body || typeof body !== 'object') {
    return { kind: 'ignored', reason: 'empty-body' };
  }

  const root = body as Record<string, unknown>;
  const entries = Array.isArray(root.entry) ? root.entry : [];
  const firstEntry = entries[0] as Record<string, unknown> | undefined;
  const changes = Array.isArray(firstEntry?.changes) ? firstEntry.changes : [];
  const firstChange = changes[0] as Record<string, unknown> | undefined;
  const value = firstChange?.value as Record<string, unknown> | undefined;

  if (value) {
    const messages = Array.isArray(value.messages) ? value.messages : [];
    const statuses = Array.isArray(value.statuses) ? value.statuses : [];
    const contacts = Array.isArray(value.contacts) ? value.contacts : [];

    if (messages.length === 0 && statuses.length > 0) {
      return { kind: 'status', statusCount: statuses.length };
    }

    const msg = messages[0] as Record<string, unknown> | undefined;
    if (!msg) {
      return { kind: 'ignored', reason: 'no-messages' };
    }

    const from = cleanStr(msg.from, 60);
    const messageId = cleanStr(msg.id, 120);
    const firstContact = contacts[0] as Record<string, unknown> | undefined;
    const profile = firstContact?.profile as Record<string, unknown> | undefined;
    const senderName = cleanStr(profile?.name, 60) || from || 'WhatsApp';

    const textObj = msg.text as Record<string, unknown> | undefined;
    const buttonObj = msg.button as Record<string, unknown> | undefined;
    const interactiveObj = msg.interactive as Record<string, unknown> | undefined;
    const buttonReply = interactiveObj?.button_reply as
      | Record<string, unknown>
      | undefined;
    const listReply = interactiveObj?.list_reply as
      | Record<string, unknown>
      | undefined;

    const text =
      cleanStr(textObj?.body, 200) ||
      cleanStr(buttonObj?.text, 200) ||
      cleanStr(buttonReply?.title, 200) ||
      cleanStr(listReply?.title, 200);

    if (!text) {
      return { kind: 'ignored', reason: 'unsupported-message-type' };
    }

    return {
      kind: 'message',
      messageId,
      from,
      senderName,
      text,
    };
  }

  return { kind: 'ignored', reason: 'unrecognized-payload' };
}

/**
 * Parses an incoming webhook from open-source forever-free WhatsApp webhook bridges:
 * - WAHA (WhatsApp HTTP API): { event: "message", session: "default", payload: { id, from, body, fromMe, _data } }
 * - Evolution API: { event: "messages.upsert", instance: "...", data: { key: { id, remoteJid, fromMe }, pushName, message } }
 */
export function parseWahaOrEvolutionPayload(
  body: unknown
): ParsedWahaWebhookEvent {
  if (!body || typeof body !== 'object') {
    return { kind: 'ignored', reason: 'empty-body' };
  }

  const root = body as Record<string, unknown>;

  // 1. WAHA format
  if (root.payload && typeof root.payload === 'object') {
    const eventName = cleanStr(root.event, 40).toLowerCase();
    if (
      eventName &&
      eventName !== 'message' &&
      eventName !== 'message.any'
    ) {
      return { kind: 'ignored', reason: `waha-event-${eventName}` };
    }

    const payload = root.payload as Record<string, unknown>;
    const chatId = cleanStr(payload.from, 100);
    const text = cleanStr(payload.body, 200);
    const fromMe = Boolean(payload.fromMe);
    const messageId = cleanStr(payload.id, 120);
    const session = cleanStr(root.session, 40) || 'default';
    const rawData = payload._data as Record<string, unknown> | undefined;
    const senderName =
      cleanStr(rawData?.notifyName, 60) ||
      cleanStr(payload.participant, 60) ||
      chatId;

    if (!chatId || !text) {
      return { kind: 'ignored', reason: 'waha-empty-text' };
    }

    return {
      kind: 'message',
      provider: 'waha',
      messageId,
      chatId,
      senderName,
      text,
      fromMe,
      isGroup: chatId.endsWith('@g.us'),
      session,
    };
  }

  // 2. Evolution API v1 & v2 format (messages.upsert / MESSAGES_UPSERT)
  if (root.data && typeof root.data === 'object') {
    const eventName = cleanStr(root.event, 60)
      .toLowerCase()
      .replace(/_/g, '.');
    if (eventName && eventName !== 'messages.upsert') {
      return { kind: 'ignored', reason: `evolution-event-${eventName}` };
    }

    const rawData = root.data as Record<string, unknown>;
    const nestedMessages = Array.isArray(rawData.messages)
      ? rawData.messages
      : null;
    const data =
      ((nestedMessages?.[0] as Record<string, unknown> | undefined) ??
        rawData);

    const key = data.key as Record<string, unknown> | undefined;
    const rawMessage = data.message as Record<string, unknown> | undefined;
    // Unwrap disappearing messages (ephemeralMessage) common in WhatsApp groups
    const ephemeral = rawMessage?.ephemeralMessage as
      | Record<string, unknown>
      | undefined;
    const message =
      (ephemeral?.message as Record<string, unknown> | undefined) ?? rawMessage;

    const extended = message?.extendedTextMessage as
      | Record<string, unknown>
      | undefined;
    const imageMsg = message?.imageMessage as
      | Record<string, unknown>
      | undefined;
    const buttonsResponse = message?.buttonsResponseMessage as
      | Record<string, unknown>
      | undefined;

    const chatId = cleanStr(key?.remoteJid, 100);
    const messageId = cleanStr(key?.id, 120);
    const fromMe = Boolean(key?.fromMe);
    const senderName =
      cleanStr(data.pushName, 60) ||
      cleanStr(key?.participant, 60) ||
      chatId;
    const session = cleanStr(root.instance, 60) || 'default';
    const text =
      cleanStr(message?.conversation, 200) ||
      cleanStr(extended?.text, 200) ||
      cleanStr(imageMsg?.caption, 200) ||
      cleanStr(buttonsResponse?.selectedDisplayText, 200);

    if (!chatId || !text) {
      return { kind: 'ignored', reason: 'evolution-empty-text' };
    }

    return {
      kind: 'message',
      provider: 'evolution',
      messageId,
      chatId,
      senderName,
      text,
      fromMe,
      isGroup: chatId.endsWith('@g.us'),
      session,
    };
  }

  return { kind: 'ignored', reason: 'unrecognized-waha-payload' };
}

/**
 * Parses incoming webhooks from no-PC Android WhatsApp auto-responder apps:
 * - AutoResponder for WA (JSON): { query: { sender, message, isGroup, groupParticipant, isTestMessage } }
 * - WhatsAuto (form-urlencoded or JSON): { app, sender, message, group_name }
 */
export function parsePhoneAutoResponderPayload(
  body: unknown
): ParsedPhoneWebhookEvent {
  if (!body || typeof body !== 'object') {
    return { kind: 'ignored', reason: 'empty-body' };
  }

  const root = body as Record<string, unknown>;

  // 1. AutoResponder for WA format
  if (root.query && typeof root.query === 'object') {
    const query = root.query as Record<string, unknown>;
    const text = cleanStr(query.message, 200);
    if (!text) {
      return { kind: 'ignored', reason: 'autoresponder-empty-message' };
    }
    const isGroup = Boolean(query.isGroup);
    const senderName =
      cleanStr(query.groupParticipant, 60) ||
      cleanStr(query.sender, 60) ||
      'WhatsApp';
    return {
      kind: 'message',
      app: 'autoresponder',
      senderName,
      text,
      isGroup,
      isTestMessage: Boolean(query.isTestMessage),
    };
  }

  // 2. WhatsAuto / generic phone webhook format
  const text = cleanStr(root.message ?? root.text ?? root.command, 200);
  if (!text) {
    return { kind: 'ignored', reason: 'phone-empty-message' };
  }
  const groupName = cleanStr(root.group_name ?? root.groupName, 80);
  const isGroup = Boolean(root.isGroup) || Boolean(groupName);
  const senderName =
    cleanStr(root.sender ?? root.phone, 60) || groupName || 'WhatsApp';
  const isWhatsAuto =
    typeof root.app === 'string' ||
    typeof root.group_name === 'string' ||
    typeof root.phone === 'string';

  return {
    kind: 'message',
    app: isWhatsAuto ? 'whatsauto' : 'generic',
    senderName,
    text,
    isGroup,
    isTestMessage: false,
  };
}

const BOT_COMMAND_PATTERN =
  /^(\/(данные|города|направление|помощь|сводка|help|start)|(данные|сводка))(\s|$)/i;

export function isExplicitBotCommand(text: string): boolean {
  return BOT_COMMAND_PATTERN.test(text.trim());
}

/**
 * Decides whether the bot should respond to an incoming WhatsApp message.
 * - Prevents infinite self-reply loops when fromMe is true (only responds to explicit /commands).
 * - In group chats (@g.us), only responds to explicit bot commands so normal chat is never spammed.
 * - In direct 1-on-1 chats from another user, responds to any text message.
 */
export function shouldHandleWhatsAppMessage(
  text: string,
  fromMe: boolean,
  isGroup: boolean
): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (fromMe) {
    return trimmed.startsWith('/') && isExplicitBotCommand(trimmed);
  }
  if (isGroup) {
    return isExplicitBotCommand(trimmed);
  }
  return true;
}

/**
 * Validates an external WAHA / Evolution API base URL to prevent malformed URLs
 * or SSRF calls to cloud instance metadata endpoints.
 */
export function isAllowedWahaBaseUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === '169.254.169.254' ||
      host.startsWith('169.254.') ||
      host === 'metadata.google.internal' ||
      host === 'metadata' ||
      host === '0.0.0.0'
    ) {
      return null;
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/**
 * Normalizes a Kazakhstan / international WhatsApp phone number to pure digits (10-15 digits).
 * Converts leading "8" on 11-digit KZ/RU numbers (e.g., 87011234567) to "7" (77011234567).
 */
export function normalizeWhatsAppPhoneNumber(rawPhone: string): string | null {
  let digits = rawPhone.replace(/\D+/g, '');
  if (digits.length === 11 && digits.startsWith('8')) {
    digits = `7${digits.slice(1)}`;
  }
  if (!/^\d{10,15}$/.test(digits)) {
    return null;
  }
  return digits;
}

/**
 * Formats an 8-character WhatsApp pairing code cleanly as XXXX-XXXX.
 */
export function formatPairingCode(rawCode: string): string {
  const clean = rawCode.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (clean.length === 8) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return rawCode.trim();
}

/**
 * Extracts pairingCode or connected status from an Evolution API v2 /instance/connect response.
 */
export function parseEvolutionConnectResponse(body: unknown): {
  connected: boolean;
  pairingCode: string | null;
} {
  if (!body || typeof body !== 'object') {
    return { connected: false, pairingCode: null };
  }
  const root = body as Record<string, unknown>;
  const instanceObj = root.instance as Record<string, unknown> | undefined;
  const state = cleanStr(instanceObj?.state ?? root.state, 30).toLowerCase();
  if (state === 'open' || state === 'connected') {
    return { connected: true, pairingCode: null };
  }
  const rawPairing =
    cleanStr(root.pairingCode, 32) ||
    cleanStr((root.qrcode as Record<string, unknown> | undefined)?.pairingCode, 32);
  if (rawPairing) {
    return { connected: false, pairingCode: formatPairingCode(rawPairing) };
  }
  return { connected: false, pairingCode: null };
}

/**
 * Small bounded in-memory message ID set so webhook retries never double-reply.
 */
export function createMessageDeduplicator(maxSize = 500) {
  const seen = new Set<string>();
  return {
    markIfNew(messageId: string): boolean {
      const clean = messageId.trim();
      if (!clean) return true;
      if (seen.has(clean)) return false;
      seen.add(clean);
      if (seen.size > maxSize) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      return true;
    },
    size(): number {
      return seen.size;
    },
  };
}
