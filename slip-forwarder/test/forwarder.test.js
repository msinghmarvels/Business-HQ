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
  assert.equal(validateConfig({ whatsapp: { enabled: true }, recipients: [{ name: 'A', channel: 'whatsapp', to: '91' }] }).length, 0);
  const early = validateConfig({ telegram: { enabled: true, botToken: '123456:abcdefghijklmnopqrstuvwxyz' } });
  assert.equal(early.length, 0);
  assert.equal(early.setup.length, 2);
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
  assert.equal(extractSlipMedia({ conversation: 'hi' }).kind, 'text');
  assert.equal(extractSlipMedia({ stickerMessage: {} }), null);
});

const tgOnly = (extra = {}) => ({ recipients: [{ name: 'Khata', channel: 'telegram', to: -100 }], captionTemplate: 'From: {payer}\nTo: {payee}\nAmount: {amount}\n{caption}', ...extra });

test('From is the group the slip came from, To is the recipient', async () => {
  const tg = recorder();
  const extract = async () => ({ is_payment_slip: true, payer: 'Printed Payer', payee: 'Printed Payee', amount: '₹12,500', date: '', reference: '' });
  const f = new Forwarder({ config: tgOnly(), channels: { telegram: tg }, store: new Store(), extract, logger: quiet });
  await f.receive({ ...slip(), caption: '', fromName: 'Sharma Traders' });
  assert.equal(tg.calls[0].caption, 'From: Sharma Traders\nTo: Khata\nAmount: ₹12,500');
});

test('if the slip cannot be read it is still forwarded, and you are told', async () => {
  const tg = recorder(), notes = [];
  const f = new Forwarder({ config: tgOnly(), channels: { telegram: tg }, store: new Store(), extract: async () => { throw new Error('no key'); }, approver: { notify: async (t) => notes.push(t) }, logger: quiet });
  await f.receive(slip());
  assert.match(tg.calls[0].caption, /Amount: not read/);
  assert.match(notes[0], /Couldn't read the names/);
});

test('pictures that are not slips are dropped unless captioned "slip"', async () => {
  const tg = recorder();
  const extract = async () => ({ is_payment_slip: false, payer: '', payee: '', amount: '', date: '', reference: '' });
  const f = new Forwarder({ config: tgOnly(), channels: { telegram: tg }, store: new Store(), extract, logger: quiet });
  assert.equal((await f.receive({ ...slip('a'), caption: 'cat photo' })).status, 'not-a-slip');
  assert.equal((await f.receive({ ...slip('b'), caption: 'slip for rent' })).status, 'sent');
  assert.equal(tg.calls.length, 1);
});

test('extractor sends the image to Claude and parses the answer', async () => {
  const { createExtractor } = await import('../src/extract.js');
  let req;
  const client = { beta: { messages: { create: async (r) => { req = r; return { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"is_payment_slip":true,"payer":"A","payee":"B","amount":"1","date":"","reference":""}' }] }; } } } };
  const out = await createExtractor({ client })({ data: Buffer.from('x'), mimetype: 'image/jpeg', caption: '' });
  assert.equal(out.payee, 'B');
  assert.equal(req.model, 'claude-opus-5-5');
  assert.equal(req.messages[0].content[0].type, 'image');
  const pdf = await createExtractor({ client })({ data: Buffer.from('x'), mimetype: 'application/pdf' });
  assert.equal(req.messages[0].content[0].type, 'document');
  assert.ok(pdf);
});

test('WhatsApp watchAllGroups: every group counts except the ones we send to', () => {
  const c = { ...ctx, watchAllGroups: true, excludeGroups: new Set(['khata@g.us']) };
  assert.match(matchSource({ remoteJid: 'any@g.us' }, c), /WhatsApp group/);
  assert.equal(matchSource({ remoteJid: 'khata@g.us' }, c), null);
  assert.equal(matchSource({ remoteJid: '918888888888@s.whatsapp.net' }, c), null);
});

test('rules: a USDT slip in "PP & KP" is From Gurmeet ji To Prince; other slips keep the defaults', async () => {
  const tg = recorder();
  const rules = [{ group: 'PP & KP', currency: 'USDT', from: 'Gurmeet ji', to: 'Prince' }];
  let cur = 'USDT';
  const extract = async () => ({ is_payment_slip: true, payer: '', payee: '', amount: `500 ${cur}`, currency: cur, date: '', reference: '' });
  const f = new Forwarder({ config: tgOnly({ rules, captionTemplate: 'From: {payer}\nTo: {payee}' }), channels: { telegram: tg }, store: new Store(), extract, logger: quiet });
  await f.receive({ ...slip('1'), caption: '', fromName: 'pp & kp' });
  assert.equal(tg.calls[0].caption, 'From: Gurmeet ji\nTo: Prince');
  cur = 'INR';
  await f.receive({ ...slip('2'), caption: '', fromName: 'PP & KP' });
  await f.receive({ ...slip('3'), caption: 'usdt', fromName: 'Other group' });
  assert.equal(tg.calls[1].caption, 'From: PP & KP\nTo: Khata');
  assert.equal(tg.calls[2].caption, 'From: Other group\nTo: Khata');
});

test('rules: without slip reading, a "usdt" caption still triggers the rule', async () => {
  const { findRule } = await import('../src/forwarder.js');
  const rules = [{ group: 'PP & KP', currency: 'USDT', from: 'Gurmeet ji', to: 'Prince' }];
  assert.ok(findRule(rules, { fromName: 'PP & KP', caption: 'USDT 500' }));
  assert.equal(findRule(rules, { fromName: 'PP & KP', caption: 'rent' }), undefined);
});

const ppRules = [
  { group: 'PP & KP', currency: 'USDT', from: 'Gurmeet ji', to: 'Prince' },
  { group: 'PP & KP', currency: 'USD', from: 'Prince', to: '{slip_payee}', approval: true },
];
const textSlip = (t) => ({ data: Buffer.from(t), mimetype: 'text/plain', fileName: 'm.txt', caption: '', source: 'g', fromName: 'PP & KP' });

test('USD message in PP & KP: From Prince To the receiver named in it, after you tap Send', async () => {
  const tg = recorder();
  let askedId, askedText;
  const approver = { ask: async (s, id, text) => { askedId = id; askedText = text; }, notify: async () => {} };
  const extract = async () => ({ is_payment_slip: true, payer: '', payee: 'Spirit Age Technology', amount: '100000 USD', currency: 'USD', date: '', reference: '' });
  const f = new Forwarder({ config: tgOnly({ rules: ppRules, captionTemplate: 'From: {payer}\nTo: {payee}\nAmount: {amount}' }), channels: { telegram: tg }, store: new Store(), approver, extract, logger: quiet });
  const r = await f.receive(textSlip('100000 USD sent to Spirit Age Technology'));
  assert.equal(r.status, 'awaiting-approval');
  assert.match(askedText, /From: Prince\nTo: Spirit Age Technology/);
  assert.equal(tg.calls.length, 0);
  await f.decide(askedId, true);
  assert.equal(tg.calls[0].caption, 'From: Prince\nTo: Spirit Age Technology\nAmount: 100000 USD\n\n📝 Message:\n100000 USD sent to Spirit Age Technology');
});

test('USDT slips still go Gurmeet ji -> Prince without approval', async () => {
  const tg = recorder();
  const extract = async () => ({ is_payment_slip: true, payer: '', payee: 'X', amount: '500 USDT', currency: 'USDT', date: '', reference: '' });
  const f = new Forwarder({ config: tgOnly({ rules: ppRules, captionTemplate: 'From: {payer}\nTo: {payee}' }), channels: { telegram: tg }, store: new Store(), approver: { ask: async () => assert.fail('should not ask') }, extract, logger: quiet });
  await f.receive({ ...slip(), fromName: 'PP & KP', caption: '' });
  assert.equal(tg.calls[0].caption, 'From: Gurmeet ji\nTo: Prince');
});

test('ordinary chat messages are ignored, and never sent to Claude if they mention no money', async () => {
  const tg = recorder();
  let calls = 0;
  const extract = async () => { calls++; return { is_payment_slip: false, payer: '', payee: '', amount: '', currency: '', date: '', reference: '' }; };
  const f = new Forwarder({ config: tgOnly({ rules: ppRules }), channels: { telegram: tg }, store: new Store(), extract, logger: quiet });
  assert.equal((await f.receive(textSlip('good morning'))).status, 'ignored');
  assert.equal((await f.receive(textSlip('will make the payment of 500 tomorrow'))).status, 'not-a-slip');
  assert.equal(calls, 1);
  const noClaude = new Forwarder({ config: tgOnly(), channels: { telegram: tg }, store: new Store(), logger: quiet });
  assert.equal((await noClaude.receive(textSlip('100 USD sent'))).status, 'ignored');
  assert.equal(tg.calls.length, 0);
});
