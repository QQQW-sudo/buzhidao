// FongMi / CatVod QuickJS — coser.tv 接入
// 适配: FongMi 影视 5.8.7+ (Android) + QuickJS
//
// 2026-12-24 实测：
//  1) 站点：coser.tv（简体 /zh-hans），Rails/htmx 服务端渲染，无 Cloudflare 挑战。
//  2) 列表：/zh-hans/latest/?page=N、/zh-hans/trending/?page=N、/zh-hans/most-viewed/?page=N、
//     作品 /zh-hans/series/<slug>/?page=N；卡片 <li class="post-card">，详情 /zh-hans/post/<slug>/。
//  3) 搜索：/zh-hans/search/?q=<kw>&page=N（分页有效）。
//  4) 详情：<h1> 标题、og:image 封面、<ul class="tags"> 标签；播放数据在
//     <script id="mirror-data" type="application/json">[]</script>：
//     [{position,poster,duration,mirrors:[{provider,embed,direct}]}]
//     每个 video 是一条视频（多个 video 即多集/多段），每个 video 有多个镜像；
//     本站投稿的 direct 基本为空，镜像为 streamtape / mixdrop / doodstream 的 embed。
//  5) 解析：
//     · streamtape：embed 页脚本里用 '//st' + ('...').substring(n) 拼出 get_video 地址，
//       按同样规则重建并加 &stream=1，Range 探测确认为 video/mp4。
//     · mixdrop：embed 页是 Dean Edwards packer（eval(function(p,a,c,k,e,d)...)），
//       纯 JS 解包后取 MDCore.wurl（//<host>.mxcontent.net/... .mp4?s=..&e=..）。
//     · doodstream：会跳 Cloudflare 托管挑战（cf-mitigated: challenge），不纳入线路。
//  6) 播放：解析后返回真实 MP4 直链（parse:0，format=video/mp4），每次播放重新抓详情与 embed。
//     站点本身无字幕数据。
import { Spider } from 'catvod';

const ROOT = 'https://coser.tv';
const LOCALE = '/zh-hans';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14, Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';
const ACCEPT_LANG = 'zh-CN,zh;q=0.9';

const CLASSES = [
  { type_id: 'latest', type_name: '最新' },
  { type_id: 'trending', type_name: '本周热门' },
  { type_id: 'most-viewed', type_name: '最多观看' },
  { type_id: 'series:genshin-impact', type_name: '原神' },
  { type_id: 'series:honkai-star-rail', type_name: '崩坏：星穹铁道' },
  { type_id: 'series:hololive', type_name: 'hololive' },
  { type_id: 'series:wuthering-waves', type_name: '鸣潮' },
  { type_id: 'series:goddess-of-victory-nikke', type_name: '胜利女神：妮姬' },
  { type_id: 'series:blue-archive', type_name: '蔚蓝档案' },
  { type_id: 'series:zenless-zone-zero', type_name: '绝区零' },
  { type_id: 'series:rezero', type_name: 'Re:从零开始的异世界生活' },
  { type_id: 'series:honor-of-kings', type_name: '王者荣耀' },
  { type_id: 'series:nijisanji', type_name: '彩虹社' },
  { type_id: 'series:azur-lane', type_name: '碧蓝航线' },
  { type_id: 'series:fategrand-order', type_name: '命运-冠位指定' },
  { type_id: 'series:uma-musume', type_name: '赛马娘' },
  { type_id: 'series:the-idolmaster', type_name: '偶像大师' },
  { type_id: 'series:vocaloid', type_name: 'VOCALOID' },
  { type_id: 'series:arknights', type_name: '明日方舟' },
  { type_id: 'series:bang-dream', type_name: 'BanG Dream!' },
  { type_id: 'series:frieren', type_name: '葬送的芙莉莲' },
  { type_id: 'series:naraka-bladepoint', type_name: '永劫无间' },
  { type_id: 'series:bocchi-the-rock', type_name: '孤独摇滚！' },
  { type_id: 'series:my-dress-up-darling', type_name: '更衣人偶坠入爱河' },
  { type_id: 'series:kantai-collection', type_name: '舰队Collection' },
  { type_id: 'series:street-fighter', type_name: '街头霸王' },
  { type_id: 'series:spy-x-family', type_name: '间谍过家家' },
  { type_id: 'series:final-fantasy', type_name: '最终幻想' },
  { type_id: 'series:league-of-legends', type_name: '英雄联盟' },
  { type_id: 'series:nier-automata', type_name: '尼尔：机械纪元' },
  { type_id: 'series:yosuga-no-sora', type_name: '缘之空' },
  { type_id: 'series:chainsaw-man', type_name: '电锯人' },
  { type_id: 'series:project-sekai', type_name: '世界计划' },
  { type_id: 'series:evangelion', type_name: '新世纪福音战士' },
  { type_id: 'series:eromanga-sensei', type_name: '埃罗芒阿老师' },
  { type_id: 'series:honkai-impact-3rd', type_name: '崩坏3' },
  { type_id: 'series:touhou-project', type_name: '东方Project' },
  { type_id: 'series:naruto', type_name: '火影忍者' },
  { type_id: 'series:puella-magi-madoka-magica', type_name: '魔法少女小圆' },
  { type_id: 'series:atelier-ryza', type_name: '莱莎的炼金工房' },
  { type_id: 'series:danmachi', type_name: '在地下城寻求邂逅是否搞错了什么' },
  { type_id: 'series:demon-slayer', type_name: '鬼灭之刃' },
  { type_id: 'series:the-quintessential-quintuplets', type_name: '五等分的新娘' },
  { type_id: 'diag', type_name: '診斷' }
];

const str = (x) => (x == null ? '' : String(x));

function decode(s) {
  return str(s)
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"')
    .replace(/&times;/gi, '×').replace(/&middot;/gi, '·')
    .replace(/&#(?:39|0*39|8217);|&apos;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCharCode(parseInt(h, 16)); } catch (e) { return ''; } })
    .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCharCode(parseInt(n, 10)); } catch (e) { return ''; } });
}

function clean(s) {
  return decode(str(s).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function attr(tag, name) {
  const re = new RegExp('\\b' + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", 'i');
  const m = str(tag).match(re);
  return m ? decode(m[1] || m[2] || m[3] || '') : '';
}

function abs(u, base) {
  const s = decode(str(u).trim().replace(/\\\//g, '/'));
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (s.indexOf('//') === 0) return 'https:' + s;
  try { const p = new URL(s, base || ROOT + '/'); return /^https?:$/.test(p.protocol) ? p.href : ''; }
  catch (e) { return ''; }
}

function posPage(p) { const n = Number(p); return n > 0 && n < 100000 ? Math.floor(n) : 1; }

function headerOf(headers, name) {
  for (const key of Object.keys(headers || {})) {
    if (key.toLowerCase() === name.toLowerCase()) {
      const v = headers[key];
      return Array.isArray(v) ? str(v[0]) : str(v);
    }
  }
  return '';
}

function slugOf(raw) {
  const s = str(raw);
  const m = /\/post\/([^\/?#]+)/.exec(s);
  if (m) return m[1];
  return s.replace(/^\/+|\/+$/g, '').split('?')[0];
}

/* ---------- 列表 ---------- */
function parseCards(html) {
  const out = [];
  const seen = {};
  const re = /<li\b[^>]*class="[^"]*\bpost-card\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = re.exec(str(html))) !== null) {
    const b = m[1];
    const href = /href="([^"]*\/post\/[^"]+)"/i.exec(b);
    if (!href) continue;
    const slug = slugOf(href[1]);
    if (!slug || seen[slug]) continue;
    const img = /<img\b[^>]*>/i.exec(b);
    const pic = img ? (attr(img[0], 'src') || attr(img[0], 'data-src')) : '';
    const h3 = /<h3[^>]*>([\s\S]*?)<\/h3>/i.exec(b);
    const title = clean(h3 ? h3[1] : (img ? attr(img[0], 'alt') : ''));
    if (!title) continue;
    let remark = '';
    const marks = /<span[^>]*class="[^"]*\bmarks\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i.exec(b);
    if (marks) {
      const bits = [];
      const bre = /<b\b[^>]*>([\s\S]*?)<\/b>/gi;
      let bm;
      while ((bm = bre.exec(marks[1])) !== null) {
        const v = clean(bm[1]);
        if (v) bits.push(v);
      }
      remark = bits.join(' · ');
    }
    seen[slug] = 1;
    out.push({
      vod_id: LOCALE + '/post/' + slug + '/',
      vod_name: title.slice(0, 190),
      vod_pic: abs(pic, ROOT + '/'),
      vod_remarks: remark
    });
  }
  return out;
}

function maxPage(html) {
  const s = str(html);
  let max = 0;
  const re = /[?&]page=(\d+)/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const n = Number(m[1]);
    if (n > max && n < 100000) max = n;
  }
  return Math.max(1, max);
}

function listUrl(tid, page) {
  const t = str(tid);
  const p = posPage(page);
  if (t === 'trending') return ROOT + LOCALE + '/trending/?page=' + p;
  if (t === 'most-viewed') return ROOT + LOCALE + '/most-viewed/?page=' + p;
  if (t.indexOf('series:') === 0) {
    const slug = t.slice(7).replace(/[^a-z0-9_-]/gi, '');
    return ROOT + LOCALE + '/series/' + slug + '/?page=' + p;
  }
  return ROOT + LOCALE + '/latest/?page=' + p;
}

/* ---------- 详情 ---------- */
function parseVideos(html) {
  const m = /<script[^>]*id="mirror-data"[^>]*>([\s\S]*?)<\/script>/i.exec(str(html));
  if (!m) return [];
  let text = decode(m[1]).trim();
  try {
    const arr = JSON.parse(text);
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

function providerOf(mirror) {
  if (!mirror) return '';
  if (str(mirror.direct)) return 'direct';
  return str(mirror.provider).toLowerCase();
}

function episodeLabel(index, total) {
  return total > 1 ? ('视频 ' + (index + 1)) : '正片';
}

function parseDetail(html, slug) {
  const raw = str(html);
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(raw);
  const ogTitle = attr((/<meta[^>]*property\s*=\s*["']og:title["'][^>]*>/i.exec(raw) || [])[0] || '', 'content');
  const title = clean(h1 ? h1[1] : '') || clean(ogTitle);
  const ogImage = attr((/<meta[^>]*property\s*=\s*["']og:image["'][^>]*>/i.exec(raw) || [])[0] || '', 'content');
  const metaDesc = attr((/<meta[^>]*name\s*=\s*["']description["'][^>]*>/i.exec(raw) || [])[0] || '', 'content');
  const tags = [];
  const tagBlock = /<ul[^>]*class="[^"]*\btags\b[^"]*"[^>]*>([\s\S]*?)<\/ul>/i.exec(raw);
  if (tagBlock) {
    const tre = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
    let tm;
    while ((tm = tre.exec(tagBlock[1])) !== null) {
      const v = clean(tm[1]);
      if (v) tags.push(v);
    }
  }
  const stats = clean((/<p[^>]*class="[^"]*\bstats\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(raw) || [])[1] || '');
  const dur = (/(\d{1,2}:\d{2}:\d{2})/.exec(stats) || [])[1] || '';
  const videos = parseVideos(raw);
  const poster = videos.length && videos[0].poster ? abs(videos[0].poster, ROOT + '/') : '';
  return {
    slug: slug,
    title: title,
    pic: abs(ogImage, ROOT + '/') || poster,
    desc: metaDesc,
    tags: tags,
    stats: stats,
    duration: dur,
    videos: videos
  };
}

function buildLines(slug, videos) {
  const providers = ['streamtape', 'mixdrop', 'direct'];
  const names = { streamtape: 'Streamtape', mixdrop: 'Mixdrop', direct: '直链' };
  const lines = [];
  for (let p = 0; p < providers.length; p++) {
    const provider = providers[p];
    const eps = [];
    for (let i = 0; i < videos.length; i++) {
      const mirrors = (videos[i] && videos[i].mirrors) || [];
      let hit = false;
      for (let j = 0; j < mirrors.length; j++) {
        if (providerOf(mirrors[j]) === provider) { hit = true; break; }
      }
      if (!hit) continue;
      eps.push(episodeLabel(i, videos.length) + '$' + slug + '|' + provider + '|' + i);
    }
    if (eps.length) lines.push({ name: names[provider], url: eps.join('#') });
  }
  return lines;
}

/* ---------- 镜像解析 ---------- */
function streamtapeFromHtml(html) {
  const s = str(html);
  const re = /getElementById\(['"](botlink|robotlink)['"]\)\.innerHTML\s*=\s*(['"])([^'"]*)\2\s*\+\s*\(\s*(['"])([^'"]*)\4\s*\)((?:\.substring\(\d+\))+)/g;
  let m;
  let best = '';
  while ((m = re.exec(s)) !== null) {
    let tail = m[5];
    const nums = [];
    const nre = /substring\((\d+)\)/g;
    let nm;
    while ((nm = nre.exec(m[6])) !== null) nums.push(Number(nm[1]));
    for (let i = 0; i < nums.length; i++) tail = tail.slice(nums[i]);
    let url = m[3] + tail;
    if (url.indexOf('//') === 0) url = 'https:' + url;
    if (m[1] === 'botlink') { best = url; break; }
    if (!best) best = url;
  }
  if (!best) return '';
  if (!/[?&]stream=/.test(best)) best += '&stream=1';
  return decode(best);
}

function unpackPacker(html) {
  const m = /eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\('([\s\S]*?)',(\d+),(\d+),'([\s\S]*?)'\.split\('\|'\)/.exec(str(html));
  if (!m) return '';
  let p = m[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\');
  const radix = parseInt(m[2], 10) || 36;
  const dict = m[4].split('|');
  return p.replace(/\b\w+\b/g, (x) => {
    const idx = parseInt(x, radix);
    if (!isNaN(idx) && idx >= 0 && idx < dict.length && dict[idx] !== '') return dict[idx];
    return x;
  });
}

function mixdropFromHtml(html) {
  const out = unpackPacker(html);
  if (!out) return '';
  let m = /MDCore\.(?:wurl|vurl)\s*=\s*["']([^"']+)["']/.exec(out);
  if (!m) m = /(?:https?:)?\/\/[^"'\s]+\.mp4[^"'\s]*/.exec(out);
  if (!m) return '';
  let u = decode(m[1] || m[0]).replace(/\\\//g, '/');
  if (u.indexOf('//') === 0) u = 'https:' + u;
  return abs(u, ROOT + '/');
}

export default class CoserTV extends Spider {
  getUA() {
    try { const ua = this.net.getUserAgent(); if (ua) return ua; } catch (e) { }
    return DEFAULT_UA;
  }

  async req(url, opt) {
    const o = opt || {};
    let target = abs(url, ROOT + '/');
    if (!target) return { ok: false, code: 0, error: '无效地址' };
    const headers = {
      'User-Agent': this.getUA(),
      'Accept': o.accept || ACCEPT_HTML,
      'Accept-Language': ACCEPT_LANG
    };
    if (o.referer) headers['Referer'] = o.referer;
    if (o.headers) {
      const keys = Object.keys(o.headers);
      for (let i = 0; i < keys.length; i++) headers[keys[i]] = o.headers[keys[i]];
    }
    let last = '';
    for (let hop = 0; hop < 4; hop++) {
      let r = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          r = await this.net.req(target, {
            headers: headers,
            timeout: o.timeout || 12000,
            callTimeout: o.callTimeout || 18000
          });
          if (r && r.error) { last = str(r.error); continue; }
          break;
        } catch (e) {
          last = str(e && (e.message || e)).slice(0, 160);
          r = null;
        }
      }
      if (!r) break;
      const code = Number(r.code) || 0;
      const body = str(r.content);
      if (code >= 300 && code < 400) {
        const loc = headerOf(r.headers, 'location');
        if (loc) { target = abs(loc, target); continue; }
      }
      if (code >= 200 && code < 300 && (body || o.allowEmpty)) {
        return { ok: true, code: code, body: body, headers: r.headers || {}, url: r.url || target };
      }
      last = 'HTTP ' + code + (body ? '' : ' 空内容');
      if (code === 403 || code === 404 || code === 429) break;
    }
    this.lastError = last;
    return { ok: false, code: 0, error: last || '请求失败' };
  }

  async probe(url, header) {
    const headers = Object.assign({}, header || {}, { 'Range': 'bytes=0-1023' });
    try {
      const r = await this.net.req(url, { headers: headers, timeout: 15000, callTimeout: 20000 });
      if (!r || r.error) return { ok: false, error: str(r && r.error) };
      const code = Number(r.code) || 0;
      const ct = headerOf(r.headers, 'content-type');
      if (code === 200 || code === 206) {
        if (!ct || /video|octet-stream|mp4|mpeg/i.test(ct)) return { ok: true, code: code, ct: ct };
        return { ok: false, code: code, error: 'content-type ' + ct };
      }
      if (code === 301 || code === 302 || code === 303 || code === 307 || code === 308) {
        return { ok: true, code: code, ct: ct };
      }
      return { ok: false, code: code, error: 'HTTP ' + code };
    } catch (e) {
      return { ok: false, error: str(e && (e.message || e)) };
    }
  }

  async resolveStreamtape(embedUrl) {
    const ua = this.getUA();
    const r = await this.req(embedUrl, { referer: ROOT + '/' });
    if (!r.ok) return null;
    const url = streamtapeFromHtml(r.body);
    if (!url) return null;
    const header = { 'User-Agent': ua, 'Referer': 'https://streamtape.com/' };
    const pr = await this.probe(url, header);
    if (!pr.ok) return null;
    return { url: url, header: header, provider: 'streamtape' };
  }

  async resolveMixdrop(embedUrl) {
    const ua = this.getUA();
    const r = await this.req(embedUrl, { referer: ROOT + '/' });
    if (!r.ok) return null;
    const url = mixdropFromHtml(r.body);
    if (!url) return null;
    const header = { 'User-Agent': ua, 'Referer': 'https://mixdrop.ag/' };
    const pr = await this.probe(url, header);
    if (!pr.ok) return null;
    return { url: url, header: header, provider: 'mixdrop' };
  }

  async resolveDirect(url) {
    const header = { 'User-Agent': this.getUA(), 'Referer': ROOT + '/' };
    const pr = await this.probe(url, header);
    if (!pr.ok) return null;
    return { url: url, header: header, provider: 'direct' };
  }

  async resolveMirror(mirror) {
    if (!mirror) return null;
    const provider = providerOf(mirror);
    if (provider === 'direct') return this.resolveDirect(abs(mirror.direct, ROOT + '/'));
    if (provider === 'streamtape') return this.resolveStreamtape(abs(mirror.embed, ROOT + '/'));
    if (provider === 'mixdrop') return this.resolveMixdrop(abs(mirror.embed, ROOT + '/'));
    return null;
  }

  homeContent() {
    return { class: CLASSES };
  }

  async homeVideoContent() {
    const r = await this.categoryContent('latest', '1');
    return { list: (r && r.list) || [] };
  }

  async categoryContent(tid, pg) {
    const page = posPage(pg);
    const t = str(tid);
    if (t === 'diag') {
      return {
        list: [{ vod_id: 'diag', vod_name: 'coser.tv 診斷', vod_content: '入口：' + ROOT + '\n最近错误：' + (this.lastError || '无') }],
        page: 1, pagecount: 1, limit: 1, total: 1
      };
    }
    const url = listUrl(t, page);
    const r = await this.req(url);
    if (!r.ok) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
    const list = parseCards(r.body);
    const pages = maxPage(r.body);
    return { list: list, page: page, pagecount: pages, limit: list.length, total: 0 };
  }

  async searchContent(key, quick, pg) {
    const page = posPage(pg);
    const url = ROOT + LOCALE + '/search/?q=' + encodeURIComponent(str(key)) + '&page=' + page;
    const r = await this.req(url);
    if (!r.ok) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
    const list = parseCards(r.body);
    return { list: list, page: page, pagecount: maxPage(r.body), limit: list.length, total: 0 };
  }

  async detailContent(ids) {
    const out = [];
    const list = Array.isArray(ids) ? ids : [ids];
    for (let i = 0; i < list.length; i++) {
      const raw = str(list[i]);
      if (raw === 'diag') {
        out.push({ vod_id: 'diag', vod_name: 'coser.tv 診斷', vod_content: '入口：' + ROOT + '\n最近错误：' + (this.lastError || '无'), vod_play_from: '', vod_play_url: '' });
        continue;
      }
      const slug = slugOf(raw);
      if (!slug) continue;
      const url = ROOT + LOCALE + '/post/' + slug + '/';
      const r = await this.req(url);
      if (!r.ok) {
        out.push({ vod_id: LOCALE + '/post/' + slug + '/', vod_name: 'coser.tv 讀取失敗', vod_content: 'URL：' + url + '\n' + (r.error || ''), vod_play_from: '', vod_play_url: '' });
        continue;
      }
      const info = parseDetail(r.body, slug);
      const lines = buildLines(slug, info.videos);
      const content = [];
      if (info.desc) content.push(info.desc);
      if (info.tags.length) content.push('標籤：' + info.tags.join('、'));
      if (info.stats) content.push('信息：' + info.stats);
      out.push({
        vod_id: LOCALE + '/post/' + slug + '/',
        vod_name: (info.title || slug).slice(0, 190),
        vod_pic: info.pic,
        vod_remarks: info.duration || (info.videos.length > 1 ? (info.videos.length + ' 段') : ''),
        vod_content: content.join('\n').slice(0, 2000),
        vod_play_from: lines.map((x) => x.name).join('$$$'),
        vod_play_url: lines.map((x) => x.url).join('$$$')
      });
    }
    return { list: out };
  }

  async playerContent(flag, id) {
    const raw = str(id);
    const parts = raw.split('|');
    const slug = slugOf(parts[0]);
    const prefer = (parts.length > 1 ? str(parts[1]) : '').toLowerCase();
    const index = parts.length > 2 ? Math.max(0, Number(parts[2]) || 0) : 0;
    if (!slug) return { parse: 0, url: '', msg: '播放参数无效' };
    const url = ROOT + LOCALE + '/post/' + slug + '/';
    const r = await this.req(url);
    if (!r.ok) return { parse: 0, url: '', msg: '读取详情失败：' + (r.error || '') };
    const info = parseDetail(r.body, slug);
    const videos = info.videos || [];
    if (!videos.length) return { parse: 0, url: '', msg: '详情页没有 mirror-data' };
    const video = videos[index] || videos[0];
    const mirrors = (video && video.mirrors) || [];
    if (!mirrors.length) return { parse: 0, url: '', msg: '该视频没有镜像' };

    const ordered = [];
    const used = {};
    const add = (m) => {
      if (!m) return;
      const key = providerOf(m) + '|' + str(m.embed) + '|' + str(m.direct);
      if (used[key]) return;
      used[key] = 1;
      ordered.push(m);
    };
    for (let i = 0; i < mirrors.length; i++) {
      if (prefer && providerOf(mirrors[i]) === prefer) add(mirrors[i]);
    }
    const fallback = ['direct', 'streamtape', 'mixdrop'];
    for (let p = 0; p < fallback.length; p++) {
      for (let i = 0; i < mirrors.length; i++) {
        if (providerOf(mirrors[i]) === fallback[p]) add(mirrors[i]);
      }
    }

    let lastErr = '';
    for (let i = 0; i < ordered.length; i++) {
      const provider = providerOf(ordered[i]);
      if (provider !== 'direct' && provider !== 'streamtape' && provider !== 'mixdrop') continue;
      const got = await this.resolveMirror(ordered[i]);
      if (got) {
        return {
          parse: 0,
          url: got.url,
          header: got.header,
          format: 'video/mp4'
        };
      }
      lastErr = provider + ' 解析失败';
    }
    this.lastError = lastErr;
    return { parse: 0, url: '', msg: '镜像解析失败：' + (lastErr || '无可用镜像') };
  }
}
