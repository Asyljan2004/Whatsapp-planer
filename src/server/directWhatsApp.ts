import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import {
  createMessageDeduplicator,
  formatPairingCode,
  shouldHandleWhatsAppMessage,
} from '../shared/whatsappWebhook.ts';

export interface DirectWhatsAppStatus {
  enabled: boolean;
  connected: boolean;
  state: 'open' | 'connecting' | 'close' | 'disabled';
  phone: string | null;
  lastError: string | null;
  mode: 'direct-baileys';
}

export interface DirectCommandContext {
  chatId: string;
  messageId: string;
  senderName: string;
  text: string;
  fromMe: boolean;
  isGroup: boolean;
}

export type DirectCommandHandler = (
  ctx: DirectCommandContext
) => Promise<{ reply: string; matchedCityNames: string[]; status: string }>;

const silentLogger = pino({ level: 'silent' });
const FALLBACK_WA_VERSION: [number, number, number] = [2, 3000, 1025190524];

function extractMessageText(msg: WAMessage): string {
  const raw = msg.message;
  if (!raw) return '';
  const unwrapped =
    raw.ephemeralMessage?.message ??
    raw.viewOnceMessage?.message ??
    raw.viewOnceMessageV2?.message ??
    raw.documentWithCaptionMessage?.message ??
    raw;
  if (!unwrapped) return '';

  const text =
    unwrapped.conversation ||
    unwrapped.extendedTextMessage?.text ||
    unwrapped.imageMessage?.caption ||
    unwrapped.videoMessage?.caption ||
    unwrapped.buttonsResponseMessage?.selectedDisplayText ||
    unwrapped.listResponseMessage?.title ||
    '';
  return typeof text === 'string' ? text.trim().slice(0, 200) : '';
}

function extractPhoneFromJid(jid: string | undefined): string | null {
  if (!jid) return null;
  const match = jid.match(/^(\d{10,15})/);
  return match ? match[1] : null;
}

export class DirectWhatsAppManager {
  private readonly authDir: string;
  private readonly enabled: boolean;
  private readonly onCommand: DirectCommandHandler;
  private readonly deduplicator = createMessageDeduplicator(500);
  private sock: WASocket | null = null;
  private state: DirectWhatsAppStatus['state'];
  private connectedPhone: string | null = null;
  private lastError: string | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private pairingInProgress = false;
  private cachedVersion: [number, number, number] | null = null;
  private socketEpoch = 0;

  constructor(options: {
    authDir: string;
    enabled: boolean;
    onCommand: DirectCommandHandler;
  }) {
    this.authDir = options.authDir;
    this.enabled = options.enabled;
    this.onCommand = options.onCommand;
    this.state = options.enabled ? 'close' : 'disabled';
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getStatus(): DirectWhatsAppStatus {
    return {
      enabled: this.enabled,
      connected: this.state === 'open',
      state: this.state,
      phone: this.connectedPhone,
      lastError: this.lastError,
      mode: 'direct-baileys',
    };
  }

  hasSavedCredentials(): boolean {
    try {
      const credsPath = path.join(this.authDir, 'creds.json');
      if (!fs.existsSync(credsPath)) return false;
      const raw = JSON.parse(fs.readFileSync(credsPath, 'utf-8')) as {
        registered?: boolean;
        me?: { id?: string };
      };
      return Boolean(raw.registered || raw.me?.id);
    } catch {
      return false;
    }
  }

  async autoStartIfPaired(): Promise<void> {
    if (!this.enabled) return;
    if (!this.hasSavedCredentials()) {
      console.log('[WA-Direct] Ready (waiting for 8-digit pairing code via dashboard).');
      return;
    }
    console.log('[WA-Direct] Found saved WhatsApp session, reconnecting automatically...');
    try {
      await this.startSocket();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Ошибка автоподключения WhatsApp';
      console.error('[WA-Direct] Auto-start error:', this.lastError);
    }
  }

  private clearAuthDir(): void {
    try {
      if (fs.existsSync(this.authDir)) {
        fs.rmSync(this.authDir, { recursive: true, force: true });
      }
      fs.mkdirSync(this.authDir, { recursive: true });
    } catch (err) {
      console.error('[WA-Direct] Failed to clear auth dir:', err);
    }
  }

  private teardownSocket(): void {
    this.socketEpoch += 1;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.sock) {
      try {
        this.sock.ev.removeAllListeners('connection.update');
        this.sock.ev.removeAllListeners('creds.update');
        this.sock.ev.removeAllListeners('messages.upsert');
        this.sock.end(undefined);
      } catch {
        // Ignore teardown errors
      }
      this.sock = null;
    }
  }

  private async resolveWaVersion(): Promise<[number, number, number]> {
    if (this.cachedVersion) return this.cachedVersion;
    try {
      const result = await Promise.race([
        fetchLatestBaileysVersion(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
      ]);
      if (result && Array.isArray(result.version) && result.version.length === 3) {
        this.cachedVersion = result.version;
        return result.version;
      }
    } catch {
      // Fallback below
    }
    return FALLBACK_WA_VERSION;
  }

  private async startSocket(onReadyForPairing?: () => void): Promise<WASocket> {
    this.teardownSocket();
    if (!fs.existsSync(this.authDir)) {
      fs.mkdirSync(this.authDir, { recursive: true });
    }

    const epoch = this.socketEpoch;
    const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
    const version = await this.resolveWaVersion();

    this.state = 'connecting';
    this.lastError = null;

    const sock = makeWASocket({
      version,
      auth: state,
      logger: silentLogger,
      browser: Browsers.ubuntu('Chrome'),
      printQRInTerminal: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      markOnlineOnConnect: false,
      generateHighQualityLinkPreview: false,
      connectTimeoutMs: 25_000,
      defaultQueryTimeoutMs: 20_000,
      keepAliveIntervalMs: 25_000,
    });

    this.sock = sock;
    let notifiedReady = false;
    const notifyReady = () => {
      if (!notifiedReady && onReadyForPairing) {
        notifiedReady = true;
        onReadyForPairing();
      }
    };

    let pendingCredsSave: Promise<void> = Promise.resolve();
    sock.ev.on('creds.update', () => {
      pendingCredsSave = pendingCredsSave
        .then(() => saveCreds())
        .catch((err) => {
          console.error('[WA-Direct] Failed to save creds:', err);
        });
    });

    sock.ev.on('connection.update', (update) => {
      if (epoch !== this.socketEpoch) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        notifyReady();
      }

      if (connection === 'open') {
        this.state = 'open';
        this.reconnectAttempt = 0;
        this.pairingInProgress = false;
        this.lastError = null;
        this.connectedPhone = extractPhoneFromJid(sock.user?.id);
        console.log(
          `[WA-Direct] Connected to WhatsApp (${this.connectedPhone || 'unknown'})`
        );
        return;
      }

      if (connection === 'close') {
        const statusCode = (
          lastDisconnect?.error as { output?: { statusCode?: number } } | undefined
        )?.output?.statusCode;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;
        const isRestartRequired = statusCode === DisconnectReason.restartRequired;

        this.state = 'close';
        this.connectedPhone = null;

        if (isLoggedOut) {
          this.pairingInProgress = false;
          this.lastError = 'Сессия WhatsApp завершена. Запросите новый 8-значный код.';
          console.log('[WA-Direct] Logged out (401); clearing saved credentials.');
          this.clearAuthDir();
          return;
        }

        if (isRestartRequired) {
          console.log('[WA-Direct] Restart required (515) after pairing; reconnecting...');
          this.reconnectTimer = setTimeout(() => {
            void pendingCredsSave
              .then(() => this.startSocket())
              .catch(() => {});
          }, 1000);
          return;
        }

        // Only auto-reconnect if we already have registered credentials or active pairing
        if (this.hasSavedCredentials() || this.pairingInProgress) {
          const delayMs = Math.min(3000 * 2 ** this.reconnectAttempt, 20_000);
          this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 4);
          this.lastError = `Переподключение WhatsApp (код ${statusCode ?? 'network'})...`;
          console.log(
            `[WA-Direct] Disconnected (code=${statusCode ?? 'unknown'}), reconnecting in ${delayMs}ms...`
          );
          this.reconnectTimer = setTimeout(() => {
            void this.startSocket().catch(() => {});
          }, delayMs);
        }
      }
    });

    sock.ev.on('messages.upsert', (upsert) => {
      if (epoch !== this.socketEpoch) return;
      if (upsert.type !== 'notify') return;

      for (const msg of upsert.messages) {
        void this.handleIncomingMessage(sock, msg).catch((err) => {
          console.error('[WA-Direct] Incoming message error:', err);
        });
      }
    });

    return sock;
  }

  private async handleIncomingMessage(sock: WASocket, msg: WAMessage): Promise<void> {
    const chatId = msg.key.remoteJid || '';
    if (!chatId || chatId === 'status@broadcast') return;

    const text = extractMessageText(msg);
    if (!text) return;

    const fromMe = Boolean(msg.key.fromMe);
    const isGroup = chatId.endsWith('@g.us');
    if (!shouldHandleWhatsAppMessage(text, fromMe, isGroup)) {
      return;
    }

    const messageId = msg.key.id || '';
    if (messageId && !this.deduplicator.markIfNew(`direct:${messageId}`)) {
      return;
    }

    const senderName =
      msg.pushName?.trim() ||
      extractPhoneFromJid(msg.key.participant || chatId) ||
      'WhatsApp';

    const startedAt = Date.now();
    const result = await this.onCommand({
      chatId,
      messageId,
      senderName,
      text,
      fromMe,
      isGroup,
    });
    const genMs = Date.now() - startedAt;

    const sendStartedAt = Date.now();
    await sock.sendMessage(chatId, { text: result.reply });
    const sendMs = Date.now() - sendStartedAt;
    console.log(
      `[WA-Direct] cmd="${text.slice(0, 40)}" gen=${genMs}ms send=${sendMs}ms`
    );
  }

  async requestPairingCode(
    phoneDigits: string
  ): Promise<{ connected: boolean; pairingCode: string | null }> {
    if (!this.enabled) {
      throw new Error('Прямой режим WhatsApp отключён на сервере.');
    }

    // If already connected to the same phone number, no need to re-pair
    if (this.state === 'open' && this.connectedPhone === phoneDigits) {
      return { connected: true, pairingCode: null };
    }

    // Clean reset so pairing works reliably even when switching phone numbers
    this.pairingInProgress = true;
    this.connectedPhone = null;
    this.teardownSocket();
    this.clearAuthDir();

    let readyResolve: (() => void) | null = null;
    const readyPromise = new Promise<void>((resolve) => {
      readyResolve = resolve;
    });

    const sock = await this.startSocket(() => {
      if (readyResolve) readyResolve();
    });

    // Wait for WA handshake QR trigger (or short fallback delay) before requesting pairing code
    await Promise.race([
      readyPromise,
      new Promise<void>((resolve) => setTimeout(resolve, 3000)),
    ]);

    if (this.state === 'open') {
      return { connected: true, pairingCode: null };
    }

    try {
      const rawCode = await sock.requestPairingCode(phoneDigits);
      const formatted = formatPairingCode(rawCode);
      console.log(`[WA-Direct] Generated pairing code for ${phoneDigits}`);
      return { connected: false, pairingCode: formatted };
    } catch (err) {
      this.pairingInProgress = false;
      const msg =
        err instanceof Error
          ? err.message
          : 'Не удалось получить 8-значный код от WhatsApp.';
      this.lastError = msg;
      throw new Error(msg);
    }
  }

  async disconnect(): Promise<void> {
    this.pairingInProgress = false;
    try {
      if (this.sock && this.state === 'open') {
        await this.sock.logout();
      }
    } catch {
      // Ignore logout error
    }
    this.teardownSocket();
    this.clearAuthDir();
    this.state = this.enabled ? 'close' : 'disabled';
    this.connectedPhone = null;
  }
}
