// FongMi / CatVod QuickJS — MissAV 重写版 V6
// 适配: FongMi 影视 5.8.7 (Android) + QuickJS
//
// 本文全部结论来自 2026-11-06 对 missav.ai 的实测（站内 Cloudflare 挑战页由阅读器穿透后取到原始 HTML）：
//  1) 列表卡片：<div class="thumbnail group"> … <a href="https://missav.ai/en/<slug>">
//       <img data-src="https://fourhoi.com/<slug>/cover-t.jpg" src="…" alt="标题">
//     时长在 <span class="absolute bottom-1 right-1 …">2:59:17</span>
//  2) 分类：/en/release、/en/new、/en/today-hot、/en/weekly-hot、/en/monthly-hot、
//     /en/english-subtitle、/en/uncensored-leak。站点会给部分分类临时加 /dmNNN/ 前缀
//     （实测 release→dm635、new→dm539、today-hot→dm301），但 **不带前缀同样 200**，所以固定用无前缀地址。
//  3) 分页：?page=N（实测 /en/release?page=2 返回 page=2 与 12 张卡片）
//  4) 搜索：/en/search/<urlencode>?page=N（实测 /en/search/dldss-584 命中 1 条）
//  5) 详情：/en/<slug>。og:image = https://fourhoi.com/<slug>/cover-n.jpg；
//     站点 **没有正文简介**（og:description 与 meta description 都是空），
//     所以详情简介由「番号 + 女优 + 类型 + 片商 + 时长 + 日期」拼出，不编造。
//  6) 播放：地址藏在 Dean Edwards 变体 packer 里，解出来是三条：
//       source     = https://surrit.com/<uuid>/playlist.m3u8      ← 主列表，含 4 档变体
//       source842  = https://surrit.com/<uuid>/720p/video.m3u8
//       source1280 = https://surrit.com/<uuid>/1080p/video.m3u8
//     主列表实测含 360p / 480p / 720p / 1080p 四档，全部 200。
//  7) 分片是 .jpeg 后缀但内容是标准 MPEG-TS（首字节 0x47），返回 image/jpeg。
//  8) **分片必须带 Referer=https://missav.ai/ ，不带直接 403** —— 这是旧版播放时好时坏的根因。
//  9) 图片域名 fourhoi.com 直连 200，无防盗链。
// 10) 列表页会被 CDN/浏览器缓存，URL 固定会读到旧页 —— 所以请求带 no-cache 且 URL 附一次性参数。
import { Spider } from 'catvod';

const ROOT = 'https://missav.ai';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';
// 分片 / m3u8 必须带这个 Referer，否则 surrit CDN 返回 403
const PLAY_REFERER = ROOT + '/';

// 真实存在的列表型分类（实体列表如 /en/actresses、/en/genres 不放进来，它们不是影片列表）
const CLASSES = [
  { type_id: 'release', type_name: '新发布' },
  { type_id: 'new', type_name: '最近更新' },
  { type_id: 'today-hot', type_name: '今日热门' },
  { type_id: 'weekly-hot', type_name: '本周热门' },
  { type_id: 'monthly-hot', type_name: '本月热门' },
  { type_id: 'english-subtitle', type_name: '英文字幕' },
  { type_id: 'uncensored-leak', type_name: '无码流出' },
  { type_id: 'genres/VR', type_name: 'VR' }
];

// 这些不是影片详情页，必须排除
const NOT_VIDEO = /^(?:vip|search|genres|actresses|actress|makers|maker|release|new|today-hot|weekly-hot|monthly-hot|uncensored-leak|english-subtitle|login|signup|register|about|contact|terms|privacy|dmca|faq|random|ranking)$/i;

/* ============================ 基础工具 ============================ */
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

function originOf(url) {
  const m = str(url).match(/^https?:\/\/[^/?#]+/i);
  return m ? m[0] : '';
}

function abs(path, base) {
  const p = decode(path).replace(/\\\//g, '/').trim();
  if (!p) return '';
  if (/^https?:\/\//i.test(p)) return p;
  if (p.indexOf('//') === 0) return 'https:' + p;
  if (/^(?:javascript:|data:|about:|#)/i.test(p)) return '';
  const host = originOf(base) || ROOT;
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

// 影片详情页：/en/<slug> 或 /dmNNN/en/<slug>，排除实体列表页
function isVideo(url) {
  const m = str(url).match(/^https?:\/\/(?:www\.)?missav\.ai\/(?:dm\d+\/)?(?:en|ja|ko|zh-CN|zh-Hant)\/([^/?#]+)\/?$/i);
  if (!m) return false;
  const slug = m[1];
  if (!slug || NOT_VIDEO.test(slug)) return false;
  return /^[a-z0-9][a-z0-9\-_.]*$/i.test(slug);
}

function slugOf(url) {
  const m = str(url).match(/\/(?:dm\d+\/)?(?:en|ja|ko|zh-CN|zh-Hant)\/([^/?#]+)/i);
  return m ? m[1] : '';
}

/* ============================ 列表解析 ============================ */
// 实测卡片（Tailwind）：
// <div class="thumbnail group">
//   <div class="relative aspect-w-16 aspect-h-9 …">
//     <a href="https://missav.ai/en/dldss-584" alt="dldss-584">
//        <video … data-src="https://fourhoi.com/dldss-584/preview.mp4"></video>
//        <img class="w-full" data-src="https://fourhoi.com/dldss-584/cover-t.jpg"
//             src="https://fourhoi.com/dldss-584/cover-t.jpg" alt="DLDSS-584 ……">
//     </a>
//     <a href="…"><span class="absolute bottom-1 right-1 …">2:59:17</span></a>
//   </div>
//   <div class="my-2 text-sm text-nord4 truncate">
//     <a class="text-secondary group-hover:text-primary" href="…">DLDSS-584 ……</a>
//   </div>
// </div>
function cardFrom(part, ref) {
  // 1) 取详情页链接（跳过 /vip、/genres 这类导航）
  let href = '';
  const reA = /<a\b[^>]*href\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = reA.exec(part)) !== null) {
    const u = abs(m[1], ref);
    if (isVideo(u)) { href = u; break; }
  }
  if (!href) return null;

  // 2) 封面：优先 data-src（懒加载原图），其次 src；忽略 preview.mp4
  let pic = '';
  const imgs = part.match(/<img\b[^>]*>/gi) || [];
  for (let i = 0; i < imgs.length; i++) {
    const v = attribute(imgs[i], 'data-src') || attribute(imgs[i], 'src');
    if (!v) continue;
    if (/\.(?:mp4|webm|m3u8)(?:$|\?)/i.test(v)) continue;
    pic = abs(v, ref);
    if (pic) break;
  }

  // 3) 标题：先看底部标题链接（.truncate 里的 <a>），再退回 alt
  let title = '';
  const t = /<div\b[^>]*class\s*=\s*["'][^"']*\btruncate\b[^"']*["'][^>]*>[\s\S]*?<a\b[^>]*>([\s\S]*?)<\/a>/i.exec(part);
  if (t) title = clean(t[1]);
  if (!title) {
    for (let i = 0; i < imgs.length; i++) {
      const alt = attribute(imgs[i], 'alt');
      if (alt && alt.length > 2) { title = alt; break; }
    }
  }
  if (!title) title = slugOf(href).toUpperCase();

  // 4) 时长
  let remark = '';
  const dur = /<span\b[^>]*>\s*(\d{1,2}:\d{2}:\d{2})\s*<\/span>/i.exec(part);
  if (dur) remark = dur[1];

  return { vod_id: href, vod_name: title.slice(0, 190), vod_pic: pic, vod_remarks: remark };
}

function parseCards(html, ref) {
  const src = str(html), out = [], seen = {};
  const starts = [];
  // 类名 token 必须被空白/引号包围，避免误命中 thumbnail-x 这类装饰类名
  const re = /<div\b[^>]*class\s*=\s*["'](?:[^"']*\s)?thumbnail(?:\s[^"']*)?["'][^>]*>/gi;
  let m;
  while ((m = re.exec(src)) !== null) starts.push(m.index);

  for (let i = 0; i < starts.length; i++) {
    const start = starts[i];
    const end = i + 1 < starts.length ? starts[i + 1] : Math.min(src.length, start + 12000);
    const item = cardFrom(src.slice(start, end), ref);
    if (!item || seen[item.vod_id]) continue;
    seen[item.vod_id] = 1;
    out.push(item);
  }
  if (out.length) return out;

  // 兜底：整页扫详情页链接
  const reA = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>/gi;
  while ((m = reA.exec(src)) !== null) {
    const url = abs(m[1], ref);
    if (!isVideo(url) || seen[url]) continue;
    const ctx = src.slice(Math.max(0, m.index - 500), Math.min(src.length, m.index + 1500));
    const item = cardFrom(ctx, ref);
    if (!item) continue;
    seen[url] = 1;
    out.push(item);
  }
  return out;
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

// missav 用的是 Dean Edwards packer 的变体（多一层 e=function(c){return c.toString(36)}），
// 但替换规则一致：把 token 按 radix 解析成下标，换成字典项。纯字符串还原，不执行页面代码。
function unpackPacker(html) {
  const text = str(html), out = [];
  const re = /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[\w$]+\s*\)/g;
  let m;
  while ((m = re.exec(text)) !== null && out.length < 4) {
    const region = text.slice(m.index, Math.min(text.length, m.index + 400000));
    const tail = /return\s+p\s*\}\s*\(\s*/.exec(region);
    if (!tail) continue;
    let cursor = m.index + tail.index + tail[0].length;
    const payload = parseJsLiteral(text, cursor);
    if (!payload || payload.value.length > 300000) continue;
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

/* ============================ 播放地址提取 ============================ */
// 解包后形如：
//   source='https://surrit.com/<uuid>/playlist.m3u8';
//   source842='https://surrit.com/<uuid>/720p/video.m3u8';
//   source1280='https://surrit.com/<uuid>/1080p/video.m3u8';
function extractSources(html) {
  const scripts = unpackPacker(html);
  const hay = str(html) + '\n' + scripts;
  const bag = {};

  // 先取具名变量
  const reVar = /(source\d*)\s*=\s*['"]([^'"]+\.m3u8[^'"]*)['"]/gi;
  let m;
  while ((m = reVar.exec(scripts)) !== null) bag[m[1]] = m[2];

  // 再兜底：任意 m3u8（含转义斜杠）
  const found = [];
  const reUrl = /https?:(?:\\?\/){2}[^\s'";<>]+?\.m3u8[^\s'";<>]*/gi;
  while ((m = reUrl.exec(hay)) !== null) {
    let u = m[0].replace(/\\\//g, '/').replace(/\\u002F/gi, '/');
    if (found.indexOf(u) < 0) found.push(u);
  }

  for (const k in bag) {
    const u = bag[k].replace(/\\\//g, '/');
    if (found.indexOf(u) < 0) found.unshift(u);
  }
  return { named: bag, all: found };
}

// 解析 master playlist → [{n,v}]，按分辨率从高到低
function parseMaster(content, masterUrl) {
  const lines = str(content).split(/\r?\n/);
  const list = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^#EXT-X-STREAM-INF:/i.test(lines[i].trim())) continue;
    const meta = lines[i];
    let next = '';
    for (let j = i + 1; j < lines.length; j++) {
      const s = lines[j].trim();
      if (!s) continue;
      if (s.charAt(0) === '#') break;
      next = s; break;
    }
    if (!next) continue;
    const res = /RESOLUTION\s*=\s*(\d+)x(\d+)/i.exec(meta);
    const bw = /(?:AVERAGE-)?BANDWIDTH\s*=\s*(\d+)/i.exec(meta);
    const h = res ? Number(res[2]) : 0;
    const w = res ? Number(res[1]) : 0;
    list.push({
      n: h ? h + 'P' : (bw ? Math.round(Number(bw[1]) / 1000) + ' kbps' : '线路'),
      v: abs(next, masterUrl),
      h: h, w: w, bw: bw ? Number(bw[1]) : 0
    });
  }
  list.sort((a, b) => (b.h - a.h) || (b.w - a.w) || (b.bw - a.bw));
  // 同高度加码率区分
  const count = {};
  for (let i = 0; i < list.length; i++) count[list[i].n] = (count[list[i].n] || 0) + 1;
  for (let i = 0; i < list.length; i++) {
    if (count[list[i].n] > 1 && list[i].bw) list[i].n += ' · ' + Math.round(list[i].bw / 1000) + 'k';
  }
  return list;
}

export default class MissAV extends Spider {
  homeContent() {
    return { class: CLASSES };
  }

  async homeVideoContent() {
    const r = await this.categoryContent('release', '1', false, {});
    return { list: (r && r.list) || [] };
  }

  action(action) {
    if (str(action) === 'verify') return { web: { url: ROOT + '/en/release', mode: 'view' } };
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
      'Referer': ROOT + '/',
      // 列表页会被缓存，固定 URL 会读到旧页
      'Cache-Control': 'no-cache, no-store, max-age=0',
      'Pragma': 'no-cache'
    };
    const problems = [];
    for (let i = 0; i < 2; i++) {
      let r;
      try {
        r = await this.net.req(url, { cookie: i === 0, headers: headers, timeout: 12000, callTimeout: 18000 });
      } catch (e) {
        problems.push('第' + (i + 1) + '次异常：' + str(e && (e.message || e)).slice(0, 90));
        continue;
      }
      const code = Number(r && r.code) || 0;
      const body = str(r && r.content);
      if (code >= 200 && code < 300 && body) {
        const title = clean(first(body, [/<title[^>]*>([\s\S]*?)<\/title>/i]));
        if (/just a moment|verify you are human|checking your browser|attention required/i.test(title)) {
          throw Error('站点返回人机验证页（HTTP ' + code + '）；请在应用内“打开网页”手动完成验证后重试');
        }
        return body;
      }
      problems.push('第' + (i + 1) + '次 HTTP ' + code);
      if (code === 403 || code === 429) break;
    }
    throw Error('请求 ' + str(url).slice(0, 60) + ' 失败：' + problems.join('；'));
  }

  async categoryContent(tid, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const tidSafe = str(tid).replace(/^\/+|\/+$/g, '') || 'release';
    // 分类路径可能带 genres/ 前缀（如 genres/VR）
    const url = ROOT + '/en/' + tidSafe + '?page=' + page + '&_t=' + Date.now();
    try {
      const html = await this.get(url);
      const list = parseCards(html, url);
      if (list.length) return { list: list, page: page, pagecount: page + 1, limit: list.length, total: 0 };
      if (page > 1) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
      const title = clean(first(html, [/<title[^>]*>([\s\S]*?)<\/title>/i]));
      return {
        list: [{
          vod_id: 'diag:list', vod_name: '诊断：列表解析为空', vod_remarks: '点开查看原因',
          vod_content: 'URL：' + url + '\n标题：' + title + '\nHTML长度：' + html.length +
            '\nthumbnail 节点：' + ((html.match(/thumbnail/gi) || []).length) +
            '\n若浏览器能开而这里为空，多半是被 Cloudflare 挑战页拦了。'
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

  async searchContent(key, quick, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const term = encodeURIComponent(str(key).trim());
    const url = ROOT + '/en/search/' + term + '?page=' + page + '&_t=' + Date.now();
    try {
      const html = await this.get(url);
      const list = parseCards(html, url);
      if (list.length || page > 1) {
        return { list: list, page: page, pagecount: list.length ? page + 1 : page, limit: list.length, total: 0 };
      }
      const title = clean(first(html, [/<title[^>]*>([\s\S]*?)<\/title>/i]));
      return {
        list: [{
          vod_id: 'diag:search', vod_name: '诊断：搜索无结果', vod_remarks: '点开查看原因',
          vod_content: '关键词：' + key + '\nURL：' + url + '\n标题：' + title +
            '\nHTML长度：' + html.length + '\n确认站点本身有这个关键词的片子。'
        }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    } catch (e) {
      return {
        list: [{
          vod_id: 'diag:search', vod_name: '诊断：搜索请求失败', vod_remarks: '点开查看原因',
          vod_content: 'URL：' + url + '\n错误：' + str(e && (e.message || e))
        }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
  }

  async detailContent(ids) {
    const list = [];
    for (let i = 0; i < (ids || []).length; i++) {
      const id = str(ids[i]);
      if (id.indexOf('diag:') === 0) {
        list.push({ vod_id: id, vod_name: '诊断结果（非影片）', vod_content: '', vod_play_from: '', vod_play_url: '' });
        continue;
      }
      if (!isVideo(id)) continue;
      let html = '';
      try {
        html = await this.get(id);
      } catch (e) {
        list.push({
          vod_id: id, vod_name: '详情读取失败',
          vod_content: '错误：' + str(e && (e.message || e)), vod_play_from: '', vod_play_url: ''
        });
        continue;
      }
      const name = clean(first(html, [/<h1\b[^>]*>([\s\S]*?)<\/h1>/i]));
      const pic = abs(first(html, [
        /<meta\b[^>]*property\s*=\s*["']og:image["'][^>]*content\s*=\s*["']([^"']+)["']/i,
        /<meta\b[^>]*name\s*=\s*["']twitter:image["'][^>]*content\s*=\s*["']([^"']+)["']/i
      ]), id);

      // 站点没有正文简介，用页面真实字段拼
      // 用 <span>Label:</span> 定位，避免把顶部导航里的 "Actress list / Genre / VR" 当成影片属性
      const metaBlock = (label) => {
        const re = new RegExp('<span>\\s*' + label + '\\s*:?\\s*</span>([\\s\\S]{0,800}?)</div>', 'i');
        const mm = re.exec(html);
        return mm ? mm[1] : '';
      };
      const linkTexts = (frag) => {
        const out = [];
        const re = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
        let mm, n;
        while ((mm = re.exec(frag)) !== null) {
          n = clean(mm[1]);
          if (n && out.indexOf(n) < 0) out.push(n);
        }
        return out;
      };

      let actors = linkTexts(metaBlock('Actress'));
      if (!actors.length) actors = linkTexts(metaBlock('Actresses'));
      let genres = linkTexts(metaBlock('Genre'));
      let maker = clean(metaBlock('Maker'));
      let code = clean(metaBlock('Code'));

      // 兜底：用 text-nord13 类名（详情页元信息专用样式），仍然排除导航
      if (!genres.length || !actors.length) {
        const reM = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
        let mm, n;
        while ((mm = reM.exec(html)) !== null) {
          if (!/text-nord13/i.test(mm[1])) continue;
          n = clean(mm[2]);
          if (!n) continue;
          if (/\/actresses\//i.test(mm[1]) && actors.indexOf(n) < 0) actors.push(n);
          else if (/\/genres\//i.test(mm[1]) && genres.indexOf(n) < 0) genres.push(n);
        }
      }
      if (!code) code = slugOf(id).toUpperCase();

      const dateTag = /<time\b[^>]*>/i.exec(html);
      const date = dateTag ? attribute(dateTag[0], 'datetime') : '';

      const srcs = extractSources(html);
      const hasPlay = srcs.all.length > 0;

      const content = [
        code ? '番號：' + code : '',
        actors.length ? '女優：' + actors.join('、') : '',
        genres.length ? '類型：' + genres.slice(0, 12).join('、') : '',
        maker ? '片商：' + maker : '',
        date ? '發行：' + date.slice(0, 19).replace('T', ' ') : '',
        hasPlay ? '\n已從頁面腳本解析到播放地址（動態，播放時重新獲取）' : '\n頁面腳本中未找到播放地址'
      ].filter(Boolean).join('\n');

      list.push({
        vod_id: id,
        vod_name: name || code || 'MissAV',
        vod_pic: pic,
        vod_content: content,
        vod_play_from: hasPlay ? 'MissAV' : '',
        vod_play_url: hasPlay ? ('播放$' + id) : ''
      });
    }
    return { list: list };
  }

  /* -------- 播放：每次现取，地址含动态 UUID 与分片 token -------- */
  async playerContent(flag, id) {
    const pageUrl = isVideo(id) ? str(id) : abs(str(id), ROOT + '/');
    const ua = this.getUA();
    const header = { 'User-Agent': ua, 'Referer': PLAY_REFERER, 'Origin': ROOT };

    let html = '';
    try {
      html = await this.get(pageUrl);
    } catch (e) {
      return { parse: 0, url: '', msg: '读取影片页失败：' + str(e && (e.message || e)) };
    }

    const srcs = extractSources(html);
    if (!srcs.all.length) {
      return {
        parse: 0, url: '',
        msg: '页面里未解析到 m3u8（页面长度 ' + html.length + '）。可能该片已下架，或播放器脚本结构变了'
      };
    }

    // 1) 优先主列表：里面是真实的多档变体，交给 FongMi 原生画质切换
    let master = '';
    for (let i = 0; i < srcs.all.length; i++) if (/\/playlist\.m3u8/i.test(srcs.all[i])) { master = srcs.all[i]; break; }
    if (!master) master = srcs.all[0];

    const mr = await this.fetch(master);
    if (mr.ok && /#EXTM3U/i.test(mr.body)) {
      const values = parseMaster(mr.body, master);
      if (values.length > 1) {
        return { parse: 0, url: { values: values, position: 0 }, header: header };
      }
      if (values.length === 1) {
        return { parse: 0, url: values[0].v, header: header };
      }
      // 主列表是 media playlist（没有变体）→ 直接用它
      return { parse: 0, url: master, header: header };
    }

    // 2) 主列表不通，退回逐个具名地址（1080p 优先）
    const order = ['source1280', 'source842', 'source'];
    for (let i = 0; i < order.length; i++) {
      const u = srcs.named[order[i]];
      if (!u) continue;
      const vr = await this.fetch(u.replace(/\\\//g, '/'));
      if (vr.ok && /#EXTM3U/i.test(vr.body)) return { parse: 0, url: u, header: header };
    }
    for (let i = 0; i < srcs.all.length; i++) {
      const vr = await this.fetch(srcs.all[i]);
      if (vr.ok && /#EXTM3U/i.test(vr.body)) return { parse: 0, url: srcs.all[i], header: header };
    }

    return {
      parse: 0, url: '',
      msg: '播放地址拿到了但请求失败（主列表 HTTP ' + mr.code + '）。分片必须带 Referer，若持续失败请重开详情'
    };
  }

  // 取文本（用于 m3u8），带 Referer
  async fetch(url) {
    const ua = this.getUA();
    try {
      const r = await this.net.req(url, {
        headers: { 'User-Agent': ua, 'Referer': PLAY_REFERER, 'Accept': '*/*' },
        timeout: 9000, callTimeout: 13000
      });
      const code = Number(r && r.code) || 0;
      const body = str(r && r.content);
      return { ok: code >= 200 && code < 400, code: code, body: body };
    } catch (e) {
      return { ok: false, code: 0, body: '', error: str(e && (e.message || e)) };
    }
  }
}
