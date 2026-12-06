// FongMi / CatVod QuickJS — iKanPP 修复 2026-12-06
// 线路接口使用官网 fetch 上下文；播放按官网公开流程申请匿名会话。
// 只对真正的资料条目标注无片源，不把403/会话过期误判成无片源。
import { Spider } from 'catvod';
const ROOT = 'https://www.ikanpp.com';
const UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const CLASSES = [
  { type_id: 'movie', type_name: '电影' }, { type_id: 'tv', type_name: '电视剧' },
  { type_id: 'anime', type_name: '动漫' }, { type_id: 'variety', type_name: '综艺' },
  { type_id: 'documentary', type_name: '纪录片' }, { type_id: 'short', type_name: '短剧' }
];
const str = v => v == null ? '' : String(v);
function decode(v) {
  return str(v).replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}
function clean(v) { return decode(str(v).replace(/<script\b[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(); }
function attr(tag, key) { const m = new RegExp('(?:^|\\s)' + key + '\\s*=\\s*["\x27]([^"\x27]*)["\x27]', 'i').exec(str(tag)); return m ? decode(m[1]) : ''; }
function abs(value, base = ROOT + '/') {
  try { const u = new URL(decode(value).trim(), base); return /^https?:$/.test(u.protocol) && str(value).trim() ? u.href : ''; } catch (e) { return ''; }
}
function siteTitle(value) { const u = abs(value); return u && new URL(u).origin === ROOT && /^\/title\/[^/]+\/?$/.test(new URL(u).pathname) ? u : ''; }
function entityId(value) {
  try { const part = decodeURIComponent(new URL(value).pathname.split('/').filter(Boolean).pop() || ''); const m = /^(ik\d+)(?:-|$)/i.exec(part); return m ? m[1] : part; } catch (e) { return ''; }
}
function meta(html, name) {
  for (const tag of str(html).match(/<meta\b[^>]*>/gi) || []) if (attr(tag, 'property') === name || attr(tag, 'name') === name) return attr(tag, 'content');
  return '';
}
function canonicalTitle(html, fallback) {
  for (const tag of str(html).match(/<link\b[^>]*>/gi) || []) {
    if (attr(tag, 'rel').toLowerCase() === 'canonical') { const u = siteTitle(attr(tag, 'href')); if (u) return u; }
  }
  return siteTitle(meta(html, 'og:url')) || siteTitle(fallback);
}
function diag(name, message) { return { vod_id: 'diag:' + encodeURIComponent(JSON.stringify({ name, message })), vod_name: name, vod_content: message, vod_remarks: '点开查看原因' }; }
function media(value, kind) { return /^https?:\/\//i.test(value) && (/\.(?:m3u8|mp4|mpd)(?:[?#]|$)/i.test(value) || /^(hls|mp4|dash)$/i.test(str(kind))); }
function format(value, kind) { return /\.mpd(?:[?#]|$)/i.test(value) || kind === 'dash' ? 'application/dash+xml' : /\.m3u8(?:[?#]|$)/i.test(value) || kind === 'hls' ? 'application/x-mpegURL' : 'video/mp4'; }

export default class Ikanpp extends Spider {
  async request(url, opts = {}) {
    const target = abs(url);
    if (!target || new URL(target).origin !== ROOT) throw Error('请求地址不属于本站');
    const deadline = opts.deadline || Date.now() + 17000;
    let last;
    for (let attempt = 0; attempt < 2; attempt++) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      const headers = {
        'User-Agent': UA, Accept: opts.json ? 'application/json' : 'text/html,application/xhtml+xml,*/*;q=0.8',
        Referer: opts.referer || ROOT + '/', 'Accept-Language': 'zh-CN,zh;q=0.9'
      };
      if (opts.json) Object.assign(headers, { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' });
      if (opts.body != null) headers['Content-Type'] = 'application/json';
      const params = { headers, cookie: true, redirect: 1, timeout: Math.min(7500, left), callTimeout: Math.min(8000, left) };
      if (opts.method) params.method = opts.method;
      if (opts.body != null) params.body = opts.body;
      let r;
      try { r = await this.net.req(target, params); }
      catch (e) { last = Error('网络请求失败：' + str(e.message || e).slice(0, 100)); if (opts.method === 'POST') throw last; continue; }
      const code = Number(r && r.code) || 0, body = str(r && r.content);
      if (code >= 200 && code < 300 && body && !(r && r.error)) return body;
      const error = Error('HTTP ' + code + '：' + new URL(target).pathname);
      error.code = code;
      try { error.apiError = str(JSON.parse(body).error); } catch (e) { }
      last = error;
      // 非幂等POST不自动重放；403等明确错误也不盲目循环。
      if (opts.method === 'POST' || !(code === 0 || code === 408 || code >= 500 || code >= 200 && code < 300 && !body)) throw error;
    }
    throw last || Error('请求超时');
  }
  async json(url, opts = {}) {
    const body = await this.request(url, Object.assign({}, opts, { json: true }));
    try { return JSON.parse(body); } catch (e) { throw Error('接口返回的不是JSON'); }
  }
  parseCards(html) {
    const out = [], seen = {};
    const re = /<a\b([^>]*href=["'][^"']*\/title\/[^"']+["'][^>]*)>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(str(html)))) {
      const id = siteTitle(attr(m[1], 'href'));
      const img = (/<img\b[^>]*>/i.exec(m[2]) || [])[0];
      // 热搜文字和“立即播放”不借用相邻卡片的图，避免同一张海报串到多部影片。
      if (!id || seen[id] || !img) continue;
      const name = clean(attr(img, 'alt') || attr(m[1], 'title'));
      const pic = abs(attr(img, 'data-src') || attr(img, 'src'));
      if (!name || !pic) continue;
      seen[id] = true;
      out.push({ vod_id: id, vod_name: name, vod_pic: pic, vod_remarks: clean(m[2]).slice(0, 80) });
    }
    return out;
  }
  homeContent() { return { class: CLASSES }; }
  async homeVideoContent() {
    try { return { list: this.parseCards(await this.request(ROOT + '/')) }; }
    catch (e) { return { list: [diag('iKanPP首页读取失败', e.message)] }; }
  }
  async categoryContent(tid, pg) {
    const page = Math.max(1, Math.floor(Number(pg) || 1)), type = CLASSES.some(x => x.type_id === str(tid)) ? str(tid) : 'movie';
    try {
      const html = await this.request(ROOT + '/' + type + (page > 1 ? '?page=' + page : ''));
      const list = this.parseCards(html);
      return { list, page, pagecount: list.length ? page + 1 : page, limit: list.length, total: 0 };
    } catch (e) { return { list: [diag('iKanPP分类读取失败', e.message)], page, pagecount: page }; }
  }
  async searchContent(key, quick, pg) {
    const page = Math.max(1, Math.floor(Number(pg) || 1)), q = str(key).trim();
    if (!q) return { list: [], page, pagecount: page };
    try {
      const list = this.parseCards(await this.request(ROOT + '/?q=' + encodeURIComponent(q) + (page > 1 ? '&page=' + page : '')));
      return { list, page, pagecount: list.length ? page + 1 : page, limit: list.length, total: 0 };
    } catch (e) { return { list: [diag('iKanPP搜索读取失败', e.message)], page, pagecount: page }; }
  }
  entityId(id) { return entityId(id); }
  lineGroups(data) {
    const groups = [], urls = [], keys = {}, display = {};
    const lines = (Array.isArray(data.lines) ? data.lines : []).slice();
    const rank = l => (l.preferred ? 0 : 10) + (/4k|原画/i.test(str(l.sourceName) + str(l.sourceId)) ? 3 : 0);
    lines.sort((a, b) => rank(a) - rank(b));
    const multiSeason = new Set(lines.map(l => l.season).filter(s => s != null)).size > 1;
    for (const line of lines) {
      const key = str(line.sourceId || line.sourceName) + ':' + str(line.season);
      if (keys[key]) continue;
      const seen = {}, eps = [];
      for (const ep of Array.isArray(line.episodes) ? line.episodes : []) {
        const u = abs(ep && ep.url, ROOT + '/api/');
        if (!u || seen[u] || /[$#]/.test(u)) continue;
        const api = new URL(u).origin === ROOT && new URL(u).pathname === '/api/play';
        if (!api && !media(u)) continue;
        seen[u] = true;
        eps.push((clean(ep.name).replace(/[$#]/g, ' ') || String(eps.length + 1)) + '$' + u);
      }
      if (!eps.length) continue;
      keys[key] = true;
      let name = clean(line.sourceName || line.sourceId).replace(/[$#]/g, ' ') || '播放线路';
      if (multiSeason && line.season != null) name += ' · 第' + line.season + '季';
      if (display[name]) name += ' (' + str(line.sourceId) + ')';
      display[name] = true; groups.push(name); urls.push(eps.join('#'));
    }
    return { from: groups.join('$$$'), urls: urls.join('$$$') };
  }
  async detailContent(ids) {
    const list = [];
    for (const raw of ids || []) {
      if (str(raw).startsWith('diag:')) {
        let d; try { d = JSON.parse(decodeURIComponent(raw.slice(5))); } catch (e) { d = { name: 'iKanPP请求提示', message: '请返回原分类重新加载，查看最新错误。' }; }
        list.push({ vod_id: raw, vod_name: str(d.name), vod_content: str(d.message), vod_play_from: '', vod_play_url: '' }); continue;
      }
      const id = siteTitle(raw); if (!id) continue;
      const detail = { vod_id: id, vod_name: 'iKanPP', vod_content: '', vod_play_from: '', vod_play_url: '' };
      const deadline = Date.now() + 24000;
      try {
        const html = await this.request(id, { deadline });
        const canonical = canonicalTitle(html, id);
        detail.vod_name = clean((/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html) || [])[1]) || clean((/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1]).replace(/\s*\(\d{4}\)[\s\S]*$/, '') || 'iKanPP';
        detail.vod_pic = abs(meta(html, 'og:image'), canonical);
        detail.vod_content = clean(meta(html, 'description'));
        const endpoint = ROOT + '/api/lines?title=' + encodeURIComponent(entityId(canonical));
        let data = await this.json(endpoint, { referer: canonical, deadline });
        if (data.pending && !(data.lines || []).length) data = await this.json(endpoint + '&wait=1', { referer: canonical, deadline });
        const lines = this.lineGroups(data);
        detail.vod_play_from = lines.from; detail.vod_play_url = lines.urls;
        if (!lines.from) detail.vod_content += '\n\n' + (data.encyclopediaOnly === true ? '本站当前将此条目标记为资料展示，暂未列出播放线路。' : data.pending ? '站点仍在整理线路，请稍后重新打开。' : '本次未取得播放线路，请稍后重试。');
      } catch (e) { detail.vod_content += '\n\n线路读取失败：' + str(e.message || e); }
      list.push(detail);
    }
    return { list };
  }
  async resolveMedia(url, deadline) {
    try { return await this.json(url, { deadline }); }
    catch (e) {
      if (e.code !== 403 || e.apiError !== 'play_session_required') throw e;
      // 官网当前正常流程：公开匿名播放会话；Cookie只由本站CookieJar保存。
      const session = await this.json(ROOT + '/__fortress/play-session', { method: 'POST', body: JSON.stringify({ wd: false, ts: Date.now() }), deadline });
      if (!session || session.ok !== true) throw Error('播放会话初始化未成功');
      return await this.json(url, { deadline });
    }
  }
  async playerContent(flag, id) {
    const u = abs(id); if (!u) return { parse: 0, url: '', msg: '播放地址为空' };
    try {
      let data = { url: u };
      if (new URL(u).origin === ROOT && new URL(u).pathname === '/api/play') data = await this.resolveMedia(u, Date.now() + 24000);
      const target = abs(data.url);
      if (!target || !media(target, data.kind)) throw Error('站点本次没有返回可用媒体，请切换其他线路');
      const result = { parse: 0, url: target, header: { 'User-Agent': UA, Referer: ROOT + '/' }, format: format(target, data.kind) };
      return result;
    } catch (e) { return { parse: 0, url: '', msg: 'iKanPP：' + str(e.message || e) + '；可切换其他线路重试' }; }
  }
}
