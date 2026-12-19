(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const API = '';
  const TF_SECONDS = { '1m': 60, '3m': 180, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600 };

  let symbols = [];
  let scanBusy = false;
  let refreshTimer = null;
  let selectedImage = null;
  let history = [];

  function setStatus(message, ok = false) {
    if ($('status')) $('status').textContent = message;
    if ($('dot')) $('dot').style.background = ok ? '#23c483' : '#f4c45e';
  }

  function fmt(value, digits = 5) {
    return Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : '—';
  }

  async function getJson(url) {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Błąd serwera: ${response.status}`);
    const json = await response.json();
    if (json?.ok === false) throw new Error(json.error || 'Źródło zwróciło błąd.');
    return json;
  }

  async function loadSymbols() {
    setStatus('Pobieranie listy par…');
    const data = await getJson(`${API}/api/symbols`);
    if (!Array.isArray(data.symbols)) throw new Error('Nieprawidłowa odpowiedź listy par.');
    symbols = data.symbols.filter(s => s?.broker === 'pocketoption' &&
      s?.market === 'otc' && typeof s.symbol === 'string');

    const select = $('pair');
    if (!select) throw new Error('Nie znaleziono pola wyboru pary: pair.');
    select.innerHTML = '';
    if (!symbols.length) throw new Error('Źródło nie zwróciło par OTC Pocket Option.');

    const ordered = [...symbols].sort((a, b) =>
      Number(Boolean(b.live)) - Number(Boolean(a.live)) ||
      String(a.name || a.symbol).localeCompare(String(b.name || b.symbol), 'pl'));

    ordered.forEach(item => {
      const option = document.createElement('option');
      option.value = item.symbol;
      option.textContent = `${item.name || item.symbol}${item.live ? '' : ' — nieaktualna'}`;
      option.disabled = !item.live;
      select.appendChild(option);
    });
    const firstLive = ordered.find(s => s.live);
    if (firstLive) select.value = firstLive.symbol;
    setStatus(`Lista gotowa: ${ordered.filter(s => s.live).length} aktywnych par.`, true);
  }

  function aggregateThreeMinutes(candles) {
    const out = [];
    for (let i = 0; i + 2 < candles.length; i += 3) {
      const c = candles.slice(i, i + 3);
      if (c.some(x => !x.complete) || c[1].time !== c[0].time + 60 ||
          c[2].time !== c[1].time + 60) continue;
      out.push({
        time: c[0].time, open: c[0].open,
        high: Math.max(...c.map(x => x.high)),
        low: Math.min(...c.map(x => x.low)),
        close: c[2].close, complete: true
      });
    }
    return out;
  }

  async function loadCandles(symbol, timeframe) {
    const sourceTf = timeframe === '3m' ? '1m' : timeframe;
    const limit = timeframe === '3m' ? 360 : 220;
    const data = await getJson(`${API}/api/candles?symbol=${encodeURIComponent(symbol)}&tf=${sourceTf}&limit=${limit}`);
    if (!Array.isArray(data.candles)) throw new Error('Brak listy świec w odpowiedzi API.');

    let candles = data.candles.filter(c => c && c.complete === true &&
      [c.time, c.open, c.high, c.low, c.close].every(v => Number.isFinite(Number(v))))
      .map(c => ({ time: Number(c.time), open: Number(c.open), high: Number(c.high),
        low: Number(c.low), close: Number(c.close), complete: true }));

    if (timeframe === '3m') candles = aggregateThreeMinutes(candles);
    const seconds = TF_SECONDS[timeframe] || 0;
    return candles.filter((c, i, a) => i === 0 ||
      (c.time > a[i - 1].time && (!seconds || c.time - a[i - 1].time >= seconds)));
  }

  function ema(values, period) {
    if (values.length < period) return [];
    const multiplier = 2 / (period + 1);
    let value = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
    const result = Array(period - 1).fill(null);
    result.push(value);
    for (let i = period; i < values.length; i++) {
      value = values[i] * multiplier + value * (1 - multiplier);
      result.push(value);
    }
    return result;
  }

  function calculateRsi(values, period = 14) {
    if (values.length <= period) return null;
    let gains = 0, losses = 0;
    for (let i = 1; i <= period; i++) {
      const change = values[i] - values[i - 1];
      gains += Math.max(change, 0);
      losses += Math.max(-change, 0);
    }
    let avgGain = gains / period, avgLoss = losses / period;
    for (let i = period + 1; i < values.length; i++) {
      const change = values[i] - values[i - 1];
      avgGain = (avgGain * (period - 1) + Math.max(change, 0)) / period;
      avgLoss = (avgLoss * (period - 1) + Math.max(-change, 0)) / period;
    }
    return avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }

  function analyzeCandles(candles) {
    if (!candles || candles.length < 35) {
      return { direction: 'WAIT', score: 0, reason: 'Za mało zamkniętych świec do analizy.' };
    }
    const closes = candles.map(c => c.close);
    const e9 = ema(closes, 9), e21 = ema(closes, 21);
    const e12 = ema(closes, 12), e26 = ema(closes, 26);
    const i = closes.length - 1;
    const rsi = calculateRsi(closes);
    const macd = e12[i] - e26[i];
    const previousMacd = e12[i - 1] - e26[i - 1];

    const up = Number(e9[i] > e21[i]) + Number(closes[i] > e9[i]) +
      Number(rsi > 50 && rsi < 70) + Number(macd > 0 && macd >= previousMacd);
    const down = Number(e9[i] < e21[i]) + Number(closes[i] < e9[i]) +
      Number(rsi < 50 && rsi > 30) + Number(macd < 0 && macd <= previousMacd);

    let direction = 'WAIT';
    let reason = 'Wskaźniki nie są zgodne — lepiej poczekać.';
    if (up >= 3 && up > down) {
      direction = 'UP'; reason = 'Wskaźniki wskazują przewagę warunków wzrostowych.';
    } else if (down >= 3 && down > up) {
      direction = 'DOWN'; reason = 'Wskaźniki wskazują przewagę warunków spadkowych.';
    }
    return { direction, score: Math.round(Math.max(up, down) * 25), reason,
      e9: e9[i], e21: e21[i], rsi, macd, price: closes[i], last: candles[i] };
  }

  function drawChart(candles) {
    const canvas = $('chart');
    if (!canvas || !candles.length) return;
    const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const values = candles.flatMap(c => [c.high, c.low]);
    const max = Math.max(...values), min = Math.min(...values), range = max - min || 1;
    const y = price => h - ((price - min) / range) * (h - 20) - 10;
    const step = w / candles.length, bodyWidth = Math.max(2, step * 0.58);
    candles.forEach((c, i) => {
      const x = i * step + step / 2, rising = c.close >= c.open;
      ctx.strokeStyle = ctx.fillStyle = rising ? '#16a34a' : '#dc2626';
      ctx.beginPath(); ctx.moveTo(x, y(c.high)); ctx.lineTo(x, y(c.low)); ctx.stroke();
      const top = y(Math.max(c.open, c.close)), bottom = y(Math.min(c.open, c.close));
      ctx.fillRect(x - bodyWidth / 2, top, bodyWidth, Math.max(1, bottom - top));
    });
  }

  function safeText(value) {
    return String(value).replace(/[&<>"']/g, char =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  }

  function addHistory(symbol, result) {
    history.unshift({ time: new Date().toLocaleTimeString(), symbol,
      direction: result.direction, score: result.score, reason: result.reason });
    history = history.slice(0, 30);
    if ($('history')) $('history').innerHTML = history.map(item =>
      `<div class="hist"><strong>${safeText(item.symbol)}</strong>
       <span>${item.direction === 'UP' ? 'W GÓRĘ' : item.direction === 'DOWN' ? 'W DÓŁ' : 'CZEKAJ'} · ${item.score}%</span>
       <small>${safeText(item.time)} · ${safeText(item.reason)}</small></div>`).join('');
  }

  function displayResult(result, timeframe) {
    const labels = { UP: 'W GÓRĘ', DOWN: 'W DÓŁ', WAIT: 'CZEKAJ' };
    if ($('signal')) {
      $('signal').textContent = labels[result.direction] || 'BRAK SYGNAŁU';
      $('signal').className = `signalWord ${result.direction === 'UP' ? 'buy' : result.direction === 'DOWN' ? 'sell' : 'wait'}`;
    }
    if ($('confidence')) $('confidence').textContent = `${result.score || 0} / 100`;
    if ($('strength')) $('strength').style.width = `${result.score || 0}%`;
    if ($('strengthText')) $('strengthText').textContent = `${result.score || 0}%`;
    if ($('reason')) $('reason').textContent = result.reason;
    if ($('price')) $('price').textContent = fmt(result.price);
    if ($('ema')) $('ema').textContent = `${fmt(result.e9)} / ${fmt(result.e21)}`;
    if ($('rsi')) $('rsi').textContent = fmt(result.rsi, 1);
    if ($('macd')) $('macd').textContent = fmt(result.macd, 6);
    if ($('candle')) $('candle').textContent = result.last ?
      (result.last.close >= result.last.open ? 'Wzrostowa' : 'Spadkowa') : '—';
    if ($('signalCaption')) $('signalCaption').textContent = `Wynik dla interwału ${timeframe}`;
  }

  async function scan() {
    if (scanBusy) return;
    scanBusy = true;
    setStatus('Skanowanie…');
    try {
      if (!symbols.length) await loadSymbols();
      const symbol = $('pair')?.value || symbols.find(s => s.live)?.symbol;
      const timeframe = $('timeframe')?.value || '3m';
      if (!symbol) throw new Error('Nie wybrano aktywnej pary OTC.');
      const candles = await loadCandles(symbol, timeframe);
      if (!candles.length) throw new Error('Źródło nie zwróciło zamkniętych świec.');
      drawChart(candles);
      const result = analyzeCandles(candles);
      displayResult(result, timeframe);
      addHistory(symbol, result);
      if ($('lastUpdate')) $('lastUpdate').textContent = new Date().toLocaleTimeString();
      if ($('timeframeTag')) $('timeframeTag').textContent = timeframe.toUpperCase();
      setStatus('Analiza zakończona.', true);
    } catch (error) {
      setStatus(error.message || 'Błąd skanowania.');
    } finally {
      scanBusy = false;
    }
  }

  function imageStatus(signal, reason, details = '') {
    if ($('imageSignal')) $('imageSignal').textContent = signal;
    if ($('imageReason')) $('imageReason').textContent = reason;
    if ($('imageDetails')) $('imageDetails').textContent = details;
  }

  function imageToCanvas(file) {
    return new Promise((resolve, reject) => {
      const image = new Image(), objectUrl = URL.createObjectURL(file);
      image.onload = () => {
        const scale = Math.min(1, 1600 / image.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        const context = canvas.getContext('2d', { willReadFrequently: true });
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(objectUrl);
        resolve({ canvas, context });
      };
      image.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(new Error('Nie udało się odczytać obrazu.'));
      };
      image.src = objectUrl;
    });
  }

  // Wstępna heurystyka kolorów. Nie odtwarza wiarygodnie pełnych korpusów i knotów.
  function findColoredCandleGroups(context, width, height) {
    const pixels = context.getImageData(0, 0, width, height).data;
    const xStart = Math.floor(width * 0.08), xEnd = Math.floor(width * 0.94);
    const yStart = Math.floor(height * 0.12), yEnd = Math.floor(height * 0.88);
    const xStep = Math.max(2, Math.floor(width / 700)), active = [];
    for (let x = xStart; x < xEnd; x += xStep) {
      let green = 0, red = 0, top = yEnd, bottom = yStart;
      for (let y = yStart; y < yEnd; y += 2) {
        const p = (y * width + x) * 4;
        const r = pixels[p], g = pixels[p + 1], b = pixels[p + 2];
        const isGreen = g > 85 && g > r * 1.22 && g > b * 1.12;
        const isRed = r > 100 && r > g * 1.22 && r > b * 1.12;
        if (isGreen || isRed) {
          if (isGreen) green++; else red++;
          top = Math.min(top, y); bottom = Math.max(bottom, y);
        }
      }
      if (green + red >= 2) active.push({ x, green, red, top, bottom });
    }
    if (active.length < 8) return null;
    const groups = [];
    for (const column of active) {
      let group = groups[groups.length - 1];
      if (!group || column.x - group.lastX > xStep * 3) {
        group = { lastX: column.x, green: 0, red: 0, top: column.top, bottom: column.bottom };
        groups.push(group);
      }
      group.lastX = column.x;
      group.green += column.green;
      group.red += column.red;
      group.top = Math.min(group.top, column.top);
      group.bottom = Math.max(group.bottom, column.bottom);
    }
    const detected = groups.filter(g => g.green + g.red >= 5 && g.bottom - g.top >= 3)
      .map(g => ({ direction: g.green >= g.red ? 'UP' : 'DOWN' }));
    return detected.length >= 5 ? detected : null;
  }

  async function analyzeImage() {
    const file = $('chartImage')?.files?.[0] || selectedImage;
    if (!file) {
      imageStatus('BRAK OBRAZU', 'Najpierw wybierz zrzut ekranu wykresu.');
      return;
    }
    const expiry = Number($('imageExpiry')?.value || 1);
    imageStatus('ANALIZA…', 'Odczytywanie kolorowych skupisk na wykresie.');
    try {
      const { canvas, context } = await imageToCanvas(file);
      const candles = findColoredCandleGroups(context, canvas.width, canvas.height);
      if (!candles) {
        imageStatus('BRAK ANALIZY',
          'Nie udało się oddzielić świec od pozostałych elementów obrazu.',
          'Wybierz zrzut z większym i czytelnym obszarem wykresu.');
        return;
      }
      const recent = candles.slice(-12);
      const upCount = recent.filter(c => c.direction === 'UP').length;
      const downCount = recent.length - upCount;
      let signal = 'CZEKAJ';
      let reason = 'W ostatnich wykrytych skupiskach brak wyraźnej przewagi kierunku.';
      if (upCount - downCount >= 4) {
        signal = 'W GÓRĘ';
        reason = 'Wśród ostatnich wykrytych skupisk przeważają zielone obszary.';
      } else if (downCount - upCount >= 4) {
        signal = 'W DÓŁ';
        reason = 'Wśród ostatnich wykrytych skupisk przeważają czerwone obszary.';
      }
      imageStatus(signal, reason,
        `Horyzont: ${expiry} min. Wykryte skupiska: ${candles.length}; w ostatnich 12: ${upCount} zielonych i ${downCount} czerwonych. To uproszczona heurystyka kolorów, nie pewna prognoza.`);
    } catch (error) {
      imageStatus('BRAK ANALIZY', error.message || 'Nie udało się przeanalizować obrazu.');
    }
  }

  function bindEvents() {
    $('scan')?.addEventListener('click', scan);
    $('pair')?.addEventListener('change', scan);
    $('timeframe')?.addEventListener('change', scan);
    $('clear')?.addEventListener('click', () => {
      history = [];
      if ($('history')) $('history').innerHTML = '<div class="muted small">Brak zapisanych analiz.</div>';
    });
    $('chartImage')?.addEventListener('change', async event => {
      const file = event.target.files?.[0];
      if (!file) return;
      selectedImage = file;
      try {
        const { canvas } = await imageToCanvas(file);
        const preview = $('imagePreview');
        if (preview) {
          preview.innerHTML = '';
          const img = new Image();
          img.src = canvas.toDataURL('image/png');
          img.alt = 'Podgląd wybranego wykresu';
          img.style.maxWidth = '100%';
          img.style.maxHeight = '260px';
          img.style.objectFit = 'contain';
          preview.appendChild(img);
        }
        imageStatus('GOTOWE', 'Obraz wczytany. Możesz uruchomić analizę.', '');
      } catch (error) {
        imageStatus('BŁĄD OBRAZU', error.message, '');
      }
    });
    $('analyzeImage')?.addEventListener('click', analyzeImage);
  }

  async function init() {
    bindEvents();
    try {
      await loadSymbols();
      setStatus('Gotowy.', true);
      await scan();
    } catch (error) {
      setStatus(error.message || 'Nie udało się uruchomić skanera.');
    }
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(() => {
      if (!document.hidden) scan();
    }, 30000);
  }

  init();
})();
