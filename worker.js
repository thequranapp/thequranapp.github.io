/* Qayyima - small server, version 1.9.3
   Passes the app's requests to the Quran Foundation Content API and adds the keys.
   The keys are NOT in this file. They are stored in Cloudflare as secrets:
   QF_CLIENT_ID and QF_CLIENT_SECRET for the text, and, for Learn Together,
   TURN_KEY_ID, TURN_KEY_SECRET, TOGETHER_PASS (for testers) and SWITCH_PASS (for the developer's on/off page, /switch).
   INBOX_PASS opens the feedback inbox, /inbox. Without it, feedback is not accepted.
   Two more are optional, to read how much relayed data was used: CF_ACCOUNT_ID and CF_USAGE_TOKEN. */
/* the app's address, and the old one while people move across. Only these may use the server */
const SITE = "https://qayyima.co.uk", SITES = [SITE, "https://thequranapp.github.io"];
const AUTH = "https://oauth2.quran.foundation/oauth2/token";
const BASE = "https://apis.quran.foundation/content/api/v4";
const READ = "content.quran.read content.translations.read content.tafsirs.read content.audio.read content.metadata.read";
const SCOPES = [READ + " content.sync.read", READ, "content"];
const DAY = 86400;
const PER_MIN = 240; // the Quran Foundation allows fewer than 300 a minute

const SURAH = "(?:[1-9]|[1-9]\\d|10\\d|11[0-4])", ID = "[1-9]\\d{0,4}";
const KEPT = "(?:quran_core|translations|tafsirs|recitations|word_by_word_translations|word_by_word_transliterations)";
const SNAP = new RegExp(`^/resources/snapshots/${KEPT}/${ID}$`), SYNC = "/resources/sync";
const PATHS = [
  SYNC,
  "/chapters",
  "/quran/verses/(?:imlaei|qpc_hafs|indopak_nastaleeq)",
  `/quran/translations/${ID}`,
  `/verses/by_chapter/${SURAH}`,
  `/recitations/${ID}/by_chapter/${SURAH}`,
  `/tafsirs/${ID}/by_chapter/${SURAH}`,
  `/tafsirs/${ID}/by_ayah/${SURAH}:[1-9]\\d{0,2}`
].map(p => new RegExp(`^${p}$`)).concat(SNAP);
const PARAMS = {
  language: /^(en|ur)$/, words: /^(true|false)$/, fields: /^(verse_key|segments)$/,
  word_fields: /^(line_number|text_qpc_hafs,text_uthmani_tajweed)$/,
  chapter_number: new RegExp(`^${SURAH}$`), page: /^[1-9]\d{0,2}$/, per_page: /^[1-9]\d{0,2}$/,
  bootstrap: /^true$/, resources: new RegExp(`^${KEPT}:${ID}$`), sync_token: /^[\x21-\x7e]{1,4000}$/, cursor: /^[\x21-\x7e]{1,4000}$/
};

/* the cleaned address to ask for, or null if the app never asks for this */
export function clean(path, params) {
  if (!PATHS.some(r => r.test(path))) return null;
  const out = [];
  for (const [k, v] of params) {
    if (!Object.hasOwn(PARAMS, k) || !PARAMS[k].test(v) || out.some(x => x[0] === k)) return null;
    out.push([k, k === "per_page" ? String(Math.min(50, Number(v))) : v]);
  }
  out.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const q = new URLSearchParams(out).toString();
  return path + (q ? "?" + q : "");
}

class Stop extends Error { constructor(code, msg, wait) { super(msg); this.code = code; this.wait = wait; } }

let token = null, asking = null, hold = 0, sent = [], report = null;
export function reset() { token = null; asking = null; hold = 0; sent = []; report = null; }

function slot() {
  const now = Date.now();
  if (now < hold) throw new Stop(429, "Busy, try again shortly", Math.ceil((hold - now) / 1000));
  sent = sent.filter(t => now - t < 60000);
  if (sent.length >= PER_MIN) throw new Stop(429, "Busy, try again shortly", Math.max(1, Math.ceil((60000 - (now - sent[0])) / 1000)));
  sent.push(now);
}
function pause(r) {
  const n = Number(r.headers.get("retry-after"));
  const s = Number.isFinite(n) && n > 0 ? Math.min(n, 3600) : 120;
  hold = Date.now() + s * 1000;
  return new Stop(429, "Busy, try again shortly", s);
}

async function newToken(env) {
  const id = (env.QF_CLIENT_ID || "").trim(), key = (env.QF_CLIENT_SECRET || "").trim();
  if (!id || !key) throw new Stop(503, "The keys have not been added yet");
  for (const scope of SCOPES) {
    slot();
    const r = await fetch(AUTH, {
      method: "POST",
      headers: { authorization: "Basic " + btoa(id + ":" + key), "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", scope }).toString(),
      signal: AbortSignal.timeout(15000)
    });
    if (r.status === 429) throw pause(r);
    const j = await r.json().catch(() => ({}));
    if (r.ok && typeof j.access_token === "string") {
      const life = Number(j.expires_in) > 0 ? Number(j.expires_in) : 3600;
      return { id, value: j.access_token, until: Date.now() + Math.max(30, life - 300) * 1000 };
    }
    if (j.error === "invalid_scope") continue;
    if (r.status === 400 || r.status === 401 || r.status === 403) throw new Stop(502, "The keys were not accepted");
    throw new Stop(502, "Sign-in service problem (" + r.status + ")");
  }
  throw new Stop(502, "The keys do not have content access");
}
function getToken(env) {
  if (token && Date.now() < token.until) return Promise.resolve(token);
  if (!asking) asking = newToken(env).then(t => (token = t)).finally(() => { asking = null; });
  return asking;
}

async function upstream(env, address) {
  let renewed = false, again = false;
  for (;;) {
    const t = await getToken(env);
    slot();
    let r;
    try {
      r = await fetch(BASE + address, {
        headers: { "x-auth-token": t.value, "x-client-id": t.id, accept: "application/json" },
        signal: AbortSignal.timeout(SNAP.test(address) ? 900000 : 60000)
      });
    } catch { if (!again) { again = true; continue; } throw new Stop(504, "The Quran service did not answer"); }
    if (r.ok) {
      if (!(r.headers.get("content-type") || "").includes("json")) throw new Stop(502, "Unexpected answer");
      return r;
    }
    if (r.body) await r.body.cancel().catch(() => {});
    if (r.status === 401 && !renewed) { renewed = true; if (token === t) token = null; continue; }
    if (r.status === 429) throw pause(r);
    /* the saved place in the list of changes is no longer usable: the app starts that list again */
    if (address.startsWith(SYNC) && [400, 409, 410, 422].includes(r.status)) throw new Stop(410, "Start again");
    if (r.status >= 500 && !again) { again = true; await new Promise(z => setTimeout(z, 400)); continue; }
    throw new Stop(r.status === 404 ? 404 : 502, "Quran service error (" + r.status + ")");
  }
}

const cors = { "access-control-allow-origin": SITE, vary: "Origin", "x-content-type-options": "nosniff" };
const say = (code, msg, extra) => new Response(JSON.stringify({ error: msg }), {
  status: code, headers: { ...cors, "access-control-expose-headers": "retry-after", "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra }
});
const fail = e => e instanceof Stop
  ? say(e.code, e.message, e.wait ? { "retry-after": String(e.wait) } : {})
  : say(502, "Something went wrong");

/* ---------- Learn Together: a private voice call between two people ----------
   The two phones find each other in a room, and the voice then goes through Cloudflare's relay.
   The room's name is made from the call code on the phones, so the code itself never comes here. What the phones
   send each other to set up the call is locked with that code, so this server can't read or change it.
   A room holds two random numbers, when the call began, when it must close and the names of its relay passes. It is deleted when the call ends, and the passes are cancelled.
   Only totals are kept: calls started today, and calls and minutes this month. Wrong passwords are counted for 10 minutes, and calls started without a password for an hour.
   To stay free: a call ends after 30 minutes (and one to connect), and at most CALLS can start in a day. Cloudflare gives
   1,000 GB of relayed voice a month. 200 calls of 30 minutes a day come to well under a quarter of that. If Cloudflare's own figure can be read, calls also stop at STOP GB in a month. */
const ROOM = /^[0-9a-f]{32}$/, WAIT = 10 * 60000, LONG = 31 * 60000, CALLS = 200, STOP = 800, FREE = 20;
/* fresh starts when the voice stops getting through: no sooner than every 5 seconds, and enough of them for a weak line to last the whole call */
const AGAIN_MAX = 60, AGAIN_WAIT = 5000;
export function resetCalls() { callsAt = 0; usedAt = 0; usedGB = null; }
const callsSet = env => !!(env.ROOMS && (env.TURN_KEY_ID || "").trim() && (env.TURN_KEY_SECRET || "").trim());
async function relay(env, ttl) {
  const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.TURN_KEY_ID.trim())}/credentials/generate-ice-servers`, {
    method: "POST", headers: { authorization: "Bearer " + env.TURN_KEY_SECRET.trim(), "content-type": "application/json" },
    body: JSON.stringify({ ttl }), signal: AbortSignal.timeout(10000)
  });
  if (!r.ok) throw new Error("relay " + r.status);
  const L = ((await r.json()).iceServers || []).filter(x => x && x.username && x.credential)
    .map(x => ({ urls: [].concat(x.urls).filter(u => /^turns?:/.test(u) && !/:53(\?|$)/.test(u)), username: x.username, credential: x.credential })).filter(x => x.urls.length);
  if (!L.length) throw new Error("relay empty");
  return L;
}
/* cancel passes, so they stop working as soon as they are not needed. Each is tried twice. Gives back any that could not be cancelled: those run out by themselves */
const names = L => [...new Set(L.map(x => x.username))];
async function cancel(env, L) {
  const left = await Promise.all(L.map(async u => {
    for (let i = 0; i < 2; i++) try {
      const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.TURN_KEY_ID.trim())}/credentials/${encodeURIComponent(u)}/revoke`, {
        method: "POST", headers: { authorization: "Bearer " + env.TURN_KEY_SECRET.trim() }, signal: AbortSignal.timeout(5000)
      });
      if (r.ok) return null;
    } catch {}
    return u;
  }));
  return left.filter(Boolean);
}
async function same(a, b) {
  const h = async t => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)));
  const [x, y] = [await h(a), await h(b)];
  let d = 0; for (let i = 0; i < 32; i++) d |= x[i] ^ y[i];
  return d === 0;
}
const open = x => new Response(JSON.stringify(x), { headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" } });
const meter = (env, path, body) => env.ROOMS.get(env.ROOMS.idFromName("calls today")).fetch("https://room/" + path, { method: "POST", body });
/* Cloudflare's own figure for this month, in GB. null: not set up. false: it couldn't be read just now */
let usedAt = 0, usedGB = null;
async function used(env) {
  const id = (env.CF_ACCOUNT_ID || "").trim(), key = (env.CF_USAGE_TOKEN || "").trim(), now = Date.now();
  if (!/^[0-9a-f]{32}$/.test(id) || !key) return null;
  if (usedAt && now - usedAt < 300000) return usedGB;
  const d = new Date(now).toISOString().slice(0, 10);
  if (!/^\d{4}-\d\d-\d\d$/.test(d)) return null;
  const query = `{viewer{usage:accounts(filter:{accountTag:"${id}"}){callsTurnUsageAdaptiveGroups(limit:1,filter:{date_geq:"${d.slice(0, 8)}01",date_leq:"${d}"}){sum{egressBytes}}}}}`;
  try {
    const r = await fetch("https://api.cloudflare.com/client/v4/graphql", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify({ query }), signal: AbortSignal.timeout(8000) });
    const j = await r.json(), a = j && j.data && j.data.viewer && j.data.viewer.usage;
    if (!r.ok || (j.errors && j.errors.length) || !Array.isArray(a) || !a.length) throw 0;
    const g = a[0].callsTurnUsageAdaptiveGroups || [], b = g.length ? g[0].sum.egressBytes : 0;
    if (!Number.isFinite(b)) throw 0;
    usedGB = b / 1e9;
  } catch { usedGB = false; }
  usedAt = now; return usedGB;
}
/* ---------- the switch. "open": everyone. "test": starting a call needs the test password. "off": nobody can start or join.
   It is kept here and changed only on the page /switch, with SWITCH_PASS. If it can't be read, the answer is "off" */
const MODES = { open: "Open to everyone", test: "Testing: only with the test password", off: "Closed" };
async function mode(env) {
  try { const j = await (await meter(env, "state")).json(); if (Object.hasOwn(MODES, j.m)) return { m: j.m, say: typeof j.say === "string" ? j.say : "" }; } catch {}
  return { m: "off", say: "" };
}
/* a caller is a fingerprint made with a password and the date, not the address itself */
const caller = async (req, salt) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode([salt, new Date().toISOString().slice(0, 10), req.headers.get("cf-connecting-ip") || "none"].join("\n"))))].slice(0, 12).map(x => x.toString(16).padStart(2, "0")).join("");
/* starting a call needs the test password, unless Learn Together is open. Joining one needs only its code */
async function startCall(req, env) {
  const pass = (env.TOGETHER_PASS || "").trim();
  if (!callsSet(env) || pass.length < 8) return say(503, "Learn Together is not set up yet");
  const st = await mode(env);
  if (st.m === "off") return say(503, "Learn Together is closed for now");
  const t = await req.text(); let j = null;
  if (t.length < 1000) try { j = JSON.parse(t); } catch {}
  if (!j || typeof j.pass !== "string") return say(400, "Not understood");
  /* wrong passwords are counted for each caller, in one place for the whole network, so one person's tries never block another.
     That count is deleted after 10 minutes */
  const free = st.m === "open" && !j.pass.trim(), who = await caller(req, pass);
  if (free && j.usage === true) return say(403, "That password isn't right");
  const right = free || await same(j.pass.trim(), pass), w = await meter(env, free ? j.room === undefined ? "tries" : "free" : right ? "tries" : "wrong", who);
  if (!w.ok) return say(429, "Too many tries. Wait a few minutes.", { "retry-after": w.headers.get("retry-after") || "600" });
  if (!right) return say(403, "That password isn't right");
  if (j.usage === true) return open({ ...await (await meter(env, "read")).json(), max: CALLS, stop: STOP, gb: await used(env) });
  if (j.room === undefined) return say(200, undefined);
  if (!ROOM.test(j.room) || !ROOM.test(j.me)) return say(400, "Not understood");
  const g = await used(env);
  if (typeof g === "number" && g >= STOP) return say(423, "This month's free calls have all been used");
  if (!(await meter(env, "count")).ok) return say(410, "Today's free calls have all been used");
  const r = await env.ROOMS.get(env.ROOMS.idFromName(j.room)).fetch("https://room/start", { method: "POST", body: j.me });
  return r.ok ? say(200, undefined) : say(409, "Try again");
}
/* ---------- how many times the app is opened each day. The app sends an empty request and one is added to that day's total.
   Nothing about the caller is read or kept here, so it counts openings and not people. Counting stops at OPENMAX in a day, to protect the free plan */
const OPENMAX = 20000, ukDay = t => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(t);
const totals = (env, path) => env.ROOMS.get(env.ROOMS.idFromName("openings")).fetch("https://room/" + path, { method: "POST" });
async function opened(req, env, u) {
  if (u.search || +(req.headers.get("content-length") || 0) || req.headers.has("transfer-encoding")) return say(400, "Not understood");
  if (env.ROOMS) await totals(env, "opened");
  return new Response(null, { status: 204, headers: { ...cors, "cache-control": "no-store" } });
}
export class Room {
  constructor(state, env) {
    this.state = state; this.env = env; this.going = false;
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }
  async fetch(req) {
    const S = this.state.storage, now = Date.now();
    const path = new URL(req.url).pathname;
    /* what was sent is read before anything is looked up, so nothing can slip in between looking and writing */
    const sentText = req.method === "POST" ? await req.text() : "";
    if (path === "/tries" || path === "/wrong") return this.tries(path === "/wrong", sentText, now);
    if (path === "/free") return this.tries(true, "f" + sentText, now, FREE, 3600000);
    if (path === "/note") return this.tries(true, "n" + sentText, now, NOTES, 3600000);
    if (path.startsWith("/fb/")) return this.feedback(path.slice(4), sentText, now);
    if (path === "/opened") {
      const [y, m, d] = ukDay(now).split("-"), k = `o:${y}-${m}`, t = await S.get(k), n = t && t[d] || 0;
      if (n < OPENMAX) await S.put(k, { ...t, [d]: n + 1 });
      /* a new month: totals older than about 13 months go */
      if (!t) for (const old of (await S.list({ prefix: "o:" })).keys()) if (old < `o:${y - 1}-${m}`) await S.delete(old);
      return new Response(null, { status: 200 });
    }
    if (path === "/openings") return new Response(JSON.stringify(Object.fromEntries([...await S.list({ prefix: "o:" })].flatMap(([k, t]) => Object.entries(t).map(([d, n]) => [k.slice(2) + "-" + d, n])))));
    if (path === "/state") return new Response(JSON.stringify(await S.get("s") || { m: "test", say: "" }));
    if (path === "/set") { const j = JSON.parse(sentText); await S.put("s", { m: j.m, say: j.say }); return new Response(null, { status: 200 }); }
    /* while the switch is off nobody new can join. A call that has already begun can finish */
    const shut = req.method !== "POST" && !["/count", "/ended", "/read"].includes(path) && (await mode(this.env)).m === "off";
    if (path === "/count" || path === "/ended" || path === "/read") {
      const day = Math.floor(now / 86400000), month = new Date(now).toISOString().slice(0, 7);
      let c = await S.get("c"), m = await S.get("m");
      if (!c || c.day !== day) c = { day, n: 0 };
      if (!m || m.month !== month) m = { month, calls: 0, min: 0 };
      if (path === "/read") return new Response(JSON.stringify({ today: c.n, calls: m.calls, minutes: m.min }));
      if (path === "/ended") { m.calls++; m.min += Math.min(31, Math.max(1, Math.round(+sentText || 1))); await S.put("m", m); return new Response(null, { status: 200 }); }
      if (c.n >= CALLS) return new Response(null, { status: 429 });
      await S.put("c", { day, n: c.n + 1 }); return new Response(null, { status: 200 });
    }
    if (req.method === "POST") {
      return this.state.blockConcurrencyWhile(async () => {
        const r = await S.get("r");
        if (r && r.until <= now) await this.close(4408, "time");
        else if (r) return new Response(null, { status: 409 });
        await S.put("r", { host: sentText, guest: "", until: now + WAIT }); await this.wake();
        return new Response(null, { status: 200 });
      });
    }
    const me = (req.headers.get("sec-websocket-protocol") || "").split(",").map(x => x.trim())[1] || "";
    const [mine, theirs] = Object.values(new WebSocketPair());
    const out = new Response(null, { status: 101, webSocket: mine, headers: { "sec-websocket-protocol": "rt1" } });
    const refuse = (code, why) => { theirs.accept(); theirs.close(code, why); return out; };
    const blocked = await this.state.blockConcurrencyWhile(async () => {
      let r = await S.get("r");
      if (r && r.until <= now) { await this.close(4408, "time"); r = undefined; }
      if (!r || !ROOM.test(me)) return refuse(4404, "gone");
      const role = me === r.host ? "host" : "guest";
      if (role === "guest" && r.guest && r.guest !== me) return refuse(4403, "full");
      if (shut && !r.guest) return refuse(4410, "closed");
      if (role === "guest" && !r.guest) { r.guest = me; r.from = now; r.until = now + LONG; await S.put("r", r); await this.wake(); }
      const old = this.state.getWebSockets(role);
      this.state.acceptWebSocket(theirs, [role]);
      theirs.serializeAttachment({ role, n: 0 });
      for (const w of old) this.shut(w, 4409, "replaced");
      return null;
    });
    if (blocked) return blocked;
    await this.go();
    return out;
  }
  /* ten wrong passwords in ten minutes, or FREE calls started in an hour, then that caller waits */
  async tries(add, who, now, max = 10, life = 600000) {
    const S = this.state.storage, all = Object.fromEntries(Object.entries(await S.get("w") || {}).filter(([, x]) => x.until > now)), x = all[who];
    if (x && x.n >= max) return new Response(null, { status: 429, headers: { "retry-after": String(Math.ceil((x.until - now) / 1000)) } });
    if (add) {
      /* the list is kept short: the caller with the fewest tries makes room, so a crowd of guessers can't shut anyone else out */
      const K = Object.keys(all);
      if (!x && K.length >= 500) delete all[K.reduce((a, b) => all[b].n < all[a].n || all[b].n === all[a].n && all[b].until < all[a].until ? b : a)];
      all[who] = { n: (x ? x.n : 0) + 1, until: x ? x.until : now + life };
      await S.put("w", all); await this.wake();
    }
    return new Response(null, { status: 200 });
  }
  /* ---- the feedback box: one place, named "feedback". A message is kept with a day, never a time, and with nothing about who sent it.
     m:REF is a message, i:REF:NN its picture chunks (stays under the 128 KiB per-key limit), fc the pause choices, fd the day's count, fq a running number for the order, fn the next tidy-up */
  async delPic(ref) {
    const S = this.state.storage, ks = [...(await S.list({ prefix: "i:" + ref + ":" })).keys()];
    await S.delete(["i:" + ref, ...ks]);
  }
  async feedback(what, t, now) {
    const S = this.state.storage, day = Math.floor(now / 86400000), J = x => new Response(JSON.stringify(x)), all = async () => [...await S.list({ prefix: "m:" })].map(([k, m]) => ({ ref: k.slice(2), ...m }));
    if (what === "cfg") return J(await S.get("fc") || { on: true, pics: true, say: "" });
    if (what === "setcfg") { const c = JSON.parse(t); await S.put("fc", { on: !!c.on, pics: !!c.pics, say: String(c.say) }); return J({}); }
    await this.tidy(now);
    if (what === "add") {
      const m = JSON.parse(t), d = await S.get("fd"), n = d && d.day === day ? d.n : 0, L = await all();
      /* the app gives each message a random number, so one sent twice after a lost answer is kept once */
      const twin = m.id && L.find(x => x.id === m.id); if (twin) return J({ ref: twin.ref });
      if (n >= NOTESDAY || L.length >= NOTESMAX) return new Response(null, { status: 507 });
      let ref; do ref = newRef(); while (await S.get("m:" + ref));
      const q = (await S.get("fq") || 0) + 1, { pic, ...rest } = m;
      if (pic) {
        const parts = {};
        for (let i = 0, k = 0; i < pic.length; i += PICCHUNK, k++) parts[`i:${ref}:${String(k).padStart(2, "0")}`] = pic.slice(i, i + PICCHUNK);
        await S.put(parts);
      }
      await S.put({ ["m:" + ref]: { ...rest, q, day, pic: !!pic, done: false }, fq: q, fd: { day, n: n + 1 } });
      if (!await S.get("fn")) { await S.put("fn", (day + 1) * 86400000); await this.wake(); }
      return J({ ref });
    }
    if (what === "list") return J(await all());
    if (what === "count") return J({ n: (await all()).filter(m => !m.done).length });
    if (what === "pic") {
      const direct = await S.get("i:" + t);
      const p = direct !== undefined ? direct : [...await S.list({ prefix: "i:" + t + ":" })].map(([, v]) => v).join("");
      if (!p) return new Response(null, { status: 404 });
      const c = atob(p), b = new Uint8Array(c.length); for (let i = 0; i < c.length; i++) b[i] = c.charCodeAt(i); return new Response(b);
    }
    if (what === "done" || what === "undo") { const m = await S.get("m:" + t); if (m) await S.put("m:" + t, { ...m, done: what === "done" }); return J({ ok: !!m }); }
    if (what === "del") { await this.delPic(t); return J({ ok: await S.delete("m:" + t) }); }
    return new Response(null, { status: 404 });
  }
  /* messages older than KEEP days go, with their pictures */
  async tidy(now) {
    const S = this.state.storage, day = Math.floor(now / 86400000);
    for (const [k, m] of await S.list({ prefix: "m:" })) if (day - m.day >= KEEP) { await this.delPic(k.slice(2)); await S.delete(k); }
  }
  shut(w, code, why) { try { w.close(code, why); } catch {} }
  tell(w, x) { try { w.send(JSON.stringify(x)); } catch {} }
  other(ws) { const a = ws.deserializeAttachment(); return a && this.now(a.role === "host" ? "guest" : "host"); }
  now(role) { return this.state.getWebSockets(role).filter(w => w.readyState === 1).at(-1); }
  /* both are here: give each a pass for the relay, and let them begin */
  async go() {
    if (this.going) return;
    const L = [this.now("host"), this.now("guest")];
    if (!L[0] || !L[1]) return;
    this.going = true;
    let old = [];
    try {
      let ice; try { ice = await relay(this.env, LONG / 1000 + 240); } catch { return L.forEach(w => this.tell(w, { t: "norelay" })); }
      /* the call may have ended while the pass was being made */
      const S = this.state.storage, mine = names(ice);
      if (!await S.get("r")) { await cancel(this.env, mine); return; }
      old = await S.get("p") || []; const k = crypto.randomUUID();
      await S.put("p", [...old, ...mine].slice(-20));
      L.forEach((w, i) => this.tell(w, { t: "go", k, first: i === 0, ice }));
    } finally { this.going = false; }
    /* someone came back on a new line while the pass was being made, and has not been told to begin */
    const N = [this.now("host"), this.now("guest")], missed = N[0] && N[1] && (N[0] !== L[0] || N[1] !== L[1]);
    if (missed) await this.go();
    /* the phones leave the earlier connection when a new one begins, so its pass goes. One that can't be cancelled is tried again at the end */
    if (old.length) {
      const S = this.state.storage, left = await cancel(this.env, old), cur = await S.get("p");
      if (cur) await S.put("p", cur.filter(u => !old.includes(u) || left.includes(u)));
    }
  }
  async close(code, why) {
    const r = await this.state.storage.get("r"), p = await this.state.storage.get("p") || [];
    for (const w of this.state.getWebSockets()) this.shut(w, code, why);
    await this.state.storage.deleteAlarm(); await this.state.storage.deleteAll();
    if (r && r.from) try { await meter(this.env, "ended", String((Math.min(Date.now(), r.until) - r.from) / 60000)); } catch {}
    if (p.length) await cancel(this.env, p);
  }
  async webSocketMessage(ws, m) {
    const a = ws.deserializeAttachment();
    if (!a) return this.shut(ws, 4400, "unknown");
    a.n++; ws.serializeAttachment(a);
    if (typeof m !== "string" || m.length > 16000 || a.n > 300) return this.shut(ws, 4400, "too much");
    if (m === "end") return this.close(4000, "end");
    if (m === "again") {
      const r = await this.state.storage.get("r"), now = Date.now();
      if (!r || (r.ag || 0) >= AGAIN_MAX || r.at && now - r.at < AGAIN_WAIT) return;
      await this.state.storage.put("r", { ...r, ag: (r.ag || 0) + 1, at: now });
      return this.go();
    }
    /* the only thing passed on is a sealed set-up message: plain base64, nothing else */
    if (/^s:[A-Za-z0-9+/]{40,}={0,2}$/.test(m) && (m.length - 2) % 4 === 0) { const o = this.other(ws); if (o) try { o.send(m); } catch {} }
  }
  async webSocketClose(ws, code) {
    const a = ws.deserializeAttachment(); this.shut(ws, 1000, "");
    if (!a) return;
    if (code === 4409 || this.state.getWebSockets(a.role).some(w => w !== ws && w.readyState === 1)) return;
    const o = this.other(ws); if (o) this.tell(o, { t: "gone" });
  }
  async webSocketError(ws) { return this.webSocketClose(ws, 1006); }
  async alarm() {
    const S = this.state.storage, now = Date.now(), w = await S.get("w"), r = await S.get("r");
    if (w) {
      const left = Object.fromEntries(Object.entries(w).filter(([, x]) => x.until > now));
      if (Object.keys(left).length) await S.put("w", left); else await S.delete("w");
    }
    if (r && r.until <= now) await this.close(4408, "time");
    const fn = await S.get("fn");
    if (fn && fn <= now) { await this.tidy(now); if ((await S.list({ prefix: "m:", limit: 1 })).size) await S.put("fn", (Math.floor(now / 86400000) + 1) * 86400000); else await S.delete("fn"); }
    await this.wake();
  }
  /* a room has one alarm. It is always set to whatever runs out first */
  async wake() {
    const S = this.state.storage, w = await S.get("w"), r = await S.get("r"), t = Object.values(w || {}).map(x => x.until);
    if (r) t.push(r.until);
    const fn = await S.get("fn"); if (fn) t.push(fn);
    if (t.length) await S.setAlarm(Math.min(...t));
  }
}
const missingCalls = env => [["ROOMS", !env.ROOMS], ["TURN_KEY_ID", !env.TURN_KEY_ID], ["TURN_KEY_SECRET", !env.TURN_KEY_SECRET], ["TOGETHER_PASS (8 letters or more)", (env.TOGETHER_PASS || "").trim().length < 8]].filter(x => x[1]).map(x => x[0]);
let callsAt = 0, callsSay = "";
/* live relay test: only run from the password-protected /switch page so unauthenticated bots cannot trigger TURN minting */
async function calls(env) {
  if (Date.now() - callsAt < 60000) return callsSay;
  const no = missingCalls(env);
  callsSay = no.length ? "not set up yet. Missing: " + no.join(", ") : await relay(env, 60).then(async L => (await cancel(env, names(L))).length ? "ready, but its passes can't be cancelled early" : "ready. Passes are cancelled when a call ends", () => "the calling key was not accepted");
  callsAt = Date.now(); return callsSay;
}
function callsConfig(env) {
  const no = missingCalls(env);
  return no.length ? "not set up yet. Missing: " + no.join(", ") : "configured";
}

/* the developer's page for the switch. It needs SWITCH_PASS each time and shows nothing private without it */
const safe = t => String(t).replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");
async function switchPage(req, env, u) {
  const pass = (env.SWITCH_PASS || "").trim(), ready = pass.length >= 12;
  let note = "", bad = false, use = "";
  if (req.method === "POST" && ready) {
    if (req.headers.get("origin") !== u.origin && req.headers.get("sec-fetch-site") !== "same-origin") return say(403, "Not allowed");
    const t = await req.text(), f = new URLSearchParams(t.length < 3000 ? t : ""), who = "s" + await caller(req, pass);
    const right = await same((f.get("pass") || "").trim(), pass), w = await meter(env, right ? "tries" : "wrong", who);
    const m = f.get("m"), words = (f.get("say") || "").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").trim().slice(0, 200);
    if (!w.ok) { bad = true; note = "Too many tries. Wait ten minutes, then try again."; }
    else if (!right) { bad = true; note = "That password isn't right. Nothing was changed."; }
    else if (!m || !Object.hasOwn(MODES, m)) { bad = true; note = "Choose one of the three. Nothing was changed."; }
    else {
      await meter(env, "set", JSON.stringify({ m, say: words }));
      const now = await mode(env); bad = now.m !== m; note = bad ? "It couldn't be saved. Please try again." : "Saved.";
      const c = await (await meter(env, "read")).json(), g = await used(env), rel = await calls(env);
      use = `<p>Today: ${c.today} of ${CALLS} calls started. This month: ${c.calls} calls, ${c.minutes} minutes${typeof g === "number" ? `, ${g.toFixed(2)} GB of 1,000 GB` : ""}.</p><p>Relay check: ${safe(rel)}.</p>`;
      if (fbSet(env)) try { const x = (await (await box(env, "count")).json()).n; use += `<p>${x ? `${x} new feedback message${x === 1 ? "" : "s"}` : "No new feedback"}. <a href="/inbox">Open the inbox</a></p>`; } catch {}
    }
  } else if (req.method !== "GET" && req.method !== "POST") return say(405, "Not allowed");
  const st = await mode(env);
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Learn Together switch</title>
<style>*{box-sizing:border-box}body{font:18px/1.5 system-ui,sans-serif;max-width:32rem;margin:0 auto;padding:1.5rem 1rem 3rem;background:#f8fbfb;color:#16243f}h1{font-size:1.6rem;margin:0 0 1rem}.now{padding:1rem;border-radius:14px;background:#004650;color:#fff;font-weight:600;margin:0 0 1rem}.n{padding:.8rem 1rem;border-radius:12px;background:#dff1ec}.b{background:#fbe3e1}label{display:flex;gap:.8rem;align-items:center;min-height:56px;padding:.6rem 1rem;border:1px solid #c8d4d6;border-radius:12px;background:#fff;margin:0 0 .6rem}input[type=radio]{width:22px;height:22px;flex:none}p.l{margin:1.2rem 0 .3rem}input[type=password],textarea{width:100%;font:inherit;min-height:52px;padding:.6rem .8rem;border:1px solid #8a9aa0;border-radius:12px;background:#fff}button{width:100%;min-height:56px;border:0;border-radius:14px;background:#004650;color:#fff;font:600 18px system-ui,sans-serif;margin-top:1.2rem}small{color:#4a5b66}</style>
<h1>Learn Together switch</h1><p class="now">Now: ${MODES[st.m]}</p>${note ? `<p class="n${bad ? " b" : ""}" role="status">${note}</p>` : ""}${use}
${ready ? `<form method="post" action="/switch">${Object.entries(MODES).map(([k, v]) => `<label><input type="radio" name="m" value="${k}" required${st.m === k ? " checked" : ""}>${v}</label>`).join("")}
<p class="l"><label for="say" style="all:unset">Message while it is closed (optional)</label></p><textarea id="say" name="say" rows="2" maxlength="200">${safe(st.say)}</textarea>
<p class="l"><label for="pass" style="all:unset">Your switch password</label></p><input type="password" id="pass" name="pass" autocomplete="current-password" required>
<button>Save</button></form><p><small>It takes effect at once for new calls. A call that is already going on can finish, which is at most 30 minutes.</small></p>` : "<p>To use this page, add a secret called SWITCH_PASS (12 letters or more) to this server in Cloudflare.</p>"}</html>`, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "same-origin", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" }
  });
}

/* ---------- feedback: people write to the developer without saying who they are, and it is read at /inbox with INBOX_PASS ---------- */
const NOTES = 8, NOTESDAY = 100, NOTESMAX = 500, KEEP = 90, PICMAX = 400000, PICCHUNK = 100000, STAY = 4 * 3600;
const KINDS = { text: "Quran text or translation", bug: "Something is broken", pray: "Prayer times or Qibla", call: "Learn Together", idea: "A suggestion", other: "Something else" };
const DEVS = { android: "Android", iphone: "iPhone or iPad", computer: "Computer" };
const NAMES = "Al-Fatihah,Al-Baqarah,Ali 'Imran,An-Nisa,Al-Ma'idah,Al-An'am,Al-A'raf,Al-Anfal,At-Tawbah,Yunus,Hud,Yusuf,Ar-Ra'd,Ibrahim,Al-Hijr,An-Nahl,Al-Isra,Al-Kahf,Maryam,Taha,Al-Anbya,Al-Hajj,Al-Mu'minun,An-Nur,Al-Furqan,Ash-Shu'ara,An-Naml,Al-Qasas,Al-'Ankabut,Ar-Rum,Luqman,As-Sajdah,Al-Ahzab,Saba,Fatir,Ya-Sin,As-Saffat,Sad,Az-Zumar,Ghafir,Fussilat,Ash-Shuraa,Az-Zukhruf,Ad-Dukhan,Al-Jathiyah,Al-Ahqaf,Muhammad,Al-Fath,Al-Hujurat,Qaf,Adh-Dhariyat,At-Tur,An-Najm,Al-Qamar,Ar-Rahman,Al-Waqi'ah,Al-Hadid,Al-Mujadila,Al-Hashr,Al-Mumtahanah,As-Saf,Al-Jumu'ah,Al-Munafiqun,At-Taghabun,At-Talaq,At-Tahrim,Al-Mulk,Al-Qalam,Al-Haqqah,Al-Ma'arij,Nuh,Al-Jinn,Al-Muzzammil,Al-Muddaththir,Al-Qiyamah,Al-Insan,Al-Mursalat,An-Naba,An-Nazi'at,'Abasa,At-Takwir,Al-Infitar,Al-Mutaffifin,Al-Inshiqaq,Al-Buruj,At-Tariq,Al-A'la,Al-Ghashiyah,Al-Fajr,Al-Balad,Ash-Shams,Al-Layl,Ad-Duhaa,Ash-Sharh,At-Tin,Al-'Alaq,Al-Qadr,Al-Bayyinah,Az-Zalzalah,Al-'Adiyat,Al-Qari'ah,At-Takathur,Al-'Asr,Al-Humazah,Al-Fil,Quraysh,Al-Ma'un,Al-Kawthar,Al-Kafirun,An-Nasr,Al-Masad,Al-Ikhlas,Al-Falaq,An-Nas".split(",");
const fbSet = env => !!env.ROOMS && (env.INBOX_PASS || "").trim().length >= 12;
const box = (env, what, body = "") => env.ROOMS.get(env.ROOMS.idFromName("feedback")).fetch("https://room/fb/" + what, { method: "POST", body });
async function fbCfg(env) { if (!fbSet(env)) return { on: false, pics: false, say: "" }; return (await box(env, "cfg")).json(); }
async function fbSay(env) { if (!fbSet(env)) return "not set up yet. It needs a secret called INBOX_PASS (12 letters or more)"; try { return (await fbCfg(env)).on ? "ready" : "paused"; } catch { return "it couldn't be read"; } }
/* a random reference: 8 letters and digits that are hard to mix up */
const REFS = "23456789ABCDEFGHJKMNPQRSTVWXYZ", REF = /^[2-9A-HJKMNP-TV-Z]{8}$/;
function newRef() { let t = ""; while (t.length < 8) for (const x of crypto.getRandomValues(new Uint8Array(16))) if (x < 240 && t.length < 8) t += REFS[x % 30]; return t; }
const plain = t => t.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/g, " ").trim();
/* only a small JPEG made by the app: no other kind of file, and no camera details */
function jpeg(t) {
  if (typeof t !== "string" || t.length > PICMAX * 4 / 3 + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(t)) return false;
  /* the free plan allows very little work for each request, so only the beginning and the end are opened here */
  let b, e; try { b = atob(t.slice(0, 40000)); e = atob(t.slice(-8)); } catch { return false; }
  if (t.length < 280 || t.length % 4 || !b.startsWith("\xff\xd8\xff") || !e.endsWith("\xff\xd9")) return false;
  let i = 2;
  for (; i + 4 < b.length && b[i] === "\xff"; i += 2 + b.charCodeAt(i + 2) * 256 + b.charCodeAt(i + 3)) {
    const k = b.charCodeAt(i + 1);
    if (k === 0xda) return true;
    if (k === 0xfe || k > 0xe0 && k < 0xf0 && k !== 0xee) return false;
  }
  return false;
}
async function fbAdd(req, env) {
  if (!fbSet(env)) return say(503, "Feedback is not set up yet");
  if (+(req.headers.get("content-length") || 0) > 600000) return say(413, "Too big");
  const t = await req.text(); let j = null;
  if (t.length < 600000) try { j = JSON.parse(t); } catch {}
  if (!j || typeof j !== "object" || Array.isArray(j) || Object.keys(j).some(k => !["kind", "text", "at", "dev", "v", "pic", "trap", "id"].includes(k))) return say(400, "Not understood");
  if (j.trap) return open({ ref: newRef() }); // a robot filled the hidden box: nothing is kept
  const text = typeof j.text === "string" ? plain(j.text) : "";
  if (!Object.hasOwn(KINDS, String(j.kind)) || text.length < 5 || text.length > 2000 || !/^\d{1,4}(\.\d{1,4}){1,3}$/.test(String(j.v))) return say(400, "Not understood");
  if (j.dev !== undefined && !Object.hasOwn(DEVS, String(j.dev))) return say(400, "Not understood");
  if (j.at !== undefined && !(typeof j.at === "string" && new RegExp(`^${SURAH}:[1-9]\\d{0,2}$`).test(j.at) && +j.at.split(":")[1] <= 286)) return say(400, "Not understood");
  if (j.id !== undefined && !(typeof j.id === "string" && ROOM.test(j.id))) return say(400, "Not understood");
  const c = await fbCfg(env);
  if (!c.on) return say(423, "Feedback is paused");
  if (j.pic !== undefined && !c.pics) return say(415, "Screenshots are not accepted at the moment");
  if (j.pic !== undefined && !jpeg(j.pic)) return say(415, "That picture can't be used");
  const w = await meter(env, "note", await caller(req, env.INBOX_PASS.trim()));
  if (!w.ok) return say(429, "Too many messages. Wait an hour.", { "retry-after": w.headers.get("retry-after") || "3600" });
  const r = await box(env, "add", JSON.stringify({ kind: j.kind, text, v: String(j.v), ...(j.dev ? { dev: j.dev } : {}), ...(j.at ? { at: j.at } : {}), ...(j.pic ? { pic: j.pic } : {}), ...(j.id ? { id: j.id } : {}) }));
  return r.ok ? open(await r.json()) : say(507, "The box is full for today");
}
/* ---- the inbox. Signing in leaves a sealed note of the time in this browser for 4 hours. It holds no password, and a new INBOX_PASS ends it */
async function seal(env, till) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.INBOX_PASS.trim()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode("inbox " + till)))].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function signedIn(req, env) {
  const m = /(?:^|;\s*)__Host-inbox=(\d{10})\.([0-9a-f]{64})(?:;|$)/.exec(req.headers.get("cookie") || ""), now = Date.now() / 1000;
  return !!m && +m[1] > now && +m[1] <= now + STAY + 5 && await same(m[2], await seal(env, m[1]));
}
const crumb = (v, age) => `__Host-inbox=${v}; Path=/; Max-Age=${age}; Secure; HttpOnly; SameSite=Strict`;
const go303 = (to, more = {}) => new Response(null, { status: 303, headers: { location: to, "cache-control": "no-store", ...more } });
const onDay = d => new Date(d * 86400000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const show = r => r.slice(0, 4) + " " + r.slice(4);
function sheet(title, body, status = 200) {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<style>*{box-sizing:border-box}body{font:17px/1.5 system-ui,sans-serif;max-width:36rem;margin:0 auto;padding:1.2rem 1rem 3rem;background:#f8fbfb;color:#16243f}h1{font-size:1.5rem;margin:0}a{color:#004650}.t{display:flex;justify-content:space-between;align-items:center;gap:0 1rem;flex-wrap:wrap;margin:0 0 1rem}.t form{margin:0}.s{display:grid;grid-template-columns:repeat(4,auto);gap:4px;padding:4px;border:1px solid #c8d4d6;border-radius:14px;background:#dfeeee;margin:0 0 1rem}.s a{display:grid;place-content:center;min-height:46px;font-size:16px;white-space:nowrap;border-radius:11px;text-decoration:none;color:#16243f;font-weight:500}.s [aria-current]{background:#004650;color:#fff;font-weight:600}.m{display:block;border:1px solid #c8d4d6;border-radius:16px;background:#fff;padding:.8rem .9rem;margin:0 0 .7rem;color:inherit;text-decoration:none;overflow-wrap:anywhere}.w{border-left:6px solid #004650}.m span{display:flex;justify-content:space-between;flex-wrap:wrap;gap:0 1rem;font-size:14.5px;color:#4a5b66}.m span b{color:#004650}.x{white-space:pre-wrap;margin:.3rem 0}.c{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}small,.q{font-size:14.5px;color:#4a5b66}.n{padding:.8rem 1rem;border-radius:12px;background:#dff1ec}.b{background:#fbe3e1}button,summary.k{font:600 16.5px system-ui,sans-serif;min-height:50px;border-radius:13px;border:1px solid #8a9aa0;background:#fff;color:#16243f;width:100%;padding:0 1rem;cursor:pointer}.g{background:#004650;border-color:#004650;color:#fff}.o{width:auto;min-height:44px;border:0;background:none;color:#004650}summary.k{display:grid;place-content:center;list-style:none}summary.k::-webkit-details-marker{display:none}.d{color:#a3180f}.k.v{background:#dfeeee;min-height:120px;color:#16243f}details[open]>.k.v{min-height:50px;margin-bottom:.7rem}img{display:block;max-width:100%;border:1px solid #c8d4d6;border-radius:10px}.o4{display:grid;grid-template-columns:1fr 1fr;gap:.6rem;margin:0 0 1rem}.o4 div{border:1px solid #c8d4d6;border-radius:14px;background:#fff;padding:.7rem .9rem;font-size:15px;color:#4a5b66}.o4 b{display:block;font-size:1.7rem;line-height:1.2;color:#004650}.y{display:grid;grid-template-columns:auto 1fr auto;gap:.45rem .7rem;align-items:center;margin:.4rem 0 1rem;font-size:15.5px}.y i{height:12px;border-radius:6px;background:#0b7f7a;min-width:2px}.y b{text-align:right}h2{font-size:1.1rem;margin:1.2rem 0 .4rem}.a{display:grid;grid-template-columns:1fr 1fr;gap:.6rem;margin:1rem 0;align-items:start}.a form{margin:0}@media(max-width:300px){.a{grid-template-columns:1fr}.s{grid-template-columns:1fr}}label.r{display:flex;gap:.8rem;align-items:center;min-height:56px;padding:.6rem 1rem;border:1px solid #c8d4d6;border-radius:12px;background:#fff;margin:0 0 .6rem}input[type=checkbox]{width:24px;height:24px;flex:none}input[type=password],input[type=text],textarea{width:100%;font:inherit;min-height:52px;padding:.6rem .8rem;border:1px solid #8a9aa0;border-radius:12px;background:#fff;margin:.3rem 0 .9rem}:focus-visible{outline:3px solid #0b7f7a;outline-offset:2px}</style>
${body}</html>`, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "same-origin", "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" } });
}
const place = m => { const [s, a] = m.at.split(":"); return `${safe(NAMES[s - 1])} (${s}), ayah ${a}`; };
async function inbox(req, env, u) {
  if (req.method !== "GET" && req.method !== "POST") return say(405, "Not allowed");
  if (!fbSet(env)) return sheet("Feedback inbox", "<h1>Feedback inbox</h1><p>To use this page, add a secret called INBOX_PASS (12 letters or more) to this server in Cloudflare.</p>");
  const door = (note, status) => sheet("Feedback inbox", `<h1>Feedback inbox</h1>${note ? `<p class="n b" role="alert">${note}</p>` : ""}<form method="post" action="/inbox"><p><label for="pass">Your inbox password</label><input type="password" id="pass" name="pass" autocomplete="current-password" required></p><button class="g">Open the inbox</button></form>`, status);
  const f = new URLSearchParams(req.method === "POST" && +(req.headers.get("content-length") || 0) < 4000 ? await req.text() : ""), path = u.pathname.slice(6);
  if (req.method === "POST" && f.has("pass")) {
    const pass = env.INBOX_PASS.trim(), right = await same(f.get("pass").trim(), pass), w = await meter(env, right ? "tries" : "wrong", "i" + await caller(req, pass));
    if (!w.ok) return door("Too many tries. Wait ten minutes, then try again.", 429);
    if (!right) return door("That password isn't right.", 403);
    const till = Math.floor(Date.now() / 1000) + STAY;
    return go303("/inbox", { "set-cookie": crumb(till + "." + await seal(env, till), STAY) });
  }
  if (!await signedIn(req, env)) return path || req.method === "POST" ? go303("/inbox") : door();
  if (req.method === "POST") {
    /* a change is accepted only from this page itself */
    if (req.headers.get("origin") !== u.origin && req.headers.get("sec-fetch-site") !== "same-origin") return say(403, "Not allowed");
    const a = f.get("do"), ref = f.get("ref") || "";
    if (a === "out") return go303("/inbox", { "set-cookie": crumb("", 0) });
    if (a === "save") { await box(env, "setcfg", JSON.stringify({ on: f.has("on"), pics: f.has("pics"), say: plain(f.get("say") || "").replace(/\n/g, " ").slice(0, 200) })); return go303("/inbox?v=pause&saved"); }
    if (["done", "undo", "del"].includes(a) && REF.test(ref)) { await box(env, a, ref); return go303(a === "undo" ? "/inbox?v=done" : "/inbox"); }
    return go303("/inbox");
  }
  if (path.startsWith("/pic/")) {
    const ref = path.slice(5), p = REF.test(ref) ? await box(env, "pic", ref) : null, ok = p && p.ok;
    return ok ? new Response(p.body, { headers: { "content-type": "image/jpeg", "cache-control": "no-store", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin", "content-security-policy": "default-src 'none'; sandbox" } }) : say(404, "Not found");
  }
  const L = (await (await box(env, "list")).json()).sort((a, b) => (b.kind === "text") - (a.kind === "text") || b.q - a.q), c = await fbCfg(env), news = L.filter(m => !m.done), old = L.filter(m => m.done), top = `<div class="t"><h1>Feedback inbox</h1><form method="post" action="/inbox"><button class="o" name="do" value="out">Sign out</button></form></div>`;
  if (path) {
    const m = L.find(m => m.ref === path.slice(1));
    if (!m) return sheet("Feedback inbox", `${top}<p>That message isn't here. It may have been deleted.</p><p><a href="/inbox">Back to the inbox</a></p>`, 404);
    const act = (a, t, k) => `<form method="post" action="/inbox"><input type="hidden" name="ref" value="${m.ref}"><button class="${k}" name="do" value="${a}">${t}</button></form>`;
    return sheet("Feedback message", `<p><a href="/inbox${m.done ? "?v=done" : ""}">Back to the inbox</a></p><div class="m"><span><b>${KINDS[m.kind]}</b>${onDay(m.day)}</span>${m.at ? `<p class="x"><b>${place(m)}</b></p>` : ""}<p class="x">${safe(m.text)}</p><small>${m.dev ? DEVS[m.dev] + ", v" : "V"}ersion ${safe(m.v)}. Reference ${show(m.ref)}</small></div>${m.pic ? `<details><summary class="k v">Screenshot is covered. Tap to see it</summary><img src="/inbox/pic/${m.ref}" alt="The screenshot sent with this message" loading="lazy"></details>` : ""}
<div class="a">${m.done ? act("undo", "Move back to new", "") : act("done", "Mark as done", "g")}<details><summary class="k d">Delete now</summary><p class="q">This can't be undone.</p>${act("del", "Yes, delete it", "d")}</details></div><p class="q">It will be deleted by itself on ${onDay(m.day + KEEP)}.</p>`);
  }
  const v = u.searchParams.get("v"), asked = (u.searchParams.get("ref") || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (asked) return L.some(m => m.ref === asked) ? go303("/inbox/" + asked) : sheet("Feedback inbox", `${top}<p>No message has that reference. It may have been deleted.</p><p><a href="/inbox">Back to the inbox</a></p>`, 404);
  const tab = (k, t) => `<a href="/inbox${k ? "?v=" + k : ""}"${(v || "") === k ? ' aria-current="page"' : ""}>${t}</a>`, tabs = `<nav class="s">${tab("", `New (${news.length})`)}${tab("done", `Done (${old.length})`)}${tab("visits", "Visits")}${tab("pause", "Pause")}</nav>`;
  if (v === "visits") {
    const D = await (await totals(env, "openings")).json(), today = Date.parse(ukDay(Date.now())), at = i => D[new Date(today - i * 86400000).toISOString().slice(0, 10)] || 0, sum = k => { let t = 0; for (let i = 0; i < k; i++) t += at(i); return t; }, num = x => x.toLocaleString("en-GB");
    const days = Object.keys(D).sort(), long = days.length ? Math.min(14, Math.round((today - Date.parse(days[0])) / 86400000) + 1) : 0, most = Math.max(1, ...Array.from({ length: long }, (_, i) => at(i)));
    const day = i => i ? new Date(today - i * 86400000).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }) : "Today";
    return sheet("Visits", `${top}${tabs}${long ? `<div class="o4">${[["Today", at(0)], ["Yesterday", at(1)], ["Last 7 days", sum(7)], ["Last 30 days", sum(30)]].map(([t, x]) => `<div>${t}<b>${num(x)}</b></div>`).join("")}</div><h2>Day by day</h2><div class="y">${Array.from({ length: long }, (_, i) => `<span>${day(i)}</span><i style="width:${(at(i) / most * 100).toFixed(1)}%"></i><b>${num(at(i))}</b>`).join("")}</div>` : "<p>Nothing has been counted yet.</p>"}<p class="q">How many times the app was opened, not how many people. Someone who opens it five times counts as five, and openings without internet aren't counted. Counting stops at ${num(OPENMAX)} in a day. Days are UK days. Only these totals are kept, for about 13 months.</p>`);
  }
  if (v === "pause") return sheet("Feedback inbox", `${top}${tabs}${u.searchParams.has("saved") ? '<p class="n" role="status">Saved.</p>' : ""}<form method="post" action="/inbox"><label class="r"><input type="checkbox" name="on"${c.on ? " checked" : ""}>Accept feedback</label><label class="r"><input type="checkbox" name="pics"${c.pics ? " checked" : ""}>Accept screenshots</label><label for="say">Message while feedback is paused (optional)</label><textarea id="say" name="say" rows="2" maxlength="200">${safe(c.say)}</textarea><button class="g" name="do" value="save">Save</button></form>`);
  const S = v === "done" ? old : news, card = m => `<a class="m${m.done ? "" : " w"}" href="/inbox/${m.ref}"><span><b>${KINDS[m.kind]}</b>${onDay(m.day).replace(/ \d{4}$/, "")}</span><div class="x c">${m.at ? `<b>${place(m)}.</b> ` : ""}${safe(m.text)}</div><small>${m.pic ? "1 screenshot. " : ""}${m.dev ? DEVS[m.dev] + ", v" : "V"}ersion ${safe(m.v)}</small></a>`;
  return sheet("Feedback inbox", `${top}${tabs}${c.on ? "" : '<p class="n b">Feedback is paused.</p>'}${S.map(card).join("") || `<p>${v === "done" ? "Nothing here yet." : "No new messages."}</p>`}<p class="q">Quran text reports come first. Each message is deleted ${KEEP} days after it arrives.</p><form method="get" action="/inbox"><label for="ref">Find a message by its reference</label><input type="text" id="ref" name="ref" autocomplete="off" maxlength="12"><button>Find</button></form>`);
}

/* the check page: opens in any browser and never shows the keys */
const n = (x, k) => (Array.isArray(x[k]) ? x[k].length : -1);
const CHECKS = [
  ["List of surahs", "/chapters?language=en", j => n(j, "chapters") === 114],
  ["Arabic text", "/quran/verses/qpc_hafs?chapter_number=112", j => n(j, "verses") >= 4 && j.verses.every(v => v.verse_key && v.text_qpc_hafs)],
  ["Arabic text for search", "/quran/verses/imlaei?chapter_number=112", j => n(j, "verses") >= 4 && j.verses.every(v => v.verse_key && v.text_imlaei)],
  ["Indo-Pak text", "/quran/verses/indopak_nastaleeq?chapter_number=112", j => n(j, "verses") === 4 && j.verses.every(v => v.verse_key && v.text_indopak_nastaleeq)],
  ["Word meanings", "/verses/by_chapter/112?language=ur&word_fields=text_qpc_hafs,text_uthmani_tajweed&words=true", j => n(j, "verses") === 4 && j.verses.every(v => v.words.length && v.words.every(w => w.text_qpc_hafs))],
  ["Urdu translation", "/quran/translations/234?chapter_number=112&fields=verse_key", j => n(j, "translations") === 4 && j.translations.every(t => t.text && t.verse_key)],
  ["Tafsir", "/tafsirs/169/by_ayah/112:1", j => !!(j.tafsir && j.tafsir.text)],
  ["Recitation", "/recitations/7/by_chapter/112?fields=segments", j => n(j, "audio_files") === 4 && j.audio_files.every(f => f.url && f.verse_key)],
  ["Keeping a copy up to date", "/resources/sync?bootstrap=true&per_page=50&resources=translations%3A234", j => !!(j.sync && Array.isArray(j.sync.mutations) && j.sync.mutations.some(m => m.snapshot_url))]
];
async function check(env) {
  if (report && Date.now() - report.at < 60000) return report;
  const rows = [];
  for (const [name, address, ok] of CHECKS) {
    let bad = "";
    try { if (!ok(await (await upstream(env, address)).json())) bad = "the answer was not in the expected form"; }
    catch (e) { bad = e instanceof Stop ? e.message : "the answer could not be read"; }
    rows.push([name, bad]);
    if (/keys|Sign-in|Busy/.test(bad)) break;
  }
  return (report = { at: Date.now(), rows });
}
function page({ rows }, call, st, fb) {
  const good = rows.length === CHECKS.length && rows.every(r => !r[1]);
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Qayyima server</title>
<style>body{font:18px/1.5 system-ui,sans-serif;max-width:34rem;margin:0 auto;padding:1.5rem;background:#fff;color:#16243f}li{margin:.5rem 0}.b{color:#a3180f}</style>
<h1>Qayyima server</h1><p><strong>${good ? "Everything is working." : "Something needs attention."}</strong></p>
<ul>${rows.map(r => `<li${r[1] ? ' class="b"' : ""}>${r[0]}: ${r[1] || "working"}</li>`).join("")}</ul><p>Learn Together: ${call}. ${st}.</p><p>Feedback: ${fb}.</p><p>Version 1.9.3</p></html>`, {
    status: good ? 200 : 503,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" }
  });
}

/* each answer is addressed to whichever of the two addresses asked, including answers kept from earlier */
function toCaller(res, req) {
  const from = req.headers.get("origin");
  if (res.status === 101 || !SITES.includes(from) || !res.headers.has("access-control-allow-origin")) return res;
  const out = new Response(res.body, res);
  out.headers.set("access-control-allow-origin", from);
  return out;
}

const app = {
  async fetch(req, env, ctx) {
    try {
      const u = new URL(req.url);
      if (u.pathname === "/" && req.method === "GET") return page(await check(env), callsConfig(env), MODES[(await mode(env)).m], await fbSay(env));
      if (u.pathname === "/switch") return await switchPage(req, env, u);
      if (u.pathname === "/inbox" || u.pathname.startsWith("/inbox/")) return await inbox(req, env, u);
      if (!SITES.includes(req.headers.get("origin"))) return say(403, "This server is only for Qayyima");
      if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors, "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" } });
      if (u.pathname === "/opened") return req.method === "POST" ? await opened(req, env, u) : say(405, "Not allowed");
      if (u.pathname === "/feedback") return req.method === "POST" ? await fbAdd(req, env) : say(405, "Not allowed");
      if (u.pathname === "/feedback/status") {
        if (req.method !== "GET") return say(405, "Not allowed");
        const c = await fbCfg(env); return open({ on: c.on, pics: c.pics, id: true, say: c.on ? "" : c.say });
      }
      if (u.pathname === "/together/start") return req.method === "POST" ? await startCall(req, env) : say(405, "Not allowed");
      if (u.pathname === "/together/status") {
        if (req.method !== "GET") return say(405, "Not allowed");
        const st = callsSet(env) ? await mode(env) : { m: "off", say: "" };
        return open({ m: st.m, say: st.m === "off" ? st.say : "" });
      }
      if (u.pathname.startsWith("/together/join/")) {
        const room = u.pathname.slice(15);
        if (!ROOM.test(room) || (req.headers.get("upgrade") || "").toLowerCase() !== "websocket") return say(404, "Not found");
        if (!callsSet(env)) return say(503, "Learn Together is not set up yet");
        return await env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(req);
      }
      if (req.method !== "GET") return say(405, "Not allowed");
      const address = clean(u.pathname, u.searchParams);
      if (!address) return say(404, "Not found");

      /* full copies and lists of changes are passed straight through and never kept here */
      if (address.startsWith("/resources/")) {
        const r = await upstream(env, address), enc = r.headers.get("content-encoding");
        return new Response(r.body, { headers: { ...cors, "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...(enc ? { "content-encoding": enc } : {}) } });
      }

      const store = globalThis.caches && caches.default, key = new Request(u.origin + address);
      const hit = store && await store.match(key).catch(() => null);
      if (hit) return hit;
      const r = await upstream(env, address);
      const res = new Response(r.body, { headers: {
        ...cors, "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${DAY}`
      } });
      if (store) ctx.waitUntil(store.put(key, res.clone()).catch(() => {}));
      return res;
    } catch (e) { return fail(e); }
  }
};

export default {
  async fetch(req, env, ctx) { return toCaller(await app.fetch(req, env, ctx), req); }
};
