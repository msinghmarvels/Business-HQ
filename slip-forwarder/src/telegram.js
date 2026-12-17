import { Bot, InputFile, InlineKeyboard } from 'grammy';

const isSlipMime = (m = '') => m.startsWith('image/') || m === 'application/pdf';

/**
 * Starts the Telegram bot.
 * - The owner sends or forwards a slip to the bot, and it is forwarded to everyone.
 * - Slips posted in chats listed in telegram.watchChats are picked up too.
 * - Anyone can send /id to the bot to learn their chat ID (needed for the recipients list).
 * - When approval is "telegram", the bot asks the owner to tap Send or Skip first.
 */
export function createTelegram({ config, logger = console }) {
  const tg = config.telegram;
  const bot = new Bot(tg.botToken);
  const owners = new Set((tg.ownerIds || []).map(Number));
  const watched = new Set((tg.watchChats || []).map(Number));
  let forwarder;

  async function download(fileId) {
    const file = await bot.api.getFile(fileId);
    const res = await fetch(`https://api.telegram.org/file/bot${tg.botToken}/${file.file_path}`);
    if (!res.ok) throw new Error(`Telegram download failed: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  async function sendSlip(chatId, slip, caption, extra = {}) {
    const file = new InputFile(slip.data, slip.fileName);
    const opts = { caption: caption?.slice(0, 1024) || undefined, ...extra };
    if (slip.mimetype.startsWith('image/')) await bot.api.sendPhoto(chatId, file, opts);
    else await bot.api.sendDocument(chatId, file, opts);
  }

  bot.command(['start', 'id'], (ctx) =>
    ctx.reply(
      `Your chat ID is ${ctx.chat.id}.\n` +
        (owners.has(ctx.from?.id)
          ? 'You are an owner: send or forward me a payment slip (photo or PDF) and I will pass it on.'
          : 'Give this number to the person who runs the slip forwarder so they can add you.'),
    ),
  );

  bot.on(['message:photo', 'message:document', 'channel_post:photo', 'channel_post:document'], async (ctx) => {
    const msg = ctx.msg;
    const fromOwnerDm = ctx.chat.type === 'private' && owners.has(ctx.from?.id);
    const fromWatched = watched.has(ctx.chat.id);
    if (!fromOwnerDm && !fromWatched) return;

    let fileId, mimetype, fileName;
    if (msg.photo) {
      const best = msg.photo[msg.photo.length - 1];
      fileId = best.file_id;
      mimetype = 'image/jpeg';
      fileName = `slip-${msg.message_id}.jpg`;
    } else {
      mimetype = msg.document.mime_type || '';
      if (!isSlipMime(mimetype)) return;
      fileId = msg.document.file_id;
      fileName = msg.document.file_name || `slip-${msg.message_id}`;
    }

    try {
      const data = await download(fileId);
      const source = fromOwnerDm
        ? `Telegram (from you${msg.forward_origin ? ', forwarded' : ''})`
        : `Telegram chat "${ctx.chat.title || ctx.chat.id}"`;
      await forwarder.receive({ data, mimetype, fileName, caption: msg.caption || '', source });
    } catch (err) {
      logger.error(`Telegram slip failed: ${err.message}`);
      if (fromOwnerDm) await ctx.reply(`Could not process that slip: ${err.message}`);
    }
  });

  bot.on('callback_query:data', async (ctx) => {
    const [action, id] = ctx.callbackQuery.data.split(':');
    if (!owners.has(ctx.from.id) || !['send', 'skip'].includes(action)) {
      return ctx.answerCallbackQuery({ text: 'Not allowed' });
    }
    await ctx.answerCallbackQuery({ text: action === 'send' ? 'Sending…' : 'Skipped' });
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    const result = await forwarder.decide(id, action === 'send');
    if (result.status === 'unknown') await ctx.reply('That slip is no longer pending (the forwarder may have restarted).');
    if (result.status === 'skipped') await ctx.reply('Okay, not sent.');
  });

  bot.catch((err) => logger.error(`Telegram error: ${err.message}`));

  return {
    channel: { send: (to, slip, caption) => sendSlip(Number(to), slip, caption) },

    approver: {
      async ask(slip, id, summary) {
        const kb = new InlineKeyboard().text('✅ Send', `send:${id}`).text('✖️ Skip', `skip:${id}`);
        for (const o of owners) await sendSlip(o, slip, summary, { reply_markup: kb });
      },
      async notify(text) {
        for (const o of owners) await bot.api.sendMessage(o, text).catch((e) => logger.error(e.message));
      },
    },

    async start(fwd) {
      forwarder = fwd;
      const me = await bot.api.getMe();
      logger.info(`Telegram bot @${me.username} is running.`);
      bot.start({ allowed_updates: ['message', 'channel_post', 'callback_query'] });
    },

    stop: () => bot.stop(),
  };
}
