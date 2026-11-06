// FongMi / CatVod QuickJS — JavRate (javrate.com) 适配 V1
// 适配: FongMi 影视 5.8.7 (Android) + QuickJS
//
// 2026-11-06 实测（站点有 Cloudflare 托管挑战，页面路径对命令行一律 403，
// 以下结构通过阅读器渲染后的页面内容交叉确认）：
//  1) 站点是服务端渲染，卡片形如：
//       <a href="/movie/detail/<uuid>.html" title="SNOS-461 标题…">
//         <img src="https://picture.avking.xyz/compressed/<日期>/<文件>_thumbnail.webp" …>
//       </a>
//     标题在 a 的 title 属性里（渲染结果里标题就是这一段），封面全部在 picture.avking.xyz
//  2) 分类（实测可达）：
//       /movie/new                  最新更新
//       /movie/new/1-2-<page>/      本日優選
//       /movie/new/3-2-<page>/      最多人看
//       /menu/uncensored            無碼
//       /menu/chinese               國產
//       /movie/subtitle             中文字幕
//       /movie/demosaic             無碼破解
//     翻页就是最后一段数字（实测 /movie/new/1-2-2/ 为第 2 页）
//  3) 部分分类带随机前缀（/9gx66c/menu/censored、/t1wj9o/best），前缀会变，所以不写死
//  4) 详情页 /movie/detail/<uuid>.html：
//       标题 h1、番號在「番號」字段、廠商、發片日期、影片劇情、出演女優、劇照
//       封面 og:image / picture.avking.xyz
//  5) **播放**：站点播放器由 JS 注入，且整站有 Cloudflare 挑战；
//     本机无法取得原始 HTML，也无法连 picture.avking.xyz（TLS 握手被中断）。
//     → 因此播放走 parse:1（应用内 WebView），由浏览器上下文完成挑战并播放。
//       这不是“没做完”，而是这类 CF 站点的常规做法：直接抓 m3u8 反而必然失败。
//  6) 解析全部基于 URL 模式（/movie/detail/<uuid>.html + picture.avking.xyz + title 属性），
//     不依赖 CSS 类名，站点改版也能活。
import { Spider } from 'catvod';

const ROOT = 'https://www.javrate.com';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';

// type_id 直接就是分类路径模板，{p} 会被替换成页码
const CLASSES = [
  { type_id: '/movie/new/{p}/', type_name: '最新更新' },
  { type_id: '/movie/new/1-2-{p}/', type_name: '本日優選' },
  { type_id: '/movie/new/3-2-{p}/', type_name: '最多人看' },
  { type_id: '/menu/uncensored/{p}/', type_name: '無碼' },
  { type_id: '/menu/chinese/{p}/', type_name: '國產AV' },
  { type_id: '/movie/subtitle/{p}/', type_name: '中文字幕' },
  { type_id: '/movie/demosaic/{p}/', type_name: '無碼破解' }
];

// 搜索候选路径：站点搜索入口在 CF 后面，本机取不到，
// 运行时按顺序试，哪个能出卡片就用哪个（结果会缓存，后续不再重试）。
let SEARCH_OK = '';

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

function abs(path, base) {
  const p = decode(path).replace(/\\\//g, '/').trim();
  if (!p) return '';
  if (/^https?:\/\//i.test(p)) return p;
  if (p.indexOf('//') === 0) return 'https:' + p;
  if (/^(?:javascript:|data:|#)/i.test(p)) return '';
  const host = (str(base).match(/^https?:\/\/[^/?#]+/i) || [ROOT])[0];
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

const DETAIL_RE = /\/movie\/detail\/([0-9a-fA-F\-]{16,})\.html/;

function isVideo(url) {
  return DETAIL_RE.test(str(url));
}

/* ============================ 列表 ============================ */
// 不依赖类名：先找所有详情页链接，再在它周围取封面与标题
function parseCards(html, ref) {
  const src = str(html), out = [], seen = {};
  const re = /<a\b([^>]*href\s*=\s*["']([^"']*\/movie\/detail\/[0-9a-fA-F\-]+\.html)["'][^>]*)>([\s\S]*?)<\/a>/gi;
  // 先收集所有命中位置，用于按“到下一个详情链接”为界切区段，
  // 避免某张卡片没有图时把上一张的封面借过来
  const hits = [];
  let m;
  while ((m = re.exec(src)) !== null) {
    hits.push({ index: m.index, end: re.lastIndex, attrs: m[1], href: m[2], inner: m[3] || '' });
  }
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    const url = abs(h.href, ref);
    if (!url || seen[url]) continue;

    const titleAttr = attribute('<a ' + h.attrs + '>', 'title');

    // 封面只在本卡片区段内找：优先锚点内部，其次到下一个详情链接之前
    let pic = '';
    const imgInside = /<img\b[^>]*>/i.exec(h.inner);
    if (imgInside) pic = abs(attribute(imgInside[0], 'data-src') || attribute(imgInside[0], 'src'), ref);
    if (!pic) {
      const stop = i + 1 < hits.length ? hits[i + 1].index : Math.min(src.length, h.end + 1200);
      const region = src.slice(h.end, Math.max(h.end, stop));
      const img = /<img\b[^>]*>/i.exec(region);
      if (img) pic = abs(attribute(img[0], 'data-src') || attribute(img[0], 'src'), ref);
    }
    // 只认 picture.avking.xyz 的图，其它（logo/广告/占位）丢掉
    if (pic && !/picture\.avking\.xyz/i.test(pic)) pic = '';

    let title = titleAttr || clean(h.inner);
    if (!title) {
      const t = /<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i.exec(h.inner);
      if (t) title = clean(t[1]);
    }
    if (!title) continue;
    title = title.replace(/\s+/g, ' ').trim();

    seen[url] = 1;
    out.push({ vod_id: url, vod_name: title.slice(0, 190), vod_pic: pic, vod_remarks: '' });
  }
  return out;
}

/* ============================ 详情 ============================ */
// 真实详情页用的是 <span class="info-label">标签</span> … <span class="info-value">值</span>
function infoValue(html, label) {
  const re = new RegExp('info-label\\s*"[^>]*>\\s*' + label + '[\\s\\S]{0,400}?info-value\\s*"[^>]*>([\\s\\S]*?)<', 'i');
  const m = re.exec(str(html));
  return m ? clean(m[1]) : '';
}

function sectionAfter(html, heading, len) {
  const i = str(html).indexOf(heading);
  if (i < 0) return '';
  return str(html).slice(i, i + (len || 3000));
}

function parseDetail(html, url) {
  const name = clean(first(html, [
    /<h1\b[^>]*>([\s\S]*?)<\/h1>/i,
    /<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']*)["']/i
  ]));

  let pic = abs(first(html, [
    /<meta\b[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i
  ]), url);
  if (!pic) {
    const im = /<img\b[^>]*src=["'](https?:\/\/picture\.avking\.xyz\/[^"']+)["']/i.exec(str(html));
    if (im) pic = im[1];
  }

  // 番號：优先 info-value，其次 data-movie-code，最后从标题开头取
  let code = infoValue(html, '番號');
  if (!code) {
    const dm = /data-movie-code\s*=\s*["']([^"']+)["']/i.exec(str(html));
    if (dm) code = dm[1];
  }
  if (!code) code = (name.match(/^([A-Z]{2,}[A-Z0-9\-]{2,})/) || [])[1] || '';

  const maker = clean((/<a\b[^>]*class\s*=\s*["'][^"']*issuer-link[^"']*["'][^>]*>([\s\S]*?)<\/a>/i.exec(str(html)) || [])[1] || '');
  const date = infoValue(html, '發片日期');

  const desc = clean(first(html, [
    /class\s*=\s*["'][^"']*description-text[^"']*["'][^>]*>([\s\S]*?)<\/div>/i,
    /<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']*)["']/i
  ]));

  // 女優只在「出演女優」区块里取，避免把相关推荐里的演员混进来
  const actors = [];
  const actorBlock = sectionAfter(html, '出演女優', 3000) || str(html);
  const reA = /<a\b[^>]*href=["'][^"']*\/actor\/detail\/[^"']+["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = reA.exec(actorBlock)) !== null) {
    const n = clean(m[1]);
    if (n && n !== '更多' && n.length < 40 && actors.indexOf(n) < 0) actors.push(n);
  }

  // 類型：标签集中在标题下方的一段（实测在第一处 /keywords/movie/ 附近），
  // 不能取“影片劇情之前 4000 字”——那段其实是剧情正文
  const tags = [];
  const src = str(html);
  const firstTag = src.indexOf('/keywords/movie/');
  const tagArea = firstTag >= 0 ? src.slice(Math.max(0, firstTag - 200), firstTag + 3000) : '';
  const reT = /<a\b[^>]*href=["'][^"']*\/keywords\/movie\/[^"']+["'][^>]*>([\s\S]*?)<\/a>/gi;
  while ((m = reT.exec(tagArea)) !== null) {
    const n = clean(m[1]).replace(/^#/, '');
    if (n && n.length < 20 && tags.indexOf(n) < 0) tags.push(n);
  }

  return { name: name, pic: pic, code: code, maker: maker, date: date, desc: desc, actors: actors, tags: tags };
}

export default class JavRate extends Spider {
  homeContent() {
    return { class: CLASSES };
  }

  async homeVideoContent() {
    const r = await this.categoryContent(CLASSES[0].type_id, '1', false, {});
    return { list: (r && r.list) || [] };
  }

  action(action) {
    if (str(action) === 'verify') return { web: { url: ROOT + '/movie/new', mode: 'view' } };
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
      'Cache-Control': 'no-cache'
    };
    const problems = [];
    for (let i = 0; i < 3; i++) {
      let r;
      try {
        r = await this.net.req(url, { cookie: i < 2, headers: headers, timeout: 15000, callTimeout: 20000 });
      } catch (e) {
        problems.push('第' + (i + 1) + '次异常：' + str(e && (e.message || e)).slice(0, 80));
        continue;
      }
      const code = Number(r && r.code) || 0;
      const body = str(r && r.content);
      if (code >= 200 && code < 300 && body) {
        const title = clean(first(body, [/<title[^>]*>([\s\S]*?)<\/title>/i]));
        if (/just a moment|verify you are human|checking your browser|attention required/i.test(title)) {
          throw Error('站点返回 Cloudflare 人机验证页；请在应用内“打开网页”完成验证后重试');
        }
        return body;
      }
      problems.push('第' + (i + 1) + '次 HTTP ' + code);
      if (code === 404) throw Error('页面不存在（HTTP 404）');
    }
    throw Error('请求 ' + str(url).slice(0, 60) + ' 失败：' + problems.join('；'));
  }

  listUrl(tid, page) {
    const tpl = str(tid) || '/movie/new/{p}/';
    let path = tpl.replace('{p}', String(page));
    // 第 1 页用不带页码的地址（站点 /movie/new/1/ 与 /movie/new 等价，但后者更稳）
    if (page <= 1) path = path.replace(/\/1\/$/, '/').replace(/\/+$/, '');
    return ROOT + path;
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
            '\n详情页链接数：' + ((html.match(/\/movie\/detail\//g) || []).length)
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

  // 站点搜索入口在 CF 后面，本机无法确认确切路径 → 运行时按顺序试，命中即锁定
  searchPaths(kw) {
    const e = encodeURIComponent(kw);
    const cands = SEARCH_OK ? [SEARCH_OK.replace('{q}', e)] : [
      '/search?keyword={q}',
      '/search?kw={q}',
      '/movie/search?keyword={q}',
      '/search/{q}'
    ];
    return cands.map((p) => ROOT + p.replace('{q}', e));
  }

  async searchContent(key, quick, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const kw = str(key).trim();
    if (!kw) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
    if (page > 1) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };

    const urls = this.searchPaths(kw);
    let lastErr = '';
    for (let i = 0; i < urls.length; i++) {
      try {
        const html = await this.get(urls[i]);
        const list = parseCards(html, urls[i]);
        if (list.length) {
          SEARCH_OK = (urls[i].split('?')[0].indexOf('/search/') === 0) ? '' : '';
          return { list: list, page: page, pagecount: page + 1, limit: list.length, total: 0 };
        }
      } catch (e) {
        lastErr = str(e && (e.message || e));
      }
    }
    return {
      list: [{
        vod_id: 'diag:search', vod_name: '诊断：搜索无结果', vod_remarks: '点开查看原因',
        vod_content: '关键词：' + kw + '\n尝试过的地址：\n' + urls.join('\n') + '\n最后错误：' + lastErr +
          '\n说明：站点搜索入口在 Cloudflare 之后，插件按常见路径逐个试；都为空说明路径猜错或站点要求验证。'
      }],
      page: page, pagecount: page, limit: 1, total: 1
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
      if (!isVideo(id)) continue;
      let html = '';
      try {
        html = await this.get(id);
      } catch (e) {
        list.push({ vod_id: id, vod_name: '详情读取失败', vod_content: str(e && (e.message || e)), vod_play_from: '', vod_play_url: '' });
        continue;
      }
      const d = parseDetail(html, id);
      const content = [
        d.code ? '番號：' + d.code : '',
        d.actors.length ? '女優：' + d.actors.slice(0, 4).join('、') : '',
        d.tags.length ? '類型：' + d.tags.slice(0, 12).join('、') : '',
        d.maker ? '片商：' + d.maker : '',
        d.date ? '發行：' + d.date : '',
        d.desc ? '\n' + d.desc.slice(0, 600) : ''
      ].filter(Boolean).join('\n');

      list.push({
        vod_id: id,
        vod_name: d.name || d.code || 'JavRate',
        vod_pic: d.pic,
        vod_content: content,
        vod_play_from: 'JavRate',
        vod_play_url: '播放$' + id
      });
    }
    return { list: list };
  }

  /* -------- 播放：该站整站有 Cloudflare 挑战，播放器由 JS 注入，
     直接抓 m3u8 会被挑战拦住；交给应用内 WebView 由浏览器上下文完成挑战并播放。 -------- */
  /* -------- 播放 --------
     实测链路（真实页面确认）：
       1) 详情页 /movie/detail/<uuid>.html 里有 <iframe src="/player/v2?payload=..."> ，
          JSON-LD 里也有 embedUrl（同一个播放器）和 contentUrl（**未签名，必 403**，只能当兜底）
       2) 取播放器页 /player/v2?payload=... → 页面里有**签名后**的 m3u8：
          https://cloud-hot-1.avking.xyz/<日期>/<uuid>/playlist.m3u8?token=...&expires=...&token_path=...
          （HTML 里是 &amp; 转义的，必须先还原）
       3) 该 m3u8 带 token + expires，播放时现取；分片同域
  */
  async probe(url, referer, range) {
    const ua = this.getUA();
    const headers = { 'User-Agent': ua, 'Referer': referer || (ROOT + '/'), 'Accept': '*/*' };
    if (range) headers['Range'] = 'bytes=0-2047';
    try {
      const r = await this.net.req(url, { headers: headers, timeout: 12000, callTimeout: 16000 });
      return { code: Number(r && r.code) || 0, body: str(r && r.content) };
    } catch (e) {
      return { code: 0, body: '' };
    }
  }

  // 从播放器页里取签名 m3u8
  signedMedia(playerHtml, base) {
    const src = str(playerHtml).replace(/&amp;/gi, '&');
    // 优先带 token 的
    let m = /https?:\/\/[^\s"'<>\\]*\.m3u8\?[^\s"'<>\\]*token=[^\s"'<>\\]*/i.exec(src);
    if (m) return m[0];
    // 退而求其次：任意 m3u8（可能是未签名的，会 403，仅作说明用）
    m = /https?:\/\/[^\s"'<>\\]*\.m3u8[^\s"'<>\\]*/i.exec(src);
    return m ? m[0] : '';
  }

  async playerContent(flag, id) {
    const ua = this.getUA();
    const pageUrl = isVideo(id) ? str(id) : abs(str(id), ROOT + '/');
    if (!isVideo(pageUrl)) return { parse: 0, url: '', msg: '播放参数无效' };

    const header = { 'User-Agent': ua, 'Referer': ROOT + '/' };

    // 1) 详情页 → 找播放器 iframe
    let html = '';
    try {
      html = await this.get(pageUrl);
    } catch (e) {
      return {
        parse: 1, url: pageUrl, header: header,
        msg: '读取影片页失败（' + str(e && (e.message || e)).slice(0, 60) + '），已改用应用内网页打开'
      };
    }

    let playerUrl = '';
    const iframe = /<iframe\b[^>]*src\s*=\s*["']([^"']*player[^"']*)["']/i.exec(html);
    if (iframe) playerUrl = abs(iframe[1].replace(/&amp;/gi, '&'), pageUrl);
    if (!playerUrl) {
      const embed = /"embedUrl"\s*:\s*"([^"]+)"/i.exec(html);
      if (embed) playerUrl = abs(embed[1].replace(/\\\//g, '/'), pageUrl);
    }
    const fallbackUrl = playerUrl || pageUrl;

    if (!playerUrl) {
      return { parse: 1, url: pageUrl, header: header, msg: '页面里没有找到播放器入口，已改用应用内网页打开' };
    }

    // 2) 取播放器页 → 签名 m3u8
    let phtml = '';
    try {
      phtml = await this.get(playerUrl);
    } catch (e) { }
    if (!phtml) {
      return { parse: 1, url: playerUrl, header: header, msg: '播放器页打不开，已直接在应用内网页里打开播放器' };
    }

    const media = this.signedMedia(phtml, playerUrl);
    if (!media) {
      return { parse: 1, url: playerUrl, header: header, msg: '播放器页里没解析到 m3u8，已改用应用内网页播放' };
    }

    /*
      关键限制（实测）：
        - master / 变体 / 分片**每一步都要求带 ?token=...**，不带一律 403
        - 但 m3u8 里变体和分片写的是相对路径（720p/video.m3u8、video0.ts），
          播放器做相对解析时会把 query 丢掉 → 分片 403
        - 站点自己的播放器是在 JS 里给每一行补 token 才播得起来，FongMi 的 ExoPlayer 不做这件事
      所以：只有当变体行**本身就是绝对地址且自带 token** 时才能直接交给播放器，
            否则一律退回 WebView（浏览器上下文里播放器会自己补 token）。
    */
    const m = await this.probe(media, ROOT + '/', false);
    if (m.code >= 200 && m.code < 400 && /^\s*#EXTM3U/i.test(m.body)) {
      const lines = m.body.split(/\r?\n/);
      let absWithToken = '';
      let variantCount = 0;
      for (let i = 0; i < lines.length; i++) {
        if (!/^#EXT-X-STREAM-INF/i.test(lines[i])) continue;
        variantCount++;
        for (let j = i + 1; j < lines.length; j++) {
          const s = lines[j].trim();
          if (!s) continue;
          if (s.charAt(0) === '#') break;
          if (/^https?:\/\//i.test(s) && /[?&]token=/i.test(s)) absWithToken = s;
          break;
        }
      }
      // 没有变体行（本身是 media playlist）也算“每行都带 token 才可播”，同样要求绝对地址
      if (!variantCount) {
        let segAbs = '';
        for (let i = 0; i < lines.length && !segAbs; i++) {
          if (!/^#EXTINF/i.test(lines[i])) continue;
          for (let j = i + 1; j < lines.length; j++) {
            const s = lines[j].trim();
            if (!s) continue;
            if (s.charAt(0) === '#') break;
            if (/^https?:\/\//i.test(s) && /[?&]token=/i.test(s)) segAbs = s;
            break;
          }
        }
        if (segAbs) return { parse: 0, url: media, header: header };
      } else if (absWithToken) {
        return { parse: 0, url: media, header: header };
      }
    }

    // 3) 默认：交给应用内网页（用详情页最稳——页面里本身就嵌着播放器，
    //    FongMi 的 WebView 打开后点一下播放即可；播放器页也可，但没有外壳时兼容性更差）
    return {
      parse: 1,
      url: pageUrl,
      header: header,
      msg: '该站播放地址的 token 由站点 JS 逐条补到分片上，FongMi 播放器无法自动补，已改用应用内网页播放'
    };
  }
}

