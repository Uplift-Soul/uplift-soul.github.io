# INVST Gaming

**Twitch category intelligence — live viewership, audience concentration, and historical trends.**

🔗 **Live:** https://invstgaming.co.uk

INVST Gaming tracks the top categories (games) on Twitch: who's being watched right
now, how top-heavy each category is, and how viewership has shifted over time. A
Raspberry Pi collects snapshots every ~3 hours and publishes them as JSON to a static
site on GitHub Pages.

## Pages

- **Overview** (`/`) — a landing hub: a short intro plus quick-link cards to each page
  (each with a live teaser stat), then the headline KPIs, a per-category viewership trend
  (daily peak, 7-day smoothed), and top-10 concentration over time.
- **Live** (`/live`) — the latest snapshot's top categories (ranked by Twitch), the
  streamers behind each, and a *fragility* ranking (how much a category leans on its
  top 10 streamers).
- **Trending** (`/trending`) — the **Breakout Tracker**: newly released games (per IGDB,
  shipped in the last ~12 months) breaking into the top 50 for the first time. Each week
  drafts that week's top new entrants and then follows them week by week, so you can see
  whether each one keeps climbing or fades out.
- **Publishers** (`/publishers`) — **attention share**: which game publishers and
  franchises own the most tracked Twitch viewers (7-day average daily peak), plus the
  biggest weekly gainers and losers. Each game is attributed to one publisher (via IGDB),
  non-game categories excluded.
- **Historical** (`/historical`) — category rank changes month to month, and the
  biggest viewership risers/fallers (current month-to-date vs the same dates two
  years earlier).

## Architecture

```
Twitch Helix API
      │  every ~3h (cron on a Raspberry Pi)
      ▼
  collector ──► PostgreSQL ──► publish.py ──► *.json on the `data` branch
                                              │  (latest copy only, replaced each run)
                                              ▼
              main (site code) + data ──► GitHub Pages (Actions) ──► invstgaming.co.uk
```

- A **collector** queries Twitch's Helix API (top 50 categories + their streams) and
  writes snapshots into **PostgreSQL** on the Pi.
- **`publish.py`** reads the database and emits the JSON the frontend consumes. It
  replaces the `data` branch with a single fresh commit (no history is kept) and then
  triggers the deploy, which combines the site code on `main` with that branch.
- The **frontend** is vanilla HTML/CSS/JS (no build step) plus Chart.js. It fetches
  the JSON and auto-refreshes every 90 seconds (paused while the tab is hidden).
- **Deployment** is a GitHub Actions workflow (`.github/workflows/deploy.yml`) with
  `cancel-in-progress`. It runs on pushes to `main` and when the Pi triggers it after
  each data update, so frequent updates never jam the deploy queue.

> The collector and `publish.py` run only on the Pi and are **gitignored** (they hold
> database/API credentials), so they are not part of this repository.

## Data & methodology

- **Everything is concurrent viewers.** Twitch's API reports how many people are
  watching at the moment of each snapshot — there is no "hours watched" or unique-
  viewer figure.
- **Trends and movers use the daily _peak_** (the busiest moment each day), not a flat
  average. The pre-2026 archive only sampled ~09:00–23:00 while the live feed samples
  24/7, so a daily average makes the live era read artificially low. Both eras
  reliably capture the evening peak, so peak-to-peak is a fair comparison.
- **Concentration / fragility** is a ratio: a category's top-10 streamers' viewers ÷
  its total viewers.
- **New entrants (Breakout Tracker)** use game **release dates from IGDB** (Twitch's own
  game database, queried with the same Twitch credentials). A "new entrant" is a game
  released within the last ~12 months that breaks into the top 50 *and* wasn't already
  present when live collection began — which keeps perennials and annual franchises out
  automatically. Each week's top new entrants are then tracked forward by their weekly
  average daily peak. Release dates are looked up once and cached.
- The collector captures the **top 50 categories** per snapshot; the dashboard
  surfaces the top 20.

## Tech stack

- **Frontend:** HTML, CSS, vanilla JS, [Chart.js](https://www.chartjs.org/) (+ date-fns
  adapter), hosted on GitHub Pages.
- **Backend (on the Pi):** Python (`requests`, `psycopg2`), PostgreSQL, cron.
- **Data sources:** Twitch Helix API (snapshots) + [IGDB](https://www.igdb.com/) (game
  release dates, via the shared Twitch OAuth credentials).

## Repository structure

```
.
├── index.html            # Overview
├── live.html             # Live
├── trending.html         # Trending (Breakout Tracker)
├── publishers.html       # Publishers (attention share)
├── historical.html       # Historical
├── 404.html              # not-found page (absolute asset paths — served at any depth)
├── assets/               # css · js · images
│   ├── style.css
│   ├── common.js
│   ├── favicon.svg
│   └── og.png
├── .github/workflows/    # deploy.yml (Pages deploy) · freshness.yml (stale-data alarm)
├── robots.txt · sitemap.xml
├── CNAME                 # custom domain
├── CHANGELOG.md          # release notes (mirrored as git tags)
├── LICENSE
└── README.md
```

## Local development

It's a static site. The data isn't in `main`, so fetch the latest copy from the `data`
branch first (the files are gitignored), then serve the folder:

```bash
git fetch origin data
for f in $(git ls-tree --name-only origin/data); do git show origin/data:$f > $f; done
python -m http.server 8000
# open http://localhost:8000
```

Clean URLs (`/live`, `/trending`, `/publishers`, `/historical`) are a GitHub Pages feature;
locally use the `.html` form (`/live.html`).

## Conventions

- **Clean URLs** — link internally without `.html` (`/live`, not `live.html`). A new
  page must link clean *and* be registered in the `common.js` command palette.
- **Cache busting** — bump the `?v=N` query on `assets/style.css` / `assets/common.js`
  on every page (including `404.html`) whenever they change.
- **Dates** — date-only strings from the JSON (`"2026-10-01"`) are UTC midnight; format
  them with `timeZone:"UTC"` or visitors west of GMT see the previous day/month.
- **Deploy** — every push to `main` triggers the Pages Actions workflow; the Pi also
  triggers it (workflow_dispatch) after each data update.

## License

The **code** in this repository is [MIT](LICENSE) © 2026 Upliftsoul.

The **data and analysis** published on invstgaming.co.uk (the figures, rankings,
breakout cohorts and attention-share results) are © INVST Gaming, all rights reserved —
they may not be copied, republished or resold without permission.

---

Contact: invstgaming@gmail.com
