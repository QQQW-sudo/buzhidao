// FongMi / CatVod QuickJS — PPP.Porn (ppp.porn) 适配 V1
// 适配: FongMi 影视 5.8.7 (Android) + QuickJS
//
// 2026-11-18 实测结论（全部来自真实请求，HTTP/2）：
//  1) **只对 HTTP/2 稳定返回正文**：本机 curl（HTTP/1.1）与 h2 都试过，h2 稳定 200 + 400KB；
//     排查时先用 tools/h2get.mjs，别被 h1 的空 body 骗。App 的 OkHttp 默认 h2，实机没问题。
//  2) 站点是 KVS 系（Kernel Video Sharing）模板：卡片 `div.item.card-video`，详情 `/v/<shortid>/`。
//  3) 列表/分页：
//       最新   /new/<page>/            （第 1 页可省 <page>：/new/）
//       熱門   /pp1/hot/<page>/        （尾页 1319，每页 24 条）
//       分类   /categories/<slug>/<page>/
//     页码从页面里的页码选择器取：`<option value="N">N</option>`，取最大值。
//  4) 搜索：`/search/?q=<kw>`，**不分页**（实测 `?page=2`、`/search/2/?q=`、KVS 的
//     `mode=async&function=get_block&...&page=2` 都返回同一批，首条完全相同）→ 单页 24 条。
//  5) 详情 `/v/<id>/`：`og:title` 标题、`og:image` 封面、`<meta itemprop="duration" content="1862">` 秒数、
//     标签是 `href="/categories/<slug>/"` 的链接文字。
//     播放地址**明文**在页面脚本里：`var stream = 'https://hokcap.ppp.porn/stream/<token>/<exp>/32000/32629/32629.m3u8';`
//     —— 没有 flashvars、没有 packer、没有 iframe。
//  6) 媒体：m3u8 是 media playlist，**AES-128**：
//       #EXT-X-KEY:METHOD=AES-128,URI="b163a2bda07e97fb.ts",IV=0x…
//       分片是相对名（326290.ts），key 也是相对 URI → 播放器按 m3u8 地址解析即可。
//     实测：key 16 字节、分片 601KB，用该 key+IV 解出首字节 0x47 且 188 对齐 → **标准 AES-128，无需代理**。
//     分片与 key 都不校验 Referer（带/不带都 200），所以直接 `parse:0` + 头即可。
//  7) `exp` 是 unix 秒（实测约 3 小时有效）→ 每次播放都重抓详情页取新地址，不缓存。
//  8) 页面里的 `_preview.mp4` / `preview.m3u8.jpg` 是预告与封面，不是正片，别当播放地址。
import { Spider } from 'catvod';

const ROOT = 'https://ppp.porn';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14, Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';

// 分类：主页入口 + 实测存在的分类（slug 来自 /categories/）
const CLASSES = [
  { type_id: 'new', type_name: '最新上架' },
  { type_id: 'hot', type_name: '熱門排行' },
  { type_id: 'cat:china-av', type_name: '中國AV' },
  { type_id: 'cat:amateur', type_name: '素人自拍' },
  { type_id: 'cat:china', type_name: '中國' },
  { type_id: 'cat:taiwan', type_name: '台灣' },
  { type_id: 'cat:japan', type_name: '日本' },
  { type_id: 'cat:hongkong', type_name: '香港' },
  { type_id: 'cat:korea', type_name: '韓國' },
  { type_id: 'cat:se-asia', type_name: '東南亞' },
  { type_id: 'cat:japan-producer', type_name: '日本片商' },
  { type_id: 'cat:91-tanhua', type_name: '91探花' },
  { type_id: 'cat:uncensored', type_name: '無碼' },
  { type_id: 'cat:released', type_name: '流出' },
  { type_id: 'cat:drama', type_name: '劇情' },
  { type_id: 'cat:cosplay', type_name: 'Cosplay' },
  { type_id: 'cat:streamer', type_name: '主播' },
  { type_id: 'cat:first-person-pov', type_name: '第一人稱' },
  { type_id: 'cat:threesome', type_name: '多P' },
  { type_id: 'cat:office-lady', type_name: 'OL' },
  { type_id: 'cat:student', type_name: '學生' },
  { type_id: 'cat:lesbian', type_name: '百合' },
  { type_id: 'cat:bdsm', type_name: 'BDSM' },
  { type_id: 'cat:acg', type_name: 'ACG' },
  { type_id: 'cat:maid', type_name: '女僕' },
  { type_id: 'cat:nurse', type_name: '護士' },
  { type_id: 'cat:pantyhose', type_name: '絲襪' },
  { type_id: 'cat:yoga-pants', type_name: '瑜伽褲' },
  { type_id: 'cat:cheongsam', type_name: '旗袍' },
  { type_id: 'cat:exhibitionists', type_name: '露出' }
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
  const u = str(url).trim();
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  if (u.charAt(0) === '/') return ROOT + u;
  return str(base).replace(/[^/]*$/, '') + u;
}

const posPage = (p) => { const n = Number(p); return n > 0 && n < 100000 ? Math.floor(n) : 1; };

export default class PppPorn extends Spider {
  getUA() {
    try { const ua = this.net.getUserAgent(); if (ua) return ua; } catch (e) { }
    return DEFAULT_UA;
  }

  async http(url, referer) {
    const headers = {
      'User-Agent': this.getUA(),
      'Accept': ACCEPT_HTML,
      'Accept-Language': 'zh-CN,zh;q=0.9,zh-TW;q=0.8',
      'Referer': referer || (ROOT + '/')
    };
    const problems = [];
    for (let i = 0; i < 3; i++) {
      try {
        const r = await this.net.req(url, { headers: headers, timeout: 15000, callTimeout: 20000 });
        if (r && r.error) { problems.push(str(r.error).slice(0, 80)); continue; }
        const code = Number(r && r.code) || 0;
        const body = str(r && r.content);
        if (code >= 200 && code < 300 && body) return { ok: true, body: body };
        problems.push('HTTP ' + code + (body ? '' : ' 空内容'));
        if (code === 404) break;
      } catch (e) {
        problems.push(str(e && (e.message || e)).slice(0, 80));
      }
    }
    return { ok: false, error: problems.join('；') || '请求失败（本站只对 HTTP/2 稳定返回正文）' };
  }

  /* ---------------- 列表 ---------------- */
  homeContent() { return { class: CLASSES }; }

  async homeVideoContent() {
    const r = await this.categoryContent('new', '1');
    return { list: (r && r.list) || [] };
  }

  listUrl(tid, page) {
    const t = str(tid);
    const p = posPage(page);
    const tail = p > 1 ? (p + '/') : '';
    if (t === 'hot') return ROOT + '/pp1/hot/' + tail;
    if (t.indexOf('cat:') === 0) return ROOT + '/categories/' + t.slice(4) + '/' + tail;
    return ROOT + '/new/' + tail;
  }

  // 卡片：<div class="item card-video ..."> 里
  //   <a href="https://ppp.porn/v/<id>/"><img data-src=… alt=标题><figcaption …>31:02</figcaption></a>
  //   <h4 class="card-video__title"><a …>标题</a></h4>
  parseCards(html) {
    const s = str(html);
    const out = [];
    const seen = {};
    const marks = [];
    const reBlock = /<div\b[^>]*class\s*=\s*["'][^"']*\bcard-video\b[^"']*["'][^>]*>/gi;
    let m;
    while ((m = reBlock.exec(s)) !== null) marks.push(m.index);
    for (let i = 0; i < marks.length; i++) {
      const part = s.slice(marks[i], i + 1 < marks.length ? marks[i + 1] : s.length);
      const link = /<a\b[^>]*href\s*=\s*["'](https?:\/\/[^"']*\/v\/[A-Za-z0-9]+\/?)["']/i.exec(part);
      if (!link) continue;
      const href = link[1];
      if (seen[href]) continue;
      const img = /<img\b[^>]*>/i.exec(part);
      let pic = img ? (attr(img[0], 'data-src') || attr(img[0], 'src')) : '';
      if (!/^https?:\/\//i.test(pic) || /video-placeholder/i.test(pic)) pic = '';
      let title = img ? attr(img[0], 'alt') : '';
      if (!title) {
        const h4 = /<h4\b[^>]*>([\s\S]*?)<\/h4>/i.exec(part);
        if (h4) title = clean(h4[1]);
      }
      title = clean(title);
      if (!title) continue;
      const dur = /<figcaption[^>]*>\s*(\d{1,2}:\d{2}(?::\d{2})?)\s*<\/figcaption>/i.exec(part);
      seen[href] = 1;
      out.push({
        vod_id: href,
        vod_name: title.slice(0, 190),
        vod_pic: pic,
        vod_remarks: dur ? dur[1] : ''
      });
    }
    return out;
  }

  // 页码选择器是 `<option value="N">N</option>`（排序项是文本值，不会被数字正则命中）
  maxPage(html, page) {
    const s = str(html);
    let max = page;
    const re = /<option\s+value\s*=\s*["'](\d+)["']/gi;
    let m;
    while ((m = re.exec(s)) !== null) {
      const n = Number(m[1]);
      if (n > max && n < 100000) max = n;
    }
    return max;
  }

  async categoryContent(tid, pg) {
    const page = posPage(pg);
    const url = this.listUrl(tid, page);
    const r = await this.http(url);
    if (!r.ok) {
      this.lastError = '列表失败：' + url + '\n' + r.error;
      return { list: [{ vod_id: 'diag:list', vod_name: '诊断：列表失败', vod_remarks: r.error, vod_content: 'URL：' + url + '\n' + r.error }], page: page, pagecount: page, limit: 1, total: 1 };
    }
    const list = this.parseCards(r.body);
    if (!list.length) {
      this.lastError = '列表为空：' + url + '（HTML ' + r.body.length + 'B）';
      return { list: [{ vod_id: 'diag:list', vod_name: '诊断：列表解析为空', vod_remarks: '点开查看', vod_content: this.lastError }], page: page, pagecount: page, limit: 1, total: 1 };
    }
    return { list: list, page: page, pagecount: this.maxPage(r.body, page), limit: list.length, total: 0 };
  }

  async searchContent(key, quick, pg) {
    const page = posPage(pg);
    const kw = str(key).trim();
    if (!kw) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
    // 站点搜索不分页：page 参数被忽略，始终返回同一批 24 条
    const url = ROOT + '/search/?q=' + encodeURIComponent(kw);
    const r = await this.http(url);
    if (!r.ok) {
      this.lastError = '搜索失败：' + url + '\n' + r.error;
      return { list: [], page: page, pagecount: page, limit: 0, total: 0, msg: r.error };
    }
    const list = this.parseCards(r.body);
    return { list: list, page: 1, pagecount: 1, limit: list.length, total: list.length };
  }

  /* ---------------- 详情 ---------------- */
  async detailContent(ids) {
    const out = [];
    const requested = Array.isArray(ids) ? ids : [ids];
    for (let i = 0; i < requested.length; i++) {
      const raw = str(requested[i]);
      if (/^diag:/.test(raw)) {
        out.push({ vod_id: raw, vod_name: 'PPP.Porn 诊断', vod_content: this.lastError || '暂无', vod_play_from: '', vod_play_url: '' });
        continue;
      }
      const m = /\/v\/([A-Za-z0-9]+)/.exec(raw);
      const vid = m ? m[1] : (/^[A-Za-z0-9]{4,}$/.test(raw) ? raw : '');
      if (!vid) continue;
      const url = ROOT + '/v/' + vid + '/';
      const r = await this.http(url);
      if (!r.ok) {
        out.push({ vod_id: url, vod_name: '详情读取失败', vod_content: 'URL：' + url + '\n' + r.error, vod_play_from: '', vod_play_url: '' });
        continue;
      }
      const html = r.body;
      const title = clean(attr((/<meta[^>]*property\s*=\s*["']og:title["'][^>]*>/i.exec(html) || [])[0] || '', 'content'))
        || clean((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '').replace(/\s*-\s*PPP\.Porn.*$/i, '');
      let pic = attr((/<meta[^>]*property\s*=\s*["']og:image["'][^>]*>/i.exec(html) || [])[0] || '', 'content');
      // 详情页封面常是 preview.m3u8.jpg，能显示；实在没有就退到列表缩略图
      // 时长在 <meta property="video:duration" content="1862"/>（秒）
      let sec = 0;
      const dm = /<meta[^>]*(?:video:duration|itemprop\s*=\s*["']duration["'])[^>]*>/i.exec(html);
      if (dm) sec = Number(attr(dm[0], 'content')) || 0;
      if (!sec) {
        const dm2 = /<meta[^>]*content\s*=\s*["'](\d{2,5})["'][^>]*(?:video:duration|duration)[^>]*>/i.exec(html);
        if (dm2) sec = Number(dm2[1]) || 0;
      }
      const tags = [];
      const reTag = /href\s*=\s*["']https?:\/\/ppp\.porn\/categories\/[a-z0-9\-]+\/["'][^>]*>([^<]{2,20})</gi;
      let tm;
      while ((tm = reTag.exec(html)) !== null) {
        const t = clean(tm[1]);
        if (t && tags.indexOf(t) < 0) tags.push(t);
      }
      const stream = this.parseStream(html);

      out.push({
        vod_id: url,
        vod_name: (title || ('PPP ' + vid)).slice(0, 190),
        vod_pic: pic,
        vod_remarks: sec > 0 ? this.mmss(sec) : '',
        vod_content: [
          sec > 0 ? '时长：' + this.mmss(sec) : '',
          tags.length ? '标签：' + tags.join('、') : '',
          stream ? '' : '未解析到播放地址（站点结构可能变了）'
        ].filter(Boolean).join('\n').slice(0, 2000),
        vod_play_from: 'PPP',
        vod_play_url: stream ? ((title || vid) + '$' + url) : ''
      });
    }
    return { list: out };
  }

  mmss(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    const pad = (n) => (n < 10 ? '0' + n : '' + n);
    return (h > 0 ? h + ':' : '') + pad(m) + ':' + pad(ss);
  }

  // var stream = 'https://hokcap.ppp.porn/stream/<token>/<exp>/32000/32629/32629.m3u8';
  parseStream(html) {
    const s = str(html);
    const m = /var\s+stream\s*=\s*['"]([^'"]+)['"]/i.exec(s)
      || /(https?:\/\/[^'"\s]+\/stream\/[^'"\s]+\.m3u8[^'"\s]*)/i.exec(s);
    if (!m) return '';
    const u = str(m[1]).replace(/\\\//g, '/').trim();
    return /^https?:\/\//i.test(u) ? u : '';
  }

  /* ---------------- 播放 ---------------- */
  // 每次都重抓详情页取新地址（exp 约 3 小时），不缓存签名 URL
  async playerContent(flag, id) {
    const raw = str(id);
    const m = /\/v\/([A-Za-z0-9]+)/.exec(raw);
    const vid = m ? m[1] : (/^[A-Za-z0-9]{4,}$/.test(raw) ? raw : '');
    if (!vid) return { parse: 0, url: '', msg: '播放参数无效' };
    const pageUrl = ROOT + '/v/' + vid + '/';
    const header = { 'User-Agent': this.getUA(), 'Referer': ROOT + '/' };

    const r = await this.http(pageUrl);
    if (!r.ok) return { parse: 1, url: pageUrl, header: header, msg: '读取详情页失败：' + r.error };

    const stream = this.parseStream(r.body);
    if (!stream) return { parse: 1, url: pageUrl, header: header, msg: '详情页里没有 var stream（站点结构可能变了）' };

    return {
      parse: 0,
      url: stream,
      header: header,
      format: 'application/x-mpegURL'
    };
  }
}
