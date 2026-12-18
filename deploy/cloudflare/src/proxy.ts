const requiredKeys = [
  "TALANT_SITE_URL",
  "DJANGO_SECRET_KEY",
  "DATABASE_URL",
  "TALANT_S3_ENDPOINT_URL",
  "TALANT_S3_REGION",
  "TALANT_S3_BUCKET",
  "TALANT_S3_ACCESS_KEY_ID",
  "TALANT_S3_SECRET_ACCESS_KEY",
  "SMTP_HOST",
  "TALANT_FROM_EMAIL",
] as const;

const optionalKeys = [
  "SMTP_PORT",
  "SMTP_TLS",
  "SMTP_USER",
  "SMTP_PASSWORD",
] as const;

// WSGI treats dashes and underscores in header names alike.
const proxyHeaders = new Set([
  "cf-container-target-port", "cf-connecting-ip", "forwarded",
  "x-forwarded-for", "x-forwarded-host", "x-forwarded-port", "x-forwarded-proto",
  "x-forwarded-protocol", "x-forwarded-ssl", "x-real-ip", "x-talant-client-ip",
  "script-name", "path-info",
]);

export type AppConfig = Partial<Record<(typeof requiredKeys)[number] | (typeof optionalKeys)[number], string>>;

export function containerEnvironment(bindings: AppConfig): Record<string, string> {
  const values: Record<string, string> = {
    TALANT_ENV: "production",
    TALANT_STORAGE_BACKEND: "s3",
    TRUST_HTTPS_PROXY: "1",
    TALANT_TRUST_CF_CLIENT_IP: "1",
  };
  for (const key of requiredKeys) {
    const value = bindings[key];
    if (!value?.trim()) throw new Error(`Missing binding: ${key}`);
    values[key] = value;
  }
  for (const key of optionalKeys) {
    const value = bindings[key];
    if (value !== undefined && value !== "") values[key] = value;
  }
  return values;
}

function unavailable(): Response {
  return new Response("Сервис временно недоступен. Попробуйте позже.", {
    status: 503,
    headers: { "Cache-Control": "no-store", "Retry-After": "10" },
  });
}

export async function forwardRequest(
  request: Request,
  bindings: AppConfig,
  forward: (sanitized: Request) => Promise<Response>,
): Promise<Response> {
  try {
    const config = containerEnvironment(bindings);
    const canonical = new URL(config.TALANT_SITE_URL);
    if (canonical.protocol !== "https:" || canonical.href !== canonical.origin + "/") return unavailable();
    const url = new URL(request.url);
    if (url.host !== canonical.host) return new Response("Адрес не найден.", { status: 404 });
    if (url.protocol !== "https:") {
      return Response.redirect(canonical.origin + url.pathname + url.search, 308);
    }

    const headers = new Headers(request.headers);
    for (const key of [...headers.keys()]) {
      if (proxyHeaders.has(key.toLowerCase().replaceAll("_", "-"))) headers.delete(key);
    }
    headers.set("Host", canonical.host);
    headers.set("X-Forwarded-Proto", "https");
    const ip = request.headers.get("CF-Connecting-IP");
    if (request.cf && ip) headers.set("X-Talant-Client-IP", ip);

    const response = await forward(new Request(request, { headers, redirect: "manual" }));
    if (response.status >= 500) {
      // The container SDK can include cold-start diagnostics in plain-text responses.
      await response.body?.cancel();
      return unavailable();
    }
    return response;
  } catch {
    // Configuration and upstream failures can contain credentials or private request URLs.
    return unavailable();
  }
}
