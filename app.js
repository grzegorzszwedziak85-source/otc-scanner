function draw(cs) 
function renderHistory() 
function render(cs, a, symbol, tf, expiry) 
async function loadSymbols() 
async function scan() 
$("scan").addEventListener("click", scan);
$("pair").addEventListener("change", scan);
$("timeframe").addEventListener("change", scan);
$("expiry").addEventListener("change", scan);
$("clear").addEventListener("click", () => );
loadSymbols().catch(e => );
timer = setInterval(scan, 15000);
if ("serviceWorker" in navigator) 
