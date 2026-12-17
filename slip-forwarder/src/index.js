import { readFileSync, existsSync, appendFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Forwarder } from './forwarder.js';
import { Store } from './store.js';
import { validateConfig } from './config.js';

// Settings come from config.json on a PC, or from environment variables on a cloud host:
//   CONFIG_JSON         the whole config (without secrets), as JSON text
//   TELEGRAM_BOT_TOKEN  the bot token
//   ANTHROPIC_API_KEY   the Claude API key (read by the SDK automatically)
//   DATA_DIR            where to keep sent-slips.json and the log (default ./data)
const configPath = resolve(process.argv[2] || 'config.json');
let config;
if (process.env.CONFIG_JSON) {
  config = JSON.parse(process.env.CONFIG_JSON);
} else if (existsSync(configPath)) {
  config = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
} else {
  console.error(`No config found. Set CONFIG_JSON, or copy config.example.json to ${configPath} and fill it in.`);
  process.exit(1);
}
config.telegram ||= {};
if (process.env.TELEGRAM_BOT_TOKEN) config.telegram.botToken = process.env.TELEGRAM_BOT_TOKEN;
if (config.telegram.enabled === undefined) config.telegram.enabled = true;
const dataDir = resolve(process.env.DATA_DIR || 'data');
const problems = validateConfig(config);
if (problems.length) {
  console.error('Please fix config.json:\n' + problems.map((p) => `  - ${p}`).join('\n'));
  process.exit(1);
}
config.recipients ||= [];
if (problems.setup.length) {
  console.warn('\nSetup not finished yet. The bot will start so you can use /id:\n' + problems.setup.map((p) => `  - ${p}`).join('\n') + '\n');
}

// Everything shown in the window is also written to data/forwarder.log, to help with troubleshooting.
mkdirSync(dataDir, { recursive: true });
const logFile = resolve(dataDir, 'forwarder.log');
const toFile = (level, a) => {
  try {
    appendFileSync(logFile, `${new Date().toISOString()} ${level} ${a.map((x) => (x instanceof Error ? x.stack : String(x))).join(' ')}\n`);
  } catch {}
};
const logger = {
  info: (...a) => (console.log(new Date().toLocaleTimeString(), ...a), toFile('INFO', a)),
  warn: (...a) => (console.warn(new Date().toLocaleTimeString(), ...a), toFile('WARN', a)),
  error: (...a) => (console.error(new Date().toLocaleTimeString(), ...a), toFile('ERROR', a)),
};
logger.info(`Started. readSlips=${Boolean(config.readSlips?.enabled)} rules=${(config.rules || []).length} recipients=${config.recipients.length}`);

const channels = {};
const services = [];
let telegram;

if (config.telegram?.enabled) {
  const { createTelegram } = await import('./telegram.js');
  telegram = createTelegram({ config, logger });
  channels.telegram = telegram.channel;
  services.push(telegram);
}

let extract;
if (config.readSlips?.enabled) {
  const { createExtractor } = await import('./extract.js');
  extract = createExtractor({ apiKey: config.readSlips.apiKey || undefined, model: config.readSlips.model || undefined });
}

const forwarder = new Forwarder({
  extract,
  config,
  channels,
  store: new Store(resolve(dataDir, 'sent-slips.json')),
  approver: telegram?.approver,
  logger,
});

for (const s of services) await s.start(forwarder);
logger.info(`Slip forwarder running. Recipients: ${forwarder.recipientSummary()}`);

const shutdown = async () => {
  for (const s of services) await s.stop?.();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
