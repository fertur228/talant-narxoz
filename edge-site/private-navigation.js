import {authStorageKey, sb, syncMediaSession} from "./shared.js";

export function watchAccountChanges(initialSession, clearWorkspace) {
  if (location.pathname.startsWith("/accounts/") && !/^\/accounts\/nickname\/?$/.test(location.pathname)) return;
  const userId = initialSession?.user?.id ?? null;
  let checking = false;

  // Storage events come only from OTHER documents, so a successful login or
  // logout here can finish updating its media cookie and follow its own redirect.
  window.addEventListener("storage", async event => {
    if (event.key !== authStorageKey && event.key !== null) return;
    if (event.storageArea !== window.localStorage) return;
    if (event.newValue) {
      try {
        if (JSON.parse(event.newValue)?.user?.id === userId) return;
      } catch { /* Recheck an unrecognised session record with the auth client. */ }
    }
    if (checking) return;
    checking = true;
    clearWorkspace?.();
    document.documentElement.style.display = "none";
    try {
      const {data: {session}, error} = await sb.auth.getSession();
      if (!error) await syncMediaSession(session);
    } catch {
      // The hidden document must still reload if the connection dropped.
    } finally {
      location.reload();
    }
  });

  document.addEventListener("talant:restore-private-page", async event => {
    if (!userId || !/^\/students\/(?:me|profile)\/edit\/?$/.test(location.pathname) ||
        !document.querySelector("#student-editor [data-cancel]:not([hidden])")) return;
    event.preventDefault();
    try {
      const {data: {session}, error} = await sb.auth.getSession();
      if (!error && session?.user?.id === userId) {
        // Never trust a restored role or a cached UI for this decision.
        const result = await sb.rpc("tn_role");
        const current = await sb.auth.getSession();
        if (result.data === "student" && !result.error && current.data.session?.user?.id === userId && !checking) {
          document.documentElement.style.removeProperty("display");
          return;
        }
      }
    } catch { /* A fresh navigation will handle offline or expired sessions. */ }
    location.reload();
  });
}
