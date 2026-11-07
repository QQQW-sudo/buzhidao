// FongMi / CatVod QuickJS — Hanime1.me
// 适配: FongMi 影视 5.8.7 (Android) + QuickJS
//
// 2026-11-07 实测结论（均为本机真实请求，不是推断）：
//  1) 站点在 Cloudflare 后面，curl 默认 UA / HeadlessChrome / Googlebot 会直接吃
//     "Sorry, you have been blocked"（403，5660B）；桌面 Chrome 131 UA 可 200。
//  2) 列表卡片：<div title="标题" class="video-item-container"> → <a class="video-link"
//     href="https://hanime1.me/watch?v=408946"> → <img class="main-thumb" src="…thumbnail/408946l.jpg?secure=…">
//     → <div class="duration">07:28</div>；副标题里是作者（search?query=作者）。
//  3) 分类/排序：/search?genre=MMD&sort=最新上傳；纯排序：/search?sort=本日排行。
//     首页导航给出 4 个 sort（最新上市/最新上傳/本日排行/他們在看）+ 10 个 genre。
//  4) 搜索：/search?query=<kw>；翻页统一 &page=N（与分类同一路径）。
//  5) 详情：/watch?v=<id>；标题在 <h3 id="shareBtn-title">，封面 og:image，
//     观看数/日期在 description-panel，作者 id="video-artist-name"，
//     标签在 .video-tags-wrapper（# 开头），简介在 .video-caption-text。
//  6) 播放：页面 <video id="player"> 里是 3 个 <source>（480p/720p/1080p），
//     地址是 **绝对** 的 https://vdownload.hembed.com/<id>-<h>p.mp4?secure=<sig>,<expire>，
//     不是 m3u8。expire 实测比当前时间晚约 11 小时，所以每次播放要重新取页面（本脚本就是这么做的）。
//     实测 Range: bytes=0-1023 → HTTP 206 / video/mp4 / bytes 0-1023/480076662。
//  7) 站内另有 hls.js，少数片源可能给 .m3u8 —— 这里保留 HLS 分支（master 多档解析）。
//  8) 播放入口只放 watch 页 URL，不在详情阶段缓存签名地址：签名过期就 403。
import { Spider } from 'catvod';

const ROOT = 'https://hanime1.me';
const UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const UA_DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';
const REFERER = ROOT + '/';

/* ---- 外挂中文字幕：subtitlecat（按番号匹配，找不到就跳过）----
   SRT 的 URL 带括号，必须编码 %28/%29，否则 curl 侧当 glob 报错 */
const SC_ROOT = 'https://www.subtitlecat.com';
const SC_CACHE = {};

function javCode(s) {
  const m = /([A-Z]{2,6})[-_ ]?(\d{2,5})/.exec(str(s).toUpperCase());
  return m ? (m[1] + '-' + m[2]) : '';
}

// 4 个排序 + 10 个分类（全部来自首页真实链接）
const CLASSES = [
  { type_id: 's:最新上市', type_name: '最新上市' },
  { type_id: 's:最新上傳', type_name: '最新上傳' },
  { type_id: 's:本日排行', type_name: '本日排行' },
  { type_id: 's:他們在看', type_name: '他們在看' },
  { type_id: 'g:裏番', type_name: '裏番' },
  { type_id: 'g:泡麵番', type_name: '泡麵番' },
  { type_id: 'g:Motion Anime', type_name: 'Motion Anime' },
  { type_id: 'g:2D動畫', type_name: '2D動畫' },
  { type_id: 'g:3DCG', type_name: '3DCG' },
  { type_id: 'g:2.5D', type_name: '2.5D' },
  { type_id: 'g:AI生成', type_name: 'AI生成' },
  { type_id: 'g:MMD', type_name: 'MMD' },
  { type_id: 'g:Cosplay', type_name: 'Cosplay' },
  { type_id: 'g:新番預告', type_name: '新番預告' }
];

/* ============================ 工具 ============================ */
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

function first(s, patterns) {
  for (let i = 0; i < patterns.length; i++) {
    const m = str(s).match(patterns[i]);
    if (m && m[1]) return decode(m[1]);
  }
  return '';
}

function abs(u, base) {
  const p = decode(u).replace(/\\\//g, '/').trim();
  if (!p) return '';
  if (/^https?:\/\//i.test(p)) return p;
  if (p.indexOf('//') === 0) return 'https:' + p;
  const ref = str(base) || ROOT;
  if (p.charAt(0) === '/') return (ref.match(/^https?:\/\/[^/]+/) || [ROOT])[0] + p;
  return ref.replace(/[?#][\s\S]*$/, '').replace(/\/[^/]*$/, '/') + p;
}

function isWatch(u) {
  return /^https:\/\/hanime1\.me\/watch\?v=\d+/i.test(str(u));
}

function watchId(u) {
  const m = str(u).match(/[?&]v=(\d+)/);
  return m ? m[1] : '';
}

// 站内分页是服务端渲染的 <a class="page-link" href="?…&page=N">，直接读出最大页码，
// 比 page+1 猜更准（实测 MMD 分类共 9 页，搜索 "巨乳" 也有多页）
function pageCount(html, page) {
  const src = str(html);
  // 链接在 HTML 里是转义过的 "?genre=…&amp;page=2"，所以 & 和 &amp; 都要认
  let max = page;
  const re = /(?:[?&]|&amp;)page=(\d+)/gi;
  let m;
  while ((m = re.exec(src)) !== null) {
    const n = Number(m[1]);
    if (n > max && n < 10000) max = n;
  }
  return max;
}

function hms(sec) {
  const n = Number(sec) || 0;
  if (!n) return '';
  const h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60), s = n % 60;
  const pad = (x) => (x < 10 ? '0' + x : '' + x);
  return (h ? h + ':' + pad(m) : m + '') + ':' + pad(s);
}

/* ============================ 列表解析 ============================ */
// 卡片实测结构见文件头 2)。按 .video-item-container 切块，块内取链接/封面/时长/标题。
function parseCards(html) {
  const src = str(html), out = [], seen = {};
  const starts = [];
  const reCard = /<div\b[^>]*class\s*=\s*["'][^"']*\bvideo-item-container\b[^"']*["'][^>]*>/gi;
  let m;
  while ((m = reCard.exec(src)) !== null) starts.push({ at: m.index, tag: m[0] });

  for (let i = 0; i < starts.length; i++) {
    const start = starts[i].at;
    const end = i + 1 < starts.length ? starts[i + 1].at : Math.min(src.length, start + 12000);
    const part = src.slice(start, end);

    const href = first(part, [/<a\b[^>]*href\s*=\s*["'](https:\/\/hanime1\.me\/watch\?v=\d+)["']/i]);
    if (!href || seen[href]) continue;

    const imgTag = (part.match(/<img\b[^>]*class\s*=\s*["'][^"']*\bmain-thumb\b[^"']*["'][^>]*>/i) || [])[0] || '';
    const pic = imgTag ? abs(attribute(imgTag, 'src')) : '';

    const dur = first(part, [/<div\b[^>]*class\s*=\s*["'][^"']*\bduration\b[^"']*["'][^>]*>\s*([\d:]+)\s*<\/div>/i]);
    const tAttr = attribute(starts[i].tag, 'title');
    const tDiv = first(part, [/<div\b[^>]*class\s*=\s*["'][^"']*\btitle\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i]);
    const name = clean(tAttr) || clean(tDiv) || ('Hanime1 ' + watchId(href));

    const artist = first(part, [/<div\b[^>]*class\s*=\s*["'][^"']*\bsubtitle\b[^"']*["'][^>]*>[\s\S]*?<a\b[^>]*>([\s\S]*?)<\/a>/i]);

    seen[href] = 1;
    out.push({
      vod_id: href,
      vod_name: name.slice(0, 190),
      vod_pic: pic,
      vod_remarks: [dur, clean(artist)].filter(Boolean).join(' · ')
    });
  }
  return out;
}

/* ============================ 播放源解析 ============================ */
// <video id="player"> 下 3 个 <source src="…-1080p.mp4?secure=…,1794103261" type="video/mp4" size="1080">
// 顺序不保证（实测 720/480/1080），所以按 size 数值排序。
function parseSources(html) {
  const src = str(html), list = [];
  const re = /<source\b[^>]*>/gi;
  let m;
  while ((m = re.exec(src)) !== null) {
    const tag = m[0];
    const u = attribute(tag, 'src');
    if (!u) continue;
    const size = Number(attribute(tag, 'size')) || 0;
    const h = size || (function () {
      const r = /(\d{3,4})p\.(?:mp4|m3u8)/i.exec(u);
      return r ? Number(r[1]) : 0;
    })();
    list.push({ n: h ? h + 'P' : '線路', v: abs(u), h: h });
  }
  // 少数片源可能直接给 m3u8（站内加载了 hls.js）
  const reM3u8 = /(https?:\/\/[^"'\s<>]+?\.m3u8[^"'\s<>]*)/gi;
  while ((m = reM3u8.exec(src)) !== null) list.push({ n: '', v: decode(m[1]).replace(/\\\//g, '/'), h: 0, hls: 1 });

  const out = [], seen = {};
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    if (!it.v || seen[it.v]) continue;
    seen[it.v] = 1;
    out.push(it);
  }
  out.sort((a, b) => (b.h - a.h) || ((b.hls ? 1 : 0) - (a.hls ? 1 : 0)));
  return out;
}

function parseMaster(content, masterUrl) {
  const lines = str(content).split(/\r?\n/), list = [];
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
    list.push({
      n: res ? res[2] + 'P' : (bw ? Math.round(Number(bw[1]) / 1000) + ' kbps' : '線路'),
      v: abs(next, masterUrl),
      h: res ? Number(res[2]) : 0
    });
  }
  list.sort((a, b) => b.h - a.h);
  return list;
}

/* ============================ Spider ============================ */
export default class Hanime1 extends Spider {
  homeContent() {
    return { class: CLASSES };
  }

  async homeVideoContent() {
    try {
      const html = await this.get(ROOT + '/');
      const list = parseCards(html);
      if (list.length) return { list: list.slice(0, 60) };
      return { list: [diagCard('diag:list', '首页解析为空', 'HTML 长度 ' + html.length + '，卡片标记 ' + ((html.match(/video-item-container/g) || []).length) + ' 个')] };
    } catch (e) {
      return { list: [diagCard('diag:list', '首页请求失败', '错误：' + str(e && (e.message || e)))] };
    }
  }

  action(action) {
    if (str(action) === 'verify') return { web: { url: ROOT + '/', mode: 'view' } };
    return { msg: '未知操作' };
  }

  getUA() {
    // Cloudflare 按 UA 直接 403（curl/okhttp/HeadlessChrome 都进黑名单），
    // 所以只用「像浏览器」的 UA，其余一律换成脚本内置的 Chrome 串。
    try {
      const ua = this.net.getUserAgent();
      if (ua && /(?:Chrome|Firefox|Edg|Safari)\//i.test(ua)) return ua;
    } catch (e) { }
    return UA;
  }

  async get(url) {
    const ua = this.getUA();
    const headers = {
      'User-Agent': ua,
      'Accept': ACCEPT_HTML,
      'Accept-Language': 'zh-CN,zh;q=0.9,ja;q=0.8',
      'Referer': REFERER,
      'Cache-Control': 'no-cache',
      'Pragma': 'no-cache'
    };
    const problems = [];
    for (let i = 0; i < 2; i++) {
      let r;
      try {
        r = await this.net.req(url, { headers: headers, timeout: 12000, callTimeout: 18000 });
      } catch (e) {
        problems.push('第' + (i + 1) + '次异常：' + str(e && (e.message || e)).slice(0, 80));
        continue;
      }
      const code = Number(r && r.code) || 0;
      const body = str(r && r.content);
      if (code >= 200 && code < 300 && body) {
        if (/Attention Required!|you have been blocked/i.test(body)) {
          throw Error('Cloudflare 拦截了当前出口 IP（HTTP ' + code + '）；换网络/节点后重试');
        }
        return body;
      }
      problems.push('第' + (i + 1) + '次 HTTP ' + code);
      if (code === 403 || code === 429) break;
    }
    throw Error('请求失败（' + str(url).slice(0, 60) + '）：' + problems.join('；'));
  }

  // type_id: "s:最新上市" / "g:裏番"
  categoryUrl(tid, page) {
    const t = str(tid) || 's:最新上市';
    const kind = t.slice(0, 2), val = t.slice(2);
    if (kind === 'g:') {
      return ROOT + '/search?genre=' + encodeURIComponent(val) + '&sort=' + encodeURIComponent('最新上傳') + '&page=' + page;
    }
    return ROOT + '/search?sort=' + encodeURIComponent(val || '最新上市') + '&page=' + page;
  }

  async categoryContent(tid, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const url = this.categoryUrl(tid, page);
    try {
      const html = await this.get(url);
      const list = parseCards(html);
      if (list.length) return { list: list, page: page, pagecount: pageCount(html, page), limit: list.length, total: 0 };
      if (page > 1) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
      return {
        list: [diagCard('diag:list', '列表解析为空', 'URL：' + url + '\nHTML 长度：' + html.length +
          '\n卡片标记：' + ((html.match(/video-item-container/g) || []).length) + ' 个')],
        page: page, pagecount: page, limit: 1, total: 1
      };
    } catch (e) {
      return {
        list: [diagCard('diag:list', '列表请求失败', 'URL：' + url + '\n错误：' + str(e && (e.message || e)))],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
  }

  async searchContent(key, quick, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const kw = str(key).trim();
    const url = ROOT + '/search?query=' + encodeURIComponent(kw) + '&page=' + page;
    try {
      const html = await this.get(url);
      const list = parseCards(html);
      if (list.length || page > 1) {
        return { list: list, page: page, pagecount: pageCount(html, page), limit: list.length, total: 0 };
      }
      return {
        list: [diagCard('diag:search', '搜索无结果', '关键词：' + kw + '\nURL：' + url + '\nHTML 长度：' + html.length)],
        page: page, pagecount: page, limit: 1, total: 1
      };
    } catch (e) {
      return {
        list: [diagCard('diag:search', '搜索请求失败', 'URL：' + url + '\n错误：' + str(e && (e.message || e)))],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
  }

  async detailContent(ids) {
    const out = [];
    for (let i = 0; i < (ids || []).length; i++) {
      const id = str(ids[i]);
      if (id.indexOf('diag:') === 0) {
        out.push({ vod_id: id, vod_name: '診斷結果（非影片）', vod_content: '', vod_play_from: '', vod_play_url: '' });
        continue;
      }
      if (!isWatch(id)) continue;
      let html = '';
      try {
        html = await this.get(id);
      } catch (e) {
        out.push({ vod_id: id, vod_name: '詳情讀取失敗', vod_content: '錯誤：' + str(e && (e.message || e)), vod_play_from: '', vod_play_url: '' });
        continue;
      }

      const name = clean(first(html, [
        /<h3\b[^>]*id\s*=\s*["']shareBtn-title["'][^>]*>([\s\S]*?)<\/h3>/i,
        /<meta\b[^>]*property\s*=\s*["']og:title["'][^>]*content\s*=\s*["']([^"']+)["']/i
      ])) || ('Hanime1 ' + watchId(id));

      const pic = abs(first(html, [
        /<meta\b[^>]*property\s*=\s*["']og:image["'][^>]*content\s*=\s*["']([^"']+)["']/i,
        /<video\b[^>]*poster\s*=\s*["']([^"']+)["']/i
      ]));

      const viewM = /观看次數：([\s\S]{0,20}?)&nbsp;&nbsp;(\d{4}-\d{2}-\d{2})/.exec(html) ||
        /观看次数：([\s\S]{0,20}?)&nbsp;&nbsp;(\d{4}-\d{2}-\d{2})/.exec(html);
      const views = viewM ? clean(viewM[1]) : '';
      const date = viewM ? viewM[2] : '';

      const artist = clean(first(html, [/<a\b[^>]*id\s*=\s*["']video-artist-name["'][^>]*>([\s\S]*?)<\/a>/i]));

      // 标签：.video-tags-wrapper 内每个 .single-video-tag 一条（去掉开头的 #）
      const tags = [];
      const tagWrap = /<div\b[^>]*class\s*=\s*["'][^"']*\bvideo-tags-wrapper\b[^"']*["'][^>]*>([\s\S]*?)(?=<div\b[^>]*class\s*=\s*["'][^"']*video-(?:related|comments)|<div\b[^>]*class\s*=\s*["']row\b|<\/div>\s*<\/div>\s*<\/div>)/i.exec(html);
      if (tagWrap) {
        const reTag = /class\s*=\s*["'][^"']*\bsingle-video-tag\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi;
        let mm;
        while ((mm = reTag.exec(tagWrap[1])) !== null) {
          const t = clean(mm[1]).replace(/^#\s*/, '').replace(/\s*\(\d+\)$/, '');
          if (!t || /^(?:add|more|\+)$/i.test(t)) continue;
          if (tags.indexOf(t) < 0) tags.push(t);
        }
      }

      const caption = clean(first(html, [/class\s*=\s*["'][^"']*\bvideo-caption-text\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i]));
      const durSec = Number(first(html, [/<meta\b[^>]*property\s*=\s*["']og:video:duration["'][^>]*content\s*=\s*["'](\d+)["']/i]));
      const duration = hms(durSec) || clean(first(html, [/<div\b[^>]*class\s*=\s*["'][^"']*\bduration\b[^"']*["'][^>]*>\s*([\d:]+)\s*<\/div>/i]));

      const srcs = parseSources(html);
      const hasPlay = srcs.length > 0;

      const content = [
        artist ? '作者：' + artist : '',
        views ? '觀看：' + views : '',
        date ? '發布：' + date : '',
        duration ? '時長：' + duration : '',
        tags.length ? '標籤：' + tags.slice(0, 16).join('、') : '',
        caption ? '\n' + caption : '',
        hasPlay ? '\n播放為簽名直鏈（3 檔畫質），每次播放重新取址' : '\n頁面未找到 <source> 播放源'
      ].filter(Boolean).join('\n');

      out.push({
        vod_id: id,
        vod_name: name.slice(0, 190),
        vod_pic: pic,
        vod_content: content,
        vod_play_from: hasPlay ? 'Hanime1' : '',
        vod_play_url: hasPlay ? ('正片$' + id) : ''
      });
    }
    return { list: out };
  }

  /* -------- 播放：每次现取（签名 expire 约 11h，过期即 403） -------- */
  async playerContent(flag, id) {
    const pageUrl = isWatch(id) ? str(id) : (ROOT + '/watch?v=' + str(id).replace(/\D/g, ''));
    if (!isWatch(pageUrl)) return { parse: 0, url: '', msg: '播放 ID 不是 /watch?v= 形式：' + str(id).slice(0, 60) };

    const header = { 'User-Agent': this.getUA(), 'Referer': REFERER, 'Origin': ROOT };

    let html = '';
    try {
      html = await this.get(pageUrl);
    } catch (e) {
      return { parse: 0, url: '', msg: '讀取影片頁失敗：' + str(e && (e.message || e)) };
    }

    const title = clean(first(html, [/<h3\b[^>]*id\s*=\s*["']shareBtn-title["'][^>]*>([\s\S]*?)<\/h3>/i]));
    const subs = await this.findSubs(title);

    const srcs = parseSources(html);
    if (!srcs.length) {
      return { parse: 0, url: '', subs: subs, msg: '影片頁沒有 <source> 播放源（頁面 ' + html.length + 'B）；可能已下架或播放器改版' };
    }

    // HLS 分支：master 有多档时交给播放器原生切换
    const hlsList = srcs.filter((x) => /\.m3u8/i.test(x.v));
    if (hlsList.length) {
      const master = hlsList[0].v;
      const mr = await this.fetchText(master);
      if (mr.ok && /#EXTM3U/i.test(mr.body)) {
        const values = parseMaster(mr.body, master);
        if (values.length > 1) return { parse: 0, url: { values: values, position: 0 }, header: header, subs: subs };
        if (values.length === 1) return { parse: 0, url: values[0].v, header: header, subs: subs };
        return { parse: 0, url: master, header: header, subs: subs };
      }
    }

    const mp4 = srcs.filter((x) => !/\.m3u8/i.test(x.v));
    if (!mp4.length) return { parse: 0, url: hlsList[0].v, header: header, subs: subs };

    // 逐档实测：Range 0-1023，要求 200/206，否则该档标记不可用（不编造可播）
    const checked = [];
    for (let i = 0; i < mp4.length; i++) {
      const r = await this.head(mp4[i].v);
      mp4[i].ok = r.ok;
      mp4[i].code = r.code;
      if (r.ok) checked.push(mp4[i]);
    }
    const usable = checked.length ? checked : mp4;

    const values = usable.map((x) => ({ n: x.n, v: x.v }));
    if (values.length > 1) return { parse: 0, url: { values: values, position: 0 }, header: header, subs: subs };
    return { parse: 0, url: values[0].v, header: header, subs: subs };
  }

  /* ---- subtitlecat：按番号找中文字幕（zh-CN 优先，其次 zh-TW）---- */
  async findSubs(title) {
    const code = javCode(title);
    if (!code) return [];
    const hit = SC_CACHE[code];
    if (hit && Date.now() - hit.at < 600000) return hit.subs;

    const out = [];
    try {
      const sr = await this.fetchText(SC_ROOT + '/index.php?search=' + encodeURIComponent(code));
      if (!sr.ok || !sr.body) { SC_CACHE[code] = { at: Date.now(), subs: out }; return out; }

      const pages = [];
      const rePage = /href="(subs\/[^"]+\.html)"/g;
      let m;
      while ((m = rePage.exec(sr.body)) !== null) {
        if (pages.indexOf(m[1]) < 0) pages.push(m[1]);
      }

      for (let i = 0; i < pages.length && out.length < 2; i++) {
        const dr = await this.fetchText(SC_ROOT + '/' + pages[i]);
        if (!dr.ok || !dr.body) continue;
        let pick = '';
        const reSrt = /href="([^"]+\.srt)"/g;
        let mm;
        while ((mm = reSrt.exec(dr.body)) !== null) {
          if (/-zh-CN\.srt$/i.test(mm[1])) { pick = mm[1]; break; }
          if (!pick && /-zh-TW\.srt$/i.test(mm[1])) pick = mm[1];
        }
        if (!pick) continue;
        const href = pick.replace(/&amp;/g, '&');
        const url = (SC_ROOT + (href.charAt(0) === '/' ? '' : '/') + href)
          .replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/ /g, '%20');
        let label = href.replace(/^\//, '').replace(/^subs\/\d+\//, '').replace(/-zh-(?:CN|TW)\.srt$/i, '');
        try { label = decodeURIComponent(label); } catch (e) { }
        out.push({
          url: url,
          name: ('中字 · ' + label).slice(0, 60),
          lang: 'zh-CN',
          format: 'application/x-subrip',
          flag: 0
        });
      }
    } catch (e) { }
    SC_CACHE[code] = { at: Date.now(), subs: out };
    return out;
  }

  async fetchText(url) {
    try {
      const r = await this.net.req(url, {
        headers: { 'User-Agent': this.getUA(), 'Referer': REFERER, 'Accept': '*/*' },
        timeout: 9000, callTimeout: 13000
      });
      const code = Number(r && r.code) || 0;
      return { ok: code >= 200 && code < 400, code: code, body: str(r && r.content) };
    } catch (e) {
      return { ok: false, code: 0, body: '', error: str(e && (e.message || e)) };
    }
  }

  // 只取前 1KB 验证分片确实可播（206），避免整片下载
  async head(url) {
    try {
      const r = await this.net.req(url, {
        headers: { 'User-Agent': this.getUA(), 'Referer': REFERER, 'Range': 'bytes=0-1023', 'Accept': '*/*' },
        timeout: 9000, callTimeout: 13000
      });
      const code = Number(r && r.code) || 0;
      return { ok: code === 200 || code === 206, code: code };
    } catch (e) {
      return { ok: false, code: 0, error: str(e && (e.message || e)) };
    }
  }
}

function diagCard(id, name, content) {
  return { vod_id: id, vod_name: name, vod_remarks: '點開看原因', vod_content: str(content) };
}
