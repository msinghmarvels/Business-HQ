# Slip Forwarder

A small agent that runs on your computer and passes on every payment slip you receive to a list of people on **WhatsApp** and/or **Telegram**.

## How it works

```
 Slips come in from…                         …and go out to everyone in "recipients"
 ─────────────────────                       ─────────────────────────────────────────
 WhatsApp: people or groups you watch   ┐    ┌─▶ WhatsApp numbers and groups
 WhatsApp: your "Message yourself" chat ├─▶ Forwarder ─┤
 Telegram: you send/forward to your bot ┘    └─▶ Telegram people and groups
                                       │
                                       └─▶ Telegram report to you: "sent to 4/4" (or what failed)
```

* A **slip** is any photo/image or PDF that arrives from a source you chose. Text messages and other files are ignored.
* The same file is never sent twice (it remembers a fingerprint of each slip in `data/sent-slips.json`).
* Optional **approval mode**: the bot shows you each slip on Telegram with **✅ Send / ✖️ Skip** buttons before anything goes out.
* WhatsApp messages are spaced a few seconds apart so your number doesn't look like a bulk sender.

## Important: how WhatsApp is connected

WhatsApp is connected as a **linked device of your own WhatsApp account** (like WhatsApp Web), using the open-source [Baileys](https://github.com/WhiskeySockets/Baileys) library. That means slips are sent **from your own number** and you need no business account. It is not an official WhatsApp API, so WhatsApp could restrict a number that behaves like a spammer. Sending slips to a handful of people you know is low risk, but don't use it for mass messaging. If you'd rather avoid this, set `"whatsapp": { "enabled": false }` and use Telegram only.

## Setup (Windows, about 15 minutes)

1. **Install Node.js 20 or newer** from <https://nodejs.org> (the LTS installer).
2. **Get the code**: download this repository (or `git clone` it) and open a terminal in the `slip-forwarder` folder.
3. **Install**: `npm install`
4. **Create your config**: copy `config.example.json` to `config.json` and edit it (see below).
5. **Start it**: `npm start`
   * WhatsApp: a QR code appears in the terminal. On your phone open **WhatsApp ▸ Settings ▸ Linked devices ▸ Link a device** and scan it. You only do this once; the login is saved in `data/whatsapp-auth/`. After connecting, the terminal lists your WhatsApp groups so you can copy their exact names into the config.
   * If the QR code doesn't display well, put your number in `"pairWithPhoneNumber"` (e.g. `"919876543210"`) and you'll get an 8-character code to type in on your phone instead.
6. **Test it**: send a photo of a slip to yourself in WhatsApp's "Message yourself" chat, or to your Telegram bot. Every recipient should receive it and you'll get a report.

### Setting up the Telegram bot (only if you use Telegram)

1. In Telegram, open **@BotFather**, send `/newbot`, pick a name. Copy the token into `telegram.botToken`.
2. Start the forwarder, open your new bot and send `/id`. Put the number it replies with into `telegram.ownerIds`, then restart.
3. Each Telegram **recipient** must also open the bot and press **Start** once (Telegram doesn't let bots message people who haven't), then send `/id` and give you their number. For a Telegram group, add the bot to the group and send `/id` there (group IDs start with `-`).

### Keep it running

The forwarder only works while it's running. Easiest option on Windows:

```
npm install -g pm2 pm2-windows-startup
pm2 start src/index.js --name slip-forwarder
pm2 save
pm2-startup install
```

It then starts automatically when the computer boots. `pm2 logs slip-forwarder` shows what it's doing.

## config.json reference

| Setting | What it does |
|---|---|
| `telegram.enabled` | Turn the Telegram bot on/off. |
| `telegram.botToken` | Token from @BotFather. |
| `telegram.ownerIds` | Your Telegram chat ID(s). Slips you send the bot are forwarded; reports and approvals come to you. |
| `telegram.watchChats` | Telegram group/channel IDs (the bot must be a member) where any posted slip is forwarded. |
| `whatsapp.enabled` | Turn WhatsApp on/off. |
| `whatsapp.pairWithPhoneNumber` | Optional. Link with a code instead of a QR. |
| `whatsapp.watchSelfChat` | `true`: slips you post in "Message yourself" are forwarded. Handy for forwarding anything by hand. |
| `whatsapp.watchChats` | Where slips arrive from automatically: phone numbers with country code (`"919876543210"`) and/or groups (`"group:Office Payments"`). Slips from anyone else are ignored. |
| `recipients` | Who gets each slip. `channel` is `"whatsapp"` or `"telegram"`. For WhatsApp, `to` is a phone number with country code or `"group:<exact group name>"`. For Telegram, `to` is the numeric chat ID. |
| `approval` | `"auto"` sends immediately. `"telegram"` asks you first with Send/Skip buttons (needs the Telegram bot). |
| `captionTemplate` | Text sent with each slip. `{date}`, `{caption}` (what the sender wrote) and `{source}` are filled in. |
| `timezone` | For `{date}`, e.g. `"Asia/Kolkata"`, `"Europe/London"`. Leave out to use the computer's time zone. |
| `skipDuplicates` | `true` (default) never sends the same file twice. |
| `whatsappDelaySeconds` | Random pause between WhatsApp sends, `[min, max]`. |

## Files it creates

* `data/whatsapp-auth/` – your WhatsApp login. Keep it private; delete it to unlink.
* `data/sent-slips.json` – fingerprints of slips already sent, with who received them.

Both are in `.gitignore`, as is `config.json`, so your numbers and token never get committed.

## Tests

`npm test`
