const lifetime = 24 * 60 * 60 * 1000;
const maxStoredLength = 64 * 1024;

// These two lookup tables are identical for every signed-in user. Never put
// profiles, authorization decisions or arbitrary RPC responses in this cache.
function validLists(data) {
  return Array.isArray(data?.courses) && data.courses.length <= 64 &&
    data.courses.every(year => Number.isInteger(year) && year > 0 && year <= 32767) &&
    Array.isArray(data.specialties) && data.specialties.length <= 512 &&
    data.specialties.every(name => typeof name === "string" && name.length <= 300 && name.trim() !== "");
}

export function createReferenceLoader(client, backendUrl, getStorage = () => window.localStorage) {
  const key = "tn-academic-options:v1:" + new URL(backendUrl).origin;
  let inFlight;

  function read() {
    try {
      const raw = getStorage().getItem(key);
      if (!raw || raw.length > maxStoredLength) return null;
      const data = JSON.parse(raw);
      const age = Date.now() - data?.savedAt;
      if (Number.isSafeInteger(data?.savedAt) && age >= 0 && age < lifetime && validLists(data)) {
        return {courses: data.courses, specialties: data.specialties};
      }
    } catch { /* An unavailable storage area or invalid JSON is a cache miss. */ }
    return null;
  }

  async function load() {
    const [specialties, courses] = await Promise.all([
      client.from("tn_specialties").select("name").order("name"),
      client.from("tn_courses").select("course").order("course"),
    ]);
    if (specialties.error || courses.error) throw specialties.error || courses.error;
    const data = {
      specialties: specialties.data.map(row => row.name),
      courses: courses.data.map(row => row.course),
    };
    if (validLists(data)) {
      const raw = JSON.stringify({...data, savedAt: Date.now()});
      try {
        if (raw.length <= maxStoredLength) getStorage().setItem(key, raw);
      } catch { /* Quota or privacy settings must not block the editor. */ }
    }
    return data;
  }

  return function referenceData() {
    const cached = read();
    if (cached) return Promise.resolve(cached);
    inFlight ??= load().finally(() => { inFlight = undefined; });
    return inFlight;
  };
}
