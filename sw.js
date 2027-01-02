/* Lets the installed app open without internet. The newest version is always tried first. */
const C = "quran-app-31", F = "quran-fonts-3", LIB = "quran-lib-2", REC = "quran-rec-1";
const SHELL = ["./", "manifest.json", "icon-192.png", "space.jpg"];
/* the opening page and its pictures: useful offline, but the app installs without them */
const MORE = ["choose.html", "journey-space.webp", "journey-garden.webp", "journey-court.webp", "icon-forest.webp", "icon-court.webp", "welcome.html", "forest.webp", "court.webp", "court-night.webp", "tour-garden.html", "tour-courtyard.html", "welcome-simple.html", "questions.html", "mushaf-cover.webp", "mushaf-pages.webp", "rahel.webp", "kaaba.webp", "kaaba-depth.webp", "nabawi.webp", "nabawi-depth.webp", "earth.webp"];
/* the app's own fonts, kept from one version to the next. A changed font needs a new file name */
const FONTS = ["font-readex-pro.woff2", "font-amiri-quran.woff2", "font-nastaliq-urdu.woff2"];
self.addEventListener("install", e => e.waitUntil(
  caches.open(C).then(c => c.addAll(SHELL.map(u => new Request(u, {cache: "reload"})))).then(() => caches.open(C)).then(c => c.add("privacy.html").catch(() => {})).then(() => caches.open(C)).then(c => Promise.all(MORE.map(u => c.add(new Request(u, {cache: "reload"})).catch(() => {})))).then(() => caches.open(F)).then(c => Promise.all(FONTS.map(async u => { if (!await c.match(u)) await c.add(u); }))).catch(() => {}).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(
  caches.keys().then(k => Promise.all(k.filter(x => x.startsWith("quran-") && x !== C && x !== F && x !== LIB && x !== REC).map(x => caches.delete(x)))).then(() => self.clients.claim())));
async function page(e, at = "./") {
  const c = await caches.open(C), old = await c.match(at);
  const net = fetch(at, {cache: "no-cache"}).then(async r => { if (r.ok) await c.put(at, r.clone()); return r; });
  e.waitUntil(net.catch(() => {}));
  if (!old) return net;
  const slow = new Promise(r => setTimeout(() => r(old), 4000));
  return Promise.race([net.then(r => r.ok ? r : old, () => old), slow]);
}
/* icon and app details: saved copy at once, refreshed quietly for next time */
async function asset(e) {
  const c = await caches.open(C), old = await c.match(e.request);
  const net = fetch(e.request.url, {cache: "no-cache"}).then(async r => { if (r.ok) await c.put(e.request, r.clone()); return r; });
  e.waitUntil(net.catch(() => {}));
  return old || net;
}
async function font(e, box = F) {
  const req = e.request, c = await caches.open(box), old = await c.match(req);
  const net = () => fetch(req).then(r => { if (r.ok) e.waitUntil(c.put(req, r.clone()).catch(() => {})); return r; });
  if (!old) return net();
  return old;
}
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  const u = new URL(e.request.url);
  if (e.request.mode === "navigate") {
    const home = new URL("./", self.location).pathname;
    if (u.origin === location.origin && (u.pathname === home || u.pathname === home + "index.html")) e.respondWith(page(e));
    else if (u.origin === location.origin && u.pathname === home + "privacy.html") e.respondWith(page(e, "privacy.html"));
    else if (u.origin === location.origin && MORE.some(x => x.endsWith(".html") && u.pathname === home + x)) e.respondWith(page(e, u.pathname.slice(home.length)));
  } else if (u.origin === location.origin && FONTS.some(x => u.pathname.endsWith("/" + x))) e.respondWith(font(e));
  else if (u.host === "cdn.jsdelivr.net" && u.pathname.startsWith("/npm/@huggingface/transformers@")) e.respondWith(font(e, LIB));
  /* the recitation checker's program files, at fixed versions. The page still compares each one with its fingerprint */
  else if (u.host === "cdn.jsdelivr.net" && (u.pathname.startsWith("/npm/@tilawa/core@") || u.pathname.startsWith("/npm/onnxruntime-web@"))) e.respondWith(font(e, REC));
  else if (u.origin === location.origin && SHELL.concat(MORE).some(x => x !== "./" && u.pathname.endsWith("/" + x)))
    e.respondWith(asset(e));
});
