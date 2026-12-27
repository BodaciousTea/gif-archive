const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": status === 200 ? "public, max-age=300" : "no-store",
    },
  });
}

function decodeHtml(value = "") {
  return value
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replace(/\s+/g, " ")
    .trim();
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

    const requestUrl = new URL(request.url);
    const query = requestUrl.searchParams.get("q")?.trim();

    if (!query) {
      return json({
        working: true,
        message: "Add ?q=your quote to search The Sopranos.",
        example: `${requestUrl.origin}/?q=dead`,
      });
    }

    if (query.length > 100) return json({ error: "Search is too long." }, 400);

    let unavailable = false;
    for (const lookup of [searchYarn, searchTenor]) {
      try {
        const results = await lookup(query);
        if (results.length) return json({ query, count: results.length, results });
      } catch {
        unavailable = true;
      }
    }
    if (unavailable) return json({ error: "Live search is unavailable." }, 502);
    return json({ query, count: 0, results: [] });
  },
};

async function searchYarn(query) {
  const braveQuery = `(site:yarn.co/yarn-clip OR site:getyarn.io/yarn-clip) "The Sopranos" ${query}`;
  const braveUrl = `https://search.brave.com/search?q=${encodeURIComponent(braveQuery)}&source=web`;

  let response;
  try {
    response = await fetch(braveUrl, {
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
      },
      signal: AbortSignal.timeout(6000),
      cf: { cacheTtl: 300, cacheEverything: true },
    });
  } catch {
    throw new Error("Yarn lookup unavailable");
  }

  if (!response.ok) throw new Error("Yarn lookup unavailable");

  const html = await response.text();
  const clipPattern = /https?:\/\/(?:[a-z0-9-]+\.)*(?:yarn\.co|getyarn\.io)\/yarn-clip\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/gif)?/gi;
  const results = [];
  const seen = new Set();

  for (const match of html.matchAll(clipPattern)) {
    const id = match[1].toLowerCase();
    if (seen.has(id)) continue;

    const start = Math.max(0, match.index - 3000);
    const end = Math.min(html.length, match.index + 4000);
    const context = decodeHtml(html.slice(start, end));
    const titleMatch = context.match(/YARN\s*\|\s*(.*?)\s*\|\s*The Sopranos\b/i);
    if (!titleMatch) continue;

    seen.add(id);
    results.push({
      id,
      quote: titleMatch[1],
      show: "The Sopranos",
      gif: `https://y.getyarn.io/${id}_text.gif`,
      thumbnail: `https://y.getyarn.io/${id}_thumb.jpg`,
      yarnPage: `https://memes.yarn.co/yarn-clip/${id}/gif`,
    });

    if (results.length >= 20) break;
  }

  return results;
}

async function searchTenor(query) {
  const words = query.toLowerCase().match(/[a-z0-9]+/g) || [];
  if (!words.length) return [];
  const slug = ["the", "sopranos", ...words].join("-");
  const response = await fetch(`https://tenor.com/search/${slug}-gifs`, {
    headers: { Accept: "text/html", "Accept-Language": "en-US" },
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) throw new Error("Tenor lookup unavailable");

  const results = [];
  const seen = new Set();
  let activeClip;
  let hasGifCards = false;
  const parser = new HTMLRewriter()
    .on("a[href]", {
      element(element) {
        const link = new URL(element.getAttribute("href"), "https://tenor.com");
        if (link.origin !== "https://tenor.com" || !link.pathname.startsWith("/view/")) return;
        activeClip = link;
        element.onEndTag(() => { activeClip = undefined; });
      },
    })
    .on("a img", {
      element(element) {
        if (!activeClip) return;
        hasGifCards = true;
        const gif = element.getAttribute("src") || "";
        if (!/^https:\/\/media[0-9]*\.tenor\.com\/[^?#]+\.gif(?:[?#]|$)/i.test(gif)) return;
        const quote = element.getAttribute("alt") || "";
        const description = (activeClip.pathname + " " + quote).toLowerCase();
        if (!description.includes("soprano") || !words.every(word => description.includes(word))) return;
        const id = activeClip.pathname.match(/-(\d+)\/?$/)?.[1];
        if (!id || seen.has(id) || results.length >= 20) return;
        seen.add(id);
        results.push({ id: `tenor-${id}`, quote: quote || query, gif });
      },
    });
  const html = await parser.transform(response).text();
  if (!hasGifCards && !/no (?:gifs|results) found/i.test(decodeHtml(html))) {
    throw new Error("Tenor search results could not be read");
  }
  return results;
}
