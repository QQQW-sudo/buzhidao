// FongMi / CatVod QuickJS — VidHub 视频库 (vidhub.cc) 适配 V1
// 适配: FongMi 影视 5.8.7 (Android) + QuickJS
//
// 2026-11-18 实测结论（全部来自真实请求）：
//  1) 站点是**苹果CMS V10 + mxone 模板**：页面里有 var maccms={...}，路径 /voddetail/{id}.html、/vodplay/{id}-{sid}-{nid}.html
//  2) 全站套 **Cloudflare 托管挑战**（未验证时 403 + <title>Just a moment/请稍候</title>）。
//     → 必须用 App WebView 的 cf_clearance：net.getCookie() + local 兜底 + action('verify')。
//     → 首页 HTML 靠 Node/curl 抓不到，本地探测用有头 Chrome 解一次挑战后再取（见 tools/vh_probe.mjs）。
//  3) 列表/分类走 JSON 接口（不需要解析 HTML）：
//       /index.php/ajax/data?mid=1&tid=<类型>&page=<页>&limit=20
//     返回 { code, msg, page, pagecount, limit, total, list:[{vod_id,vod_name,vod_pic,vod_remarks,...}] }
//     limit 生效（10/20 都试过），limit 与 pagecount 自洽：tid=2 共 74872 条 / limit=20 → pagecount 3744。
//     **不带 tid 就是全站最新**（173914 条，首页用它）。tid 5/17/18/31 为空；tid 19/24/32+ 会返回全站（等同无效）。
//  4) 搜索走 suggest 接口，**不触发站内验证码**：
//       /index.php/ajax/suggest?mid=1&wd=<kw>&page=<页>
//     普通搜索页 /vodsearch/... 会返回「请输入验证码 - 人机验证系统」（站内开启搜索验证码），不要用。
//     suggest 每页 20 条，返回 {id,name,en,pic}（无备注/年份）。
//  5) 详情页线路是「glist 块」而不是苹果CMS常用的 vod_play_url：
//       <div class="module-list ... " id="glist-<k>"> ... <a href="/vodplay/<id>-<sid>-<nid>.html"><span>第01集</span></a>
//     线路名按出现顺序取 .module-tab-item[data-dropdown-value]（实测 4 条：主选二/主选三/主选四/备选一）。
//     **线路名与 glist 顺序对齐、与 sid 数字不对应**：样本 310942 的 glist 顺序是 1,4,2,3，
//     对应集数 9/10/9/9，与标签上的 small 计数完全一致；按 sid 排序会错位。
//  6) 播放地址不在页面里，而是二级跳：
//       播放页 /vodplay/<id>-<sid>-<nid>.html 里是 <iframe src="/player/?u=<密文>&i=..&s=..&n=..">
//       /player/ 页服务端把 u 解密后吐 var config = {"url":"https://<CDN>/.../index.m3u8",...}
//     → 脚本只需取 iframe 的 src 再请求一次，**不需要自己实现解密**。每次播放都重新取，天然不过期。
//  7) 媒体侧（实测 4 条线路，走代理出口）：
//       主选三 sid=3  v.fengbao14.com       200，m3u8 22.7KB + 首个分片 719KB video/mp2t，**不需要 Referer**
//       主选二 sid=1  v.lzcdn27.com         404（该 CDN 路径一律 404，线路本身不可用）
//       主选四 sid=2  cdn.yzzy30-play.com   403「The region has been denied.」（按出口地区拒绝）
//       备选一 sid=4  svip.feifei-play.com  403 同上
//     403 是**地区判定**，不是防盗链：带不带 Referer 一样 403；国内网络通常能过，所以四条线路全部保留。
//     m3u8 是 media playlist（900+ 分片、单一画质、#EXT-X-ENDLIST），分片是相对名 → 播放器自己按 m3u8 地址解析，无需本地代理。
import { Spider } from 'catvod';

const ROOT = 'https://vidhub.cc';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14, Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';
const ACCEPT_JSON = 'application/json, text/javascript, */*; q=0.01';

// 分类：主页 4 个大类 + 实测有数据的子类（tid 来自 ajax/data 的 item.type.type_name）
const CLASSES = [
  { type_id: 'home', type_name: '全部最新' },
  { type_id: '1', type_name: '电影' },
  { type_id: '2', type_name: '连续剧' },
  { type_id: '3', type_name: '综艺' },
  { type_id: '4', type_name: '动漫' },
  { type_id: '6', type_name: '动作片' },
  { type_id: '7', type_name: '喜剧片' },
  { type_id: '8', type_name: '爱情片' },
  { type_id: '9', type_name: '科幻片' },
  { type_id: '10', type_name: '恐怖片' },
  { type_id: '11', type_name: '剧情片' },
  { type_id: '12', type_name: '战争片' },
  { type_id: '20', type_name: '犯罪片' },
  { type_id: '21', type_name: '惊悚片' },
  { type_id: '22', type_name: '冒险片' },
  { type_id: '23', type_name: '悬疑片' },
  { type_id: '25', type_name: '武侠片' },
  { type_id: '26', type_name: '奇幻片' },
  { type_id: '27', type_name: '动画电影' },
  { type_id: '30', type_name: '纪录片' },
  { type_id: '13', type_name: '内地剧' },
  { type_id: '14', type_name: '港台剧' },
  { type_id: '15', type_name: '日韩剧' },
  { type_id: '16', type_name: '欧美剧' },
  { type_id: '28', type_name: '泰国剧' },
  { type_id: '29', type_name: '短剧' },
  { type_id: 'tools', type_name: '验证/诊断' }
];

const str = (x) => (x == null ? '' : String(x));

// 只能走 HTML 列表的类型：动漫(4)。ajax/data 对 tid=4 会返回综艺数据（实测 total/条目与 tid=3 相同）。
const HTML_ONLY = ['4'];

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

function abs(url, base) {
  const u = str(url).trim();
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  if (u.charAt(0) === '/') return ROOT + u;
  return str(base).replace(/[^/]*$/, '') + u;
}

function originOf(url) {
  const m = /^(https?:\/\/[^/]+)/i.exec(str(url));
  return m ? m[1] : '';
}

function positivePage(p) {
  const n = Number(p);
  return n > 0 && n < 100000 ? Math.floor(n) : 1;
}

// Cloudflare 挑战页判定：只看 title 与特征，**不要**用 /cdn-cgi/challenge-platform/ 判断（正常页面也会引用，会误杀）
// 站点对带 X-Requested-With 的 HTML 请求会把整页当 JSON 字符串返回（带外层引号、内部 \/ 转义），
// 直接正则匹配会全军覆没（title/glist 都取不到）。这里统一兜底：以引号开头就解一层。
function unwrapBody(s) {
  const t = str(s);
  const head = t.replace(/^\s+/, '');
  if (head.charAt(0) !== '"') return t;
  try {
    const v = JSON.parse(head);
    if (typeof v === 'string' && v.length > 200) return v;
  } catch (e) { }
  return t;
}

function isChallenge(body) {
  const s = str(body);
  if (!s) return false;
  const t = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(s) || [])[1] || '';
  if (/Just a moment|请稍候|正在进行安全验证|Attention Required/i.test(t)) return true;
  return /id="cf-chl-widget|cf-browser-verification|_cf_chl_opt/i.test(s) && !/voddetail|module-item|ajax\/data/i.test(s);
}

function errorText(e) {
  const s = str(e && (e.message || e));
  return s.replace(/(cf_clearance|cookie|authorization)\s*[:=]\s*[^\s,;]+/gi, '$1=[已隐藏]').slice(0, 300);
}

export default class VidHub extends Spider {
  getUA() {
    try {
      const ua = this.net.getUserAgent();
      if (ua) return ua;
    } catch (e) { }
    return DEFAULT_UA;
  }

  /* Cloudflare：Cookie 只发主站；第三方 CDN 一律不发 */
  cookieOf(url) {
    let live = '';
    try { live = str(this.net.getCookie(url || ROOT + '/')); } catch (e) { }
    if (/[\r\n]/.test(live)) live = '';
    if (originOf(url || ROOT) !== ROOT || /(?:^|;\s*)cf_clearance=/.test(live)) return live;
    try {
      const saved = this.local.get('cf');
      if (typeof saved === 'string' && /^cf_clearance=[^;\r\n]+$/.test(saved)) {
        return live ? live + '; ' + saved : saved;
      }
    } catch (e) { }
    return live;
  }

  saveCookie(value) {
    // net.setCookie 只接受一笔 Set-Cookie，不能传整串 Cookie 请求头
    const v = str(value).replace(/^cookie\s*:\s*/i, '').trim();
    if (/[\r\n]/.test(v)) return false;
    const m = /(?:^|;\s*)(cf_clearance=[^;\s]+)/.exec(v);
    if (!m) return false;
    let saved = false;
    try { saved = this.net.setCookie(ROOT + '/', m[1] + '; Path=/; Secure') === true; } catch (e) { }
    try { this.local.set('cf', m[1]); saved = true; } catch (e) { }
    return saved;
  }

  verificationWeb() {
    return { url: ROOT + '/', cookie: [{ keys: ['cf_clearance'] }] };
  }

  toolCards() {
    return [
      ['verify', '打开站点验证', '在 App 内完成人机验证后返回刷新'],
      ['cookie', '手动保存验证 Cookie', '仅同设备、同网络、同 User-Agent 有效'],
      ['diagnostic', '查看接口诊断', '显示完整错误，不显示 Cookie']
    ].map((v) => ({ vod_id: 'diag:' + v[0], vod_name: v[1], vod_remarks: v[2], action: v[0], style: { type: 'list' } }));
  }

  async http(url, opt) {
    const o = opt || {};
    const target = abs(url, ROOT + '/');
    const headers = {
      'User-Agent': this.getUA(),
      'Accept': o.json ? ACCEPT_JSON : ACCEPT_HTML,
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Referer': o.referer || (ROOT + '/')
    };
    // 只有 AJAX 接口才带 X-Requested-With；HTML 页面带上会被站点当成 JSON 字符串返回（实测会把整页转义）
    if (o.json) headers['X-Requested-With'] = 'XMLHttpRequest';
    const ck = this.cookieOf(target);
    if (ck) headers.Cookie = ck;
    const problems = [];
    for (let i = 0; i < 3; i++) {
      try {
        const r = await this.net.req(target, { headers: headers, cookie: true, timeout: 15000, callTimeout: 20000 });
        if (r && r.error) { problems.push(errorText(r.error)); continue; }
        const code = Number(r && r.code) || 0;
        const body = unwrapBody(str(r && r.content));
        if (isChallenge(body)) {
          return { ok: false, error: 'Cloudflare 人机验证未通过（HTTP ' + code + '）。请点「打开站点验证」，在 App 内完成后返回刷新；Cookie 存在不代表验证有效。', challenge: true };
        }
        if (code >= 200 && code < 300 && body) return { ok: true, body: body, code: code };
        if (code === 404) return { ok: false, error: '页面不存在（HTTP 404）' };
        problems.push('HTTP ' + code);
        if (code === 403 || code === 429) break;
      } catch (e) {
        problems.push(errorText(e).slice(0, 60));
      }
    }
    return { ok: false, error: problems.join('；') || '请求失败' };
  }

  async json(url) {
    const r = await this.http(url, { json: true });
    if (!r.ok) return { ok: false, error: r.error, challenge: r.challenge };
    let o = null;
    try { o = JSON.parse(r.body); } catch (e) {
      return { ok: false, error: 'JSON 解析失败：' + str(r.body).slice(0, 80) };
    }
    if (!o || typeof o !== 'object') return { ok: false, error: 'JSON 结构异常' };
    return { ok: true, data: o };
  }

  /* ---------------- 列表 ---------------- */
  listUrl(tid, page) {
    const t = str(tid);
    const p = positivePage(page);
    // limit=20：与站点自身分页（pagecount = total/limit）自洽
    const q = (t && t !== 'home' && t !== 'tools') ? ('tid=' + encodeURIComponent(t) + '&') : '';
    return ROOT + '/index.php/ajax/data?mid=1&' + q + 'page=' + p + '&limit=20';
  }

  // HTML 列表（动漫专用，见文件头结论 3）：/vodshow/<tid>--------<page>---.html
  htmlListUrl(tid, page) {
    const t = str(tid);
    const p = positivePage(page);
    return ROOT + '/vodshow/' + t + (p <= 1 ? '-----------.html' : '--------' + p + '---.html');
  }

  // 卡片：<div class="module-item"> … <a href="/voddetail/<id>.html" title="名"> … <img data-src="图"> …
  //       <div class="module-item-text">更新至95集</div>
  parseHtmlCards(html) {
    const s = str(html);
    const out = [];
    const seen = {};
    // 只认独立的 class="module-item"；用 \b 会把 module-item-cover / -pic / -caption 也算进来，切块会错位
    const reBlock = /class\s*=\s*["'](?:[^"']*\s+)?module-item(?:\s+[^"']*)?["']/gi;
    const marks = [];
    let m;
    while ((m = reBlock.exec(s)) !== null) marks.push(m.index);
    for (let i = 0; i < marks.length; i++) {
      const part = s.slice(marks[i], i + 1 < marks.length ? marks[i + 1] : s.length);
      const link = /<a\b[^>]*href\s*=\s*["'](\/voddetail\/(\d+)\.html)["'][^>]*>/i.exec(part);
      if (!link) continue;
      const id = link[2];
      if (seen[id]) continue;
      seen[id] = 1;
      let name = attribute(link[0], 'title');
      if (!name) {
        const t2 = /class\s*=\s*["'][^"']*module-item-title[^"']*["'][^>]*title\s*=\s*["']([^"']+)/i.exec(part);
        if (t2) name = decode(t2[1]);
      }
      if (!name) {
        const img0 = /<img\b[^>]*>/i.exec(part);
        if (img0) name = attribute(img0[0], 'alt');
      }
      name = clean(name);
      if (!name) continue;
      const img = /<img\b[^>]*>/i.exec(part);
      let pic = img ? (attribute(img[0], 'data-src') || attribute(img[0], 'src')) : '';
      if (!/^https?:\/\//i.test(pic)) pic = '';
      if (/gimg2\.baidu\.com/i.test(pic)) pic = '';
      const remark = clean((/class\s*=\s*["'][^"']*module-item-text[^"']*["'][^>]*>([\s\S]*?)<\//i.exec(part) || [])[1] || '');
      const cap = /class\s*=\s*["'][^"']*module-item-caption[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(part);
      const year = cap ? ((cap[1].replace(/<[^>]+>/g, '|').match(/\b(19|20)\d{2}\b/) || [''])[0]) : '';
      out.push({
        vod_id: id,
        vod_name: name.slice(0, 190),
        vod_pic: pic,
        vod_remarks: (remark || year).slice(0, 40)
      });
    }
    return out;
  }

  htmlPageCount(html, page) {
    const s = str(html);
    const tail = /href\s*=\s*["']([^"']*\/vodshow\/[^"']*)["'][^>]*title\s*=\s*["']尾页["']/i.exec(s)
      || /href\s*=\s*["']([^"']*)["'][^>]*>\s*尾页\s*</i.exec(s);
    if (tail) {
      const m = /-(\d+)---\.html/.exec(tail[1]);
      if (m) return Math.max(Number(m[1]) || 0, page);
    }
    const nums = s.match(/\/vodshow\/\d+-+(\d+)---\.html/g) || [];
    let max = page;
    for (let i = 0; i < nums.length; i++) {
      const mm = /-(\d+)---\.html/.exec(nums[i]);
      if (mm && Number(mm[1]) > max) max = Number(mm[1]);
    }
    return max;
  }

  mapItems(items) {
    const out = [];
    for (let i = 0; i < (items || []).length; i++) {
      const it = items[i] || {};
      const id = str(it.vod_id);
      const name = clean(it.vod_name);
      if (!id || !name) continue;
      const remarks = clean(it.vod_remarks);
      const year = str(it.vod_year);
      out.push({
        vod_id: id,
        vod_name: name.slice(0, 190),
        vod_pic: str(it.vod_pic).replace(/\\\//g, '/'),
        vod_remarks: (remarks || (year && year !== '0' ? year : '')).slice(0, 40)
      });
    }
    return out;
  }

  pageResult(list, page, meta, msg) {
    const limit = (meta && Number(meta.limit)) || 20;
    const count = (meta && Number(meta.pagecount)) || 0;
    return {
      list: list,
      page: page,
      pagecount: count > 0 ? count : (list.length ? page + 1 : page),
      limit: limit,
      total: (meta && Number(meta.total)) || 0,
      msg: msg || ''
    };
  }

  failed(kind, url, error, page) {
    const message = errorText(error && (error.message || error));
    this.lastError = 'URL：' + url + '\n' + message;
    const list = this.toolCards();
    list.unshift({ vod_id: 'diag:' + kind, vod_name: '诊断：' + kind + '失败（点此查看）', vod_remarks: message.slice(0, 120), action: 'diagnostic', style: { type: 'list' } });
    return { list: list, page: page, pagecount: page, limit: list.length, total: list.length, msg: '请求未完成，请查看诊断或打开站点验证' };
  }

  homeContent() { return { class: CLASSES }; }

  async homeVideoContent() {
    const r = await this.categoryContent('home', '1');
    return { list: (r && r.list) || [] };
  }

  async action(value) {
    const cmd = str(value);
    if (cmd === 'verify') return { web: this.verificationWeb(), msg: '完成验证后返回刷新列表' };
    if (cmd === 'cookie') {
      try {
        const ret = await this.dialog({
          title: 'VidHub 验证 Cookie',
          message: '优先使用「打开站点验证」。手动值只保存在本机；电脑上取得的 Cookie 常因网络或 UA 不同而失效。',
          inputs: [{ name: 'cf', label: 'cf_clearance=…', type: 'text', required: true }],
          buttons: [{ id: 'save', label: '保存' }, { id: 'cancel', label: '取消', validate: [] }]
        });
        const ok = !!(ret && ret.button === 'save' && ret.values && this.saveCookie(ret.values.cf));
        return { msg: ok ? 'Cookie 已保存，请刷新列表' : '未保存：已取消或格式不正确' };
      } catch (e) { return { msg: '当前宿主不支持 Cookie 表单，请用「打开站点验证」' }; }
    }
    if (cmd === 'diagnostic') {
      const message = this.lastError || '尚无错误记录。请先刷新列表；验证成功后也要返回刷新。';
      try { await this.dialog({ title: 'VidHub 接口诊断', message: message, copyable: true }); } catch (e) { }
      return { msg: message };
    }
    return { msg: '未知操作' };
  }

  async categoryContent(tid, pg) {
    const page = positivePage(pg);
    if (str(tid) === 'tools') return { list: this.toolCards(), page: 1, pagecount: 1, limit: 3, total: 3 };

    // 动漫(4) 在 ajax/data 里会串成综艺（实测 tid=4 total 与 tid=3 相同、条目也是综艺），只能走 HTML
    if (HTML_ONLY.indexOf(str(tid)) >= 0) return this.htmlCategory(tid, page);

    const url = this.listUrl(tid, page);
    const j = await this.json(url);
    if (!j.ok) return this.failed('列表', url, j.error, page);
    const d = j.data || {};
    const list = this.mapItems(d.list);
    if (!list.length) {
      // JSON 空 → 退回 HTML 列表，避免整类不可用
      const html = await this.htmlCategory(tid, page);
      if ((html.list || []).length) return html;
      return this.failed('列表', url, 'JSON 正常但没有条目：' + str(d.msg || '') + '（tid=' + str(tid) + '）', page);
    }
    return this.pageResult(list, page, d);
  }

  async htmlCategory(tid, page) {
    const url = this.htmlListUrl(tid, page);
    const r = await this.http(url);
    if (!r.ok) return this.failed('列表', url, r.error, page);
    const list = this.parseHtmlCards(r.body);
    if (!list.length) return this.failed('列表', url, 'HTML 里没有解析到卡片（长度 ' + r.body.length + '）', page);
    return { list: list, page: page, pagecount: this.htmlPageCount(r.body, page), limit: list.length, total: 0 };
  }

  async searchContent(key, quick, pg) {
    const page = positivePage(pg);
    const kw = str(key).trim();
    if (!kw) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
    const url = ROOT + '/index.php/ajax/suggest?mid=1&wd=' + encodeURIComponent(kw) + '&page=' + page;
    const j = await this.json(url);
    if (!j.ok) return this.failed('搜索', url, j.error, page);
    const d = j.data || {};
    const out = [];
    for (let i = 0; i < (d.list || []).length; i++) {
      const it = d.list[i] || {};
      const id = str(it.id);
      const name = clean(it.name);
      if (!id || !name) continue;
      out.push({ vod_id: id, vod_name: name.slice(0, 190), vod_pic: str(it.pic), vod_remarks: '' });
    }
    return this.pageResult(out, page, d);
  }

  /* ---------------- 详情 ---------------- */
  // 线路：glist 块顺序 ↔ .module-tab-item 顺序（按 sid 排序会错位，见文件头结论 5）
  parseDetail(html, id) {
    const s = unwrapBody(str(html));
    const title = clean(
      (/<h1[^>]*class\s*=\s*["'][^"']*page-title[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i.exec(s) || [])[1]
      || (/<meta[^>]*property\s*=\s*["']og:title["'][^>]*content\s*=\s*["']([^"']+)/i.exec(s) || [])[1]
      || (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(s) || [])[1]
    ).replace(/^《|》.*$/g, '').replace(/\s*-\s*Vidhub.*$/i, '');

    let pic = (/\bdata-src\s*=\s*["'](https?:\/\/[^"']+\.(?:jpg|jpeg|png|webp)[^"']*)["']/i.exec(s) || [])[1]
      || (/<meta[^>]*property\s*=\s*["']og:image["'][^>]*content\s*=\s*["']([^"']+)/i.exec(s) || [])[1]
      || '';
    if (/gimg2\.baidu\.com/i.test(pic)) {
      const alt = (/\bdata-src\s*=\s*["'](https?:\/\/[^"']+\.(?:jpg|jpeg|png|webp)[^"']*)["']/i.exec(s) || [])[1];
      if (alt) pic = alt;
    }
    pic = str(pic).replace(/\\\//g, '/');

    const content = clean((/class\s*=\s*["'][^"']*vod_content[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(s) || [])[1] || '');
    const actor = clean((/女演员|主演|演员[:：]\s*([^<]{2,120})/.exec(s) || [])[1] || '');
    const year = clean((/class\s*=\s*["'][^"']*tag-link[^"']*["'][^>]*>(\d{4})<\/a>/i.exec(s) || [])[1] || '');
    const remarks = clean((/class\s*=\s*["'][^"']*btn-pc[^"']*["'][^>]*>([^<]{1,30})</i.exec(s) || [])[1] || '');

    // 线路名（顺序）
    const names = [];
    const reTab = /class\s*=\s*["'][^"']*module-tab-item[^"']*["'][^>]*data-dropdown-value\s*=\s*["']([^"']+)["']/gi;
    let mt;
    while ((mt = reTab.exec(s)) !== null) names.push(decode(mt[1]).trim());

    // glist 块
    const marks = [];
    const reMark = /id\s*=\s*["']glist-(\d+)["']/gi;
    let mm;
    while ((mm = reMark.exec(s)) !== null) marks.push({ idx: Number(mm[1]), at: mm.index });
    marks.sort((a, b) => a.at - b.at);

    const from = [];
    const urls = [];
    for (let i = 0; i < marks.length; i++) {
      const part = s.slice(marks[i].at, i + 1 < marks.length ? marks[i + 1].at : s.length);
      const eps = [];
      const seen = {};
      const reA = /<a\b[^>]*href\s*=\s*["']([^"']*\/vodplay\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      let a;
      while ((a = reA.exec(part)) !== null) {
        const href = a[1];
        if (seen[href]) continue;
        seen[href] = 1;
        let ep = clean(a[2]);
        if (!ep) ep = '第' + (eps.length + 1) + '集';
        eps.push(ep + '$' + abs(href, ROOT + '/'));
      }
      if (!eps.length) continue;
      const name = names[i] || ('线路' + (i + 1));
      from.push(name);
      urls.push(eps.join('#'));
    }

    return {
      vod_id: str(id),
      vod_name: (title || ('VidHub ' + str(id))).slice(0, 190),
      vod_pic: pic,
      vod_remarks: remarks,
      vod_year: year,
      vod_content: [content, actor ? '演员：' + actor : ''].filter(Boolean).join('\n').slice(0, 2000),
      vod_play_from: from.join('$$$'),
      vod_play_url: urls.join('$$$')
    };
  }

  async detailContent(ids) {
    const out = [];
    const requested = Array.isArray(ids) ? ids : [ids];
    for (let k = 0; k < requested.length; k++) {
      const id = str(requested[k]);
      if (/^diag:/.test(id)) {
        out.push({
          vod_id: id, vod_name: 'VidHub 接口诊断',
          vod_content: (this.lastError || '请返回列表，点「打开站点验证」，完成后刷新。') + '\n如仍失败，请核对 App WebView、网络/代理与系统时间。',
          vod_play_from: '', vod_play_url: ''
        });
        continue;
      }
      const vid = (/^(\d+)$/.exec(id) || [])[1];
      if (!vid) continue;
      const url = ROOT + '/voddetail/' + vid + '.html';
      const r = await this.http(url);
      if (!r.ok) {
        out.push({ vod_id: id, vod_name: '详情读取失败', vod_content: 'URL：' + url + '\n错误：' + r.error, vod_play_from: '', vod_play_url: '' });
        continue;
      }
      const one = this.parseDetail(r.body, vid);
      if (!one.vod_play_from) {
        one.vod_play_from = 'VidHub';
        one.vod_play_url = '';
        one.vod_content = (one.vod_content ? one.vod_content + '\n' : '') + '未解析到播放线路（站点结构可能变了）';
      }
      out.push(one);
    }
    return { list: out };
  }

  /* ---------------- 播放 ----------------
     播放页 → iframe(/player/?u=…) → var config = {url: 直链}
     每次播放现取，不缓存；媒体只带 UA + Referer（实测 CDN 不校验 Referer，带上更稳）
  */
  parseConfig(html) {
    const s = unwrapBody(str(html));
    const m = /var\s+config\s*=\s*(\{[\s\S]*?\})\s*;\s*(?:\/\/|<\/script>|window\.__initialScripts)/i.exec(s)
      || /var\s+config\s*=\s*(\{[\s\S]*?\})\s*;/i.exec(s);
    if (!m) return null;
    let o = null;
    try { o = JSON.parse(m[1]); } catch (e) { return null; }
    if (!o || !o.url) return null;
    return {
      url: str(o.url).replace(/\\\//g, '/').trim(),
      title: str(o.title),
      episode: str(o.episodeName),
      sid: str(o.sid),
      nid: str(o.nid)
    };
  }

  async playerContent(flag, id) {
    const ua = this.getUA();
    const header = { 'User-Agent': ua, 'Referer': ROOT + '/' };
    const playUrl = abs(str(id), ROOT + '/');
    if (!/\/vodplay\//i.test(playUrl)) return { parse: 0, url: '', msg: '播放参数无效' };

    const page = await this.http(playUrl);
    if (!page.ok) return { parse: 1, url: playUrl, header: header, msg: '读取播放页失败：' + page.error };

    const iframe = (/<iframe[^>]+src\s*=\s*["']([^"']*\/player\/[^"']*)["']/i.exec(page.body) || [])[1]
      || (/<iframe[^>]+src\s*=\s*["']([^"']+)["']/i.exec(page.body) || [])[1]
      || '';
    if (!iframe) return { parse: 1, url: playUrl, header: header, msg: '播放页里没有播放器 iframe（站点结构可能变了）' };

    const playerUrl = abs(decode(iframe), playUrl);
    const pl = await this.http(playerUrl, { referer: playUrl });
    if (!pl.ok) return { parse: 1, url: playUrl, header: header, msg: '读取播放器页失败：' + pl.error };

    const cfg = this.parseConfig(pl.body);
    if (!cfg || !/^https?:\/\//i.test(cfg.url)) {
      return { parse: 1, url: playUrl, header: header, msg: '播放器页里没有解析到地址（站点可能改了解密方式）' };
    }

    const isHls = /\.m3u8(\?|$)/i.test(cfg.url);
    return {
      parse: 0,
      url: cfg.url,
      header: header,
      format: isHls ? 'application/x-mpegURL' : '',
      msg: ''
    };
  }
}
