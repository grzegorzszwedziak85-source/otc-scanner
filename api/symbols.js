
export default async function handler(request) {
  const apiKey = process.env.OTCFEED_API_KEY;

  if (!apiKey) {
    return Response.json(
      { error: "Brak klucza API w Vercel" },
      { status: 500 }
    );
  }

  try {
    const response = await fetch(
      "https://otcfeed.com/v1/symbols",
      {
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Accept": "application/json"
        },
        cache: "no-store"
      }
    );

    const data = await response.text();

    return new Response(data, {
      status: response.status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
      }
    });
  } catch (error) {
    return Response.json(
      { error: "Nie udało się połączyć z OTCFeed" },
      { status: 502 }
    );
  }
}
