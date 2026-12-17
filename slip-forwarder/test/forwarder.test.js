import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Forwarder, formatCaption } from '../src/forwarder.js';
import { Store } from '../src/store.js';
import { validateConfig } from '../src/config.js';
import { matchSource, extractSlipMedia } from '../src/whatsapp.js';

const quiet = { info() {}, warn() {}, error() {} };
const slip = (text = 'abc') => ({ data: Buffer.from(text), mimetype: 'image/jpeg', fileName: 's.jpg', caption: 'Rent Dec', source: 'test' });
const baseConfig = (extra = {}) => ({
  recipients: [
    { name: 'A', channel: 'whatsapp', to: '911' },
    { name: 'B', channel: 'whatsapp', to: 'group:Partners' },
    { name: 'C', channel: 'telegram', to: 5 },
  ],
  captionTemplate: '{caption}',
  whatsappDelaySeconds: [0, 0],
  ...extra,
});
const recorder = (fail) => {
  const calls = [];
  return { calls, send: async (to, s, caption) => { if (fail?.(to)) throw new Error('boom'); calls.push({ to, caption }); } };
};

test('sends a slip to every recipient on the right channel', async () => {
  const wa = recorder(), tg = recorder();
  const f = new Forwarder({ config: baseConfig(), channels: { whatsapp: wa, telegram: tg }, store: new Store(), logger: quiet, sleep: async () => {} });
  const r = await f.receive(slip());
  assert.equal(r.status, 'sent');
  assert.deepEqual(wa.calls.map((c) => c.to), ['911', 'group:Partners']);
  assert.deepEqual(tg.calls, [{ to: 5, caption: 'Rent Dec' }]);
});

test('skips the same file the second time', async () => {
  const wa = recorder(), tg = recorder();
  const f = new Forwarder({ config: baseConfig(), channels: { whatsapp: wa, telegram: tg }, store: new Store(), logger: quiet, sleep: async () => {} });
  await f.receive(slip());
  assert.equal((await f.receive(slip())).status, 'duplicate');
  assert.equal(wa.calls.length, 2);
});

test('one failed recipient does not stop the others', async () => {
  const wa = recorder((to) => to === '911'), tg = recorder();
  const notes = [];
  const f = new Forwarder({ config: baseConfig(), channels: { whatsapp: wa, telegram: tg }, store: new Store(), approver: { notify: async (t) => notes.push(t) }, logger: quiet, sleep: async () => {} });
  const r = await f.receive(slip());
  assert.equal(r.status, 'partial');
  assert.equal(tg.calls.length, 1);
  assert.match(notes[0], /2\/3/);
  assert.match(notes[0], /❌ A: boom/);
});

test('approval mode waits for the owner to tap Send', async () => {
  const wa = recorder(), tg = recorder();
  let askedId;
  const approver = { ask: async (s, id) => { askedId = id; }, notify: async () => {} };
  const f = new Forwarder({ config: baseConfig({ approval: 'telegram' }), channels: { whatsapp: wa, telegram: tg }, store: new Store(), approver, logger: quiet, sleep: async () => {} });
  assert.equal((await f.receive(slip())).status, 'awaiting-approval');
  assert.equal(wa.calls.length, 0);
  assert.equal((await f.decide(askedId, true)).status, 'sent');
  assert.equal(wa.calls.length, 2);
  assert.equal((await f.decide(askedId, true)).status, 'unknown');
});

test('approval Skip sends nothing', async () => {
  const wa = recorder();
  let askedId;
  const f = new Forwarder({ config: baseConfig({ approval: 'telegram', recipients: [{ name: 'A', channel: 'whatsapp', to: '1' }] }), channels: { whatsapp: wa }, store: new Store(), approver: { ask: async (s, id) => { askedId = id; } }, logger: quiet });
  await f.receive(slip());
  assert.equal((await f.decide(askedId, false)).status, 'skipped');
  assert.equal(wa.calls.length, 0);
});

test('caption template fills in fields', () => {
  const out = formatCaption('Slip {date} from {source}\n{caption}', slip(), { timezone: 'UTC', now: new Date('2026-12-17T10:00:00Z') });
  assert.equal(out, 'Slip 17 Dec 2026, 10:00 from test\nRent Dec');
});

test('config validation catches common mistakes', () => {
  assert.deepEqual(validateConfig({ whatsapp: { enabled: true }, recipients: [{ name: 'A', channel: 'whatsapp', to: '91' }] }), []);
  const p = validateConfig({ whatsapp: { enabled: true }, recipients: [{ name: 'B', channel: 'telegram', to: '@bob' }] });
  assert.ok(p.some((x) => /telegram is not enabled/.test(x)));
  assert.ok(p.some((x) => /numeric chat ID/.test(x)));
});

const ctx = { selfIds: ['919000000000', '12345'], watchSelfChat: true, watchNumbers: ['919811111111'], watchGroups: new Map([['999@g.us', 'Office Payments']]) };

test('WhatsApp: picks slips from watched people, groups and your self chat only', () => {
  assert.match(matchSource({ remoteJid: '919811111111@s.whatsapp.net' }, ctx), /\+919811111111/);
  assert.match(matchSource({ remoteJid: '777@lid', remoteJidAlt: '919811111111@s.whatsapp.net' }, ctx), /\+919811111111/);
  assert.match(matchSource({ remoteJid: '999@g.us', participant: 'x@lid' }, ctx), /Office Payments/);
  assert.match(matchSource({ remoteJid: '12345@lid', fromMe: true }, ctx), /Message yourself/);
  assert.equal(matchSource({ remoteJid: '919811111111@s.whatsapp.net', fromMe: true }, ctx), null);
  assert.equal(matchSource({ remoteJid: '918888888888@s.whatsapp.net' }, ctx), null);
  assert.equal(matchSource({ remoteJid: '111@g.us' }, ctx), null);
  assert.equal(matchSource({ remoteJid: '919000000000@s.whatsapp.net', fromMe: true }, { ...ctx, watchSelfChat: false }), null);
});

test('WhatsApp: recognises images and PDFs, ignores other files', () => {
  assert.equal(extractSlipMedia({ imageMessage: { mimetype: 'image/jpeg', caption: 'x' } }).kind, 'image');
  assert.equal(extractSlipMedia({ ephemeralMessage: { message: { imageMessage: { mimetype: 'image/jpeg' } } } }).kind, 'image');
  assert.equal(extractSlipMedia({ documentMessage: { mimetype: 'application/pdf', fileName: 'a.pdf' } }).fileName, 'a.pdf');
  assert.equal(extractSlipMedia({ documentWithCaptionMessage: { message: { documentMessage: { mimetype: 'application/pdf', caption: 'c' } } } }).caption, 'c');
  assert.equal(extractSlipMedia({ documentMessage: { mimetype: 'application/zip' } }), null);
  assert.equal(extractSlipMedia({ conversation: 'hi' }), null);
});
