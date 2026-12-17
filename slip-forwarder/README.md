# Slip Forwarder

A small agent that runs on your computer and passes on every payment slip you receive to a list of people on **WhatsApp** and/or **Telegram**.

## The usual setup: bot in the sender/receiver groups, slips go to khata

1. Create the Telegram bot (below) and in **@BotFather** send `/setprivacy` ▸ pick your bot ▸ **Disable**. Without this, Telegram only shows the bot commands, not the photos posted in a group.
2. Add the bot to the **khata** group, send `/id` there, and put that ID in `recipients`.
3. Keep `"watchAllGroups": true` under `telegram`. Now add the bot to each sender's and receiver's group. Every payment slip posted in any of those groups is posted to khata automatically, with "From" set to the group it came from, "To" set to the recipient's name, and the amount. The khata group itself is never watched, so nothing loops.
4. Each time the bot is added to a group it messages you the group's name and whether it's being watched.

(On WhatsApp the "agent" is your own number, so it watches groups you're already in. Set `whatsapp.watchAllGroups` to `true` to do the same there, or list specific groups in `whatsapp.watchChats`.)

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

* A **slip** is any photo/image or PDF that arrives from a source you chose. When slip reading is on, **text messages** that report a payment (e.g. "100000 USD sent to Spirit Age Technology") count too; other chat messages are ignored, and messages that mention no amount or money word are never even sent to Claude.
* **Caption:** **From** is the name of the group the slip was posted in, and **To** is the name of the recipient it's being sent to (as written in `recipients`, e.g. "Khata group").
* **Reads the slip for you** (optional, on by default): Claude looks at each slip and pulls out the amount, date and reference number (and the names printed on it, available as `{slip_payer}` / `{slip_payee}`), e.g.

  ```
  💸 Payment slip
  From: Sharma Traders group
  To: Khata group
  Amount: ₹12,500.00
  Date: 17 Dec 2026
  Ref: UTR 4029xxxxxx
  ```

  Pictures that aren't payment slips (a selfie in a watched chat, say) are skipped, unless you caption them "slip". If a slip can't be read, it is still forwarded with "not read" in those lines and you get a warning.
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
5. **Start it**: double-click `start.bat` (or run `npm start`)
   * WhatsApp: a QR code appears in the terminal. On your phone open **WhatsApp ▸ Settings ▸ Linked devices ▸ Link a device** and scan it. You only do this once; the login is saved in `data/whatsapp-auth/`. After connecting, the terminal lists your WhatsApp groups so you can copy their exact names into the config.
   * If the QR code doesn't display well, put your number in `"pairWithPhoneNumber"` (e.g. `"919876543210"`) and you'll get an 8-character code to type in on your phone instead.
6. **Test it**: send a photo of a slip to yourself in WhatsApp's "Message yourself" chat, or to your Telegram bot. Every recipient should receive it and you'll get a report.

### Reading names off the slip (Claude API)

This needs an Anthropic API account, which is separate from your claude.ai subscription and is billed per use. Reading one slip costs well under a cent.

* Easiest: install the `ant` CLI and run `ant auth login` once on the PC that runs the forwarder. Nothing to paste into the config.
* Or create an API key at <https://platform.claude.com> and either set it as the `ANTHROPIC_API_KEY` environment variable or paste it into `readSlips.apiKey`.

To turn it off, set `"readSlips": { "enabled": false }` and remove `{payer}`, `{payee}` etc. from `captionTemplate`.

### Sending to your khata group on Telegram

1. Add your bot to the **khata** group (group info ▸ Add members ▸ search for your bot).
2. In the group, send `/id`. The bot replies with the group's ID (a negative number like `-1001234567890`).
3. Put it in `recipients`: `{ "name": "Khata group", "channel": "telegram", "to": -1001234567890 }`.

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
| `telegram.watchAllGroups` | `true`: every group the bot is in is a source, except groups in `recipients`. Needs privacy mode disabled in @BotFather. |
| `telegram.watchChats` | Telegram group/channel IDs (the bot must be a member) where any posted slip is forwarded. |
| `whatsapp.enabled` | Turn WhatsApp on/off. |
| `whatsapp.pairWithPhoneNumber` | Optional. Link with a code instead of a QR. |
| `whatsapp.watchSelfChat` | `true`: slips you post in "Message yourself" are forwarded. Handy for forwarding anything by hand. |
| `whatsapp.watchAllGroups` | `true`: every WhatsApp group you're in is a source, except groups in `recipients`. Non-slip pictures are skipped when `readSlips` is on. |
| `whatsapp.watchChats` | Where slips arrive from automatically: phone numbers with country code (`"919876543210"`) and/or groups (`"group:Office Payments"`). Slips from anyone else are ignored. |
| `readSlips.enabled` | Read payer, payee, amount, date and reference off each slip with Claude. |
| `readSlips.apiKey` | Optional Anthropic API key. Leave empty to use `ANTHROPIC_API_KEY` or `ant auth login`. |
| `readSlips.model` | Optional. Defaults to `claude-opus-5-5`. |
| `recipients` | Who gets each slip. `channel` is `"whatsapp"` or `"telegram"`. For WhatsApp, `to` is a phone number with country code or `"group:<exact group name>"`. For Telegram, `to` is the numeric chat ID. |
| `rules` | Fixed From/To names for particular slips. Each rule can have `group` (the group's name), `currency` (e.g. `"USDT"`, read off the slip or found in the sender's caption), `from` and `to`. The first rule that fits wins; slips that fit no rule use the group name and recipient name. `from`/`to` can use fields such as `{slip_payee}` (the receiver named on the slip or message). Add `"approval": true` to have the bot ask you (Send / Skip) before slips matching that rule go out. Examples: `{ "group": "PP & KP", "currency": "USDT", "from": "Gurmeet ji", "to": "Prince" }` and `{ "group": "PP & KP", "currency": "USD", "from": "Prince", "to": "{slip_payee}", "approval": true }`. |
| `approval` | `"auto"` sends immediately. `"telegram"` asks you first with Send/Skip buttons (needs the Telegram bot). |
| `captionTemplate` | Text sent with each slip. Fields: `{payer}` (the group it was posted in), `{payee}` (the recipient's name from `recipients`), `{amount}`, `{slip_date}`, `{reference}`, `{slip_payer}`, `{slip_payee}` (read off the slip), `{caption}` (what the sender wrote), `{source}` (which chat it came from) and `{date}` (when it was forwarded). |
| `timezone` | For `{date}`, e.g. `"Asia/Kolkata"`, `"Europe/London"`. Leave out to use the computer's time zone. |
| `skipDuplicates` | `true` (default) never sends the same file twice. |
| `whatsappDelaySeconds` | Random pause between WhatsApp sends, `[min, max]`. |

## Files it creates

* `data/whatsapp-auth/` – your WhatsApp login. Keep it private; delete it to unlink.
* `data/sent-slips.json` – fingerprints of slips already sent, with who received them.

Both are in `.gitignore`, as is `config.json`, so your numbers and token never get committed.

## Tests

`npm test`
