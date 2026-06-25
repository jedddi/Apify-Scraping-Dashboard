// Apify Tools — backend server
// Plain Node.js, no npm packages. Proxies the Apify and Firecrawl APIs so the
// secret keys in .env never reach the browser, and serves the static dashboard.

import http from "node:http";
import https from "node:https";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, normalize } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = 3001;

// ---------------------------------------------------------------------------
// 1. Load .env manually (no dotenv dependency)
// ---------------------------------------------------------------------------
function loadEnv() {
  const envPath = join(__dirname, ".env");
  if (!existsSync(envPath)) {
    console.warn("[env] No .env file found at", envPath);
    return;
  }
  const raw = readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    // strip surrounding single or double quotes
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnv();

const APIFY_TOKEN = process.env.APIFY_TOKEN || "";
const FIRECRAWL_API_KEY = process.env.FIRECRAWL_API_KEY || "";

if (!APIFY_TOKEN) console.warn("[env] APIFY_TOKEN is not set");
if (!FIRECRAWL_API_KEY) console.warn("[env] FIRECRAWL_API_KEY is not set");

// ---------------------------------------------------------------------------
// 2. fetchJSON helper — HTTPS request returning { status, data }
// ---------------------------------------------------------------------------
function fetchJSON(urlString, options = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const { body, headers = {}, method = "GET" } = options;

    const reqHeaders = { Accept: "application/json", ...headers };
    let payload;
    if (body !== undefined) {
      payload = typeof body === "string" ? body : JSON.stringify(body);
      reqHeaders["Content-Type"] = reqHeaders["Content-Type"] || "application/json";
      reqHeaders["Content-Length"] = Buffer.byteLength(payload);
    }

    const req = https.request(
      {
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname + url.search,
        method,
        headers: reqHeaders,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let data;
          try {
            data = text ? JSON.parse(text) : null;
          } catch {
            data = { raw: text }; // non-JSON response — return it verbatim
          }
          resolve({ status: res.statusCode, data });
        });
      }
    );

    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// 3. CORS helper — applied to every response
// ---------------------------------------------------------------------------
function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function sendJSON(res, statusCode, payload) {
  setCors(res);
  res.writeHead(statusCode, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

// Read and JSON-parse a request body
function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        resolve({});
      }
    });
  });
}

// ---------------------------------------------------------------------------
// 4. Static file serving — serve *.html from this folder
// ---------------------------------------------------------------------------
async function serveStatic(req, res, pathname) {
  let rel = pathname === "/" ? "/index.html" : pathname;
  // only .html files are served as static assets
  if (!rel.endsWith(".html")) rel += ".html";

  // prevent path traversal
  const safe = normalize(rel).replace(/^(\.\.[/\\])+/, "");
  const filePath = join(__dirname, safe);

  try {
    const html = await readFile(filePath);
    setCors(res);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
  } catch {
    setCors(res);
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("404 Not Found");
  }
}

// ---------------------------------------------------------------------------
// 5. API endpoints
// ---------------------------------------------------------------------------

// POST /api/apify/run  → run an Apify actor
async function apifyRun(req, res) {
  const { actorId, input = {} } = await readBody(req);
  if (!actorId) return sendJSON(res, 400, { error: "actorId is required" });

  const id = encodeURIComponent(actorId);
  const url = `https://api.apify.com/v2/acts/${id}/runs?token=${APIFY_TOKEN}`;
  try {
    const result = await fetchJSON(url, { method: "POST", body: input });
    sendJSON(res, result.status, result.data);
  } catch (err) {
    sendJSON(res, 502, { error: String(err) });
  }
}

// GET /api/apify/run/:runId  → check run status
async function apifyRunStatus(req, res, runId) {
  const id = encodeURIComponent(runId);
  const url = `https://api.apify.com/v2/actor-runs/${id}?token=${APIFY_TOKEN}`;
  try {
    const result = await fetchJSON(url, { method: "GET" });
    sendJSON(res, result.status, result.data);
  } catch (err) {
    sendJSON(res, 502, { error: String(err) });
  }
}

// POST /api/firecrawl/scrape  → scrape a URL with Firecrawl
async function firecrawlScrape(req, res) {
  const { url, formats } = await readBody(req);
  if (!url) return sendJSON(res, 400, { error: "url is required" });

  try {
    const result = await fetchJSON("https://api.firecrawl.dev/v1/scrape", {
      method: "POST",
      headers: { Authorization: `Bearer ${FIRECRAWL_API_KEY}` },
      body: { url, formats: formats ?? ["markdown"] },
    });
    sendJSON(res, result.status, result.data);
  } catch (err) {
    sendJSON(res, 502, { error: String(err) });
  }
}

// Reddit edge-blocks unauthenticated/keyless requests from many IPs (and OAuth
// app creation is now gated), so we scrape via an Apify actor that runs from
// Reddit-friendly residential proxies. `run-sync-get-dataset-items` runs the
// actor and returns its dataset in a single (~15-30s) call.
const REDDIT_ACTOR = "vulnv~reddit-posts-search-scraper";
const REDDIT_SORTS = ["relevance", "hot", "top", "new", "comments"];

// GET /api/reddit/search?q=...&sort=...&limit=...  → search Reddit
async function redditSearch(req, res, searchParams) {
  const q = (searchParams.get("q") || "").trim();
  let sort = searchParams.get("sort") || "relevance"; // hot|new|top|relevance
  let limit = parseInt(searchParams.get("limit"), 10);
  if (!q) return sendJSON(res, 400, { error: "q is required" });
  if (!REDDIT_SORTS.includes(sort)) sort = "relevance";
  if (!Number.isFinite(limit) || limit < 1) limit = 25;

  const url = `https://api.apify.com/v2/acts/${REDDIT_ACTOR}/run-sync-get-dataset-items?token=${APIFY_TOKEN}`;
  try {
    const result = await fetchJSON(url, {
      method: "POST",
      body: { keyword: q, sort, limit, time_filter: "all" },
    });
    if (!Array.isArray(result.data)) {
      // actor returned an error object instead of dataset items
      return sendJSON(res, result.status >= 400 ? result.status : 502, {
        error: "reddit scrape failed",
        detail: result.data,
      });
    }
    // normalize to the fields the frontend renders
    const posts = result.data.map((p) => ({
      title: p.title || "(no title)",
      score: typeof p.score === "number" ? p.score : 0,
      num_comments: typeof p.num_comments === "number" ? p.num_comments : 0,
      subreddit: p.subreddit || "",
      url: p.permalink ? "https://reddit.com" + p.permalink : p.url || "",
    }));
    sendJSON(res, 200, { posts });
  } catch (err) {
    sendJSON(res, 502, { error: String(err) });
  }
}

// YouTube has no keyless public API, so we scrape its search results via
// Firecrawl with the JSON format + stealth proxy + a wait so the SPA renders.
// YouTube deprecated the public Trending/Explore feeds (they now 403), so both
// modes hit the search page with a "sort by view count" filter (`sp`):
//   keyword  → all-time, ranked by views
//   trending → uploaded this week, ranked by views (i.e. what's viral right now)
const YT_SORT_VIEWS_ALL = "CAMSAhAB"; // sort by view count, any date
const YT_SORT_VIEWS_WEEK = "CAMSBAgDEAE%3D"; // this week + sort by view count

// GET /api/youtube/search?q=...&mode=keyword|trending
async function youtubeSearch(req, res, searchParams) {
  const q = (searchParams.get("q") || "").trim();
  const mode = searchParams.get("mode") === "trending" ? "trending" : "keyword";
  if (!q) return sendJSON(res, 400, { error: "q is required" });

  const sp = mode === "trending" ? YT_SORT_VIEWS_WEEK : YT_SORT_VIEWS_ALL;
  const target = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&sp=${sp}`;

  const schema = {
    type: "object",
    properties: {
      videos: {
        type: "array",
        items: {
          type: "object",
          properties: {
            title: { type: "string" },
            viewCount: { type: "number" },
            channelName: { type: "string" },
            publishedAt: { type: "string" },
            url: { type: "string" },
            duration: { type: "string" },
          },
        },
      },
    },
  };

  try {
    const result = await fetchJSON("https://api.firecrawl.dev/v1/scrape", {
      method: "POST",
      headers: { Authorization: `Bearer ${FIRECRAWL_API_KEY}` },
      body: {
        url: target,
        formats: ["json"],
        proxy: "stealth",
        waitFor: 6000,
        jsonOptions: {
          prompt:
            "Extract the list of videos shown on this YouTube page. For each: title, viewCount as a number, channelName, publishedAt (e.g. '2 weeks ago'), the full https://www.youtube.com/watch?v=... URL, and duration (mm:ss).",
          schema,
        },
      },
    });

    // Firecrawl returns { success, data: { json: {...} } }; fetchJSON wraps that
    // body in { status, data }, so the extracted object lives at result.data.data.json
    const json = result.data && result.data.data && result.data.data.json;
    const raw = json && Array.isArray(json.videos) ? json.videos : null;
    if (!raw) {
      return sendJSON(res, result.status >= 400 ? result.status : 502, {
        error: "youtube scrape failed",
        detail: result.data,
      });
    }

    // normalize field names + types to what the frontend renders
    const videos = raw
      .map((v) => ({
        title: v.title || "(no title)",
        views:
          typeof v.viewCount === "number"
            ? v.viewCount
            : parseInt(String(v.viewCount).replace(/[^\d]/g, ""), 10) || 0,
        channel: v.channelName || v.channel || "",
        duration: v.duration || "",
        published: v.publishedAt || v.published || "",
        url: v.url || "",
      }))
      .sort((a, b) => b.views - a.views); // rank by views desc
    sendJSON(res, 200, { videos });
  } catch (err) {
    sendJSON(res, 502, { error: String(err) });
  }
}

// GET /api/linkedin/search?q=...&limit=10|20|50  → find LinkedIn posts via Firecrawl search
async function linkedinSearch(req, res, searchParams) {
  const q = (searchParams.get("q") || "").trim();
  let limit = parseInt(searchParams.get("limit"), 10);
  if (!q) return sendJSON(res, 400, { error: "q is required" });
  if (!Number.isFinite(limit) || ![10, 20, 50].includes(limit)) limit = 10;

  const query = `site:linkedin.com/posts ${q}`;
  try {
    const result = await fetchJSON("https://api.firecrawl.dev/v1/search", {
      method: "POST",
      headers: { Authorization: `Bearer ${FIRECRAWL_API_KEY}` },
      body: {
        query,
        limit,
        scrapeOptions: { formats: ["markdown"], onlyMainContent: true },
      },
    });

    // Firecrawl /v1/search returns { success, data: [ {url,title,description,markdown} ] };
    // fetchJSON wraps that body in { status, data }, so the array is result.data.data
    const raw = result.data && Array.isArray(result.data.data) ? result.data.data : null;
    if (!raw) {
      return sendJSON(res, result.status >= 400 ? result.status : 502, {
        error: "linkedin search failed",
        detail: result.data,
      });
    }

    const items = raw.map((r) => {
      const title = r.title || "";
      // author = text before "on LinkedIn" in the title
      const m = title.match(/^(.*?)\s+on LinkedIn/i);
      const authorName = (m ? m[1] : title).trim() || "Unknown";
      return {
        authorName,
        text: r.description || r.markdown || "",
        url: r.url || "",
      };
    });
    sendJSON(res, 200, { items });
  } catch (err) {
    sendJSON(res, 502, { error: String(err) });
  }
}

// GET /api/shopee/search?q=...  → find Shopee PH product listings via Firecrawl search
//
// Firecrawl /v1/search has no sort param, so we return ~20 results in relevance
// order and let the frontend re-sort by price client-side. We filter to genuine
// shopee.ph product URLs and parse the peso price out of the title/description.
function cleanShopeeName(title, markdown) {
  let name = (title || "").trim();
  if (!name && markdown) name = markdown.split(/\r?\n/)[0].trim();
  // strip trailing Shopee branding: "| Shopee Philippines", "- Shopee", "| Shopee", etc.
  name = name.replace(/\s*[|\-–]\s*Shopee(\s+Philippines)?\s*$/i, "");
  // strip a trailing price some titles append, e.g. "… ₱1,299.00"
  name = name.replace(/\s*(?:₱|PHP|P)\s?[\d,]+(?:\.\d{1,2})?\s*$/i, "");
  return name.replace(/\s+/g, " ").trim();
}

function extractShopeePrice(text) {
  const m = String(text || "").match(/(?:₱|PHP|P)\s?([\d,]+(?:\.\d{1,2})?)/i);
  return m ? "₱" + m[1] : "";
}

async function shopeeSearch(req, res, searchParams) {
  const q = (searchParams.get("q") || "").trim();
  if (!q) return sendJSON(res, 400, { error: "q is required" });

  const query = `site:shopee.ph ${q}`;
  try {
    const result = await fetchJSON("https://api.firecrawl.dev/v1/search", {
      method: "POST",
      headers: { Authorization: `Bearer ${FIRECRAWL_API_KEY}` },
      body: {
        query,
        limit: 20,
        scrapeOptions: { formats: ["markdown"], onlyMainContent: true },
      },
    });

    // Firecrawl /v1/search returns { success, data: [ {url,title,description,markdown} ] };
    // fetchJSON wraps that body in { status, data }, so the array is result.data.data
    const raw = result.data && Array.isArray(result.data.data) ? result.data.data : null;
    if (!raw) {
      return sendJSON(res, result.status >= 400 ? result.status : 502, {
        error: "shopee search failed",
        detail: result.data,
      });
    }

    const items = raw
      .filter((r) => {
        const u = r.url || "";
        let host;
        try {
          host = new URL(u).hostname;
        } catch {
          return false;
        }
        if (host !== "shopee.ph" && !host.endsWith(".shopee.ph")) return false;
        // exclude non-product pages (buyer dashboard, search results, category lists, homepage)
        if (/\/buyer\//i.test(u) || /\/search\b/i.test(u) || /\/list\b/i.test(u)) return false;
        try {
          if (new URL(u).pathname === "/") return false;
        } catch {}
        return true;
      })
      .map((r) => {
        const blob = [r.title, r.description, r.markdown].filter(Boolean).join(" ");
        let description = (r.description || r.markdown || "").replace(/\s+/g, " ").trim();
        if (description.length > 300) description = description.slice(0, 300).trim() + "…";
        return {
          name: cleanShopeeName(r.title, r.markdown) || "(no title)",
          price: extractShopeePrice(blob),
          description,
          url: r.url || "",
        };
      });
    sendJSON(res, 200, { items });
  } catch (err) {
    sendJSON(res, 502, { error: String(err) });
  }
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const { pathname } = url;
  const method = req.method;

  // CORS preflight
  if (method === "OPTIONS") {
    setCors(res);
    res.writeHead(204);
    return res.end();
  }

  // API routes
  if (method === "POST" && pathname === "/api/apify/run") {
    return apifyRun(req, res);
  }

  const runMatch = pathname.match(/^\/api\/apify\/run\/([^/]+)$/);
  if (method === "GET" && runMatch) {
    return apifyRunStatus(req, res, decodeURIComponent(runMatch[1]));
  }

  if (method === "POST" && pathname === "/api/firecrawl/scrape") {
    return firecrawlScrape(req, res);
  }

  if (method === "GET" && pathname === "/api/reddit/search") {
    return redditSearch(req, res, url.searchParams);
  }

  if (method === "GET" && pathname === "/api/youtube/search") {
    return youtubeSearch(req, res, url.searchParams);
  }

  if (method === "GET" && pathname === "/api/linkedin/search") {
    return linkedinSearch(req, res, url.searchParams);
  }

  if (method === "GET" && pathname === "/api/shopee/search") {
    return shopeeSearch(req, res, url.searchParams);
  }

  // Static assets (GET only)
  if (method === "GET") {
    return serveStatic(req, res, pathname);
  }

  sendJSON(res, 404, { error: "Not found" });
});

server.listen(PORT, () => {
  console.log(`Apify Tools backend running at http://localhost:${PORT}`);
});
