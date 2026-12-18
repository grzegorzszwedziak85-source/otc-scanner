(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const API = '';
  const TF_SECONDS = {
    '1m': 60, '3m': 180, '5m': 300,
    '15m': 900, '30m': 1800, '1h': 3600
  };

  let symbols = [];
  let timer = null;
  let busy = false;
  let selectedImage = null;
  const history = [];

  function status(message, good = false) {
    $('status').textContent = message;
    $('dot').style.background = good ? '#23c483' : '#f4c45e';
  }

  function fmt(value, digits = 5) {
    return Number.isFinite(value) ? value.toFixed(digits) : '—';
  }

  async function getJson(url) {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Błąd serwera: ${response.status}`);
    const data = await response.json();
    if (data && data.ok === false) {
      throw new Error(data.error || 'Źródło zwróciło błąd.');
    }
    return data;
  }

  async function loadSymbols() {
    status('Pobieranie listy par…');
    const data = await getJson(`${API}/api/symbols`);

    if (!Array.isArray(data.symbols)) {
      throw new Error('Nieprawidłowy format listy par.');
    }

    symbols = data.symbols.filter(s =>
      s && s.broker === 'pocketoption' &&
      s.market === 'otc' &&
      typeof s.symbol === 'string'
    );

    const live = symbols.filter(s => s.live);
    const select = $('pair');
    select.innerHTML = '';

    if (!symbols.length) {
      throw new Error('Brak par OTC Pocket Option na liście źródła.');
    }

    const sorted = [...symbols].sort((a, b) =>
      Number(Boolean(b.live)) - Number(Boolean(a.live)) ||
      String(a.name).localeCompare(String(b.name), 'pl')
    );

    for (const item of sorted) {
      const option = document.createElement('option');
      option.value = item.symbol;
      option.textContent =
        `${item.name || item.symbol}${item.live ? '' : ' — nieaktualna'}`;
      option.disabled = !item.live;
      select.appendChild(option);
    }

    const firstLive = sorted.find(s => s.live);
    if (firstLive) select.value = firstLive.symbol;

    status(`Lista gotowa: ${live.length} aktywnych par OTC Pocket Option.`, true);
  }

  function aggregate3(candles) {
    const result = [];

    for (let i = 0; i + 2 < candles.length; i += 3) {
      const group = candles.slice(i, i + 3);

      if (group.some(c => !c.complete)) continue;
      if (
        group[1].time !== group[0].time + 60 ||
        group[2].time !== group[1].time + 60
      ) continue;

      result.push({
        time: group[0].time,
        open: group[0].open,
        high: Math.max(...group.map(c => c.high)),
        low: Math.min(...group.map(c => c.low)),
        close: group[2].close,
        complete: true
      });
    }

    return result;
  }

  async function loadCandles(symbol, tf) {
    const sourceTf = tf === '3m' ? '1m' : tf;
    const limit = tf === '3m' ? 360 : 220;

    const data = await getJson(
      `${API}/api/candles?symbol=${encodeURIComponent(symbol)}&tf=${sourceTf}&limit=${limit}`
    );

    if (!Array.isArray(data.candles)) {
      throw new Error('Odpowiedź API nie zawiera listy świec.');
    }

    let candles = data.candles.filter(c =>
      c && c.complete === true &&
      [c.time, c.open, c.high, c.low, c.close]
        .every(v => Number.isFinite(Number(v)))
    );

    if (tf === '3m') candles = aggregate3(candles);

    const seconds = TF_SECONDS[tf];
    candles = candles.filter((c, i) =>
      i === 0 || c.time > candles[i - 1].time
    );

    if (seconds && candles.length > 1) {
      candles = candles.filter((c, i) =>
        i === 0 || c.time - candles[i - 1].time >= seconds
      );
    }

    return { candles, meta: data };
  }

  function ema(values, period) {
    if (values.length < period) return [];

    const k = 2 / (period + 1);
    let current = values.slice(0, period)
      .reduce((a, b) => a + b, 0) / period;

    const out = Array(period - 1).fill(null);
    out.push(current);

    for (let i = period; i < values.length; i++) {
      current = values[i] * k + current * (1 - k);
      out.push(current);
    }

    return out;
  }

  function rsi(values, period = 14) {
    if (values.length <= period) return null;

    let gain = 0;
    let loss = 0;

    for (let i = 1; i <= period; i++) {
      const d = values[i] - values[i - 1];
      gain += Math.max(d, 0);
      loss += Math.max(-d, 0);
    }

    let avgG = gain / period;
    let avgL = loss / period;

    for (let i = period + 1; i < values.length; i++) {
      const d = values[i] - values[i - 1];
      avgG = (avgG * (period - 1) + Math.max(d, 0)) / period;
      avgL = (avgL * (period - 1) + Math.max(-d, 0)) / period;
    }

    if (avgL === 0) return 100;
    return 100 - 100 / (1 + avgG / avgL);
  }

  function analyze(candles) {
    if (candles.length < 35) {
      return {
        direction: 'WAIT',
        reason: 'Za mało zamkniętych świec do obliczenia wskaźników.'
      };
    }

    const closes = candles.map(c => Number(c.close));
    const e9 = ema(closes, 9);
    const e21 = ema(closes, 21);
    const e12 = ema(closes, 12);
    const e26 = ema(closes, 26);

    const i = closes.length - 1;
    const r = rsi(closes);
    const macd = e12[i] - e26[i];
    const prevMacd = e12[i - 1] - e26[i - 1];

    const bullish =
      (e9[i] > e21[i] ? 1 : 0) +
      (closes[i] > e9[i] ? 1 : 0) +
      (r > 50 && r < 70 ? 1 : 0) +
      (macd > 0 && macd >= prevMacd ? 1 : 0);

    const bearish =
      (e9[i] < e21[i] ? 1 : 0) +
      (closes[i] < e9[i] ? 1 : 0) +
      (r < 50 && r > 30 ? 1 : 0) +
      (macd < 0 && macd <= prevMacd ? 1 : 0);

    let direction = 'WAIT';
    const score = Math.max(bullish, bearish);
    let reason = 'Wskaźniki nie są zgodne — lepiej poczekać.';

    if (bullish >= 3 && bullish > bearish) {
      direction = 'UP';
      reason = 'Wskaźniki wskazują przewagę ruchu wzrostowego.';
    } else if (bearish >= 3 && bearish > bullish) {
      direction = 'DOWN';
      reason = 'Wskaźniki wskazują przewagę ruchu spadkowego.';
    }

    return {
      direction, score, reason,
      e9: e9[i], e21: e21[i], rsi: r, macd,
      price: closes[i],
      last: candles[i]
    };
  }  function draw(candles) {
    const canvas = $('chart');
    if (!canvas || !candles || !candles.length) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const values = candles.flatMap(c => [Number(c.high), Number(c.low)]);
    const max = Math.max(...values);
    const min = Math.min(...values);
    const range = max - min || 1;
    const y = price => h - ((price - min) / range) * (h - 20) - 10;
    const step = w / candles.length;
    const candleWidth = Math.max(2, step * 0.58);

    candles.forEach((c, i) => {
      const x = i * step + step / 2;
      const open = Number(c.open);
      const close = Number(c.close);
      const high = Number(c.high);
      const low = Number(c.low);
      const up = close >= open;

      ctx.strokeStyle = up ? '#16a34a' : '#dc2626';
      ctx.fillStyle = ctx.strokeStyle;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, y(high));
      ctx.lineTo(x, y(low));
      ctx.stroke();

      const top = y(Math.max(open, close));
      const bottom = y(Math.min(open, close));
      ctx.fillRect(x - candleWidth / 2, top, candleWidth, Math.max(1, bottom - top));
    });
  }

  function addHistory(symbol, result) {
    history.unshift({
      time: new Date().toLocaleTimeString(),
      symbol,
      direction: result.direction,
      score: result.score,
      reason: result.reason
    });
    history = history.slice(0, 30);

    const list = $('history');
    if (!list) return;
    list.innerHTML = history.map(item => `
      <div class="history-item">
        <strong>${item.symbol}</strong>
        <span>${item.direction}</span>
        <small>${item.time} · ${item.reason}</small>
      </div>
    `).join('');
  }

  async function scan() {
    if (busy) return;
    busy = true;
    status('Skanowanie...');
    try {
      if (!symbols.length) await loadSymbols();
      const symbol = $('symbol')?.value || symbols[0];
      if (!symbol) {
        status('Brak dostępnych par OTC.');
        return;
      }

      const candles = await loadCandles(symbol);
      draw(candles);
      const result = analyze(candles);
      if (!result) {
        status('Za mało danych do analizy.');
        return;
      }

      $('signal').textContent = result.direction;
      $('score').textContent = result.score + '%';
      $('reason').textContent = result.reason;
      $('price').textContent = fmt(result.price);
      addHistory(symbol, result);
      status('Analiza zakończona.');
    } catch (error) {
      status(error.message || 'Błąd skanowania.');
    } finally {
      busy = false;
    }
  }

  function imageStatus(signal, reason, details) {
    if ($('imageSignal')) $('imageSignal').textContent = signal;
    if ($('imageReason')) $('imageReason').textContent = reason;
    if ($('imageDetails')) $('imageDetails').textContent = details || '';
  }

  function imageToCanvas(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxWidth = 1200;
        const scale = Math.min(1, maxWidth / img.width);
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        resolve({ canvas, ctx });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Nie udało się odczytać obrazu.'));
      };
      img.src = url;
    });
  }

  function analyzeImagePixels(ctx, width, height) {
    const data = ctx.getImageData(0, 0, width, height).data;
    let green = 0;
    let red = 0;
    let samples = 0;

    const xStart = Math.floor(width * 0.08);
    const xEnd = Math.floor(width * 0.92);
    const yStart = Math.floor(height * 0.12);
    const yEnd = Math.floor(height * 0.88);

    for (let y = yStart; y < yEnd; y += 3) {
      for (let x = xStart; x < xEnd; x += 3) {
        const i = (y * width + x) * 4;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];

        if (g > r * 1.25 && g > b * 1.15 && g > 80) green++;
        else if (r > g * 1.25 && r > b * 1.15 && r > 80) red++;
        samples++;
      }
    }

    return { green, red, samples };
  }  async function analyzeUploadedImage() {
    const file = $('chartImage')?.files?.[0];
    if (!file) {
      imageStatus('BRAK OBRAZU', 'Najpierw wybierz zrzut ekranu wykresu.', '');
      return;
    }

    const expiry = Number($('imageExpiry')?.value || 1);
    imageStatus('ANALIZA...', 'Odczytywanie kolorów obrazu.', '');

    try {
      const { canvas, ctx } = await imageToCanvas(file);
      const result = analyzeImagePixels(ctx, canvas.width, canvas.height);
      const total = result.green + result.red;
      const ratio = total ? Math.abs(result.green - result.red) / total : 0;

      if (result.samples < 100 || total < 20 || ratio < 0.12) {
        imageStatus(
          'BRAK ANALIZY',
          'Nie wykryto wyraźnej przewagi kolorów świec.',
          'Zrzut może być nieczytelny albo zawierać zbyt dużo elementów interfejsu.'
        );
        return;
      }

      imageStatus(
        'CZĘŚCIOWY ODCZYT',
        'Wykryto przewagę zielonych lub czerwonych pikseli, ale nie jest to wiarygodna prognoza kierunku.',
        `Horyzont: ${expiry} min. Zielone próbki: ${result.green}, czerwone próbki: ${result.red}.`
      );
    } catch (error) {
      imageStatus('BRAK ANALIZY', error.message || 'Nie udało się przeanalizować obrazu.', '');
    }
  }

  function bindEvents() {
    $('scan')?.addEventListener('click', scan);
    $('symbol')?.addEventListener('change', scan);

    $('chartImage')?.addEventListener('change', async event => {
      const file = event.target.files?.[0];
      if (!file) return;
      try {
        const { canvas } = await imageToCanvas(file);
        const preview = $('imagePreview');
        if (preview) {
          preview.innerHTML = '';
          const image = new Image();
          image.src = canvas.toDataURL('image/png');
          image.alt = 'Podgląd wykresu';
          image.style.maxWidth = '100%';
          image.style.maxHeight = '260px';
          preview.appendChild(image);
        }
        imageStatus('GOTOWE', 'Obraz wczytany. Możesz uruchomić odczyt.', '');
      } catch (error) {
        imageStatus('BŁĄD OBRAZU', error.message, '');
      }
    });

    $('analyzeImage')?.addEventListener('click', analyzeUploadedImage);
  }

  async function init() {
    bindEvents();
    try {
      await loadSymbols();
      status('Gotowy.');
      await scan();
    } catch (error) {
      status(error.message || 'Nie udało się uruchomić skanera.');
    }

    if (timer) clearInterval(timer);
    timer = setInterval(scan, 30000);
  }

  init();
})();
