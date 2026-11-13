// FongMi / CatVod QuickJS — iKanPP
import { Spider } from 'catvod';

const ROOT = 'https://www.ikanpp.com';
const UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const CLASSES = [
  { type_id: 'movie', type_name: '电影' }, { type_id: 'tv', type_name: '电视剧' },
  { type_id: 'anime', type_name: '动漫' }, { type_id: 'variety', type_name: '综艺' },
  { type_id: 'documentary', type_name: '纪录片' }, { type_id: 'short', type_name: '短剧' }
];
const str = v => v == null ? '' : String(v);
function clean(v) { return str(v).replace(/<script\b[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim(); }
function attr(tag, key) { const m = new RegExp('(?:^|\\s)' + key + '\\s*=\\s*["\\\']([^"\\\']*)["\\\']', 'i').exec(str(tag)); return m ? m[1] : ''; }
function abs(u, base = ROOT + '/') {
  const value = str(u).trim();
  if (!value) return '';
  try { return new URL(value, base).href; } catch (e) { return ''; }
}
function diag(name, msg) { return { vod_id: 'diag:' + encodeURIComponent(name), vod_name: name, vod_content: msg, vod_remarks: '点开查看原因' }; }

export default class Ikanpp extends Spider {
  async request(url, opts = {}) {
    const r = await this.net.req(url, { headers: { 'User-Agent': UA, Accept: opts.json ? 'application/json' : 'text/html,application/xhtml+xml,*/*;q=0.8', Referer: ROOT + '/' }, timeout: 15000, callTimeout: 20000 });
    const code = Number(r && r.code) || 0, body = str(r && r.content);
    if (code < 200 || code >= 400 || !body) throw Error('HTTP ' + code + '：' + url);
    return body;
  }
  async json(url) { return JSON.parse(await this.request(url, { json: true })); }
  parseCards(html) {
    const out = [], seen = {};
    const re = /<a\b([^>]*href=["'][^"']*\/title\/[^"']+["'][^>]*)>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(str(html))) !== null) {
      const id = abs(attr(m[1], 'href'));
      if (!id || seen[id]) continue;
      const img = (/<img\b[^>]*>/i.exec(m[2]) || [])[0] || '';
      const block = img ? m[2] : str(html).slice(Math.max(0, m.index - 1800), m.index + 2600);
      const fallbackImg = (/<img\b[^>]*>/i.exec(block) || [])[0] || '';
      const name = clean(attr(m[1], 'title') || attr(img, 'alt') || attr(fallbackImg, 'alt') || m[2]);
      const pic = abs(attr(img, 'src') || attr(img, 'data-src') || attr(fallbackImg, 'src') || attr(fallbackImg, 'data-src'));
      if (!name || !pic || pic === ROOT + '/') continue;
      const text = clean(m[2]);
      seen[id] = 1;
      out.push({ vod_id: id, vod_name: name, vod_pic: pic, vod_remarks: text.slice(0, 80) });
    }
    return out;
  }
  homeContent() { return { class: CLASSES }; }
  async homeVideoContent() { try { return { list: this.parseCards(await this.request(ROOT + '/')) }; } catch (e) { return { list: [diag('iKanPP首页失败', e.message)] }; } }
  async categoryContent(tid, pg) {
    const page = Math.max(1, Number(pg) || 1), type = CLASSES.some(x => x.type_id === str(tid)) ? str(tid) : 'movie';
    const url = ROOT + '/' + type + (page > 1 ? '?page=' + page : '');
    try { const list = this.parseCards(await this.request(url)); return { list, page, pagecount: page + 1, limit: list.length, total: 0 }; }
    catch (e) { return { list: [diag('iKanPP分类失败', e.message)], page, pagecount: page }; }
  }
  async searchContent(key, quick, pg) {
    const page = Math.max(1, Number(pg) || 1), q = str(key).trim();
    if (!q) return { list: [], page, pagecount: page };
    try { const list = this.parseCards(await this.request(ROOT + '/?q=' + encodeURIComponent(q) + (page > 1 ? '&page=' + page : ''))); return { list, page, pagecount: page + 1, limit: list.length, total: 0 }; }
    catch (e) { return { list: [diag('iKanPP搜索失败', e.message)], page, pagecount: page }; }
  }
  entityId(id) {
    const p = new URL(id).pathname.split('/').filter(Boolean).pop() || '';
    const v = decodeURIComponent(p);
    return /^ik[\w]+-/i.test(v) ? v.split('-')[0] : v;
  }
  async detailContent(ids) {
    const list = [];
    for (const raw of ids || []) {
      const id = abs(raw); if (!id) continue;
      try {
        const html = await this.request(id);
        const titleName = (/<title[^>]*>([\s\S]*?)\(/i.exec(html) || [])[1] || '';
        const h1Name = (/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html) || [])[1] || '';
        const name = clean(titleName || h1Name) || 'iKanPP';
        const pic = abs((/<meta\b[^>]*property=["']og:image["'][^>]*content=["']([^"']+)/i.exec(html) || [])[1], id);
        const desc = clean((/<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']+)/i.exec(html) || [])[1]);
        const data = await this.json(ROOT + '/api/lines?title=' + encodeURIComponent(this.entityId(id)));
        const groups = [], urls = [];
        for (const line of data.lines || []) {
          const eps = (line.episodes || []).filter(x => x && x.url).map(x => clean(x.name) + '$' + abs(x.url, ROOT + '/api/'));
          if (!eps.length) continue;
          const key = str(line.sourceName || line.sourceId);
          if (groups.includes(key)) continue;
          groups.push(key); urls.push(eps.join('#'));
        }
        list.push({ vod_id: id, vod_name: name, vod_pic: pic, vod_content: desc, vod_play_from: groups.join('$$$'), vod_play_url: urls.join('$$$') });
      } catch (e) { list.push({ vod_id: id, vod_name: 'iKanPP详情失败', vod_content: String(e.message || e), vod_play_from: '', vod_play_url: '' }); }
    }
    return { list };
  }
  async playerContent(flag, id) {
    const u = abs(id, ROOT + '/');
    try {
      if (/^https?:\/\/www\.ikanpp\.com\/api\/play\?/i.test(u)) {
        const data = await this.json(u);
        if (!data.url) throw Error('播放接口没有返回媒体地址');
        const r = { parse: 0, url: data.url, header: { 'User-Agent': UA } };
        r.format = /\.m3u8(?:\?|$)/i.test(data.url) ? 'application/x-mpegURL' : 'video/mp4';
        return r;
      }
      if (/^https?:\/\/.+\.(?:m3u8|mp4)(?:\?|$)/i.test(u)) return { parse: 0, url: u, header: { 'User-Agent': UA }, format: /\.m3u8(?:\?|$)/i.test(u) ? 'application/x-mpegURL' : 'video/mp4' };
      throw Error('播放地址格式不支持');
    } catch (e) { return { parse: 1, url: u, msg: 'iKanPP：' + String(e.message || e) }; }
  }
}
