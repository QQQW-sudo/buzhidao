// FongMi / CatVod QuickJS — Xasiat (xasiat.com) 适配 V1
// 适配: FongMi 影视 5.8.7 (Android) + QuickJS
//
// 2026-11-07 实测结论（全部来自真实请求）：
//  1) 站点是 **KVS（Kernel Video Sharing）** 内核，路径 /ja/...
//     分类页：/ja/latest-updates/、/ja/top-rated/、/ja/most-popular/、/ja/categories/<slug>/
//     **分页是 AJAX 的，但服务端接受 ?from=<页码>**（实测 from=2 与第1页内容不同）
//     搜索：/ja/search/<关键词>/，翻页是路径式 /ja/search/<关键词>/<页码>/
//       （注意：搜索用 ?from=2 无效，必须用路径式）
//  2) 列表卡片：
//       <div class="item"><a href="/ja/videos/<id>/<slug>/" title="标题">
//         <img data-original="https://pic.xascdn.li/contents/videos_screenshots/..." 
//              data-preview=".../132401_preview.mp4/">   ← preview 是预告片，**不能当播放地址**
//  3) 播放配置在详情页的 flashvars 里（不是 JSON，是 JS 字面量）：
//       video_url:      .../132401.mp4/?v-acctoken=...        ← SD
//       video_alt_url:  .../132401_source.mp4/?v-acctoken=... ← Best Quality（高清）
//     两档都实测可播：请求返回 302 → cabhs-ocrs3.xascdn.li/remote_control.php?file=...
//     跟随重定向后 206 video/mp4。FongMi/ExoPlayer 默认跟随重定向，所以直接 parse:0 即可。
//  4) **陷阱**：event_reporting2 里也有一个同样的 .mp4?v-acctoken= 地址（埋点用），
//     以及 data-preview 的 _preview.mp4。都不能当播放地址。
//  5) 防盗链：CDN 直链本身不校验 Referer（带不带都能 302），但统一带上更稳。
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


const ROOT = 'https://www.xasiat.com';
const LANG = '/ja';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14, Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';

// type_id 直接就是语言目录下的路径片段
const CLASSES = [
  { type_id: 'latest-updates', type_name: '新着' },
  { type_id: 'top-rated', type_name: '視聴率の高い' },
  { type_id: 'most-popular', type_name: '人気' },
  { type_id: 'categories/jav', type_name: 'JAV' },
  { type_id: 'categories/jav-uncensored', type_name: 'JAV 無修正' },
  { type_id: 'categories/jav-amateur', type_name: 'JAV 素人' },
  { type_id: 'categories/gravure-idols', type_name: 'グラビア' },
  { type_id: 'categories/amateur3', type_name: '素人' },
  { type_id: 'categories/china-taiwan', type_name: '中国・台湾' },
  { type_id: 'categories/southeast-asia', type_name: '東南アジア' },
  { type_id: 'categories/korea', type_name: '韓国' },
  { type_id: 'categories/western-girls', type_name: '欧米' }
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

function attribute(tag, name) {
  const re = new RegExp('\\b' + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", 'i');
  const m = str(tag).match(re);
  return m ? decode(m[1] || m[2] || m[3] || '') : '';
}

/* 封面地址归一化：
   - 站点 lazy-load 用 data-original / data-webp，新模板可能换 data-src / data-lazy-src
   - 可能出现 //pic... 或 /contents/...，旧逻辑会直接丢掉，导致整页无封面
   - data:image/gif... 是占位图，必须跳过 */
function absPic(u) {
  const p = str(u).trim();
  if (!p || /^(?:data:|blob:|javascript:)/i.test(p)) return '';
  if (/^\/\//.test(p)) return 'https:' + p;
  if (/^https?:\/\//i.test(p)) return p;
  if (p.charAt(0) === '/') return ROOT + p;
  return '';
}

function pickPic(tag) {
  const order = ['data-original', 'data-webp', 'data-src', 'data-lazy-src', 'data-image', 'src'];
  for (let i = 0; i < order.length; i++) {
    const v = absPic(attribute(tag, order[i]));
    if (v && !/(?:blank|lazy|placeholder|spacer|1x1|transparent)/i.test(v)) return v;
  }
  const ss = attribute(tag, 'srcset') || attribute(tag, 'data-srcset');
  if (ss) {
    const first = ss.split(',')[0].trim().split(/\s+/)[0];
    const v = absPic(first);
    if (v) return v;
  }
  return '';
}

/* 封面兜底：
   实测 pic.xascdn.li → xasiat-pic.b-cdn.net 在部分 DNS（如 223.5.5.5）下被污染成 127.0.0.1，
   于是整页封面空白，而视频 CDN（cabhs-ocrs3）解析正常 → “能播但没图”。
   这里把封面统一交给 wsrv.nl 取图（服务端拉取，绕开本地 DNS）。 */
function cover(u) {
  const p = absPic(u);
  if (!p) return '';
  if (!/xascdn\.li|b-cdn\.net/i.test(p)) return p;
  return 'https://wsrv.nl/?url=' + encodeURIComponent(p) + '&w=480&fit=cover';
}

// flashvars 是 JS 对象字面量（单引号），不是 JSON，逐字段取
function flash(html, key) {
  const re = new RegExp('\\b' + key + "\\s*:\\s*'((?:[^'\\\\]|\\\\.)*)'", 'i');
  const m = re.exec(str(html));
  if (!m) return '';
  return m[1].replace(/\\'/g, "'").replace(/\\\//g, '/').replace(/&amp;/g, '&');
}

export default class Xasiat extends Spider {
  getUA() {
    try {
      const ua = this.net.getUserAgent();
      if (ua) return ua;
    } catch (e) { }
    return DEFAULT_UA;
  }

  async http(url) {
    const headers = {
      'User-Agent': this.getUA(),
      'Accept': ACCEPT_HTML,
      'Accept-Language': 'ja,en;q=0.8',
      'Referer': ROOT + LANG + '/'
    };
    const problems = [];
    for (let i = 0; i < 3; i++) {
      try {
        const r = await this.net.req(url, { headers: headers, timeout: 15000, callTimeout: 20000 });
        const code = Number(r && r.code) || 0;
        const body = str(r && r.content);
        // 搜索页会返回 404 但正文是正常结果，所以只看正文
        if (body && (code >= 200 && code < 300 || (code === 404 && body.length > 20000))) {
          return { ok: true, body: body, code: code };
        }
        problems.push('HTTP ' + code);
        if (code === 403 || code === 429) break;
      } catch (e) {
        problems.push(str(e && (e.message || e)).slice(0, 60));
      }
    }
    return { ok: false, error: problems.join('；') || '请求失败' };
  }

  homeContent() {
    return { class: CLASSES };
  }

  async homeVideoContent() {
    const r = await this.categoryContent('latest-updates', '1', false, {});
    return { list: (r && r.list) || [] };
  }

  action(action) {
    if (str(action) === 'verify') return { web: { url: ROOT + LANG + '/', mode: 'view' } };
    return { msg: '未知操作' };
  }

  /* ---------------- 列表 ---------------- */
  parseCards(html) {
    const src = str(html), out = [], seen = {};
    const re = /<a\b([^>]*href\s*=\s*["']([^"']*\/videos\/\d+\/[^"']*)["'][^>]*)>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(src)) !== null) {
      const href = m[2];
      const idm = /\/videos\/(\d+)\//.exec(href);
      if (!idm) continue;
      const vid = idm[1];
      if (seen[vid]) continue;
      const inner = m[3] || '';
      const img = /<img\b[^>]*>/i.exec(inner);
      const pic = img ? cover(pickPic(img[0])) : '';
      let title = attribute('<a ' + m[1] + '>', 'title');
      if (!title && img) title = attribute(img[0], 'alt');
      if (!title) title = clean(inner);
      seen[vid] = 1;
      // 必须保留完整 slug 路径：/ja/videos/<id>/<slug>/，
      // 只留 /videos/<id>/ 会 404（实测）
      const abs = /^https?:\/\//i.test(href) ? href : (ROOT + href);
      out.push({
        vod_id: abs,
        vod_name: (title || ('#' + vid)).slice(0, 190),
        vod_pic: pic,
        vod_remarks: ''
      });
    }
    return out;
  }

  // 分页块里 from:N 的最大值
  maxFrom(html) {
    let max = 1;
    const re = /from\s*:\s*(\d+)/gi;
    const s = str(html);
    let m;
    while ((m = re.exec(s)) !== null) {
      const n = Number(m[1]);
      if (n > max) max = n;
    }
    return max;
  }

  async categoryContent(tid, pg) {
    const page = Math.max(1, Number(pg) || 1);
    let t = str(tid) || 'latest-updates';
    if (!/^[a-z0-9\-\/]+$/i.test(t)) t = 'latest-updates';
    const base = ROOT + LANG + '/' + t + '/';
    const url = page <= 1 ? base : (base + '?from=' + page);
    const r = await this.http(url);
    if (!r.ok) {
      return {
        list: [{
          vod_id: 'diag:list', vod_name: '诊断：列表请求失败', vod_remarks: '点开查看原因',
          vod_content: 'URL：' + url + '\n错误：' + r.error
        }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
    const list = this.parseCards(r.body);
    if (!list.length) {
      return {
        list: [{
          vod_id: 'diag:list', vod_name: '诊断：列表解析为空', vod_remarks: '点开查看原因',
          vod_content: 'URL：' + url + '\nHTML长度：' + r.body.length +
            '\n/videos/ 出现次数：' + ((r.body.match(/\/videos\/\d+/g) || []).length)
        }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
    const max = this.maxFrom(r.body);
    return { list: list, page: page, pagecount: Math.max(page + 1, max), limit: list.length, total: 0 };
  }

  async searchContent(key, quick, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const kw = str(key).trim();
    if (!kw) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
    const e = encodeURIComponent(kw);
    // 搜索翻页是路径式：/ja/search/<kw>/<page>/
    const url = ROOT + LANG + '/search/' + e + '/' + (page > 1 ? page + '/' : '');
    const r = await this.http(url);
    if (!r.ok) {
      return {
        list: [{
          vod_id: 'diag:search', vod_name: '诊断：搜索失败', vod_remarks: '点开查看原因',
          vod_content: '关键词：' + kw + '\nURL：' + url + '\n错误：' + r.error
        }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
    const list = this.parseCards(r.body);
    return { list: list, page: page, pagecount: list.length ? page + 1 : page, limit: list.length, total: 0 };
  }

  /* ---------------- 详情 / 播放 ---------------- */
  // 从 flashvars 里取两档播放地址（SD + Best Quality）
  parsePlayer(html) {
    const sd = flash(html, 'video_url');
    const hq = flash(html, 'video_alt_url');
    const sdText = flash(html, 'video_url_text') || 'SD';
    const hqText = flash(html, 'video_alt_url_text') || 'Best Quality';
    const values = [];
    // 高清放前面，FongMi 默认取第一个
    if (/^https?:\/\//i.test(hq)) values.push({ n: hqText, v: hq });
    if (/^https?:\/\//i.test(sd)) values.push({ n: sdText, v: sd });
    return {
      values: values,
      title: flash(html, 'video_title'),
      models: flash(html, 'video_models'),
      tags: flash(html, 'video_tags'),
      cats: flash(html, 'video_categories')
    };
  }

  async detailContent(ids) {
    const list = [];
    for (let i = 0; i < (ids || []).length; i++) {
      const id = str(ids[i]);
      if (id.indexOf('diag:') === 0) {
        list.push({ vod_id: id, vod_name: '诊断结果（非影片）', vod_content: id.slice(5), vod_play_from: '', vod_play_url: '' });
        continue;
      }
      if (!/\/videos\/\d+/i.test(id)) continue;
      const r = await this.http(id);
      if (!r.ok) {
        list.push({ vod_id: id, vod_name: '详情读取失败', vod_content: '错误：' + r.error, vod_play_from: '', vod_play_url: '' });
        continue;
      }
      const p = this.parsePlayer(r.body);
      const og = (/<meta\b[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i.exec(r.body) || [])[1] || '';
      const pic = cover(og);
      const name = clean(p.title) || ('#' + (id.match(/\/videos\/(\d+)/) || ['', ''])[1]);

      const content = [
        p.models ? '女優：' + clean(p.models) : '',
        p.cats ? '分類：' + clean(p.cats) : '',
        p.tags ? '標籤：' + clean(p.tags) : ''
      ].filter(Boolean).join('\n');

      list.push({
        vod_id: id,
        vod_name: name.slice(0, 190),
        vod_pic: pic,
        vod_content: content,
        vod_play_from: 'Xasiat',
        vod_play_url: p.values.length ? ('播放$' + id) : ''
      });
    }
    return { list: list };
  }

  async playerContent(flag, id) {
    const ua = this.getUA();
    const pageUrl = str(id);
    if (!/\/videos\/\d+/i.test(pageUrl)) return { parse: 0, url: '', msg: '播放参数无效' };

    const header = { 'User-Agent': ua, 'Referer': ROOT + LANG + '/' };
    const r = await this.http(pageUrl);
    if (!r.ok) return { parse: 1, url: pageUrl, header: header, msg: '读取详情页失败：' + r.error };

    const subs = await scFindSubs(this.net, scTitle(r.body) + ' ' + pageUrl);
    const p = this.parsePlayer(r.body);
    if (!p.values.length) return { parse: 1, url: pageUrl, header: header, subs: subs, msg: '页面里没有找到播放地址' };

    // 两档：Best Quality / SD
    if (p.values.length > 1) {
      return { parse: 0, url: { values: p.values, position: 0 }, header: header, format: 'video/mp4', subs: subs };
    }
    return { parse: 0, url: p.values[0].v, header: header, format: 'video/mp4', subs: subs };
  }
}
