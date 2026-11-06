// FongMi / CatVod QuickJS — AirAV (airav.io) 独立适配 V1
// 适配: FongMi 影视 5.8.7 (Android) + QuickJS
//
// 本文结论全部来自 2026-11-06 对 airav.io 的实测抓包：
//  1) 站点是 Laravel（首页下发 XSRF-TOKEN / newairav_session），但列表/详情/播放都无需登录、无需 Cookie
//  2) 列表卡片：<div class="col oneVideo"> → a[href="/video?hid=XXX"] + img[src] + .oneVideo-body h5
//     封面是绝对地址 https://airav.io/storage/cover/big/XXX.jpg，实测直接 200，无防盗链
//  3) 分类：/list?idx=N&sort=S，S=1..6（最近加入/最新發行/今日人氣/本周人氣/本月人氣/人氣作品）
//     標籤：/tag?tid=<id>&idx=N&sort=1，实测翻页正常
//  4) 搜索：/search_result?kw=<urlencode>&idx=N，实测翻页正常
//  5) 详情：/video?hid=XXX，标题在 .video-title h1，封面 .video-lazy-poster img（相对路径），
//     简介在 JSON-LD VideoObject.description
//  6) 播放：m3u8 直接内嵌在详情页脚本里，两种写法：
//       sourceEl.src = "https:\/\/cdn-mso1.jptt1.cc\/hlsredirect\/...\/index.m3u8";
//       "contentUrl": "https://cdn-mso1.jptt1.cc/hlsredirect/.../index.m3u8"
//     无 Packer、无 iframe 中转、无二次请求 → 取到即用
//  7) 画质：同目录另有 master.m3u8，但只有一条 EXT-X-STREAM-INF（1280x720 / 1.25Mbps），
//     即站点实际只提供单一 720P，不存在多清晰度可选
//  8) 线路：整页只有 1 个 <video> 和 1 个 createElement('source') → 单一线路，无多播放器
//  9) 关键：m3u8 路径含动态段（token + 时间戳），每次页面都会变，绝不能写死
import { Spider } from 'catvod';

const ROOT = 'https://airav.io';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';

// 分类：6 个排序 + 站点 /tags 页实际给出的标签（id 取自实测页面）
const CLASSES = [
  { type_id: 'sort2', type_name: '最新發行' },
  { type_id: 'sort1', type_name: '最近加入' },
  { type_id: 'sort3', type_name: '今日人氣' },
  { type_id: 'sort4', type_name: '本周人氣' },
  { type_id: 'sort5', type_name: '本月人氣' },
  { type_id: 'sort6', type_name: '人氣作品' },
  { type_id: 'tag1', type_name: '巨乳' },
  { type_id: 'tag9', type_name: '人妻' },
  { type_id: 'tag12', type_name: '熟女' },
  { type_id: 'tag4', type_name: '姐姐系' },
  { type_id: 'tag11', type_name: '角色扮演' },
  { type_id: 'tag10', type_name: '泳裝' },
  { type_id: 'tag3', type_name: '女同志' },
  { type_id: 'tag6', type_name: 'HD高畫質' },
  { type_id: 'tag5', type_name: '720p' },
  { type_id: 'tag8', type_name: 'AV女優片' },
  { type_id: 'tag81', type_name: 'VR' }
];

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

// 详情/影片页：/video?hid=XXX
function isVideo(url) {
  return /^https?:\/\/(?:www\.)?airav\.io\/video\?hid=[A-Za-z0-9_\-]+/i.test(str(url));
}

function videoUrl(hid) {
  return ROOT + '/video?hid=' + encodeURIComponent(hid);
}

// 从详情页地址里取 hid
function hidOf(url) {
  const m = str(url).match(/[?&]hid=([A-Za-z0-9_\-]+)/i);
  return m ? m[1] : '';
}

// JS 字符串反转义：\/ → / ，\u002F → /
function unescapeJs(s) {
  return str(s)
    .replace(/\\u([a-f\d]{4})/gi, (_, h) => { try { return String.fromCharCode(parseInt(h, 16)); } catch (e) { return ''; } })
    .replace(/\\x([a-f\d]{2})/gi, (_, h) => { try { return String.fromCharCode(parseInt(h, 16)); } catch (e) { return ''; } })
    .replace(/\\\//g, '/');
}

/* ============================ 列表解析 ============================ */
// 实测卡片：
// <div class="col oneVideo">
//   <div class="card h-100">
//     <div class="oneVideo-top">
//       <a href="/video?hid=QC-BT-4751403">
//         <img src="https://airav.io/storage/cover/big/QC-BT-4751403.jpg?1793907003"
//              class="index_video_cover card-img-top" alt="标题">
//       </a>
//     </div>
//     <div class="oneVideo-body"><h5>标题</h5>…</div>
//   </div>
// </div>
function cardFrom(part, ref) {
  let href = '', pic = '', title = '';

  const a = /<a\b[^>]*href\s*=\s*["']([^"']*\/video\?hid=[^"']+)["']/i.exec(part);
  if (a) href = abs(a[1], ref);

  const img = /<img\b[^>]*>/i.exec(part);
  if (img) {
    pic = abs(attribute(img[0], 'data-src') || attribute(img[0], 'src'), ref);
    title = clean(attribute(img[0], 'alt'));
    if (!title) title = attribute(img[0], 'alt');
  }

  const h5 = /<h5\b[^>]*>([\s\S]*?)<\/h5>/i.exec(part);
  if (h5) {
    const t = clean(h5[1]);
    if (t) title = t;
  }

  if (!href || !isVideo(href)) return null;
  if (!title) {
    const hid = hidOf(href);
    title = hid || '未命名';
  }
  // 站点缺图时会指向 /v2/images/idol-icon.svg，视为无封面
  if (pic && /idol-icon\.svg|LOGO\.ico/i.test(pic)) pic = '';

  return { vod_id: href, vod_name: title.slice(0, 190), vod_pic: pic, vod_remarks: '' };
}

function parseCards(html, ref) {
  const src = str(html), out = [], seen = {};
  const starts = [];
  // 只认独立的 oneVideo 类名。不能用 \boneVideo\b —— "-" 是非单词字符，
  // 那样会把 oneVideo-top / oneVideo-body 也当成卡片，导致标题退化成 alt="..."。
  const re = /<div\b[^>]*class\s*=\s*["'](?:[^"']*\s)?oneVideo(?:\s[^"']*)?["'][^>]*>/gi;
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

  // 兜底：整页扫 /video?hid= 链接（结构改版时仍能出结果）
  const reA = /<a\b[^>]*href\s*=\s*["']([^"']*\/video\?hid=[^"']+)["'][^>]*>/gi;
  while ((m = reA.exec(src)) !== null) {
    const url = abs(m[1], ref);
    if (!isVideo(url) || seen[url]) continue;
    const ctx = src.slice(Math.max(0, m.index - 400), Math.min(src.length, m.index + 1200));
    const item = cardFrom(ctx, ref);
    if (!item) continue;
    seen[url] = 1;
    out.push(item);
  }
  return out;
}

/* ============================ 详情解析 ============================ */
// JSON-LD VideoObject 里的字段（实测存在）
function ldField(html, key) {
  const m = str(html).match(/"@type"\s*:\s*"VideoObject"[\s\S]{0,4000}?\}/i);
  const scope = m ? m[0] : str(html);
  const re = new RegExp('"' + key + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"', 'i');
  const mm = re.exec(scope);
  return mm ? unescapeJs(decode(mm[1])) : '';
}

function ldThumb(html) {
  const m = str(html).match(/"thumbnailUrl"\s*:\s*\[\s*"((?:[^"\\\\]|\\\\.)*)"/i);
  return m ? unescapeJs(m[1]) : '';
}

function extractMedia(html) {
  const s = str(html);

  // 1) 播放器脚本：sourceEl.src = "https:\/\/....m3u8"
  let m = /sourceEl\.src\s*=\s*["']([^"']+\.m3u8[^"']*)["']/i.exec(s);
  if (m) return unescapeJs(m[1]);

  // 2) JSON-LD contentUrl
  const c = ldField(s, 'contentUrl');
  if (c && /\.m3u8/i.test(c)) return c;

  // 3) <source src="...m3u8">
  m = /<source\b[^>]*src\s*=\s*["']([^"']+\.m3u8[^"']*)["']/i.exec(s);
  if (m) return unescapeJs(m[1]);

  // 4) 全文任意 m3u8（含转义斜杠）
  m = /https?:\\?\/\\?\/[^\s"'<>]+?\.m3u8[^\s"'<>\\]*/i.exec(s);
  if (m) return unescapeJs(m[0]);

  return '';
}

function parseDetail(html, url) {
  let name = clean(first(html, [
    /<div\b[^>]*class\s*=\s*["'][^"']*\bvideo-title\b[^"']*["'][^>]*>[\s\S]*?<h1\b[^>]*>([\s\S]*?)<\/h1>/i,
    /<h1\b[^>]*>([\s\S]*?)<\/h1>/i
  ]));
  if (!name) name = ldField(html, 'name');

  let pic = '';
  const poster = /<div\b[^>]*class\s*=\s*["'][^"']*\bvideo-lazy-poster\b[^"']*["'][^>]*>[\s\S]*?<img\b[^>]*>/i.exec(str(html));
  if (poster) {
    const im = /<img\b[^>]*>/i.exec(poster[0]);
    if (im) pic = abs(attribute(im[0], 'data-src') || attribute(im[0], 'src'), url);
  }
  if (!pic) pic = abs(ldThumb(html), url);
  if (!pic) {
    const og = /<meta\b[^>]*property\s*=\s*["']og:image["'][^>]*content\s*=\s*["']([^"']+)["']/i.exec(str(html));
    if (og) pic = abs(og[1], url);
  }

  const desc = ldField(html, 'description') ||
    clean(first(html, [/<meta\b[^>]*name\s*=\s*["']description["'][^>]*content\s*=\s*["']([^"']*)["']/i]));

  const actor = clean(first(html, [/<a\b[^>]*href\s*=\s*["']\/actor\?id=\d+["'][^>]*>([\s\S]*?)<\/a>/i]));
  const date = clean(first(html, [/<div\b[^>]*class\s*=\s*["'][^"']*\bvideo-item\b[^"']*["'][^>]*>[\s\S]*?fa-clock[^>]*><\/i>([\s\S]*?)<\/div>/i]));

  return { name: name, pic: pic, desc: desc, actor: actor, date: date, media: extractMedia(html) };
}

/* ============================ 在线播放器 ============================ */
export default class AirAV extends Spider {
  homeContent() {
    return { class: CLASSES };
  }

  async homeVideoContent() {
    const r = await this.categoryContent('sort2', '1', false, {});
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
      'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
      'Referer': ROOT + '/',
      // 站点是 Laravel，列表/详情会下发 session；带上头避免部分节点返回简化页
      'Cache-Control': 'no-cache'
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
        if (/just a moment|verify you are human|checking your browser/i.test(title)) {
          throw Error('站点返回人机验证页；请在应用内“打开网页”完成验证后重试');
        }
        return body;
      }
      problems.push('第' + (i + 1) + '次 HTTP ' + code);
      if (code === 403 || code === 429) break;
    }
    throw Error('请求 ' + str(url).slice(0, 60) + ' 失败：' + problems.join('；'));
  }

  listUrl(tid, page) {
    const t = str(tid);
    let url;
    if (/^tag\d+$/.test(t)) {
      url = ROOT + '/tag?tid=' + t.slice(3) + '&idx=' + page + '&sort=1';
    } else if (/^sort\d$/.test(t)) {
      url = ROOT + '/list?idx=' + page + '&sort=' + t.slice(4);
    } else {
      url = ROOT + '/list?idx=' + page + '&sort=2';
    }
    return url;
  }

  async categoryContent(tid, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const url = this.listUrl(tid, page);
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
            '\n卡片节点(oneVideo)：' + ((html.match(/oneVideo/gi) || []).length) +
            '\n可能原因：站点改版，或该节点返回了简化页。'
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
    const kw = encodeURIComponent(str(key).trim());
    const url = ROOT + '/search_result?kw=' + kw + '&idx=' + page;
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
            '\nHTML长度：' + html.length +
            '\n若浏览器能搜到而这里没有，说明关键词被改编码或站点换了搜索路径。'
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
      const d = parseDetail(html, id);
      const content = [
        d.desc ? d.desc.slice(0, 700) : '',
        d.actor ? '女優：' + d.actor : '',
        d.date ? '發行：' + d.date : '',
        d.media ? '已从页面内嵌脚本解析到播放地址（动态，播放时重新获取）' : '页面内未找到 m3u8'
      ].filter(Boolean).join('\n');

      list.push({
        vod_id: id,
        vod_name: d.name || ('AirAV ' + hidOf(id)),
        vod_pic: d.pic,
        vod_content: content,
        vod_play_from: d.media ? 'AirAV' : '',
        vod_play_url: d.media ? ('播放$' + id) : ''
      });
    }
    return { list: list };
  }

  /* -------- 播放地址解析（每次播放都重新取，地址含动态 token） -------- */
  async resolveMedia(pageUrl) {
    const html = await this.get(pageUrl);
    const media = extractMedia(html);
    if (!media) {
      // 页面里既没有 m3u8 也没有 json-ld，说明可能是外链播放器
      const iframe = /<iframe\b[^>]*src\s*=\s*["']([^"']+)["']/i.exec(html);
      return { media: '', embed: iframe ? abs(iframe[1], pageUrl) : '', html: html };
    }
    return { media: abs(media, pageUrl), embed: '', html: html };
  }

  async verify(url, referer) {
    const ua = this.getUA();
    try {
      const r = await this.net.req(url, {
        headers: { 'User-Agent': ua, 'Referer': referer || ROOT + '/', 'Accept': '*/*' },
        timeout: 9000, callTimeout: 13000
      });
      const code = Number(r && r.code) || 0;
      const body = str(r && r.content);
      if (code < 200 || code >= 400) return { ok: false, code: code, kind: '' };
      if (/^\s*#EXTM3U/i.test(body)) {
        return { ok: true, code: code, kind: body.indexOf('#EXT-X-STREAM-INF') >= 0 ? 'master' : 'media' };
      }
      return { ok: code === 200 || code === 206, code: code, kind: 'other' };
    } catch (e) {
      return { ok: false, code: 0, kind: '', error: str(e && (e.message || e)) };
    }
  }

  async playerContent(flag, id) {
    const pageUrl = isVideo(id) ? str(id) : videoUrl(str(id));
    try {
      const r = await this.resolveMedia(pageUrl);
      if (!r.media) {
        if (r.embed) {
          return {
            parse: 1, url: r.embed,
            header: { 'User-Agent': this.getUA(), 'Referer': ROOT + '/' },
            msg: '该影片为外链播放器，已交给应用 WebView 嗅探：' + r.embed
          };
        }
        return {
          parse: 0, url: '',
          msg: '页面内未解析到 m3u8。可能该影片已下架、需要登录，或站点改了播放器结构（详情页长度 ' + str(r.html).length + '）'
        };
      }

      const ua = this.getUA();
      // 优先 master（若存在则交给播放器自动选最高码率），否则用页面给出的 index
      let url = r.media;
      let verified = await this.verify(url, pageUrl);
      if (!verified.ok) {
        return {
          parse: 0, url: '',
          msg: '播放地址请求失败（HTTP ' + verified.code + '）。该地址含动态 token，可能已过期，请重新进入详情再播'
        };
      }

      if (/\/index\.m3u8(\?|$)/i.test(url)) {
        const master = url.replace(/\/index\.m3u8(\?.*)?$/i, '/master.m3u8$1');
        const vm = await this.verify(master, pageUrl);
        if (vm.ok && vm.kind === 'master') url = master;
      }

      return {
        parse: 0, url: url,
        header: { 'User-Agent': ua, 'Referer': pageUrl, 'Origin': ROOT }
      };
    } catch (e) {
      const msg = str(e && (e.message || e));
      return {
        parse: 0, url: '',
        msg: /HTTP 0|请求 .* 失败/.test(msg)
          ? '网络层失败（HTTP 0 表示连接未建立）：' + msg
          : '解析异常：' + msg
      };
    }
  }
}
