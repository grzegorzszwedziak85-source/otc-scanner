module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const apiKey = process.env.OTCFEED_API_KEY;

  if (!apiKey) {
    return res.status(500).json({ error: "Brak klucza API w Vercel" });
  }

  try {
    const response = await fetch("https://otcfeed.com/v1/symbols", {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json"
      },
      cache: "no-store"
    });

    const body = await response.text();

    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.status(response.status).send(body);
  } catch (error) {
    return res.status(502).json({ error: "Nie udało się połączyć z OTCFeed" });
  }
};
