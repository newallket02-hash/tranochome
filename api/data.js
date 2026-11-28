'use strict';
/**
 * API lưu dữ liệu online cho app Bếp Thông Minh Chúng Tôi.
 *
 *   GET  /api/data  -> { version, data }          (version 0 = chưa có dữ liệu)
 *   PUT  /api/data  -> body { baseVersion, data } (baseVersion = phiên bản client đang dựa vào)
 *                      200 { version }            lưu thành công
 *                      409 { version, data }      đã có bản mới hơn từ thiết bị khác
 *
 * Mỗi lần lưu là một file mới (v00000001.json, v00000002.json, ...) trong Vercel Blob (riêng tư).
 * Tạo file mới (không ghi đè) giúp tránh cache cũ và phát hiện xung đột giữa nhiều thiết bị.
 * Chỉ giữ lại KEEP phiên bản gần nhất.
 */
const { put, get, list, del } = require('@vercel/blob');

const PREFIX = 'bep-thong-minh/';
const KEEP = 10;
const MAX_ITEMS = 5000;
const pad = n => String(n).padStart(8, '0');
const versionOf = pathname => { const m = /v(\d+)\.json$/.exec(pathname); return m ? parseInt(m[1], 10) : 0; };

async function versions() {
  const { blobs } = await list({ prefix: PREFIX, limit: 1000 });
  return blobs.map(b => ({ b, v: versionOf(b.pathname) })).filter(x => x.v > 0).sort((a, c) => c.v - a.v);
}
async function read(pathname) {
  const r = await get(pathname, { access: 'private' });
  if (!r || r.statusCode !== 200) throw new Error('Không đọc được dữ liệu đã lưu');
  return JSON.parse(await new Response(r.stream).text());
}
function validate(body) {
  if (!body || typeof body !== 'object') return 'Dữ liệu gửi lên không hợp lệ';
  if (!Number.isInteger(body.baseVersion) || body.baseVersion < 0) return 'Thiếu baseVersion';
  const d = body.data;
  if (!d || typeof d !== 'object') return 'Thiếu data';
  for (const k of ['imports', 'recipes', 'cooks']) {
    if (!Array.isArray(d[k]) || d[k].length > MAX_ITEMS) return `Trường ${k} không hợp lệ`;
  }
  return null;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET') {
      const all = await versions();
      if (!all.length) return res.status(200).json({ version: 0, data: null });
      return res.status(200).json({ version: all[0].v, data: await read(all[0].b.pathname) });
    }

    if (req.method === 'PUT') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      const bad = validate(body);
      if (bad) return res.status(400).json({ error: bad });

      const all = await versions();
      const current = all.length ? all[0].v : 0;
      const conflict = async (cur, list0) => res.status(409).json({ version: cur, data: cur ? await read((list0 || await versions())[0].b.pathname) : null });
      if (body.baseVersion !== current) return conflict(current, all);

      const next = current + 1;
      const { imports, recipes, cooks } = body.data;
      try {
        await put(`${PREFIX}v${pad(next)}.json`, JSON.stringify({ imports, recipes, cooks }), {
          access: 'private', contentType: 'application/json', addRandomSuffix: false, allowOverwrite: false
        });
      } catch (e) {
        if (/already exists/i.test(String(e && e.message))) { const fresh = await versions(); return conflict(fresh[0].v, fresh); }
        throw e;
      }
      // dọn bớt phiên bản cũ (lỗi ở bước này không ảnh hưởng việc lưu)
      try {
        const old = all.filter(x => x.v <= next - KEEP).map(x => x.b.url);
        if (old.length) await del(old);
      } catch (e) { console.error('prune failed', e); }
      return res.status(200).json({ version: next });
    }

    res.setHeader('Allow', 'GET, PUT');
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Lỗi máy chủ khi lưu hoặc đọc dữ liệu' });
  }
};
