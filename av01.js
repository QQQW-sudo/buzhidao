// FongMi / CatVod QuickJS — AV01 (av01.media) 适配 V1
// 适配: FongMi 影视 5.8.7 (Android) + QuickJS
//
// 2026-11-06 实测结论（站点是纯 SPA，没有可解析的 HTML，只能走它的 JSON API）：
//  1) 首页只有一个 <div id="root">，内容由 /assets/index-*.js 渲染 → 必须用 API
//  2) 列表：GET  /api/v1/videos/types/{latest|hottest}?page=N&limit=20
//     返回 {"videos":[{id,dvd_id,title,title_translations:{cn,en},duration,storage_base,hls_layout,...}]}
//  3) 搜索：POST /api/v1/videos/search?lang=cn
//     body {"query":"SNOS-461","pagination":{"page":1,"limit":20}}  → 实测能搜到 SNOS-461
//  4) 详情：GET  /api/v1/videos/{id}
//  5) 播放：GET  /api/v1/videos/{id}/manifest/master.m3u8
//     **必须带 Referer: https://www.av01.media/cn/video/{id}**，否则连接会被直接掐断
//     实测返回 3 档：360p / 720p / 1080p（index90-sv1/sv2/sv3-v1-a1.m3u8）
//  6) 变体列表可单独取（200），分片在 customers.iw01.xyz/fmp4/.../*.m4s
//     分片对机房 IP 返回 `403 RBAC: access denied`（Envoy 鉴权层）。
//     本机是机房出口，手机住宅 IP 可能正常，所以这里做“能验证就直出、不能就交 WebView”。
//  7) 封面：https://static.av01.tv/media/videos/tmb/{id}/1.jpg（同样受 RBAC 影响）
//  8) 注意：API 对“连续快速请求”会掐连接（返回 0），所以每次请求之间要留间隔、失败要重试
import { Spider } from 'catvod';

const ROOT = 'https://www.av01.media';
const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const LANG = 'cn';
const LIMIT = 20;

const CLASSES = [
  { type_id: 'latest', type_name: '最新' },
  { type_id: 'hottest', type_name: '热门' }
];

const str = (x) => (x == null ? '' : String(x));

function decode(s) {
  return str(s)
    .replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
}

function clean(s) {
  return decode(str(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function isVideo(url) {
  return /^https?:\/\/(?:www\.)?av01\.(?:media|tv|xyz)\/(?:[a-z]{2}\/)?video\/\d+/i.test(str(url));
}

function idOf(url) {
  const m = str(url).match(/\/video\/(\d+)/i);
  return m ? m[1] : '';
}

function videoUrl(id) {
  return ROOT + '/' + LANG + '/video/' + id;
}

function pickTitle(v) {
  if (!v) return '';
  const t = v.title_translations;
  if (t && t[LANG]) return clean(t[LANG]);
  if (t && t.en) return clean(t.en);
  return clean(v.title);
}

function coverOf(v, token) {
  if (!v || !v.id) return '';
  // 站点真实规则：{imgHost}/media/videos/tmb/{id}/1.jpg/format=webp/wlv=480?access_token=<JWT>
  // 少任何一段都 404，没有 token 直接 403
  const base = 'https://static.av01.tv/media/videos/tmb/' + v.id + '/1.jpg/format=webp/wlv=480';
  return token ? base + '?access_token=' + token : base;
}

/* 站点下发的地理/鉴权信息（含 IP 绑定的 JWT），缓存 5 分钟 */
let GEO = { at: 0, data: null };

function sleep(ms) {
  return new Promise(function (res) {
    try { setTimeout(res, ms); } catch (e) { res(); }
  });
}

export default class AV01 extends Spider {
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

  getUA() {
    try {
      const ua = this.net.getUserAgent();
      if (ua) return ua;
    } catch (e) { }
    return DEFAULT_UA;
  }

  /* -------- 站点下发的地理/鉴权信息（IP 绑定的 JWT，5 分钟有效） -------- */
  async getGeo(force) {
    const now = Date.now();
    if (!force && GEO.data && (now - GEO.at) < 240000) return GEO.data;
    const ua = this.getUA();
    try {
      const r = await this.net.req('https://files.iw01.xyz/edge/geo.js?json', {
        headers: { 'User-Agent': ua, 'Referer': ROOT + '/', 'Accept': 'application/json' },
        timeout: 10000, callTimeout: 14000
      });
      const code = Number(r && r.code) || 0;
      const body = str(r && r.content);
      if (code >= 200 && code < 300 && body) {
        const o = JSON.parse(body);
        if (o && o.access_token) {
          GEO = { at: now, data: o };
          return o;
        }
      }
    } catch (e) { }
    return GEO.data;
  }

  /* -------- API 请求：带重试（该站会掐掉过快的连接） -------- */
  async api(path, opts) {
    const ua = this.getUA();
    const o = opts || {};
    const headers = {
      'User-Agent': ua,
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'Referer': o.referer || (ROOT + '/' + LANG),
      'Origin': ROOT
    };
    if (o.body) headers['Content-Type'] = 'application/json';
    const url = ROOT + path;
    let last = '未知错误';
    for (let i = 0; i < 3; i++) {
      try {
        const r = await this.net.req(url, {
          headers: headers,
          body: o.body ? JSON.stringify(o.body) : undefined,
          method: o.method || (o.body ? 'POST' : 'GET'),
          timeout: 12000, callTimeout: 18000
        });
        const code = Number(r && r.code) || 0;
        const body = str(r && r.content);
        if (code >= 200 && code < 300 && body) {
          try { return { ok: true, data: JSON.parse(body) }; } catch (e) { return { ok: false, error: 'JSON 解析失败' }; }
        }
        last = 'HTTP ' + code;
        if (code === 404) break;
      } catch (e) {
        last = str(e && (e.message || e)).slice(0, 80);
      }
      // 间隔重试：站点对连续请求敏感
      await sleep(400);
    }
    return { ok: false, error: last };
  }

  toItem(v, token) {
    return {
      vod_id: videoUrl(v.id),
      vod_name: (pickTitle(v) || v.dvd_id || String(v.id)).slice(0, 190),
      vod_pic: coverOf(v, token),
      vod_remarks: str(v.dvd_id).slice(0, 40)
    };
  }

  async categoryContent(tid, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const type = /^(?:latest|hottest)$/.test(str(tid)) ? str(tid) : 'latest';
    const r = await this.api('/api/v1/videos/types/' + type + '?page=' + page + '&limit=' + LIMIT);
    if (!r.ok) {
      return {
        list: [{
          vod_id: 'diag:list', vod_name: '诊断：列表请求失败', vod_remarks: '点开查看原因',
          vod_content: '接口：/api/v1/videos/types/' + type + '\n错误：' + r.error
        }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
    const arr = (r.data && r.data.videos) || [];
    const geo = await this.getGeo();
    const token = geo ? geo.access_token : '';
    const list = [];
    for (let i = 0; i < arr.length; i++) if (arr[i] && arr[i].id) list.push(this.toItem(arr[i], token));
    return { list: list, page: page, pagecount: page + 1, limit: list.length, total: 0 };
  }

  async searchContent(key, quick, pg) {
    const page = Math.max(1, Number(pg) || 1);
    const q = str(key).trim();
    if (!q) return { list: [], page: page, pagecount: page, limit: 0, total: 0 };
    const r = await this.api('/api/v1/videos/search?lang=' + LANG, {
      body: { query: q, pagination: { page: page, limit: LIMIT } },
      referer: ROOT + '/' + LANG + '/search/' + encodeURIComponent(q)
    });
    if (!r.ok) {
      return {
        list: [{
          vod_id: 'diag:search', vod_name: '诊断：搜索失败', vod_remarks: '点开查看原因',
          vod_content: '关键词：' + q + '\n错误：' + r.error
        }],
        page: page, pagecount: page, limit: 1, total: 1
      };
    }
    const arr = (r.data && r.data.videos) || [];
    const geo = await this.getGeo();
    const token = geo ? geo.access_token : '';
    const list = [];
    for (let i = 0; i < arr.length; i++) if (arr[i] && arr[i].id) list.push(this.toItem(arr[i], token));
    return { list: list, page: page, pagecount: list.length ? page + 1 : page, limit: list.length, total: 0 };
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
      const vid = idOf(id);
      if (!vid) continue;
      const r = await this.api('/api/v1/videos/' + vid, { referer: videoUrl(vid) });
      if (!r.ok) {
        list.push({ vod_id: id, vod_name: '详情读取失败', vod_content: '错误：' + r.error, vod_play_from: '', vod_play_url: '' });
        continue;
      }
      const v = r.data || {};
      const actors = [];
      const as = v.actresses || [];
      for (let k = 0; k < as.length; k++) if (as[k] && as[k].name) actors.push(as[k].name);
      const tags = [];
      const ts = v.tags || [];
      for (let k = 0; k < ts.length; k++) if (ts[k] && ts[k].name) tags.push(ts[k].name);
      const mins = Number(v.duration) > 0 ? Math.round(Number(v.duration) / 60) + ' 分钟' : '';
      const content = [
        str(v.dvd_id) ? '番號：' + v.dvd_id : '',
        actors.length ? '女優：' + actors.join('、') : '',
        tags.length ? '類型：' + tags.slice(0, 12).join('、') : '',
        str(v.maker) ? '片商：' + v.maker : '',
        mins ? '時長：' + mins : '',
        str(v.published_time) ? '發行：' + str(v.published_time).slice(0, 10) : ''
      ].filter(Boolean).join('\n');

      list.push({
        vod_id: id,
        vod_name: pickTitle(v) || str(v.dvd_id) || vid,
        vod_pic: coverOf(v, (await this.getGeo() || {}).access_token),
        vod_content: content,
        vod_play_from: 'AV01',
        vod_play_url: '播放$' + id
      });
    }
    return { list: list };
  }

  /* -------- 播放 -------- */
  async probe(url, referer, range) {
    const ua = this.getUA();
    const headers = { 'User-Agent': ua, 'Referer': referer || (ROOT + '/'), 'Accept': '*/*' };
    if (range) headers['Range'] = 'bytes=0-1023';
    try {
      const r = await this.net.req(url, { headers: headers, timeout: 10000, callTimeout: 14000 });
      return { code: Number(r && r.code) || 0, body: str(r && r.content) };
    } catch (e) {
      return { code: 0, body: '' };
    }
  }

  /* ---- data:application/x-mpegurl;base64,.... → 文本 ---- */
  decodeDataUri(s) {
    const m = /^data:[^,]*base64,(.*)$/i.exec(str(s));
    const b64 = m ? m[1] : '';
    if (!b64) return '';
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let acc = 0, bits = 0, out = '';
    for (let i = 0; i < b64.length; i++) {
      const c = b64.charAt(i);
      if (c === '=') break;
      const v = alphabet.indexOf(c);
      if (v < 0) continue;
      acc = (acc << 6) | v; bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out += String.fromCharCode((acc >> bits) & 255);
        acc &= (1 << bits) - 1;
      }
    }
    return out;
  }

  /* -------- 播放 --------
     实测链路（2026-11-07 复测，修正了画质档位）：
       1) GET files.iw01.xyz/edge/geo.js?json → ip / expires / token_v2（IP 绑定，5 分钟）
       2) **画质梯度以 /api/v1/videos/{id}/manifest/master.m3u8 为准**：
          实测该文件固定给 3 档（640x360 / 1280x720 / 1920x1080）。
          而 /playlist?...&token_v2 这条接口对机房 IP 只回 2 档（360/720，没有 1080），
          旧版只读 playlist，所以 1080p 一直“消失”——这是脚本问题，不是片源没有。
       3) 变体不能直连 customers.iw01.xyz（403 Forbidden Resource Pattern），
          必须走站点代理 /api/v1/videos/{id}/manifest/<文件名>；
          playlist 里带 access_token 的文件名优先用带 token 的地址。
       4) 1080p 变体的分片走 customers.iw01.xyz/api/v1/videos/{id}/generate?...&type=media
          （服务端转封装），实测 200 video/iso.segment；360/720 的 m4s 在机房 IP 上会 403，
          手机住宅 IP 正常，所以这里不再用“分片必须 206”来否掉整档。
  */
  async playerContent(flag, id) {
    const vid = idOf(isVideo(id) ? id : videoUrl(str(id)));
    if (!vid) return { parse: 0, url: '', msg: '播放参数无效' };
    const ua = this.getUA();
    const pageUrl = videoUrl(vid);
    const header = { 'User-Agent': ua, 'Referer': pageUrl, 'Origin': ROOT };

    const geo = await this.getGeo(true);
    if (!geo) {
      return { parse: 1, url: pageUrl, header: header, msg: '取不到站点鉴权信息（geo 接口失败），已改用网页嗅探' };
    }

    // ① 带 token 的 playlist（可能只有 2 档）：拿「文件名 → access_token」映射
    const tokenMap = {};
    const plVals = [];
    const plPath = '/api/v1/videos/' + vid + '/playlist?expires=' + encodeURIComponent(geo.expires) +
      '&ip=' + encodeURIComponent(geo.ip) + '&token_v2=' + encodeURIComponent(geo.token_v2);
    const pl = await this.api(plPath, { referer: pageUrl });
    if (pl.ok && pl.data && pl.data.src) {
      const txt = this.decodeDataUri(pl.data.src);
      const lines = str(txt).split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (!/^#EXT-X-STREAM-INF/i.test(lines[i])) continue;
        let next = '';
        for (let j = i + 1; j < lines.length; j++) {
          const s = lines[j].trim();
          if (!s) continue;
          if (s.charAt(0) === '#') break;
          next = s; break;
        }
        if (!next) continue;
        const res = /RESOLUTION\s*=\s*(\d+)x(\d+)/i.exec(lines[i]);
        const h = res ? Number(res[2]) : 0;
        const tok = /[?&]access_token=([^&]+)/.exec(next);
        const file = (next.split('?')[0].split('/').pop() || '');
        if (!tok || !file) continue;
        tokenMap[file] = tok[1];
        plVals.push({ n: h ? h + 'P' : '线路', v: ROOT + '/api/v1/videos/' + vid + '/manifest/' + file + '?access_token=' + tok[1], h: h });
      }
    }

    // ② 画质梯度以 master.m3u8 为准（实测 3 档，含 1080p）
    const mres = await this.probe(ROOT + '/api/v1/videos/' + vid + '/manifest/master.m3u8', pageUrl, false);
    const masterVals = [];
    if (mres.code >= 200 && mres.code < 400 && /#EXTM3U/i.test(mres.body)) {
      const ml = mres.body.split(/\r?\n/);
      for (let i = 0; i < ml.length; i++) {
        if (!/^#EXT-X-STREAM-INF/i.test(ml[i])) continue;
        let next = '';
        for (let j = i + 1; j < ml.length; j++) {
          const s = ml[j].trim();
          if (!s) continue;
          if (s.charAt(0) === '#') break;
          next = s; break;
        }
        if (!next) continue;
        const res = /RESOLUTION\s*=\s*(\d+)x(\d+)/i.exec(ml[i]);
        const h = res ? Number(res[2]) : 0;
        const bare = next.split('?')[0];
        const file = bare.split('/').pop() || '';
        if (!file) continue;
        const tok = tokenMap[file];
        masterVals.push({
          n: h ? h + 'P' : '线路',
          v: ROOT + '/api/v1/videos/' + vid + '/manifest/' + file + (tok ? '?access_token=' + tok : ''),
          h: h
        });
      }
    }

    let vals = masterVals.length ? masterVals : plVals;
    if (!vals.length) {
      return { parse: 1, url: pageUrl, header: header, msg: 'master.m3u8 与 playlist 都没有可用画质，已改用网页嗅探' };
    }

    // 去重 + 按高度降序
    const seen = {};
    const uniq = [];
    for (let i = 0; i < vals.length; i++) {
      const key = vals[i].v.replace(/[?&]access_token=[^&]+/, '');
      if (seen[key]) continue;
      seen[key] = 1;
      uniq.push(vals[i]);
    }
    uniq.sort((a, b) => b.h - a.h);

    // ③ 只保留「站点代理能返回播放列表」的档位（分片 403 属机房 IP 的 RBAC，不据此砍档）
    const ok = [];
    for (let i = 0; i < uniq.length; i++) {
      const p = await this.probe(uniq[i].v, pageUrl, false);
      if (p.code >= 200 && p.code < 400 && /#EXTM3U/i.test(p.body)) ok.push(uniq[i]);
    }
    const finalVals = ok.length ? ok : uniq;

    if (finalVals.length > 1) return { parse: 0, url: { values: finalVals, position: 0 }, header: header };
    return { parse: 0, url: finalVals[0].v, header: header };
  }
}

