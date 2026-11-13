// FongMi / CatVod QuickJS — iKanX
import { Spider } from 'catvod';

const ROOT = 'https://ikanx.com';
const UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const CLASSES = [
  { type_id: 'zh-sub', type_name: '中文字幕' }, { type_id: 'uncensored', type_name: '无码' },
  { type_id: 'jav', type_name: '日本有码' }, { type_id: 'cn-studio', type_name: '国产传媒' },
  { type_id: 'western', type_name: '欧美' }, { type_id: 'erotic', type_name: '三级伦理' },
  { type_id: 'vr', type_name: 'VR' }, { type_id: 'milf', type_name: '人妻熟女' },
  { type_id: 'busty', type_name: '巨乳' }, { type_id: 'uniform', type_name: '制服丝袜' },
  { type_id: 'slut', type_name: '痴女' }, { type_id: 'squirt', type_name: '潮吹' },
  { type_id: 'lesbian', type_name: '女同' }, { type_id: 'group', type_name: '多人' },
  { type_id: 'sm', type_name: 'SM' }
];
const str = v => v == null ? '' : String(v);
function clean(v) { return str(v).replace(/<script\b[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim(); }
function attr(tag, key) { const m = new RegExp('(?:^|\\s)' + key + '\\s*=\\s*["\\\']([^"\\\']*)["\\\']', 'i').exec(str(tag)); return m ? m[1] : ''; }
function abs(u, base = ROOT + '/') { const v = str(u).trim(); if (!v) return ''; try { return new URL(v, base).href; } catch (e) { return ''; } }
function diag(name, msg) { return { vod_id: 'diag:' + encodeURIComponent(name), vod_name: name, vod_content: msg, vod_remarks: '点开查看原因' }; }

export default class Ikanx extends Spider {
  async request(url, opts = {}) {
    const r = await this.net.req(url, { headers: { 'User-Agent': UA, Accept: opts.json ? 'application/json' : 'text/html,application/xhtml+xml,*/*;q=0.8', Referer: ROOT + '/' }, timeout: 15000, callTimeout: 20000 });
    const code = Number(r && r.code) || 0, body = str(r && r.content);
    if (code < 200 || code >= 400 || !body) throw Error('HTTP ' + code + '：' + url);
    return body;
  }
  async json(url) { return JSON.parse(await this.request(url, { json: true })); }
  homeContent() { return { class: CLASSES }; }
  parseCards(html) {
    const out = [], seen = {};
    const re = /<a\b([^>]*href=["']([^"']*\/v\/([^"']+))["'][^>]*)>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(str(html))) !== null) {
      const id = abs(m[2]);
      if (!id || seen[id]) continue;
      const img = (/<img\b[^>]*>/i.exec(m[4]) || [])[0] || '';
      const block = img ? m[4] : str(html).slice(Math.max(0, m.index - 1400), m.index + 2200);
      const fallback = (/<img\b[^>]*>/i.exec(block) || [])[0] || '';
      const pic = abs(attr(img, 'src') || attr(img, 'data-src') || attr(fallback, 'src') || attr(fallback, 'data-src'));
      const name = clean(attr(m[1], 'title') || attr(img, 'alt') || attr(fallback, 'alt') || m[4]);
      if (!name || !pic || pic === ROOT + '/') continue;
      seen[id] = 1;
      out.push({ vod_id: id, vod_name: name, vod_pic: pic, vod_remarks: clean(m[4]).slice(0, 100) });
    }
    return out;
  }
  async homeVideoContent() { try { return { list: this.parseCards(await this.request(ROOT + '/')) }; } catch (e) { return { list: [diag('iKanX首页失败', e.message)] }; } }
  async categoryContent(tid, pg) {
    const page = Math.max(1, Number(pg) || 1), type = CLASSES.some(x => x.type_id === str(tid)) ? str(tid) : 'zh-sub';
    const url = ROOT + '/c/' + type + (page > 1 ? '?page=' + page : '');
    try { const list = this.parseCards(await this.request(url)); return { list, page, pagecount: page + 1, limit: list.length, total: 0 }; }
    catch (e) { return { list: [diag('iKanX分类失败', e.message)], page, pagecount: page }; }
  }
  async searchContent(key, quick, pg) {
    const page = Math.max(1, Number(pg) || 1), q = str(key).trim();
    if (!q) return { list: [], page, pagecount: page };
    const url = ROOT + '/search?q=' + encodeURIComponent(q) + (page > 1 ? '&page=' + page : '');
    try { const list = this.parseCards(await this.request(url)); return { list, page, pagecount: page + 1, limit: list.length, total: 0 }; }
    catch (e) { return { list: [diag('iKanX搜索失败', e.message)], page, pagecount: page }; }
  }
  parseVodId(id) { const m = /\/v\/([^/]+)\/(\d+)/i.exec(abs(id)); return m ? { source: m[1], id: m[2] } : null; }
  async detailContent(ids) {
    const list = [];
    for (const raw of ids || []) {
      const vodId = abs(raw), p = this.parseVodId(vodId);
      if (!p) continue;
      try {
        const data = await this.json(ROOT + '/api/x/video/' + encodeURIComponent(p.source) + '/' + p.id);
        const episodes = (data.episodes || []).filter(x => x && x.url).map(x => clean(x.name || '正片') + '$' + x.url);
        list.push({ vod_id: vodId, vod_name: str(data.title) || 'iKanX', vod_pic: abs(data.cover || data.thumb), vod_content: str(data.description || ''), vod_actor: (data.actors || []).join('、'), vod_remarks: str(data.typeName || ''), vod_play_from: episodes.length ? str(data.source || p.source) : '', vod_play_url: episodes.join('#') });
      } catch (e) { list.push({ vod_id: vodId, vod_name: 'iKanX详情失败', vod_content: String(e.message || e), vod_play_from: '', vod_play_url: '' }); }
    }
    return { list };
  }
  async playerContent(flag, id) {
    const u = abs(id, ROOT + '/');
    try {
      if (/^https?:\/\/ikanx\.com\/api\/x\/video\//i.test(u)) throw Error('详情 API 不是播放地址');
      if (!/^https?:\/\/[^/]+\/.*\.(?:m3u8|mp4)(?:\?|$)/i.test(u)) throw Error('播放地址格式不支持');
      const result = { parse: 0, url: u, header: { 'User-Agent': UA } };
      result.format = /\.m3u8(?:\?|$)/i.test(u) ? 'application/x-mpegURL' : 'video/mp4';
      return result;
    } catch (e) { return { parse: 1, url: u, msg: 'iKanX：' + String(e.message || e) }; }
  }
}
