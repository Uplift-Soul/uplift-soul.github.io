#!/usr/bin/env python3
"""Build the INVST Gaming site into _site/.

Reads the published index files from the data host (Cloudflare R2), then writes:
  - the main pages from site/*.html, with header, footer, meta tags and a pre-rendered
    first view (so search engines and no-JS visitors see real content),
  - one page per game (/games/<slug>) and per publisher (/publishers/<slug>) from
    templates/, each with its headline numbers and a written summary baked in,
  - sitemap.xml, robots.txt, _redirects and _headers (Cloudflare Pages).
Live numbers and charts are then loaded by assets/v3.js from the data host.

Environment:
  SITE_ENV=production   real site: indexable, sitemap advertised. Anything else (the
                        default) is a preview: every page is noindex and robots.txt
                        disallows crawling, so previews never compete with the real site.
  INVST_DATA            data host (default https://data.invstgaming.co.uk), or a local
                        folder of the same files for offline/local builds: it is then
                        copied into _site/_localdata and the pages read it from there
Standard library only, so it runs on Cloudflare Pages without installing anything.
"""
import html
import json
import os
import re
import shutil
import sys
import time
import urllib.request
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "site")
TPL = os.path.join(ROOT, "templates")
OUT = os.path.join(ROOT, "_site")
DATA = os.environ.get("INVST_DATA", "https://data.invstgaming.co.uk").rstrip("/")
LOCAL_DATA = os.path.isdir(DATA)              # local dev only
PAGE_DATA = "/_localdata" if LOCAL_DATA else DATA
SITE = "https://invstgaming.co.uk"
PRODUCTION = os.environ.get("SITE_ENV") == "production"
ASSET_V = "1"                                   # bump with v3.css / v3.js changes
SLUG_OK = re.compile(r"[a-z0-9][a-z0-9-]{0,99}")  # never trust a slug from the data as a path

esc = lambda s: html.escape("" if s is None else str(s), quote=True)


def as_int(v):
    """numbers from the data are coerced before they reach any markup"""
    try:
        return int(v)
    except (TypeError, ValueError):
        return None


def as_float(v):
    try:
        f = float(v)
        return f if f == f else None
    except (TypeError, ValueError):
        return None


def fetch(path, tries=3):
    if LOCAL_DATA:
        with open(os.path.join(DATA, path.lstrip("/")), encoding="utf-8") as f:
            return json.load(f)
    req = urllib.request.Request(DATA + path, headers={"User-Agent": "invst-site-build"})
    for i in range(tries):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except Exception as e:
            if i == tries - 1:
                raise RuntimeError(f"fetch {path} failed: {e}") from e
            time.sleep(2 * (i + 1))


# ---------- formatting (mirrors v3.js) ----------
def compact(n):
    if n is None:
        return "—"
    a = abs(n)
    if a < 1000:
        return str(round(n))
    if a < 1e6:
        return (f"{n/1e3:.1f}" if a < 1e4 else f"{n/1e3:.0f}").removesuffix(".0") + "K"
    s = f"{n/1e6:.2f}" if a < 1e7 else f"{n/1e6:.1f}"
    return s.rstrip("0").rstrip(".") + "M"


def full(n):
    return "—" if n is None else f"{round(n):,}"


def pct_change(now, before):
    return None if not before or now is None else (now - before) / before * 100


def delta(p):
    if p is None:
        return '<span class="delta flat">—</span>'
    cls, arrow = ("up", "▲") if p > 0.05 else ("down", "▼") if p < -0.05 else ("flat", "■")
    return f'<span class="delta {cls}">{arrow} {abs(p):.1f}%</span>'


def nice_date(iso):
    if not iso:
        return None
    d = datetime.strptime(iso[:10], "%Y-%m-%d")
    return f"{d.day} {d.strftime('%b %Y')}"


# ---------- shell (mirrors headerHTML / footerHTML in v3.js) ----------
NAV = [("index", "Briefing", "/"), ("games", "Games", "/games"), ("publishers", "Publishers", "/publishers"),
       ("breakouts", "Breakouts", "/breakouts"), ("market", "Market", "/market"), ("methodology", "Methodology", "/methodology")]
VMARK = '<svg viewBox="0 0 38 42" overflow="visible" aria-hidden="true"><polyline points="5,8 16,36 33,3"/></svg>'


def header(active):
    links = "".join(f'<a href="{h}" class="{"on" if i == active else ""}">{l}</a>' for i, l, h in NAV)
    return f'''
  <header class="top"><div class="wrap">
    <a class="logo" href="/"><span>IN{VMARK}ST</span> <small>Gaming</small></a>
    <nav class="nav">{links}</nav>
    <div class="tools">
      <div class="fresh" id="fresh"><i></i><span>Updating…</span></div>
      <div class="search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input id="q" placeholder="Search games, publishers" autocomplete="off" aria-label="Search games and publishers"><div class="results" id="qres"></div></div>
      <button class="iconbtn" id="theme" aria-label="Switch light/dark theme" title="Switch light/dark theme"></button>
    </div>
  </div></header>'''


FOOTER = '''<footer class="site-foot"><div class="wrap"><div>INVST Gaming · Twitch market intelligence · data from the Twitch API and IGDB, sampled every 3 hours</div>
    <div><a href="/methodology">Methodology</a><a href="/privacy">Privacy</a><a href="mailto:invstgaming@gmail.com">Contact</a></div></div></footer>'''


def head_extra(path, title, desc, jsonld=None, noindex=False):
    url = SITE + path
    tags = [
        f'<meta name="description" content="{esc(desc)}">',
        f'<link rel="canonical" href="{esc(url)}">' if not noindex else "",
        '<meta name="theme-color" content="#0b0e0d">',
        f'<link rel="icon" type="image/svg+xml" href="/assets/favicon.svg">',
        f'<link rel="preconnect" href="{esc(PAGE_DATA)}" crossorigin>' if not LOCAL_DATA else "",
        '<meta property="og:type" content="website">',
        '<meta property="og:site_name" content="INVST Gaming">',
        f'<meta property="og:title" content="{esc(title)}">',
        f'<meta property="og:description" content="{esc(desc)}">',
        f'<meta property="og:url" content="{esc(url)}">',
        f'<meta property="og:image" content="{SITE}/assets/og.png">',
        '<meta name="twitter:card" content="summary_large_image">',
    ]
    if noindex or not PRODUCTION:
        tags.append('<meta name="robots" content="noindex, nofollow">')
    if jsonld:
        # any "<" inside a script block could end it or confuse the parser; escape them all
        tags.append('<script type="application/ld+json">' + json.dumps(jsonld).replace("<", "\\u003c") + "</script>")
    return "\n".join(t for t in tags if t) + "\n"


def render(src_html, *, active, path, title, desc, app_html=None, body_attrs="", jsonld=None, noindex=False):
    s = src_html
    s = re.sub(r"<title>.*?</title>", lambda m: f"<title>{esc(title)}</title>", s, count=1, flags=re.S)
    # the data host must be known before v3.js runs, so it goes first in <head>
    s = s.replace("<head>", f"<head>\n<script>window.INVST_DATA = {json.dumps(PAGE_DATA)};</script>", 1)
    s = s.replace("</head>", head_extra(path, title, desc, jsonld, noindex) + "</head>", 1)
    s = s.replace("<body>", f"<body{body_attrs}>" + header(active), 1)
    if app_html is not None:
        s, n = re.subn(r'(<main class="wrap" id="app">).*?(</main>)', lambda m: m.group(1) + app_html + m.group(2),
                       s, count=1, flags=re.S)
        assert n == 1, f"no app container in page for {path}"
    head, sep, tail = s.rpartition("</body>")
    assert sep, f"no </body> in page for {path}"
    s = head + FOOTER + "\n" + sep + tail
    return re.sub(r"\?v=1(?!\d)", f"?v={ASSET_V}", s)


def write(rel, text):
    p = os.path.join(OUT, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def crumbs_ld(items):
    return {"@type": "BreadcrumbList", "itemListElement": [
        {"@type": "ListItem", "position": i + 1, "name": n, "item": SITE + p} for i, (n, p) in enumerate(items)]}


# ---------- pre-rendered first views ----------
def tile(label, value, ctx=""):
    return f'<div class="card tile"><div class="label">{label}</div><div class="value">{value}</div><div class="ctx">{ctx}</div></div>'


def game_summary(g):
    name = g["name"]
    bits = []
    if g.get("viewers") is not None:
        bits.append(f"{name} had {full(g['viewers'])} concurrent viewers on Twitch in the latest snapshot"
                    + (f", ranking #{g['rank']} among all categories" if g.get("rank") else "") + ".")
    else:
        bits.append(f"{name} is outside Twitch's top 50 right now; it spent {as_int(g.get('days_in_top50')) or 0} of the last 90 days there.")
    if g.get("peak7"):
        ch = pct_change(g["peak7"], g.get("peak7_prev"))
        bits.append(f"Over the last 7 days its daily peak averaged {full(g['peak7'])} viewers"
                    + (f" ({'up' if ch > 0 else 'down'} {abs(ch):.0f}% on the week before)" if ch is not None else "") + ".")
    if g.get("publisher"):
        bits.append(f"Published by {g['publisher']}" + (f"; genre: {g['genre']}" if g.get("genre") else "") + ".")
    return " ".join(bits)


def game_ssr(g, pub_slug):
    pub = (f'<span>Publisher <b><a class="link" href="/publishers/{pub_slug}">{esc(g["publisher"])}</a></b></span>'
           if g.get("publisher") and pub_slug else
           f'<span>Publisher <b>{esc(g["publisher"])}</b></span>' if g.get("publisher") else
           '<span class="tag nongame">Non-game category</span>' if g.get("nongame") else "")
    meta = "".join(x for x in [
        pub,
        f'<span>Genre <b>{esc(g["genre"])}</b></span>' if g.get("genre") else "",
        f'<span>Released <b>{esc(nice_date(g.get("release_date")))}</b></span>' if g.get("release_date") else "",
        f'<span>Rank <b>#{g["rank"]}</b> on Twitch</span>' if g.get("rank") else "<span>Outside the top 50 right now</span>",
    ] if x)
    tiles = "".join([
        tile("Viewers now", compact(g.get("viewers")),
             delta(pct_change(g.get("viewers"), g.get("yesterday"))) + " vs this time yesterday" if g.get("viewers") is not None else "Not in the latest top 50"),
        tile("Avg daily peak, 7d", compact(g.get("peak7")), delta(pct_change(g.get("peak7"), g.get("peak7_prev"))) + " vs the 7 days before"),
        tile('Hours watched, 7d <span class="tag est">Est.</span>', compact(g.get("hours7_est")), "From 3-hourly snapshots"),
        tile("Top-10 streamer share", f'{g["top10_pct"]:.1f}%' if g.get("top10_pct") is not None else "—",
             "of viewers watch its 10 biggest channels"),
    ])
    return (f'<div class="phead"><div class="crumbs"><a href="/games">Games</a> › {esc(g["name"])}</div>'
            f'<h1>{esc(g["name"])}</h1><div class="meta">{meta}</div>'
            f'<p class="sub">{esc(game_summary(g))}</p></div>'
            f'<section class="grid g4">{tiles}</section>')


def pub_summary(p, games):
    top = ", ".join(g["name"] for g in games[:3])
    s = f"{p['name']} holds {p['share7']:.1f}% of tracked Twitch game viewing over the last 7 days"
    if p.get("rank"):
        s += f", ranking #{p['rank']} among publishers"
    s += f", with an average daily peak of {full(p.get('viewers7'))} viewers."
    if top:
        s += f" Its most-watched games: {top}."
    return s


def pub_ssr(p, games):
    ch = pct_change(p.get("viewers7"), p.get("viewers7_prev"))
    rows = "".join(
        f'<tr><td><div class="name"><a href="/games/{g["slug"]}">{esc(g["name"])}</a></div></td>'
        f'<td class="r">{full(g.get("viewers")) if g.get("viewers") is not None else "outside top 50"}</td></tr>'
        for g in games)
    tiles = "".join([
        tile("Attention share, 7 days", f'{p["share7"]:.1f}%', f'#{p["rank"]} of all publishers' if p.get("rank") else ""),
        tile("Average daily viewers, 7 days", compact(p.get("viewers7")), delta(ch) + " vs prior week"),
        tile("Tracked games", str(len(games)), ""),
        tile("Biggest game", esc(games[0]["name"]) if games else "—", ""),
    ])
    return (f'<div class="phead"><div class="crumbs"><a href="/publishers">Publishers</a> › {esc(p["name"])}</div>'
            f'<h1>{esc(p["name"])}</h1><p class="sub">{esc(pub_summary(p, games))}</p></div>'
            f'<section class="grid g4">{tiles}</section>'
            f'<section class="section card"><h2>Games</h2><table class="t"><tbody>{rows}</tbody></table></section>')


def list_ssr(h1, sub, head, rows):
    return (f'<div class="phead"><h1>{esc(h1)}</h1><p class="sub">{esc(sub)}</p></div>'
            f'<div class="card flush"><div class="tbl-wrap"><table class="t"><thead><tr>{head}</tr></thead>'
            f'<tbody>{rows}</tbody></table></div></div>')


def intro_ssr(h1, sub):
    return f'<div class="phead"><h1>{esc(h1)}</h1><p class="sub">{esc(sub)}</p></div><div class="skel" style="height:240px"></div>'


# ---------- main ----------
def main():
    t0 = time.time()
    games_idx = fetch("/entities/games.json")
    pubs_idx = fetch("/entities/publishers.json")
    games, pubs, seen = [], [], set()
    for g in games_idx.get("games", []) or []:
        if not isinstance(g, dict) or not isinstance(g.get("name"), str) or not SLUG_OK.fullmatch(g.get("slug") or ""):
            continue
        if g["slug"] in seen:          # duplicate slug: keep the first (higher-ranked) one
            continue
        seen.add(g["slug"])
        g = dict(g, rank=as_int(g.get("rank")), viewers=as_int(g.get("viewers")), yesterday=as_int(g.get("yesterday")),
                 peak7=as_int(g.get("peak7")), peak7_prev=as_int(g.get("peak7_prev")), hours7_est=as_int(g.get("hours7_est")),
                 top10_pct=as_float(g.get("top10_pct")), days_in_top50=as_int(g.get("days_in_top50")),
                 publisher=g.get("publisher") if isinstance(g.get("publisher"), str) else None,
                 genre=g.get("genre") if isinstance(g.get("genre"), str) else None,
                 release_date=g.get("release_date") if isinstance(g.get("release_date"), str) else None)
        games.append(g)
    seen = set()
    for p in pubs_idx.get("publishers", []) or []:
        if (not isinstance(p, dict) or not isinstance(p.get("name"), str) or not SLUG_OK.fullmatch(p.get("slug") or "")
                or as_float(p.get("share7")) is None or p["slug"] in seen):
            continue
        seen.add(p["slug"])
        pubs.append(dict(p, rank=as_int(p.get("rank")), share7=as_float(p.get("share7")),
                         viewers7=as_int(p.get("viewers7")), viewers7_prev=as_int(p.get("viewers7_prev"))))
    if len(games) < 20 or len(pubs) < 5:
        # a near-empty index means something upstream broke; don't publish a gutted site
        sys.exit(f"refusing to build: only {len(games)} games / {len(pubs)} publishers in the data")
    lastmod = (games_idx.get("generated_at") or datetime.now(timezone.utc).isoformat())[:10]
    pub_slug = {p["name"]: p["slug"] for p in pubs}

    shutil.rmtree(OUT, ignore_errors=True)
    shutil.copytree(os.path.join(SRC, "assets"), os.path.join(OUT, "assets"))
    if LOCAL_DATA:
        shutil.copytree(DATA, os.path.join(OUT, "_localdata"))
    og = os.path.join(ROOT, "assets", "og.png")
    if os.path.exists(og):
        shutil.copy(og, os.path.join(OUT, "assets", "og.png"))

    org = {"@type": "Organization", "@id": SITE + "/#org", "name": "INVST Gaming", "url": SITE + "/"}

    # main pages
    top = [g for g in games if g.get("viewers") is not None and not g.get("nongame")][:10]
    pages = {
        "index.html": ("index", "/", "Twitch Market Briefing: Viewership, Publishers & Breakouts | INVST Gaming",
                       "Daily briefing on the Twitch games market: most-watched games, publisher attention share and new releases breaking into the top 50. Updated every 3 hours.",
                       list_ssr("The Twitch market today", "The most-watched games on Twitch right now.",
                                "<th>Game</th><th class=\"r\">Viewers</th>",
                                "".join(f'<tr><td><a href="/games/{g["slug"]}">{esc(g["name"])}</a></td><td class="r">{full(g["viewers"])}</td></tr>' for g in top))),
        "games.html": ("games", "/games", "Twitch Games Ranked by Viewers | INVST Gaming",
                       f"Every game in Twitch's top 50: live viewers, 7-day peaks, estimated hours watched, publisher and genre. {len(games)} games tracked.",
                       list_ssr("Games on Twitch", "Every category in the latest top 50, ranked by concurrent viewers.",
                                "<th>Game</th><th>Publisher</th><th>Genre</th><th class=\"r\">Viewers now</th>",
                                "".join(f'<tr><td><div class="name"><a href="/games/{g["slug"]}">{esc(g["name"])}</a></div></td>'
                                        f'<td class="sec">{esc(g.get("publisher") or "—")}</td><td class="sec">{esc(g.get("genre") or "—")}</td>'
                                        f'<td class="r">{full(g.get("viewers"))}</td></tr>' for g in games))),
        "publishers.html": ("publishers", "/publishers", "Twitch Publisher Attention Share | INVST Gaming",
                            "Which game publishers own the most Twitch viewing: 7-day attention share, weekly gainers and losers, and every publisher's games.",
                            list_ssr("Publisher attention share", "Each publisher's share of all tracked game viewers over the last 7 days.",
                                     "<th>#</th><th>Publisher</th><th class=\"r\">Share, 7d</th>",
                                     "".join(f'<tr><td class="rank">{p.get("rank") or "—"}</td><td><a href="/publishers/{p["slug"]}">{esc(p["name"])}</a></td>'
                                             f'<td class="r">{p["share7"]:.1f}%</td></tr>' for p in pubs))),
        "breakouts.html": ("breakouts", "/breakouts", "New Game Breakouts on Twitch | INVST Gaming",
                           "New releases breaking into Twitch's top 50, tracked week by week from launch: launch curves, survival rate and every drafted game.",
                           intro_ssr("New releases breaking into the top 50", "Games released in the last 12 months that enter Twitch's top 50 for the first time, followed week by week.")),
        "market.html": ("market", "/market", "Twitch Market Trends: Viewership, Genres & Rankings | INVST Gaming",
                        "How Twitch viewing is spread across categories and genres, how concentrated it is, and how rankings have shifted since 2024.",
                        intro_ssr("The Twitch market", "How viewing is spread across Twitch's top categories and genres, and how it has shifted since 2024.")),
        "methodology.html": ("methodology", "/methodology", "Methodology: How INVST Gaming Measures Twitch | INVST Gaming",
                             "What every INVST Gaming number means: concurrent viewers, daily peak, estimated hours watched, attention share and breakouts.",
                             None),
        "privacy.html": ("", "/privacy", "Privacy Policy | INVST Gaming",
                         "How INVST Gaming handles your data: no accounts, no ads, no cookies.", None),
    }
    for fname, (active, path, title, desc, ssr) in pages.items():
        ld = {"@context": "https://schema.org", "@graph": [org, {"@type": "WebPage", "url": SITE + path, "name": title, "description": desc}]}
        write(fname, render(read(os.path.join(SRC, fname)), active=active, path=path, title=title, desc=desc, app_html=ssr, jsonld=ld))

    # game pages
    tpl = read(os.path.join(TPL, "game.html"))
    for g in games:
        path = f"/games/{g['slug']}"
        title = f"{g['name']} Twitch Viewership & Stats | INVST Gaming"
        desc = game_summary(g)[:300]
        ld = {"@context": "https://schema.org", "@graph": [org,
              crumbs_ld([("Games", "/games"), (g["name"], path)]),
              {"@type": "Dataset", "name": f"{g['name']} Twitch viewership", "description": desc,
               "url": SITE + path, "creator": {"@id": SITE + "/#org"}, "isAccessibleForFree": True,
               "variableMeasured": ["Concurrent viewers", "Daily peak viewers", "Estimated hours watched"]}]}
        write(f"games/{g['slug']}.html", render(tpl, active="games", path=path, title=title, desc=desc,
              app_html=game_ssr(g, pub_slug.get(g.get("publisher"))), body_attrs=f' data-slug="{g["slug"]}"', jsonld=ld))

    # publisher pages
    tpl = read(os.path.join(TPL, "publisher.html"))
    for p in pubs:
        its = [g for g in games if g.get("publisher") == p["name"]]
        path = f"/publishers/{p['slug']}"
        title = f"{p['name']} Twitch Attention Share & Games | INVST Gaming"
        desc = pub_summary(p, its)[:300]
        ld = {"@context": "https://schema.org", "@graph": [org, crumbs_ld([("Publishers", "/publishers"), (p["name"], path)]),
              {"@type": "WebPage", "url": SITE + path, "name": title, "description": desc}]}
        write(f"publishers/{p['slug']}.html", render(tpl, active="publishers", path=path, title=title, desc=desc,
              app_html=pub_ssr(p, its), body_attrs=f' data-slug="{p["slug"]}"', jsonld=ld))

    # 404
    nf = ('<div class="phead"><h1>Page not found</h1><p class="sub">That page doesn\'t exist, or the game has dropped out of '
          'the tracked top 50. Try <a class="link" href="/games">all games</a> or <a class="link" href="/publishers">publishers</a>.</p></div>')
    write("404.html", render(read(os.path.join(SRC, "404.html")), active="", path="/404", title="Page not found | INVST Gaming",
                             desc="Page not found.", app_html=nf, noindex=True))

    # sitemap: only advertise real pages
    urls = [("/", "hourly"), ("/games", "hourly"), ("/publishers", "daily"), ("/breakouts", "daily"),
            ("/market", "daily"), ("/methodology", "monthly"), ("/privacy", "yearly")]
    urls += [(f"/games/{g['slug']}", "daily") for g in games] + [(f"/publishers/{p['slug']}", "daily") for p in pubs]
    write("sitemap.xml", '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
          + "".join(f"  <url><loc>{SITE}{u}</loc><lastmod>{lastmod}</lastmod><changefreq>{c}</changefreq></url>\n" for u, c in urls)
          + "</urlset>\n")
    write("robots.txt", f"User-agent: *\nAllow: /\n\nSitemap: {SITE}/sitemap.xml\n" if PRODUCTION else "User-agent: *\nDisallow: /\n")

    # Cloudflare Pages: permanent redirects from the v2 URLs, and cache/security headers
    write("_redirects", "\n".join([
        "/live /games 301", "/live.html /games 301",
        "/trending /breakouts 301", "/trending.html /breakouts 301",
        "/historical /market 301", "/historical.html /market 301",
        "/game.html /games 301", "/publisher.html /publishers 301",
    ]) + "\n")
    write("_headers", "\n".join([
        "/*", "  X-Content-Type-Options: nosniff", "  Referrer-Policy: strict-origin-when-cross-origin",
        "  Permissions-Policy: camera=(), microphone=(), geolocation=()",
        "" if PRODUCTION else "  X-Robots-Tag: noindex, nofollow",
        "/assets/*", "  Cache-Control: public, max-age=3600",
    ]) + "\n")

    print(f"Built {'PRODUCTION' if PRODUCTION else 'PREVIEW'} site: {len(pages)} pages, {len(games)} games, "
          f"{len(pubs)} publishers, data {games_idx.get('generated_at')}, in {time.time() - t0:.1f}s -> {OUT}")


if __name__ == "__main__":
    main()
