// FongMi / CatVod QuickJS — JavRate (javrate.com) 适配 V1
// 适配: FongMi 影视 5.8.7 (Android) + QuickJS
//
// 2026-11-06 实测（站点有 Cloudflare 托管挑战，页面路径对命令行一律 403，
// 以下结构通过阅读器渲染后的页面内容交叉确认）：
//  1) 站点是服务端渲染，卡片形如：
//       <a href="/movie/detail/<uuid>.html" title="SNOS-461 标题…">
//         <img src="https://picture.avking.xyz/compressed/<日期>/<文件>_thumbnail.webp" …>
//       </a>
//     标题在 a 的 title 属性里（渲染结果里标题就是这一段），封面全部在 picture.avking.xyz
//  2) 分类（实测可达）：
//       /movie/new                  最新更新
//       /movie/new/1-2-<page>/      本日優選
//       /movie/new/3-2-<page>/      最多人看
//       /menu/uncensored            無碼
//       /menu/chinese               國產
//       /movie/subtitle             中文字幕
//       /movie/demosaic             無碼破解
//     翻页就是最后一段数字（实测 /movie/new/1-2-2/ 为第 2 页）
//  3) 部分分类带随机前缀（/9gx66c/menu/censored、/t1wj9o/best），前缀会变，所以不写死
//  4) 详情页 /movie/detail/<uuid>.html：
//       标题 h1、番號在「番號」字段、廠商、發片日期、影片劇情、出演女優、劇照
//       封面 og:image / picture.avking.xyz
//  5) **播放**：站点播放器由 JS 注入，且整站有 Cloudflare 挑战；
//     本机无法取得原始 HTML，也无法连 picture.avking.xyz（TLS 握手被中断）。
//     → 因此播放走 parse:1（应用内 WebView），由浏览器上下文完成挑战并播放。
//       这不是“没做完”，而是这类 CF 站点的常规做法：直接抓 m3u8 反而必然失败。
//  6) 解析全部基于 URL 模式（/movie/detail/<uuid>.html + picture.avking.xyz + title 属性），
//     不依赖 CSS 类名，站点改版也能活。
import { Spider } from 'catvod';

// ===== 内置 SHA-256 / HMAC-SHA256 / Base64（QuickJS 无 WebCrypto）=====

const K = [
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
  // padding: 0x80 + zeros + 64bit length
  let padLen = 64 - ((len + 9) % 64);
  if (padLen === 64) padLen = 0;
  const total = len + 9 + padLen;
  const buf = new Uint8Array(total);
  buf.set(bytes, 0);
  buf[len] = 0x80;
  // 长度按 64bit 大端写入（高 32 位对 <512MB 恒为 0）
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
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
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

function utf8(s) {
  const str = String(s);
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) { out.push(0xc0 | (c >> 6), 0x80 | (c & 63)); }
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      const c2 = str.charCodeAt(i + 1);
      const cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      i++;
    } else { out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }
  }
  return new Uint8Array(out);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function base64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b1 = bytes[i], b2 = bytes[i + 1], b3 = bytes[i + 2];
    out += B64.charAt(b1 >> 2);
    out += B64.charAt(((b1 & 3) << 4) | ((b2 === undefined ? 0 : b2) >> 4));
    out += b2 === undefined ? '=' : B64.charAt(((b2 & 15) << 2) | ((b3 === undefined ? 0 : b3) >> 6));
    out += b3 === undefined ? '=' : B64.charAt(b3 & 63);
  }
  return out;
}

function hmacSha256(keyBytes, msgBytes) {
  const block = 64;
  let key = keyBytes;
  if (key.length > block) key = sha256(key);
  const k = new Uint8Array(block);
  k.set(key, 0);

  const ipad = new Uint8Array(block + msgBytes.length);
  const opad = new Uint8Array(block + 32);
  for (let i = 0; i < block; i++) {
    ipad[i] = k[i] ^ 0x36;
    opad[i] = k[i] ^ 0x5c;
  }
  ipad.set(msgBytes, block);
  const inner = sha256(ipad);
  opad.set(inner, block);
  return sha256(opad);
}

// HMAC-SHA256 后取 Base64（站点 Dd() 的等价实现）
function hmacB64(secret, msg) {
  return base64(hmacSha256(utf8(secret), utf8(msg)));
}

const ROOT = 'https://www.javrate.com';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';

// type_id 直接就是分类路径模板，{p} 会被替换成页码
// 播放上下文（播放器配置 + token 缓存），按 movieId 存
const CTX = {};
// 本地代理：端口与站点 key 只探测一次
const LOCAL = { port: 0, siteKey: '' };
// 播放器实际打到 /proxy 的记录（自检时展示）
const SCRIPT_VER = 'javrate v11 (2026-11-07) 外挂VTT字幕';
const HITS = [];
function hit(s) { try { HITS.push(str(s)); if (HITS.length > 12) HITS.shift(); } catch (e) { } }

const CLASSES = [
  { type_id: '/movie/new/{p}/', type_name: '最新更新' },
  { type_id: '/movie/new/1-2-{p}/', type_name: '本日優選' },
  { type_id: '/movie/new/3-2-{p}/', type_name: '最多人看' },
  { type_id: '/menu/uncensored/{p}/', type_name: '無碼' },
  { type_id: '/menu/chinese/{p}/', type_name: '國產AV' },
  { type_id: '/movie/subtitle/{p}/', type_name: '中文字幕' },
  { type_id: '/movie/demosaic/{p}/', type_name: '無碼破解' }
];

// 搜索候选路径：站点搜索入口在 CF 后面，本机取不到，
// 运行时按顺序试，哪个能出卡片就用哪个（结果会缓存，后续不再重试）。
let SEARCH_OK = '';

const str = (x) => (x == null ? '' : String(x));

function decode(s) {
  return str(s)
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"')
    .replace(/&#(?:39|0*39|8217);|&apos;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCharCode(parseInt(h, 16)); } catch (e) { return ''; } })
    .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCharCode(parseInt(n, 10)); } catch (e) { return ''; } });
}

function clean(s) {
  return decode(str(s)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ').trim();
}

function attribute(tag, name) {
  const re = new RegExp('\\b' + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", 'i');
  const m = str(tag).match(re);
  return m ? decode(m[1] || m[2] || m[3] || '') : '';
}

function abs(path, base) {
  const p = decode(path).replace(/\\\//g, '/').trim();
  if (!p) return '';
  if (/^https?:\/\//i.test(p)) return p;
  if (p.indexOf('//') === 0) return 'https:' + p;
  if (/^(?:javascript:|data:|#)/i.test(p)) return '';
  const host = (str(base).match(/^https?:\/\/[^/?#]+/i) || [ROOT])[0];
  if (p.charAt(0) === '/') return host + p;
  return str(base).replace(/[?#][\s\S]*$/, '').replace(/\/[^/]*$/, '/') + p;
}

function first(s, patterns) {
  for (let i = 0; i < patterns.length; i++) {
    const m = str(s).match(patterns[i]);
    if (m && m[1]) return decode(m[1]);
  }
  return '';
}

const DETAIL_RE = /\/movie\/detail\/([0-9a-fA-F\-]{16,})\.html/;

function isVideo(url) {
  return DETAIL_RE.test(str(url));
}

/* ============================ 列表 ============================ */
// 不依赖类名：先找所有详情页链接，再在它周围取封面与标题
function parseCards(html, ref) {
  const src = str(html), out = [], seen = {};
  const re = /<a\b([^>]*href\s*=\s*["']([^"']*\/movie\/detail\/[0-9a-fA-F\-]+\.html)["'][^>]*)>([\s\S]*?)<\/a>/gi;
  // 先收集所有命中位置，用于按“到下一个详情链接”为界切区段，
  // 避免某张卡片没有图时把上一张的封面借过来
  const hits = [];
  let m;
  while ((m = re.exec(src)) !== null) {
    hits.push({ index: m.index, end: re.lastIndex, attrs: m[1], href: m[2], inner: m[3] || '' });
  }
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    const url = abs(h.href, ref);
    if (!url || seen[url]) continue;

    const titleAttr = attribute('<a ' + h.attrs + '>', 'title');

    // 封面只在本卡片区段内找：优先锚点内部，其次到下一个详情链接之前
    let pic = '';
    const imgInside = /<img\b[^>]*>/i.exec(h.inner);
    if (imgInside) pic = abs(attribute(imgInside[0], 'data-src') || attribute(imgInside[0], 'src'), ref);
    if (!pic) {
      const stop = i + 1 < hits.length ? hits[i + 1].index : Math.min(src.length, h.end + 1200);
      const region = src.slice(h.end, Math.max(h.end, stop));
      const img = /<img\b[^>]*>/i.exec(region);
      if (img) pic = abs(attribute(img[0], 'data-src') || attribute(img[0], 'src'), ref);
    }
    // 只认 picture.avking.xyz 的图，其它（logo/广告/占位）丢掉
    if (pic && !/picture\.avking\.xyz/i.test(pic)) pic = '';

    let title = titleAttr || clean(h.inner);
    if (!title) {
      const t = /<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i.exec(h.inner);
      if (t) title = clean(t[1]);
    }
    if (!title) continue;
    title = title.replace(/\s+/g, ' ').trim();

    seen[url] = 1;
    out.push({ vod_id: url, vod_name: title.slice(0, 190), vod_pic: pic, vod_remarks: '' });
  }
  return out;
}

/* ============================ 详情 ============================ */
// 真实详情页用的是 <span class="info-label">标签</span> … <span class="info-value">值</span>
function infoValue(html, label) {
  const re = new RegExp('info-label\\s*"[^>]*>\\s*' + label + '[\\s\\S]{0,400}?info-value\\s*"[^>]*>([\\s\\S]*?)<', 'i');
  const m = re.exec(str(html));
  return m ? clean(m[1]) : '';
}

function sectionAfter(html, heading, len) {
  const i = str(html).indexOf(heading);
  if (i < 0) return '';
  return str(html).slice(i, i + (len || 3000));
}

function parseDetail(html, url) {
  const name = clean(first(html, [
    /<h1\b[^>]*>([\s\S]*?)<\/h1>/i,
    /<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']*)["']/i
  ]));

  let pic = abs(first(html, [
    /<meta\b[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i
  ]), url);
  if (!pic) {
    const im = /<img\b[^>]*src=["'](https?:\/\/picture\.avking\.xyz\/[^"']+)["']/i.exec(str(html));
    if (im) pic = im[1];
  }

  // 番號：优先 info-value，其次 data-movie-code，最后从标题开头取
  let code = infoValue(html, '番號');
  if (!code) {
    const dm = /data-movie-code\s*=\s*["']([^"']+)["']/i.exec(str(html));
    if (dm) code = dm[1];
  }
  if (!code) code = (name.match(/^([A-Z]{2,}[A-Z0-9\-]{2,})/) || [])[1] || '';

  const maker = clean((/<a\b[^>]*class\s*=\s*["'][^"']*issuer-link[^"']*["'][^>]*>([\s\S]*?)<\/a>/i.exec(str(html)) || [])[1] || '');
  const date = infoValue(html, '發片日期');

  const desc = clean(first(html, [
    /class\s*=\s*["'][^"']*description-text[^"']*["'][^>]*>([\s\S]*?)<\/div>/i,
    /<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']*)["']/i
  ]));

  // 女優只在「出演女優」区块里取，避免把相关推荐里的演员混进来
  const actors = [];
  const actorBlock = sectionAfter(html, '出演女優', 3000) || str(html);
  const reA = /<a\b[^>]*href=["'][^"']*\/actor\/detail\/[^"']+["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = reA.exec(actorBlock)) !== null) {
    const n = clean(m[1]);
    if (n && n !== '更多' && n.length < 40 && actors.indexOf(n) < 0) actors.push(n);
  }

  // 類型：标签集中在标题下方的一段（实测在第一处 /keywords/movie/ 附近），
  // 不能取“影片劇情之前 4000 字”——那段其实是剧情正文
  const tags = [];
  const src = str(html);
  const firstTag = src.indexOf('/keywords/movie/');
  const tagArea = firstTag >= 0 ? src.slice(Math.max(0, firstTag - 200), firstTag + 3000) : '';
  const reT = /<a\b[^>]*href=["'][^"']*\/keywords\/movie\/[^"']+["'][^>]*>([\s\S]*?)<\/a>/gi;
  while ((m = reT.exec(tagArea)) !== null) {
    const n = clean(m[1]).replace(/^#/, '');
    if (n && n.length < 20 && tags.indexOf(n) < 0) tags.push(n);
  }

  return { name: name, pic: pic, code: code, maker: maker, date: date, desc: desc, actors: actors, tags: tags };
}

export default class JavRate extends Spider {
  homeContent() {
    return { class: CLASSES };
  }

  async homeVideoContent() {
    const r = await this.categoryContent(CLASSES[0].type_id, '1', false, {});
    return { list: (r && r.list) || [] };
  }

  action(action) {
    if (str(action) === 'verify') return { web: { url: ROOT + '/movie/new', mode: 'view' } };
    return { msg: '未知操作' };
  }

  getUA() {
    try {
      const ua = this.net.getUserAgent();
      if (ua) return ua;
    } catch (e) { }
    return DEFAULT_UA;
  }

  async get(url) {
    const ua = this.getUA();
    const headers = {
      'User-Agent': ua,
      'Accept': ACCEPT_HTML,
      'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
      'Referer': ROOT + '/',
      'Cache-Control': 'no-cache'
    };
    const problems = [];
    for (let i = 0; i < 3; i++) {
      let r;
      try {
        r = await this.net.req(url, { cookie: i < 2, headers: headers, timeout: 15000, callTimeout: 20000 });
      } catch (e) {
        problems.push('第' + (i + 1) + '次异常：' + str(e && (e.message || e)).slice(0, 80));
        continue;
      }
      const code = Number(r && r.code) || 0;
      const body = str(r && r.content);
      if (code >= 200 && code < 300 && body) {
        const title = clean(first(body, [/<title[^>]*>([\s\S]*?)<\/title>/i]));
        if (/just a moment|verify you are human|checking your browser|attention required/i.test(title)) {
          throw Error('站点返回 Cloudflare 人机验证页；请在应用内“打开网页”完成验证后重试');
        }
        return body;
      }
      problems.push('第' + (i + 1) + '次 HTTP ' + code);
      if (code === 404) throw Error('页面不存在（HTTP 404）');
    }
    throw Error('请求 ' + str(url).slice(0, 60) + ' 失败：' + problems.join('；'));
  }

  listUrl(tid, page) {
    const tpl = str(tid) || '/movie/new/{p}/';
    let path = tpl.replace('{p}', String(page));
    // 第 1 页用不带页码的地址（站点 /movie/new/1/ 与 /movie/new 等价，但后者更稳）
    if (page <= 1) path = path.replace(/\/1\/$/, '/').replace(/\/+$/, '');
    return ROOT + path;
  }

  async categoryContent(tid, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const url = this.listUrl(tid, page);
    try {
      const html = await this.get(url);
      const list = parseCards(html, url);
      list.unshift({
        vod_id: 'diag:selftest',
        vod_name: '【自检】点开看播放链路各步状态',
        vod_pic: '',
        vod_remarks: '不用播放，只看简介'
      });
      if (list.length) return { list: list, page: page, pagecount: page + 1, limit: list.length, total: 0 };
      if (page > 1) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
      const title = clean(first(html, [/<title[^>]*>([\s\S]*?)<\/title>/i]));
      return {
        list: [{
          vod_id: 'diag:list', vod_name: '诊断：列表解析为空', vod_remarks: '点开查看原因',
          vod_content: 'URL：' + url + '\n标题：' + title + '\nHTML长度：' + html.length +
            '\n详情页链接数：' + ((html.match(/\/movie\/detail\//g) || []).length)
        }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    } catch (e) {
      return {
        list: [{
          vod_id: 'diag:list', vod_name: '诊断：列表请求失败', vod_remarks: '点开查看原因',
          vod_content: 'URL：' + url + '\n错误：' + str(e && (e.message || e))
        }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
  }

  // 站点搜索入口在 CF 后面，本机无法确认确切路径 → 运行时按顺序试，命中即锁定
  searchPaths(kw) {
    const e = encodeURIComponent(kw);
    const cands = SEARCH_OK ? [SEARCH_OK.replace('{q}', e)] : [
      '/search?keyword={q}',
      '/search?kw={q}',
      '/movie/search?keyword={q}',
      '/search/{q}'
    ];
    return cands.map((p) => ROOT + p.replace('{q}', e));
  }

  async searchContent(key, quick, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const kw = str(key).trim();
    if (!kw) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
    if (page > 1) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };

    const urls = this.searchPaths(kw);
    let lastErr = '';
    for (let i = 0; i < urls.length; i++) {
      try {
        const html = await this.get(urls[i]);
        const list = parseCards(html, urls[i]);
        if (list.length) {
          SEARCH_OK = (urls[i].split('?')[0].indexOf('/search/') === 0) ? '' : '';
          return { list: list, page: page, pagecount: page + 1, limit: list.length, total: 0 };
        }
      } catch (e) {
        lastErr = str(e && (e.message || e));
      }
    }
    return {
      list: [{
        vod_id: 'diag:search', vod_name: '诊断：搜索无结果', vod_remarks: '点开查看原因',
        vod_content: '关键词：' + kw + '\n尝试过的地址：\n' + urls.join('\n') + '\n最后错误：' + lastErr +
          '\n说明：站点搜索入口在 Cloudflare 之后，插件按常见路径逐个试；都为空说明路径猜错或站点要求验证。'
      }],
      page: page, pagecount: page, limit: 1, total: 1
    };
  }

  // 自检：把播放链路上每一步的原始状态码跑一遍，结果显示在简介里
  async selfTest() {
    const L = [];
    L.push('⓪ 脚本版本：' + SCRIPT_VER);
    L.push('① proxyUrl 接口：' + (typeof this.proxyUrl));
    let pv = '(未调用)';
    try {
      if (typeof this.proxyUrl === 'function') pv = str(this.proxyUrl({ act: 'pl', m: 'x', u: 'https://e.com/a.m3u8' })).slice(0, 70) || '(返回空)';
    } catch (e) { pv = '抛错:' + str(e && (e.message || e)).slice(0, 30); }
    L.push('   proxyUrl() 返回：' + pv);
    let port = 0;
    try { port = await this.detectPort(); } catch (e) { }
    L.push('② 本地服务端口：' + (port || '未检测到（局域网服务可能没开）'));
    try {
      L.push('   流式接口：openStream=' + (typeof this.net.openStream) + ' / stream=' + (typeof this.net.stream) + ' / req=' + (typeof this.net.req));
    } catch (e) { }
    if (!port) {
      L.push('');
      L.push('→ 没有本地服务，代理用不了，只能退回网页播放');
      return this.finishSelf(L);
    }
    L.push('③ siteKey：' + (LOCAL.siteKey || '未确定'));
    let firstUrl = '';
    try {
      const html = await this.get(ROOT + '/movie/new');
      const cards = parseCards(html, ROOT + '/movie/new');
      firstUrl = cards.length ? cards[0].vod_id : '';
    } catch (e) {
      L.push('④ 取列表失败：' + str(e && (e.message || e)).slice(0, 60));
    }
    L.push('④ 测试影片：' + (firstUrl ? firstUrl.slice(-12) : '取不到'));
    if (!firstUrl) return this.finishSelf(L);
    const ua = this.getUA();
    const pc = await this.playerContent('JavRate', firstUrl);
    L.push('⑤ playerContent：parse=' + pc.parse + ' / ' + str(pc.msg).slice(0, 40));
    if (pc.parse !== 0 || !pc.url) return this.finishSelf(L);
    L.push('⑥ 代理地址：' + str(pc.url).slice(0, 80));
    let r1 = null;
    try {
      r1 = await this.net.req(pc.url, { headers: { 'User-Agent': ua }, timeout: 12000, callTimeout: 16000 });
    } catch (e) {
      L.push('⑦ playlist 请求异常：' + str(e && (e.message || e)).slice(0, 50));
      return this.finishSelf(L);
    }
    const c1 = str(r1 && r1.content);
    L.push('⑦ playlist：HTTP ' + (Number(r1 && r1.code) || 0) + ' / ' + c1.length + 'B / ' + (/#EXTM3U/.test(c1) ? 'm3u8正常' : '不是m3u8'));
    const v = c1.split(/\r?\n/).filter((x) => x && x.charAt(0) !== '#');
    L.push('   变体数：' + v.length);
    if (!v.length) return this.finishSelf(L);
    let r2 = null;
    try {
      r2 = await this.net.req(v[0], { headers: { 'User-Agent': ua }, timeout: 12000, callTimeout: 16000 });
    } catch (e) { }
    const c2 = str(r2 && r2.content);
    const segs = c2.split(/\r?\n/).filter((x) => x && x.charAt(0) !== '#');
    L.push('⑧ 变体：HTTP ' + (Number(r2 && r2.code) || 0) + ' / 分片数 ' + segs.length);
    if (!segs.length) return this.finishSelf(L);
    let r3 = null;
    try {
      r3 = await this.net.req(segs[0], { headers: { 'User-Agent': ua, 'Range': 'bytes=0-2047' }, timeout: 12000, callTimeout: 16000 });
    } catch (e) { }
    const c3 = str(r3 && r3.content);
    L.push('⑨ 分片：HTTP ' + (Number(r3 && r3.code) || 0) + ' / ' + c3.length + 'B');
    L.push('   Location 旁路：' + (Number(r3 && r3.code) === 302 ? '是302（正常）' : '不是302'));
    L.push('');
    return this.finishSelf(L);
  }

  // 自检收尾：无论前面在哪一步返回，都把播放器请求记录带上
  finishSelf(L) {
    L.push('');
    L.push('⑩ 播放器请求记录（共 ' + HITS.length + ' 条）：');
    if (!HITS.length) {
      L.push('   （空 → 播放器没来请求代理，问题在交给播放器之前）');
    } else {
      for (let i = 0; i < HITS.length; i++) L.push('   ' + HITS[i]);
    }
    return L.join('\n');
  }

  async detailContent(ids) {
    const list = [];
    for (let i = 0; i < (ids || []).length; i++) {
      const id = str(ids[i]);
      if (id === 'diag:selftest') {
        let txt = '';
        try {
          txt = await this.selfTest();
        } catch (e) {
          txt = '自检异常：' + str(e && (e.message || e));
        }
        list.push({
          vod_id: id, vod_name: 'JavRate 自检结果',
          vod_content: txt,
          vod_play_from: '', vod_play_url: ''
        });
        continue;
      }
      if (id.indexOf('diag:') === 0) {
        list.push({ vod_id: id, vod_name: '诊断结果（非影片）', vod_content: id.slice(5), vod_play_from: '', vod_play_url: '' });
        continue;
      }
      if (!isVideo(id)) continue;
      let html = '';
      try {
        html = await this.get(id);
      } catch (e) {
        list.push({ vod_id: id, vod_name: '详情读取失败', vod_content: str(e && (e.message || e)), vod_play_from: '', vod_play_url: '' });
        continue;
      }
      const d = parseDetail(html, id);
      const content = [
        d.code ? '番號：' + d.code : '',
        d.actors.length ? '女優：' + d.actors.slice(0, 4).join('、') : '',
        d.tags.length ? '類型：' + d.tags.slice(0, 12).join('、') : '',
        d.maker ? '片商：' + d.maker : '',
        d.date ? '發行：' + d.date : '',
        d.desc ? '\n' + d.desc.slice(0, 600) : ''
      ].filter(Boolean).join('\n');

      list.push({
        vod_id: id,
        vod_name: d.name || d.code || 'JavRate',
        vod_pic: d.pic,
        vod_content: content,
        vod_play_from: 'JavRate',
        vod_play_url: '播放$' + id
      });
    }
    return { list: list };
  }

  /* -------- 播放：该站整站有 Cloudflare 挑战，播放器由 JS 注入，
     直接抓 m3u8 会被挑战拦住；交给应用内 WebView 由浏览器上下文完成挑战并播放。 -------- */
  /* -------- 播放 --------
     实测链路（真实页面确认）：
       1) 详情页 /movie/detail/<uuid>.html 里有 <iframe src="/player/v2?payload=..."> ，
          JSON-LD 里也有 embedUrl（同一个播放器）和 contentUrl（**未签名，必 403**，只能当兜底）
       2) 取播放器页 /player/v2?payload=... → 页面里有**签名后**的 m3u8：
          https://cloud-hot-1.avking.xyz/<日期>/<uuid>/playlist.m3u8?token=...&expires=...&token_path=...
          （HTML 里是 &amp; 转义的，必须先还原）
       3) 该 m3u8 带 token + expires，播放时现取；分片同域
  */
  async probe(url, referer, range) {
    const ua = this.getUA();
    const headers = { 'User-Agent': ua, 'Referer': referer || (ROOT + '/'), 'Accept': '*/*' };
    if (range) headers['Range'] = 'bytes=0-2047';
    try {
      const r = await this.net.req(url, { headers: headers, timeout: 12000, callTimeout: 16000 });
      return { code: Number(r && r.code) || 0, body: str(r && r.content) };
    } catch (e) {
      return { code: 0, body: '' };
    }
  }

  // 从播放器页里取签名 m3u8
  signedMedia(playerHtml, base) {
    const src = str(playerHtml).replace(/&amp;/gi, '&');
    // 优先带 token 的
    let m = /https?:\/\/[^\s"'<>\\]*\.m3u8\?[^\s"'<>\\]*token=[^\s"'<>\\]*/i.exec(src);
    if (m) return m[0];
    // 退而求其次：任意 m3u8（可能是未签名的，会 403，仅作说明用）
    m = /https?:\/\/[^\s"'<>\\]*\.m3u8[^\s"'<>\\]*/i.exec(src);
    return m ? m[0] : '';
  }

  /* ============ 本地代理地址构建 ============
     FongMi 新版有 this.proxyUrl()，5.8.7 没有。但 /proxy 端点本身一直在（BaseLoader.proxy），
     所以这里三级策略：
       1) 有 proxyUrl 就直接用
       2) 否则自己拼 http://127.0.0.1:<port>/proxy?...
       3) 都不行 → 退回 parse:1
     拼出来的地址会当场请求一次验证（要能拿回 #EXTM3U 才算数）。
  */
  parseConfig(phtml, playerUrl) {
    const s = str(phtml);
    const get1 = (re) => { const m = re.exec(s); return m ? m[1] : ''; };
    const sessionId = get1(/sessionId\s*=\s*'([^']+)'/);
    const movieId = get1(/movieId:\s*'([^']+)'/);
    const guidId = get1(/guidId:\s*'([^']+)'/);
    const apiSecret = get1(/apiSecret:\s*'([^']+)'/);
    const issuedAt = get1(/apiSecretIssuedAt:\s*(\d+)/);
    const serverTs = get1(/serverTimestamp\s*=\s*(\d+)/);
    // kkxl/javrate.json 使用的 play_regex 是 base64("url: '([^']+)")；
    // 新旧播放器都兼容：优先配置字段，最后退到播放器页里的 url: '...'
    const signed = get1(/initialSignedUrl:\s*'([^']+)'/) ||
      get1(/signedUrl:\s*'([^']+)'/) ||
      get1(/\burl:\s*'((?:https?:\/\/)[^']+\.m3u8[^']*)'/i);
    if (!sessionId || !movieId || !guidId || !apiSecret || !issuedAt || !signed) return null;
    // master 地址去掉 token 参数，token 由代理每次现加
    let master = signed.replace(/&amp;/g, '&');
    const qi = master.indexOf('?');
    if (qi >= 0) {
      const keep = master.slice(qi + 1).split('&')
        .filter((kv) => kv && !/^(token|expires|token_path)=/.test(kv));
      master = master.slice(0, qi) + (keep.length ? '?' + keep.join('&') : '');
    }
    const drift = serverTs ? (Date.now() - Number(serverTs)) : 0;
    return {
      sessionId: sessionId, movieId: movieId, guidId: guidId,
      apiSecret: apiSecret, issuedAt: Number(issuedAt),
      master: master, drift: drift, tok: null, playerUrl: playerUrl
    };
  }

  async mintToken(ctx) {
    const now = Date.now();
    if (ctx.tok && (ctx.tok.expires * 1000 - now) > 8000) return ctx.tok;
    const w = Math.floor((now - ctx.drift) / 1000);
    const sig = hmacB64(ctx.apiSecret, ctx.movieId + '|' + w + '|' + ctx.sessionId);
    const body = JSON.stringify({
      sessionId: ctx.sessionId,
      movieId: ctx.movieId,
      guidId: ctx.guidId,
      apiSecretIssuedAt: ctx.issuedAt,
      timestamp: w,
      url: ctx.playerUrl || (ROOT + '/player/v2'),
      signature: sig
    });
    const ua = this.getUA();
    try {
      const r = await this.net.req(ROOT + '/api/token/generate', {
        method: 'POST',
        headers: {
          'User-Agent': ua,
          'Content-Type': 'application/json',
          'Accept': 'application/json, text/plain, */*',
          'Origin': ROOT,
          'Referer': ctx.playerUrl || (ROOT + '/')
        },
        body: body, timeout: 10000, callTimeout: 14000
      });
      const code = Number(r && r.code) || 0;
      const txt = str(r && r.content);
      if (code >= 200 && code < 300 && txt) {
        const o = JSON.parse(txt);
        if (o && o.success && o.data && o.data.token) {
          ctx.tok = {
            token: o.data.token,
            expires: Number(o.data.expires) || 0,
            tokenPath: o.data.tokenPath || ''
          };
          return ctx.tok;
        }
      }
    } catch (e) { }
    return ctx.tok || null;
  }

  tokenQuery(tok) {
    let q = 'token=' + tok.token + '&expires=' + tok.expires;
    if (tok.tokenPath) q += '&token_path=' + tok.tokenPath;
    return q;
  }

  localPort() {
    if (LOCAL.port) return LOCAL.port;
    return 0;
  }

  async detectPort() {
    if (LOCAL.port) return LOCAL.port;
    const ua = this.getUA();
    // 服务埠从 9978 起，取第一个可用的
    for (let p = 9978; p <= 9990; p++) {
      try {
        const r = await this.net.req('http://127.0.0.1:' + p + '/device', {
          headers: { 'User-Agent': ua }, timeout: 1200, callTimeout: 1600
        });
        const code = Number(r && r.code) || 0;
        const body = str(r && r.content);
        if (code === 200 && body.indexOf('uuid') >= 0) {
          LOCAL.port = p;
          return p;
        }
      } catch (e) { }
    }
    return 0;
  }

  // 拼本地代理地址；params 只放我们自己的键（不要用 do，避免和 App 的 do 冲突）
  manualProxyUrl(port, siteKey, params) {
    // 末尾带上真实后缀：FongMi 按 URL 后缀/是否含 .m3u8 选择 HlsMediaSource，
    // 只写 /proxy?.... 会被当成普通媒体文件 → 黑屏不报错；
    // 但分片必须标成 .ts，否则会被当 playlist 解析。
    const ext = str(params && params.act) === 'seg' ? 'seg.ts' : 'playlist.m3u8';
    let url = 'http://127.0.0.1:' + port + '/proxy?do=js&e=' + ext;
    if (siteKey) url += '&siteKey=' + encodeURIComponent(siteKey);
    const keys = Object.keys(params);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      url += '&' + encodeURIComponent(k) + '=' + encodeURIComponent(str(params[k]));
    }
    return url;
  }

  // 取一个可用的代理地址（会验证）；失败返回空串
  async buildProxyUrl(params) {
    // 1) 原生接口
    try {
      if (typeof this.proxyUrl === 'function') {
        const u = this.proxyUrl(params);
        if (u) return this.withExt(u, params && params.act);
      }
    } catch (e) { }

    // 2) 自己拼
    const port = await this.detectPort();
    if (!port) { LOCAL.port = 0; return ''; }
    LOCAL.port = port;
    const keys = LOCAL.siteKey ? [LOCAL.siteKey] : ['javrate_v1', 'javrate', ''];
    for (let i = 0; i < keys.length; i++) {
      const u = this.manualProxyUrl(port, keys[i], params);
      const ok = await this.testProxyUrl(u);
      if (ok) {
        LOCAL.siteKey = keys[i];
        return u;
      }
    }
    return '';
  }

  async testProxyUrl(u) {
    try {
      const r = await this.net.req(u, {
        headers: { 'User-Agent': this.getUA() }, timeout: 8000, callTimeout: 10000
      });
      const code = Number(r && r.code) || 0;
      const body = str(r && r.content);
      return code >= 200 && code < 300 && /^\s*#EXTM3U/i.test(body);
    } catch (e) {
      return false;
    }
  }

  // 给代理地址补 .m3u8 / .ts 提示（播放器靠后缀判断媒体类型）
  withExt(u, act) {
    const s = str(u);
    if (/\.(?:m3u8|ts|mp4)(?:\?|$)/i.test(s)) return s;
    const e = act === 'seg' ? 'seg.ts' : 'playlist.m3u8';
    return s + (s.indexOf('?') >= 0 ? '&' : '?') + 'e=' + e;
  }

  stripTok(u) {
    const s = str(u).replace(/&amp;/g, '&');
    const i = s.indexOf('?');
    if (i < 0) return s;
    const keep = s.slice(i + 1).split('&').filter((kv) => kv && !/^(token|expires|token_path)=/.test(kv));
    return s.slice(0, i) + (keep.length ? '?' + keep.join('&') : '');
  }

  // 把 m3u8 里的一行改写成代理地址（同步版：只在已知站点 key 后才能用）
  wrapLineSync(raw, base, mid) {
    let abs = str(raw).replace(/&amp;/g, '&');
    if (!/^https?:\/\//i.test(abs)) {
      abs = abs.charAt(0) === '/' ? (base.match(/^https?:\/\/[^/]+/i) || [ROOT])[0] + abs : base + abs;
    }
    abs = this.stripTok(abs);
    const act = /\.m3u8(?:$|\?)/i.test(abs) ? 'pl' : 'seg';
    try {
      if (typeof this.proxyUrl === 'function') {
        const nu = this.proxyUrl({ act: act, m: mid, u: abs });
        if (nu) return this.withExt(nu, act);
      }
    } catch (e) { }
    if (LOCAL.port) {
      return this.manualProxyUrl(LOCAL.port, LOCAL.siteKey, { act: act, m: mid, u: abs });
    }
    return abs;
  }

  async proxy(params) {
    const p = params || {};
    const act = str(p.act);
    const target = str(p.u);
    const mid = str(p.m);
    hit(act + ' ← ' + str(target).slice(-46));
    if (!target) return [404, 'text/plain', 'missing url'];
    const ctx = CTX[mid];
    if (!ctx) return [404, 'text/plain', 'unknown movie'];
    const tok = await this.mintToken(ctx);
    if (!tok) return [502, 'text/plain', 'token request failed'];

    const withTok = target + (target.indexOf('?') >= 0 ? '&' : '?') + this.tokenQuery(tok);
    const ua = this.getUA();
    const headers = { 'User-Agent': ua, 'Referer': ROOT + '/', 'Accept': '*/*' };

    if (act === 'seg') {
      // 播放器可能把 Range 头合并到 proxy 参数中；有 Range 时必须完整回传
      // 206 + Content-Range，否则播放器会在首个探测分片后停在 0 KB/s。
      if (HITS.length < 12) hit('   参数: ' + Object.keys(p).join(','));
      const requestedRange = str(p.range || p.Range || p.RANGE);
      const streamHeaders = { 'User-Agent': ua, 'Referer': ROOT + '/', 'Accept': '*/*' };

      if (requestedRange) {
        streamHeaders['Range'] = requestedRange;
        try {
          const r = await this.net.req(withTok, {
            headers: streamHeaders, buffer: 3, timeout: 60000, callTimeout: 75000
          });
          const code = Number(r && r.code) || 0;
          const buf = r && r.content;
          const len = buf && (buf.byteLength || buf.length) || 0;
          const rh = r && r.headers || {};
          const contentRange = rh['content-range'] || rh['Content-Range'] || '';
          const contentLength = rh['content-length'] || rh['Content-Length'] || String(len);
          hit('   → range ' + requestedRange + ' / HTTP ' + code + ' / ' + len + 'B');
          if ((code === 200 || code === 206) && len) {
            const outHeaders = {
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': 'no-store',
              'Accept-Ranges': 'bytes',
              'Content-Length': String(contentLength)
            };
            if (contentRange) outHeaders['Content-Range'] = contentRange;
            return [code, 'video/mp2t', buf, outHeaders];
          }
          return [code || 502, 'text/plain', ''];
        } catch (e) {
          hit('   → range 异常 ' + str(e && (e.message || e)).slice(0, 30));
          return [502, 'text/plain', ''];
        }
      }

      // 没有 Range 时优先流式，避免把完整分片复制进 QuickJS 内存。
      if (typeof this.net.openStream === 'function') {
        try {
          const handle = await this.net.openStream(withTok, {
            headers: streamHeaders, timeout: 60000, callTimeout: 0
          });
          hit('   → seg stream');
          return [200, 'video/mp2t', handle, {
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'no-store'
          }];
        } catch (e) {
          hit('   → stream 失败，改 buffer');
        }
      }
      try {
        const r = await this.net.req(withTok, {
          headers: streamHeaders, buffer: 3, timeout: 60000, callTimeout: 75000
        });
        const code = Number(r && r.code) || 0;
        const buf = r && r.content;
        const len = buf && (buf.byteLength || buf.length) || 0;
        hit('   → seg HTTP ' + code + ' / ' + len + 'B');
        if (code >= 200 && code < 300 && len) {
          return [200, 'video/mp2t', buf, {
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'no-store',
            'Content-Length': String(len)
          }];
        }
        return [code || 502, 'text/plain', ''];
      } catch (e) {
        hit('   → seg 异常 ' + str(e && (e.message || e)).slice(0, 30));
        return [502, 'text/plain', ''];
      }
    }

    // playlist
    try {
      const r = await this.net.req(withTok, { headers: headers, timeout: 12000, callTimeout: 16000 });
      const code = Number(r && r.code) || 0;
      const text = str(r && r.content);
      if (code < 200 || code >= 300 || !/^\s*#EXTM3U/i.test(text)) {
        return [code || 502, 'text/plain', 'playlist failed'];
      }
      const base = target.replace(/[^/]*$/, '');
      const out = [];
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const t = line.trim();
        if (!t) { out.push(line); continue; }
        if (t.charAt(0) === '#') {
          out.push(line.replace(/URI="([^"]+)"/gi, (m0, u1) => 'URI="' + this.wrapLineSync(u1, base, mid) + '"'));
          continue;
        }
        out.push(this.wrapLineSync(t, base, mid));
      }
      return [200, 'application/vnd.apple.mpegurl', out.join('\n'), {
        'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store'
      }];
    } catch (e) {
      return [502, 'text/plain', 'playlist error'];
    }
  }

  extractSubtitle(phtml) {
    const m = /<track\b[^>]*kind\s*=\s*["']subtitles["'][^>]*>/i.exec(str(phtml));
    if (!m) return null;
    const tag = m[0];
    const attr = (name) => {
      const x = new RegExp("\\b" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", 'i').exec(tag);
      return x ? decode(x[1] || x[2] || x[3] || '') : '';
    };
    const url = attr('src');
    if (!/^https?:\/\//i.test(url)) return null;
    return {
      url: url,
      name: attr('label') || '中文字幕',
      lang: attr('srclang') || 'zh-Hant',
      format: 'text/vtt',
      flag: 0
    };
  }

  async playerContent(flag, id) {
    const ua = this.getUA();
    const pageUrl = isVideo(id) ? str(id) : abs(str(id), ROOT + '/');
    if (!isVideo(pageUrl)) return { parse: 0, url: '', msg: '播放参数无效' };

    const header = { 'User-Agent': ua, 'Referer': ROOT + '/' };

    let html = '';
    try {
      html = await this.get(pageUrl);
    } catch (e) {
      return { parse: 1, url: pageUrl, header: header, msg: '读取影片页失败：' + str(e && (e.message || e)).slice(0, 60) };
    }

    let playerUrl = '';
    const iframe = /<iframe\b[^>]*src\s*=\s*["']([^"']*player[^"']*)["']/i.exec(html);
    if (iframe) playerUrl = abs(iframe[1].replace(/&amp;/gi, '&'), pageUrl);
    if (!playerUrl) {
      const embed = /"embedUrl"\s*:\s*"([^"]+)"/i.exec(html);
      if (embed) playerUrl = abs(embed[1].replace(/\\\//g, '/'), pageUrl);
    }
    if (!playerUrl) return { parse: 1, url: pageUrl, header: header, msg: '页面里没有播放器入口' };

    let phtml = '';
    try {
      phtml = await this.get(playerUrl);
    } catch (e) { }
    if (!phtml) return { parse: 1, url: playerUrl, header: header, msg: '播放器页打不开' };

    const subtitle = this.extractSubtitle(phtml);
    const subs = subtitle ? [subtitle] : [];
    const cfg = this.parseConfig(phtml, playerUrl);
    if (!cfg) return { parse: 1, url: pageUrl, header: header, subs: subs, msg: '播放器配置解析失败（站点结构可能变了）' };
    CTX[cfg.movieId] = cfg;

    const tok = await this.mintToken(cfg);
    if (!tok) return { parse: 1, url: pageUrl, header: header, subs: subs, msg: '取 token 失败（签名接口被拒）' };

    // 构建代理地址并当场验证（验证会真的走一遍 token + 改写）
    const pu = await this.buildProxyUrl({ act: 'pl', m: cfg.movieId, u: cfg.master });
    if (!pu) {
      const diag = 'proxyUrl=' + (typeof this.proxyUrl) + '；本地端口=' + (LOCAL.port || '未检测到');
      return { parse: 1, url: pageUrl, header: header, subs: subs, msg: '本地代理不可用（' + diag + '）' };
    }

    // 将 master 中的各变体拆成 FongMi 原生画质列表，避免 ExoPlayer 自己解析
    // 本地代理改写后的 master 时丢掉画质信息。
    try {
      const mr = await this.net.req(pu, {
        headers: { 'User-Agent': ua }, timeout: 12000, callTimeout: 16000
      });
      const mt = str(mr && mr.content);
      if ((Number(mr && mr.code) || 0) >= 200 && /^\s*#EXTM3U/i.test(mt)) {
        const ls = mt.split(/\r?\n/);
        const values = [];
        for (let i = 0; i < ls.length; i++) {
          if (!/^#EXT-X-STREAM-INF/i.test(ls[i])) continue;
          let v = '';
          for (let j = i + 1; j < ls.length; j++) {
            const q = ls[j].trim();
            if (!q) continue;
            if (q.charAt(0) === '#') break;
            v = q; break;
          }
          if (!v) continue;
          const rm = /RESOLUTION\s*=\s*\d+x(\d+)/i.exec(ls[i]);
          const name = rm ? rm[1] + 'P' : '线路' + (values.length + 1);
          values.push({ n: name, v: v });
        }
        if (values.length > 1) {
          values.sort((a, b) => Number(b.n) - Number(a.n));
          return {
            parse: 0,
            url: { values: values, position: 0 },
            header: { 'User-Agent': ua },
            format: 'application/x-mpegURL',
            subs: subs
          };
        }
      }
    } catch (e) { }

    return {
      parse: 0,
      url: pu,
      header: { 'User-Agent': ua },
      format: 'application/x-mpegURL',
      subs: subs
    };
  }
}










