# Slip Forwarder

A Telegram bot that runs on your PC. Add it to the groups where payment slips get posted, and it passes every slip on to your **khata** group (or any other recipients), with a caption saying who paid whom.

## What it does

* **Watches groups.** Every group the bot is added to is watched, except the groups it sends to (so nothing loops). When it's added to a group, it messages you the group's name and whether it's watching it.
* **Picks up photos, PDFs and payment messages.** A text message counts when it reports a payment, for example "100000 USD sent to Spirit Age Technology". Ordinary chat is ignored, and messages that mention no amount or money word are never even sent to Claude.
* **Reads each slip with Claude** (optional, `readSlips`). It pulls out the amount, currency, date, reference and the names printed on the slip. Pictures that aren't payment slips are skipped, unless they're captioned "slip".
* **Captions.** By default **From** is the group the slip was posted in and **To** is the recipient's name. `rules` can change this. For example:
  * a USDT slip in PP & KP is *From: Gurmeet ji, To: KS via Prince*
  * a USD payment in PP & KP is *From: Prince, To: (receiver named on the slip)*, and waits for your ✅ Send / ✖️ Skip
* **Never sends the same file twice**, and sends you a private report after each forward.

## Setup (Windows)

1. Install **Node.js LTS** from <https://nodejs.org>.
2. Create a bot with **@BotFather** (`/newbot`). Then send `/setprivacy`, pick the bot, and choose **Disable** so it can see photos in groups.
3. Open `config.json` in Notepad and paste the bot token into `botToken`.
4. Double-click **start.bat**. The first run installs what's needed. Keep the black window open, because closing it stops the bot.
5. Send `/id` to your bot and put the number in `ownerIds`.
6. Add the bot to the khata group, send `/id` there, and add it to `recipients`: `{ "name": "Khata", "channel": "telegram", "to": -100… }`.
7. Optional: add an Anthropic API key (from <https://platform.claude.com>, pay-as-you-go, well under a cent per slip) to `readSlips.apiKey` and set `readSlips.enabled` to `true`.
8. Restart (close the window, double-click start.bat) after every change to `config.json`.

## config.json reference

| Setting | What it does |
|---|---|
| `telegram.botToken` | Token from @BotFather. Keep it private. |
| `telegram.ownerIds` | Your Telegram chat ID(s). Reports and approval requests come to you. |
| `telegram.watchAllGroups` | `true`: every group the bot is in is watched, except recipient groups. |
| `telegram.watchChats` | Extra chat IDs to watch when `watchAllGroups` is off. |
| `readSlips.enabled` / `apiKey` / `model` | Read slips and payment messages with Claude (default model `claude-opus-5-5`). |
| `recipients` | Where slips go: `{ "name": "Khata", "channel": "telegram", "to": <chat ID> }`. |
| `rules` | Fixed From/To names. Each rule can have `group` (the group's name; case, spacing and emoji joiners are ignored) or `groupId`, `currency` (e.g. `"USDT"`, `"USD"`, read off the slip or found in the caption), `from`, `to` and `"approval": true`. `from`/`to` can use `{slip_payee}` / `{slip_payer}` (names printed on the slip). The first rule that fits wins. |
| `approval` | `"auto"` sends immediately; `"telegram"` asks you before every slip. Rules can ask for approval on their own. |
| `captionTemplate` | Fields: `{payer}`, `{payee}`, `{amount}`, `{slip_date}`, `{reference}`, `{slip_payer}`, `{slip_payee}`, `{caption}`, `{source}`, `{date}`. |
| `sendSlipFile` | `true` (default) sends the photo/PDF with the caption. `false` sends only the caption as a text message. Your approval previews still show the photo. |
| `skipDuplicates` | `true` (default) never sends the same file twice. |

## Files it creates

* `data/sent-slips.json`: slips already sent, with what was read off them.
* `data/forwarder.log`: everything the black window shows, for troubleshooting.

`config.json` and `data/` are never committed to Git.

## Tests

`npm test`
