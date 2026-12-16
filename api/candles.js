
module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const key = process.env.OTCFEED_API_KEY;

  if (!key) {
    return res.status(500).json({ error: "Missing API key in Vercel" });
  }

  const { symbol, tf = "1m", limit = "260" } = req.query;

  if (!symbol || !/^po\.[A-Za-z0-9_]+$/.test(symbol)) {
    return res.status(400).json({ error: "Invalid Pocket Option symbol" });
  }

  if (!["1m", "5m", "15m", "30m", "1h", "4h", "1d"].includes(tf)) {
    return res.status(400).json({ error: "Invalid timeframe" });
  }

  const count = Number(limit);

  if (!Number.isInteger(count) || count < 1 || count > 500) {
    return res.status(400).json({ error: "Invalid candle limit" });
  }

  try {
    const url = new URL("https://otcfeed.com/v1/candles");
    url.searchParams.set("symbol", symbol);
    url.searchParams.set("tf", tf);
    url.searchParams.set("limit", String(count));

    const response = await fetch(url.toString(), {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${key}`
      }
    });

    const data = await response.json();

    return res.status(response.status).json(data);
  } catch (error) {
    return res.status(502).json({ error: "OTCFeed connection failed" });
  }
};
