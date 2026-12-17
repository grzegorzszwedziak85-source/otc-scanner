
const API = "/api";

const $ = id => document.getElementById(id);
let candles = [];
let timer = null;
let busy = false;
let history = [];

const fmt = n => Number.isFinite(n) ? n.toFixed(5) : "—";

function setStatus(s, ok = false) {
  $("status").textContent = s;
  $("dot").className = "dot" + (ok ? " ok" : "");
}

async function getJson(url) {
  const r = await fetch(url, {
    headers: { "Accept": "application/json" },
    cache: "no-store"
  });

  if (!r.ok) {
    throw new Error("Serwer danych zwrócił HTTP " + r.status);
  }

  return r.json();
}

async function loadSymbols() {
  setStatus("Pobieranie listy par…");

  const data = await getJson(API + "/symbols");

  if (!data || !Array.isArray(data.symbols)) {
    throw new Error("Nieprawidłowa odpowiedź listy par.");
  }

  const items = data.symbols.filter(x => {
    const broker = String(x.broker || "").toLowerCase();
    return broker === "pocketoption" &&
      /otc/i.test(String(x.symbol || ""));
  });

  if (!items.length) {
    throw new Error("Brak par Pocket Option OTC.");
  }

  $("pair").innerHTML = "";

  items.sort((a, b) =>
    String(a.name || a.symbol).localeCompare(
      String(b.name || b.symbol)
    )
  ).forEach(x => {
    const o = document.createElement("option");
    o.value = x.symbol;
    o.textContent = x.name || x.symbol;
    $("pair").append(o);
  });

  setStatus("Dane dostępne", true);
  await scan();
}

function aggregate3(mins) {
  const sorted = [...mins].sort((a, b) => a.time - b.time);
  const out = [];

  for (let i = 0; i < sorted.length - 2; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    const c = sorted[i + 2];

    if (b.time - a.time !== 60 || c.time - b.time !== 60) {
      continue;
    }

    const start = Math.floor(a.time / 180) * 180;

    if (
      Math.floor(b.time / 180) * 180 !== start ||
      Math.floor(c.time / 180) * 180 !== start
    ) {
      continue;
    }

    if (
      a.complete === false ||
      b.complete === false ||
      c.complete === false
    ) {
      continue;
    }

    out.push({
      time: start,
      open: a.open,
      high: Math.max(a.high, b.high, c.high),
      low: Math.min(a.low, b.low, c.low),
      close: c.close,
      complete: true
    });

    i += 2;
  }

  return out.filter((x, i, arr) =>
    i === 0 || x.time !== arr[i - 1].time
  );
}

function ema(values, p) {
  const k = 2 / (p + 1);
  let e = values[0];
  const out = [e];

  for (let i = 1; i < values.length; i++) {
    e = values[i] * k + e * (1 - k);
    out.push(e);
  }

  return out;
}

function rsi(values, p = 14) {
  if (values.length <= p) return NaN;

  let gains = 0;
  let loss = 0;

  for (let i = 1; i <= p; i++) {
    const d = values[i] - values[i - 1];
    if (d > 0) gains += d;
    else loss -= d;
  }

  let ag = gains / p;
  let al = loss / p;

  for (let i = p + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    ag = (ag * (p - 1) + Math.max(d, 0)) / p;
    al = (al * (p - 1) + Math.max(-d, 0)) / p;
  }

  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}

function analyse(cs) {
  const closes = cs.map(x => x.close);
  const fast = ema(closes, 9);
  const slow = ema(closes, 21);
  const rs = rsi(closes, 14);

  if (closes.length < 35) {
    return {
      side: "WAIT",
      score: 0,
      reason: "Za mało kompletnych świec — potrzeba co najmniej 35.",
      fast: NaN,
      slow: NaN,
      rs,
      macd: NaN
    };
  }

  const e9 = fast.at(-1);
  const e21 = slow.at(-1);
  const e12 = ema(closes, 12);
  const e26 = ema(closes, 26);
  const mline = closes.map((_, i) => e12[i] - e26[i]);
  const sig = ema(mline.slice(-9), 9).at(-1);
  const macd = mline.at(-1) - sig;

  let up = 0;
  let down = 0;

  if (e9 > e21) up++;
  else if (e9 < e21) down++;

  if (macd > 0) up++;
  else if (macd < 0) down++;

  if (rs > 52 && rs < 70) up++;
  else if (rs < 48 && rs > 30) down++;

  const last = cs.at(-1);
  const prev = cs.at(-2);

  if (last.close > last.open && prev.close > prev.open) up++;
  if (last.close < last.open && prev.close < prev.open) down++;

  let side = "WAIT";
  let score = Math.round(Math.max(up, down) / 4 * 100);

  if (up >= 3 && up > down) side = "BUY";
  if (down >= 3 && down > up) side = "SELL";

  let reason =
    side === "BUY"
      ? "Większość badanych wskaźników wskazuje wzrost."
      : side === "SELL"
      ? "Większość badanych wskaźników wskazuje spadek."
      : "Wskaźniki nie są zgodne — brak sygnału.";

  if (rs > 70 || rs < 30) {
    side = "WAIT";
    reason = "RSI w strefie skrajnej — sygnał wstrzymany.";
    score = Math.min(score, 49);
  }

  return { side, score, reason, fast: e9, slow: e21, rs, macd };
}

function draw(cs) {
  const c = $("chart");
  const ctx = c.getContext("2d");
  const w = c.width;
  const h = c.height;

  ctx.clearRect(0, 0, w, h);

  if (!cs.length) {
    ctx.fillStyle = "#9bb2c4";
    ctx.fillText("Brak kompletnych świec M3", 20, 30);
    return;
  }

  const data = cs.slice(-45);
  const lo = Math.min(...data.map(x => x.low));
  const hi = Math.max(...data.map(x => x.high));
  const pad = (hi - lo) * 0.08 || 0.0001;
  const min = lo - pad;
  const max = hi + pad;

  const y = v => h - 18 - (v - min) / (max - min) * (h - 36);
  const step = (w - 36) / data.length;
  const bw = Math.max(3, step * 0.56);

  ctx.strokeStyle = "#24465f";
  ctx.lineWidth = 1;

  for (let i = 1; i < 4; i++) {
    const yy = i * h / 4;
    ctx.beginPath();
    ctx.moveTo(0, yy);
    ctx.lineTo(w, yy);
    ctx.stroke();
  }

  data.forEach((d, i) => {
    const x = 18 + i * step + step / 2;
    const up = d.close >= d.open;

    ctx.strokeStyle = up ? "#32d6a0" : "#ff6e79";
    ctx.fillStyle = ctx.strokeStyle;

    ctx.beginPath();
    ctx.moveTo(x, y(d.high));
    ctx.lineTo(x, y(d.low));
    ctx.stroke();

    const top = y(Math.max(d.open, d.close));
    const bottom = y(Math.min(d.open, d.close));

    ctx.fillRect(
      x - bw / 2,
      top,
      bw,
      Math.max(2, bottom - top)
    );
  });
}

function render(cs, a) {
  $("signal").textContent =
    a.side === "BUY" ? "BUY ↑" :
    a.side === "SELL" ? "SELL ↓" :
    "BRAK SYGNAŁU";

  $("signal").className =
    "signalWord " +
    (a.side === "BUY" ? "buy" :
    a.side === "SELL" ? "sell" : "wait");

  $("signalCaption").textContent =
    a.side === "WAIT"
      ? "WARUNKI NIEPOTWIERDZONE"
      : "KIERUNEK ANALIZY";

  $("reason").textContent = a.reason;
  $("confidence").textContent = a.score + " / 100";
  $("strength").style.width = a.score + "%";
  $("strengthText").textContent = a.score + "/100";

  $("ema").textContent =
    Number.isFinite(a.fast)
      ? (a.fast > a.slow ? "9 > 21" : "9 < 21")
      : "—";

  $("rsi").textContent =
    Number.isFinite(a.rs) ? a.rs.toFixed(1) : "—";

  $("macd").textContent =
    Number.isFinite(a.macd)
      ? (a.macd > 0 ? "Dodatni" : "Ujemny")
      : "—";

  const last = cs.at(-1);

  $("candle").textContent =
    last ? (last.close >= last.open ? "Wzrostowa" : "Spadkowa") : "—";

  $("price").textContent =
    last ? "Cena: " + fmt(last.close) : "—";

  draw(cs);

  const item = {
    time: new Date().toLocaleTimeString("pl-PL"),
    pair: $("pair").selectedOptions[0]?.textContent || "",
    side: a.side,
    score: a.score
  };

  history.unshift(item);
  history = history.slice(0, 12);
  renderHistory();
}

function renderHistory() {
  $("history").innerHTML = history.length
    ? ""
    : '<div class="muted small">Brak zapisanych analiz.</div>';

  history.forEach(x => {
    const d = document.createElement("div");
    d.className = "hist";

    const l = document.createElement("span");
    l.textContent = x.time + " · " + x.pair;

    const r = document.createElement("b");
    r.textContent = x.side + " · " + x.score + "/100";

    r.style.color =
      x.side === "BUY" ? "#32d6a0" :
      x.side === "SELL" ? "#ff6e79" : "#ffcc70";

    d.append(l, r);
    $("history").append(d);
  });
}

async function scan() {
  if (busy || !$("pair").value) return;

  busy = true;
  $("scan").disabled = true;

  try {
    setStatus("Pobieranie notowań…");

    const symbol = $("pair").value;

    const data = await getJson(
      API + "/candles?symbol=" +
      encodeURIComponent(symbol) +
      "&tf=1m&limit=260"
    );

    if (!Array.isArray(data.candles)) {
      throw new Error("Brak świec w odpowiedzi dostawcy.");
    }

    const m3 = aggregate3(data.candles);

    if (m3.length < 35) {
      throw new Error("Za mało kompletnych świec M3 do analizy.");
    }

    candles = m3;

    const a = analyse(m3);
    render(m3, a);

    $("lastUpdate").textContent =
      "Aktualizacja: " + new Date().toLocaleTimeString("pl-PL");

    setStatus("Połączono • dane OTC", true);

  } catch (e) {
    setStatus("Błąd danych");
    $("signal").textContent = "BRAK DANYCH";
    $("signal").className = "signalWord wait";
    $("reason").textContent = e.message;
    console.error(e);

  } finally {
    busy = false;
    $("scan").disabled = false;
  }
}

$("scan").addEventListener("click", scan);
$("pair").addEventListener("change", scan);

$("clear").addEventListener("click", () => {
  history = [];
  renderHistory();
});

loadSymbols().catch(e => {
  setStatus("Nie udało się połączyć");
  $("pair").innerHTML =
    '<option value="">Źródło danych niedostępne</option>';
  $("reason").textContent = e.message;
  console.error(e);
});

timer = setInterval(scan, 15000);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}
