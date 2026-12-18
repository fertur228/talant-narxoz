import { MAX_BYTES, validate } from "./validate.ts";

const base = Deno.env.get("SUPABASE_URL")!;
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
const bucket = "tn-private";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const privateHeaders = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
};
type Entry = {
  id: string;
  owner_id: string;
  display_name: string;
  mime_type: string;
  size_bytes: number;
};
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: privateHeaders });
const fail = (message: string, status: number) =>
  json({ error: message }, status);
function server(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("apikey", service);
  headers.set("Authorization", "Bearer " + service);
  return fetch(base + path, { ...init, headers });
}
function rpc(name: string, body: unknown) {
  return server("/rest/v1/rpc/" + name, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
async function identity(req: Request) {
  const authorization = req.headers.get("Authorization");
  if (
    !authorization?.startsWith("Bearer ") || authorization === "Bearer " + anon
  ) return null;
  const headers = { apikey: anon, Authorization: authorization };
  const [user, role] = await Promise.all([
    fetch(base + "/auth/v1/user", { headers }),
    fetch(base + "/rest/v1/rpc/tn_role", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: "{}",
    }),
  ]);
  if (!user.ok || !role.ok) return null;
  const [profile, appRole] = await Promise.all([user.json(), role.json()]);
  return uuid.test(profile.id) &&
      ["student", "company", "university"].includes(appRole)
    ? { id: profile.id, role: appRole }
    : null;
}
async function garbage() {
  const pending = await rpc("tn_media_garbage", {});
  if (!pending.ok) return;
  for (const file of await pending.json() as Entry[]) {
    const removed = await server(
      "/storage/v1/object/" + bucket + "/" + file.owner_id + "/" + file.id,
      { method: "DELETE" },
    );
    if (removed.ok || removed.status === 404) {
      await server(
        "/rest/v1/tn_files?id=eq." + file.id + "&retired_at=not.is.null",
        { method: "DELETE" },
      );
    }
  }
}
function queueCleanup() {
  const runtime = (globalThis as unknown as {
    EdgeRuntime?: { waitUntil(p: Promise<unknown>): void };
  }).EdgeRuntime;
  runtime?.waitUntil(garbage().catch(() => {}));
}
async function limitedBody(req: Request) {
  const reader = req.body?.getReader();
  if (!reader) return new Uint8Array();
  const pieces: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new Error("Размер файла должен быть не больше 10 МБ.");
    }
    pieces.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of pieces) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
async function handler(req: Request) {
  const url = new URL(req.url);
  const user = await identity(req);
  if (req.method === "POST") {
    if (!user) return fail("Войдите в подтверждённый аккаунт.", 401);
    const kind = url.searchParams.get("kind") || "";
    const name = (url.searchParams.get("name") || "").replace(
      /[\u0000-\u001f\u007f/\\]/g,
      "",
    ).slice(0, 180);
    if (!name || !["avatar", "avatar_original", "portfolio", "logo"].includes(kind)) {
      return fail("Проверьте тип и имя файла.", 400);
    }
    if (kind === "logo" ? user.role === "student" : user.role !== "student") {
      return fail("Недостаточно прав.", 403);
    }
    if (Number(req.headers.get("content-length")) > MAX_BYTES) {
      return fail("Размер файла должен быть не больше 10 МБ.", 413);
    }
    let bytes: Uint8Array, mime: string;
    try {
      bytes = await limitedBody(req);
      mime = await validate(bytes, name, kind);
    } catch (error) {
      return fail((error as Error).message, 400);
    }
    const id = crypto.randomUUID();
    const record = await server("/rest/v1/tn_files", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id,
        owner_id: user.id,
        kind,
        display_name: name,
        mime_type: mime,
        size_bytes: bytes.length,
      }),
    });
    if (!record.ok) return fail("Не удалось сохранить сведения о файле.", 503);
    const uploaded = await server(
      "/storage/v1/object/" + bucket + "/" + user.id + "/" + id,
      {
        method: "POST",
        headers: { "Content-Type": mime, "cache-control": "no-store" },
        body: bytes as BodyInit,
      },
    );
    if (!uploaded.ok) {
      await server("/rest/v1/tn_files?id=eq." + id, { method: "DELETE" });
      return fail("Хранилище не приняло файл. Повторите загрузку.", 503);
    }
    queueCleanup();
    return json({ id }, 201);
  }
  if (!["GET", "HEAD"].includes(req.method)) {
    return fail("Метод недоступен.", 405);
  }
  const id = url.searchParams.get("id") || "",
    token = url.searchParams.get("share") || "";
  if (!uuid.test(id) || token.length > 180) {
    return fail("Файл недоступен.", 404);
  }
  const access = await rpc("tn_file_access", {
    p_file: id,
    p_user: token ? null : (user?.id ?? null),
    p_token: token || null,
  });
  if (!access.ok) return fail("Не удалось проверить доступ к файлу.", 503);
  const [file]: Entry[] = await access.json();
  if (!file) return fail("Файл недоступен.", 404);
  const headers = new Headers();
  if (req.headers.has("Range")) headers.set("Range", req.headers.get("Range")!);
  const object = await server(
    "/storage/v1/object/authenticated/" + bucket + "/" + file.owner_id + "/" +
      id,
    { method: req.method, headers },
  );
  if (!object.ok) {
    return fail("Файл недоступен.", object.status === 416 ? 416 : 404);
  }
  const out = new Headers(privateHeaders);
  for (const k of ["Accept-Ranges", "Content-Length", "Content-Range"]) {
    if (object.headers.has(k)) out.set(k, object.headers.get(k)!);
  }
  out.set("Content-Type", file.mime_type);
  out.set(
    "Content-Disposition",
    "inline; filename*=UTF-8''" + encodeURIComponent(file.display_name),
  );
  return new Response(req.method === "HEAD" ? null : object.body, {
    status: object.status,
    headers: out,
  });
}
Deno.serve((req) =>
  handler(req).catch(() => fail("Сервис файлов временно недоступен.", 503))
);
