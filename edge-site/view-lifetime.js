// Parked screens keep their controls and resources until the router evicts them.
export function isRetained(element) {
  return element.isConnected || Boolean(element.closest("[data-tn-retained]"));
}

const cleanups = new Map();
let observer;

function cleanupRemoved() {
  for (const [release, element] of cleanups) {
    if (!isRetained(element)) release();
  }
}

function cleanupEvicted(event) {
  const root = event.detail?.root;
  if (!root) return;
  for (const [release, element] of cleanups) {
    if (root.contains(element)) release();
  }
}

export function onViewRemoved(element, dispose) {
  if (!observer) {
    observer = new MutationObserver(cleanupRemoved);
    observer.observe(document.body, {subtree: true, childList: true});
    document.addEventListener("talant:dispose-view", cleanupEvicted);
  }
  function release() {
    if (!cleanups.delete(release)) return;
    if (!cleanups.size) {
      observer.disconnect();
      observer = null;
      document.removeEventListener("talant:dispose-view", cleanupEvicted);
    }
    dispose();
  }
  cleanups.set(release, element);
  return release;
}
