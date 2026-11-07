// FongMi / CatVod QuickJS — Avbebe (avbebe.com) 适配 V1
// 适配: FongMi 影视 5.8.7 (Android) + QuickJS
//
// 2026-11-07 实测结论（全部来自真实请求，不是猜选择器）：
//  1) 站点是 WordPress + JNews 主题，首页 667KB，卡片是 Elementor CTA：
//       <a class="elementor-cta" href="https://avbebe.com/archives/357450">
//         <div class="elementor-cta__bg" data-bg="https://avbebe.com/wp-content/uploads/....jpg">
//         <span class="elementor-cta__title">姐妹調教飼育者 6</span>
//  2) **不走 HTML 解析，走 WordPress REST API**（更快更稳）：
//       列表   GET /wp-json/wp/v2/posts?per_page=20&page=N&_embed=1
//       分类   &categories=<id>
//       搜索   &search=<关键词>
//       _embed=1 才会带封面（_embedded['wp:featuredmedia'][0].source_url）
//       ⚠ 写成 _embed=wp:featuredmedia 不会填充，必须 _embed=1
//       总页数在响应头 x-wp-totalpages
//     分类表：GET /wp-json/wp/v2/categories?per_page=100&orderby=count&order=desc
//  3) 详情页 /archives/<id> 的播放地址在 data-item 属性里的 JSON：
//       <div id="wpfp_xxx" data-item="{&quot;sources&quot;:[{&quot;src&quot;:
//         &quot;https:\/\/52cute.com\/acg\/watch\/357450-480\/playlist.m3u8&quot;,...}]}">
//     URL 规律实测三部一致：/acg/watch/<文章ID>-480/playlist.m3u8
//  4) **没有画质分级**：只有 -480 一档，-720/-1080/-360 全部 403
//  5) **防盗链**：m3u8 和分片都要求 Referer
//       不带 Referer → 403；带 https://avbebe.com/ → m3u8 200、分片 206
//     → 所以不需要本地代理，直接 parse:0 + header 即可
//  6) 详情页没有 <track>，即没有外挂字幕
import { Spider } from 'catvod';

const ROOT = 'https://avbebe.com';
const API = ROOT + '/wp-json/wp/v2';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';
const PER_PAGE = 20;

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

// 封面 URL 里有日文/中文文件名，做一次安全编码（已编码的不要重复编码）
function encPic(u) {
  const s = str(u).trim();
  if (!s) return '';
  if (/%[0-9A-Fa-f]{2}/.test(s)) return s;
  try { return encodeURI(s); } catch (e) { return s; }
}

// 分类缓存（进程内一次）
let CATS = null;

// 兜底分类（API 不可用时用，ID 实测自 wp-json）
const FALLBACK_CLASSES = [
  { type_id: 'latest', type_name: '最新' },
  { type_id: '4380', type_name: '新番' },
  { type_id: '1087', type_name: '中文字幕' },
  { type_id: '4304', type_name: '3D動畫' },
  { type_id: '13684', type_name: '同人動畫' },
  { type_id: '13683', type_name: 'Motion Anime' },
  { type_id: '466', type_name: '動畫卡通' },
  { type_id: '7642', type_name: '綜合AV-中文字幕' },
  { type_id: '9875', type_name: '華語AV-片商' },
  { type_id: '7639', type_name: '華語AV-素人' },
  { type_id: '13685', type_name: 'MMD' },
  { type_id: '13099', type_name: 'CoserAV' }
];

export default class Avbebe extends Spider {
  getUA() {
    try {
      const ua = this.net.getUserAgent();
      if (ua) return ua;
    } catch (e) { }
    return DEFAULT_UA;
  }

  /* ---------------- HTTP ---------------- */
  async http(url, opts) {
    const o = opts || {};
    const headers = {
      'User-Agent': this.getUA(),
      'Accept': o.accept || ACCEPT_HTML,
      'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
      'Referer': o.referer || (ROOT + '/')
    };
    const problems = [];
    for (let i = 0; i < 3; i++) {
      try {
        const r = await this.net.req(url, { headers: headers, timeout: 15000, callTimeout: 20000 });
        const code = Number(r && r.code) || 0;
        const body = str(r && r.content);
        if (code >= 200 && code < 300 && body) {
          return { ok: true, code: code, body: body, headers: (r && r.headers) || {} };
        }
        if (code === 404) return { ok: false, code: 404, error: '页面不存在' };
        problems.push('HTTP ' + code);
        if (code === 403 || code === 429) break;
      } catch (e) {
        problems.push(str(e && (e.message || e)).slice(0, 60));
      }
    }
    return { ok: false, code: 0, error: problems.join('；') || '请求失败' };
  }

  async apiJson(path) {
    const r = await this.http(API + path, { accept: 'application/json' });
    if (!r.ok) return { ok: false, error: r.error };
    try {
      return { ok: true, data: JSON.parse(r.body), headers: r.headers };
    } catch (e) {
      return { ok: false, error: 'JSON 解析失败' };
    }
  }

  /* ---------------- 分类 ---------------- */
  async homeContent() {
    if (CATS && CATS.length) return { class: CATS };
    const r = await this.apiJson('/categories?per_page=100&orderby=count&order=desc&hide_empty=1');
    const list = [{ type_id: 'latest', type_name: '最新' }];
    if (r.ok && r.data && r.data.length) {
      for (let i = 0; i < r.data.length; i++) {
        const c = r.data[i];
        if (!c || !c.id) continue;
        const name = clean(c.name);
        if (!name) continue;
        list.push({ type_id: String(c.id), type_name: name.slice(0, 20) });
      }
      CATS = list;
      return { class: list };
    }
    return { class: FALLBACK_CLASSES };
  }

  async homeVideoContent() {
    const r = await this.categoryContent('latest', '1', false, {});
    return { list: (r && r.list) || [] };
  }

  action(action) {
    if (str(action) === 'verify') return { web: { url: ROOT + '/', mode: 'view' } };
    return { msg: '未知操作' };
  }

  /* ---------------- 列表 ---------------- */
  toItem(p) {
    let pic = '';
    try {
      const em = p._embedded && p._embedded['wp:featuredmedia'];
      if (em && em[0]) pic = em[0].source_url || '';
    } catch (e) { }
    const title = clean(p.title && p.title.rendered) || ('#' + p.id);
    return {
      vod_id: str(p.link || (ROOT + '/archives/' + p.id)),
      vod_name: title.slice(0, 190),
      vod_pic: encPic(pic),
      vod_remarks: ''
    };
  }

  async fetchList(query, page) {
    const r = await this.apiJson('/posts?per_page=' + PER_PAGE + '&page=' + page + '&_embed=1' + query);
    if (!r.ok) return { ok: false, error: r.error };
    const arr = Array.isArray(r.data) ? r.data : [];
    const list = [];
    for (let i = 0; i < arr.length; i++) if (arr[i] && arr[i].id) list.push(this.toItem(arr[i]));
    let pages = Number(r.headers['x-wp-totalpages'] || r.headers['X-WP-TotalPages'] || 0);
    if (!pages) pages = page + 1;
    return { ok: true, list: list, pages: pages };
  }

  async categoryContent(tid, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const t = str(tid);
    const q = (t && t !== 'latest') ? ('&categories=' + encodeURIComponent(t)) : '';
    const r = await this.fetchList(q, page);
    if (!r.ok) {
      return {
        list: [{
          vod_id: 'diag:list', vod_name: '诊断：列表请求失败', vod_remarks: '点开查看原因',
          vod_content: '接口：/wp-json/wp/v2/posts?per_page=' + PER_PAGE + '&page=' + page + q + '\n错误：' + r.error
        }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
    if (!r.list.length) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
    return { list: r.list, page: page, pagecount: r.pages, limit: r.list.length, total: 0 };
  }

  async searchContent(key, quick, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const kw = str(key).trim();
    if (!kw) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
    const r = await this.fetchList('&search=' + encodeURIComponent(kw), page);
    if (!r.ok) {
      return {
        list: [{
          vod_id: 'diag:search', vod_name: '诊断：搜索失败', vod_remarks: '点开查看原因',
          vod_content: '关键词：' + kw + '\n错误：' + r.error
        }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
    return { list: r.list, page: page, pagecount: r.list.length ? r.pages : page, limit: r.list.length, total: 0 };
  }

  /* ---------------- 详情 ---------------- */
  // A 型：data-item 里的 JSON（HTML 实体已转义，先去转义再解析）
  parsePlayer(html) {
    const m = /data-item\s*=\s*"([^"]*)"/i.exec(str(html));
    if (!m) return null;
    let raw = m[1].replace(/&quot;/g, '"').replace(/&#0*34;/g, '"').replace(/&amp;/g, '&').replace(/\\\//g, '/');
    let o = null;
    try { o = JSON.parse(raw); } catch (e) {
      // 兜底：直接正则抓 m3u8
      const s = /https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/.exec(raw);
      return s ? { src: s[0], duration: 0 } : null;
    }
    if (!o) return null;
    let src = '';
    const ss = o.sources || [];
    for (let i = 0; i < ss.length; i++) {
      if (ss[i] && /\.m3u8/i.test(str(ss[i].src))) { src = str(ss[i].src); break; }
    }
    return src ? { src: src, duration: Number(o.duration) || 0 } : null;
  }

  // B 型：页面里嵌 <iframe src="https://play.52cute.com/e/<id>">，
  //        该页里有签名 m3u8（https://pb.52cute.com/v/<id>/<过期>/<hash>/index.m3u8）
  //        实测 pb.52cute.com 的分片**不校验 Referer**
  findEmbed(html) {
    const s = str(html);
    const re = /<iframe\b[^>]*src\s*=\s*["']([^"']+)["']/gi;
    let m;
    while ((m = re.exec(s)) !== null) {
      const u = m[1].replace(/&amp;/gi, '&');
      // 排除广告位
      if (/whitetrafsa|googlesyndication|doubleclick|ads?\//i.test(u)) continue;
      if (/52cute\.com\/(?:e|v)\//i.test(u) || /\/e\/[A-Za-z0-9_-]{6,}/.test(u)) return u;
    }
    return '';
  }

  // 统一解析：先 A 型（页面自带），再 B 型（iframe 里现取）
  async resolveStream(html, pageUrl) {
    const direct = this.parsePlayer(html);
    if (direct && direct.src) return direct;

    const embed = this.findEmbed(html);
    if (!embed) return null;

    const r = await this.http(embed, { referer: pageUrl });
    if (!r.ok) return null;
    const m = /https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/i.exec(r.body.replace(/\\\//g, '/'));
    return m ? { src: m[0], duration: 0 } : null;
  }

  async detailContent(ids) {
    const list = [];
    for (let i = 0; i < (ids || []).length; i++) {
      const id = str(ids[i]);
      if (id.indexOf('diag:') === 0) {
        list.push({ vod_id: id, vod_name: '诊断结果（非影片）', vod_content: id.slice(5), vod_play_from: '', vod_play_url: '' });
        continue;
      }
      if (!/^https?:\/\/avbebe\.com\/archives\/\d+/i.test(id)) continue;
      const r = await this.http(id);
      if (!r.ok) {
        list.push({ vod_id: id, vod_name: '详情读取失败', vod_content: '错误：' + r.error, vod_play_from: '', vod_play_url: '' });
        continue;
      }
      const html = r.body;
      const name = clean((/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html) || [])[1] || '');
      const pic = encPic((/<meta\b[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i.exec(html) || [])[1] || '');
      const desc = clean((/<meta\b[^>]*property=["']og:description["'][^>]*content=["']([^"']*)["']/i.exec(html) || [])[1] || '');
      const player = await this.resolveStream(html, id);

      const content = [
        desc ? desc.slice(0, 500) : '',
        player && player.duration ? '\n時長：' + Math.round(player.duration / 60) + ' 分鐘' : ''
      ].filter(Boolean).join('\n');

      list.push({
        vod_id: id,
        vod_name: name || ('#' + (id.match(/\d+/) || [''])[0]),
        vod_pic: pic,
        vod_content: content,
        vod_play_from: 'Avbebe',
        vod_play_url: player ? ('播放$' + id) : ''
      });
    }
    return { list: list };
  }

  /* ---------------- 播放 ----------------
     实测：m3u8 与分片都校验 Referer，带上 https://avbebe.com/ 即可（m3u8 200、分片 206），
     所以不需要本地代理，直接 parse:0 + header。
  */
  async playerContent(flag, id) {
    const ua = this.getUA();
    const pageUrl = str(id);
    if (!/^https?:\/\/avbebe\.com\/archives\/\d+/i.test(pageUrl)) {
      return { parse: 0, url: '', msg: '播放参数无效' };
    }
    const header = { 'User-Agent': ua, 'Referer': ROOT + '/' };

    const r = await this.http(pageUrl);
    if (!r.ok) return { parse: 1, url: pageUrl, header: header, msg: '读取影片页失败：' + r.error };

    const player = await this.resolveStream(r.body, pageUrl);
    if (!player || !player.src) {
      return { parse: 1, url: pageUrl, header: header, msg: '页面里没有找到播放地址' };
    }

    return {
      parse: 0,
      url: player.src,
      header: header,
      format: 'application/x-mpegURL'
    };
  }
}
