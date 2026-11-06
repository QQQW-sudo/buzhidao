// FongMi / CatVod QuickJS — MemoJav (memojav.org) 适配 V1
// 适配: FongMi 影视 5.8.7 (Android) + QuickJS
//
// 2026-11-06 实测结论：
//  1) 站点是 nginx 静态渲染（无框架），首页 23 张卡片
//  2) 卡片：<a href="/video/SNOS-461" class="video-item">
//             <img class="video-poster" src="https://pics.dmm.co.jp/digital/video/snos00461/snos00461pl.jpg">
//             <div class="video-metadata">SNOS-461 • S1 NO.1 STYLE • Seto Kanna</div>
//             <div class="video-title ...">标题</div>
//           </a>
//  3) 详情：/video/<番号>，标题在 h1#title，简介在 p#title-description
//  4) **站点没有站内搜索**（搜索框提交到 google.com），也没有翻页。
//     实测 /search、/search/<词>、/new/2 全部 404，/?q= 与 /?page=2 与首页完全一样。
//     → 搜索按“番号”直连 /video/<番号>：命中返回 200，不存在返回 404（已验证 ZZZZ-999 → 404）
//  5) 播放：/embed/<番号> 里是 JW Player，真正地址由
//       /hls/get_video_info.php?id=<番号>&sig=<10位>&sts=<数字>
//     返回，内容形如  for (;;);{"type":"hls","url":"https%3A%2F%2Fvideo10.memojav.net%2F...","success":true}
//     sig/sts 是纯前端算法（时间戳 base64 取 10 位 + 加权和），见下面 videoSig()
//  6) 实测该片返回 type=hls，master.m3u8 是单条 media playlist（init.mp4 + masterN.m4s），
//     分片 206 可下、不带 Referer 也能下 → 单画质、无需鉴权
//  7) 若某些片返回 type=mp4，则同一 url 加后缀区分画质：=m37(1080p) / =m22(720p) / =m18(360p)
//  8) 页面里的 <video id="preview-vid"> 是 DMM 预告片（cc3001.dmm.co.jp/litevideo/...hhb.mp4），不是正片，必须过滤
import { Spider } from 'catvod';

const ROOT = 'https://memojav.org';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';

// 站点没有分类视频列表（/actress、/categories 都是实体索引），所以只给一个“最新”
const CLASSES = [{ type_id: 'latest', type_name: '最新' }];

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

function abs(path, base) {
  const p = decode(path).replace(/\\\//g, '/').trim();
  if (!p) return '';
  if (/^https?:\/\//i.test(p)) return p;
  if (p.indexOf('//') === 0) return 'https:' + p;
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

// /video/<CODE>
function isVideo(url) {
  return /^https?:\/\/(?:www\.)?memojav\.org\/video\/[A-Za-z0-9_\-]+$/i.test(str(url));
}

function codeOf(url) {
  const m = str(url).match(/\/video\/([A-Za-z0-9_\-]+)/i);
  return m ? m[1] : '';
}

/* ============================ 列表 ============================ */
function parseCards(html, ref) {
  const src = str(html), out = [], seen = {};
  const re = /<a\b[^>]*href\s*=\s*["'](\/video\/[^"']+)["'][^>]*class\s*=\s*["'][^"']*\bvideo-item\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  // 兼容 class 在 href 之前
  const re2 = /<a\b[^>]*class\s*=\s*["'][^"']*\bvideo-item\b[^"']*["'][^>]*href\s*=\s*["'](\/video\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const scan = (re) => {
    let m;
    while ((m = re.exec(src)) !== null) {
      const url = abs(m[1], ref);
      const body = m[2];
      if (!isVideo(url) || seen[url]) continue;
      const img = /<img\b[^>]*>/i.exec(body);
      let pic = img ? abs(attribute(img[0], 'data-src') || attribute(img[0], 'src'), ref) : '';
      // DMM 预告片之类的 mp4 不能当封面
      if (/\.(?:mp4|webm|m3u8)(?:\?|$)/i.test(pic)) pic = '';
      let title = clean((/<div\b[^>]*class\s*=\s*["'][^"']*\bvideo-title\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(body) || [])[1] || '');
      const meta = clean((/<div\b[^>]*class\s*=\s*["'][^"']*\bvideo-metadata\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(body) || [])[1] || '');
      if (!title && img) title = attribute(img[0], 'alt');
      if (!title) title = codeOf(url).toUpperCase();
      seen[url] = 1;
      out.push({
        vod_id: url,
        vod_name: title.slice(0, 190),
        vod_pic: pic,
        vod_remarks: meta.slice(0, 60)
      });
    }
  };
  scan(re);
  scan(re2);
  return out;
}

/* ============================ 播放签名 ============================ */
// function video_sig(){var d=new Date(),t=d.getTime(),sig=btoa(t);
//   var s=sig.length-12; sig=sig.substr(s,10); var sts=1;
//   for(i=0;i<10;i++) sts += sig.charCodeAt(i)*i*1743;
//   return '&sig='+sig+'&sts='+sts;}
function b64ascii(s) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const bytes = [];
  for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i) & 255);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b1 = bytes[i], b2 = bytes[i + 1], b3 = bytes[i + 2];
    out += alphabet.charAt(b1 >> 2);
    out += alphabet.charAt(((b1 & 3) << 4) | ((b2 === undefined ? 0 : b2) >> 4));
    out += b2 === undefined ? '=' : alphabet.charAt(((b2 & 15) << 2) | ((b3 === undefined ? 0 : b3) >> 6));
    out += b3 === undefined ? '=' : alphabet.charAt(b3 & 63);
  }
  return out;
}

function videoSig() {
  const t = Date.now();
  let sig = b64ascii(str(t));
  const s = sig.length - 12;
  sig = sig.substr(s, 10);
  let sts = 1;
  for (let i = 0; i < 10; i++) sts += sig.charCodeAt(i) * i * 1743;
  return '&sig=' + sig + '&sts=' + sts;
}

export default class MemoJav extends Spider {
  homeContent() {
    return { class: CLASSES };
  }

  async homeVideoContent() {
    const r = await this.categoryContent('latest', '1', false, {});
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
      'Accept-Language': 'en-US,en;q=0.9',
      'Referer': ROOT + '/'
    };
    const problems = [];
    for (let i = 0; i < 2; i++) {
      let r;
      try {
        r = await this.net.req(url, { cookie: i === 0, headers: headers, timeout: 12000, callTimeout: 18000 });
      } catch (e) {
        problems.push('第' + (i + 1) + '次异常：' + str(e && (e.message || e)).slice(0, 80));
        continue;
      }
      const code = Number(r && r.code) || 0;
      const body = str(r && r.content);
      if (code >= 200 && code < 300 && body) return body;
      if (code === 404) throw Error('页面不存在（HTTP 404）');
      problems.push('第' + (i + 1) + '次 HTTP ' + code);
      if (code === 403 || code === 429) break;
    }
    throw Error('请求 ' + str(url).slice(0, 60) + ' 失败：' + problems.join('；'));
  }

  async categoryContent(tid, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const url = ROOT + '/';
    try {
      const html = await this.get(url);
      const list = parseCards(html, url);
      if (list.length) {
        // 站点没有翻页：只有第 1 页有内容
        return { list: list, page: page, pagecount: page, limit: list.length, total: list.length };
      }
      return {
        list: [{
          vod_id: 'diag:list', vod_name: '诊断：列表解析为空', vod_remarks: '点开查看原因',
          vod_content: 'URL：' + url + '\nHTML长度：' + html.length + '\nvideo-item 节点：' + ((html.match(/video-item/gi) || []).length)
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

  // 站点没有站内搜索 → 把关键词当番号，直连 /video/<番号>
  async searchContent(key, quick, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const raw = str(key).trim();
    if (!raw) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
    if (page > 1) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };

    const code = raw.toUpperCase().replace(/\s+/g, '-');
    const url = ROOT + '/video/' + encodeURIComponent(code);
    try {
      const html = await this.get(url);
      const name = clean(first(html, [/<h1\b[^>]*id\s*=\s*["']title["'][^>]*>([\s\S]*?)<\/h1>/i, /<h1\b[^>]*>([\s\S]*?)<\/h1>/i]));
      const pic = abs(first(html, [
        /<meta\b[^>]*property\s*=\s*["']og:image["'][^>]*content\s*=\s*["']([^"']+)["']/i,
        /<img\b[^>]*class\s*=\s*["'][^"']*\bvideo-poster\b[^"']*["'][^>]*src\s*=\s*["']([^"']+)["']/i
      ]), url);
      return {
        list: [{ vod_id: url, vod_name: (name || code).slice(0, 190), vod_pic: pic, vod_remarks: code }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    } catch (e) {
      const msg = str(e && (e.message || e));
      if (/404/.test(msg)) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
      return {
        list: [{
          vod_id: 'diag:search', vod_name: '诊断：搜索请求失败', vod_remarks: '点开查看原因',
          vod_content: '关键词：' + key + '\n错误：' + msg +
            '\n说明：本站没有站内搜索，插件按“番号”直连 /video/<番号>。用演员名/片名搜不到是站点限制。'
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
      const name = clean(first(html, [/<h1\b[^>]*id\s*=\s*["']title["'][^>]*>([\s\S]*?)<\/h1>/i, /<h1\b[^>]*>([\s\S]*?)<\/h1>/i]));
      const desc = clean(first(html, [/<p\b[^>]*id\s*=\s*["']title-description["'][^>]*>([\s\S]*?)<\/p>/i]));
      const pic = abs(first(html, [
        /<meta\b[^>]*property\s*=\s*["']og:image["'][^>]*content\s*=\s*["']([^"']+)["']/i,
        /<img\b[^>]*class\s*=\s*["'][^"']*\bvideo-poster\b[^"']*["'][^>]*src\s*=\s*["']([^"']+)["']/i
      ]), id);
      const code = codeOf(id).toUpperCase();
      list.push({
        vod_id: id,
        vod_name: name || code,
        vod_pic: pic,
        vod_content: (desc ? desc.slice(0, 800) + '\n' : '') + '番號：' + code,
        vod_play_from: 'MemoJav',
        vod_play_url: '播放$' + id
      });
    }
    return { list: list };
  }

  /* -------- 取真实播放地址 -------- */
  async fetchInfo(code) {
    const ua = this.getUA();
    const embed = ROOT + '/embed/' + encodeURIComponent(code);
    const url = ROOT + '/hls/get_video_info.php?id=' + encodeURIComponent(code) + videoSig();
    const r = await this.net.req(url, {
      headers: { 'User-Agent': ua, 'Referer': embed, 'Accept': '*/*' },
      timeout: 12000, callTimeout: 16000
    });
    const code2 = Number(r && r.code) || 0;
    let body = str(r && r.content);
    if (code2 < 200 || code2 >= 400) return { error: '取址接口 HTTP ' + code2 };
    const i = body.indexOf('{');
    if (i < 0) return { error: '取址接口返回格式异常' };
    body = body.slice(i);
    let o;
    try { o = JSON.parse(body); } catch (e) { return { error: '取址接口 JSON 解析失败' }; }
    if (!o || !o.success) return { error: '取址接口返回 success=false（' + str(o && o.type) + '）' };
    const type = str(o.type);
    let u = '';
    try { u = decodeURIComponent(str(o.url)); } catch (e) { u = str(o.url); }
    return { type: type, url: u, embed: embed };
  }

  async verify(url, referer) {
    const ua = this.getUA();
    try {
      const r = await this.net.req(url, {
        headers: { 'User-Agent': ua, 'Referer': referer || '', 'Accept': '*/*', 'Range': 'bytes=0-2047' },
        timeout: 10000, callTimeout: 14000
      });
      const c = Number(r && r.code) || 0;
      return c === 200 || c === 206;
    } catch (e) { return false; }
  }

  async playerContent(flag, id) {
    const pageUrl = isVideo(id) ? str(id) : ROOT + '/video/' + encodeURIComponent(str(id));
    const code = codeOf(pageUrl);
    if (!code) return { parse: 0, url: '', msg: '播放参数无效' };
    const ua = this.getUA();

    let info;
    try {
      info = await this.fetchInfo(code);
    } catch (e) {
      return { parse: 0, url: '', msg: '取址请求失败：' + str(e && (e.message || e)) };
    }
    if (info.error) {
      return { parse: 1, url: ROOT + '/embed/' + encodeURIComponent(code), header: { 'User-Agent': ua, 'Referer': pageUrl }, msg: info.error + '，已改用网页嗅探' };
    }
    if (info.type === 'encoding') return { parse: 0, url: '', msg: '该片正在转码，站点提示稍后再看' };
    if (info.type === 'deleted') return { parse: 0, url: '', msg: '该片已被站点删除' };
    if (!info.url) return { parse: 0, url: '', msg: '取址接口未返回地址（type=' + info.type + '）' };

    const header = { 'User-Agent': ua, 'Referer': info.embed };

    if (info.type === 'hls' || /\.m3u8/i.test(info.url)) {
      const ok = await this.verify(info.url, info.embed);
      if (ok) return { parse: 0, url: info.url, header: header };
      return { parse: 1, url: info.embed, header: header, msg: 'm3u8 请求失败，已改用网页嗅探' };
    }

    // mp4：同一地址加后缀区分画质（站点播放器就是这么做的）
    const variants = [
      { n: '1080P', v: info.url + '=m37' },
      { n: '720P', v: info.url + '=m22' },
      { n: '360P', v: info.url + '=m18' }
    ];
    const values = [];
    for (let i = 0; i < variants.length; i++) {
      if (await this.verify(variants[i].v, info.embed)) values.push(variants[i]);
    }
    if (values.length > 1) return { parse: 0, url: { values: values, position: 0 }, header: header };
    if (values.length === 1) return { parse: 0, url: values[0].v, header: header };
    if (await this.verify(info.url, info.embed)) return { parse: 0, url: info.url, header: header };

    return { parse: 1, url: info.embed, header: header, msg: '视频地址请求失败，已改用网页嗅探' };
  }
}
