import assert from "node:assert/strict";
import test from "node:test";
import { containerEnvironment, forwardRequest } from "../src/proxy.ts";

const config = {
  TALANT_SITE_URL: "https://talant.example.test",
  DATABASE_URL: "test-setting",
  DJANGO_SECRET_KEY: "test-setting",
  TALANT_S3_REGION: "test-region",
  TALANT_S3_BUCKET: "test-bucket",
  TALANT_S3_ACCESS_KEY_ID: "test-setting",
  TALANT_S3_SECRET_ACCESS_KEY: "test-setting",
  TALANT_S3_ENDPOINT_URL: "https://objects.example.test",
  SMTP_HOST: "smtp.example.test",
  TALANT_FROM_EMAIL: "talant@example.test",
};

test("passes only Django configuration and enforces production storage and proxy settings", () => {
  const actual = containerEnvironment({
    ...config, TALANT_DEBUG: "1", TOKEN_FOR_WRANGLER: "unrelated",
    TALANT_ENV: "development", TALANT_STORAGE_BACKEND: "filesystem", SMTP_PORT: "465",
  });
  assert.deepEqual(actual, {
    ...config, SMTP_PORT: "465", TALANT_ENV: "production", TALANT_STORAGE_BACKEND: "s3",
    TRUST_HTTPS_PROXY: "1", TALANT_TRUST_CF_CLIENT_IP: "1",
  });
  for (const key of Object.keys(config)) {
    assert.throws(() => containerEnvironment({ ...config, [key]: "" }));
  }
});

test("passes request and response streams, credentials and Django redirect headers", async () => {
  const request = new Request(config.TALANT_SITE_URL + "/students/me/edit/?tab=photo", {
    method: "POST", body: new Uint8Array([0, 255, 10, 128]),
    headers: { Cookie: "session=fixture", "Content-Type": "application/octet-stream", "X-Talant-Form": "1" },
  });
  const res = await forwardRequest(request, config, async forwarded => {
    assert.equal(forwarded.method, "POST");
    assert.equal(forwarded.redirect, "manual");
    assert.equal(forwarded.url, request.url);
    assert.equal(forwarded.headers.get("Cookie"), "session=fixture");
    assert.equal(forwarded.headers.get("X-Talant-Form"), "1");
    assert.deepEqual(new Uint8Array(await forwarded.arrayBuffer()), new Uint8Array([0, 255, 10, 128]));
    const headers = new Headers({ "X-Talant-Location": "/students/me/" });
    headers.append("Set-Cookie", "session=next; Secure; HttpOnly");
    headers.append("Set-Cookie", "csrf=next; Secure");
    return new Response(null, { status: 204, headers });
  });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("X-Talant-Location"), "/students/me/");
  assert.equal(res.headers.getSetCookie().length, 2);
});

test("replaces proxy headers and ignores client commands to select a container port", async () => {
  for (const cf of [undefined, { colo: "TEST" }]) {
    const request = new Request(config.TALANT_SITE_URL, { headers: {
      Host: "unexpected.example", "X-Forwarded-Proto": "http", "CF-Container-Target-Port": "123",
      "Forwarded": "proto=http", "X-Forwarded-For": "192.0.2.1", "X-Forwarded-Host": "other.example",
      "X-Talant-Client-IP": "192.0.2.6", "CF-Connecting-IP": "192.0.2.20",
      "X_TALANT_CLIENT_IP": "192.0.2.7",
    } });
    Object.defineProperty(request, "cf", { value: cf });
    let forwarded;
    const res = await forwardRequest(request, config, async r => {
      forwarded = r; return new Response(null, { status: 200 });
    });
    assert.equal(res.status, 200);
    assert.equal(forwarded.headers.get("Host"), "talant.example.test");
    assert.equal(forwarded.headers.get("X-Forwarded-Proto"), "https");
    assert.equal(forwarded.headers.get("X-Talant-Client-IP"), cf ? "192.0.2.20" : null);
    for (const key of ["Forwarded", "X-Forwarded-Host", "X-Forwarded-For", "CF-Container-Target-Port", "X_TALANT_CLIENT_IP"]) {
      assert.equal(forwarded.headers.get(key), null);
    }
  }
});

test("rejects unconfigured origins and redirects insecure requests to the canonical address", async () => {
  let calls = 0;
  const forward = async () => { calls++; return new Response(); };
  for (const invalid of ["", "http://talant.example.test", "https://name@talant.example.test", "https://talant.example.test/docs"]) {
    assert.equal((await forwardRequest(new Request(config.TALANT_SITE_URL), { ...config, TALANT_SITE_URL: invalid }, forward)).status, 503);
  }
  assert.equal((await forwardRequest(new Request("https://another.example"), config, forward)).status, 404);
  const redirect = await forwardRequest(new Request("http://talant.example.test/jobs/?q=test"), config, forward);
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get("Location"), "https://talant.example.test/jobs/?q=test");
  assert.equal(calls, 0);
});

test("keeps startup diagnostics out of public responses", async () => {
  const r = new Request(config.TALANT_SITE_URL);
  for (const upstream of [async () => { throw Error("internal detail"); }, async () => new Response("internal detail", {status: 500})]) {
    const res = await forwardRequest(r, config, upstream);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.doesNotMatch(await res.text(), /internal detail/);
  }
});
