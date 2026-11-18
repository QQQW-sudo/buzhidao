// FongMi / CatVod QuickJS - SupJav
// 修复版 2026-11-18：按 CatVod 当前官方 QuickJS API 实现。
// CF 验证请点列表中的“打开站点验证”，完成后返回刷新；不绕过人机验证。
// Cookie 与验证必须使用同一设备、网络和 User-Agent。
// 离线回归测试不等于真实站点的列表/播放端到端验证。
import { Spider } from 'catvod';

const ROOT = 'https://supjav.com';
const LANG = '/zh';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';
const SC_ROOT = 'https://www.subtitlecat.com';
const SC_CACHE = {};

const CLASSES = [
  { type_id: 'home', type_name: '推薦' },
  { type_id: 'popular', type_name: '熱門' },
  { type_id: 'censored-jav', type_name: '有碼' },
  { type_id: 'uncensored-jav', type_name: '無碼' },
  { type_id: 'amateur', type_name: '素人' },
  { type_id: 'chinese-subtitles', type_name: '中文字幕' },
  { type_id: 'reducing-mosaic', type_name: '破解' },
  { type_id: 'english-subtitles', type_name: '英文字幕' }
];

const str = (x) => (x == null ? '' : String(x));
function decode(s) {
  return str(s).replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"')
    .replace(/&#(?:39|0*39);|&apos;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
}
function clean(s) {
  return decode(str(s).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ').trim();
}
function attr(tag, name) {
  const m = new RegExp('(?:^|\\s)' + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", 'i').exec(str(tag));
  return m ? decode(m[1] || m[2] || m[3] || '') : '';
}
function abs(u, base) {
  const p = decode(u).trim();
  if (!p) return '';
  try {
    const url = new URL(p, base || ROOT + '/');
    return /^https?:$/.test(url.protocol) ? url.href : '';
  } catch (e) { return ''; }
}
function origin(url) {
  try { return new URL(url).origin; } catch (e) { return ''; }
}
function headerOf(headers, name) {
  if (typeof headers === 'string') {
    try { headers = JSON.parse(headers); } catch (e) { return ''; }
  }
  for (const k of Object.keys(headers || {})) {
    if (k.toLowerCase() === name.toLowerCase()) {
      return Array.isArray(headers[k]) ? str(headers[k][0]) : str(headers[k]);
    }
  }
  return '';
}
function safeLabel(value) { return clean(value).replace(/\$/g, '＄').replace(/#/g, '＃'); }
function errorText(value) {
  return str(value).replace(/https?:\/\/[^\s"'<>]+/gi, (u) => origin(u) + '/…')
    .replace(/(cf_clearance|cookie|authorization)\s*[:=]\s*[^\s,]+/gi, '$1=[已隐藏]').slice(0, 600);
}
function positivePage(value) { const n = Number(value); return Number.isFinite(n) ? Math.max(1, Math.floor(n)) : 1; }
function pageResult(list, page, html) {
  const next = /\brel\s*=\s*["']next["']|class\s*=\s*["'][^"']*\bnext\b/i.test(html);
  return { list: list, page: page, pagecount: next ? page + 1 : page, limit: list.length };
}
function codeOf(s) {
  const m = /([A-Z]{2,6})[-_ ]?(\d{2,5})/.exec(str(s).toUpperCase());
  return m ? m[1] + '-' + m[2] : '';
}
function exactCode(code, text) {
  return new RegExp('(^|[^A-Z0-9])' + code.replace('-', '[-_ ]?') + '([^0-9]|$)', 'i').test(str(text));
}

/* ---------- subtitlecat（按番号，严格匹配，flag=4 不自动挂） ---------- */
async function findSubs(net, hint) {
  const code = codeOf(hint);
  if (!code || !net || !net.req) return [];
  if (SC_CACHE[code] && Date.now() - SC_CACHE[code].at < 600000) return SC_CACHE[code].subs;
  const get = async (u) => {
    try {
      const r = await net.req(u, { headers: { 'User-Agent': DEFAULT_UA, 'Accept': 'text/html,*/*' }, timeout: 9000, callTimeout: 13000 });
      const c = Number(r && r.code) || 0;
      return c >= 200 && c < 400 ? str(r.content) : '';
    } catch (e) { return ''; }
  };
  const out = [];
  try {
    const list = await get(SC_ROOT + '/index.php?search=' + encodeURIComponent(code));
    const pages = [];
    const rows = /<tr[^>]*>([\s\S]*?)<\/tr>/g;
    let m;
    while ((m = rows.exec(list)) !== null) {
      const text = m[1].replace(/<[^>]+>/g, ' ');
      if (!exactCode(code, text)) continue;
      const link = /href="(subs\/[^" ]+\.html)"/.exec(m[1]);
      if (link && pages.indexOf(link[1]) < 0) pages.push(link[1]);
    }
    for (let i = 0; i < pages.length && out.length < 2; i++) {
      const d = await get(SC_ROOT + '/' + pages[i]);
      if (!exactCode(code, clean(d))) continue;
      let pick = '';
      const rs = /href="([^"]+\.srt)"/g;
      let sm;
      while ((sm = rs.exec(d)) !== null) {
        if (!exactCode(code, sm[1])) continue;
        if (/-zh-CN\.srt$/i.test(sm[1])) { pick = sm[1]; break; }
        if (!pick && /-zh-TW\.srt$/i.test(sm[1])) pick = sm[1];
      }
      if (!pick) continue;
      const href = pick.replace(/&amp;/g, '&');
      const url = (SC_ROOT + (href.charAt(0) === '/' ? '' : '/') + href).replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/ /g, '%20');
      let label = href.replace(/^\//, '').replace(/^subs\/\d+\//, '').replace(/-zh-(?:CN|TW)\.srt$/i, '');
      try { label = decodeURIComponent(label); } catch (e) { }
      out.push({ url: url, name: ('中字 · ' + label).slice(0, 60), lang: 'zh-CN', format: 'application/x-subrip', flag: 4 });
    }
  } catch (e) { }
  SC_CACHE[code] = { at: Date.now(), subs: out };
  return out;
}

/* ---------- Dean Edwards packer 解包（纯 JS，QuickJS 可用） ---------- */
function parseJsLiteral(src, start) {
  const q = src.charAt(start);
  if (q !== "'" && q !== '"') return null;
  let i = start + 1, out = '';
  while (i < src.length) {
    const c = src.charAt(i++);
    if (c === q) return { value: out, end: i };
    if (c !== '\\') { out += c; continue; }
    if (i >= src.length) return null;
    const d = src.charAt(i++);
    if (d === 'n') out += '\n';
    else if (d === 'r') out += '\r';
    else if (d === 't') out += '\t';
    else if (d === 'x') { const h = src.slice(i, i + 2); if (/^[\da-f]{2}$/i.test(h)) { out += String.fromCharCode(parseInt(h, 16)); i += 2; } else out += 'x'; }
    else if (d === 'u') { const h = src.slice(i, i + 4); if (/^[\da-f]{4}$/i.test(h)) { out += String.fromCharCode(parseInt(h, 16)); i += 4; } else out += 'u'; }
    else out += d;
  }
  return null;
}
function baseWord(n, radix) {
  const chars = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  if (n === 0) return '0';
  let o = '';
  while (n > 0) { o = chars.charAt(n % radix) + o; n = Math.floor(n / radix); }
  return o;
}
function unpack(text) {
  const out = [];
  const re = /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[\w$]+\s*\)/g;
  let m;
  while ((m = re.exec(str(text))) !== null) {
    const region = str(text).slice(m.index, Math.min(str(text).length, m.index + 400000));
    const tail = /return\s+p\s*\}\s*\(\s*/.exec(region);
    if (!tail) continue;
    let cur = m.index + tail.index + tail[0].length;
    const pl = parseJsLiteral(str(text), cur);
    if (!pl) continue;
    cur = pl.end;
    const args = /^\s*,\s*(\d{1,2})\s*,\s*(\d{1,5})\s*,\s*/.exec(str(text).slice(cur, cur + 80));
    if (!args) continue;
    const radix = Number(args[1]), count = Number(args[2]);
    cur += args[0].length;
    const dl = parseJsLiteral(str(text), cur);
    if (!dl) continue;
    if (!/^\s*\.split\s*\(\s*['"]\|['"]\s*\)/.test(str(text).slice(dl.end, dl.end + 40))) continue;
    const dict = dl.value.split('|');
    out.push(pl.value.replace(/\b[0-9a-zA-Z]+\b/g, (t) => {
      if (radix < 2 || radix > 62 || count > 20000) return t;
      const chars = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
      let idx = 0;
      for (let j = 0; j < t.length; j++) {
        const digit = chars.indexOf(t.charAt(j));
        if (digit < 0 || digit >= radix) return t;
        idx = idx * radix + digit;
      }
      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= count) return t;
      if (baseWord(idx, radix) !== t) return t;
      return dict[idx] || t;
    }));
    re.lastIndex = dl.end;
  }
  return out.join('\n');
}

function parseMaster(text, masterUrl) {
  const lines = str(text).split(/\r?\n/), list = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^#EXT-X-STREAM-INF:/i.test(lines[i].trim())) continue;
    let next = '';
    for (let j = i + 1; j < lines.length; j++) {
      const s = lines[j].trim();
      if (!s) continue;
      if (/^#EXT-X-STREAM-INF:/i.test(s)) break;
      if (s.charAt(0) === '#') continue;
      next = s; break;
    }
    if (!next) continue;
    const res = /RESOLUTION\s*=\s*(\d+)x(\d+)/i.exec(lines[i]);
    const bw = /(?:AVERAGE-)?BANDWIDTH\s*=\s*(\d+)/i.exec(lines[i]);
    list.push({ n: res ? res[2] + 'P' : (bw ? Math.round(Number(bw[1]) / 1000) + ' kbps' : '線路'), v: abs(next, masterUrl), h: res ? Number(res[2]) : 0 });
  }
  list.sort((a, b) => b.h - a.h);
  return list;
}
function mediaUrls(html, base) {
  const source = (str(html) + '\n' + unpack(html)).replace(/\\\//g, '/')
    .replace(/\\u0026|\\x26/gi, '&');
  const decoded = decode(source), out = [];
  const add = (value) => { const u = abs(value, base); if (u && out.indexOf(u) < 0) out.push(u); };
  const re = /https?:\/\/[^\s"'<>\\]+?\.m3u8[^\s"'<>\\]*/gi;
  let m;
  while ((m = re.exec(decoded)) !== null) add(m[0]);
  const relative = /(?:file|src)\s*[:=]\s*["']([^"'<>]+\.m3u8[^"'<>]*)["']/gi;
  while ((m = relative.exec(decoded)) !== null) add(m[1]);
  return out;
}

function isChallenge(html) {
  const src = str(html);
  // 正常页面也会带 /cdn-cgi/challenge-platform/scripts/jsd/main.js，不能用它判断
  const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(src) || [])[1] || '';
  if (/Just a moment|请稍候|Attention Required|Checking your browser|Verifying you are human/i.test(title)) return true;
  return /cf-browser-verification|id=["']challenge-form["']|window\._cf_chl_opt/i.test(src);
}

/* ---------- 列表卡片 ---------- */
function parseCards(html, ref) {
  const src = str(html), out = [], seen = {}, starts = [];
  const tags = /<(?:div|article)\b[^>]*>/gi;
  let m;
  while ((m = tags.exec(src)) !== null) {
    const cls = attr(m[0], 'class').split(/\s+/);
    if (cls.indexOf('post') >= 0 || cls.indexOf('type-post') >= 0) starts.push(m.index);
  }
  for (let i = 0; i < starts.length; i++) {
    const part = src.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : src.length);
    const anchors = /<a\b[^>]*>/gi;
    let a, id = '', first = '';
    while ((a = anchors.exec(part)) !== null) {
      const href = abs(attr(a[0], 'href'), ref);
      const match = /^https:\/\/(?:www\.)?supjav\.com\/(?:zh\/)?(\d+)\.html(?:[?#]|$)/i.exec(href);
      if (match) { id = match[1]; first = a[0]; break; }
    }
    if (!id || seen[id]) continue;
    const img = /<img\b[^>]*>/i.exec(part);
    const pic = img ? abs(attr(img[0], 'data-src') || attr(img[0], 'data-original') || attr(img[0], 'src'), ref) : '';
    let title = clean(attr(first, 'title'));
    if (!title) {
      const heading = /<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>/i.exec(part);
      if (heading) title = clean(heading[1]);
    }
    if (!title && img) title = clean(attr(img[0], 'alt'));
    const meta = /<div\b[^>]*class\s*=\s*["'][^"']*\bmeta\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(part);
    seen[id] = 1;
    out.push({ vod_id: ROOT + LANG + '/' + id + '.html', vod_name: (title || ('SupJav #' + id)).slice(0, 190), vod_pic: pic, vod_remarks: meta ? clean(meta[1]).slice(0, 40) : '' });
  }
  return out;
}

export default class SupJav extends Spider {
  getUA() {
    try {
      const ua = this.net.getUserAgent();
      if (ua) return ua;
    } catch (e) { }
    return DEFAULT_UA;
  }

  /* Cookie 必须按请求的实际域名取，禁止将主站凭据发给第三方播放器。 */
  cookieOf(url) {
    let live = '';
    try { live = str(this.net.getCookie(url || ROOT + '/')); } catch (e) { }
    if (/[\r\n]/.test(live)) live = '';
    if (origin(url || ROOT) !== ROOT || /(?:^|;\s*)cf_clearance=/.test(live)) return live;
    try {
      const saved = this.local.get('cf');
      if (typeof saved === 'string' && /^cf_clearance=[^;\r\n]+$/.test(saved)) {
        return live ? live + '; ' + saved : saved;
      }
    } catch (e) { }
    return live;
  }

  saveCookie(value) {
    // net.setCookie 只接受一笔 Set-Cookie，不能传整串 Cookie 请求头。
    const v = str(value).replace(/^cookie\s*:\s*/i, '').trim();
    if (/[\r\n]/.test(v)) return false;
    const m = /(?:^|;\s*)(cf_clearance=[^;\s]+)/.exec(v);
    if (!m) return false;
    let saved = false;
    try { saved = this.net.setCookie(ROOT + '/', m[1] + '; Path=/; Secure') === true; } catch (e) { }
    try { this.local.set('cf', m[1]); saved = true; } catch (e) { }
    return saved;
  }

  verificationWeb() {
    // 使用官方 action 返回 web 入口，让宿主处理启动和 Cookie 完成条件。
    return { url: ROOT + LANG + '/', cookie: [{ keys: ['cf_clearance'] }] };
  }

  toolCards() {
    return [
      ['verify', '打开站点验证', '在 App 内完成验证后返回刷新'],
      ['cookie', '手动保存验证 Cookie', '仅同设备、同网络、同 User-Agent 有效'],
      ['diagnostic', '查看接口诊断', '显示完整错误，不显示 Cookie']
    ].map((v) => ({ vod_id: 'diag:' + v[0], vod_name: v[1], vod_remarks: v[2], action: v[0], style: { type: 'list' } }));
  }

  failed(kind, url, error, page) {
    const message = errorText(error && (error.message || error));
    this.lastError = 'URL：' + url + '\n' + message;
    const list = this.toolCards();
    list.unshift({ vod_id: 'diag:' + kind, vod_name: '诊断：' + kind + '失败（点此查看）', vod_remarks: message.slice(0, 120), action: 'diagnostic', style: { type: 'list' } });
    return { list: list, page: page, pagecount: page, limit: list.length, msg: '请求未完成，请查看诊断或打开站点验证' };
  }

  async askCookie() {
    const ret = await this.dialog({
      title: 'SupJav 验证 Cookie',
      message: '优先使用“打开站点验证”。手动值只保存在本机；不要发送到聊天。电脑上取得的 Cookie 可能因网络或 UA 不同而失效。',
      inputs: [{ name: 'cf', label: 'cf_clearance=…', type: 'text', required: true }],
      buttons: [{ id: 'save', label: '保存' }, { id: 'cancel', label: '取消', validate: [] }]
    });
    return !!(ret && ret.button === 'save' && ret.values && this.saveCookie(ret.values.cf));
  }

  async requestPage(url, referer, extraHeaders) {
    let target = abs(url, ROOT + '/');
    if (!target) throw Error('无效的请求地址');
    let ref = referer || ROOT + LANG + '/';
    const visited = {};
    for (let i = 0; i < 7; i++) {
      if (visited[target]) throw Error('重定向循环');
      visited[target] = true;
      const headers = { 'User-Agent': this.getUA(), 'Accept': extraHeaders && extraHeaders.Accept || ACCEPT_HTML, 'Accept-Language': 'zh-CN,zh;q=0.9', 'Referer': ref };
      if (extraHeaders && extraHeaders.Origin) headers.Origin = extraHeaders.Origin;
      const ck = this.cookieOf(target);
      if (ck) headers.Cookie = ck;
      const r = await this.net.req(target, { headers: headers, cookie: true, redirect: 0, timeout: 12000, callTimeout: 15000 });
      if (!r || r.error) throw Error('网络请求失败：' + errorText(r && r.error || '无响应') + '（请检查代理、DNS、证书和网络连接）');
      const code = Number(r.code) || 0;
      const body = str(r.content);
      if (isChallenge(body)) throw Error('Cloudflare 人机验证未通过（HTTP ' + code + '）。请点“打开站点验证”，在 App 内完成后返回刷新；Cookie 存在不代表验证有效。');
      if ([301, 302, 303, 307, 308].indexOf(code) >= 0) {
        const next = abs(headerOf(r.headers, 'location'), target);
        if (!next) throw Error('HTTP ' + code + ' 缺少有效跳转地址');
        // HLS 探测须始终沿用播放器页 Referer，与返回给播放器的头保持一致。
        if (!extraHeaders) ref = origin(target) === origin(next) ? target : origin(target) + '/';
        target = next;
        continue;
      }
      if (code < 200 || code >= 300) throw Error('HTTP ' + code + (code === 429 ? '：请求过于频繁，请稍后再试' : '：站点拒绝请求或服务异常'));
      if (!body) throw Error('HTTP ' + code + ' 返回空内容');
      return { body: body, url: target, code: code };
    }
    throw Error('重定向次数过多');
  }

  async get(url, referer) { return (await this.requestPage(url, referer)).body; }

  homeContent() { return { class: CLASSES.concat([{ type_id: 'tools', type_name: '验证/诊断' }]) }; }
  async homeVideoContent() { const r = await this.categoryContent('home', '1'); return { list: r.list || [], msg: r.msg || '' }; }

  async action(value) {
    const cmd = str(value);
    if (cmd === 'verify') return { web: this.verificationWeb(), msg: '完成验证后返回刷新列表' };
    if (cmd === 'cookie') {
      try { return { msg: await this.askCookie() ? 'Cookie 已保存，请刷新列表' : '未保存：已取消或格式不正确' }; }
      catch (e) { return { msg: '当前宿主不支持 Cookie 表单，请更新 App 或使用打开站点验证' }; }
    }
    if (cmd === 'diagnostic') {
      const message = this.lastError || '尚无错误记录。请先刷新列表；验证成功后也需返回刷新。';
      try { await this.dialog({ title: 'SupJav 接口诊断', message: message, copyable: true }); } catch (e) { }
      return { msg: message };
    }
    return { msg: '未知操作' };
  }

  listUrl(tid, page) {
    const t = str(tid) || 'home';
    let base;
    if (t === 'home') base = ROOT + LANG;
    else if (t === 'popular') base = ROOT + LANG + '/popular';
    else base = ROOT + LANG + '/category/' + encodeURIComponent(t);
    return base + (page > 1 ? '/page/' + page : '') + '/';
  }

  async categoryContent(tid, pg) {
    const page = positivePage(pg);
    if (tid === 'tools') return { list: this.toolCards(), page: 1, pagecount: 1, limit: 3 };
    const url = this.listUrl(tid, page);
    try {
      const html = await this.get(url);
      const list = parseCards(html, url);
      if (list.length || page > 1) return pageResult(list, page, html);
      return this.failed('列表', url, 'HTTP 200 但未识别到列表，HTML 长度：' + html.length, page);
    } catch (e) { return this.failed('列表', url, e, page); }
  }

  async searchContent(key, quick, pg) {
    const page = positivePage(pg);
    const kw = str(key).trim();
    if (!kw) return pageResult([], page, '');
    const url = ROOT + LANG + '/' + (page > 1 ? 'page/' + page + '/' : '') + '?s=' + encodeURIComponent(kw);
    try {
      const html = await this.get(url);
      return pageResult(parseCards(html, url), page, html);
    } catch (e) { return this.failed('搜索', url, e, page); }
  }

  async detailContent(ids) {
    const out = [];
    const requested = Array.isArray(ids) ? ids : [ids];
    for (let k = 0; k < requested.length; k++) {
      const id = str(requested[k]);
      if (/^diag:/.test(id)) {
        out.push({ vod_id: id, vod_name: 'SupJav 接口诊断', vod_content: (this.lastError || '请返回列表，点击“打开站点验证”，完成后刷新。') + '\n如验证仍失败，请核对 App WebView、网络/代理与系统时间。', vod_play_from: '', vod_play_url: '' });
        continue;
      }
      if (!/^https:\/\/supjav\.com\/zh\/\d+\.html$/i.test(id)) continue;
      let html;
      try { html = await this.get(id); } catch (e) {
        out.push({ vod_id: id, vod_name: '详情读取失败', vod_content: str(e && (e.message || e)), vod_play_from: '', vod_play_url: '' });
        continue;
      }
      const name = clean((/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html) || [])[1]) || ('SupJav ' + id);
      const pic = abs(
        (/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)/i.exec(html) || [])[1]
        || (/id=["']player-wrap["'][^>]*background-image\s*:\s*url\((['"]?)([^)'"]+)\1\)/i.exec(html) || [])[2]
        || (/<img\b[^>]*src=["'](https:\/\/img\.supjav\.com\/[^"']+)/i.exec(html) || [])[1]
      , id);
      const views = clean((/<span\b[^>]*class\s*=\s*["'][^"']*views[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(html) || [])[1]);

      const from = [], play = [], seenLink = {}, seenName = {};
      const reSrv = /<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
      let m;
      while ((m = reSrv.exec(html)) !== null) {
        if (attr(m[2], 'class').split(/\s+/).indexOf('btn-server') < 0) continue;
        const link = attr(m[2], 'data-link');
        if (!/^[0-9a-f]{32,512}$/i.test(link)) continue;
        if (seenLink[link]) continue;      // CD1/CD2 会重复同一批线路，按 data-link 去重
        seenLink[link] = 1;
        let label = safeLabel(m[3]) || ('线路' + (from.length + 1));
        seenName[label] = (seenName[label] || 0) + 1;
        if (seenName[label] > 1) label += ' ' + seenName[label];
        from.push(label);
        play.push('播放$' + link);
      }

      const content = [
        views ? '觀看：' + views : '',
        from.length ? '線路：' + from.join('、') : '未識別到播放線路',
        '播放地址每次重新解析（gateway → embed → m3u8）'
      ].filter(Boolean).join('\n');

      out.push({ vod_id: id, vod_name: name.slice(0, 190), vod_pic: pic, vod_content: content, vod_play_from: from.join('$$$'), vod_play_url: play.join('$$$') });
    }
    return { list: out };
  }

  async playerContent(flag, id) {
    const link = str(id).trim();
    if (!/^[0-9a-f]{32,512}$/i.test(link)) return { parse: 0, url: '', msg: '播放参数无效' };
    const gateway = 'https://lk1.supremejav.com/supjav.php?l=' + encodeURIComponent(link) + '&bg=';
    const fallback = (reason) => ({ parse: 1, jx: 0, url: gateway, header: { 'User-Agent': this.getUA(), 'Referer': ROOT + LANG + '/' }, msg: reason + '，交给 App 嗅探（不代表播放已成功）' });
    let result;
    try {
      result = await this.requestPage(gateway);
      const olid = (/(?:var|let|const)\s+OLID\s*=\s*['"]([0-9a-z]+)['"]/i.exec(result.body) || [])[1];
      if (olid) {
        const next = abs('supjav.php?c=' + encodeURIComponent(olid.split('').reverse().join('')), result.url);
        result = await this.requestPage(next, result.url);
      }
    } catch (e) { return fallback('解析页面请求失败：' + errorText(e && (e.message || e))); }

    // 同时支持明文/转义地址和 radix 62 packer，绝不 eval 远程代码。
    let found = mediaUrls(result.body, result.url);
    if (!found.length) {
      const frame = /<iframe\b[^>]*>/i.exec(result.body);
      const next = frame ? abs(attr(frame[0], 'src'), result.url) : '';
      if (next && next !== result.url) {
        try { result = await this.requestPage(next, result.url); found = mediaUrls(result.body, result.url); } catch (e) { }
      }
    }
    if (!found.length) return fallback('播放器里没找到播放列表');
    const header = { 'User-Agent': this.getUA(), 'Referer': result.url, 'Origin': origin(result.url) };
    const hint = clean((/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(result.body) || [])[1]);
    const subs = await findSubs(this.net, hint);
    for (let i = 0; i < Math.min(found.length, 3); i++) {
      const r = await this.probe(found[i], header);
      if (!r.ok) continue;
      const values = parseMaster(r.body, r.url);
      // 外置音轨/字幕的 master 不能拆成纯视频 variant，否则会无声。
      const external = /^#EXT-X-MEDIA:.*URI=/im.test(r.body);
      const url = external || !values.length ? r.url : (values.length === 1 ? values[0].v : { values: values.map((v) => ({ n: v.n, v: v.v })), position: 0 });
      return { parse: 0, jx: 0, url: url, header: header, format: 'application/x-mpegURL', subs: subs };
    }
    return fallback('已找到播放列表，但清单请求失败');
  }

  async probe(url, header) {
    try {
      const r = await this.requestPage(url, header && header.Referer, { Accept: '*/*', Origin: header && header.Origin });
      return { ok: /^\s*#EXTM3U\b/i.test(r.body), body: r.body, url: r.url };
    } catch (e) { return { ok: false, body: '', url: url }; }
  }
}
