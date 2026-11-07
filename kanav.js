// FongMi / CatVod QuickJS — KanAV (kanav.ad) 适配 V1
// 适配: FongMi 影视 5.8.7 (Android) + QuickJS
//
// 2026-11-07 实测结论（全部来自真实请求）：
//  1) 站点是**苹果CMS（MacCMS）**：路径全是 /index.php/vod/...，页面里有 var maccms={...}
//  2) 详情页不可用：/index.php/vod/detail/id/<N>.html 返回 200 但正文只有 1 字节
//     → 所以把**播放页**当作详情页用：/index.php/vod/play/id/<vid>/sid/1/nid/1.html
//  3) 播放配置在播放页的 var player_aaaa={...} 里：
//       {"encrypt":2,"from":"dplayer","url":"JTY4JTc0...","vod_data":{"vod_name":..,"vod_actor":..}}
//     **encrypt=2 的 url 是 base64(urlencode(真实地址))**
//     实测解出：https://cdn16.11yun.space/GAV2/346780/346780.m3u8
//  4) 列表页 /index.php/vod/type/id/<tid>.html，翻页 /page/<N>.html
//     卡片：<div class="video-item"> … <img data-original="…" alt="标题"> … <div class="entry-title">
//  5) 搜索 /index.php/vod/search.html?wd=<kw>&by=time_add
//     翻页 /index.php/vod/search/by/time_add/page/<N>/wd/<kw>.html
//  6) **防盗链**：m3u8 与分片都必须带 Referer: https://kanav.ad/
//       不带 → 403；带 → m3u8 200 / 分片 206 video/vnd.dlna.mpeg-tts
//     → 直接 parse:0 + header，不需要本地代理
//  7) 本站 TLS 在 Windows/schannel 上需要显式 --tlsv1.2（App 用 OkHttp 不受影响）
import { Spider } from 'catvod';

const ROOT = 'https://kanav.ad';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14, Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';

// 分类（实测自各分类页 <title>）
const CLASSES = [
  { type_id: '1', type_name: '中文字幕' },
  { type_id: '2', type_name: '日本AV' },
  { type_id: '3', type_name: '无码AV' },
  { type_id: '4', type_name: '国产AV' },
  { type_id: '20', type_name: '动漫番剧' },
  { type_id: '22', type_name: '自拍流出' },
  { type_id: '25', type_name: '里番' },
  { type_id: '26', type_name: '泡面番' },
  { type_id: '27', type_name: 'Motion Anime' },
  { type_id: '28', type_name: '3D动画' },
  { type_id: '29', type_name: '同人作品' },
  { type_id: '30', type_name: '国产流出' },
  { type_id: '31', type_name: '国产探花' },
  { type_id: '32', type_name: '高端主播' }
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

// QuickJS 没有 atob，自己实现 base64 解码
function b64decode(s) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const src = str(s).replace(/[^A-Za-z0-9+/=]/g, '');
  let out = '';
  let acc = 0, bits = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src.charAt(i);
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

function uriDecode(s) {
  const x = str(s);
  try { return decodeURIComponent(x); } catch (e) {}
  return x.replace(/%([0-9A-Fa-f]{2})/g, (m0, h) => String.fromCharCode(parseInt(h, 16)));
}

export default class KanAV extends Spider {
  getUA() {
    try {
      const ua = this.net.getUserAgent();
      if (ua) return ua;
    } catch (e) { }
    return DEFAULT_UA;
  }

  async http(url, referer) {
    const headers = {
      'User-Agent': this.getUA(),
      'Accept': ACCEPT_HTML,
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Referer': referer || (ROOT + '/')
    };
    const problems = [];
    for (let i = 0; i < 3; i++) {
      try {
        const r = await this.net.req(url, { headers: headers, timeout: 15000, callTimeout: 20000 });
        const code = Number(r && r.code) || 0;
        const body = str(r && r.content);
        if (code >= 200 && code < 300 && body) return { ok: true, body: body };
        if (code === 404) return { ok: false, error: '页面不存在' };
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
    const r = await this.categoryContent(CLASSES[0].type_id, '1', false, {});
    return { list: (r && r.list) || [] };
  }

  action(action) {
    if (str(action) === 'verify') return { web: { url: ROOT + '/', mode: 'view' } };
    return { msg: '未知操作' };
  }

  /* ---------------- 列表 ---------------- */
  // 卡片：<a href="/index.php/vod/play/id/<id>/sid/1/nid/1.html"><img data-original="…" alt="标题"></a>
  parseCards(html) {
    const src = str(html), out = [], seen = {};
    const re = /<a\b([^>]*href\s*=\s*["']([^"']*\/vod\/play\/id\/[^"']+)["'][^>]*)>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(src)) !== null) {
      const href = m[2];
      if (seen[href]) continue;
      const inner = m[3] || '';
      const img = /<img\b[^>]*>/i.exec(inner);
      let pic = '';
      if (img) pic = attribute(img[0], 'data-original') || attribute(img[0], 'src') || attribute(img[0], 'data-src');
      // 只认图床域名，其它（广告 gif / 模板图）丢掉
      if (pic && !/^https?:\/\//i.test(pic)) pic = '';
      if (pic && /\/template\//i.test(pic)) pic = '';
      let title = attribute('<a ' + m[1] + '>', 'title');
      if (!title && img) title = attribute(img[0], 'alt');
      if (!title) title = clean(inner);
      if (!title) continue;
      seen[href] = 1;
      out.push({
        vod_id: href.charAt(0) === '/' ? ROOT + href : href,
        vod_name: title.slice(0, 190),
        vod_pic: pic,
        vod_remarks: ''
      });
    }
    return out;
  }

  maxPage(html, page) {
    let max = page;
    const re = /\/page\/(\d+)[\/.]/gi;
    let m;
    const s = str(html);
    while ((m = re.exec(s)) !== null) {
      const n = Number(m[1]);
      if (n > max) max = n;
    }
    return max;
  }

  async categoryContent(tid, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const t = str(tid) || CLASSES[0].type_id;
    const url = page <= 1
      ? (ROOT + '/index.php/vod/type/id/' + t + '.html')
      : (ROOT + '/index.php/vod/type/id/' + t + '/page/' + page + '.html');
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
            '\nplay 链接数：' + ((r.body.match(/\/vod\/play\/id\//g) || []).length)
        }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
    return { list: list, page: page, pagecount: this.maxPage(r.body, page) || (page + 1), limit: list.length, total: 0 };
  }

  async searchContent(key, quick, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const kw = str(key).trim();
    if (!kw) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
    const e = encodeURIComponent(kw);
    const url = page <= 1
      ? (ROOT + '/index.php/vod/search.html?wd=' + e + '&by=time_add')
      : (ROOT + '/index.php/vod/search/by/time_add/page/' + page + '/wd/' + e + '.html');
    const r = await this.http(url);
    if (!r.ok) {
      return {
        list: [{
          vod_id: 'diag:search', vod_name: '诊断：搜索失败', vod_remarks: '点开查看原因',
          vod_content: '关键词：' + kw + '\n错误：' + r.error
        }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
    const list = this.parseCards(r.body);
    return { list: list, page: page, pagecount: list.length ? (this.maxPage(r.body, page) || page + 1) : page, limit: list.length, total: 0 };
  }

  /* ---------------- 播放配置解析 ---------------- */
  // 从播放页取 player_aaaa，并按 encrypt 解码 url
  parsePlayer(html) {
    const s = str(html);
    const m = /var\s+player_aaaa\s*=\s*(\{[\s\S]*?\})\s*<\/script>/i.exec(s);
    if (!m) return null;
    let o = null;
    try { o = JSON.parse(m[1]); } catch (e) { return null; }
    if (!o || !o.url) return null;

    const enc = Number(o.encrypt) || 0;
    let url = str(o.url);
    // encrypt=2：base64(urlencode(真实地址))；其它值按明文处理并做一次反转义
    try {
      if (enc === 2) url = uriDecode(b64decode(url));
      else if (enc === 1) url = uriDecode(url);
    } catch (e) { }
    url = str(url).replace(/\\\//g, '/').trim();
    if (!/^https?:\/\//i.test(url)) return null;

    const vd = o.vod_data || {};
    return {
      url: url,
      from: str(o.from),
      name: clean(vd.vod_name),
      actor: clean(vd.vod_actor),
      director: clean(vd.vod_director)
    };
  }

  // 封面：播放页里图床是 img.11yun.xyz/.../<id>/<id>.jpg，用 m3u8 里的数字 id 对上
  findCover(html, streamUrl) {
    const s = str(html);
    const idm = /\/(\d{4,})\/\1\.(?:m3u8|mp4|jpg)/i.exec(str(streamUrl)) ||
      /\/(\d{4,})\//.exec(str(streamUrl));
    const vid = idm ? idm[1] : '';
    const re = /https?:\/\/img\.\d+yun\.(?:xyz|space)\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)/gi;
    let m;
    while ((m = re.exec(s)) !== null) {
      if (vid && m[0].indexOf('/' + vid + '/') >= 0) return m[0];
    }
    const first = re.exec(s);
    return first ? first[0] : '';
  }

  async detailContent(ids) {
    const list = [];
    for (let i = 0; i < (ids || []).length; i++) {
      const id = str(ids[i]);
      if (id.indexOf('diag:') === 0) {
        list.push({ vod_id: id, vod_name: '诊断结果（非影片）', vod_content: id.slice(5), vod_play_from: '', vod_play_url: '' });
        continue;
      }
      if (!/\/vod\/play\/id\/\d+/i.test(id)) continue;
      const r = await this.http(id);
      if (!r.ok) {
        list.push({ vod_id: id, vod_name: '详情读取失败', vod_content: '错误：' + r.error, vod_play_from: '', vod_play_url: '' });
        continue;
      }
      const p = this.parsePlayer(r.body);
      const pageTitle = clean((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(r.body) || [])[1] || '')
        .replace(/^在线播放\s*-\s*/i, '').replace(/\s*-\s*KanAV.*$/i, '');
      const name = (p && p.name) || pageTitle;
      const pic = p ? this.findCover(r.body, p.url) : '';

      const content = [
        p && p.actor ? '女優：' + p.actor : '',
        p && p.director ? '片商：' + p.director : ''
      ].filter(Boolean).join('\n');

      list.push({
        vod_id: id,
        vod_name: (name || 'KanAV').slice(0, 190),
        vod_pic: pic,
        vod_content: content,
        vod_play_from: 'KanAV',
        vod_play_url: p ? ('播放$' + id) : ''
      });
    }
    return { list: list };
  }

  /* ---------------- 播放 ----------------
     实测：m3u8 与分片都校验 Referer，带 https://kanav.ad/ 即可
     （m3u8 200；分片 206 video/vnd.dlna.mpeg-tts）
  */
  async playerContent(flag, id) {
    const ua = this.getUA();
    const pageUrl = str(id);
    if (!/\/vod\/play\/id\/\d+/i.test(pageUrl)) return { parse: 0, url: '', msg: '播放参数无效' };

    const header = { 'User-Agent': ua, 'Referer': ROOT + '/' };
    const r = await this.http(pageUrl);
    if (!r.ok) return { parse: 1, url: pageUrl, header: header, msg: '读取播放页失败：' + r.error };

    const p = this.parsePlayer(r.body);
    if (!p || !p.url) return { parse: 1, url: pageUrl, header: header, msg: '播放页里没有解析到地址（站点结构可能变了）' };

    return {
      parse: 0,
      url: p.url,
      header: header,
      format: 'application/x-mpegURL'
    };
  }
}
