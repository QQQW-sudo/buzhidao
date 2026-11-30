// FongMi / CatVod QuickJS — 肉視頻 网络容错修复 V2
// 2026-11-19：限时重试、官方备用入口、官方清单/分片代理；未关闭证书校验。
// 下方2026-11-18的站点结构记录为原脚本内容，不代表本次对所有历史媒体的验证。
// 适配: FongMi 影视 5.8.7 (Android) + QuickJS
//
// 2026-11-18 实测结论（全部来自真实请求，浏览器 + HTTP/2）：
//  0) **站点只对 HTTP/2 客户端返回正文**：HTTP/1.1（curl 默认）拿到 `200` + 空 body。
//     OkHttp 默认协商 h2，所以 App 侧正常；本地用 curl 测试会误判成"站点坏了"。
//  1) 技术栈 TanStack Start（SSR + React），页面里 `__TSR_ROUTER__` / `matches` 是水合数据。
//  2) 列表：`/v?page=N`（26 条/页，尾页 1495）；分类：`/t/<urlencode 中文标签>?page=N`；
//     剧集库：`/series`；搜索：`/search?q=<kw>&page=N`。
//     卡片：`<a href="/v/<id>" class="group block min-w-0">` + `<img src alt>` + `<h3>标题</h3>`。
//  3) 详情 `/v/<id>`：
//     - 标题 `<h1>`、封面 `og:image`、简介 `meta[name=description]`、标签 `meta[name=keywords]`
//     - **播放地址藏在 SSR 的 `ev:{d,k}` 里**：`JSON.parse(atob(d) 每字符减 k)` → `{videoUrl,thumbVTTUrl}`，
//       videoUrl 形如 `/api/hls/<id>`。4 个样本全部一致。
//     - 剧集在 SSR 的 `episodes:[{id,name,episode,...}]` 里，可整季列出。
//  4) 取流：`/api/hls/<id>` → **302** → `https://<轮换 CDN>/hls/<id>/<id>-720/index.png?v=6&exp=..&auth=..`
//     这个 `index.png` **不是图片**，是 PNG 容器，里面自定义块 `roUd`（=0x726F5564）：
//       · 首字节 flag&1 → 其后是 **zlib 压缩的 m3u8**（样本 2290B → 46288B 文本）
//       · flag 不含 1 → 其后是**裸 payload**
//     m3u8 里每行分片是**绝对地址**：`https://v2.lzcdn..?/hls/.../C-000.png?v=6&exp=..&auth=..`
//  5) 分片也是同一个套路：`C-000.png` 是 PNG 容器，`roUd` flag=0，其后就是**裸 MPEG-TS**（首字节 0x47）。
//     换 `.ts` / `.m4s` / `.mp4` 都不行（.ts 仍回 PNG，其它 400），所以**必须本地代理解包**。
//  6) 因此本脚本走 javrate 同款 `/proxy` 通道：
//       playerContent → `act=pl`（取 PNG→解 zlib→改写每行为 act=seg）
//       proxy(act=seg) → 取分片 PNG→取 roUd→裸 TS 直接回给播放器
//     QuickJS 没有 zlib/DecompressionStream，所以脚本内自带一份**纯 JS inflate**（已与 node zlib 逐字节比对）。
import { Spider } from 'catvod';

const ROOT = 'https://rou.video';
// 官方地址发布页 https://rou.pub/dizhi 列出的备用入口。
const FALLBACK_ROOT = 'https://rouvb2.xyz';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14, Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';
const LOCAL = { port: 0, siteKey: '', base: '', origin: ROOT, networkNote: '' };

const CLASSES = [
  { type_id: 'v', type_name: '全部最新' },
  { type_id: 'series', type_name: '劇集庫' },
  { type_id: 'tag:自拍流出', type_name: '自拍流出' },
  { type_id: 'tag:國產AV', type_name: '國產AV' },
  { type_id: 'tag:探花', type_name: '探花' },
  { type_id: 'tag:日本', type_name: '日本' },
  { type_id: 'tag:麻豆傳媒', type_name: '麻豆傳媒' },
  { type_id: 'tag:OnlyFans', type_name: 'OnlyFans' },
  { type_id: 'tools', type_name: '診斷' }
];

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
  return decode(str(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function attr(tag, name) {
  const re = new RegExp('\\b' + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", 'i');
  const m = str(tag).match(re);
  return m ? decode(m[1] || m[2] || m[3] || '') : '';
}

function abs(url, base) {
  const u = str(url).trim().replace(/&amp;/g, '&');
  if (!u) return '';
  try { const p = new URL(u, base || ROOT + '/'); return /^https?:$/.test(p.protocol) ? p.href : ''; }
  catch (e) { return ''; }
}
function responseHeader(headers, name) {
  for (const key of Object.keys(headers || {})) {
    if (key.toLowerCase() === name.toLowerCase()) return Array.isArray(headers[key]) ? str(headers[key][0]) : str(headers[key]);
  }
  return '';
}

function posPage(p) { const n = Number(p); return n > 0 && n < 100000 ? Math.floor(n) : 1; }

/* ---------- QuickJS 没有 atob，自己实现 ---------- */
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

/* ---------- 字节工具 ---------- */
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

function u8ToText(u8) {
  // 分块解码，避免一次性 apply 超长数组
  let s = '';
  const step = 8192;
  for (let i = 0; i < u8.length; i += step) {
    const part = u8.subarray(i, Math.min(i + step, u8.length));
    s += String.fromCharCode.apply(null, part);
  }
  return decodeURIComponent(escape(s));
}

// FongMi 的 proxy 返回二进制必须给 ArrayBuffer（给 Uint8Array 会被当对象/字符串，
// 播放器会报 "Container Malformed"——实机踩过）。这里复制成独立 ArrayBuffer。
function toArrayBuffer(u8) {
  const len = u8.length;
  const ab = new ArrayBuffer(len);
  const dst = new Uint8Array(ab);
  for (let i = 0; i < len; i++) dst[i] = u8[i];
  return ab;
}

/* ---------- PNG 容器：取自定义块 roUd ---------- */
function pngPayload(u8) {
  if (u8.length < 16) return null;
  if (!(u8[0] === 137 && u8[1] === 80 && u8[2] === 78 && u8[3] === 71)) return null; // 89 'P' 'N' 'G'
  let off = 8;
  while (off + 8 <= u8.length) {
    const len = (u8[off] << 24) | (u8[off + 1] << 16) | (u8[off + 2] << 8) | u8[off + 3];
    const t0 = u8[off + 4], t1 = u8[off + 5], t2 = u8[off + 6], t3 = u8[off + 7];
    const isRoUd = (t0 === 114 && t1 === 111 && t2 === 85 && t3 === 100); // 'roUd'
    const start = off + 8;
    if (len < 0 || start + len > u8.length) break;
    if (isRoUd) return { flag: u8[start], body: u8.subarray(start + 1, start + len) };
    off = start + len + 4;
  }
  return null;
}

/* ---------- 纯 JS zlib 解压（只用 deflate 三种块） ---------- */
function inflateZlib(u8) {
  let pos = 2; // 跳过 zlib 头（78 9c 等）
  if ((u8[0] & 0x0f) !== 8) throw new Error('不是 zlib 流');
  if (u8[1] & 0x20) pos += 4;

  let bitbuf = 0, bitcnt = 0;
  const out = [];

  function bits(n) {
    while (bitcnt < n) {
      if (pos >= u8.length) throw new Error('数据提前结束');
      bitbuf |= u8[pos++] << bitcnt;
      bitcnt += 8;
    }
    const v = bitbuf & ((1 << n) - 1);
    bitbuf >>>= n; bitcnt -= n;
    return v;
  }

  function build(lengths) {
    let maxLen = 0;
    for (let i = 0; i < lengths.length; i++) if (lengths[i] > maxLen) maxLen = lengths[i];
    const cnt = [];
    for (let i = 0; i <= maxLen; i++) cnt.push(0);
    for (let i = 0; i < lengths.length; i++) if (lengths[i]) cnt[lengths[i]]++;
    const next = [];
    let code = 0;
    for (let len = 0; len <= maxLen; len++) next.push(0);
    for (let len = 1; len <= maxLen; len++) {
      code = (code + (cnt[len - 1] || 0)) << 1;
      next[len] = code;
    }
    const tables = [];
    for (let len = 0; len <= maxLen; len++) tables.push({});
    for (let sym = 0; sym < lengths.length; sym++) {
      const len = lengths[sym];
      if (!len) continue;
      tables[len][next[len]++] = sym;
    }
    return { tables, maxLen };
  }

  function decodeSym(h) {
    let code = 0;
    for (let len = 1; len <= h.maxLen; len++) {
      code = (code << 1) | bits(1);
      const t = h.tables[len];
      if (t) { const sym = t[code]; if (sym !== undefined) return sym; }
    }
    throw new Error('Huffman 解码失败');
  }

  const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

  const fixLitLen = [];
  for (let i = 0; i < 288; i++) fixLitLen.push(i < 144 ? 8 : (i < 256 ? 9 : (i < 280 ? 7 : 8)));
  const fixedLit = build(fixLitLen);
  const fixDistLen = [];
  for (let i = 0; i < 30; i++) fixDistLen.push(5);
  const fixedDist = build(fixDistLen);

  function copyBack(dist, len) {
    const start = out.length - dist;
    if (start < 0) throw new Error('距离越界');
    for (let i = 0; i < len; i++) out.push(out[start + i]);
  }

  let last = 0;
  while (!last) {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitbuf = 0; bitcnt = 0;
      const len = u8[pos] | (u8[pos + 1] << 8);
      pos += 4;
      for (let i = 0; i < len; i++) out.push(u8[pos++]);
      continue;
    }
    let lit, dist;
    if (type === 1) { lit = fixedLit; dist = fixedDist; }
    else if (type === 2) {
      const hlit = bits(5) + 257;
      const hdist = bits(5) + 1;
      const hclen = bits(4) + 4;
      const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
      const clen = [];
      for (let i = 0; i < 19; i++) clen.push(0);
      for (let i = 0; i < hclen; i++) clen[order[i]] = bits(3);
      const clHuff = build(clen);
      const lengths = [];
      while (lengths.length < hlit + hdist) {
        const sym = decodeSym(clHuff);
        if (sym < 16) lengths.push(sym);
        else if (sym === 16) {
          const prev = lengths.length ? lengths[lengths.length - 1] : 0;
          const rep = 3 + bits(2);
          for (let i = 0; i < rep; i++) lengths.push(prev);
        } else if (sym === 17) {
          const rep = 3 + bits(3);
          for (let i = 0; i < rep; i++) lengths.push(0);
        } else {
          const rep = 11 + bits(7);
          for (let i = 0; i < rep; i++) lengths.push(0);
        }
      }
      lit = build(lengths.slice(0, hlit));
      dist = build(lengths.slice(hlit, hlit + hdist));
    } else throw new Error('无效块类型');

    for (;;) {
      const sym = decodeSym(lit);
      if (sym < 256) { out.push(sym); continue; }
      if (sym === 256) break;
      const li = sym - 257;
      if (li >= LBASE.length) throw new Error('长度码越界');
      const len = LBASE[li] + bits(LEXT[li]);
      const ds = decodeSym(dist);
      if (ds >= DBASE.length) throw new Error('距离码越界');
      copyBack(DBASE[ds] + bits(DEXT[ds]), len);
    }
  }
  return Uint8Array.from(out);
}

export default class RouVideo extends Spider {
  getUA() {
    try { const ua = this.net.getUserAgent(); if (ua) return ua; } catch (e) { }
    return DEFAULT_UA;
  }

  async req(url, opt) {
    const o = opt || {};
    const original = abs(url, ROOT + '/');
    if (!original) return { ok: false, error: '无效请求地址' };
    const parsed = new URL(original);
    const official = parsed.origin === ROOT || parsed.origin === FALLBACK_ROOT;
    const root = parsed.origin === ROOT && !o.fixedRoot ? LOCAL.origin : parsed.origin;
    const primary = official ? root + parsed.pathname + parsed.search : original;
    const candidates = o.fixedRoot ? [original] : [primary, primary];
    if (official && !o.fixedRoot) {
      const backup = (root === ROOT ? FALLBACK_ROOT : ROOT) + parsed.pathname + parsed.search;
      if (o.buffer) candidates[1] = backup; // 媒体请求尽早切换，避免重试耗尽总时限。
      else candidates.push(backup);
    }
    const budget = Math.min(Number(o.callTimeout) || (o.buffer ? 20000 : 24000), 25000);
    const deadline = Date.now() + budget;
    const failures = [];
    let lastCode = 0;
    for (let attempt = 0; attempt < candidates.length; attempt++) {
      let target = candidates[attempt];
      const attemptDeadline = Math.min(deadline, Date.now() + (o.buffer ? 13000 : 7500));
      const visited = {};
      let retryable = true;
      try {
        for (let hop = 0; hop < 6; hop++) {
          const left = attemptDeadline - Date.now();
          if (left <= 0) throw Error('请求超时');
          if (visited[target]) throw Error('重定向循环');
          visited[target] = true;
          const headers = { 'User-Agent': this.getUA(), 'Accept': o.buffer ? '*/*' : (o.json ? 'application/json, text/plain, */*' : ACCEPT_HTML), 'Accept-Language': 'zh-CN,zh;q=0.9', 'Referer': o.referer || ROOT + '/' };
          const options = { headers: headers, redirect: 0, timeout: Math.min(Number(o.timeout) || 12000, left), callTimeout: left };
          if (o.buffer) options.buffer = 3;
          const r = await this.net.req(target, options);
          if (!r || r.error) throw Error(str(r && r.error || '无响应').slice(0, 120));
          const code = Number(r.code) || 0;
          lastCode = code;
          if ([301, 302, 303, 307, 308].indexOf(code) >= 0) {
            const next = abs(responseHeader(r.headers, 'location'), target);
            if (!next) throw Error('重定向地址无效');
            target = next;
            continue;
          }
          const body = o.buffer ? toU8(r.content) : str(r.content);
          if (code >= 200 && code < 300 && body.length) {
            if (official) LOCAL.origin = new URL(candidates[attempt]).origin;
            LOCAL.networkNote = (official && LOCAL.origin === FALLBACK_ROOT ? '官方备用入口' : '主入口/媒体') + '；本次尝试 ' + (attempt + 1);
            return { ok: true, code: code, body: body, headers: r.headers || {}, url: target };
          }
          retryable = code === 0 || code === 408 || code >= 500 || (code >= 200 && code < 300 && !body.length);
          throw Error('HTTP ' + code + (body.length ? '' : ' 空内容'));
        }
      } catch (e) {
        failures.push(str(e && (e.message || e)).slice(0, 100));
      }
      if (!retryable || Date.now() >= deadline) break;
    }
    return { ok: false, code: lastCode, error: failures.length ? failures.join('；').slice(0, 280) : '请求超时或重定向过多' };
  }

  /* ---------------- 代理通道（同 javrate：/proxy?do=js） ---------------- */
  async detectPort() {
    if (LOCAL.port) return LOCAL.port;
    const ua = this.getUA();
    for (let p = 9978; p <= 9990; p++) {
      try {
        const r = await this.net.req('http://127.0.0.1:' + p + '/device', { headers: { 'User-Agent': ua }, timeout: 1200, callTimeout: 1600 });
        const code = Number(r && r.code) || 0;
        if (code === 200 && str(r && r.content).indexOf('uuid') >= 0) { LOCAL.port = p; return p; }
      } catch (e) { }
    }
    return 0;
  }

  withExt(u, act) {
    const s = str(u);
    if (/\.(?:m3u8|ts|mp4)(?:\?|$)/i.test(s)) return s;
    return s + (s.indexOf('?') >= 0 ? '&' : '?') + 'e=' + (act === 'seg' ? 'seg.ts' : 'playlist.m3u8');
  }

  manualProxyUrl(port, siteKey, params) {
    const ext = str(params && params.act) === 'seg' ? 'seg.ts' : 'playlist.m3u8';
    let url = 'http://127.0.0.1:' + port + '/proxy?do=js&e=' + ext;
    if (siteKey) url += '&siteKey=' + encodeURIComponent(siteKey);
    const keys = Object.keys(params || {});
    for (let i = 0; i < keys.length; i++) {
      url += '&' + encodeURIComponent(keys[i]) + '=' + encodeURIComponent(str(params[keys[i]]));
    }
    return url;
  }

  // 从代理地址里抽出 base（scheme://host:port/proxy），后续分片改写统一用它，
  // 这样即使 playlist 走的是宿主原生 proxyUrl()、LOCAL.port 仍为 0 也不会拼出 :0。
  rememberBase(u) {
    const m = /^(https?:\/\/[^/]+\/proxy)/i.exec(str(u));
    if (m) LOCAL.base = m[1];
  }

  // 每一个分片都由官方入口注入当前源标识，不能手工漏掉siteKey。
  segProxyUrl(segUrl) {
    return this.proxyUrl({ act: 'seg', u: str(segUrl), e: 'seg.ts' });
  }

  async buildProxyUrl(params) {
    try {
      const p = Object.assign({}, params, { e: str(params && params.act) === 'seg' ? 'seg.ts' : 'playlist.m3u8' });
      const url = this.proxyUrl(p);
      const parsed = new URL(url);
      LOCAL.port = Number(parsed.port) || 0;
      LOCAL.siteKey = parsed.searchParams.get('siteKey') || str(this.siteKey);
      this.rememberBase(url);
      return url;
    } catch (e) { return ''; }
  }

  /* ---------------- 列表 ---------------- */
  homeContent() { return { class: CLASSES }; }

  async homeVideoContent() {
    const r = await this.categoryContent('v', '1');
    return { list: (r && r.list) || [] };
  }

  listUrl(tid, page) {
    const t = str(tid);
    const p = posPage(page);
    if (t === 'series') return ROOT + '/series?page=' + p;
    if (t.indexOf('tag:') === 0) return ROOT + '/t/' + encodeURIComponent(t.slice(4)) + '?page=' + p;
    return ROOT + '/v?page=' + p;
  }

  parseCards(html) {
    const s = str(html);
    const out = [];
    const seen = {};
    const re = /<a\b[^>]*href\s*=\s*["'](\/(?:v|s)\/[A-Za-z0-9]+)["'][^>]*>/gi;
    const marks = [];
    let m;
    while ((m = re.exec(s)) !== null) marks.push({ href: m[1], at: m.index });
    for (let i = 0; i < marks.length; i++) {
      const href = marks[i].href;
      if (seen[href]) continue;
      const part = s.slice(marks[i].at, i + 1 < marks.length ? marks[i + 1].at : Math.min(s.length, marks[i].at + 3000));
      const img = /<img\b[^>]*>/i.exec(part);
      if (!img) continue;
      const pic = attr(img[0], 'src') || attr(img[0], 'data-src');
      if (!/^https?:\/\//i.test(pic)) continue;
      let title = clean((/<h3[^>]*>([\s\S]*?)<\/h3>/i.exec(part) || [])[1] || '');
      if (!title) title = clean(attr(img[0], 'alt'));
      if (!title) continue;
      // 时长/清晰度角标（720P 等）
      let remark = '';
      const rm = /(\d{3,4})P\b/.exec(part);
      if (rm) remark = rm[1] + 'P';
      const dur = /(\d{1,2}:\d{2}(?::\d{2})?)/.exec(part);
      if (!remark && dur) remark = dur[1];
      seen[href] = 1;
      out.push({
        vod_id: href,
        vod_name: title.slice(0, 190),
        vod_pic: pic,
        vod_remarks: remark
      });
    }
    return out;
  }

  maxPage(html, page) {
    const s = str(html);
    let max = page;
    // 注意：站点的分页链接是 `?order=createdAt&amp;page=1495`，不能只认 `?page=` / `&page=`
    const re = /page=(\d+)/g;
    let m;
    while ((m = re.exec(s)) !== null) {
      const n = Number(m[1]);
      if (n > max) max = n;
    }
    return max;
  }

  async categoryContent(tid, pg) {
    const page = posPage(pg);
    if (str(tid) === 'tools') {
      return {
        list: [{
          vod_id: 'diag:info', vod_name: '肉視頻 診斷', vod_remarks: '點開查看',
          vod_content: '代理埠：' + (LOCAL.port || '未檢測') + '\nsiteKey：' + (LOCAL.siteKey || '未確定') + '\n' +
            '最近分片：' + (this.lastSeg || '（還沒播過）') + '\n' +
            (this.lastError ? '最近錯誤：' + this.lastError + '\n' : '') +
            '\n說明：本站只對 HTTP/2 返回正文；播放需本地代理解 PNG 容器（roUd 塊）。'
        }],
        page: 1, pagecount: 1, limit: 1, total: 1
      };
    }
    const url = this.listUrl(tid, page);
    const r = await this.req(url);
    if (!r.ok) {
      this.lastError = '列表失敗：' + url + '\n' + r.error;
      return { list: [{ vod_id: 'diag:list', vod_name: '診斷：列表失敗', vod_remarks: r.error, vod_content: 'URL：' + url + '\n' + r.error }], page: page, pagecount: page, limit: 1, total: 1 };
    }
    const list = this.parseCards(r.body);
    if (!list.length) {
      this.lastError = '列表為空：' + url + '（HTML ' + str(r.body).length + 'B）';
      return { list: [{ vod_id: 'diag:list', vod_name: '診斷：列表解析為空', vod_remarks: '點開查看', vod_content: this.lastError }], page: page, pagecount: page, limit: 1, total: 1 };
    }
    return { list: list, page: page, pagecount: this.maxPage(r.body, page) || (page + 1), limit: list.length, total: 0 };
  }

  async searchContent(key, quick, pg) {
    const page = posPage(pg);
    const kw = str(key).trim();
    if (!kw) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
    const url = ROOT + '/search?q=' + encodeURIComponent(kw) + '&page=' + page;
    const r = await this.req(url);
    if (!r.ok) {
      this.lastError = '搜索失敗：' + url + '\n' + r.error;
      return { list: [], page: page, pagecount: page, limit: 0, total: 0, msg: r.error };
    }
    const list = this.parseCards(r.body);
    return { list: list, page: page, pagecount: this.maxPage(r.body, page) || page, limit: list.length, total: 0 };
  }

  /* ---------------- 详情 ---------------- */
  // SSR 里 ev={d,k}：JSON.parse(atob(d).每字符 - k) → {videoUrl, thumbVTTUrl}
  parseEv(html) {
    const s = str(html);
    const m = /\{d:"([A-Za-z0-9+/=]{32,})",k:(\d{1,3})\}/.exec(s);
    if (!m) return null;
    const raw = b64decode(m[1]);
    const k = Number(m[2]) || 0;
    let out = '';
    for (let i = 0; i < raw.length; i++) out += String.fromCharCode((raw.charCodeAt(i) - k) & 255);
    try { return JSON.parse(out); } catch (e) { return null; }
  }

  // 剧集：episodes:[{id:"..",name:"..",episode:n,...}]
  parseEpisodes(html) {
    const s = str(html);
    const out = [];
    const seen = {};
    const re = /\{id:"([A-Za-z0-9]{15,})",name:"([^"]{0,160})",episode:(\d+)/g;
    let m;
    while ((m = re.exec(s)) !== null) {
      if (seen[m[1]]) continue;
      seen[m[1]] = 1;
      out.push({ id: m[1], name: clean(m[2]) || ('第' + m[3] + '集'), ep: Number(m[3]) || 0 });
    }
    out.sort((a, b) => a.ep - b.ep);
    return out;
  }

  async detailContent(ids) {
    const out = [];
    const requested = Array.isArray(ids) ? ids : [ids];
    for (let i = 0; i < requested.length; i++) {
      const raw = str(requested[i]);
      if (/^diag:/.test(raw)) {
        out.push({ vod_id: raw, vod_name: '肉視頻 診斷', vod_content: '当前入口：' + LOCAL.origin + '\n网络：' + (LOCAL.networkNote || '尚无成功记录') + '\n最近错误：' + (this.lastError || '无') + '\n最近分片：' + (this.lastSeg || '尚无'), vod_play_from: '', vod_play_url: '' });
        continue;
      }
      // 两种入口：影片 /v/<id>、剧集 /s/<sid>（劇集庫列表给的是后者）
      const mv = /\/v\/([A-Za-z0-9]+)/.exec(raw);
      const sr = /\/s\/([A-Za-z0-9]+)/.exec(raw);
      const isSeries = !mv && !!sr;
      const vid = mv ? mv[1] : (sr ? sr[1] : (/^[A-Za-z0-9]{15,}$/.test(raw) ? raw : ''));
      if (!vid) continue;
      const url = ROOT + (isSeries ? '/s/' : '/v/') + vid;
      const r = await this.req(url);
      if (!r.ok) {
        out.push({ vod_id: (isSeries ? '/s/' : '/v/') + vid, vod_name: '詳情讀取失敗', vod_content: 'URL：' + url + '\n' + r.error, vod_play_from: '', vod_play_url: '' });
        continue;
      }
      const html = r.body;
      const title = clean((/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html) || [])[1] || '') ||
        clean((/<meta[^>]*property\s*=\s*["']og:title["'][^>]*content\s*=\s*["']([^"']+)/i.exec(html) || [])[1] || '');
      const pic = attr((/<meta[^>]*property\s*=\s*["']og:image["'][^>]*>/i.exec(html) || [])[0] || '', 'content');
      const desc = attr((/<meta[^>]*name\s*=\s*["']description["'][^>]*>/i.exec(html) || [])[0] || '', 'content');
      const keys = attr((/<meta[^>]*name\s*=\s*["']keywords["'][^>]*>/i.exec(html) || [])[0] || '', 'content');

      let eps = this.parseEpisodes(html);
      if (!eps.length && isSeries) {
        // 兜底：剧集页若没有 episodes 载荷，就从页面的 /v/<id> 链接里收集
        const seen = {};
        const reV = /href="\/v\/([A-Za-z0-9]{15,})"[^>]*>([\s\S]{0,80}?)<\/a>/g;
        let vm2;
        while ((vm2 = reV.exec(html)) !== null) {
          if (seen[vm2[1]]) continue;
          seen[vm2[1]] = 1;
          eps.push({ id: vm2[1], name: clean(vm2[2]) || ('第' + (eps.length + 1) + '集'), ep: eps.length + 1 });
        }
      }
      const lines = [];
      const urls = [];
      if (eps.length > 1) {
        lines.push('肉視頻（' + eps.length + '集）');
        const one = [];
        for (let k = 0; k < eps.length; k++) one.push(eps[k].name + '$' + eps[k].id);
        urls.push(one.join('#'));
      } else {
        lines.push('肉視頻');
        urls.push((title || vid) + '$' + vid);
      }

      out.push({
        vod_id: (isSeries ? '/s/' : '/v/') + vid,
        vod_name: (title || ('肉視頻 ' + vid)).slice(0, 190),
        vod_pic: pic,
        vod_remarks: eps.length > 1 ? ('全 ' + eps.length + ' 集') : '',
        vod_content: [desc, keys ? '標籤：' + keys : ''].filter(Boolean).join('\n').slice(0, 2000),
        vod_play_from: lines.join('$$$'),
        vod_play_url: urls.join('$$$')
      });
    }
    return { list: out };
  }

  /* ---------------- 播放 ---------------- */
  async playerContent(flag, id) {
    const raw = str(id);
    const m = /\/v\/([A-Za-z0-9]+)/.exec(raw);
    const vid = m ? m[1] : (/^[A-Za-z0-9]{15,}$/.test(raw) ? raw : '');
    if (!vid) return { parse: 0, url: '', msg: '播放參數無效' };
    const header = { 'User-Agent': this.getUA(), 'Referer': ROOT + '/' };

    const playlistTarget = ROOT + '/api/hls/' + vid;
    const proxyUrl = await this.buildProxyUrl({ act: 'pl', u: playlistTarget });
    if (!proxyUrl) {
      return { parse: 1, url: ROOT + '/v/' + vid, header: header, msg: '本地代理不可用（無法解 PNG 容器），請更新 App 或回報' };
    }
    return { parse: 0, url: proxyUrl, header: header, format: 'application/x-mpegURL' };
  }

  // act=pl：取 PNG → 解 zlib → m3u8 文本（分片改写为 act=seg）
  // act=seg：取分片 PNG → 取 roUd → 裸 TS
  async proxy(params) {
    const p = params || {};
    const act = str(p.act);
    const target = str(p.u);
    if (!target) return [404, 'text/plain', 'missing url'];

    if (act === 'pl') {
      const r = await this.req(target, { buffer: true, timeout: 20000, referer: ROOT + '/' });
      if (!r.ok) return [502, 'text/plain', 'playlist fetch failed: ' + (r.error || '')];
      const pl = pngPayload(r.body);
      if (!pl) return [502, 'text/plain', 'no roUd chunk'];
      let text = '';
      try {
        text = (pl.flag & 1) ? u8ToText(inflateZlib(pl.body)) : u8ToText(pl.body);
      } catch (e) {
        return [502, 'text/plain', 'decode failed: ' + str(e && e.message).slice(0, 60)];
      }
      if (!/^\s*#EXTM3U/i.test(text)) return [502, 'text/plain', 'not a playlist'];
      const lines = text.split(/\r?\n/);
      const outLines = [];
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const t = line.trim();
        if (!t || t.charAt(0) === '#') { outLines.push(line); continue; }
        const segUrl = abs(t, r.url || target);
        const proxySeg = this.segProxyUrl(segUrl);
        outLines.push(proxySeg);
      }
      return [200, 'application/vnd.apple.mpegurl', outLines.join('\n'), {
        'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store'
      }];
    }

    if (act === 'seg') {
      const r = await this.req(target, { buffer: true, timeout: 30000, referer: ROOT + '/' });
      if (!r.ok) {
        this.lastSeg = 'fetch 失敗：' + (r.error || '');
        return [502, 'text/plain', 'segment fetch failed: ' + (r.error || '')];
      }
      const pl = pngPayload(r.body);
      let bytes = null;
      let how = '';
      if (pl) {
        if (pl.flag & 1) {
          try { bytes = inflateZlib(pl.body); how = 'png+zlib'; } catch (e) {
            this.lastSeg = '解壓失敗';
            return [502, 'text/plain', 'segment decode failed'];
          }
        } else {
          bytes = pl.body; how = 'png+raw';
        }
      } else {
        bytes = r.body; how = 'raw'; // 有的分片可能就是裸流
      }
      const head = bytes.length ? bytes[0] : -1;
      this.lastSeg = how + ' / ' + bytes.length + 'B / 首字節 0x' + (head >= 0 ? head.toString(16) : '??');

      // 有些播放器会把 Range 透传到 proxy 参数（javrate 踩过）：按需切片并回 206，
      // 否则部分内核会在首个探测分片后停在 0 KB/s。
      const rangeRaw = str(p.range || p.Range || p.RANGE);
      const rm = /bytes=(\d+)-(\d*)/i.exec(rangeRaw);
      if (rm) {
        const start = Number(rm[1]) || 0;
        const end = rm[2] ? Math.min(Number(rm[2]), bytes.length - 1) : bytes.length - 1;
        const part = bytes.subarray(start, end + 1);
        this.lastSeg += '（Range ' + start + '-' + end + ' → ' + part.length + 'B）';
        return [206, 'video/mp2t', toArrayBuffer(part), {
          'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes',
          'Content-Length': String(part.length),
          'Content-Range': 'bytes ' + start + '-' + end + '/' + bytes.length
        }];
      }

      // 必須回 ArrayBuffer，不能回 Uint8Array（見文件頭說明）
      const ab = toArrayBuffer(bytes);
      return [200, 'video/mp2t', ab, {
        'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes',
        'Content-Length': String(bytes.length)
      }];
    }

    return [404, 'text/plain', 'unknown act'];
  }
}
