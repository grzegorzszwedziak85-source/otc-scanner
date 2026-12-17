(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const API = '';
  const TF_SECONDS = { '1m':60, '3m':180, '5m':300, '15m':900, '30m':1800, '1h':3600 };
  let symbols = [], timer = null, busy = false;
  const history = [];

  function status(message, good=false) {
    $('status').textContent = message;
    $('dot').style.background = good ? '#23c483' : '#f4c45e';
  }
  function fmt(value, digits=5) {
    return Number.isFinite(value) ? value.toFixed(digits) : '—';
  }
  async function getJson(url) {
    const response = await fetch(url, {cache:'no-store'});
    if (!response.ok) throw new Error(`Błąd serwera: ${response.status}`);
    const data = await response.json();
    if (data && data.ok === false) throw new Error(data.error || 'Źródło zwróciło błąd.');
    return data;
  }
  async function loadSymbols() {
    status('Pobieranie listy par…');
    const data = await getJson(`${API}/api/symbols`);
    if (!Array.isArray(data.symbols)) throw new Error('Nieprawidłowy format listy par.');
    symbols = data.symbols.filter(s => s && s.broker === 'pocketoption' && s.market === 'otc' && typeof s.symbol === 'string');
    const live = symbols.filter(s => s.live);
    const select = $('pair');
    select.innerHTML = '';
    if (!symbols.length) throw new Error('Brak par OTC Pocket Option na liście źródła.');
    const sorted = [...symbols].sort((a,b) => Number(Boolean(b.live))-Number(Boolean(a.live)) || String(a.name).localeCompare(String(b.name),'pl'));
    for (const item of sorted) {
      const option = document.createElement('option');
      option.value = item.symbol;
      option.textContent = `${item.name || item.symbol}${item.live ? '' : ' — nieaktualna'}`;
      option.disabled = !item.live;
      select.appendChild(option);
    }
    const firstLive = sorted.find(s => s.live);
    if (firstLive) select.value = firstLive.symbol;
    status(`Lista gotowa: ${live.length} aktywnych par OTC Pocket Option.`, true);
  }
  function aggregate3(candles) {
    const result = [];
    for (let i=0; i+2<candles.length; i+=3) {
      const group = candles.slice(i,i+3);
      if (group.length !== 3 || group.some(c => !c.complete)) continue;
      if (group[1].time !== group[0].time+60 || group[2].time !== group[1].time+60) continue;
      result.push({time:group[0].time, open:group[0].open, high:Math.max(...group.map(c=>c.high)), low:Math.min(...group.map(c=>c.low)), close:group[2].close, complete:true});
    }
    return result;
  }
  async function loadCandles(symbol, tf) {
    const sourceTf = tf === '3m' ? '1m' : tf;
    const limit = tf === '3m' ? 360 : 220;
    const data = await getJson(`${API}/api/candles?symbol=${encodeURIComponent(symbol)}&tf=${sourceTf}&limit=${limit}`);
    if (!Array.isArray(data.candles)) throw new Error('Odpowiedź API nie zawiera listy świec.');
    let candles = data.candles.filter(c => c && c.complete === true && [c.time,c.open,c.high,c.low,c.close].every(v => Number.isFinite(Number(v))));
    if (tf === '3m') candles = aggregate3(candles);
    const seconds = TF_SECONDS[tf];
    candles = candles.filter((c,i) => i===0 || c.time > candles[i-1].time);
    if (seconds && candles.length > 1) {
      candles = candles.filter((c,i) => i===0 || c.time-candles[i-1].time >= seconds);
    }
    return {candles, meta:data};
  }
  function ema(values, period) {
    if (values.length < period) return [];
    const k=2/(period+1); let current=values.slice(0,period).reduce((a,b)=>a+b,0)/period;
    const out=Array(period-1).fill(null); out.push(current);
    for(let i=period;i<values.length;i++){current=values[i]*k+current*(1-k);out.push(current);}
    return out;
  }
  function rsi(values, period=14) {
    if(values.length<=period) return null;
    let gain=0,loss=0;
    for(let i=1;i<=period;i++){const d=values[i]-values[i-1];gain+=Math.max(d,0);loss+=Math.max(-d,0);}
    let avgG=gain/period,avgL=loss/period;
    for(let i=period+1;i<values.length;i++){const d=values[i]-values[i-1];avgG=(avgG*(period-1)+Math.max(d,0))/period;avgL=(avgL*(period-1)+Math.max(-d,0))/period;}
    if(avgL===0) return 100;
    return 100-100/(1+avgG/avgL);
  }
  function analyze(candles) {
    if(candles.length<35) return {direction:'WAIT',reason:'Za mało zamkniętych świec do wiarygodnego obliczenia wskaźników.'};
    const closes=candles.map(c=>Number(c.close));
    const e9=ema(closes,9), e21=ema(closes,21), e12=ema(closes,12), e26=ema(closes,26);
    const i=closes.length-1, r=rsi(closes), macd=e12[i]-e26[i], prevMacd=e12[i-1]-e26[i-1];
    const bullish=(e9[i]>e21[i]?1:0)+(closes[i]>e9[i]?1:0)+(r>50&&r<70?1:0)+(macd>0&&macd>=prevMacd?1:0);
    const bearish=(e9[i]<e21[i]?1:0)+(closes[i]<e9[i]?1:0)+(r<50&&r>30?1:0)+(macd<0&&macd<=prevMacd?1:0);
    let direction='WAIT', score=Math.max(bullish,bearish), reason='Wskaźniki nie są zgodne — lepiej poczekać.';
    if(bullish>=3 && bullish>bearish){direction='UP';reason='EMA, położenie ceny, RSI i MACD wskazują przewagę ruchu wzrostowego.';}
    else if(bearish>=3 && bearish>bullish){direction='DOWN';reason='EMA, położenie ceny, RSI i MACD wskazują przewagę ruchu spadkowego.';}
    return {direction,score,reason,e9:e9[i],e21:e21[i],rsi:r,macd,price:closes[i],previous:closes[i-1],last:candles[i]};
  }
  function draw(candles) {
    const canvas=$('chart'),ctx=canvas.getContext('2d'),w=canvas.width,h=canvas.height;
    ctx.clearRect(0,0,w,h); ctx.fillStyle='#0e1726';ctx.fillRect(0,0,w,h);
    if(!candles.length){ctx.fillStyle='#9aabc2';ctx.fillText('Brak danych do wykresu',20,30);return;}
    const data=candles.slice(-65), min=Math.min(...data.map(c=>c.low)), max=Math.max(...data.map(c=>c.high)), range=max-min||1;
    const y=v=>h-18-(v-min)/range*(h-36), step=(w-30)/data.length;
    ctx.strokeStyle='#29384e';ctx.lineWidth=1;
    for(let n=1;n<5;n++){const yy=n*h/5;ctx.beginPath();ctx.moveTo(0,yy);ctx.lineTo(w,yy);ctx.stroke();}
    data.forEach((c,i)=>{const x=15+i*step+step/2,up=c.close>=c.open;ctx.strokeStyle=up?'#23c483':'#ff647c';ctx.fillStyle=ctx.strokeStyle;ctx.beginPath();ctx.moveTo(x,y(c.high));ctx.lineTo(x,y(c.low));ctx.stroke();const top=y(Math.max(c.open,c.close)),bottom=y(Math.min(c.open,c.close));ctx.fillRect(x-Math.max(2,step*.28),top,Math.max(3,step*.56),Math.max(2,bottom-top));});
  }
  function addHistory(symbol, tf, expiry, result) {
    const item={time:new Date().toLocaleTimeString('pl-PL'),symbol,tf,expiry,direction:result.direction,price:result.price};
    history.unshift(item); if(history.length>30) history.pop(); renderHistory();
  }
  function renderHistory(){
    const box=$('history');box.innerHTML='';
    if(!history.length){box.textContent='Brak zapisanych analiz.';box.className='history small';return;}
    box.className='history';
    for(const item of history){const div=document.createElement('div');div.className='history-item';div.textContent=`${item.time} • ${item.symbol} • ${item.tf.toUpperCase()} • wygaśnięcie ${item.expiry} min • ${item.direction==='UP'?'W GÓRĘ':item.direction==='DOWN'?'W DÓŁ':'CZEKAJ'} • ${fmt(item.price,6)}`;box.appendChild(div);}
  }
  async function scan() {
    if(busy) return; const symbol=$('pair').value,tf=$('timeframe').value,expiry=$('expiry').value;
    if(!symbol){status('Wybierz aktywną parę OTC.');return;}
    busy=true;status('Pobieranie świec i obliczanie wskaźników…');
    try{
      const {candles,meta}=await loadCandles(symbol,tf);draw(candles);
      const result=analyze(candles);const labels={UP:'W GÓRĘ',DOWN:'W DÓŁ',WAIT:'CZEKAJ'};
      $('signal').textContent=labels[result.direction];$('signal').className=`signal ${result.direction==='UP'?'up':result.direction==='DOWN'?'down':'wait'}`;
      $('signalCaption').textContent=`${meta.name||symbol} • interwał ${tf.toUpperCase()} • wygaśnięcie ${expiry} min`;
      $('reason').textContent=result.reason;$('timeframeTag').textContent=tf.toUpperCase();
      $('confidence').textContent=result.score===undefined?'—':`${Math.round(result.score/4*100)}%`;
      $('strength').textContent=result.score===undefined?'—':`${result.score}/4`;
      $('strengthText').textContent=result.score>=3?'silna zgodność':result.score===2?'częściowa zgodność':'brak przewagi';
      $('price').textContent=fmt(result.price,6);$('ema').textContent=result.e9?`${fmt(result.e9,6)} / ${fmt(result.e21,6)}`:'—';
      $('rsi').textContent=Number.isFinite(result.rsi)?fmt(result.rsi,1):'—';$('macd').textContent=Number.isFinite(result.macd)?fmt(result.macd,7):'—';
      $('candle').textContent=result.last?`Ostatnia analizowana świeca: ${new Date(result.last.time*1000).toLocaleString('pl-PL')} • ${result.last.close>=result.last.open?'wzrostowa':'spadkowa'}`:'Świeca: —';
      $('lastUpdate').textContent=`Pobrano ${candles.length} zamkniętych świec • ${new Date().toLocaleTimeString('pl-PL')}`;
      addHistory(symbol,tf,expiry,result);status('Analiza zakończona. Dane pochodzą z OTCFeed.',true);
    }catch(error){status(error.message||'Nie udało się wykonać analizy.');$('signal').textContent='BRAK DANYCH';$('signal').className='signal wait';$('reason').textContent='Nie generuję sygnału bez poprawnych danych.';}
    finally{busy=false;}
  }
  $('scan').addEventListener('click',scan);
  $('pair').addEventListener('change',scan);
  $('timeframe').addEventListener('change',scan);
  $('expiry').addEventListener('change',scan);
  $('clear').addEventListener('click',()=>{history.length=0;renderHistory();});
  loadSymbols().then(()=>scan()).catch(error=>status(error.message||'Nie udało się pobrać listy par.'));
  timer=setInterval(()=>{if(document.visibilityState==='visible')scan();},30000);
  window.addEventListener('beforeunload',()=>{if(timer)clearInterval(timer);});
})();
