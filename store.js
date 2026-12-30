// Saved checks, kept on this phone in IndexedDB.
let opening;
const open = () => opening ??= new Promise((ok, no) => {
  const r = indexedDB.open('road-weather-log', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('checks', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result);
  r.onerror = () => { opening = null; no(r.error); };
});

async function run(mode, work) {
  const db = await open();
  return new Promise((ok, no) => {
    const tx = db.transaction('checks', mode);
    const req = work(tx.objectStore('checks'));
    tx.oncomplete = () => ok(req?.result);
    tx.onerror = tx.onabort = () => no(tx.error);
  });
}

export const allChecks = async () =>
  (await run('readonly', s => s.getAll())).sort((a, b) => b.time.localeCompare(a.time));
// add() refuses an id that already exists, so a saved check is never overwritten.
export const addCheck = check => run('readwrite', s => s.add(check));
export const addMany = checks => run('readwrite', s => { for (const c of checks) s.add(c); });
