import { test } from "node:test";
import assert from "node:assert/strict";
import handler from "../projects/dtc-image-package/api/asset-proxy.mjs";

const HOST = "8b72080bbbd80302c40de95d14ca24ca.r2.cloudflarestorage.com";
const IMAGE_URL = `https://${HOST}/bucket/runs/1/outputs/a.png?X-Amz-Signature=abc`;

// Runs the handler with a fake fetch. `upstream` is a Response, or an Error to throw.
async function call(t, url, { upstream, method = "GET" } = {}) {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    if (upstream instanceof Error) throw upstream;
    return upstream;
  });
  const res = {
    statusCode: 200,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(body) { this.body = Buffer.from(body); },
  };
  await handler({ method, url: `/?url=${encodeURIComponent(url)}` }, res);
  return { status: res.statusCode, headers: res.headers, body: res.body, fetches: fetchMock.mock.calls };
}

const image = (type, body = "pixels") => new Response(body, { headers: { "content-type": type } });

for (const type of ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]) {
  test(`asset-proxy serves a stored ${type}`, async (t) => {
    const r = await call(t, IMAGE_URL, { upstream: image(type) });
    assert.equal(r.status, 200);
    assert.equal(r.body.toString(), "pixels");
    assert.deepEqual(r.headers, {
      "content-type": type,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    });
    const [url, init] = r.fetches[0].arguments;
    assert.equal(url, IMAGE_URL);
    assert.equal(init.redirect, "manual");
    assert.ok(init.signal instanceof AbortSignal);
  });
}

test("asset-proxy sends the checked content type without parameters", async (t) => {
  const r = await call(t, IMAGE_URL, { upstream: image("IMAGE/PNG; charset=utf-8") });
  assert.equal(r.status, 200);
  assert.equal(r.headers["content-type"], "image/png");
});

test("asset-proxy serves an image of exactly the size limit", async (t) => {
  const r = await call(t, IMAGE_URL, { upstream: image("image/png", new Uint8Array(25 * 1024 * 1024)) });
  assert.equal(r.status, 200);
  assert.equal(r.body.length, 25 * 1024 * 1024);
});

const refusedUrls = {
  "no address": "",
  "text that is not an address": "not a url",
  "http": `http://${HOST}/a.png`,
  "another host": "https://example.com/a.png",
  "a host that starts like ours": `https://${HOST}.example.com/a.png`,
  "a host that ends like ours": `https://x${HOST}/a.png`,
  "a subdomain of our host": `https://x.${HOST}/a.png`,
  "our host in the path": `https://example.com/https://${HOST}/a.png`,
  "a user name": `https://user@${HOST}/a.png`,
  "our host as the user name": `https://${HOST}@example.com/a.png`,
  "our host as the user name with a password": `https://${HOST}:pw@example.com/a.png`,
  "a port": `https://${HOST}:8443/a.png`,
  "the default port": `https://${HOST}:443/a.png`,
};

for (const [name, url] of Object.entries(refusedUrls)) {
  test(`asset-proxy refuses ${name}`, async (t) => {
    const r = await call(t, url, { upstream: image("image/png") });
    assert.equal(r.status, 400);
    assert.equal(r.body.toString(), "bad url");
    assert.equal(r.fetches.length, 0);
  });
}

test("asset-proxy allows GET only", async (t) => {
  const r = await call(t, IMAGE_URL, { upstream: image("image/png"), method: "POST" });
  assert.equal(r.status, 405);
  assert.equal(r.headers.allow, "GET");
  assert.equal(r.fetches.length, 0);
});

const upstreamProblems = {
  "svg": () => image("image/svg+xml", "<svg/>"),
  "html": () => image("text/html", "<p>hi</p>"),
  "a missing content type": () => new Response(new Uint8Array(4)),
  "a redirect": () => new Response("pixels", { status: 302, headers: { location: "https://example.com/", "content-type": "image/png" } }),
  "an upstream error": () => new Response("upstream detail", { status: 403, headers: { "content-type": "image/png" } }),
  "a too large answer": () => image("image/png", new Uint8Array(25 * 1024 * 1024 + 1)),
  "a failed fetch": () => new Error(`upstream detail ${IMAGE_URL}`),
};

for (const [name, upstream] of Object.entries(upstreamProblems)) {
  test(`asset-proxy answers ${name} with a fixed 502`, async (t) => {
    const r = await call(t, IMAGE_URL, { upstream: upstream() });
    assert.equal(r.status, 502);
    assert.equal(r.body.toString(), "image unavailable");
    assert.equal(r.headers["content-type"], "text/plain");
    assert.equal(r.headers["x-content-type-options"], "nosniff");
    assert.equal(r.fetches.length, 1);
  });
}
