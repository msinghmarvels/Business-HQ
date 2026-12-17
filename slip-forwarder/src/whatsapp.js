import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  normalizeMessageContent,
  useMultiFileAuthState,
} from 'baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';

const digits = (s) => String(s).replace(/\D/g, '');
const userPart = (jid = '') => jidNormalizedUser(jid).split('@')[0];

/** Pulls the image or PDF out of a WhatsApp message, if it has one. */
export function extractSlipMedia(message) {
  const content = normalizeMessageContent(message);
  if (!content) return null;
  if (content.imageMessage) {
    return { kind: 'image', mimetype: content.imageMessage.mimetype || 'image/jpeg', caption: content.imageMessage.caption || '' };
  }
  const text = content.conversation || content.extendedTextMessage?.text;
  if (text) return { kind: 'text', mimetype: 'text/plain', caption: '', text };
  const doc = content.documentMessage || content.documentWithCaptionMessage?.message?.documentMessage;
  if (doc) {
    const m = doc.mimetype || '';
    if (m === 'application/pdf' || m.startsWith('image/')) {
      return { kind: 'document', mimetype: m, caption: doc.caption || '', fileName: doc.fileName };
    }
  }
  return null;
}

/**
 * Decides whether a message comes from a chat we watch.
 * @param {object} key         Baileys message key
 * @param {object} ctx
 * @param {string[]} ctx.selfIds       your own WhatsApp ids (phone JID and LID), user part only
 * @param {boolean} ctx.watchSelfChat
 * @param {string[]} ctx.watchNumbers  phone numbers (digits only)
 * @param {Map<string,string>} ctx.watchGroups  group JID -> label
 * @returns {string|null} a label describing the source, or null to ignore
 */
export function matchSource(key, { selfIds, watchSelfChat, watchNumbers, watchGroups, watchAllGroups = false, excludeGroups = new Set() }) {
  const chat = key.remoteJid || '';
  const chatIds = [chat, key.remoteJidAlt].filter(Boolean).map(userPart);

  if (key.fromMe) {
    // Your own messages count only in "Message yourself", where you drop slips for forwarding.
    if (watchSelfChat && chatIds.some((id) => selfIds.includes(id))) return 'WhatsApp (your "Message yourself" chat)';
    return null;
  }
  if (chat.endsWith('@g.us')) {
    if (excludeGroups.has(chat)) return null;
    if (watchGroups.has(chat)) return `WhatsApp group "${watchGroups.get(chat)}"`;
    return watchAllGroups ? `WhatsApp group "${watchGroups.get(chat) || chat}"` : null;
  }
  const hit = chatIds.find((id) => watchNumbers.includes(id));
  return hit ? `WhatsApp +${hit}` : null;
}

export function createWhatsApp({ config, logger = console, authDir = 'data/whatsapp-auth' }) {
  const wa = config.whatsapp;
  const silent = pino({ level: 'silent' });
  const watchEntries = wa.watchChats || [];
  const watchNumbers = watchEntries.filter((w) => !String(w).includes('@') && !String(w).startsWith('group:')).map(digits);
  const ourSentIds = new Set();
  let sock;
  let open = false;
  let forwarder;
  let groupCache = { at: 0, list: [] };

  async function groups() {
    if (Date.now() - groupCache.at > 10 * 60 * 1000) {
      const all = await sock.groupFetchAllParticipating();
      groupCache = { at: Date.now(), list: Object.values(all).map((g) => ({ id: g.id, subject: g.subject })) };
    }
    return groupCache.list;
  }

  async function watchedGroups() {
    const map = new Map();
    const list = await groups();
    for (const w of watchEntries) {
      const s = String(w);
      if (s.endsWith('@g.us')) map.set(s, list.find((g) => g.id === s)?.subject || s);
      else if (s.startsWith('group:')) {
        const name = s.slice(6).trim().toLowerCase();
        const g = list.find((x) => x.subject?.trim().toLowerCase() === name);
        if (g) map.set(g.id, g.subject);
        else logger.warn(`WhatsApp: no group named "${s.slice(6)}" found to watch.`);
      }
    }
    return map;
  }

  async function resolveJid(to) {
    const s = String(to);
    if (s.includes('@')) return s;
    if (s.startsWith('group:')) {
      const name = s.slice(6).trim().toLowerCase();
      const g = (await groups()).find((x) => x.subject?.trim().toLowerCase() === name);
      if (!g) throw new Error(`no WhatsApp group named "${s.slice(6)}" (is your number in it?)`);
      return g.id;
    }
    const [res] = (await sock.onWhatsApp(digits(s))) || [];
    if (!res?.exists) throw new Error(`+${digits(s)} is not on WhatsApp`);
    return res.jid;
  }

  async function send(to, slip, caption) {
    if (!open) throw new Error('WhatsApp is not connected right now');
    const jid = await resolveJid(to);
    const content = slip.mimetype === 'text/plain'
      ? { text: caption }
      : slip.mimetype.startsWith('image/')
      ? { image: slip.data, caption, mimetype: slip.mimetype }
      : { document: slip.data, mimetype: slip.mimetype, fileName: slip.fileName, caption };
    const sent = await sock.sendMessage(jid, content);
    if (sent?.key?.id) ourSentIds.add(sent.key.id);
  }

  let watchGroupsMap = new Map();
  let excludeGroups = new Set();

  async function onMessages({ messages, type }) {
    for (const msg of messages) {
      try {
        if (!msg.message || ourSentIds.has(msg.key.id)) continue;
        // Ignore old history that WhatsApp replays after (re)connecting.
        const ts = Number(msg.messageTimestamp || 0) * 1000;
        if (type !== 'notify' && Date.now() - ts > 2 * 60 * 1000) continue;

        const media = extractSlipMedia(msg.message);
        if (!media) continue;

        const selfIds = [sock.user?.id, sock.user?.lid].filter(Boolean).map(userPart);
        const source = matchSource(msg.key, { selfIds, watchSelfChat: wa.watchSelfChat !== false, watchNumbers, watchGroups: watchGroupsMap, watchAllGroups: Boolean(wa.watchAllGroups), excludeGroups });
        if (!source) continue;

        const data = media.kind === 'text'
          ? Buffer.from(media.text, 'utf8')
          : await downloadMediaMessage(msg, 'buffer', {}, { logger: silent, reuploadRequest: sock.updateMediaMessage });
        const ext = media.kind === 'text' ? 'txt' : media.mimetype === 'application/pdf' ? 'pdf' : media.mimetype.split('/')[1] || 'jpg';
        await forwarder.receive({
          data,
          mimetype: media.mimetype,
          fileName: media.fileName || `slip-${msg.key.id}.${ext}`,
          caption: media.caption,
          source: msg.pushName && !msg.key.fromMe ? `${source} (${msg.pushName})` : source,
          fromName: msg.key.remoteJid?.endsWith('@g.us')
            ? watchGroupsMap.get(msg.key.remoteJid) || msg.key.remoteJid
            : msg.key.fromMe ? 'You' : msg.pushName || source,
        });
      } catch (err) {
        logger.error(`WhatsApp slip failed: ${err.message}`);
      }
    }
  }

  async function connect() {
    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
    sock = makeWASocket({
      version,
      auth: state,
      logger: silent,
      browser: ['Slip Forwarder', 'Desktop', '1.0'],
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });
    let pairingRequested = false;

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('messages.upsert', onMessages);
    sock.ev.on('groups.update', () => { groupCache.at = 0; });

    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
      if (qr) {
        if (wa.pairWithPhoneNumber && !pairingRequested) {
          pairingRequested = true;
          const code = await sock.requestPairingCode(digits(wa.pairWithPhoneNumber));
          logger.info(`\nWhatsApp pairing code: ${code}\nOn your phone: WhatsApp > Linked devices > Link a device > Link with phone number instead.\n`);
        } else if (!wa.pairWithPhoneNumber) {
          logger.info('\nScan this QR code in WhatsApp > Linked devices > Link a device:\n');
          qrcode.generate(qr, { small: true });
        }
      }
      if (connection === 'open') {
        open = true;
        logger.info(`WhatsApp connected as +${userPart(sock.user?.id)}.`);
        try {
          watchGroupsMap = await watchedGroups();
          const list = await groups();
          if (wa.watchAllGroups) for (const g of list) if (!watchGroupsMap.has(g.id)) watchGroupsMap.set(g.id, g.subject);
          excludeGroups = new Set();
          for (const r of config.recipients.filter((x) => x.channel === 'whatsapp' && (String(x.to).startsWith('group:') || String(x.to).endsWith('@g.us')))) {
            try { const jid = await resolveJid(r.to); if (jid.endsWith('@g.us')) excludeGroups.add(jid); } catch {}
          }
          if (list.length) logger.info('Your WhatsApp groups (use "group:<name>" in config.json):\n' + list.map((g) => `  - ${g.subject}`).join('\n'));
        } catch (e) {
          logger.warn(`Could not load WhatsApp groups: ${e.message}`);
        }
      }
      if (connection === 'close') {
        open = false;
        const code = lastDisconnect?.error?.output?.statusCode;
        if (code === DisconnectReason.loggedOut) {
          logger.error(`WhatsApp logged out. Delete the "${authDir}" folder and start again to link your phone.`);
        } else {
          logger.warn('WhatsApp connection closed, reconnecting in 5 seconds…');
          setTimeout(() => connect().catch((e) => logger.error(e.message)), 5000);
        }
      }
    });
  }

  return {
    channel: { send },
    async start(fwd) {
      forwarder = fwd;
      await connect();
    },
    stop: () => sock?.end(undefined),
  };
}
