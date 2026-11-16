// FongMi / CatVod QuickJS - GGJAV
// GGJAV uses server-side HTML pages plus an embedded HLS player.
// Playback is refreshed on every playerContent call; only the site's own GGJAV HLS line is exposed.
import { Spider } from 'catvod';

const ROOT = 'https://ggjav.com';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';
const SC_ROOT = 'https://www.subtitlecat.com';
const SC_CACHE = {};

const CLASSES = [
  { type_id: 'home', type_name: '推薦' },
  { type_id: 'censored', type_name: '有碼AV' },
  { type_id: 'uncensored', type_name: '無碼AV' },
  { type_id: 'amateur', type_name: '素人AV' },
  { type_id: 'chinese', type_name: '中文字幕' },
  { type_id: 'europe', type_name: '歐美' },
  { type_id: 'cartoon', type_name: '動漫' }
];

const str = (x) => x == null ? '' : String(x);
function decode(s) {
  return str(s).replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&nbsp;/gi, ' ');
}
function clean(s) { return decode(str(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim(); }
function abs(u, base) {
  const p = decode(u).trim();
  if (!p) return '';
  if (/^https?:\/\//i.test(p)) return p;
  if (/^\/\//.test(p)) return 'https:' + p;
  if (p[0] === '/') return (str(base).match(/^https?:\/\/[^/]+/) || [ROOT])[0] + p;
  return str(base).replace(/[?#][\s\S]*$/, '').replace(/\/[^/]*$/, '/') + p;
}
function attr(tag, name) {
  const m = new RegExp('\\b' + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", 'i').exec(str(tag));
  return m ? decode(m[1] || m[2] || m[3] || '') : '';
}
function codeOf(s) {
  const m = /([A-Z]{2,6})[-_ ]?(\d{2,5})/i.exec(str(s));
  return m ? m[1].toUpperCase() + '-' + m[2] : '';
}
function exactCode(code, text) {
  return new RegExp('(^|[^A-Z0-9])' + code.replace('-', '[-_ ]?') + '([^0-9]|$)', 'i').test(str(text));
}
function scTitle(html) {
  const m = /<meta[^>]+property\s*=\s*["']og:title["'][^>]*content\s*=\s*["']([^"']+)/i.exec(str(html))
    || /<title[^>]*>([\s\S]*?)<\/title>/i.exec(str(html))
    || /<h2[^>]*class\s*=\s*["'][^"']*title_text[^"']*["'][^>]*>([\s\S]*?)<\/h2>/i.exec(str(html));
  return m ? clean(m[1]) : '';
}

async function findSubs(net, hint) {
  const code = codeOf(hint);
  if (!code || !net || !net.req) return [];
  if (SC_CACHE[code] && Date.now() - SC_CACHE[code].at < 600000) return SC_CACHE[code].subs;
  const get = async (url) => {
    try {
      const r = await net.req(url, { headers: { 'User-Agent': DEFAULT_UA, 'Accept': 'text/html,*/*' }, timeout: 9000, callTimeout: 13000 });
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
      if (link && !pages.includes(link[1])) pages.push(link[1]);
    }
    for (const page of pages.slice(0, 2)) {
      const detail = await get(SC_ROOT + '/' + page);
      if (!exactCode(code, scTitle(detail))) continue;
      const rs = /href="([^"]+\.srt)"/g;
      let pick = '', sm;
      while ((sm = rs.exec(detail)) !== null) {
        if (!exactCode(code, sm[1])) continue;
        if (/-zh-CN\.srt$/i.test(sm[1])) { pick = sm[1]; break; }
        if (!pick && /-zh-TW\.srt$/i.test(sm[1])) pick = sm[1];
      }
      if (!pick) continue;
      const href = pick.replace(/&amp;/g, '&');
      const url = (SC_ROOT + (href[0] === '/' ? '' : '/') + href).replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/ /g, '%20');
      let label = href.replace(/^\//, '').replace(/^subs\/\d+\//, '').replace(/-zh-(?:CN|TW)\.srt$/i, '');
      try { label = decodeURIComponent(label); } catch (e) { }
      out.push({ url, name: ('中字 · ' + label).slice(0, 60), lang: 'zh-CN', format: 'application/x-subrip', flag: 4 });
    }
  } catch (e) { }
  SC_CACHE[code] = { at: Date.now(), subs: out };
  return out;
}

function parseCards(html, ref) {
  const out = [], seen = {};
  const re = /<div\b[^>]*class\s*=\s*["'][^"']*\bitem\b[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<div\b[^>]*class\s*=\s*["'][^"']*\bitem\b|<footer|$ /gi;
  let m;
  while ((m = re.exec(str(html))) !== null) {
    const part = m[1];
    const link = /<a\b[^>]*class\s*=\s*["'][^"']*item_thumb[^"']*["'][^>]*href\s*=\s*["']([^"']+)["']/i.exec(part);
    if (!link) continue;
    const idm = /[?&]id=(\d+)/i.exec(link[1]);
    if (!idm || seen[idm[1]]) continue;
    const image = /<img\b[^>]*>/i.exec(part);
    const pic = image ? (attr(image[0], 'src') || attr(image[0], 'data-src')) : '';
    const title = clean((/<div\b[^>]*class\s*=\s*["'][^"']*item_title[^"']*["'][^>]*>[\s\S]*?<a\b[^>]*>([\s\S]*?)<\/a>/i.exec(part) || [])[1]) || (image ? attr(image[0], 'alt') : '') || ('GGJAV #' + idm[1]);
    // 首页含原生广告卡片，不能混入影片列表。
    if (/广告|廣告|ad\]|sponsor/i.test(title) || /fluxtrck|bit\.ly|porn/i.test(link[1])) continue;
    seen[idm[1]] = 1;
    out.push({ vod_id: ROOT + '/main/video?id=' + idm[1], vod_name: title.slice(0, 190), vod_pic: abs(pic, ref), vod_remarks: '' });
  }
  return out;
}

// QuickJS 没有 Node Buffer；必须纯 JS 解 Base64，否则 Android 实机线路会全部为空。
function b64decode(s) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let acc = 0, bits = 0, out = '';
  for (let i = 0; i < str(s).length; i++) {
    const c = str(s).charAt(i);
    if (c === '=') break;
    const v = alphabet.indexOf(c);
    if (v < 0) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((acc >> bits) & 255);
      acc &= (1 << bits) - 1;
    }
  }
  return out;
}

function decodeLinks(html) {
  const m = /var\s+l\s*=\s*"([^"]+)"/.exec(str(html));
  if (!m) return {};
  try {
    const encoded = b64decode(m[1]);
    let json = '';
    for (let i = 0; i < encoded.length; i++) json += String.fromCharCode(encoded.charCodeAt(i) - 0x58);
    return JSON.parse(json);
  } catch (e) { return {}; }
}

export default class GGJAV extends Spider {
  getUA() { try { return this.net.getUserAgent() || DEFAULT_UA; } catch (e) { return DEFAULT_UA; } }

  async get(url) {
    const r = await this.net.req(url, { headers: { 'User-Agent': this.getUA(), 'Accept': ACCEPT_HTML, 'Referer': ROOT + '/' }, timeout: 15000, callTimeout: 20000 });
    const code = Number(r && r.code) || 0;
    const body = str(r && r.content);
    if (code < 200 || code >= 400 || !body) throw Error('HTTP ' + code);
    return body;
  }

  homeContent() { return { class: CLASSES }; }
  async homeVideoContent() { const r = await this.categoryContent('home', '1'); return { list: r.list || [] }; }
  action(action) { return str(action) === 'verify' ? { web: { url: ROOT + '/home/', mode: 'view' } } : { msg: '未知操作' }; }

  async categoryContent(tid, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const path = tid === 'home' ? '/home/' : '/main/' + tid + (page > 1 ? '?page=' + page : '');
    const url = ROOT + path;
    try {
      const html = await this.get(url);
      const list = parseCards(html, url);
      return { list, page, pagecount: list.length ? page + 1 : page, limit: list.length, total: 0 };
    } catch (e) {
      return { list: [{ vod_id: 'diag:list', vod_name: '诊断：列表请求失败', vod_content: 'URL：' + url + '\n错误：' + str(e && (e.message || e)) }], page, pagecount: page, limit: 1, total: 1 };
    }
  }

  async searchContent(key, quick, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const url = ROOT + '/main/search?string=' + encodeURIComponent(str(key)) + (page > 1 ? '&page=' + page : '');
    try {
      const html = await this.get(url);
      const list = parseCards(html, url);
      return { list, page, pagecount: list.length ? page + 1 : page, limit: list.length, total: 0 };
    } catch (e) {
      return { list: [{ vod_id: 'diag:search', vod_name: '诊断：搜索请求失败', vod_content: 'URL：' + url + '\n错误：' + str(e && (e.message || e)) }], page, pagecount: page, limit: 1, total: 1 };
    }
  }

  async detailContent(ids) {
    const list = [];
    for (const id of ids || []) {
      if (!/^https?:\/\/ggjav\.com\/main\/video\?id=\d+/i.test(str(id))) continue;
      let html;
      try { html = await this.get(id); } catch (e) { list.push({ vod_id: id, vod_name: '详情读取失败', vod_content: str(e), vod_play_from: '', vod_play_url: '' }); continue; }
      const name = clean((/<h2[^>]*class\s*=\s*["'][^"']*title_text[^"']*["'][^>]*>([\s\S]*?)<\/h2>/i.exec(html) || [])[1]) || scTitle(html);
      const pic = abs((/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)/i.exec(html) || [])[1], id);
      const links = decodeLinks(html);
      const from = [], play = [];
      // 页面会动态下发多条线路；排除空值和明确的广告/推广线路，保留真实播放器线路。
      const blocked = /^(?:embedrise|gounlimited|porn87|asianclub|youjizz|openload|rapid)$/i;
      const keys = ['ggjav'].concat(Object.keys(links).filter(k => k !== 'ggjav'));
      for (const key of keys) {
        const value = Array.isArray(links[key]) ? links[key][0] : '';
        if (!value || blocked.test(key)) continue;
        if (!/^https?:\/\//i.test(value)) continue;
        from.push(key.toUpperCase());
        // poster 是嵌入页展示参数，未编码时会让部分 HTTP 客户端把嵌套 https:// 解析成 400；播放只保留 u。
        const playable = value.replace(/&poster=[\s\S]*$/i, '');
        play.push('播放$' + playable);
      }
      const content = name ? '片名：' + name + '\n已识别线路：' + from.join('、') : '已识别 GGJAV 播放线路';
      list.push({ vod_id: id, vod_name: name || 'GGJAV', vod_pic: pic, vod_content: content, vod_play_from: from.join('$$$'), vod_play_url: play.join('$$$') });
    }
    return { list };
  }

  async playerContent(flag, id) {
    const pageUrl = str(id);
    let html;
    try { html = await this.get(pageUrl); } catch (e) { return { parse: 1, url: pageUrl, msg: '播放器页读取失败：' + str(e) }; }
    const media = (/<video\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(html) || [])[1]
      || (/(?:var\s+videoSrc|videoSrc)\s*=\s*["']([^"']+)["']/i.exec(html) || [])[1]
      || (/(https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*)/i.exec(html) || [])[1];
    if (!media) return { parse: 1, url: pageUrl, msg: '播放器页没有找到 HLS 地址，已交给 WebView 嗅探' };
    const url = abs(media, pageUrl).replace(/ /g, '%20');
    const subs = await findSubs(this.net, scTitle(html) + ' ' + pageUrl);
    const r = await this.net.req(url, { headers: { 'User-Agent': this.getUA(), 'Referer': ROOT + '/' }, timeout: 12000, callTimeout: 16000 });
    const body = str(r && r.content);
    if (Number(r && r.code) >= 200 && Number(r && r.code) < 400 && /#EXTM3U/i.test(body)) {
      return { parse: 0, url, header: { 'User-Agent': this.getUA(), 'Referer': ROOT + '/' }, format: 'application/x-mpegURL', subs };
    }
    return { parse: 1, url: pageUrl, header: { 'User-Agent': this.getUA(), 'Referer': ROOT + '/' }, subs, msg: 'HLS 清单请求失败，已交给 WebView 嗅探' };
  }
}
