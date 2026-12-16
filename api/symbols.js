
module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const key = process.env.OTCFEED_API_KEY;

  if (!key) {
    return res.status(500).json({ error: "Missing API key in Vercel" });
  }

  try {
    const response = await fetch("https://otcfeed.com/v1/symbols", {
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
