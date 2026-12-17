import { createHash, randomUUID } from 'node:crypto';

/**
 * A slip is any image or PDF that arrives from a watched source.
 * @typedef {object} Slip
 * @property {Buffer} data      file bytes
 * @property {string} mimetype  e.g. image/jpeg, application/pdf
 * @property {string} fileName
 * @property {string} caption   caption the sender wrote, if any
 * @property {string} source    human readable description of where it came from
 */

/**
 * A channel knows how to deliver a slip to one address.
 * @typedef {object} Channel
 * @property {(to: string|number, slip: Slip, caption: string) => Promise<void>} send
 */

export function formatCaption(template, slip, { timezone, now = new Date(), recipient = '' } = {}) {
  const date = now.toLocaleString('en-GB', {
    timeZone: timezone || undefined,
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
  const d = slip.details || {};
  const unknown = slip.details ? 'not on slip' : 'not read';
  const fields = {
    date,
    caption: slip.caption || '',
    source: slip.source || '',
    // From = the group the slip was posted in; To = the group/person it is being sent to.
    slip_payer: d.payer || unknown,
    slip_payee: d.payee || unknown,
    amount: d.amount || unknown,
    slip_date: d.date || unknown,
    reference: d.reference || unknown,
  };
  const fill = (t) => String(t).replace(/\{(\w+)\}/g, (m, k) => (k in fields ? fields[k] : m));
  fields.payer = slip.rule?.from ? fill(slip.rule.from) : slip.fromName || slip.source || '';
  fields.payee = slip.rule?.to ? fill(slip.rule.to) : recipient;
  return (template || '{caption}')
    .replace(/\{(\w+)\}/g, (m, k) => (k in fields ? fields[k] : m))
    .concat(isText(slip) ? `\n\n📝 Message:\n${slip.data.toString('utf8')}` : '')
    .split('\n')
    .filter((line, i, all) => line.trim() || (i > 0 && all[i - 1].trim())) // drop empty lines left by blank fields
    .join('\n')
    .trim();
}

/**
 * Finds the first rule in config.rules that fits this slip. A rule can name a group and/or a
 * currency, e.g. { "group": "PP & KP", "currency": "USDT", "from": "Gurmeet ji", "to": "Prince" }.
 * The currency comes from reading the slip; the sender's caption (e.g. "usdt") also counts.
 */
export function findRule(rules = [], slip) {
  const norm = (x) => String(x || '').trim().toLowerCase();
  return rules.find((r) => {
    if (r.group && norm(r.group) !== norm(slip.fromName)) return false;
    if (r.currency) {
      const cur = norm(r.currency);
      const word = new RegExp(`\\b${cur.replace(/[^a-z0-9]/g, '')}\\b`, 'i');
      const onSlip = norm(slip.details?.currency) === cur || word.test(slip.details?.amount || '');
      const inCaption = word.test(slip.caption || '');
      if (!onSlip && !inCaption) return false;
    }
    return true;
  });
}

export const isText = (slip) => slip.mimetype === 'text/plain';

// Cheap check before asking Claude about a chat message: does it mention money at all?
export function looksLikePaymentText(text = '') {
  return /\d/.test(text) && /(usd|usdt|us\$|\$|₹|inr|rs\.?\s|aed|eur|gbp|sent|paid|transfer|remit|wire|swift|utr|payment|credited|debited)/i.test(text);
}

export function hashSlip(slip) {
  return createHash('sha256').update(slip.data).digest('hex');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Forwarder {
  /**
   * @param {object} opts
   * @param {object} opts.config     parsed config.json
   * @param {Record<string, Channel>} opts.channels  e.g. { whatsapp, telegram }
   * @param {import('./store.js').Store} opts.store
   * @param {object} [opts.approver] has ask(slip, id, summary) and notify(text); used when approval = "telegram"
   * @param {(slip: Slip) => Promise<object>} [opts.extract]  reads payer/payee/amount from the slip
   * @param {object} [opts.logger]
   * @param {(ms:number)=>Promise<void>} [opts.sleep]
   */
  constructor({ config, channels, store, approver, extract, logger = console, sleep: sleepFn = sleep }) {
    this.extract = extract;
    this.config = config;
    this.channels = channels;
    this.store = store;
    this.approver = approver;
    this.log = logger;
    this.sleep = sleepFn;
    this.pending = new Map(); // approval id -> slip
  }

  recipientSummary() {
    return this.config.recipients.map((r) => `${r.name} (${r.channel})`).join(', ');
  }

  /** Entry point for every channel when a slip comes in. */
  async receive(slip) {
    // Text messages need Claude to tell whether they are about a payment; without it they are ignored.
    if (isText(slip) && (!this.extract || !looksLikePaymentText(slip.data.toString('utf8')))) return { status: 'ignored' };
    const hash = hashSlip(slip);
    if (this.config.skipDuplicates !== false && this.store.has(hash)) {
      const prev = this.store.get(hash);
      this.log.info(`Duplicate slip from ${slip.source}, already sent on ${prev.sentAt}. Skipping.`);
      await this.approver?.notify?.(`⚠️ Skipped a duplicate slip from ${slip.source}. The same file was already sent on ${prev.sentAt}.`);
      return { status: 'duplicate' };
    }

    if (this.extract) {
      try {
        slip.details = await this.extract(slip);
        // Pictures that aren't payment slips are dropped, unless the sender captioned them "slip".
        if (slip.details.is_payment_slip === false && isText(slip)) return { status: 'not-a-slip' };
        if (slip.details.is_payment_slip === false && !/\bslip\b/i.test(slip.caption || '')) {
          this.log.info(`Ignored a picture from ${slip.source}: it doesn't look like a payment slip.`);
          await this.approver?.notify?.(`ℹ️ Ignored a picture from ${slip.source}: it doesn't look like a payment slip. Send it again with the caption "slip" to force it.`);
          return { status: 'not-a-slip' };
        }
      } catch (err) {
        if (isText(slip)) {
          this.log.warn(`Could not check a message from ${slip.source}: ${err.message}`);
          // Tell the owner, but at most every 10 minutes so a broken key doesn't flood them.
          if (!this.lastTextWarn || Date.now() - this.lastTextWarn > 10 * 60 * 1000) {
            this.lastTextWarn = Date.now();
            await this.approver?.notify?.(`⚠️ Couldn't check a message from ${slip.source} with Claude: ${err.message}`);
          }
          return { status: 'failed' };
        }
        this.log.warn(`Could not read names from the slip: ${err.message}`);
        await this.approver?.notify?.(`⚠️ Couldn't read the names on a slip from ${slip.source} (${err.message}). Forwarding it anyway.`);
      }
    }

    slip.rule = findRule(this.config.rules, slip);

    if ((this.config.approval === 'telegram' || slip.rule?.approval) && this.approver?.ask) {
      const id = randomUUID().slice(0, 8);
      this.pending.set(id, { slip, hash });
      const preview = formatCaption(this.config.captionTemplate, slip, { timezone: this.config.timezone, recipient: this.config.recipients.map((r) => r.name).join(', ') });
      await this.approver.ask(slip, id, `New slip from ${slip.source}.\n\n${preview}\n\nSend to: ${this.recipientSummary()}?`);
      return { status: 'awaiting-approval', id };
    }

    return this.deliver(slip, hash);
  }

  /** Called by the approver when the owner taps Send or Skip. */
  async decide(id, approved) {
    const item = this.pending.get(id);
    if (!item) return { status: 'unknown' };
    this.pending.delete(id);
    if (!approved) return { status: 'skipped' };
    return this.deliver(item.slip, item.hash);
  }

  async deliver(slip, hash = hashSlip(slip)) {
    const [minDelay, maxDelay] = this.config.whatsappDelaySeconds || [2, 5];
    const results = [];
    let firstWhatsApp = true;

    for (const r of this.config.recipients) {
      const channel = this.channels[r.channel];
      if (!channel) {
        results.push({ name: r.name, ok: false, error: `${r.channel} is not enabled` });
        continue;
      }
      if (r.channel === 'whatsapp') {
        // Space WhatsApp sends out so the account does not look like a bulk sender.
        if (!firstWhatsApp) await this.sleep((minDelay + Math.random() * (maxDelay - minDelay)) * 1000);
        firstWhatsApp = false;
      }
      try {
        const caption = formatCaption(this.config.captionTemplate, slip, { timezone: this.config.timezone, recipient: r.name });
        await channel.send(r.to, slip, caption);
        results.push({ name: r.name, ok: true });
      } catch (err) {
        this.log.error(`Failed to send to ${r.name}: ${err.message}`);
        results.push({ name: r.name, ok: false, error: err.message });
      }
    }

    const sent = results.filter((x) => x.ok).map((x) => x.name);
    const failed = results.filter((x) => !x.ok);
    if (sent.length) {
      this.store.add(hash, { source: slip.source, fileName: slip.fileName, details: slip.details, sentTo: sent });
    }

    const lines = [`✅ Slip from ${slip.source} sent to ${sent.length}/${results.length}: ${sent.join(', ') || 'nobody'}`];
    for (const f of failed) lines.push(`❌ ${f.name}: ${f.error}`);
    this.log.info(lines.join('\n'));
    await this.approver?.notify?.(lines.join('\n'));

    return { status: failed.length ? (sent.length ? 'partial' : 'failed') : 'sent', results };
  }
}
