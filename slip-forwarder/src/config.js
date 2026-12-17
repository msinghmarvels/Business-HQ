/** Returns a list of human-readable problems with config.json (empty when it is fine). */
export function validateConfig(c) {
  const p = [];
  const tg = c.telegram?.enabled;
  const wa = c.whatsapp?.enabled;
  if (!tg && !wa) p.push('enable at least one of telegram or whatsapp');

  if (tg) {
    if (!/^\d+:[\w-]{20,}$/.test(c.telegram.botToken || '')) p.push('telegram.botToken looks wrong (get it from @BotFather)');
    if (!Array.isArray(c.telegram.ownerIds) || !c.telegram.ownerIds.length) {
      p.push('telegram.ownerIds needs your Telegram chat ID (send /id to your bot to find it)');
    }
  }

  if (!Array.isArray(c.recipients) || !c.recipients.length) {
    p.push('recipients is empty: add the people who should receive slips');
  } else {
    c.recipients.forEach((r, i) => {
      const label = r.name || `recipients[${i}]`;
      if (!r.name) p.push(`recipients[${i}] needs a name`);
      if (!['whatsapp', 'telegram'].includes(r.channel)) p.push(`${label}: channel must be "whatsapp" or "telegram"`);
      else if (!c[r.channel]?.enabled) p.push(`${label}: uses ${r.channel}, but ${r.channel} is not enabled`);
      if (r.to === undefined || r.to === '') p.push(`${label}: "to" is missing`);
      if (r.channel === 'telegram' && !/^-?\d+$/.test(String(r.to))) p.push(`${label}: Telegram "to" must be a numeric chat ID`);
    });
  }

  if (!['auto', 'telegram'].includes(c.approval || 'auto')) p.push('approval must be "auto" or "telegram"');
  if (c.approval === 'telegram' && !tg) p.push('approval "telegram" needs the Telegram bot enabled');
  if (c.readSlips?.apiKey && !String(c.readSlips.apiKey).startsWith('sk-ant-')) p.push('readSlips.apiKey should start with sk-ant- (or leave it empty to use ANTHROPIC_API_KEY)');
  return p;
}
