// FongMi / CatVod QuickJS — Jav.Guru 适配 V10
// 适配: FongMi 影视 5.8.7 (Android) + CatVod/QuickJS
// 设计依据: 2026-11-06 对 jav.guru 的实测抓包（见 README 的根因章节）
//
// 关键事实（实测，不是猜测）:
//  1) 列表/搜索页没有 <article>，卡片是 .inside-article > .imgg(封面) + .grid1(h2>a 标题) + .jav434(.date)
//  2) 封面 cdn.javmiku.com 被 Cloudflare 拦（非浏览器指纹一律 403），同一文件走 jav.guru/wp-content/ 是 200
//  3) 详情页线路按钮 a[data-localize="KEY"] 文本 STREAM XX；对应 JS var KEY = {... "iframe_url":"BASE64" ...}
//  4) BASE64 解出的是 https://jav.guru/searcho/?<k>d=<token>&bg=... 跳转门页，不是播放器地址
//  5) 门页把 token 反转后拼成 ?<k>r=<rev>，返回 302 指向真实托管站 /e/<rev>
//     例: xd=d673f65763870347036397a6 → ?xr=6a79363074307836756f376d → 302 → javclan.com/e/jy60t0x6uo7m
//  6) 托管站分三类:
//      a. jwplayer + Packer: links.hls4(相对)/hls3/hls2 → 取 master.m3u8
//      b. DoodStream: $.get('/pass_md5/<hash>/<token>') 返回 base，再拼随机串 + ?token&expiry
//      c. WASM 混淆(loader.js): 只能在 WebView 内由页面自己还原 → parse:1 嗅探
//  7) 托管站页面里埋了诱饵 var source='.../bigbuckbunny...mp4'，必须过滤，否则所有影片都播同一个视频
import { Spider } from 'catvod';

const ROOT = 'https://jav.guru';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';

const CLASSES = [
  { type_id: 'latest', type_name: '最新发布' },
  { type_id: 'jav', type_name: 'JAV' },
  { type_id: 'english-subbed', type_name: '英文字幕' },
  { type_id: 'decensored', type_name: '去码' },
  { type_id: '4k', type_name: '4K 专区' },
  { type_id: 'amateur', type_name: '素人' },
  { type_id: 'idol', type_name: '偶像' },
  { type_id: 'FC2', type_name: 'FC2' }
];

// 诱饵/广告/占位：出现即丢弃。bigbuckbunny 是站点故意埋的假源。
const DECOY = /(?:test-videos\.co\.uk|bigbuckbunny|big_buck_bunny|sample|trailer|\/ads?\/|advert|placeholder|blank\.(?:gif|png)|1x1\.)/i;

/* ============================ 基础工具 ============================ */
const str = (x) => (x == null ? '' : String(x));

function decode(s) {
  return str(s)
    .replace(/&amp;/gi, '&').replace(/&quot;/gi, '"')
    .replace(/&#(?:39|0*39|8217);|&apos;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&nbsp;/gi, ' ')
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

function originOf(url) {
  const m = str(url).match(/^https?:\/\/[^/?#]+/i);
  return m ? m[0] : '';
}

function abs(path, base) {
  let p = decode(path).replace(/\\\//g, '/').trim();
  if (!p || /^(?:javascript:|data:|blob:|about:|mailto:|#)/i.test(p)) return '';
  if (/^https?:\/\//i.test(p)) return p;
  if (p.indexOf('//') === 0) return 'https:' + p;
  const host = originOf(base) || ROOT;
  if (p.charAt(0) === '/') return host + p;
  const b = str(base).replace(/[?#][\s\S]*$/, '');
  return b.replace(/\/[^/]*$/, '/') + p;
}

function first(s, patterns) {
  for (let i = 0; i < patterns.length; i++) {
    const m = str(s).match(patterns[i]);
    if (m && m[1]) return decode(m[1]);
  }
  return '';
}

// 详情页 URL: /<数字ID>/<slug>/ 。严格限定，避免把 /category/、/tag/ 当成影片。
function isPost(url) {
  const v = str(url);
  if (!/^https?:\/\/(?:www\.)?jav\.guru\/\d{3,}\/[^/?#]+\/?$/i.test(v)) return false;
  return !/\/(?:category|tag|actress|jav-|feed|page)\//i.test(v);
}

function safeUrl(u) {
  const s = str(u).replace(/\\\//g, '/').replace(/&amp;/gi, '&').trim();
  if (!/^https?:\/\/[^\s<>"']+$/i.test(s)) return '';
  const host = (s.match(/^https?:\/\/([^/:?#]+)/i) || [])[1] || '';
  if (/^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[?::1\]?)/i.test(host)) return '';
  if (/^172\.(?:1[6-9]|2\d|3[01])\./i.test(host)) return '';
  return s;
}

// 封面域名重写：cdn.javmiku.com 被 Cloudflare 拦，jav.guru 同路径可直取。
function fixPic(u) {
  const s = str(u);
  if (!s) return '';
  return s.replace(/^https?:\/\/cdn\.javmiku\.com\//i, ROOT + '/');
}

function imgUrl(tag, ref) {
  const keys = ['data-src', 'data-lazy-src', 'data-original', 'data-cfsrc', 'data-image', 'src', 'data-srcset', 'srcset'];
  for (let i = 0; i < keys.length; i++) {
    let v = attribute(tag, keys[i]);
    if (!v) continue;
    if (/srcset/i.test(keys[i])) {
      const parts = v.split(',');
      v = str((parts[parts.length - 1] || '')).trim().split(/\s+/)[0];
    }
    const u = fixPic(abs(v, ref));
    if (u && /^https?:\/\//i.test(u) && !DECOY.test(u) && !/\/wp-content\/uploads\/2018\//i.test(u)) return u;
  }
  return '';
}

function imgMeta(html, base) {
  const tags = str(html).match(/<meta\b[^>]*>/gi) || [];
  for (let i = 0; i < tags.length; i++) {
    const prop = attribute(tags[i], 'property') || attribute(tags[i], 'name');
    if (!/^(?:og:image|twitter:image|twitter:image:src)$/i.test(prop)) continue;
    const u = fixPic(abs(attribute(tags[i], 'content'), base));
    if (u && /^https?:\/\//i.test(u)) return u;
  }
  return '';
}

/* ============================ 列表 / 搜索解析 ============================ */
// 站点卡片结构（实测）：
// <div class="inside-article">
//   <div class="imgg"><a href="POST"><img src="https://cdn.javmiku.com/..."></a></div>
//   <div class="grid1"><h2><a href="POST" title="...">标题</a></h2></div>
//   <div class="grid3">…标签…</div>
//   <div class="jav434"><div class="jav777"><div class="date">05 Nov, 26</div></div></div>
// </div>
function cardBlock(part, ref) {
  let href = '', pic = '', title = '', date = '';

  const imgg = /<div\b[^>]*class\s*=\s*["'][^"']*\bimgg\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(part);
  if (imgg) {
    const a = /<a\b[^>]*href\s*=\s*["']([^"']+)["']/i.exec(imgg[1]);
    if (a) href = abs(a[1], ref);
    const img = /<img\b[^>]*>/i.exec(imgg[1]);
    if (img) pic = imgUrl(img[0], ref);
  }

  const grid = /<div\b[^>]*class\s*=\s*["'][^"']*\bgrid1\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(part);
  if (grid) {
    const a2 = /<a\b[^>]*>([\s\S]*?)<\/a>/i.exec(grid[1]);
    if (!href) {
      const a3 = /<a\b[^>]*href\s*=\s*["']([^"']+)["']/i.exec(grid[1]);
      if (a3) href = abs(a3[1], ref);
    }
    if (a2) {
      const open = (a2[0].match(/^<a\b[^>]*>/i) || [''])[0];
      const tAttr = attribute(open, 'title');
      title = tAttr || clean(a2[1]);
    }
  }
  if (!title) {
    const img = /<img\b[^>]*>/i.exec(part);
    if (img) title = attribute(img[0], 'alt');
  }
  if (!href) {
    const a4 = /<a\b[^>]*href\s*=\s*["']([^"']+)["']/i.exec(part);
    if (a4) href = abs(a4[1], ref);
  }
  if (!pic) {
    const img2 = /<img\b[^>]*>/i.exec(part);
    if (img2) pic = imgUrl(img2[0], ref);
  }
  const dm = /<div\b[^>]*class\s*=\s*["'][^"']*\bdate\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(part);
  if (dm) date = clean(dm[1]);

  if (!href || !isPost(href)) return null;
  if (!title) {
    const slug = href.split('?')[0].split('/').filter(Boolean).pop() || '';
    title = decodeURIComponent(slug).toUpperCase();
  }
  return { vod_id: href, vod_name: title.slice(0, 190), vod_pic: pic, vod_remarks: date.slice(0, 32) };
}

function parseCards(html, ref) {
  const src = str(html), out = [], seen = {};
  const starts = [];
  const re = /<div\b[^>]*class\s*=\s*["'][^"']*\binside-article\b[^"']*["'][^>]*>/gi;
  let m;
  while ((m = re.exec(src)) !== null) starts.push(m.index);

  for (let i = 0; i < starts.length; i++) {
    const start = starts[i];
    const end = i + 1 < starts.length ? starts[i + 1] : Math.min(src.length, start + 20000);
    const item = cardBlock(src.slice(start, end), ref);
    if (!item || seen[item.vod_id]) continue;
    seen[item.vod_id] = 1;
    out.push(item);
  }
  if (out.length) return out;

  // 兜底：整页扫 a[href] + 邻近图片（结构大改时仍能出结果）
  const reA = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>[\s\S]{0,400}?<\/a>/gi;
  while ((m = reA.exec(src)) !== null) {
    const url = abs(m[1], ref);
    if (!isPost(url) || seen[url]) continue;
    const ctx = src.slice(Math.max(0, m.index - 600), Math.min(src.length, m.index + m[0].length + 400));
    if (!/<img\b/i.test(ctx)) continue;
    const item = cardBlock(ctx, ref);
    if (!item || item.vod_id !== url) continue;
    seen[url] = 1;
    out.push(item);
  }
  return out;
}

/* ============================ 详情解析 ============================ */
// 线路: 按钮 a[data-localize="KEY"] 文本 STREAM XX  →  var KEY = {... "iframe_url":"BASE64" ...}
function b64decode(s) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const raw = str(s).replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '').replace(/=+$/, '');
  let acc = 0, bits = 0, out = '';
  for (let i = 0; i < raw.length; i++) {
    const val = alphabet.indexOf(raw.charAt(i));
    if (val < 0) return '';
    acc = (acc << 6) | val; bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((acc >> bits) & 255);
      acc &= (1 << bits) - 1;
    }
  }
  return out;
}

function revStr(s) {
  let out = '';
  for (let i = str(s).length - 1; i >= 0; i--) out += str(s).charAt(i);
  return out;
}

// 解析一条 iframe_url：可能是纯 url，也可能是 base64(url)
function decodeLine(value) {
  const v = str(value).replace(/\\(["'])/g, '$1').trim();
  let url = safeUrl(v);
  if (!url) url = safeUrl(b64decode(v));
  if (!url) return null;
  const q = /[?&]([a-z])d=([0-9a-z]+)/i.exec(url);
  return {
    url: url,
    token: q ? q[2] : '',
    rtype: q ? q[1].toLowerCase() : ''
  };
}

function extractLines(html) {
  const src = str(html), out = [], seen = {};
  const btns = [];
  const reBtn = /<a\b[^>]*data-localize\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = reBtn.exec(src)) !== null) {
    const label = clean(m[2]).replace(/\s+/g, ' ');
    if (!/^STREAM\b/i.test(label)) continue;
    btns.push({ key: m[1], label: label.toUpperCase() });
  }

  for (let i = 0; i < btns.length; i++) {
    const b = btns[i];
    const blk = new RegExp('var\\s+' + b.key + '\\s*=\\s*\\{([\\s\\S]*?)\\};').exec(src);
    if (!blk) continue;
    const u = /["']iframe_url["']\s*:\s*["']([^"']+)["']/.exec(blk[1]);
    if (!u) continue;
    const info = decodeLine(u[1]);
    if (!info) continue;
    const k = info.token || info.url;
    if (seen[k]) continue;
    seen[k] = 1;
    out.push({ name: b.label, key: b.key, url: info.url, token: info.token, rtype: info.rtype });
  }

  if (!out.length) {
    const re = /["']iframe_url["']\s*:\s*["']([^"']+)["']/gi;
    let n = 0;
    while ((m = re.exec(src)) !== null) {
      const info = decodeLine(m[1]);
      if (!info) continue;
      const k = info.token || info.url;
      if (seen[k]) continue;
      seen[k] = 1;
      n++;
      out.push({ name: '线路' + n, key: '', url: info.url, token: info.token, rtype: info.rtype });
    }
  }
  return out;
}

function parseDetail(html, url) {
  const name = clean(first(html, [
    /<h1\b[^>]*class=["'][^"']*\btitl\b[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i,
    /<h1\b[^>]*>([\s\S]*?)<\/h1>/i,
    /<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']*)["']/i
  ]));
  let pic = '';
  const big = /<div\b[^>]*class=["'][^"']*\blarge-screenimg\b[^"']*["'][^>]*>[\s\S]*?<img\b[^>]*>/i.exec(str(html));
  if (big) {
    const im = /<img\b[^>]*>/i.exec(big[0]);
    if (im) pic = imgUrl(im[0], url);
  }
  if (!pic) pic = imgMeta(html, url);
  const desc = clean(first(html, [
    /<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']*)["']/i
  ]));
  return { name: name, pic: pic, desc: desc, lines: extractLines(html) };
}

/* ============================ 播放 ID ============================ */
// 形如  jgv10|<rtype>|<token>|<base64url 影片页地址>
// 把 token 直接带进播放 ID：播放时无需再读一次影片页（更快，且不受详情页改版影响）
function b64encode(s) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 128) bytes.push(c);
    else if (c < 2048) { bytes.push(192 | (c >> 6), 128 | (c & 63)); }
    else { bytes.push(224 | (c >> 12), 128 | ((c >> 6) & 63), 128 | (c & 63)); }
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b1 = bytes[i], b2 = bytes[i + 1], b3 = bytes[i + 2];
    out += alphabet.charAt(b1 >> 2);
    out += alphabet.charAt(((b1 & 3) << 4) | ((b2 === undefined ? 0 : b2) >> 4));
    out += b2 === undefined ? '=' : alphabet.charAt(((b2 & 15) << 2) | ((b3 === undefined ? 0 : b3) >> 6));
    out += b3 === undefined ? '=' : alphabet.charAt(b3 & 63);
  }
  return out.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function makePlayId(line, postUrl) {
  return 'jgv10|' + (line.rtype || '') + '|' + (line.token || '') + '|' + b64encode(postUrl);
}

function parsePlayId(id) {
  const v = str(id);
  const parts = v.split('|');
  if (parts.length < 4) return null;
  const rtype = parts[1];
  const token = parts[2];
  // base64url → base64 必须在解码之前归一化
  const enc = parts.slice(3).join('|').replace(/-/g, '+').replace(/_/g, '/');
  let post = '';
  try { post = b64decode(enc); } catch (e) { return null; }
  if (!/^https?:\/\//i.test(post)) return null;
  return { rtype: rtype, token: token, post: post };
}

/* ============================ Packer 解包 ============================ */
function parseJsLiteral(src, start) {
  const quote = src.charAt(start);
  if (quote !== "'" && quote !== '"') return null;
  let i = start + 1, out = '';
  while (i < src.length) {
    const c = src.charAt(i++);
    if (c === quote) return { value: out, end: i };
    if (c !== '\\') { out += c; continue; }
    if (i >= src.length) return null;
    const d = src.charAt(i++);
    if (d === 'n') out += '\n';
    else if (d === 'r') out += '\r';
    else if (d === 't') out += '\t';
    else if (d === 'b') out += '\b';
    else if (d === 'f') out += '\f';
    else if (d === 'v') out += '\v';
    else if (d === '0') out += '\0';
    else if (d === '\n') { /* 续行 */ }
    else if (d === '\r') { if (src.charAt(i) === '\n') i++; }
    else if (d === 'x') {
      const h = src.slice(i, i + 2);
      if (/^[\da-f]{2}$/i.test(h)) { out += String.fromCharCode(parseInt(h, 16)); i += 2; } else out += 'x';
    } else if (d === 'u') {
      const h = src.slice(i, i + 4);
      if (/^[\da-f]{4}$/i.test(h)) { out += String.fromCharCode(parseInt(h, 16)); i += 4; } else out += 'u';
    } else out += d;
  }
  return null;
}

function baseWord(n, radix) {
  const chars = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  if (n === 0) return '0';
  let out = '';
  while (n > 0) { out = chars.charAt(n % radix) + out; n = Math.floor(n / radix); }
  return out;
}

// Dean Edwards P.A.C.K.E.R. —— 纯字符串还原，不执行页面代码
function unpackPacker(html) {
  const text = str(html), out = [];
  const re = /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[\w$]+\s*\)/g;
  let m;
  while ((m = re.exec(text)) !== null && out.length < 4) {
    const region = text.slice(m.index, Math.min(text.length, m.index + 900000));
    const tail = /return\s+p\s*\}\s*\(\s*/.exec(region);
    if (!tail) continue;
    let cursor = m.index + tail.index + tail[0].length;
    const payload = parseJsLiteral(text, cursor);
    if (!payload || payload.value.length > 400000) continue;
    cursor = payload.end;
    const args = /^\s*,\s*(\d{1,2})\s*,\s*(\d{1,5})\s*,\s*/.exec(text.slice(cursor, cursor + 80));
    if (!args) continue;
    const radix = Number(args[1]), count = Number(args[2]);
    if (!(radix >= 2 && radix <= 62) || count > 3000) continue;
    cursor += args[0].length;
    const dictLiteral = parseJsLiteral(text, cursor);
    if (!dictLiteral) continue;
    if (!/^\s*\.split\s*\(\s*['"]\|['"]\s*\)/.test(text.slice(dictLiteral.end, dictLiteral.end + 40))) continue;
    const dict = dictLiteral.value.split('|');
    const decoded = payload.value.replace(/\b[0-9a-zA-Z]+\b/g, (token) => {
      const index = parseInt(token, radix);
      if (!Number.isInteger(index) || index < 0 || index >= count) return token;
      if (baseWord(index, radix) !== token) return token;
      return dict[index] ? dict[index] : token;
    });
    out.push(decoded);
    re.lastIndex = dictLiteral.end;
  }
  return out.join('\n');
}

function jsUnescape(s) {
  return str(s)
    .replace(/\\x([a-f\d]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16)))
    .replace(/\\u([a-f\d]{4})/gi, (_, x) => String.fromCharCode(parseInt(x, 16)))
    .replace(/\\\//g, '/');
}

/* ============================ 媒体候选提取 ============================ */
function mediaCandidates(script, base) {
  const out = [], seen = {};

  function add(value, tag) {
    let u = str(value).replace(/\\\//g, '/').replace(/&amp;/gi, '&').trim();
    if (!u) return;
    if (DECOY.test(u)) return;
    if (!/\.(?:m3u8|txt|mp4|mpd)(?:\?|$)/i.test(u)) return;
    const full = abs(u, base);
    if (!full || !/^https?:\/\//i.test(full)) return;
    if (DECOY.test(full)) return;
    if (seen[full]) return;
    seen[full] = 1;
    out.push({ url: full, tag: tag, relative: !/^https?:\/\//i.test(u) });
  }

  const keys = ['hls4', 'hls3', 'hls2', 'hls1', 'hls'];
  for (let i = 0; i < keys.length; i++) {
    const re = new RegExp('["\']?' + keys[i] + '["\']?\\s*[:=]\\s*["\']([^"\']+)["\']', 'i');
    const m = re.exec(script);
    if (m) add(m[1], keys[i]);
  }

  let m;
  const reFile = /["']?(?:file|src|source)["']?\s*[:=]\s*["']([^"']+)["']/gi;
  while ((m = reFile.exec(script)) !== null) add(m[1], 'file');

  const reAbs = /https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|txt)(?:\?[^\s"'<>\\]*)?/gi;
  while ((m = reAbs.exec(script)) !== null) add(m[0], 'abs');

  // hls4 > hls3 > hls2 > abs > file
  const rank = { hls4: 0, hls3: 1, hls2: 2, abs: 3, file: 4 };
  out.sort((a, b) => (rank[a.tag] == null ? 9 : rank[a.tag]) - (rank[b.tag] == null ? 9 : rank[b.tag]));
  return out;
}

// 实测到的镜像关系（301 跳转链），主域被拦时换镜像再试
const MIRRORS = {
  'vide0.net': 'playmogo.com',
  'javlesbians.com': 'shannoncoldalready.com'
};

function playerLike(body) {
  return /jwplayer|pass_md5|videojs|<video|eval\s*\(\s*function|\.m3u8|hls4|hls3|hls2/i.test(str(body));
}

// 托管站识别：没有重定向信息时按页面特征推断归属域名
function hostHint(body, fallback) {
  const s = str(body);
  if (/maxstream\.org/i.test(s)) return 'https://maxstream.org';
  if (/streamhihi\.com/i.test(s)) return 'https://streamhihi.com';
  if (/doodcdn|playmogo\.com/i.test(s)) return 'https://playmogo.com';
  if (/shannoncoldalready\.com/i.test(s)) return 'https://shannoncoldalready.com';
  if (/javclan\.com|huntrexus\.com|\/player\/jw8\//i.test(s)) return 'https://javclan.com';
  return originOf(fallback) || ROOT;
}

/* ============================ 蜘蛛 ============================ */
export default class JavGuru extends Spider {
  homeContent() {
    return { class: CLASSES };
  }

  async homeVideoContent() {
    const r = await this.categoryContent('latest', '1', false, {});
    return { list: (r && r.list) || [] };
  }

  action(action) {
    if (str(action) === 'verify') return { web: { url: ROOT + '/', mode: 'view' } };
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
      'Accept-Language': 'en-US,en;q=0.9',
      'Referer': ROOT + '/'
    };
    const problems = [];
    for (let i = 0; i < 2; i++) {
      let r;
      try {
        r = await this.net.req(url, { cookie: i === 0, headers: headers, timeout: 12000, callTimeout: 18000 });
      } catch (e) {
        problems.push('第' + (i + 1) + '次异常：' + str(e && (e.message || e)).slice(0, 100));
        continue;
      }
      const code = Number(r && r.code) || 0;
      const body = str(r && r.content);
      if (code >= 200 && code < 400 && body) {
        const title = clean(first(body, [/<title[^>]*>([\s\S]*?)<\/title>/i]));
        if (/just a moment|verify you are human|checking your browser|attention required/i.test(title)) {
          throw Error('站点返回人机验证页（HTTP ' + code + '）；请在应用内“打开网页”完成验证后重试');
        }
        return body;
      }
      problems.push('第' + (i + 1) + '次 HTTP ' + code);
      if (code === 403 || code === 429) break;
    }
    throw Error('请求 ' + url.slice(0, 60) + ' 失败：' + problems.join('；'));
  }

  listUrl(tid, page) {
    let base = tid === 'latest' ? ROOT + '/' : ROOT + '/category/' + tid + '/';
    if (page > 1) base += 'page/' + page + '/';
    return base;
  }

  async categoryContent(tid, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const url = this.listUrl(tid, page);
    try {
      const html = await this.get(url);
      const list = parseCards(html, url);
      if (list.length) {
        return { list: list, page: page, pagecount: page + 1, limit: list.length, total: 0 };
      }
      if (page > 1) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
      const title = clean(first(html, [/<title[^>]*>([\s\S]*?)<\/title>/i]));
      return {
        list: [{ vod_id: 'diag:列表解析为空', vod_name: '诊断：列表解析为空', vod_remarks: '点开查看原因', vod_content: '标题：' + title + '；HTML长度：' + html.length + '；卡片节点：' + ((html.match(/inside-article/gi) || []).length) + '；URL：' + url }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    } catch (e) {
      return {
        list: [{ vod_id: 'diag:列表请求失败', vod_name: '诊断：列表请求失败', vod_remarks: '点开查看原因', vod_content: str(e && (e.message || e)) }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
  }

  async searchContent(key, quick, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const term = encodeURIComponent(str(key).trim());
    const url = page === 1 ? ROOT + '/?s=' + term : ROOT + '/page/' + page + '/?s=' + term;
    try {
      const html = await this.get(url);
      const list = parseCards(html, url);
      if (list.length || page > 1) {
        return { list: list, page: page, pagecount: list.length ? page + 1 : page, limit: list.length, total: 0 };
      }
      const title = clean(first(html, [/<title[^>]*>([\s\S]*?)<\/title>/i]));
      return {
        list: [{ vod_id: 'diag:搜索解析为空', vod_name: '诊断：搜索解析为空', vod_remarks: '点开查看原因', vod_content: '关键词：' + key + '；标题：' + title + '；HTML长度：' + html.length + '；卡片节点：' + ((html.match(/inside-article/gi) || []).length) + '；URL：' + url }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    } catch (e) {
      return {
        list: [{ vod_id: 'diag:搜索请求失败', vod_name: '诊断：搜索请求失败', vod_remarks: '点开查看原因', vod_content: str(e && (e.message || e)) }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
  }

  /* -------- 线路托管站识别（只用于展示，不做可达性判断）--------
     注意：托管站域名 ≠ 分片域名。例如 javclan 的 m3u8 在 javclan.com，
     但分片实际落在 p19-ad-site-sign-sg.tiktokcdn.com。所以这里只列出托管站，
     真正能不能播在 playerContent 里用深度校验判断。 */
  async probeLines(lines) {
    if (!lines || !lines.length) return;
    const ua = this.getUA();
    const self = this;
    await Promise.all(lines.map(async (line) => {
      if (!line.token || !line.rtype) return;
      const gate = ROOT + '/searcho/?' + line.rtype + 'r=' + revStr(line.token);
      try {
        const r = await self.net.req(gate, {
          headers: { 'User-Agent': ua, 'Referer': ROOT + '/' },
          timeout: 5000, callTimeout: 7000
        });
        let loc = '';
        const h = r && r.headers;
        if (h) {
          if (typeof h.get === 'function') loc = str(h.get('location') || h.get('Location') || '');
          if (!loc) loc = str(h.location || h.Location || '');
        }
        if (!loc) {
          const m = str(r && r.content).match(/(?:window\.location|location\.href)\s*=\s*['"](https?:\/\/[^'"]+)/i);
          if (m) loc = m[1];
        }
        const hm = loc ? loc.match(/^https?:\/\/([^/?#]+)/i) : null;
        if (hm) line.host = hm[1];
      } catch (e) { /* 探测失败不影响主流程 */ }
    }));
  }

  async detailContent(ids) {
    const list = [];
    for (let i = 0; i < (ids || []).length; i++) {
      const id = str(ids[i]);
      if (id.indexOf('diag:') === 0) {
        list.push({
          vod_id: id, vod_name: '诊断结果（非影片）',
          vod_content: id.slice(5), vod_play_from: '', vod_play_url: ''
        });
        continue;
      }
      if (!isPost(id)) continue;
      let html = '';
      try {
        html = await this.get(id);
      } catch (e) {
        list.push({
          vod_id: id, vod_name: '详情读取失败', vod_content: str(e && (e.message || e)),
          vod_play_from: '', vod_play_url: ''
        });
        continue;
      }
      const d = parseDetail(html, id);
      // 只有第一个（用户真正点开的那个）做可达性探测，避免多选时拖慢
      if (i === 0 && d.lines.length > 1) {
        try { await this.probeLines(d.lines); } catch (e) { }
      }
      const from = [];
      const play = [];
      for (let j = 0; j < d.lines.length; j++) {
        const line = d.lines[j];
        from.push(line.name);
        play.push('播放$' + makePlayId(line, id));
      }
      const hosts = [];
      for (let j = 0; j < d.lines.length; j++) {
        const l = d.lines[j];
        if (l.host && hosts.indexOf(l.host) < 0) hosts.push(l.host);
      }
      const content = (d.desc ? d.desc.slice(0, 700) + '\n' : '') +
        (d.lines.length ? '已识别 ' + d.lines.length + ' 条独立线路：' + d.lines.map((x) => x.name).join('、')
          : '未识别到播放线路（页面结构可能已变化）') +
        (hosts.length ? '\n各线路的托管站：' + hosts.join('、') : '') +
        '\n若某条线路黑屏，换下一条即可（不同线路的视频分片在不同的 CDN 上，能否连通取决于你的网络）。';
      list.push({
        vod_id: id,
        vod_name: d.name || 'Jav.Guru 影片',
        vod_pic: d.pic,
        vod_content: content,
        vod_play_from: from.join('$$$'),
        vod_play_url: play.join('$$$')
      });
    }
    return { list: list };
  }

  /* -------- 网络：抓页面，返回 {code, body, location} -------- */
  async fetchPage(url, referer) {
    const ua = this.getUA();
    const headers = {
      'User-Agent': ua,
      'Accept': ACCEPT_HTML,
      'Referer': referer || ROOT + '/'
    };
    let last = '未知错误';
    for (let i = 0; i < 2; i++) {
      try {
        const r = await this.net.req(url, { cookie: i === 0, headers: headers, timeout: 12000, callTimeout: 16000 });
        const code = Number(r && r.code) || 0;
        let loc = '';
        const h = r && r.headers;
        if (h) {
          if (typeof h.get === 'function') loc = str(h.get('location') || h.get('Location') || '');
          if (!loc) loc = str(h.location || h.Location || '');
        }
        if (code >= 200 && code < 300) return { code: code, body: str(r && r.content), location: '' };
        if (code >= 300 && code < 400) return { code: code, body: str(r && r.content), location: loc };
        last = 'HTTP ' + code;
        if (code === 403 || code === 429) break;
      } catch (e) {
        last = str(e && (e.message || e)).slice(0, 120);
      }
    }
    return { code: 0, body: '', location: '', error: last };
  }

  /* -------- 门页：token 反转 → 真实托管页 -------- */
  async resolveEmbed(line) {
    let url = line.url || '';
    let embedUrl = url;
    let body = '';

    // 已经是托管站 /e/ 地址就直接用
    if (/\/e\/[\w-]+/i.test(url) && !/jav\.guru\/searcho/i.test(url)) {
      const r0 = await this.fetchPage(url, ROOT + '/');
      return { embedUrl: url, body: r0.body, error: r0.error };
    }

    // jav.guru/searcho/?<k>d=<token> → ?<k>r=<rev>
    if (line.token && line.rtype) {
      const gate = ROOT + '/searcho/?' + line.rtype + 'r=' + revStr(line.token);
      const g = await this.fetchPage(gate, ROOT + '/');
      if (g.location) {
        embedUrl = abs(g.location, gate);
        body = g.body;
      } else if (g.body) {
        body = g.body;
        // 未自动跳转：手工取第一跳
        const m = str(g.body).match(/https?:\/\/[^\s"'<>]+\/e\/[\w-]+/i);
        if (m) embedUrl = m[0];
      }
      if (!/^https?:\/\//i.test(embedUrl)) embedUrl = gate;
    }

    // 重新取 embed 页（若 body 还不是播放页）
    if (!body || !playerLike(body)) {
      const r = await this.fetchPage(embedUrl, ROOT + '/');
      if (r.body) body = r.body;
      if (r.location) {
        embedUrl = abs(r.location, embedUrl);
        const r2 = await this.fetchPage(embedUrl, ROOT + '/');
        if (r2.body) body = r2.body;
      }
    }

    // 主域被 CDN/防火墙拦截时，换实测镜像再试一次（vide0.net → playmogo.com）
    if (!playerLike(body)) {
      const host = (embedUrl.match(/^https?:\/\/([^/?#]+)/i) || [])[1] || '';
      const mirror = MIRRORS[host.toLowerCase()];
      if (mirror) {
        const alt = embedUrl.replace(/^https?:\/\/[^/?#]+/i, 'https://' + mirror);
        const r3 = await this.fetchPage(alt, ROOT + '/');
        if (r3.body && playerLike(r3.body)) {
          embedUrl = alt;
          body = r3.body;
        }
      }
    }

    return { embedUrl: embedUrl, body: body, error: '' };
  }

  /* -------- 校验 m3u8：真的能拿到 #EXTM3U 才算成功 -------- */
  async verifyHls(url, referer) {
    const ua = this.getUA();
    try {
      const r = await this.net.req(url, {
        headers: { 'User-Agent': ua, 'Referer': referer || '', 'Accept': '*/*' },
        timeout: 9000, callTimeout: 13000
      });
      const code = Number(r && r.code) || 0;
      if (code < 200 || code >= 400) return false;
      return /^\s*#EXTM3U/i.test(str(r && r.content));
    } catch (e) {
      return false;
    }
  }

  async verifyMedia(url, referer) {
    const ua = this.getUA();
    try {
      const r = await this.net.req(url, {
        headers: {
          'User-Agent': ua, 'Referer': referer || '', 'Accept': '*/*',
          'Range': 'bytes=0-2047'
        },
        timeout: 9000, callTimeout: 13000
      });
      const code = Number(r && r.code) || 0;
      if (code === 200 || code === 206) return true;
      if (/^\s*#EXTM3U/i.test(str(r && r.content))) return true;
      return false;
    } catch (e) {
      return false;
    }
  }

  /* -------- DoodStream: /pass_md5/<hash>/<token> -------- */
  async doodMedia(body, embedUrl) {
    const src = str(body);
    const m = /\$\.get\(\s*['"](\/pass_md5\/[^'"]+)['"]/i.exec(src);
    if (!m) return '';
    // pass_md5 路径最后一段就是 token（实测最可靠）
    const segs = m[1].split('/').filter(Boolean);
    let token = segs.length ? segs[segs.length - 1] : '';
    if (!/^[A-Za-z0-9_\-]{8,64}$/.test(token)) token = '';
    if (!token) {
      const t2 = /[?&]token=([A-Za-z0-9_\-]{8,64})/i.exec(src);
      if (t2) token = t2[1];
    }
    if (!token) return '';

    const passUrl = abs(m[1], embedUrl);
    const ua = this.getUA();
    let r;
    try {
      r = await this.net.req(passUrl, {
        headers: { 'User-Agent': ua, 'Referer': embedUrl, 'Accept': '*/*' },
        timeout: 10000, callTimeout: 14000
      });
    } catch (e) {
      return '';
    }
    let base = str(r && r.content).trim().replace(/[\r\n]/g, '');
    if (!/^https?:\/\//i.test(base)) return '';

    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let suffix = '';
    for (let i = 0; i < 10; i++) suffix += chars.charAt(Math.floor(Math.random() * chars.length));

    const media = base + suffix + '?token=' + token + '&expiry=' + Date.now();
    return media;
  }

  /* -------- 深度校验：m3u8 能取到还不够，要确认“第一个分片”能下载 --------
     这条线路的视频分片经常在另一个 CDN 上（如 javclan 的分片在 tiktokcdn），
     只校验 m3u8 会误判为可用。 */
  async verifyDeep(url, referer) {
    const ua = this.getUA();
    const self = this;
    const get = async (u, range) => {
      const headers = { 'User-Agent': ua, 'Referer': referer || ROOT + '/', 'Accept': '*/*' };
      if (range) headers['Range'] = 'bytes=0-1023';
      try {
        const r = await self.net.req(u, { headers: headers, timeout: 9000, callTimeout: 12000 });
        return { code: Number(r && r.code) || 0, body: str(r && r.content) };
      } catch (e) { return { code: 0, body: '' }; }
    };

    const m = await get(url, false);
    if (m.code < 200 || m.code >= 400) return false;
    if (!/^\s*#EXTM3U/i.test(m.body)) return false;

    // master → 取第一档变体
    let variantUrl = url, playlist = m.body;
    const ls = playlist.split(/\r?\n/);
    for (let i = 0; i < ls.length && variantUrl === url; i++) {
      if (!/^#EXT-X-STREAM-INF/i.test(ls[i])) continue;
      for (let j = i + 1; j < ls.length; j++) {
        const s = ls[j].trim();
        if (!s) continue;
        if (s.charAt(0) === '#') break;
        variantUrl = abs(s, url);
        break;
      }
    }
    if (variantUrl !== url) {
      const v = await get(variantUrl, false);
      if (v.code < 200 || v.code >= 400) return false;
      playlist = v.body;
    }

    // 取第一个分片
    let seg = '';
    const pl = playlist.split(/\r?\n/);
    for (let i = 0; i < pl.length && !seg; i++) {
      if (!/^#EXTINF/i.test(pl[i])) continue;
      for (let j = i + 1; j < pl.length; j++) {
        const s = pl[j].trim();
        if (!s) continue;
        if (s.charAt(0) === '#') break;
        seg = abs(s, variantUrl);
        break;
      }
    }
    if (!seg) return false;

    const sg = await get(seg, true);
    return sg.code === 200 || sg.code === 206;
  }

  /* -------- 单条线路 → 可播地址；失败返回 null -------- */
  async buildFor(line, postUrl) {
    const ua = this.getUA();
    const embed = await this.resolveEmbed(line);
    if (!embed.body) return null;

    // 1) DoodStream（playmogo / vide0.net）→ mp4
    const dood = await this.doodMedia(embed.body, embed.embedUrl);
    if (dood && await this.verifyMedia(dood, embed.embedUrl)) {
      return { url: dood, header: { 'User-Agent': ua, 'Referer': embed.embedUrl } };
    }

    // 2) Packer / 内联配置 → m3u8
    const unpacked = unpackPacker(embed.body);
    const script = embed.body + '\n' + unpacked + '\n' + jsUnescape(embed.body);
    const base = hostHint(embed.body, embed.embedUrl);
    const cands = mediaCandidates(script, base);
    const alt = mediaCandidates(script, embed.embedUrl);
    for (let i = 0; i < alt.length; i++) {
      let dup = false;
      for (let j = 0; j < cands.length; j++) if (cands[j].url === alt[i].url) { dup = true; break; }
      if (!dup) cands.push(alt[i]);
    }

    for (let i = 0; i < cands.length && i < 8; i++) {
      const c = cands[i];
      if (DECOY.test(c.url)) continue;
      if (!/\.(?:m3u8|txt)(?:\?|$)/i.test(c.url)) continue;
      if (!await this.verifyHls(c.url, embed.embedUrl)) continue;
      // m3u8 能取到，再确认分片能下 —— 这一步才能识别“被墙的 CDN”
      if (await this.verifyDeep(c.url, embed.embedUrl)) {
        return { url: c.url, header: { 'User-Agent': ua, 'Referer': embed.embedUrl } };
      }
    }
    return null;
  }

  async playerContent(flag, id) {
    const p = parsePlayId(id);
    if (!p) return { parse: 0, url: '', msg: '播放参数无效，请重新进入详情页' };
    const ua = this.getUA();

    // 当前线路
    const cur = { name: str(flag), url: '', token: p.token, rtype: p.rtype };

    let first = null;
    if (cur.token && cur.rtype) {
      try { first = await this.buildFor(cur, p.post); } catch (e) { }
      if (first) return { parse: 0, url: first.url, header: first.header };
    }

    // 当前线路不通 → 取全部线路，逐条再试（自动换线，避免用户手点）
    let lines = [];
    try {
      lines = extractLines(await this.get(p.post));
    } catch (e) {
      if (!cur.token) return { parse: 0, url: '', msg: '读取影片页失败：' + str(e && (e.message || e)) };
    }

    const tried = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (cur.token && l.token === cur.token) continue;
      tried.push(l.name);
      let r = null;
      try { r = await this.buildFor(l, p.post); } catch (e) { }
      if (r) {
        return {
          parse: 0, url: r.url, header: r.header,
          msg: (cur.token ? '原线路不可用，已自动切换到 ' : '已切换到 ') + l.name
        };
      }
      if (tried.length >= 4) break; // 最多再试 4 条，避免太久
    }

    // 全都不通：交给 WebView 嗅探第一个托管页，并说明原因
    let embedUrl = '';
    try {
      const e2 = await this.resolveEmbed(cur.token && cur.rtype ? cur : (lines[0] || cur));
      embedUrl = e2.embedUrl || '';
    } catch (e) { }

    return {
      parse: 1,
      url: embedUrl || cur.url,
      header: { 'User-Agent': ua, 'Referer': ROOT + '/' },
      msg: tried.length
        ? '试过 ' + Math.min(tried.length, 4) + ' 条线路，媒体分片在你的网络上都连不上（' + tried.slice(0, 4).join('/') +
          '）。这些线路的视频存在第三方 CDN 上，需要代理才能访问。'
        : '没有可用的播放地址，已改用网页嗅探'
    };
  }
}

