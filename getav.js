// FongMi / CatVod QuickJS — GetAV (getav.co / getav.net) 接入
// 适配: FongMi 影视 5.8.7+ (Android) + QuickJS
//
// 2026-12-24 实测结论：
//  1) Next.js App Router + RSC 流式载荷（self.__next_f.push），整页正文可分片，必须先把所有 chunk 拼回。
//  2) 列表/搜索：载荷里的 "movies":[{id,title,localImg,date,durationFormatted,subtitleLanguages,...}]
//     分页信息同段："total","page","limit","totalPages"；同时保留 DOM 卡片兜底。
//     最新 /zh/latest?sort=uploadDate&page=N；热门 /zh/hot?page=N；有码 /zh/censored；无码 /zh/uncensored；
//     字幕 /zh/subtitle?type=refined|all|machine&page=N；4K /zh/4k；类型 /zh/genres/<id>?page=N。
//  3) 搜索：/zh/search?q=<urlencode>&page=N（分页有效）。
//  4) 详情：/zh/videos/<id小写>；载荷 "movie":{id,title,description,stars,genres,subtitles,videoSources,...}
//  5) 播放：movie.videoSources[] 每项 {type,url,priority,...}
//     url = https://static.worldstatic.com/cdn/assets/deliveries/v2/<token>/index.txt?t=..&e=..
//     这个 index.txt 是 #EXTM3U media playlist；#EXT-X-KEY 的 URI 与分片都是 /cdn/... 绝对路径（相对 m3u8 host）。
//     分片扩展名是 .woff2、key 是 .woff，但实际是 AES-128 加密的 MPEG-TS：
//     实测 key 16B、分片解密后首字节 0x47、188 对齐 → 直接用 parse:0，不需要本地代理。
//     key/分片不带 UA/Referer 也能取；每次播放在 playerContent 里重新抓详情页拿新地址。
//  6) 字幕：movie.subtitles[] 含多语言 VTT（source=refined / subtitlecat，language=zh/zhtw/zh-hk/en/...）。
//     filePath 在 static.worldstatic.com/subtitles/<ID>/...，直接塞进 subs；语言去重优先 refined。
//     format 用 text/vtt，flag 用 4（沿用项目约定，避免 SUBRIP 默认自动选中）。
import { Spider } from 'catvod';

const ROOT = 'https://getav.co';
const STATIC = 'https://static.worldstatic.com';
const LOCALE = '/zh';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14, Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';
const ACCEPT_LANG = 'zh-CN,zh;q=0.9,ja;q=0.8,en;q=0.7';

const CLASSES = [
  { type_id: 'latest', type_name: '最新影片' },
  { type_id: 'hot', type_name: '热门影片' },
  { type_id: 'censored', type_name: '有码影片' },
  { type_id: 'uncensored', type_name: '无码影片' },
  { type_id: 'subtitle', type_name: '精校字幕' },
  { type_id: 'subtitle-all', type_name: '全部字幕' },
  { type_id: 'subtitle-machine', type_name: '机翻字幕' },
  { type_id: '4k', type_name: '4K高清' },
  { type_id: 'genre:148', type_name: '内射' },
  { type_id: 'genre:1', type_name: '巨乳' },
  { type_id: 'genre:35', type_name: '已婚妇女' },
  { type_id: 'genre:24', type_name: '出轨' },
  { type_id: 'genre:250', type_name: '白天出轨' },
  { type_id: 'genre:43', type_name: '荡妇' },
  { type_id: 'genre:187', type_name: '熟女' },
  { type_id: 'genre:3', type_name: '多P' },
  { type_id: 'genre:18', type_name: '苗条' },
  { type_id: 'genre:229', type_name: '淫乱真实' },
  { type_id: 'genre:28', type_name: '口交' },
  { type_id: 'genre:16', type_name: '潮吹' },
  { type_id: 'genre:25', type_name: '剧情' },
  { type_id: 'genre:8', type_name: '乳交' },
  { type_id: 'genre:36', type_name: '女上位' },
  { type_id: 'genre:27', type_name: '花痴' },
  { type_id: 'genre:247', type_name: '企划' },
  { type_id: 'genre:59', type_name: '颜射' },
  { type_id: 'genre:601', type_name: '戏剧' },
  { type_id: 'genre:157', type_name: '4小时以上作品' },
  { type_id: 'diag', type_name: '診斷' }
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
  return decode(str(s).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function attr(tag, name) {
  const re = new RegExp('\\b' + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", 'i');
  const m = str(tag).match(re);
  return m ? decode(m[1] || m[2] || m[3] || '') : '';
}

function abs(u, base) {
  const s = str(u).trim().replace(/\\\//g, '/').replace(/&amp;/g, '&');
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (s.indexOf('//') === 0) return 'https:' + s;
  try { const p = new URL(s, base || ROOT + '/'); return /^https?:$/.test(p.protocol) ? p.href : ''; }
  catch (e) { return ''; }
}

function posPage(p) { const n = Number(p); return n > 0 && n < 100000 ? Math.floor(n) : 1; }

/* ---------- RSC 流式载荷拼接 ---------- */
function rscText(html) {
  const raw = str(html);
  const re = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
  const out = [];
  let m;
  while ((m = re.exec(raw)) !== null) {
    try { out.push(JSON.parse(m[1])); } catch (e) { }
  }
  return out.join('');
}

// 从 s[i] 开始扫到配对的 } / ]（字符串内的括号与转义不计）
function balancedEnd(s, i) {
  const open = s.charAt(i);
  if (open !== '{' && open !== '[') return -1;
  const close = open === '{' ? '}' : ']';
  let depth = 0, inStr = false, esc = false;
  for (let k = i; k < s.length; k++) {
    const c = s.charAt(k);
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === open) depth++;
    else if (c === close) { depth--; if (depth === 0) return k; }
  }
  return -1;
}

// 取 "key":{...} 或 "key":[...] 的 JSON 原文
function jsonAfter(text, key) {
  const s = str(text);
  const i = s.indexOf('"' + key + '":');
  if (i < 0) return '';
  let j = i + key.length + 3;
  while (j < s.length && /\s/.test(s.charAt(j))) j++;
  const c = s.charAt(j);
  if (c !== '{' && c !== '[') return '';
  const end = balancedEnd(s, j);
  return end > j ? s.slice(j, end + 1) : '';
}

function jsonParse(raw, fallback) {
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch (e) { return fallback; }
}

/* ---------- 图片 / 文案 ---------- */
function picOf(m) {
  const u = str(m && (m.img || m.localImg));
  if (!u) return '';
  return /^https?:\/\//i.test(u) ? u : STATIC + (u.charAt(0) === '/' ? u : '/' + u);
}

function hasChineseSub(m) {
  const arr = ((m && m.subtitleLanguages) || []).concat(((m && m.subtitles) || []).map((x) => x && x.language));
  for (let i = 0; i < arr.length; i++) {
    const l = str(arr[i]).toLowerCase();
    if (l === 'zh' || l === 'zhtw' || l === 'zh-hk' || l === 'zh-cn' || l === 'zh-tw') return true;
  }
  return false;
}

function durationOf(m) {
  const d = str(m && m.durationFormatted).replace(/\.\d+$/, '');
  if (d) return d;
  const sec = Number(m && m.durationSeconds) || 0;
  if (!sec) return '';
  const h = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), ss = sec % 60;
  const two = (n) => (n < 10 ? '0' + n : '' + n);
  return (h ? h + ':' : '') + two(mm) + ':' + two(ss);
}

function remarkOf(m) {
  const bits = [];
  if (hasChineseSub(m)) bits.push('中字');
  const d = durationOf(m);
  if (d) bits.push(d);
  return bits.join(' · ');
}

function slugOf(raw) {
  let s = str(raw).trim();
  const m = /\/videos\/([A-Za-z0-9_-]+)/.exec(s);
  if (m) return m[1].toLowerCase();
  s = s.replace(/^\/+|\/+$/g, '');
  if (/^[A-Za-z0-9_-]+$/.test(s)) return s.toLowerCase();
  return '';
}

function idToSlug(id) {
  return str(id).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/* ---------- 列表解析 ---------- */
function parseCards(html) {
  const out = [];
  const seen = {};
  const text = rscText(html);
  const movies = jsonParse(jsonAfter(text, 'movies'), []);
  for (let i = 0; i < movies.length; i++) {
    const m = movies[i] || {};
    const id = str(m.id);
    const slug = idToSlug(id);
    if (!slug || seen[slug]) continue;
    seen[slug] = 1;
    const title = clean(m.title) || id;
    out.push({
      vod_id: LOCALE + '/videos/' + slug,
      vod_name: title.slice(0, 190),
      vod_pic: picOf(m),
      vod_remarks: remarkOf(m)
    });
  }
  if (out.length) return out;

  // 兜底：DOM 卡片
  const raw = str(html);
  const re = /<a\b[^>]*href="(?:\/zh)?\/videos\/([A-Za-z0-9_-]+)"[^>]*>/g;
  const marks = [];
  let m;
  while ((m = re.exec(raw)) !== null) marks.push({ slug: m[1].toLowerCase(), at: m.index });
  for (let i = 0; i < marks.length; i++) {
    const slug = marks[i].slug;
    if (seen[slug]) continue;
    const end = i + 1 < marks.length ? marks[i + 1].at : Math.min(raw.length, marks[i].at + 2500);
    const part = raw.slice(marks[i].at, Math.min(end, marks[i].at + 2500));
    const img = /<img\b[^>]*>/i.exec(part);
    if (!img) continue;
    const pic = attr(img[0], 'src') || attr(img[0], 'data-src');
    if (!/^https?:\/\//i.test(pic)) continue;
    const title = clean(attr(img[0], 'alt')) || clean((/<h[23][^>]*>([\s\S]*?)<\/h[23]>/i.exec(part) || [])[1] || '');
    if (!title) continue;
    seen[slug] = 1;
    out.push({
      vod_id: LOCALE + '/videos/' + slug,
      vod_name: title.slice(0, 190),
      vod_pic: pic,
      vod_remarks: ''
    });
  }
  return out;
}

function pageInfoOf(html) {
  const text = rscText(html);
  const tp = /"totalPages":(\d+)/.exec(text);
  const tt = /"total":(\d+)/.exec(text);
  const lp = /"limit":(\d+)/.exec(text);
  return {
    pagecount: tp ? Math.max(1, Number(tp[1])) : 1,
    total: tt ? Number(tt[1]) : 0,
    limit: lp ? Number(lp[1]) : 0
  };
}

/* ---------- 详情解析 ---------- */
function parseMovie(html) {
  const text = rscText(html);
  let movie = jsonParse(jsonAfter(text, 'movie'), null);
  if (movie && typeof movie === 'object') return movie;

  // 兜底：逐字段取
  movie = {};
  const raw = str(html);
  movie.title = clean((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw) || [])[1] || '');
  movie.description = attr((/<meta[^>]*name\s*=\s*["']description["'][^>]*>/i.exec(raw) || [])[0] || '', 'content');
  movie.img = attr((/<meta[^>]*property\s*=\s*["']og:image["'][^>]*>/i.exec(raw) || [])[0] || '', 'content');
  movie.videoSources = jsonParse(jsonAfter(text, 'videoSources'), []);
  movie.subtitles = jsonParse(jsonAfter(text, 'subtitles'), []);
  movie.stars = jsonParse(jsonAfter(text, 'stars'), []);
  movie.genres = jsonParse(jsonAfter(text, 'genres'), []);
  return movie;
}

/* ---------- 线路 / 画质 ---------- */
function qualityOf(type) {
  const t = str(type).toLowerCase();
  if (t.indexOf('2160') >= 0 || t.indexOf('4k') >= 0) return { label: '4K', rank: 5 };
  if (t.indexOf('1080') >= 0 || t.indexOf('fhd') >= 0) return { label: '1080P', rank: 4 };
  if (t.indexOf('720') >= 0 || t.indexOf('hd') >= 0) return { label: '720P', rank: 3 };
  if (t.indexOf('480') >= 0 || t.indexOf('sd') >= 0) return { label: '480P', rank: 2 };
  if (t.indexOf('240') >= 0) return { label: '240P', rank: 1 };
  const m = /(\d{3,4})p/.exec(t);
  if (m) return { label: m[1] + 'P', rank: Number(m[1]) };
  return { label: '', rank: 0 };
}

function familyOf(type) {
  const t = str(type).toLowerCase();
  if (t.indexOf('uc') === 0 || t.indexOf('-uc') >= 0 || t.indexOf('crack') >= 0) return { label: '无码破解', rank: 0 };
  if (t.indexOf('cn') === 0 || t.indexOf('subtitle') >= 0) return { label: '中文字幕', rank: 1 };
  if (t.indexOf('4k') >= 0) return { label: '4K', rank: 2 };
  return { label: '原版', rank: 3 };
}

function sortedSources(movie) {
  const arr = ((movie && movie.videoSources) || []).filter((x) => x && x.url && /^https?:\/\//i.test(abs(x.url, STATIC + '/')));
  const list = arr.map((x, i) => {
    const fam = familyOf(x.type);
    const q = qualityOf(x.type);
    return { raw: x, i: i, fam: fam, q: q, priority: Number(x.priority) || 0 };
  });
  list.sort((a, b) =>
    (a.fam.rank - b.fam.rank) ||
    (b.q.rank - a.q.rank) ||
    (b.priority - a.priority) ||
    (a.i - b.i));
  return list;
}

/* ---------- 播放包装 ----------
 * 直接把 index.txt（media playlist）交给播放器时，部分设备的 ExoPlayer 会在准备阶段
 * 只认出音频轨，表现是“有声音没画面，拖回开头重载才有画面”。
 * 站点自己的播放器也是先生成 master playlist 再交给播放器；这里用几百字节的
 * data URI master 把 RESOLUTION / CODECS / BANDWIDTH 提前告诉播放器，
 * 子列表仍然是 static 上的 index.txt，key 与分片仍由播放器按媒体列表 URL 解析。
 */
function masterMeta(type) {
  const label = qualityOf(type).label;
  if (label === '4K') return { bandwidth: 15000000, resolution: '3840x2160', codecs: 'avc1.640033,mp4a.40.2' };
  if (label === '1080P') return { bandwidth: 6000000, resolution: '1920x1080', codecs: 'avc1.4d4028,mp4a.40.2' };
  if (label === '720P') return { bandwidth: 3000000, resolution: '1280x720', codecs: 'avc1.4d401f,mp4a.40.2' };
  if (label === '480P') return { bandwidth: 1000000, resolution: '854x480', codecs: 'avc1.4d401f,mp4a.40.2' };
  if (label === '240P') return { bandwidth: 400000, resolution: '426x240', codecs: 'avc1.4d4015,mp4a.40.2' };
  return { bandwidth: 2000000, resolution: '1280x720', codecs: 'avc1.4d401f,mp4a.40.2' };
}

function base64Ascii(s) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const text = str(s);
  let out = '';
  for (let i = 0; i < text.length; i += 3) {
    const a = text.charCodeAt(i) & 0xff;
    const b = i + 1 < text.length ? text.charCodeAt(i + 1) & 0xff : 0;
    const c = i + 2 < text.length ? text.charCodeAt(i + 2) & 0xff : 0;
    const n = (a << 16) | (b << 8) | c;
    out += chars.charAt((n >> 18) & 63);
    out += chars.charAt((n >> 12) & 63);
    out += i + 1 < text.length ? chars.charAt((n >> 6) & 63) : '=';
    out += i + 2 < text.length ? chars.charAt(n & 63) : '=';
  }
  return out;
}

function masterDataUri(mediaUrl, type) {
  const m = masterMeta(type);
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-INDEPENDENT-SEGMENTS',
    '#EXT-X-STREAM-INF:BANDWIDTH=' + m.bandwidth + ',RESOLUTION=' + m.resolution + ',CODECS="' + m.codecs + '"',
    mediaUrl
  ];
  return 'data:application/vnd.apple.mpegurl;base64,' + base64Ascii(lines.join('\n') + '\n');
}

/* ---------- 字幕 ---------- */
function langKey(lang) { return str(lang).toLowerCase().replace(/_/g, '-'); }

function isRefined(sub) {
  const s = str(sub && sub.source).toLowerCase();
  return s === 'refined' || str(sub && sub.qualityScore) === '85';
}

function subLabel(sub) {
  const l = langKey(sub.language);
  const map = {
    'zh': '中字 · 简体',
    'zh-cn': '中字 · 简体',
    'zhtw': '中字 · 繁體',
    'zh-tw': '中字 · 繁體',
    'zh-hk': '中字 · 香港繁體',
    'en': 'English',
    'ja': '日本語',
    'ko': '한국어',
    'es': 'Español',
    'fr': 'Français',
    'de': 'Deutsch',
    'ru': 'Русский',
    'vi': 'Tiếng Việt',
    'th': 'ไทย',
    'id': 'Bahasa Indonesia',
    'pt-br': 'Português (BR)',
    'pt-pt': 'Português (PT)'
  };
  let name = map[l] || l.toUpperCase();
  if (isRefined(sub)) name += '（精校）';
  return name;
}

function subLangCode(lang) {
  const l = langKey(lang);
  if (l === 'zh' || l === 'zh-cn') return 'zh-CN';
  if (l === 'zhtw' || l === 'zh-tw') return 'zh-TW';
  if (l === 'zh-hk') return 'zh-HK';
  return l || 'und';
}

function subRank(lang) {
  const l = langKey(lang);
  if (l === 'zh' || l === 'zh-cn') return 0;
  if (l === 'zhtw' || l === 'zh-tw') return 1;
  if (l === 'zh-hk') return 2;
  if (l === 'en') return 3;
  if (l === 'ja') return 4;
  if (l === 'ko') return 5;
  return 20;
}

function buildSubs(subtitles) {
  const arr = Array.isArray(subtitles) ? subtitles : [];
  const byLang = {};
  for (let i = 0; i < arr.length; i++) {
    const s = arr[i] || {};
    const url = abs(s.filePath, STATIC + '/');
    if (!url) continue;
    const key = langKey(s.language) || 'und';
    const prev = byLang[key];
    if (!prev) { byLang[key] = s; continue; }
    const score = Number(s.qualityScore) || 0;
    const prevScore = Number(prev.qualityScore) || 0;
    if (isRefined(s) && !isRefined(prev)) byLang[key] = s;
    else if (isRefined(s) === isRefined(prev) && score > prevScore) byLang[key] = s;
  }
  const keys = Object.keys(byLang);
  keys.sort((a, b) => (subRank(a) - subRank(b)) || (a < b ? -1 : a > b ? 1 : 0));
  const out = [];
  for (let i = 0; i < keys.length; i++) {
    const s = byLang[keys[i]];
    const url = abs(s.filePath, STATIC + '/');
    if (!url) continue;
    out.push({
      url: url,
      name: subLabel(s),
      lang: subLangCode(s.language),
      format: 'text/vtt',
      flag: 4
    });
  }
  return out;
}

/* ---------- 列表 URL ---------- */
function listUrl(tid, page) {
  const t = str(tid);
  const p = posPage(page);
  if (t === 'hot') return ROOT + LOCALE + '/hot?page=' + p;
  if (t === 'censored') return ROOT + LOCALE + '/censored?page=' + p;
  if (t === 'uncensored') return ROOT + LOCALE + '/uncensored?page=' + p;
  if (t === 'subtitle') return ROOT + LOCALE + '/subtitle?type=refined&page=' + p;
  if (t === 'subtitle-all') return ROOT + LOCALE + '/subtitle?type=all&page=' + p;
  if (t === 'subtitle-machine') return ROOT + LOCALE + '/subtitle?type=machine&page=' + p;
  if (t === '4k') return ROOT + LOCALE + '/4k?page=' + p;
  if (t.indexOf('genre:') === 0) {
    const gid = t.slice(6).replace(/[^0-9]/g, '');
    return ROOT + LOCALE + '/genres/' + encodeURIComponent(gid) + '?page=' + p;
  }
  return ROOT + LOCALE + '/latest?sort=uploadDate&page=' + p;
}

export default class GetAV extends Spider {
  getUA() {
    try { const ua = this.net.getUserAgent(); if (ua) return ua; } catch (e) { }
    return DEFAULT_UA;
  }

  async req(url, opt) {
    const o = opt || {};
    const target = abs(url, ROOT + '/');
    if (!target) return { ok: false, code: 0, error: '无效地址' };
    const headers = {
      'User-Agent': this.getUA(),
      'Accept': o.accept || ACCEPT_HTML,
      'Accept-Language': ACCEPT_LANG,
      'Referer': ROOT + '/'
    };
    let last = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await this.net.req(target, {
          headers: headers,
          timeout: o.timeout || 12000,
          callTimeout: o.callTimeout || 18000,
          cookie: attempt === 0
        });
        if (r && r.error) { last = str(r.error); continue; }
        const code = Number(r && r.code) || 0;
        const body = str(r && r.content);
        if (code >= 200 && code < 300 && body) {
          return { ok: true, code: code, body: body, headers: (r && r.headers) || {}, url: target };
        }
        last = 'HTTP ' + code + (body ? '' : ' 空内容');
        if (code === 403 || code === 404 || code === 429) break;
      } catch (e) {
        last = str(e && (e.message || e)).slice(0, 160);
      }
    }
    this.lastError = last;
    return { ok: false, code: 0, error: last || '请求失败' };
  }

  homeContent() {
    return { class: CLASSES };
  }

  async homeVideoContent() {
    const r = await this.categoryContent('latest', '1');
    return { list: (r && r.list) || [] };
  }

  async categoryContent(tid, pg) {
    const page = posPage(pg);
    const t = str(tid);
    if (t === 'diag') {
      return {
        list: [{
          vod_id: 'diag',
          vod_name: 'GetAV 診斷',
          vod_remarks: '',
          vod_content: '入口：' + ROOT + '\n最近错误：' + (this.lastError || '无')
        }],
        page: 1, pagecount: 1, limit: 1, total: 1
      };
    }
    const url = listUrl(t, page);
    const r = await this.req(url);
    if (!r.ok) {
      return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
    }
    const list = parseCards(r.body);
    const info = pageInfoOf(r.body);
    return {
      list: list,
      page: page,
      pagecount: info.pagecount || (list.length ? page + 1 : page),
      limit: info.limit || list.length,
      total: info.total || 0
    };
  }

  async searchContent(key, quick, pg) {
    const page = posPage(pg);
    const url = ROOT + LOCALE + '/search?q=' + encodeURIComponent(str(key)) + '&page=' + page;
    const r = await this.req(url);
    if (!r.ok) {
      return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
    }
    const list = parseCards(r.body);
    const info = pageInfoOf(r.body);
    return {
      list: list,
      page: page,
      pagecount: info.pagecount || (list.length ? page + 1 : page),
      limit: info.limit || list.length,
      total: info.total || 0
    };
  }

  async detailContent(ids) {
    const out = [];
    const list = Array.isArray(ids) ? ids : [ids];
    for (let i = 0; i < list.length; i++) {
      const raw = str(list[i]);
      if (raw === 'diag' || raw.indexOf('diag') === 0) {
        out.push({
          vod_id: 'diag',
          vod_name: 'GetAV 診斷',
          vod_content: '入口：' + ROOT + '\n最近错误：' + (this.lastError || '无'),
          vod_play_from: '',
          vod_play_url: ''
        });
        continue;
      }
      const slug = slugOf(raw);
      if (!slug) continue;
      const url = ROOT + LOCALE + '/videos/' + slug;
      const r = await this.req(url);
      if (!r.ok) {
        out.push({
          vod_id: LOCALE + '/videos/' + slug,
          vod_name: 'GetAV 讀取失敗',
          vod_content: 'URL：' + url + '\n' + (r.error || ''),
          vod_play_from: '',
          vod_play_url: ''
        });
        continue;
      }
      const movie = parseMovie(r.body) || {};
      const title = clean(movie.title) || slug;
      const pic = picOf(movie);
      const desc = clean(movie.description || movie.plot || '');
      const stars = (movie.stars || []).map((x) => clean(x && x.name)).filter(Boolean);
      const genres = (movie.genres || []).map((x) => clean(x && x.name)).filter(Boolean);
      const srcs = sortedSources(movie);
      const froms = [];
      const urls = [];
      const seenLine = {};
      for (let k = 0; k < srcs.length; k++) {
        const it = srcs[k];
        const type = str(it.raw.type);
        // 同一画质可能同时有 uc-ltx / uc-uc 等多个 type（站点把它们归为同一源族），
        // 直接按 type 去重会生成两条同名线路（看起来像同时选中两个画质源）。
        // sortedSources 已按 源族→画质→priority 排序，这里按「源族+画质」只保留优先级最高的一条。
        const key = it.fam.label + '|' + (it.q.label || type.toLowerCase());
        if (!type || seenLine[key]) continue;
        seenLine[key] = 1;
        const name = ('GetAV ' + it.fam.label + (it.q.label ? ' ' + it.q.label : '')).trim();
        froms.push(name);
        urls.push('正片$' + slug + '|' + type);
      }
      const content = [];
      if (desc) content.push(desc);
      if (stars.length) content.push('女優：' + stars.join('、'));
      if (genres.length) content.push('類型：' + genres.join('、'));
      const subs = (movie.subtitles || []).length;
      if (subs) content.push('站內字幕：' + subs + ' 条');
      out.push({
        vod_id: LOCALE + '/videos/' + slug,
        vod_name: title.slice(0, 190),
        vod_pic: pic,
        vod_remarks: remarkOf(movie),
        vod_content: content.join('\n').slice(0, 2000),
        vod_play_from: froms.join('$$$'),
        vod_play_url: urls.join('$$$')
      });
    }
    return { list: out };
  }

  async playerContent(flag, id) {
    const raw = str(id);
    const parts = raw.split('|');
    const slug = slugOf(parts[0]);
    const wantType = parts.length > 1 ? str(parts[1]) : '';
    if (!slug) return { parse: 0, url: '', msg: '播放参数无效' };
    const url = ROOT + LOCALE + '/videos/' + slug;
    const header = { 'User-Agent': this.getUA(), 'Referer': ROOT + '/', 'Origin': ROOT };
    const r = await this.req(url);
    if (!r.ok) return { parse: 0, url: '', header: header, msg: '读取详情失败：' + (r.error || '') };
    const movie = parseMovie(r.body);
    if (!movie) return { parse: 0, url: '', header: header, msg: '详情页没有 movie 数据' };
    const srcs = sortedSources(movie);
    let chosen = null;
    if (wantType) {
      for (let i = 0; i < srcs.length; i++) {
        if (str(srcs[i].raw.type).toLowerCase() === wantType.toLowerCase()) { chosen = srcs[i].raw; break; }
      }
    }
    if (!chosen && srcs.length) chosen = srcs[0].raw;
    if (!chosen) return { parse: 0, url: '', header: header, msg: '未找到可用播放源' };
    const playUrl = abs(chosen.url, STATIC + '/');
    if (!playUrl) return { parse: 0, url: '', header: header, msg: '播放源地址无效' };
    const subs = buildSubs(movie.subtitles);
    const res = {
      parse: 0,
      url: masterDataUri(playUrl, chosen.type),
      header: header,
      format: 'application/x-mpegURL'
    };
    if (subs.length) res.subs = subs;
    return res;
  }
}
