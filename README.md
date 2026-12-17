# BetterBet

A read-only companion for [Polymarket US](https://polymarket.us) crypto Up/Down windows, built around BTC 5m and 15m. It runs in Chrome and Vivaldi.

![BetterBet: the deck above Polymarket's chart and the panel beside it](screenshots/betterbet.png)

> **Not financial advice. Use at your own risk.** BetterBet never places a bet for you. When the whale card says Buy, it means buying that side after a signal like this made money on average in past windows. Past results can change.

## What it does

- **Live panel on the market page.** It shows who is leading and by how much, the time left, and what each side really costs (ask plus fee). While you hold a bet it shows what selling right now would pay after fees.
- **Guardrails for tilt.** Daily loss limit, fee budget, losing streak, cool-down after a loss, and a session check. They warn you but never block a bet.
- **Your real P&L after fees.** It rebuilds every bet from your fills, so today, this week and all time show the result before and after fees.
- **Deck on BTC market pages.** It sits above Polymarket's chart, which moves down below it: the BTC order book on Coinbase and Kraken as a heat map of waiting orders, a Reading gauge whose needle is the chance each side wins from four signals alone (each weighed by how well it called past windows; a tick marks the market's odds), what a share is worth against its price, and big trades of $50 or more in the market, with bands that mark $500, $1,000 and $2,500 or more. Fold it to a thin bar to bring their chart back up.
- **Whale signal.** BetterBet reads the big bets on Polymarket's main site (polymarket.com) for the same BTC window. When one is a kind that paid when copied on Polymarket US in past windows, the panel says which side to buy, how long ago the whale bought, and what buying that side made a share on average, after fees, in those windows, with a chime so you hear it from another tab. A move priced at 99¢ or more (or 1¢ or less) is skipped: the past copies were never bought there. Settings → Whales picks the kinds and the chime.
- **Reading aids on the panel chart (BTC).** Waves draws an Elliott wave count and its target box. Project draws a cone where BTC stayed 8 times in 10, sized to the chart's recent swings, and lines showing what the most similar past BTC charts did next. Each shows its record over past windows next to luck or BTC's own side; neither is a tested edge. The past-chart lines need `data/past-btc.bin`, a local file of past BTC prices that is not in this repository; without it Project draws the cone alone.
- **Dashboard in its own tab.** Pages: Today, Journal, Stats, Tilt & habits, Costs, Market lab (historical base rates and a Strategy builder that tests your own rules on past windows) and Settings.
- **Read-only.** It never places, changes or cancels an order. The code has no order endpoints.

## Screenshots

The bets and trades in these screens are sample data.

![Whale signal: the side to buy when a big polymarket.com bet matches a kind that paid when copied, with that kind's record after fees](screenshots/whale-signal.png)

![The deck: the BTC order book as a heat map, the Reading gauge and the big trades](screenshots/deck.png)

![Guardrails: a Stop card when the daily loss limit is hit, with the loss, fee and losing-streak bars](screenshots/guardrails.png)

![Stats: results after fees by hour, weekday, entry price and market](screenshots/stats.png)

![Strategy builder: a rule tested on past windows, with its result after fees](screenshots/strategy-builder.png)

![Four looks: Frost, Obsidian, Instrument and Classic](screenshots/themes.png)

## Is it safe?

- **It can't bet.** It never places, changes or cancels an order. The code has no order endpoints, and the only signed requests are reads: your activity and your balance.
- **It works without a key.** Prices and odds run on public data. Your P&L, the guardrails and the live ticket prices need a key. If polymarket.us/developer offers a read-only key, choose that.
- **Your key stays locked.** The secret you paste becomes a locked signing key inside your browser, and the text is thrown away. Nothing can read it back, including BetterBet. **Settings → Remove key** deletes it.
- **What you load is what you can read.** Plain JavaScript with no build step and no outside code libraries: the folder you load is the code in this repo.
- **What each permission is for** (`manifest.json`):
  - **polymarket.us:** shows the panel and deck on market pages, and reads prices and your own account.
  - **storage, unlimitedStorage:** your history and settings, kept in this browser.
  - **offscreen, alarms:** the engine runs in a hidden extension page, and a timer restarts it if the browser stops it.
  - **notifications:** alerts when no panel is in view.
  - **scripting:** adds the panel to polymarket.us tabs that were already open when you install or update.
  - **declarativeNetRequest:** adds your signed login to Polymarket's live data connection, which browsers allow no other way. The rule covers only connections BetterBet opens itself, never a web page's.
- **Where to check:** `background.js` holds that rule, `engine/keystore.js` stores the key and sends the signed reads, and `lib/auth.js` signs them.

## Install

1. Go to [Releases](../../releases) and download `betterbet-vX.Y.Z.zip` for the version you want (the newest is at the top).
2. Unzip it. You get a folder such as `betterbet-v1.0.0` with `manifest.json` inside.
3. Open `chrome://extensions` (Chrome) or `vivaldi://extensions` (Vivaldi) and turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the unzipped folder.
5. Pin the extension's icon to the toolbar if you like.

Keep the folder where it is: the browser loads the extension from it.

## Versions

Every version is a [release](../../releases) with its own zip, so you can stay on an older one or go back to it at any time. To switch, remove BetterBet in the extensions page, then load the other version's folder. Your key and settings are kept only while the extension stays installed, so after a remove you add the key again.

## First run

1. The **Welcome** page opens by itself.
2. Paste your **Key ID** and **Secret**. You create them at [polymarket.us/developer](https://polymarket.us/developer).
3. Click **Save & test**. You should see "Connected" and your balance, and then your history loads.
4. Paste the key into this extension's Welcome or Settings page only. Never paste it into a website, a chat or anywhere else.

Without a key the panel still works on public data (prices and odds). The P&L views and the guardrails need the key.

## Set your limits

On the Welcome page (step 2), or later in **Settings → Limits**:

- **Daily loss limit:** for example $15. The suggestion comes from your own losing days; in Settings, **Use $15** takes it in one click.
- **Daily fee budget:** for example $8.50.
- **Stop after losses in a row** (4 when switched on) and **Re-entry window**, which is also the cool-down after a loss (90 s when switched on). Both start switched off; turn them on in Settings.
- **Reality check every** 60 min.

Every limit has an on/off switch in Settings. Changes and switches apply at once.

**Settings → Sell target** sets where the panel's sell target starts when you buy: 2× your money after fees unless you pick another multiple, a fixed price, a profit per share, or none. It only watches the price; nothing is ordered. A limit that is off stays quiet (no banner, Stop card, cool-down or tone) and keeps its value for when you switch it back on.

## Use it

- Open any BTC 5m market on polymarket.us, for example `polymarket.us/event/btc-updown-5m-...`. The panel docks on the right and never covers the order ticket.
- **Alt+Shift+U** collapses the panel to a thin rail and opens it again. The collapse button at the top of the panel does the same.
- The panel shows only on Up/Down market pages. On other polymarket.us pages it stays hidden and Alt+Shift+U does nothing.
- **Live Up/Down prices:** with your key set, the Up and Down prices on Polymarket's order ticket and on the two buttons under the chart come from BetterBet's live feed, marked by a small dot before the number ("Up • 59%"). They are the buy prices (the ask), the same numbers Polymarket shows. When nobody is selling a side (often late in a window), that side shows a dash. If Polymarket's own numbers stop moving while the live price moves, the dot turns amber: refresh the page before you buy, because the ticket itself may be working from the old price. Without a live feed the buttons show Polymarket's own numbers.
- **Deck:** on BTC 5m and 15m pages it opens above Polymarket's chart. The arrow at its top right folds it to a thin bar and back. In a narrow window it stays folded and says why.
- **Dashboard:** click the extension's toolbar icon. The grid icon on the panel also opens it.
- **Themes:** Settings → Appearance has four looks for the dashboard: Frost (the default, light), Obsidian, Instrument and Classic (the original flat dark one). Panel on Polymarket, just below, sets the side panel: "Same as dashboard" (the default) or any of the four on its own, so the dashboard and the panel can differ. A change shows on an open polymarket.us tab at once. The same card sets Side colors (blue and orange, or green and red) and Deck colors; the deck follows the panel's theme.

## Update

To update in place, replace the files in the folder you loaded with the new version's files, then click the **reload** arrow on BetterBet in the extensions page and refresh any open polymarket.us tabs. Your key, settings and history are kept.

## The guardrails, in plain words

They warn and never block. The order ticket is always yours.

| Guardrail | What happens |
|---|---|
| **Daily loss limit** | Amber warning at 80% ("$3.00 left before your limit"). When you hit the limit, a red **Stop** card offers *Done for today* or a *30 min break*. *Continue anyway* unlocks after 10 seconds and asks you for a reason. |
| **Past your limit** | If you keep going after the Stop, every new bet that day gets a warning. |
| **Losing streak** | Counts losses in a row within a session. You get a caution two losses before your number and a warning one before. At your number (4 unless you change it; the streak Stop starts switched off) a Stop card offers *Skip this window* or a 15 or 30 min break. For the rest of that day the next Stop comes one loss sooner. |
| **Cool-down** | After a loss the panel counts down your re-entry window (90 s unless you change it; starts switched off) and asks you to let the next window pass. |
| **Bigger bet after a loss** | Warns when you bet 1.5× your last stake or more within the cool-down after a loss. |
| **Fee budget** | A caution once today's fees reach your budget. Fees are usually where the money goes. |
| **Reality check** | After an hour of trading (and every 30 min after that) it shows the time spent, the number of bets and your net. |
| **Bet during a break** | Warns if you place a bet while a break you chose is still running. |

The Stop sound can't be turned off, and the guardrail sounds never play below 30% volume. You can switch the other sounds and desktop notifications off in Settings.

## Privacy

- Everything stays in this browser. Your fills, settings and history live in the extension's own storage and are never uploaded anywhere. The extension only talks to Polymarket, to read prices and your own account; to Coinbase's and Kraken's public market data (order books, trades and one-minute candles, with no account or key); to the public trade records of Polymarket's main site (polymarket.com), for the whale signal and its wallet ratings, sending only which BTC window to read.
- The key is stored as a non-extractable signing key. The secret text you paste is never saved, and nothing can read it back, including this extension.
- Read-only: the only signed requests are GETs (account activity, balance). No orders, ever.
- Settings → **Remove key** deletes the key from the browser.

## For development

- Tests: `node tests/<name>.test.mjs` (Node 22.15+, no dependencies).
- Screenshots: `node tests/harness.mjs` renders pages in a throwaway Chrome or Vivaldi profile.
- Themes live in `dashboard/themes/<name>.css`, every rule under `:root[data-theme="<name>"]` except the token block, which also goes on `:host` because the panel loads the file into its shadow root; the panel's own materials for a theme are `content/themes/<name>.css` (`dev/panel-themes.html` shows all four side by side); `tests/shared.test.mjs` checks their contrast, including every heatmap shade. `dashboard.html?dev&theme=<name>&palette=pm` pins a theme and side palette for screenshots.
- Fonts: `fonts/` holds the themes' bundled fonts (Outfit, Manrope, JetBrains Mono, Barlow, Barlow Condensed; Latin only), declared in `dashboard/fonts.css`. All are under the SIL Open Font License; the license texts are `fonts/OFL-*.txt`.
- `dashboard.html?dev` renders made-up trades from `dev/dashboard-fixture.json` (rebuild it with `node dev/make-dashboard-fixture.mjs`). Variants: `?dev=stop`, `?dev=nokey`.
- Harness extra: `--frames <file>` logs the engine socket's frames.

## Disclaimer

BetterBet is an independent project. It is not made, endorsed or supported by Polymarket. It is not financial advice. Prediction markets can lose you money; use it at your own risk.
