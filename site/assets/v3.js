/* INVST Gaming v3 core.
   Loads the published JSON from the data host (Cloudflare R2), builds the game/publisher
   model, and provides the shell, charts, tables and helpers every page uses.
   Pages are pre-rendered by tools/build.py; this script brings them to life with the
   latest numbers. It never invents data: anything missing is shown as missing. */

/* ---------- theme (runs before paint) ---------- */
(function(){
  const t = new URLSearchParams(location.search).get("theme") || localStorage.getItem("v3-theme") || "dark";
  document.documentElement.setAttribute("data-theme", t);
})();

const V3 = (() => {

/* ---------- formatting ---------- */
const compact = n => {
  if (n == null || !isFinite(n)) return "—";
  const a = Math.abs(n);
  if (a < 1000) return String(Math.round(n));
  if (a < 1e6) return (n/1e3).toFixed(a < 1e4 ? 1 : 0).replace(/\.0$/,"") + "K";
  return (n/1e6).toFixed(a < 1e7 ? 2 : 1).replace(/\.?0+$/,"") + "M";
};
const full = n => (n == null || !isFinite(n)) ? "—" : Math.round(n).toLocaleString("en-GB");
const pct = (n, d=1) => (n == null || !isFinite(n)) ? "—" : n.toFixed(d) + "%";
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const change = (now, before) => (before == null || !before || now == null) ? null : (now - before) / before * 100;
function delta(p, {suffix="", invert=false, abs=null} = {}){
  if (p == null || !isFinite(p)) return `<span class="delta flat">—</span>`;
  const up = p > 0.05, down = p < -0.05;
  const cls = up ? (invert ? "down" : "up") : down ? (invert ? "up" : "down") : "flat";
  const arrow = up ? "▲" : down ? "▼" : "■";
  const txt = abs != null ? abs : Math.abs(p).toFixed(1) + "%";
  return `<span class="delta ${cls}" aria-label="${up?"up":down?"down":"flat"} ${txt}">${arrow} ${txt}${suffix}</span>`;
}
const DAY = 864e5;
const parseDay = s => !s ? NaN : Date.parse(s.length === 10 ? s + "T00:00:00Z" : s);
/* numbers from the data are coerced, so a malformed value can never reach the markup */
const num = v => (v == null || v === "" || !isFinite(Number(v))) ? null : Number(v);
const SLUG_OK = /^[a-z0-9][a-z0-9-]{0,99}$/;
const fmtDate = (t, o={day:"numeric", month:"short", year:"numeric"}) => new Date(t).toLocaleDateString("en-GB", {...o, timeZone:"UTC"});
const fmtMonth = t => new Date(t).toLocaleDateString("en-GB", {month:"short", year:"2-digit", timeZone:"UTC"});
const slug = s => s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g,"").trim().replace(/[\s_]+/g,"-");
/* data host; pages and data live on different origins (R2 CORS allows the site) */
const DATA = (window.INVST_DATA || "https://data.invstgaming.co.uk").replace(/\/$/, "");
/* entity URLs come from the published slugs; a game without its own page links to a
   filtered Games list instead, so every name still leads somewhere useful */
const GHREF = new Map(), PHREF = new Map();
const gameHref = n => GHREF.get(n) || "/games?q=" + encodeURIComponent(n);
const pubHref = n => PHREF.get(n) || "/publishers";
const gameLink = (n, cls="") => `<a class="${cls}" href="${esc(gameHref(n))}">${esc(n)}</a>`;
const pubLink = (n, cls="") => n ? `<a class="${cls}" href="${esc(pubHref(n))}">${esc(n)}</a>` : `<span class="faint">Unknown</span>`;
const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

const NON_GAME = new Set(["Just Chatting","IRL","Always On","ASMR","Music","Art","DJs","Slots","Virtual Casino",
  "Special Events","I'm Only Sleeping","Animals, Aquariums, and Zoos","Retro","Pools, Hot Tubs, and Beaches","Fast53","Dumpster Gang"]);

/* ---------- glossary (ⓘ tooltips; full text lives on Methodology) ---------- */
const GLOSS = {
  now: "Concurrent viewers in the latest snapshot (taken every 3 hours). Only streams with 5+ viewers count.",
  peak: "Daily peak = the busiest snapshot of each day. We compare peaks, not averages, so the 2024–25 archive and the 24/7 live feed line up fairly.",
  hours: "Estimated hours watched = viewers in each 3-hourly snapshot × 3 hours, summed. An estimate: Twitch doesn't publish hours watched.",
  top10: "Share of a game's viewers watching its 10 biggest streamers. High = the audience depends on a few channels.",
  share: "A publisher's share of all tracked game viewers, using the 7-day average of daily peaks. Non-game categories are excluded.",
  breakout: "A game released in the last 12 months (per IGDB) that enters the top 50 for the first time.",
  rank: "Position among all Twitch categories in the latest snapshot.",
};
const info = key => `<span class="info" tabindex="0" aria-label="What is this?">i<span class="tip">${esc(GLOSS[key])}<em><a href="/methodology#${key}">How we measure →</a></em></span></span>`;
const sampleTag = () => "";   /* production never shows placeholder data */
const estTag = `<span class="tag est" title="Estimated from 3-hourly snapshots">Est.</span>`;

/* ---------- data model ---------- */
let MODEL = null;
async function load(){
  if (MODEL) return MODEL;
  const get = n => fetch(`${DATA}/${n}.json`).then(r => r.ok ? r.json() : {}).catch(() => ({}));
  const [live, ov, hist, tr, pub, eg, ep] = await Promise.all(["live","overview","history","trending","publishers",
    "entities/games","entities/publishers"].map(get));
  const asOfRaw = parseDay(live.latest_snapshot || ov.latest_snapshot || eg.latest_snapshot);
  const asOf = isFinite(asOfRaw) ? asOfRaw : null;   /* null = data unavailable; never pretend it's fresh */
  const dayAgo = live.day_ago || (live.previous || {}).day_ago || {};
  const yday = dayAgo.by_category || {};
  const hasEntities = !!(eg.games && eg.games.length);
  const games = new Map();
  const ensure = name => {
    if (!games.has(name)) games.set(name, {name, slug:slug(name), nongame:NON_GAME.has(name), publisher:null,
      rank:null, now:null, yday:yday[name] ?? null, top10:null, streamers:[], released:null, breakout:null, daily:null, dailySample:false});
    return games.get(name);
  };
  /* entity index from the Pi (real publisher, genre, release, 7-day peaks, hours, 30-day spark) */
  const sparkDays = (eg.spark_days || []).map(parseDay);
  (eg.games || []).filter(r => typeof r?.name === "string" && SLUG_OK.test(r.slug || "")).forEach(r => Object.assign(ensure(r.name), {
    slug:r.slug, nongame:!!r.nongame, publisher:typeof r.publisher === "string" ? r.publisher : null,
    genre:r.genre || null, released:r.release_date || null, rank:num(r.rank), now:num(r.viewers), yday:num(r.yesterday),
    top10:num(r.top10_pct), peak7:num(r.peak7), peak7prev:num(r.peak7_prev), hours7:num(r.hours7_est),
    daysIn:num(r.days_in_top50), hasPage:true,
    spark:(r.spark || []).map((v,i) => [sparkDays[i], num(v)]).filter(p => p[1] != null && isFinite(p[0]))}));
  (live.current || []).filter(c => typeof c?.category === "string").forEach(c =>
    Object.assign(ensure(c.category), {rank:num(c.rank), now:num(c.viewership), top10:num(c.top10_pct)}));
  Object.entries(live.streamers || {}).forEach(([k, list]) => { ensure(k).streamers = (list || []).map(x => ({
    rank:num(x.rank), name:String(x.name ?? ""), viewers:num(x.viewers), share_pct:num(x.share_pct) ?? 0})); });
  for (const g of games.values()) if (g.hasPage) GHREF.set(g.name, "/games/" + g.slug);

  const bo = (tr.breakout || {});
  bo.cohort = (bo.cohort || []).filter(m => typeof m?.category === "string").map(m => ({...m, series:m.series || []}));
  bo.cohort.forEach(m => { const g = ensure(m.category); g.breakout = m; g.released ||= m.release_date; });

  /* daily peaks: long history from the overview trend where present, else the entity
     30-day spark. Game pages swap in the full 90-day file. */
  const byCat = {};
  (ov.trend || []).forEach(r => (byCat[r.category] ||= []).push([parseDay(r.day), r.viewership]));
  for (const g of games.values()){
    if (byCat[g.name]) { g.daily = byCat[g.name].sort((a,b) => a[0]-b[0]); g.longHist = true; }
    else g.daily = g.spark || [];
  }
  /* rank history (monthly) */
  const rk = (hist.rankings || {});
  const months = (rk.months || []).map(parseDay);
  (rk.series || []).forEach(s => { if (games.has(s.category)) games.get(s.category).rankHist = s.rank.map((r,i) => [months[i], r]).filter(p => p[1] != null); });

  /* publishers */
  const P = (pub.publishers || {});
  const pubs = new Map();
  const gamesOf = name => [...games.values()].filter(g => g.publisher === name).sort((a,b) => (b.now||0) - (a.now||0)).map(g => g.name);
  (ep.publishers || []).filter(p => typeof p?.name === "string" && SLUG_OK.test(p.slug || "")).forEach(p => {
    const v7 = num(p.viewers7), v7p = num(p.viewers7_prev);
    const logo = /^https:\/\/images\.igdb\.com\//.test(p.logo || "") ? p.logo : null;
    pubs.set(p.name, {name:p.name, slug:p.slug, logo, pos:num(p.rank), share:num(p.share7),
      viewers:v7, viewersPrev:v7p, dropped:!!p.dropped, games:gamesOf(p.name),
      wkChange:v7 != null && v7p != null ? v7 - v7p : null, wkPct:v7 != null && v7p ? (v7 - v7p) / v7p * 100 : null});
    PHREF.set(p.name, "/publishers/" + p.slug);
  });

  MODEL = {asOf, live, ov, hist, tr, pub, games, pubs, breakout:bo, hasEntities, genres:eg.genres || [],
    gainers:P.publishers?.gainers || [], fallers:P.publishers?.fallers || [], franchises:P.franchises?.standings || [],
    movers:hist.movers || {}, rankings:rk, concentration:ov.concentration || {}, dayAgo};
  return MODEL;
}

/* per-entity detail files (90 daily points + monthly history), fetched on the entity's page */
const getJSON = u => fetch(u).then(r => r.ok ? r.json() : null).catch(() => null);
async function loadGame(m, g){
  if (!m.hasEntities || !g?.hasPage) return g;
  const d = await getJSON(`${DATA}/entities/games/${g.slug}.json`);
  if (!d) return g;
  g.daily = [...(d.monthly || []), ...(d.daily || [])].map(([t,v]) => [parseDay(t), num(v)]).filter(p => isFinite(p[0]) && p[1] != null);
  g.dailySample = false; g.detail = true;
  g.rankHist = (d.rank_monthly || []).map(([t,r]) => [parseDay(t), num(r)]).filter(p => isFinite(p[0]) && p[1] != null);
  Object.assign(g, {hours:{d7:num(d.hours_est?.d7), d30:num(d.hours_est?.d30)}, genres:(d.genres || []).map(String),
    genre:d.genre || g.genre, franchise:d.franchise || null});
  return g;
}
async function loadPublisher(m, p){
  if (!m.hasEntities || !p?.slug) return p;
  const d = await getJSON(`${DATA}/entities/publishers/${p.slug}.json`);
  if (d) p.shareDaily = (d.share_daily || []).map(([t,v]) => [parseDay(t), num(v)]).filter(p => isFinite(p[0]) && p[1] != null);
  return p;
}

/* ---------- shell ---------- */
const NAV = [["index","Briefing","/"],["games","Games","/games"],["publishers","Publishers","/publishers"],
  ["breakouts","Breakouts","/breakouts"],["market","Market","/market"],["methodology","Methodology","/methodology"]];
const VMARK = `<svg viewBox="0 0 38 42" overflow="visible" aria-hidden="true"><polyline points="5,8 16,36 33,3"/></svg>`;

/* header + footer markup; build.py writes the same into every page so links are crawlable,
   and shell() only injects them if a page doesn't already have them */
const headerHTML = active => `
  <header class="top"><div class="wrap">
    <a class="logo" href="/"><span>IN${VMARK}ST</span> <small>Gaming</small></a>
    <nav class="nav">${NAV.map(([id,l,h]) => `<a href="${h}" class="${id===active?"on":""}">${l}</a>`).join("")}</nav>
    <div class="tools">
      <div class="fresh" id="fresh"><i></i><span>Updating…</span></div>
      <div class="search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input id="q" placeholder="Search games, publishers" autocomplete="off" aria-label="Search games and publishers"><div class="results" id="qres"></div></div>
      <button class="iconbtn" id="theme" aria-label="Switch light/dark theme" title="Switch light/dark theme"></button>
    </div>
  </div></header>`;
const footerHTML = () => `<footer class="site-foot"><div class="wrap"><div>INVST Gaming · Twitch market intelligence · data from the Twitch API and IGDB, sampled every 3 hours</div>
    <div><a href="/methodology">Methodology</a><a href="/privacy">Privacy</a><a href="mailto:invstgaming@gmail.com">Contact</a></div></div></footer>`;

function shell(active){
  if (!document.querySelector("header.top")) document.body.insertAdjacentHTML("afterbegin", headerHTML(active));
  if (!document.querySelector("footer.site-foot")) document.body.insertAdjacentHTML("beforeend", footerHTML());

  const btn = document.getElementById("theme");
  const icon = () => btn.innerHTML = document.documentElement.dataset.theme === "dark"
    ? `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>`
    : `<svg viewBox="0 0 24 24"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>`;
  icon();
  btn.onclick = () => {
    const t = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = t; localStorage.setItem("v3-theme", t); icon(); redrawAll();
  };
}
function setFresh(m){
  const el = document.getElementById("fresh");
  if (m.asOf == null){ if (el) el.innerHTML = `<i style="background:var(--down)"></i><span>Data unavailable</span>`; return; }
  const h = Math.max(0, Math.round((Date.now() - m.asOf) / 36e5));
  if (el){ el.innerHTML = `<i></i><span>Updated ${h < 1 ? "<1h" : h + "h"} ago</span>`; el.title = `Latest snapshot: ${fmtDate(m.asOf)} ${new Date(m.asOf).toISOString().slice(11,16)} UTC`; }
}
function wireSearch(m){
  const q = document.getElementById("q"), res = document.getElementById("qres");
  const idx = [...[...m.games.values()].map(g => ({n:g.name, k:g.nongame ? "Category" : "Game", h:gameHref(g.name)})),
               ...[...m.pubs.values()].map(p => ({n:p.name, k:"Publisher", h:pubHref(p.name)}))];
  let sel = 0, hits = [];
  const show = () => {
    const s = q.value.trim().toLowerCase();
    hits = s ? idx.filter(i => i.n.toLowerCase().includes(s)).slice(0, 8) : [];
    sel = 0;
    res.innerHTML = hits.map((i,k) => `<a href="${esc(i.h)}" class="${k===0?"sel":""}">${esc(i.n)}<small>${i.k}</small></a>`).join("") || (s ? `<div class="faint" style="padding:8px 10px">No match</div>` : "");
    res.classList.toggle("open", !!s);
  };
  q.addEventListener("input", show);
  q.addEventListener("keydown", e => {
    if (e.key === "Enter" && hits[sel]) location.href = hits[sel].h;
    if (e.key === "ArrowDown" || e.key === "ArrowUp"){ e.preventDefault(); sel = (sel + (e.key==="ArrowDown"?1:-1) + hits.length) % hits.length;
      [...res.children].forEach((a,k) => a.classList.toggle("sel", k===sel)); }
    if (e.key === "Escape"){ q.value = ""; show(); q.blur(); }
  });
  document.addEventListener("click", e => { if (!e.target.closest(".search")) res.classList.remove("open"); });
  document.addEventListener("keydown", e => { if ((e.key === "/" || (e.key === "k" && (e.ctrlKey||e.metaKey))) && document.activeElement !== q){ e.preventDefault(); q.focus(); } });
}
document.addEventListener("click", e => {
  const row = e.target.closest("[data-h]");
  if (!row || e.target.closest("a, button, input, select")) return;
  const h = row.getAttribute("data-h");
  if (h && h.startsWith("/")) location.href = h;   /* only ever same-site paths */
});
async function page(active, render){
  document.addEventListener("DOMContentLoaded", async () => {
    shell(active);
    const m = await load();
    setFresh(m); wireSearch(m);
    render(m, document.getElementById("app"));
  });
}

/* ---------- charts ---------- */
const CHARTS = new Set();
function redrawAll(){ CHARTS.forEach(el => el.isConnected ? el._draw() : CHARTS.delete(el)); }
let rT; addEventListener("resize", () => { clearTimeout(rT); rT = setTimeout(redrawAll, 120); });

function niceTicks(lo, hi, n=4){
  const span = hi - lo || 1, step0 = span / n, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1,2,2.5,5,10].map(k => k*mag).find(s => s >= step0);
  const out = []; let v = Math.floor(lo/step)*step;
  for (; v < hi - 1e-9; v += step) out.push(+v.toFixed(10));
  out.push(+v.toFixed(10));
  return out;
}
/* line chart: o = {series:[{name, color:'--s1', pts:[[x,y]], dash}], height, xType:'time'|'num', fmtX, fmtY, gap, invert, yMin, label:'end'|'none', unit} */
function lineChart(el, o){
  el.classList.add("chart");
  CHARTS.add(el);
  el._o = o;
  el._draw = () => drawLine(el, el._o);
  el._draw();
}
function drawLine(el, o){
  const W = Math.max(280, el.clientWidth), H = o.height || 280;
  const ser = o.series.filter(s => s.pts.length);
  const lab = o.label !== "none" && ser.length <= 4;
  const m = {t:12, r:lab ? 64 : 14, b:28, l:50};
  const xs = ser.flatMap(s => s.pts.map(p => p[0])), ys = ser.flatMap(s => s.pts.map(p => p[1]));
  if (!xs.length){ el.innerHTML = `<div class="faint" style="padding:40px;text-align:center">No data</div>`; return; }
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  let y0 = o.invert ? 1 : (o.yMin ?? 0), y1 = Math.max(...ys);
  if (o.invert) y1 = Math.max(10, Math.ceil(y1/10)*10);
  let yt;
  if (o.log){
    const lo = Math.max(1, Math.min(...ys.filter(v => v > 0)));
    y0 = 10 ** Math.floor(Math.log10(lo)); y1 = 10 ** Math.ceil(Math.log10(y1));
    yt = []; for (let v = y0; v <= y1; v *= 10) yt.push(v);
  } else {
    yt = o.invert ? [1, ...niceTicks(0, y1, 4).filter(v => v > 1)] : niceTicks(y0, y1 * 1.04, 4);
    if (!o.invert) y1 = yt[yt.length-1];
  }
  const X = v => m.l + (x1 === x0 ? 0.5 : (v - x0) / (x1 - x0)) * (W - m.l - m.r);
  const Y = v => o.log ? H - m.b - (Math.log10(Math.max(v, y0)) - Math.log10(y0)) / (Math.log10(y1) - Math.log10(y0)) * (H - m.t - m.b)
    : o.invert ? m.t + (v - 1) / (y1 - 1) * (H - m.t - m.b) : H - m.b - (v - y0) / (y1 - y0) * (H - m.t - m.b);
  const C = s => cssVar(s.color || "--s1");
  const grid = cssVar("--grid"), axis = cssVar("--axis"), ink2 = cssVar("--ink-2"), ink = cssVar("--ink"), surf = cssVar("--surface");
  const fy = o.fmtY || compact;
  const fx = o.fmtX || (o.xType === "num" ? (v => v) : (x1 - x0 > 400*DAY ? fmtMonth : (t => fmtDate(t, {day:"numeric", month:"short"}))));
  const nx = Math.max(2, Math.floor((W - m.l - m.r) / 110));
  const ux = [...new Set(xs)].sort((a,b) => a-b);
  const xt = o.xType === "num" ? niceTicks(x0, x1, nx).filter(v => v >= x0 && v <= x1)
    : o.xTicks === "data" ? ux.filter((_, i) => i % Math.ceil(ux.length / (nx + 1)) === 0)
    : Array.from({length:nx+1}, (_, i) => x0 + (x1 - x0) * i / nx);
  const gap = o.gap ?? (o.xType === "num" ? 1.5 : 2.5 * DAY);
  const path = pts => { let d = "", prev = null;
    for (const p of pts){ d += (prev == null || p[0] - prev > gap ? "M" : "L") + X(p[0]).toFixed(1) + "," + Y(p[1]).toFixed(1); prev = p[0]; }
    return d; };
  let svg = `<svg width="${W}" height="${H}" font-family="Inter, system-ui, sans-serif" font-size="11" role="img" aria-label="${esc(o.aria || "Line chart")}">`;
  yt.forEach(v => { svg += `<line x1="${m.l}" x2="${W-m.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="${grid}" stroke-width="1"/>
    <text x="${m.l-8}" y="${Y(v)+4}" text-anchor="end" fill="${ink2}" style="font-variant-numeric:tabular-nums">${o.invert ? "#"+v : fy(v)}</text>`; });
  if (!o.invert) svg += `<line x1="${m.l}" x2="${W-m.r}" y1="${Y(y0)}" y2="${Y(y0)}" stroke="${axis}"/>`;
  xt.forEach((v,i) => svg += `<text x="${X(v)}" y="${H-8}" text-anchor="${i===0?"start":i===xt.length-1?"end":"middle"}" fill="${ink2}">${esc(fx(v))}</text>`);
  ser.forEach(s => {
    if (o.area && ser.length === 1){
      const segs = []; let cur = [];
      s.pts.forEach((p,i) => { if (i && p[0] - s.pts[i-1][0] > gap){ segs.push(cur); cur = []; } cur.push(p); }); segs.push(cur);
      segs.filter(q => q.length > 1).forEach(q => svg += `<path d="${path(q)}L${X(q.at(-1)[0])},${Y(y0)}L${X(q[0][0])},${Y(y0)}Z" fill="${C(s)}" fill-opacity=".10"/>`);
    }
    svg += `<path d="${path(s.pts)}" fill="none" stroke="${C(s)}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" ${s.dash ? 'stroke-dasharray="5 4"' : ""}/>`;
  });
  /* end markers + labels (dropped if they'd collide) */
  const ends = ser.map(s => ({s, p:s.pts.at(-1)})).sort((a,b) => Y(a.p[1]) - Y(b.p[1]));
  const collide = ends.some((e,i) => i && Math.abs(Y(e.p[1]) - Y(ends[i-1].p[1])) < 14);
  ends.forEach(({s,p}) => {
    svg += `<circle cx="${X(p[0])}" cy="${Y(p[1])}" r="4" fill="${C(s)}" stroke="${surf}" stroke-width="2"/>`;
    if (lab && !collide) svg += `<text x="${X(p[0])+9}" y="${Y(p[1])+4}" fill="${ink}" font-weight="600" style="font-variant-numeric:tabular-nums">${o.invert ? "#"+p[1] : fy(p[1])}</text>`;
  });
  svg += `<g class="hover" opacity="0"><line class="xh" y1="${m.t}" y2="${H-m.b}" stroke="${axis}"/>${ser.map(s => `<circle r="4" fill="${C(s)}" stroke="${surf}" stroke-width="2"/>`).join("")}</g>`;
  svg += `<rect x="${m.l}" y="0" width="${W-m.l-m.r}" height="${H}" fill="transparent" class="hit"/></svg>`;
  el.innerHTML = svg + `<div class="tt"></div>`;
  const hit = el.querySelector(".hit"), g = el.querySelector(".hover"), tt = el.querySelector(".tt");
  const allX = [...new Set(xs)].sort((a,b) => a-b);
  hit.addEventListener("mousemove", e => {
    const r = el.querySelector("svg").getBoundingClientRect(), px = e.clientX - r.left;
    const xv = x0 + (px - m.l) / (W - m.l - m.r) * (x1 - x0);
    const near = allX.reduce((a,b) => Math.abs(b - xv) < Math.abs(a - xv) ? b : a);
    g.setAttribute("opacity", 1);
    g.querySelector(".xh").setAttribute("x1", X(near)); g.querySelector(".xh").setAttribute("x2", X(near));
    const rows = [];
    ser.forEach((s,i) => {
      const pt = s.pts.find(p => p[0] === near), c = g.querySelectorAll("circle")[i];
      if (pt){ c.setAttribute("cx", X(pt[0])); c.setAttribute("cy", Y(pt[1])); c.setAttribute("opacity", 1);
        rows.push(`<div class="row"><span><i style="background:${C(s)}"></i>${esc(s.name)}</span><b>${o.invert ? "#"+pt[1] : full(pt[1])}</b></div>`); }
      else c.setAttribute("opacity", 0);
    });
    tt.innerHTML = `<div class="d">${esc(o.tipX ? o.tipX(near) : (o.xType === "num" ? near : fmtDate(near)))}</div>` + (rows.join("") || `<div class="faint">No data this ${o.xType==="num"?"week":"day"}</div>`);
    tt.style.opacity = 1;
    const left = X(near) + 14 + 170 > W ? X(near) - 14 - tt.offsetWidth : X(near) + 14;
    tt.style.left = left + "px"; tt.style.top = (m.t + 4) + "px";
  });
  hit.addEventListener("mouseleave", () => { g.setAttribute("opacity", 0); tt.style.opacity = 0; });
}
/* legend for >=2 series */
const legend = ser => ser.length < 2 ? "" : `<div class="legend">${ser.map(s => `<span><i style="background:var(${s.color})"></i>${esc(s.name)}${s.sample ? " " + sampleTag() : ""}</span>`).join("")}</div>`;

/* sparkline (de-emphasis line, accent end dot) */
function spark(pts, {w=96, h=26, sample=false} = {}){
  if (!pts || pts.length < 2) return `<span class="faint">—</span>`;
  const xs = pts.map(p=>p[0]), ys = pts.map(p=>p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), lo = Math.min(...ys), hi = Math.max(...ys);
  const X = v => 2 + (v - x0) / ((x1 - x0) || 1) * (w - 6), Y = v => h - 3 - (v - lo) / ((hi - lo) || 1) * (h - 6);
  const d = pts.map((p,i) => (i ? "L" : "M") + X(p[0]).toFixed(1) + "," + Y(p[1]).toFixed(1)).join("");
  const last = pts.at(-1);
  return `<svg width="${w}" height="${h}" style="vertical-align:middle;overflow:visible" ${sample ? 'opacity=".55"' : ""} aria-hidden="true">
    <path d="${d}" fill="none" style="stroke:var(--spark)" stroke-width="1.5" stroke-linejoin="round" ${sample ? 'stroke-dasharray="3 2"' : ""}/>
    <circle cx="${X(last[0])}" cy="${Y(last[1])}" r="3" style="fill:var(--accent);stroke:var(--surface)" stroke-width="1.5"/></svg>`;
}

/* ---------- tables ---------- */
/* cols: [{key, label, align:'r', fmt:(v,row)=>html, sort:(row)=>val, cls, nosort}] */
function table(el, {cols, rows, sortKey, sortDir=-1, href, empty="Nothing to show", dense=false}){
  let key = sortKey, dir = sortDir;
  const draw = () => {
    const col = cols.find(c => c.key === key);
    const val = r => col?.sort ? col.sort(r) : r[key];
    const data = key ? [...rows].sort((a,b) => { const x = val(a), y = val(b);
      if (x == null) return 1; if (y == null) return -1;
      return (typeof x === "string" ? x.localeCompare(y) : x - y) * dir; }) : rows;
    el.innerHTML = `<div class="tbl-wrap"><table class="t ${dense ? "dense" : ""}"><thead><tr>${cols.map(c =>
      `<th class="${c.align==="r"?"r":""} ${c.nosort?"":"sortable"} ${c.key===key?"sorted":""} ${c.cls||""}" data-k="${c.key}">${c.label}${c.nosort?"":`<span class="arr">${c.key===key ? (dir>0?"↑":"↓") : "↕"}</span>`}</th>`).join("")}</tr></thead>
      <tbody>${data.length ? data.map(r => { const h = href && href(r);
        return `<tr class="${h?"rowlink":""}" ${h?`data-h="${esc(h)}"`:""}>${cols.map(c =>
        `<td class="${c.align==="r"?"r":""} ${c.cls||""}">${c.fmt ? c.fmt(r[c.key], r) : esc(r[c.key] ?? "—")}</td>`).join("")}</tr>`; }).join("")
        : `<tr><td colspan="${cols.length}" class="faint" style="text-align:center;padding:30px">${empty}</td></tr>`}</tbody></table></div>`;
    el.querySelectorAll("th.sortable").forEach(th => th.onclick = () => {
      const k = th.dataset.k; dir = k === key ? -dir : (cols.find(c=>c.key===k).align === "r" ? -1 : 1); key = k; draw(); });
  };
  draw();
  return {update(newRows){ rows = newRows; draw(); }};
}

/* ---------- export ---------- */
function downloadCSV(name, header, rows){
  const safe = v => typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? "'" + v : v;   /* no formula injection */
  const q = v => { v = safe(v); return /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g,'""')}"` : v; };
  const blob = new Blob([[header, ...rows].map(r => r.map(q).join(",")).join("\n")], {type:"text/csv"});
  const a = Object.assign(document.createElement("a"), {href:URL.createObjectURL(blob), download:name + ".csv"}); a.click();
}
function downloadPNG(el, name, title){
  const svg = el.querySelector("svg"); if (!svg) return;
  const W = +svg.getAttribute("width"), H = +svg.getAttribute("height"), pad = 24, top = title ? 40 : 0, scale = 2;
  const clone = svg.cloneNode(true); clone.querySelector(".hover")?.remove(); clone.querySelector(".hit")?.remove();
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  const img = new Image();
  img.onload = () => {
    const c = document.createElement("canvas"); c.width = (W + pad*2) * scale; c.height = (H + pad*2 + top + 18) * scale;
    const x = c.getContext("2d"); x.scale(scale, scale);
    x.fillStyle = cssVar("--surface"); x.fillRect(0, 0, c.width, c.height);
    if (title){ x.fillStyle = cssVar("--ink"); x.font = "600 15px Inter, sans-serif"; x.fillText(title, pad, pad + 14); }
    x.drawImage(img, pad, pad + top);
    x.fillStyle = cssVar("--ink-3"); x.font = "11px Inter, sans-serif"; x.fillText("Source: INVST Gaming · invstgaming.co.uk", pad, H + pad + top + 12);
    c.toBlob(b => Object.assign(document.createElement("a"), {href:URL.createObjectURL(b), download:name + ".png"}).click());
  };
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(clone));
}
const ICON = {
  dl:`<svg viewBox="0 0 24 24"><path d="M12 3v12m0 0-4-4m4 4 4-4M4 19h16"/></svg>`,
  table:`<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 4v16"/></svg>`,
  chart:`<svg viewBox="0 0 24 24"><path d="M3 17l6-6 4 4 8-8"/></svg>`,
  link:`<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>`,
};

/* chart card wiring: range buttons + chart/table toggle + CSV/PNG */
function chartTools({id, name, title, getSeries}){
  return `<div class="ctrls"><button class="btn" data-act="view" data-for="${id}">${ICON.table} Table</button>
    <button class="btn" data-act="csv" data-for="${id}">${ICON.dl} CSV</button>
    <button class="btn" data-act="png" data-for="${id}">${ICON.dl} PNG</button></div>`;
}
function wireChartTools(root, id, {name, title, series, xLabel="Date", fmtX}){
  const el = root.querySelector("#" + id), tw = root.querySelector("#" + id + "-table");
  root.querySelectorAll(`[data-for="${id}"]`).forEach(b => b.onclick = () => {
    const S = series();
    const xsAll = [...new Set(S.flatMap(s => s.pts.map(p => p[0])))].sort((a,b) => a-b);
    const fx = fmtX || (v => new Date(v).toISOString().slice(0,10));
    if (b.dataset.act === "csv") downloadCSV(name, [xLabel, ...S.map(s => s.name)], xsAll.map(x => [fx(x), ...S.map(s => (s.pts.find(p => p[0]===x)||[])[1] ?? "")]));
    if (b.dataset.act === "png") downloadPNG(el, name, title);
    if (b.dataset.act === "view"){
      const showTable = tw.hidden;
      tw.hidden = !showTable; el.hidden = showTable;
      b.innerHTML = showTable ? `${ICON.chart} Chart` : `${ICON.table} Table`;
      if (showTable) table(tw, {cols:[{key:"x", label:xLabel, fmt:v => esc(fmtX ? fmtX(v) : fmtDate(v)), sort:r=>r.x},
          ...S.map((s,i) => ({key:"s"+i, label:esc(s.name), align:"r", fmt:v => full(v)}))],
        rows:xsAll.slice().reverse().map(x => Object.fromEntries([["x",x], ...S.map((s,i) => ["s"+i, (s.pts.find(p => p[0]===x)||[])[1]])])), sortKey:"x", sortDir:-1});
      else el._draw();
    }
  });
}

/* monthly means of a daily series */
function monthly(pts){
  const b = new Map();
  pts.forEach(([t,v]) => { const d = new Date(t), k = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    const a = b.get(k) || [0,0]; a[0] += v; a[1]++; b.set(k, a); });
  return [...b.entries()].sort((a,b) => a[0]-b[0]).map(([k,[s,n]]) => [k, Math.round(s/n)]);
}
function windowed(pts, range, asOf){
  if (range === "30d") return pts.filter(p => p[0] > asOf - 30*DAY);
  if (range === "90d") return pts.filter(p => p[0] > asOf - 90*DAY);
  if (range === "1y") return monthly(pts.filter(p => p[0] > asOf - 365*DAY));
  return monthly(pts);
}
const avg = a => a.length ? a.reduce((s,v) => s+v, 0) / a.length : null;
const lastN = (pts, n, skip=0) => pts.slice(Math.max(0, pts.length - n - skip), pts.length - skip).map(p => p[1]);

const statusTag = t => ({new:`<span class="tag new">● Just in</span>`, up:`<span class="tag good">▲ Climbing</span>`,
  down:`<span class="tag bad">▼ Fading</span>`, flat:`<span class="tag">→ Holding</span>`, dropped:`<span class="tag nongame">✕ Dropped out</span>`}[t] || "");
const logoTile = (p, sm=true) => p?.logo ? `<span class="logo-tile ${sm?"sm":""}"><img src="${esc(p.logo)}" alt="" loading="lazy"></span>`
  : `<span class="logo-tile ${sm?"sm":""}">${esc((p?.name||"?").split(/\s+/).map(w=>w[0]).join("").slice(0,2).toUpperCase())}</span>`;

return {compact, full, pct, esc, change, delta, DAY, parseDay, fmtDate, fmtMonth, slug, gameHref, pubHref, gameLink, pubLink,
  info, sampleTag, estTag, load, loadGame, loadPublisher, page, lineChart, legend, spark, table, downloadCSV, downloadPNG, chartTools, wireChartTools,
  monthly, windowed, avg, lastN, statusTag, logoTile, redrawAll, ICON, GLOSS, headerHTML, footerHTML, DATA};
})();
