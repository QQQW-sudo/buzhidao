// FongMi / CatVod QuickJS — Taiav (taiav.com) 适配 V1
// 适配: FongMi 影视 5.8.7 (Android) + QuickJS
//
// 2026-11-07 实测结论（全部来自真实请求）：
//  1) 站点是 jQuery + UIkit 的服务端渲染站，界面语言在路径里：/cn/、/tc/、/en/
//     列表   /cn                      （首页，实测 ?page=2 无内容，不分页）
//     分类   /cn/category/<中文>?page=N   （实测第 2 页内容不同，无码分类最大 174 页）
//     搜索   /cn/search?q=<关键词>        （表单 name=q，GET）
//     详情   /cn/movie/<24位hex>
//  2) **播放地址不在 HTML 里**，要调接口：
//       GET /api/getmovie?type=1280&id=<hex>
//       → {"m3u8":"/videos/202407/03/<hex>/7f3b68/index.m3u8?random=…&counts=5&timestamp=…&key=…"}
//     type 是分辨率：1280 可用；720/1080 返回「用户组未设置」（需 VIP）；480/1920 参数错误。
//     所以统一用 type=1280。
//  3) 返回的 m3u8 是**相对路径**，要拼 https://taiav.com 前缀。
//  4) 该流是 **AES-128 加密**：
//       #EXT-X-KEY:METHOD=AES-128,URI="/videos/…/ts.key?counts=…&timestamp=…&key=…"
//     实测 key 返回 200（16 字节），分片在 v11cdn.snmovie.com 返回 206。
//     key 和分片**都不校验 Referer**，m3u8 也不校验 → 直接 parse:0，无需代理。
//  5) 封面：https://img.storyofthepast.xyz/videos/<yyyymm>/<dd>/<hex>/poster350.jpg
//     （由 m3u8 的路径可推导，实测 200 image/jpeg）
//  6) 详情页没有 og:image / og:title，标题取 <h1>。
import { Spider } from 'catvod';

const ROOT = 'https://taiav.com';
const LANGS = ['cn', 'tc', 'en'];
const LANG = 'cn';
const API = '/api/getmovie';
const QUALITY = '1280';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14, Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';

// 站点只有 4 个主分类（实测自首页导航）
const CATS = ['无码', '有码', '国产AV', '网红主播'];

const CLASSES = [{ type_id: 'latest', type_name: '最新' }]
  .concat(CATS.map((c) => ({ type_id: 'cat:' + c, type_name: c })));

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

const MOVIE_RE = /\/(?:cn|tc|en)\/movie\/([0-9a-f]{24})/i;

export default class Taiav extends Spider {
  getUA() {
    try {
      const ua = this.net.getUserAgent();
      if (ua) return ua;
    } catch (e) { }
    return DEFAULT_UA;
  }

  async http(url, opts) {
    const o = opts || {};
    const headers = {
      'User-Agent': this.getUA(),
      'Accept': o.accept || ACCEPT_HTML,
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Referer': o.referer || (ROOT + '/' + LANG)
    };
    const problems = [];
    for (let i = 0; i < 3; i++) {
      try {
        const r = await this.net.req(url, { headers: headers, timeout: 15000, callTimeout: 20000 });
        const code = Number(r && r.code) || 0;
        const body = str(r && r.content);
        if (code >= 200 && code < 300 && body) return { ok: true, body: body, code: code };
        if (code === 404) return { ok: false, error: '页面不存在', code: 404 };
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
    const r = await this.categoryContent('latest', '1', false, {});
    return { list: (r && r.list) || [] };
  }

  action(action) {
    if (str(action) === 'verify') return { web: { url: ROOT + '/' + LANG, mode: 'view' } };
    return { msg: '未知操作' };
  }

  /* ---------------- 列表 ---------------- */
  parseCards(html) {
    const src = str(html), out = [], seen = {};
    const re = /<a\b([^>]*href\s*=\s*["']([^"']*\/movie\/[0-9a-f]{24}[^"']*)["'][^>]*)>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(src)) !== null) {
      const idm = MOVIE_RE.exec(m[2]);
      if (!idm) continue;
      const hex = idm[1];
      if (seen[hex]) continue;
      const inner = m[3] || '';
      const img = /<img\b[^>]*>/i.exec(inner);
      let pic = '';
      if (img) pic = attribute(img[0], 'data-src') || attribute(img[0], 'src') || attribute(img[0], 'data-original') || '';
      if (pic && !/^https?:\/\//i.test(pic)) pic = '';
      if (pic && /^data:/i.test(pic)) pic = '';
      let title = attribute('<a ' + m[1] + '>', 'title');
      if (!title && img) title = attribute(img[0], 'alt');
      if (!title) title = clean(inner);
      seen[hex] = 1;
      out.push({
        vod_id: ROOT + '/' + LANG + '/movie/' + hex,
        vod_name: (title || hex).slice(0, 190),
        vod_pic: pic,
        vod_remarks: ''
      });
    }
    return out;
  }

  maxPage(html, page) {
    let max = page;
    const re = /[?&]page=(\d+)/gi;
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
    const t = str(tid) || 'latest';
    let url;
    let paged = true;
    if (t === 'latest') {
      url = ROOT + '/' + LANG + (page > 1 ? '?page=' + page : '');
      paged = false; // 首页实测不分页
    } else {
      const name = t.indexOf('cat:') === 0 ? t.slice(4) : t;
      url = ROOT + '/' + LANG + '/category/' + encodeURIComponent(name) + (page > 1 ? '?page=' + page : '');
    }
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
            '\n/movie/ 链接数：' + ((r.body.match(/\/movie\/[0-9a-f]{24}/g) || []).length)
        }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
    const pc = paged ? Math.max(page + 1, this.maxPage(r.body, page)) : 1;
    return { list: list, page: page, pagecount: pc, limit: list.length, total: 0 };
  }

  async searchContent(key, quick, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const kw = str(key).trim();
    if (!kw) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
    const url = ROOT + '/' + LANG + '/search?q=' + encodeURIComponent(kw) + (page > 1 ? '&page=' + page : '');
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
    return {
      list: list, page: page,
      pagecount: list.length ? Math.max(page + 1, this.maxPage(r.body, page)) : page,
      limit: list.length, total: 0
    };
  }

  /* ---------------- 播放 ---------------- */
  // GET /api/getmovie?type=1280&id=<hex> → {m3u8: "/videos/..."}
  async getM3u8(hex, referer) {
    const url = ROOT + API + '?type=' + QUALITY + '&id=' + hex;
    const r = await this.http(url, { accept: 'application/json, text/plain, */*', referer: referer });
    if (!r.ok) return { error: '接口请求失败：' + r.error };
    let o = null;
    try { o = JSON.parse(r.body); } catch (e) { return { error: '接口返回非 JSON' }; }
    if (!o) return { error: '接口返回为空' };
    if (!o.m3u8) return { error: clean(o.message) || '接口未返回 m3u8（可能需要 VIP）' };
    let u = str(o.m3u8).replace(/\\\//g, '/');
    if (!/^https?:\/\//i.test(u)) u = ROOT + u;
    return { url: u };
  }

  // 封面：由 m3u8 路径推导 poster350.jpg（实测 200）
  coverFromStream(streamUrl) {
    const m = /\/videos\/(\d{6})\/(\d{2})\/([0-9a-f]{24})\//i.exec(str(streamUrl));
    if (!m) return '';
    return 'https://img.storyofthepast.xyz/videos/' + m[1] + '/' + m[2] + '/' + m[3] + '/poster350.jpg';
  }

  async detailContent(ids) {
    const list = [];
    for (let i = 0; i < (ids || []).length; i++) {
      const id = str(ids[i]);
      if (id.indexOf('diag:') === 0) {
        list.push({ vod_id: id, vod_name: '诊断结果（非影片）', vod_content: id.slice(5), vod_play_from: '', vod_play_url: '' });
        continue;
      }
      const idm = MOVIE_RE.exec(id);
      if (!idm) continue;
      const hex = idm[1];
      const pageUrl = ROOT + '/' + LANG + '/movie/' + hex;

      const r = await this.http(pageUrl);
      if (!r.ok) {
        list.push({ vod_id: id, vod_name: '详情读取失败', vod_content: '错误：' + r.error, vod_play_from: '', vod_play_url: '' });
        continue;
      }
      const html = r.body;
      const h1 = clean((/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html) || [])[1] || '');
      const pageTitle = clean((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '')
        .replace(/\s*[-|]\s*Taiav.*$/i, '').replace(/\s*在线观看.*$/i, '');

      // 标签 / 演员
      const tags = [];
      const actors = [];
      const reT = /<a\b[^>]*href=["'][^"']*\/tag\/[^"']*["'][^>]*>([\s\S]{1,40}?)<\/a>/gi;
      let m;
      while ((m = reT.exec(html)) !== null) {
        // 站点会在标签后带计数，例如「巨乳 (13824)」，去掉
        const n = clean(m[1]).replace(/\s*\(\s*\d+\s*\)\s*$/, '').trim();
        if (n && n.length < 20 && tags.indexOf(n) < 0) tags.push(n);
      }
      const reA = /<a\b[^>]*href=["'][^"']*\/actor\/[^"']*["'][^>]*>([\s\S]{1,30}?)<\/a>/gi;
      while ((m = reA.exec(html)) !== null) {
        const n = clean(m[1]);
        if (n && n.length < 24 && actors.indexOf(n) < 0) actors.push(n);
      }

      // 画质与封面都从接口拿
      const st = await this.getM3u8(hex, pageUrl);
      const pic = st.url ? this.coverFromStream(st.url) : '';
      const content = [
        actors.length ? '女優：' + actors.slice(0, 4).join('、') : '',
        tags.length ? '標籤：' + tags.slice(0, 12).join('、') : '',
        st.error ? '\n注意：' + st.error : ''
      ].filter(Boolean).join('\n');

      list.push({
        vod_id: id,
        vod_name: (h1 || pageTitle || hex).slice(0, 190),
        vod_pic: pic,
        vod_content: content,
        vod_play_from: 'Taiav',
        vod_play_url: st.url ? ('播放$' + id) : ''
      });
    }
    return { list: list };
  }

  async playerContent(flag, id) {
    const ua = this.getUA();
    const pageUrl = str(id);
    const idm = MOVIE_RE.exec(pageUrl);
    if (!idm) return { parse: 0, url: '', msg: '播放参数无效' };
    const hex = idm[1];
    const header = { 'User-Agent': ua, 'Referer': pageUrl };

    const st = await this.getM3u8(hex, pageUrl);
    if (!st.url) return { parse: 1, url: pageUrl, header: header, msg: st.error || '取播放地址失败' };

    // AES-128 的 key 和分片都实测可直接访问，无需代理
    return {
      parse: 0,
      url: st.url,
      header: header,
      format: 'application/x-mpegURL'
    };
  }
}
