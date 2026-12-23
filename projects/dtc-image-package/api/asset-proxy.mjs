// GET /api/asset-proxy?url=<encoded https url>
//
// Fetches one Runflow result image server-side and returns it same-origin, so
// the browser doesn't trip on CORS when it downloads the generated images for
// display + ZIPing.
//
// The hub deploys this file as a function, and vite.config.ts mounts the same
// handler in the dev server. It uses plain Node response calls only, because
// the dev server has no `res.status()` helpers.

// Runflow's image storage. Uploads and run results are signed links on this host.
const IMAGE_HOSTS = ["8b72080bbbd80302c40de95d14ca24ca.r2.cloudflarestorage.com"];

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"];

// Keeps the memory of the function small. Vercel itself stops an answer without
// streaming at 4.5 MB.
const MAX_BYTES = 25 * 1024 * 1024;

// Covers the whole download. Stays below the function's 60s maxDuration.
const TIMEOUT_MS = 30_000;

// The text before the path must be exactly "https://<host>/". This also refuses
// a user name, a password or a port, because each one changes that text.
function isImageUrl(value) {
  return IMAGE_HOSTS.some((host) => value.startsWith(`https://${host}/`));
}

function requestedUrl(req) {
  try {
    return new URL(req.url, "http://x").searchParams.get("url") ?? "";
  } catch {
    return "";
  }
}

async function fetchImage(url) {
  const upstream = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  const type = (upstream.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (upstream.status !== 200 || !IMAGE_TYPES.includes(type)) {
    await upstream.body?.cancel();
    throw new Error("not an image");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of upstream.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error("image too large");
    chunks.push(chunk);
  }
  return { type, body: Buffer.concat(chunks) };
}

function send(res, status, type, body) {
  res.statusCode = status;
  res.setHeader("content-type", type);
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("content-security-policy", "default-src 'none'; sandbox");
  res.end(body);
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("allow", "GET");
    return send(res, 405, "text/plain", "method not allowed");
  }
  const url = requestedUrl(req);
  if (!isImageUrl(url)) return send(res, 400, "text/plain", "bad url");
  try {
    const { type, body } = await fetchImage(url);
    send(res, 200, type, body);
  } catch {
    send(res, 502, "text/plain", "image unavailable");
  }
}
