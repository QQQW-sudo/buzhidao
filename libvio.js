// FongMi / CatVod QuickJS — LIBVIO，仅在线观看线路。
// 每次播放重新获取签名地址；仅保留站内在线观看分组。
import { Spider } from 'catvod';

// 2026-11-30 实测：旧域名 www.libvio.lat 已限速/不稳定；官方发布页给出的新域名
// 会先返回 CDN 工作量证明页（__cdn_pow → __cdn_verified），通过后正常返回内容。
// 新站点播放路径由 /play/<id>-n-n.html 改为 /w/<id>-n-n.html，且多为直链 mp4。
const HOSTS = [
  'https://www.libvio.to',
  'https://libvio.host',
  'https://libviobd.com',
  'https://www.libviohd.com',
  'https://www.libvio.lat'
];
let ROOT = HOSTS[0];
const API = 'https://hd.ticktockwow.com/smartplay-cache/api/webvideo_ty.php';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// 站点只对类浏览器的请求下发验证页；缺少这些头会得到 44 字节纯文本 403。
const HEADERS = {
  'User-Agent': UA,
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'sec-ch-ua': '"Chromium";v="131", "Not_A Brand";v="24"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
  'Upgrade-Insecure-Requests': '1'
};
const CLASSES = ['电影', '电视剧', '纪录片', '动漫', '综艺'].map((name, i) => ({ type_id: String(i + 1), type_name: name }));
const DOWNLOAD = /下载|下載|网盘|網盤|云盘|雲盤|夸克|百度|磁力|迅雷|quark|kuake|baidu|ucpan|pikpak|ed2k|magnet|download/i;
const text = v => String(v == null ? '' : v);
function decode(s) {
  return text(s).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}
function clean(s) { return decode(text(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim(); }
function attr(s, key) {
  const m = new RegExp('(?:^|\\s)' + key + '\\s*=\\s*["\']([^"\']*)["\']', 'i').exec(s);
  return m ? decode(m[1]) : '';
}
function abs(s) {
  const u = decode(s);
  return /^https?:\/\//i.test(u) ? u : /^\/\//.test(u) ? 'https:' + u : u.charAt(0) === '/' ? ROOT + u : '';
}
function hostOf(u) {
  const m = /^(https?:\/\/[^/]+)/i.exec(text(u));
  return m ? m[1] : '';
}
function isSite(u) { return HOSTS.indexOf(hostOf(u)) >= 0; }
// 新站点用 /w/<id>-<n>-<n>.html 承载播放页，旧站点是 /play/…，两者都接受。
function pageUrl(id, kind) {
  let s = text(id);
  if (/^\d+$/.test(s) && kind === 'detail') s = '/detail/' + s + '.html';
  const u = abs(s);
  if (!isSite(u)) return '';
  const tail = kind === 'detail'
    ? /\/detail\/\d+\.html$/.test(u)
    : /\/w\/\d+-\d+-\d+\.html$/.test(u) || /\/play\/\d+-\d+-\d+\.html$/.test(u);
  return tail ? u : '';
}
/* CDN 工作量证明：找 nonce 使 sha256(SIG+nonce) 以 DIFF 开头，然后写入 __cdn_pow。 */
function sha256hex(msg) {
  const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  let H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const b = [];
  for (let i = 0; i < msg.length; i++) b.push(msg.charCodeAt(i) & 255);
  const bits = b.length * 8;
  b.push(128);
  while (b.length % 64 !== 56) b.push(0);
  for (let i = 7; i >= 0; i--) b.push(i < 4 ? (bits >>> (i * 8)) & 255 : 0);
  const w = new Array(64);
  for (let off = 0; off < b.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = (b[off+i*4] << 24) | (b[off+i*4+1] << 16) | (b[off+i*4+2] << 8) | b[off+i*4+3];
    for (let i = 16; i < 64; i++) {
      const a1 = w[i-15], b1 = w[i-2];
      const s0 = ((a1 >>> 7) | (a1 << 25)) ^ ((a1 >>> 18) | (a1 << 14)) ^ (a1 >>> 3);
      const s1 = ((b1 >>> 17) | (b1 << 15)) ^ ((b1 >>> 19) | (b1 << 13)) ^ (b1 >>> 10);
      w[i] = (w[i-16] + s0 + w[i-7] + s1) | 0;
    }
    let [a,bb,c,d,e,f,g,h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const mj = (a & bb) ^ (a & c) ^ (bb & c);
      const t2 = (S0 + mj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
    }
    H = [ (H[0]+a)|0, (H[1]+bb)|0, (H[2]+c)|0, (H[3]+d)|0, (H[4]+e)|0, (H[5]+f)|0, (H[6]+g)|0, (H[7]+h)|0 ];
  }
  return H.map(v => ('00000000' + ((v >>> 0).toString(16))).slice(-8)).join('');
}
function powParams(html) {
  const m = /var\s+TS\s*=\s*"(\d+)"\s*,\s*SIG\s*=\s*"([0-9a-f]+)"\s*,\s*DIFF\s*=\s*"([0-9a-f]+)"\s*,\s*MODE\s*=\s*"(\w+)"/.exec(text(html));
  return m ? { ts: m[1], sig: m[2], diff: m[3], mode: m[4] } : null;
}
function solvePow(p) {
  const started = Date.now();
  for (let i = 0; i < 600000; i++) {
    if (sha256hex(p.sig + i).indexOf(p.diff) === 0) return { nonce: i, ms: Date.now() - started };
    if ((i & 8191) === 8191 && Date.now() - started > 12000) break;
  }
  return null;
}
function isChallenge(html, code) {
  const s = text(html);
  if (powParams(s)) return true;
  return Number(code) === 403 && /browser verification required|正在验证您的浏览器|__cdn_pow/i.test(s);
}
function media(u) {
  return (/^https?:\/\/[^\s]+\.(?:m3u8|mp4|mpd|flv)(?:[?#][^\s]*)?$/i.test(text(u)) || /^https?:\/\/[^/]+\/nby\/m3u8\/getM3u8(?:\?|$)/i.test(text(u))) && !/pan\.(?:quark|baidu)|drive\.uc|magnet:|pikpak/i.test(u);
}
function scalar(html, key) {
  const m = new RegExp('\\bconst\\s+' + key + '\\s*=\\s*("(?:[^"\\\\]|\\\\.)*"|true|false|\\d+)\\s*;').exec(html);
  if (!m) throw new Error('播放器缺少字段：' + key);
  return JSON.parse(m[1]);
}
function b64bytes(s) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let acc = 0, bits = 0;
  const out = [];
  for (const c of text(s)) {
    if (c === '=') break;
    const n = chars.indexOf(c);
    if (n < 0) continue;
    acc = (acc << 6) | n; bits += 6;
    if (bits >= 8) { bits -= 8; out.push((acc >>> bits) & 255); }
  }
  return out;
}
function utf8(bytes) {
  return decodeURIComponent(bytes.map(n => '%' + ('0' + n.toString(16)).slice(-2)).join(''));
}
// 只实现取址所需的 MD5 / AES-128-CBC，无远程脚本执行、无外部依赖。
export function md5(input) {
  const bytes = Array.from(unescape(encodeURIComponent(text(input))), c => c.charCodeAt(0));
  const size = bytes.length;
  bytes.push(128);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 0; i < 8; i++) bytes.push(i < 4 ? ((size * 8) >>> (i * 8)) & 255 : 0);
  const shifts = [7,12,17,22,5,9,14,20,4,11,16,23,6,10,15,21];
  let state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let off = 0; off < bytes.length; off += 64) {
    const words = [];
    for (let i = 0; i < 16; i++) words[i] = bytes[off+i*4] | (bytes[off+i*4+1]<<8) | (bytes[off+i*4+2]<<16) | (bytes[off+i*4+3]<<24);
    let [a,b,c,d] = state;
    for (let i = 0; i < 64; i++) {
      const round = i >>> 4;
      const f = round === 0 ? (b & c) | (~b & d) : round === 1 ? (d & b) | (~d & c) : round === 2 ? b ^ c ^ d : c ^ (b | ~d);
      const g = round === 0 ? i : round === 1 ? (5*i+1)%16 : round === 2 ? (3*i+5)%16 : (7*i)%16;
      const n = (a + f + words[g] + Math.floor(Math.abs(Math.sin(i+1))*4294967296)) | 0;
      const shift = shifts[round*4 + i%4];
      const tmp = d; d = c; c = b; b = (b + ((n << shift) | (n >>> (32-shift)))) | 0; a = tmp;
    }
    state = state.map((v,i) => (v + [a,b,c,d][i]) | 0);
  }
  return state.map(n => [0,8,16,24].map(s => ('0'+((n>>>s)&255).toString(16)).slice(-2)).join('')).join('');
}
function mul(a,b) {
  let n=0;
  for (let i=0;i<8;i++) { if (b&1) n^=a; a=((a<<1)^((a&128)?0x11b:0))&255; b>>>=1; }
  return n;
}
const SBOX=[], INV=[];
for (let x=0;x<256;x++) {
  let inv=0;
  if (x) { inv=1; for (let i=0;i<254;i++) inv=mul(inv,x); }
  let y=inv;
  for (let i=1;i<=4;i++) y^=((inv<<i)|(inv>>>(8-i)))&255;
  SBOX[x]=y^99; INV[y^99]=x;
}
export function aesDecrypt(cipher, key, iv) {
  const bytes=b64bytes(cipher), keys=Array.from(key,c=>c.charCodeAt(0));
  let prev=Array.from(iv,c=>c.charCodeAt(0));
  if (keys.length!==16 || prev.length!==16 || !bytes.length || bytes.length%16) throw new Error('AES 参数错误');
  let rc=1;
  while(keys.length<176) {
    let t=keys.slice(-4);
    if(keys.length%16===0) { t=[SBOX[t[1]]^rc,SBOX[t[2]],SBOX[t[3]],SBOX[t[0]]];rc=mul(rc,2); }
    for(let i=0;i<4;i++) keys.push(keys[keys.length-16]^t[i]);
  }
  const out=[];
  for(let off=0;off<bytes.length;off+=16) {
    let s=bytes.slice(off,off+16);
    const add = round => { s=s.map((v,i)=>v^keys[round*16+i]); };
    add(10);
    for(let round=9;round>=0;round--) {
      const old=s.slice();
      for(let col=0;col<4;col++) for(let row=0;row<4;row++) s[col*4+row]=INV[old[((col-row+4)%4)*4+row]];
      add(round);
      if(round) for(let col=0;col<4;col++) {
        const j=col*4, [a,b,c,d]=s.slice(j,j+4);
        s[j]=mul(a,14)^mul(b,11)^mul(c,13)^mul(d,9);
        s[j+1]=mul(a,9)^mul(b,14)^mul(c,11)^mul(d,13);
        s[j+2]=mul(a,13)^mul(b,9)^mul(c,14)^mul(d,11);
        s[j+3]=mul(a,11)^mul(b,13)^mul(c,9)^mul(d,14);
      }
    }
    out.push(...s.map((v,i)=>v^prev[i])); prev=bytes.slice(off,off+16);
  }
  const pad=out[out.length-1];
  if(pad<1 || pad>16 || !out.slice(-pad).every(n=>n===pad)) throw new Error('AES 解密校验失败');
  return utf8(out.slice(0,-pad));
}
function decryptUrl(value, timestamp) {
  if (media(value)) return value;
  const hash=md5(text(timestamp)+'RY7e48naFXPsLJC');
  return aesDecrypt(value,hash.slice(16,32),hash.slice(0,16));
}

export default class Libvio extends Spider {
  /* 单次带 Cookie 的抓取；cookie:true 让宿主自动保存 __cdn_verified（HttpOnly）。 */
  async fetchOnce(url, opts) {
    const o = opts || {};
    const headers = Object.assign({}, HEADERS, { Referer: hostOf(url) + '/' }, o.headers || {});
    const settings = { headers: headers, cookie: true, redirect: 1, timeout: 20000, callTimeout: 25000 };
    if (o.method) settings.method = o.method;
    if (o.body) settings.body = o.body;
    const r = await this.net.req(url, settings);
    return { code: Number(r && r.code) || 0, body: text(r && r.content), error: text(r && r.error) };
  }
  /* 遇到 CDN 工作量证明页时求解并写入 __cdn_pow，再用同一地址重试。 */
  async passChallenge(res, url) {
    const p = powParams(res.body);
    if (!p) return null;
    const solved = solvePow(p);
    if (!solved) throw new Error('验证计算超时，请重试');
    const cookie = '__cdn_pow=' + p.ts + '_' + p.mode + '_' + solved.nonce + '_' + p.sig + '; Path=/; Max-Age=600; Secure';
    try { this.net.setCookie(hostOf(url) + '/', cookie); } catch (e) { }
    const again = await this.fetchOnce(url);
    if (isChallenge(again.body, again.code)) throw new Error('浏览器验证未通过（HTTP ' + again.code + '）');
    if (again.code < 200 || again.code >= 300 || !again.body) throw new Error('验证后仍失败（HTTP ' + again.code + '）');
    this.powNote = '验证通过 ' + solved.ms + 'ms';
    return again;
  }
  async request(url, opts) {
    const target = abs(url);
    if (!target) throw new Error('无效地址');
    if (!isSite(target)) {
      const r = await this.fetchOnce(target, opts);
      if (r.code < 200 || r.code >= 300 || !r.body) throw new Error('HTTP ' + r.code + '：' + target.split('?')[0]);
      return r.body;
    }
    const path = target.slice(hostOf(target).length);
    const order = [ROOT].concat(HOSTS.filter(h => h !== ROOT));
    const failures = [];
    for (const host of order) {
      const candidate = host + path;
      for (let attempt = 0; attempt < 2; attempt++) {
        let r;
        try { r = await this.fetchOnce(candidate); }
        catch (e) { failures.push(host + ' 连接失败'); continue; }
        if (isChallenge(r.body, r.code)) {
          try { r = await this.passChallenge(r, candidate); }
          catch (e) { failures.push(host + ' ' + text(e && e.message || e)); r = null; }
          if (!r) continue;
        }
        if (!r || r.code < 200 || r.code >= 300 || !r.body) {
          failures.push(host + ' HTTP ' + (r ? r.code : 0) + (r && r.error ? ' ' + r.error : ''));
          continue;
        }
        ROOT = host;
        return r.body;
      }
    }
    throw new Error('无法访问站点：' + failures.slice(0, 4).join('；'));
  }
  homeContent() { return {class:CLASSES}; }
  async homeVideoContent() {
    try { return {list:this.parseCards(await this.request(ROOT+'/'))}; }
    catch(e) { return this.diagnostic(e); }
  }
  diagnostic(e) {
    return {list:[{vod_id:'diag:'+encodeURIComponent(text(e.message||e)),vod_name:'LIBVIO 请求提示',vod_remarks:'点开查看原因'}]};
  }
  parseCards(html) {
    const list=[], seen={};
    const re=/<a\b([^>]*\bclass\s*=\s*["'][^"']*stui-vodlist__thumb[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi;
    let m;
    while((m=re.exec(html))) {
      const id=pageUrl(attr(m[1],'href'),'detail');
      if(!id || seen[id]) continue;
      const img=(/<img\b[^>]*>/i.exec(m[2])||[])[0]||'';
      const title=attr(m[1],'title')||attr(img,'alt');
      if(!title) continue;
      seen[id]=true;
      list.push({vod_id:id,vod_name:title,vod_pic:abs(attr(m[1],'data-original')||attr(img,'data-original')||attr(img,'src')),
        vod_remarks:clean((/<span[^>]*class=["'][^"']*pic-text[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(m[2])||[])[1])});
    }
    return list;
  }
  listResult(html, page) {
    const list=this.parseCards(html);
    let max=page, m;
    const re=/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    while((m=re.exec(html))) {
      const href=decode(m[1]);
      const n=/\/type\/\d+-(\d+)\.html/.exec(href)||/\/search\/[^/]*-+(\d+)-+\.html/.exec(href);
      if(n) max=Math.max(max,Number(n[1]));
    }
    return {list,page,pagecount:max,limit:list.length,total:0};
  }
  async categoryContent(tid, pg) {
    const page=Math.max(1,Number(pg)||1), type=CLASSES.some(c=>c.type_id===text(tid))?text(tid):'1';
    try {return this.listResult(await this.request(ROOT+'/type/'+type+(page>1?'-'+page:'')+'.html'),page);}
    catch(e) {return Object.assign(this.diagnostic(e),{page,pagecount:page});}
  }
  async searchContent(key, quick, pg) {
    const page=Math.max(1,Number(pg)||1), kw=text(key).trim();
    if(!kw) return {list:[],page,pagecount:page};
    // 与首页表单相同的入口，显式编码查询词；page 是 MacCMS 搜索分页参数。
    const url=ROOT+'/search/-------------.html?wd='+encodeURIComponent(kw)+'&page='+page;
    try {return this.listResult(await this.request(url),page);}
    catch(e) {return Object.assign(this.diagnostic(e),{page,pagecount:page});}
  }
  parseDetail(html, id) {
    const src=text(html).replace(/<!--[\s\S]*?-->/g,'');
    const from=[], urls=[];
    const re=/<h3\b[^>]*>([\s\S]*?)<\/h3>((?:(?!<h3\b)[\s\S])*?)<ul\b[^>]*class=["'][^"']*stui-content__playlist[^"']*["'][^>]*>([\s\S]*?)<\/ul>/gi;
    let m;
    const vid=/\/detail\/(\d+)\.html$/.exec(id);
    while((m=re.exec(src))) {
      const name=clean(m[1]);
      if(!name || DOWNLOAD.test(name)) continue;
      const episodes=[], seen={};
      const links=/<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
      let a;
      while((a=links.exec(m[3]))) {
        const u=pageUrl(attr(a[1],'href'),'play');
        // 新站点播放页在 /w/<id>-…，旧站点在 /play/<id>-…，都要求属同一影片。
        if(!u || seen[u] || (vid && !new RegExp('/(?:w|play)/'+vid[1]+'-').test(u))) continue;
        const label=clean(a[2]).replace(/[$#]/g,' ')||String(episodes.length+1);
        if(DOWNLOAD.test(label)) continue;
        seen[u]=true;episodes.push(label+'$'+u);
      }
      if(episodes.length) {from.push(name.replace(/[$#]/g,' '));urls.push(episodes.join('#'));}
    }
    const img=(/stui-content__thumb[\s\S]*?<img\b[^>]*>/i.exec(src)||[])[0]||'';
    const info=clean((/<div[^>]*class=["'][^"']*stui-content__detail[^"']*["'][^>]*>([\s\S]*?)<div\b/i.exec(src)||[])[1]);
    return {vod_id:id,vod_name:clean((/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(src)||[])[1])||'LIBVIO',
      vod_pic:abs(attr(img,'data-original')||attr(img,'src')),
      vod_content:clean((/<span[^>]*class=["']detail-content["'][^>]*>([\s\S]*?)<\/span>/i.exec(src)||[])[1])||info,
      vod_actor:(/主演：(.*?)\s*\/\s*导演：/.exec(info)||[])[1]||'',
      vod_director:(/导演：([^/]*?)(?:总集数：|$)/.exec(info)||[])[1]||'',
      vod_play_from:from.join('$$$'),vod_play_url:urls.join('$$$')};
  }
  async detailContent(ids) {
    const list=[];
    for(const value of ids||[]) {
      if(text(value).indexOf('diag:')===0) {list.push({vod_id:value,vod_name:'LIBVIO 请求提示',vod_content:decodeURIComponent(value.slice(5)),vod_play_from:'',vod_play_url:''});continue;}
      const id=pageUrl(value,'detail');
      if(!id) continue;
      try {list.push(this.parseDetail(await this.request(id),id));}
      catch(e) {list.push({vod_id:id,vod_name:'详情读取失败',vod_content:text(e.message),vod_play_from:'',vod_play_url:''});}
    }
    return {list};
  }
  parsePlayer(html) {
    const m=/\bvar\s+player_aaaa\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/i.exec(html);
    if(!m) throw new Error('播放页缺少 player_aaaa');
    const p=JSON.parse(m[1]);
    if(p.flag==='down' || DOWNLOAD.test(text(p.from))) throw new Error('仅支持在线观看线路');
    let u=text(p.url);
    if(Number(p.encrypt)===1) u=decodeURIComponent(u);
    if(Number(p.encrypt)===2) u=decodeURIComponent(utf8(b64bytes(u)));
    return {url:u,encrypt:Number(p.encrypt),from:text(p.from)};
  }
  async playerContent(flag, id) {
    const page=pageUrl(id,'play');
    if(!page || DOWNLOAD.test(text(flag))) return {parse:0,url:'',msg:'仅支持站内在线观看线路'};
    try {
      const p=this.parsePlayer(await this.request(page));
      let choices=[], subs=[];
      if(media(p.url)) choices=[{name:'默认',url:p.url}];
      else {
        if(p.encrypt!==3 || !/^[0-9a-f]+$/i.test(p.url)) throw new Error('不支持的在线播放格式');
        const html=await this.request(ROOT+'/static/player/artplayer/?url='+encodeURIComponent(p.url)+'&next=');
        const stamp=scalar(html,'timestamp');
        const subtitle=scalar(html,'subtitleUrl');
        if(scalar(html,'isSmartPlay')) {
          const t=Math.floor(Date.now()/1000);
          const body=JSON.stringify({vkey:scalar(html,'playPageUrl'),code:scalar(html,'secretKeySeed'),t,signature:md5(String(t))});
          const data=JSON.parse(await this.request(API,{method:'POST',body,headers:{'Content-Type':'application/json',Origin:ROOT}}));
          if(Number(data.code)!==200 || !data.url) throw new Error('线路解析失败，请切换线路');
          choices=[{name:'默认',url:decryptUrl(data.url,stamp)}];
          const sub=data.subtitle||subtitle;
          if(typeof sub==='string' && /^https?:\/\//i.test(sub)) subs=[{url:sub,name:'站内字幕',lang:'zh',format:/\.srt(?:\?|$)/i.test(sub)?'application/x-subrip':'text/vtt',flag:4}];
        } else {
          const m=/\bconst\s+qualities\s*=\s*(\[[\s\S]*?\])\s*;/.exec(html);
          if(!m) throw new Error('播放器缺少画质列表');
          choices=JSON.parse(m[1]).map(q=>({name:text(q.html||q.name||q.quality||'默认'),url:decryptUrl(q.url,stamp)}));
          if(/^https?:\/\//i.test(subtitle)) subs=[{url:subtitle,name:'站内字幕',lang:'zh',format:/\.srt(?:\?|$)/i.test(subtitle)?'application/x-subrip':'text/vtt',flag:4}];
        }
      }
      choices=choices.filter(q=>media(q.url));
      if(!choices.length) throw new Error('没有可用的在线媒体地址');
      const url=choices[0].url;
      const result={parse:0,url,header:{'User-Agent':UA,'Referer':hostOf(page)+'/'},subs};
      if(/\.mp4(?:[?#]|$)/i.test(url)) result.format='video/mp4';
      if(choices.length>1) result.url={values:choices.map(q=>({n:q.name,v:q.url})),position:0};
      if(/\.m3u8(?:[?#]|$)|\/m3u8\/getM3u8(?:\?|$)/i.test(url)) result.format='application/x-mpegURL';
      return result;
    } catch(e) {return {parse:0,url:'',msg:'LIBVIO：'+text(e.message||e)};}
  }
}
