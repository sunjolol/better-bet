# BetterBet

A read-only companion for Polymarket US crypto Up/Down windows (BTC 5m and 15m first). Runs in Vivaldi and Chrome.

## What it does

- **Live panel on the market page.** It shows who is leading and by how much, the time left, and what each side really costs (ask plus fee). While you hold a bet it shows what selling right now would pay after fees.
- **Guardrails for tilt.** Daily loss limit, fee budget, losing streak, cool-down after a loss, and a session check. They warn you but never block a bet.
- **Your real P&L after fees.** It rebuilds every bet from your fills, so today, this week and all time show the result before and after fees.
- **Dashboard in its own tab.** Pages: Today, Journal, Tilt & habits, Costs, Market lab (historical base rates) and Settings.
- **Recorder (off by default).** Settings → Recorder records BTC 5m and 15m order books and trades for research and exports them as `.jsonl.gz` for `research/recordings.py`. While on, it keeps a live connection open on your API key whenever the browser is open; read the card before you turn it on.
- **Read-only.** It never places, changes or cancels an order. The code has no order endpoints.

## Install in Vivaldi

1. Open `vivaldi://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select this folder:
   `C:\Users\Light\Desktop\claude\useful stuff\financial-system\polymarket-helper\extension`
4. Pin the extension's icon to the toolbar if you like.

In Chrome the steps are the same, starting at `chrome://extensions`.

## First run

1. The **Welcome** page opens by itself.
2. Paste your **Key ID** and **Secret**. You can get them from [polymarket.us/developer](https://polymarket.us/developer), or open `polymarket-helper\.env` in Notepad and copy the two values from there.
3. Click **Save & test**. You should see "Connected" and your balance, and then your history loads.
4. Paste the key into this extension's Welcome or Settings page only. Never paste it into a website, a chat or anywhere else.

Without a key the panel still works on public data (prices and odds). The P&L views and the guardrails need the key.

## Set your limits

On the Welcome page (step 2), or later in **Settings → Limits**:

- **Daily loss limit:** for example $15. The suggestion comes from your own losing days; in Settings, **Use $15** takes it in one click.
- **Daily fee budget:** for example $8.50.
- **Stop after losses in a row** (default 4), **Re-entry window**, which is also the cool-down after a loss (default 90 s), and **Reality check every** 60 min.

Every limit has an on/off switch in Settings. Changes and switches apply at once. A limit that is off stays quiet (no banner, Stop card, cool-down or tone) and keeps its value for when you switch it back on.

## Use it

- Open any BTC 5m market on polymarket.us, for example `polymarket.us/event/btc-updown-5m-...`. The panel docks on the right and never covers the order ticket.
- **Alt+Shift+U** collapses the panel to a thin rail and opens it again. The collapse button at the top of the panel does the same.
- The panel shows only on Up/Down market pages. On other polymarket.us pages it stays hidden and Alt+Shift+U does nothing.
- **Live Up/Down prices:** with your key set, the Up and Down prices on Polymarket's order ticket and on the two buttons under the chart come from BetterBet's live feed, marked by a small dot before the number ("Up • 59%"). They are the buy prices (the ask), the same numbers Polymarket shows. When nobody is selling a side (often late in a window), that side shows a dash. If Polymarket's own numbers stop moving while the live price moves, the dot turns amber: refresh the page before you buy, because the ticket itself may be working from the old price. Without a live feed the buttons show Polymarket's own numbers.
- **Dashboard:** click the extension's toolbar icon. The grid icon on the panel also opens it.
- **Themes:** Settings → Appearance has four looks for the dashboard: Frost (the default, light), Obsidian, Instrument and Classic (the original flat dark one). Panel on Polymarket, just below, sets the side panel: "Same as dashboard" (the default) or any of the four on its own, so the dashboard and the panel can differ. A change shows on an open polymarket.us tab at once.

## Update

After the files change, open `vivaldi://extensions` and click the **reload** arrow on BetterBet. Then refresh any open polymarket.us tabs. Your key, settings and history are kept.

## The guardrails, in plain words

They warn and never block. The order ticket is always yours.

| Guardrail | What happens |
|---|---|
| **Daily loss limit** | Amber warning at 80% ("$3.00 left before your limit"). When you hit the limit, a red **Stop** card offers *Done for today* or a *30 min break*. *Continue anyway* unlocks after 10 seconds and asks you for a reason. |
| **Past your limit** | If you keep going after the Stop, every new bet that day gets a warning. |
| **Losing streak** | Counts losses in a row within a session. You get a caution two losses before your number and a warning one before. At your number (default 4) a Stop card offers *Skip this window* or a 15 or 30 min break. For the rest of that day the next Stop comes one loss sooner. |
| **Cool-down** | After a loss the panel counts down your re-entry window (default 90 s) and asks you to let the next window pass. |
| **Bigger bet after a loss** | Warns when you bet 1.5× your last stake or more within the cool-down after a loss. |
| **Fee budget** | A caution once today's fees reach your budget. Fees are usually where the money goes. |
| **Reality check** | After an hour of trading (and every 30 min after that) it shows the time spent, the number of bets and your net. |
| **Bet during a break** | Warns if you place a bet while a break you chose is still running. |

The Stop sound can't be turned off, and the guardrail sounds never play below 30% volume. You can switch the other sounds and desktop notifications off in Settings.

## Recorder (optional)

**What it records, and why.** Every BTC 5m and 15m order-book change and every trade, second by second, plus a check of this PC's clock against Coinbase every 10 minutes. This is the data the open research questions need (PLAN.md): does a resting sell beat selling now, does spot lead the odds, how wide are late-window spreads, what a final-minute price has meant, and how often locked 5m/15m pairs appear. The panel does not use it.

**Turn it on** in Settings → Recorder. It is off by default. Read the card first:
- While it is on, the extension keeps a live connection open on your API key whenever the browser is open, even with no polymarket.us tab. That connection downloads up to about 13 GB a day.
- Polymarket has not said whether all-day connections are OK. Signed requests stop at the first rate-limit reply.
- The browser stores about 115 MB per 24 hours recorded and keeps 14 days.

**Export new, weekly.** Click **Export new** and save the `updown-rec-….jsonl.gz` file outside this folder, for example in `polymarket-helper\research\exports`. The file holds only public market data. Recordings you have not exported are deleted after 14 days. 48 hours before that, the card, the top bar ("Rec: export soon") and one notification warn you.

**Run the research** from the `polymarket-helper` folder:

```
python research/recordings.py research/exports/*.jsonl.gz
```

It prints data quality first, then analyses (a)–(e). It fetches each window's result from Polymarket and Coinbase trades, at most one request a second, and caches them in `research/cache`. Run it within about 75 days of recording, because Coinbase's trade history reaches about 78 days back.

**"need N more windows"** means there is not yet enough data for that number, so record N more windows of that kind before it is reported. A verdict uses only the newest third of the windows, which no choice was made on, and needs 100 windows there (PLAN.md's adoption rule). The first time that third is big enough, the script writes `research/recordings-split.json` and freezes the split. Keep that file. Locked pairs (a) need 30 different 15m windows that had one, which is about 2–3 months at 8 hours a day.

## Privacy

- Everything stays in this browser. Your fills, settings and history live in the extension's own storage and are never uploaded anywhere. The extension only talks to Polymarket, to read prices and your own account, and, while the recorder is on, to Coinbase's public clock (`/time`) every 10 minutes.
- The key is stored as a non-extractable signing key. The secret text you paste is never saved, and nothing can read it back, including this extension.
- Read-only: the only signed requests are GETs (account activity, balance). No orders, ever.
- Settings → **Remove key** deletes the key from the browser.

## For development

- Tests: `node tests/<name>.test.mjs` (Node 22.15+, no dependencies).
- Screenshots: `node tests/harness.mjs` renders pages in a throwaway Vivaldi profile. The current set lives in `../docs/shots`, outside this folder, because the live shots show real account data.
- Themes live in `dashboard/themes/<name>.css`, every rule under `:root[data-theme="<name>"]` except the token block, which also goes on `:host` because the panel loads the file into its shadow root; the panel's own materials for a theme are `content/themes/<name>.css` (`dev/panel-themes.html` shows all four side by side); `tests/shared.test.mjs` checks their contrast, including every heatmap shade. `dashboard.html?dev&theme=<name>&palette=pm` pins a theme and side palette for screenshots.
- Fonts: `fonts/` holds the themes' bundled fonts (Outfit, Manrope, JetBrains Mono, Barlow, Barlow Condensed; Latin only), declared in `dashboard/fonts.css`. All are under the SIL Open Font License; the license texts are `fonts/OFL-*.txt`.
- `dashboard.html?dev` renders made-up trades from `dev/dashboard-fixture.json` (rebuild it with `node dev/make-dashboard-fixture.mjs`). Variants: `?dev=stop`, `?dev=nokey`, `?dev=recoff`, `?dev=recpaused`.
- Harness extras: `--record` turns the recorder on, `--export <file>` saves everything recorded at the end of the run, `--frames <file>` logs the engine socket's frames.
