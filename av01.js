// FongMi / CatVod QuickJS — AV01 (av01.media) 适配 V2
// 适配: FongMi 影视 5.8.7 (Android) + QuickJS
//
// 2026-12-16 修复播放（站点改版，原“/playlist + 无 hb 的 master”链路失效）：
//  1) 首页/列表/搜索/详情 API 未变：
//     列表 GET /api/v1/videos/types/{latest|hottest}?page=N&limit=20
//     搜索 POST /api/v1/videos/search?lang=cn  body {"query":..,"pagination":{..}}
//     详情 GET /api/v1/videos/{id}   （新增关键字段 storage_base / hls_layout / active）
//  2) 旧取址接口 GET /api/v1/videos/{id}/playlist?... 已下线 → 404。
//  3) master.m3u8 现在必须带 hb（站点前端算的缓存/校验参数），否则请求一直挂到超时：
//     hb = SHA-256(storage_base + "|" + hls_layout) 的十六进制前 16 位。
//  4) 取流前要拿 CDN access_token（IP 绑定、1 小时）：
//     GET <apiUrlAlt>/api/v1/videos/{id}/cdn-access?token_v2=&expires=&ip=[&comp=true]
//     apiUrlAlt 来自站点 JS 配置，当前是 https://rental168.streamcdn.net（失败回退主站）。
//  5) 变体清单：
//     - 热门片（JWT 里 is_hot=true）：master 立即返回 360P/720P/1080P 三档
//       （index90-sv1/sv2/sv3-v1-a1.m3u8）
//     - 非热门：master 会等上游约 40s 再回退成单个 720P 的
//       gen-variant.m3u8?hb=<hb>&ro=0（分段走 /api/v1/videos/{id}/generate?... 按需生成）。
//       本脚本对非热门只给 master 6 秒，超时就直接走 gen-variant，不干等 40s。
//  6) 带 access_token 请求变体清单后，站点返回的分片 URL 是
//     https://rental168.streamcdn.net/fmp4/<storage_base>/map/<file>?access_token=...
//     这条路径当前 404；实测同 host 的 https://rental168.streamcdn.net/hls/<file>?access_token=...
//     才返回真实 fMP4（init=video/mp4，分片=video/mp4，360/720/1080 三档均 200）。
//     因此播放列表必须重写路径 → /fmp4/.../map/<file> 改成 CDN 的 /hls/<file>。
//  7) 播放列表不走本地代理：FongMi 5.9.3 的 OkProxySelector 对 127.0.0.1 会回落到系统
//     ProxySelector，手机开了系统 HTTP 代理时本地代理地址会被送进代理 → 连接超时。
//     所以 playerContent 里自己取变体清单、改写好分片地址，再 base64 成
//     data:application/vnd.apple.mpegurl;base64,... 交给 ExoPlayer（支持 data scheme）。
//  8) QuickJS 没有 WebCrypto：SHA-256 用下面自带纯 JS 实现（UTF-8 编码 + 32 位运算）。
//  9) 字幕仍走 subtitlecat，按详情里的 dvd_id 查，查不到不影响播放。
import { Spider } from 'catvod';

/* ---- subtitlecat 外挂中文字幕（按番号匹配，查不到就跳过，绝不影响播放）---- */
const SC_ROOT = 'https://www.subtitlecat.com';
const SC_UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const SC_CACHE = {};
function scCode(s) {
  const m = /([A-Z]{2,6})[-_ ]?(\d{2,5})/.exec(String(s == null ? '' : s).toUpperCase());
  return m ? m[1] + '-' + m[2] : '';
}
function scTitle(html) {
  const t = String(html || '');
  const m = /<meta[^>]+property\s*=\s*["']og:title["'][^>]*content\s*=\s*["']([^"']+)/i.exec(t)
    || /<title[^>]*>([\s\S]*?)<\/title>/i.exec(t)
    || /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(t);
  return m ? String(m[1]).replace(/<[^>]+>/g, ' ') : '';
}
// hint 里要能提到番号；SRT 链接带括号，必须编码 %28/%29，否则 curl 侧当 glob 报错
async function scFindSubs(net, hint) {
  if (!net || !net.req) return [];
  const code = scCode(hint);
  if (!code) return [];
  const hit = SC_CACHE[code];
  if (hit && Date.now() - hit.at < 600000) return hit.subs;
  const out = [];
  const get = async (u) => {
    try {
      const r = await net.req(u, { headers: { 'User-Agent': SC_UA, 'Accept': 'text/html,*/*' }, timeout: 9000, callTimeout: 13000 });
      const c = Number(r && r.code) || 0;
      return c >= 200 && c < 400 ? String((r && r.content) || '') : '';
    } catch (e) { return ''; }
  };
  // 严格匹配：搜索结果里必须出现「同一个番号」，SSIN-111 不能拿 SSIN-112 的
  const exact = new RegExp('(^|[^A-Z0-9])' + code.replace('-', '[-_ ]?') + '([^0-9]|$)', 'i');
  try {
    const list = await get(SC_ROOT + '/index.php?search=' + encodeURIComponent(code));
    if (!list || /0 subtitles found|no subtitles found|No results/i.test(list)) {
      SC_CACHE[code] = { at: Date.now(), subs: out };
      return out;
    }
    const pages = [];
    const reRow = /<tr[^>]*>([\s\S]*?)<\/tr>/g;
    let row;
    while ((row = reRow.exec(list)) !== null) {
      const text = row[1].replace(/<[^>]+>/g, ' ');
      if (!exact.test(text)) continue;
      const lk = /href="(subs\/[^"]+\.html)"/.exec(row[1]);
      if (lk && pages.indexOf(lk[1]) < 0) pages.push(lk[1]);
    }
    for (let i = 0; i < pages.length && out.length < 2; i++) {
      const d = await get(SC_ROOT + '/' + pages[i]);
      if (!d || !exact.test(scTitle(d))) continue;
      let pick = '';
      const reS = /href="([^"]+\.srt)"/g;
      let mm;
      while ((mm = reS.exec(d)) !== null) {
        if (!exact.test(mm[1])) continue;
        if (/-zh-CN\.srt$/i.test(mm[1])) { pick = mm[1]; break; }
        if (!pick && /-zh-TW\.srt$/i.test(mm[1])) pick = mm[1];
      }
      if (!pick) continue;
      const href = pick.replace(/&amp;/g, '&');
      const url = (SC_ROOT + (href.charAt(0) === '/' ? '' : '/') + href)
        .replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/ /g, '%20');
      let label = href.replace(/^\//, '').replace(/^subs\/\d+\//, '').replace(/-zh-(?:CN|TW)\.srt$/i, '');
      try { label = decodeURIComponent(label); } catch (e) { }
      out.push({ url: url, name: ('中字 · ' + label).slice(0, 60), lang: 'zh-CN', format: 'application/x-subrip', flag: 4 });
    }
  } catch (e) { }
  SC_CACHE[code] = { at: Date.now(), subs: out };
  return out;
}

const ROOT = 'https://www.av01.media';
const CDN_API = 'https://rental168.streamcdn.net'; // 站点 JS 的 apiUrlAlt（当前值；失败会回退主站）
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const LANG = 'cn';
const LIMIT = 20;

const CLASSES = [
  { type_id: 'latest', type_name: '最新' },
  { type_id: 'hottest', type_name: '热门' },
  { type_id: 'tools', type_name: '诊断' }
];

/* 本地代理状态（同 javrate / rou） */

const str = (x) => (x == null ? '' : String(x));

function decode(s) {
  return str(s)
    .replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
}

function clean(s) {
  return decode(str(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function isVideo(url) {
  return /^https?:\/\/(?:www\.)?av01\.(?:media|tv|xyz)\/(?:[a-z]{2}\/)?video\/\d+/i.test(str(url));
}

function idOf(url) {
  const m = str(url).match(/\/video\/(\d+)/i);
  return m ? m[1] : '';
}

function videoUrl(id) {
  return ROOT + '/' + LANG + '/video/' + id;
}

function pickTitle(v) {
  if (!v) return '';
  const t = v.title_translations;
  if (t && t[LANG]) return clean(t[LANG]);
  if (t && t.en) return clean(t.en);
  return clean(v.title);
}

function coverOf(v, token) {
  if (!v || !v.id) return '';
  // 站点真实规则：{imgHost}/media/videos/tmb/{id}/1.jpg/format=webp/wlv=480?access_token=<JWT>
  // 少任何一段都 404，没有 token 直接 403
  const base = 'https://static.av01.tv/media/videos/tmb/' + v.id + '/1.jpg/format=webp/wlv=480';
  return token ? base + '?access_token=' + token : base;
}

/* ---------------- 纯 JS 工具（QuickJS 无 Buffer / TextEncoder / crypto.subtle / URL） ---------------- */

function toU8(x) {
  if (!x) return new Uint8Array(0);
  if (x instanceof Uint8Array) return x;
  if (typeof ArrayBuffer !== 'undefined' && x instanceof ArrayBuffer) return new Uint8Array(x);
  if (x && x.buffer instanceof ArrayBuffer) return new Uint8Array(x.buffer, x.byteOffset || 0, x.byteLength || 0);
  if (typeof x === 'string') {
    const out = new Uint8Array(x.length);
    for (let i = 0; i < x.length; i++) out[i] = x.charCodeAt(i) & 255;
    return out;
  }
  return new Uint8Array(0);
}

function utf8(s) {
  const text = str(s);
  const out = [];
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) { out.push(0xc0 | (c >> 6), 0x80 | (c & 63)); }
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const c2 = text.charCodeAt(i + 1);
      const cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      i++;
    } else { out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }
  }
  return new Uint8Array(out);
}

const SHA_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

function rotr(x, n) { return ((x >>> n) | (x << (32 - n))) >>> 0; }

function sha256(bytes) {
  const len = bytes.length;
  const bitLen = len * 8;
  let padLen = 64 - ((len + 9) % 64);
  if (padLen === 64) padLen = 0;
  const total = len + 9 + padLen;
  const buf = new Uint8Array(total);
  buf.set(bytes, 0);
  buf[len] = 0x80;
  const hi = Math.floor(bitLen / 4294967296);
  const lo = bitLen >>> 0;
  buf[total - 8] = (hi >>> 24) & 255;
  buf[total - 7] = (hi >>> 16) & 255;
  buf[total - 6] = (hi >>> 8) & 255;
  buf[total - 5] = hi & 255;
  buf[total - 4] = (lo >>> 24) & 255;
  buf[total - 3] = (lo >>> 16) & 255;
  buf[total - 2] = (lo >>> 8) & 255;
  buf[total - 1] = lo & 255;

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      w[i] = ((buf[j] << 24) | (buf[j + 1] << 16) | (buf[j + 2] << 8) | buf[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
      const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const t1 = (h + S1 + ch + SHA_K[i] + w[i]) >>> 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const hs = [h0, h1, h2, h3, h4, h5, h6, h7];
  for (let i = 0; i < 8; i++) {
    out[i * 4] = (hs[i] >>> 24) & 255;
    out[i * 4 + 1] = (hs[i] >>> 16) & 255;
    out[i * 4 + 2] = (hs[i] >>> 8) & 255;
    out[i * 4 + 3] = hs[i] & 255;
  }
  return out;
}

function sha256Hex(s) {
  const b = sha256(utf8(s));
  let h = '';
  for (let i = 0; i < b.length; i++) h += ('0' + b[i].toString(16)).slice(-2);
  return h;
}

function b64decode(s) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const src = str(s).replace(/[^A-Za-z0-9+/=]/g, '');
  let out = '', acc = 0, bits = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src.charAt(i);
    if (c === '=') break;
    const v = A.indexOf(c);
    if (v < 0) continue;
    acc = (acc << 6) | v; bits += 6;
    if (bits >= 8) { bits -= 8; out += String.fromCharCode((acc >> bits) & 255); acc &= (1 << bits) - 1; }
  }
  return out;
}

function jwtPayload(tok) {
  const p = str(tok).split('.')[1] || '';
  if (!p) return null;
  try { return JSON.parse(b64decode(p.replace(/-/g, '+').replace(/_/g, '/'))); } catch (e) { return null; }
}

function absUrl(raw, base) {
  const u = str(raw).trim().replace(/&amp;/g, '&');
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  const m = /^(https?:\/\/[^\/]+)/i.exec(str(base));
  const origin = m ? m[1] : ROOT;
  if (u.charAt(0) === '/') return origin + u;
  return str(base).replace(/[?#].*$/, '').replace(/[^\/]*$/, '') + u;
}

function qval(u, key) {
  const m = new RegExp('[?&]' + key + '=([^&#]*)', 'i').exec(str(u));
  if (!m) return '';
  try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
}

function addQ(u, key, val) {
  const s = str(u);
  if (!val) return s;
  if (new RegExp('[?&]' + key + '=').test(s)) return s;
  return s + (s.indexOf('?') >= 0 ? '&' : '?') + key + '=' + encodeURIComponent(str(val));
}

// 变体清单里的媒体行 → 最终可请求地址
//   /api/v1/videos/<id>/generate?...        → 主站接口，补 access_token
//   .../fmp4/<storage>/map/<file>?...       → CDN 的 /hls/<file>（/fmp4 路径实测 404）
//   .../hls/<file>?...（streaming 主机）    → CDN 主机 /hls/<file>
function mediaUrl(raw, base, token) {
  const u = absUrl(raw, base);
  const m = /^(https?:\/\/[^\/]+)(\/[^?#]*)?(?:\?([^#]*))?(?:#.*)?$/i.exec(u);
  if (!m) return u;
  let host = m[1], path = m[2] || '', query = m[3] || '';
  const withToken = function (q) {
    if (!token || /(?:^|&)access_token=/.test(q)) return q;
    return q ? q + '&access_token=' + encodeURIComponent(token) : 'access_token=' + encodeURIComponent(token);
  };
  if (/\/api\/v1\/videos\/\d+\/generate/i.test(path)) {
    if (/streaming\.av01\.media/i.test(host)) host = ROOT;
    query = withToken(query);
    return host + path + (query ? '?' + query : '');
  }
  let file = '';
  let mm = /\/fmp4\/.+?\/(?:map|content)\/([^\/]+)$/i.exec(path);
  if (!mm) mm = /\/hls\/([^\/]+)$/i.exec(path);
  if (mm) {
    file = mm[1];
    if (/streaming\.av01\.media/i.test(host)) host = CDN_API;
    query = withToken(query);
    return host + '/hls/' + file + (query ? '?' + query : '');
  }
  query = withToken(query);
  return host + path + (query ? '?' + query : '');
}

function base64(bytes) {
  const B = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b1 = bytes[i], b2 = bytes[i + 1], b3 = bytes[i + 2];
    out += B.charAt(b1 >> 2);
    out += B.charAt(((b1 & 3) << 4) | ((b2 === undefined ? 0 : b2) >> 4));
    out += b2 === undefined ? '=' : B.charAt(((b2 & 15) << 2) | ((b3 === undefined ? 0 : b3) >> 6));
    out += b3 === undefined ? '=' : B.charAt(b3 & 63);
  }
  return out;
}

function dataPlaylist(text) {
  return 'data:application/vnd.apple.mpegurl;base64,' + base64(utf8(text));
}

// 把变体清单里每个媒体地址改成最终可请求地址（返回 #EXTM3U 文本）
function rewritePlaylist(text, base, token) {
  const lines = str(text).split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (!t) { out.push(line); continue; }
    if (t.charAt(0) === '#') {
      if (/^#EXT-X-(?:MAP|KEY|MEDIA|I-FRAME-STREAM-INF)/i.test(t) && t.indexOf('URI="') >= 0) {
        out.push(t.replace(/URI="([^"]+)"/g, function (all, uri) {
          return 'URI="' + mediaUrl(uri, base, token) + '"';
        }));
      } else {
        out.push(line);
      }
      continue;
    }
    out.push(mediaUrl(t, base, token));
  }
  return out.join('\n');
}

function parseMaster(text, vid) {
  const lines = str(text).split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^#EXT-X-STREAM-INF/i.test(lines[i])) continue;
    let next = '';
    for (let j = i + 1; j < lines.length; j++) {
      const s = lines[j].trim();
      if (!s) continue;
      if (s.charAt(0) === '#') break;
      next = s; break;
    }
    if (!next) continue;
    const res = /RESOLUTION\s*=\s*(\d+)x(\d+)/i.exec(lines[i]);
    const h = res ? Number(res[2]) : 0;
    const v = /^https?:\/\//i.test(next) ? next : ROOT + '/api/v1/videos/' + vid + '/manifest/' + next;
    out.push({ n: h ? h + 'P' : '线路', v: v, h: h });
  }
  return out;
}

/* 站点下发的地理/鉴权信息（含 IP 绑定信息），缓存 4 分钟 */
let GEO = { at: 0, data: null };

function sleep(ms) {
  return new Promise(function (res) {
    try { setTimeout(res, ms); } catch (e) { res(); }
  });
}

export default class AV01 extends Spider {
  homeContent() {
    return { class: CLASSES };
  }

  async homeVideoContent() {
    const r = await this.categoryContent('latest', '1', false, {});
    return { list: (r && r.list) || [] };
  }

  cookieOf(url) {
    // 仅对 AV01 主站取/发 Cookie，绝不把验证 Cookie 发给 rental CDN 或第三方。
    if (String(url || '').indexOf(ROOT) !== 0) return '';
    let live = '';
    try { live = str(this.net.getCookie(ROOT + '/')); } catch (e) { }
    if (/[\r\n]/.test(live)) live = '';
    if (live) return live;
    try {
      const saved = str(this.local.get('cf', ''));
      if (/^cf_clearance=[^;\r\n]+$/.test(saved)) return saved;
    } catch (e) { }
    return '';
  }

  saveCookie(value) {
    const v = str(value).replace(/^cookie\s*:\s*/i, '').trim();
    if (/[\r\n]/.test(v)) return false;
    const m = /(?:^|;\s*)(cf_clearance=[^;\s]+)/.exec(v);
    if (!m) return false;
    let saved = false;
    try { saved = this.net.setCookie(ROOT + '/', m[1] + '; Path=/; Secure') === true; } catch (e) { }
    try { this.local.set('cf', m[1]); saved = true; } catch (e) { }
    return saved;
  }

  async action(action) {
    const cmd = str(action);
    if (cmd === 'verify') return { web: { url: ROOT + '/' + LANG, cookie: [{ keys: ['cf_clearance'] }] }, msg: '在 App 内完成验证后返回，刷新 AV01 列表再播放' };
    if (cmd === 'cookie') {
      try {
        const ret = await this.dialog({
          title: 'AV01 验证 Cookie',
          message: '优先使用「打开站点验证」。手动值仅保存在本机；Cookie 可能与网络出口和 User-Agent 绑定。',
          inputs: [{ name: 'cf', label: 'cf_clearance=…', type: 'text', required: true }],
          buttons: [{ id: 'save', label: '保存' }, { id: 'cancel', label: '取消', validate: [] }]
        });
        const ok = !!(ret && ret.button === 'save' && ret.values && this.saveCookie(ret.values.cf));
        return { msg: ok ? 'Cookie 已保存，请刷新 AV01 列表后重试' : '未保存：已取消或格式不正确' };
      } catch (e) { return { msg: '当前宿主不支持 Cookie 表单，请用「打开站点验证」' }; }
    }
    if (cmd === 'diagnostic') {
      const message = this.lastError || '尚无错误记录。请先刷新 AV01 列表；完成站点验证后再重试播放。';
      try { await this.dialog({ title: 'AV01 接口诊断', message: message, copyable: true }); } catch (e) { }
      return { msg: message };
    }
    return { msg: '未知操作' };
  }

  toolCards() {
    return [
      ['verify', '打开站点验证', '在 App 内完成人机验证后返回刷新'],
      ['cookie', '手动保存验证 Cookie', '仅同设备、同网络、同 User-Agent 有效'],
      ['diagnostic', '查看接口诊断', '显示错误详情，不显示 Cookie']
    ].map((v) => ({ vod_id: 'diag:' + v[0], vod_name: v[1], vod_remarks: v[2], action: v[0], style: { type: 'list' } }));
  }

  async api(path, opts) {
    const o = opts || {};
    const url = (o.base || ROOT) + path;
    const r = await this.apiRequest(url, o);
    return r;
  }

  async apiRequest(url, opts) {
    const o = opts || {};
    const ua = this.getUA();
    const headers = {
      'User-Agent': ua,
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'Referer': o.referer || (ROOT + '/' + LANG),
      'Origin': ROOT
    };
    if (o.body) headers['Content-Type'] = 'application/json';
    const ck = this.cookieOf(url);
    if (ck) headers.Cookie = ck;
    let last = '未知错误';
    for (let i = 0; i < 3; i++) {
      try {
        const r = await this.net.req(url, {
          headers: headers, cookie: true,
          body: o.body ? JSON.stringify(o.body) : undefined,
          method: o.method || (o.body ? 'POST' : 'GET'),
          timeout: o.timeout || 12000, callTimeout: o.callTimeout || 18000
        });
        if (r && r.error) {
          last = '网络错误：' + str(r.error).slice(0, 120);
          continue;
        }
        const code = Number(r && r.code) || 0;
        const body = str(r && r.content);
        if (code >= 200 && code < 300 && body) {
          try { return { ok: true, data: JSON.parse(body), code: code }; }
          catch (e) { return { ok: false, error: 'JSON 解析失败：' + body.slice(0, 120), code: code }; }
        }
        const shortBody = body.replace(/\s+/g, ' ').slice(0, 160);
        last = 'HTTP ' + code + (shortBody ? '：' + shortBody : '（空响应）');
        if (code === 404 || code === 403) break;
      } catch (e) {
        last = str(e && (e.message || e)).slice(0, 120);
      }
      await sleep(400);
    }
    return { ok: false, error: last };
  }

  getUA() {
    try {
      const ua = this.net.getUserAgent();
      if (ua) return ua;
    } catch (e) { }
    return DEFAULT_UA;
  }


  /* -------- 站点下发的地理/鉴权信息（IP 绑定） -------- */
  async getGeo(force) {
    const now = Date.now();
    if (!force && GEO.data && (now - GEO.at) < 240000) return GEO.data;
    const ua = this.getUA();
    try {
      const r = await this.net.req('https://files.iw01.xyz/edge/geo.js?json', {
        headers: { 'User-Agent': ua, 'Referer': ROOT + '/', 'Accept': 'application/json' },
        cookie: true,
        timeout: 10000, callTimeout: 14000
      });
      const code = Number(r && r.code) || 0;
      const body = str(r && r.content);
      if (code >= 200 && code < 300 && body) {
        const o = JSON.parse(body);
        if (o && o.token_v2) {
          GEO = { at: now, data: o };
          return o;
        }
      }
    } catch (e) { }
    return force ? null : GEO.data;
  }

  /* -------- 文本请求（master.m3u8 用；失败不重试，交给调用方兜底） -------- */
  async fetchText(url, headers, timeoutMs, callMs) {
    try {
      const r = await this.net.req(url, {
        headers: headers || { 'User-Agent': this.getUA() },
        timeout: timeoutMs || 12000, callTimeout: callMs || 16000
      });
      if (r && r.error) return { ok: false, error: str(r.error).slice(0, 100) };
      const code = Number(r && r.code) || 0;
      const text = str(r && r.content);
      if (code >= 200 && code < 300 && text) return { ok: true, code: code, text: text };
      return { ok: false, code: code, error: 'HTTP ' + code + (text ? '' : ' 空内容') };
    } catch (e) {
      return { ok: false, error: str(e && (e.message || e)).slice(0, 100) };
    }
  }

  /* -------- CDN access（拿 IP 绑定的媒体 JWT） -------- */
  async cdnAccess(vid, geo) {
    const q = 'token_v2=' + encodeURIComponent(str(geo.token_v2)) +
      '&expires=' + encodeURIComponent(str(geo.expires)) +
      '&ip=' + encodeURIComponent(str(geo.ip)) +
      (geo.comp ? '&comp=true' : '');
    const path = '/api/v1/videos/' + vid + '/cdn-access?' + q;
    const primary = await this.api(path, { base: CDN_API, referer: videoUrl(vid), timeout: 8000, callTimeout: 12000 });
    if (primary.ok && primary.data && primary.data.access_token) return primary.data;
    const fallback = await this.api(path, { referer: videoUrl(vid), timeout: 8000, callTimeout: 12000 });
    if (fallback.ok && fallback.data && fallback.data.access_token) return fallback.data;
    return { error: 'cdn-access 主地址 ' + (primary.error || '无 token') + '；主站回退 ' + (fallback.error || '无 token') };
  }

  toItem(v, token) {
    return {
      vod_id: videoUrl(v.id),
      vod_name: (pickTitle(v) || v.dvd_id || String(v.id)).slice(0, 190),
      vod_pic: coverOf(v, token),
      vod_remarks: str(v.dvd_id).slice(0, 40)
    };
  }

  async categoryContent(tid, pg) {
    const page = Math.max(1, Number(pg) || 1);
    if (str(tid) === 'tools') {
      return { list: [{ vod_id: 'diag:av01-auth', vod_name: 'AV01 鉴权诊断', vod_remarks: '点开查看', vod_content: this.lastError || '请先完成 AV01 站点验证，再刷新列表并重试播放。' }], page: 1, pagecount: 1, limit: 1, total: 1 };
    }
    const type = /^(?:latest|hottest)$/.test(str(tid)) ? str(tid) : 'latest';
    const r = await this.api('/api/v1/videos/types/' + type + '?page=' + page + '&limit=' + LIMIT);
    if (!r.ok) {
      return {
        list: [{
          vod_id: 'diag:list', vod_name: '诊断：列表请求失败', vod_remarks: '点开查看原因',
          vod_content: '接口：/api/v1/videos/types/' + type + '\n错误：' + r.error
        }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
    const arr = (r.data && r.data.videos) || [];
    const geo = await this.getGeo();
    const token = geo ? geo.access_token : '';
    const list = [];
    for (let i = 0; i < arr.length; i++) if (arr[i] && arr[i].id) list.push(this.toItem(arr[i], token));
    return { list: list, page: page, pagecount: page + 1, limit: list.length, total: 0 };
  }

  async searchContent(key, quick, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const q = str(key).trim();
    if (!q) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
    const r = await this.api('/api/v1/videos/search?lang=' + LANG, {
      body: { query: q, pagination: { page: page, limit: LIMIT } },
      referer: ROOT + '/' + LANG + '/search/' + encodeURIComponent(q)
    });
    if (!r.ok) {
      return {
        list: [{
          vod_id: 'diag:search', vod_name: '诊断：搜索失败', vod_remarks: '点开查看原因',
          vod_content: '关键词：' + q + '\n错误：' + r.error
        }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
    const arr = (r.data && r.data.videos) || [];
    const geo = await this.getGeo();
    const token = geo ? geo.access_token : '';
    const list = [];
    for (let i = 0; i < arr.length; i++) if (arr[i] && arr[i].id) list.push(this.toItem(arr[i], token));
    return { list: list, page: page, pagecount: list.length ? page + 1 : page, limit: list.length, total: 0 };
  }

  async detailContent(ids) {
    const list = [];
    for (let i = 0; i < (ids || []).length; i++) {
      const id = str(ids[i]);
      if (id.indexOf('diag:') === 0) {
        list.push({ vod_id: id, vod_name: '诊断结果（非影片）', vod_content: id.slice(5), vod_play_from: '', vod_play_url: '' });
        continue;
      }
      if (!isVideo(id)) continue;
      const vid = idOf(id);
      if (!vid) continue;
      const r = await this.api('/api/v1/videos/' + vid, { referer: videoUrl(vid) });
      if (!r.ok) {
        list.push({ vod_id: id, vod_name: '详情读取失败', vod_content: '错误：' + r.error, vod_play_from: '', vod_play_url: '' });
        continue;
      }
      const v = r.data || {};
      const actors = [];
      const as = v.actresses || [];
      for (let k = 0; k < as.length; k++) if (as[k] && as[k].name) actors.push(as[k].name);
      const tags = [];
      const ts = v.tags || [];
      for (let k = 0; k < ts.length; k++) if (ts[k] && ts[k].name) tags.push(ts[k].name);
      const mins = Number(v.duration) > 0 ? Math.round(Number(v.duration) / 60) + ' 分钟' : '';
      const content = [
        str(v.dvd_id) ? '番號：' + v.dvd_id : '',
        actors.length ? '女優：' + actors.join('、') : '',
        tags.length ? '類型：' + tags.slice(0, 12).join('、') : '',
        str(v.maker) ? '片商：' + v.maker : '',
        mins ? '時長：' + mins : '',
        str(v.published_time) ? '發行：' + str(v.published_time).slice(0, 10) : ''
      ].filter(Boolean).join('\n');

      list.push({
        vod_id: id,
        vod_name: pickTitle(v) || str(v.dvd_id) || vid,
        vod_pic: coverOf(v, (await this.getGeo() || {}).access_token),
        vod_content: content,
        vod_play_from: 'AV01',
        vod_play_url: '播放$' + id
      });
    }
    return { list: list };
  }

  /* -------- 播放 -------- */
  async playerContent(flag, id) {
    const vid = idOf(isVideo(id) ? id : videoUrl(str(id)));
    if (!vid) return { parse: 0, url: '', msg: '播放参数无效' };
    const ua = this.getUA();
    const pageUrl = videoUrl(vid);
    const header = { 'User-Agent': ua, 'Referer': pageUrl, 'Origin': ROOT };
    let meta = null;
    try {
      const mr = await this.api('/api/v1/videos/' + vid, { referer: pageUrl });
      if (mr.ok && mr.data) meta = mr.data;
    } catch (e) { }

    let subs = [];
    try {
      if (meta) subs = await scFindSubs(this.net, String(meta.dvd_id || '') + ' ' + JSON.stringify(meta.title_translations || meta.title || ''));
    } catch (e) { }

    if (!meta || !meta.storage_base) {
      return { parse: 1, url: pageUrl, header: header, msg: '详情缺少 storage_base（站点可能又改版），已改用网页嗅探' };
    }
    const geo = await this.getGeo(true);
    if (!geo) {
      this.lastError = 'geo 接口未返回当前网络凭证；请先点 AV01「打开站点验证」，完成后刷新列表并重试。';
      return { parse: 1, url: pageUrl, header: header, msg: this.lastError };
    }
    // hb = SHA-256(storage_base + "|" + hls_layout) 前 16 位十六进制（站点前端同款）
    const hb = sha256Hex(str(meta.storage_base) + '|' + (meta.hls_layout == null ? 0 : meta.hls_layout)).slice(0, 16);

    const cdn = await this.cdnAccess(vid, geo);
    if (!cdn || !cdn.access_token) {
      this.lastError = (cdn && cdn.error) || 'cdn-access 没有返回 access_token';
      return { parse: 1, url: pageUrl, header: header, msg: this.lastError };
    }
    const token = str(cdn.access_token);
    const payload = jwtPayload(token);
    const hot = !!(payload && payload.is_hot === true);

    let variants = [];
    // master 永远先试：热门片有缓存会立即返回 360/720/1080 三档；
    // 非热门上游很慢，所以只给 6 秒，超时就直接走 gen-variant
    const murl = ROOT + '/api/v1/videos/' + vid + '/manifest/master.m3u8?hb=' + hb;
    const mr = await this.fetchText(murl, header, hot ? 12000 : 6000, hot ? 16000 : 9000);
    if (mr.ok) variants = parseMaster(mr.text, vid);
    if (!variants.length && hot) {
      // master 没取到时按固定命名兜底（hls_layout=1 的站点静态三档），逐个确认能取到 #EXTM3U
      const cands = [
        { n: '1080P', h: 1080, f: 'index90-sv3-v1-a1.m3u8' },
        { n: '720P', h: 720, f: 'index90-sv2-v1-a1.m3u8' },
        { n: '360P', h: 360, f: 'index90-sv1-v1-a1.m3u8' }
      ];
      for (let i = 0; i < cands.length; i++) {
        const u = ROOT + '/api/v1/videos/' + vid + '/manifest/' + cands[i].f + '?hb=' + hb;
        const pr = await this.fetchText(addQ(u, 'access_token', token), header, 9000, 12000);
        if (pr.ok && /^\s*#EXTM3U/i.test(pr.text)) variants.push({ n: cands[i].n, v: u, h: cands[i].h });
      }
    }
    if (!variants.length) {
      // 非热门：master 会等上游约 40s 才回退，这里直接走 gen-variant（720P）
      variants = [{ n: '720P', v: ROOT + '/api/v1/videos/' + vid + '/manifest/gen-variant.m3u8?hb=' + hb + '&ro=0', h: 720 }];
    }

    variants.sort(function (a, b) { return (b.h || 0) - (a.h || 0); });
    // 三档清单并发取（串行在模拟器上要 22s，接近宿主 30s CallTimeout）
    const self = this;
    const jobs = [];
    for (let i = 0; i < variants.length; i++) {
      jobs.push((async function (item) {
        const vurl = addQ(item.v, 'access_token', token);
        const vr = await self.fetchText(vurl, { 'User-Agent': ua, 'Referer': pageUrl, 'Origin': ROOT, 'Accept': '*/*' }, 7000, 9000);
        if (!vr.ok || !/^\s*#EXTM3U/i.test(vr.text)) return null;
        return { n: item.n || '线路', v: dataPlaylist(rewritePlaylist(vr.text, vurl, token)) };
      })(variants[i]));
    }
    const done = await Promise.all(jobs);
    const values = [];
    for (let i = 0; i < done.length; i++) if (done[i]) values.push(done[i]);
    if (!values.length) {
      return { parse: 1, url: pageUrl, header: header, msg: '变体播放列表都取不到，已改用网页嗅探' };
    }
    if (values.length > 1) {
      return { parse: 0, url: { values: values, position: 0 }, header: header, subs: subs, format: 'application/x-mpegURL' };
    }
    return { parse: 0, url: values[0].v, header: header, subs: subs, format: 'application/x-mpegURL' };
  }
}
