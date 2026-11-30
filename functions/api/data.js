// Cloudflare Pages Function: menyimpan & membagikan data dashboard.
//  GET  /api/data         -> data terakhir (gzip), terbuka untuk semua pengunjung
//  GET  /api/data?meta=1  -> info ringan untuk auto refresh
//  POST /api/data         -> simpan data baru, HANYA jika header x-admin-token = ADMIN_PASSWORD
// Perlu: KV binding bernama DATA, dan variabel ADMIN_PASSWORD (Settings > Variables and Secrets).

const MAX_BODY = 20 * 1024 * 1024;   // ukuran data terkompres
const MAX_JSON = 60 * 1024 * 1024;   // batas setelah dekompresi
const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function safeEqual(a, b) {
  const ea = new TextEncoder().encode(String(a)), eb = new TextEncoder().encode(String(b));
  let d = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) d |= (ea[i] || 0) ^ (eb[i] || 0);
  return d === 0;
}
async function gunzipText(buf) {
  const reader = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks = []; let total = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; total += value.length; if (total > MAX_JSON) throw new Error("terlalu besar"); chunks.push(value); }
  const all = new Uint8Array(total); let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
  return new TextDecoder().decode(all);
}

export async function onRequest({ request, env }) {
  if (!env.DATA) return json(500, { error: "KV binding 'DATA' belum dipasang di Cloudflare Pages (Settings > Bindings)." });

  if (request.method === "GET") {
    const meta = (await env.DATA.get("meta", "json")) || {};
    if (new URL(request.url).searchParams.get("meta") === "1") return json(200, { updated: meta.updated || null, count: meta.count || 0 });
    const buf = await env.DATA.get("data.gz", "arrayBuffer");
    if (!buf) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    return new Response(buf, { headers: { "content-type": "application/octet-stream", "cache-control": "no-store", "x-updated": meta.updated || "", "x-count": String(meta.count || 0), "access-control-expose-headers": "x-updated,x-count" } });
  }

  if (request.method === "POST") {
    const pw = env.ADMIN_PASSWORD || "";
    if (!pw) return json(500, { error: "ADMIN_PASSWORD belum diatur di Cloudflare (Settings > Variables and Secrets)." });
    if (!safeEqual(request.headers.get("x-admin-token") || "", pw)) { await sleep(1000); return json(401, { error: "Password salah" }); }
    if (request.headers.get("x-action") === "verify") return json(200, { ok: true });

    const raw = await request.arrayBuffer();
    if (raw.byteLength > MAX_BODY) return json(413, { error: "Data terlalu besar" });
    let d;
    try { d = JSON.parse(await gunzipText(raw)); } catch (e) { return json(400, { error: "Format data tidak valid" }); }
    const rows = d && d.rows;
    if (!Array.isArray(rows) || rows.length === 0 || rows.length > 300000) return json(400, { error: "Data kosong atau terlalu banyak baris" });
    const ok = rows.slice(0, 50).every((r) => r && typeof r.cabang === "string" && Number.isFinite(r.shortage) && typeof r.tgl === "string");
    if (!ok) return json(400, { error: "Struktur data tidak sesuai" });

    const updated = new Date().toISOString();
    await env.DATA.put("data.gz", raw);
    await env.DATA.put("meta", JSON.stringify({ updated, count: rows.length, source: String(d.source || "").slice(0, 200) }));
    return json(200, { ok: true, updated, count: rows.length });
  }

  return json(405, { error: "Method not allowed" });
}
