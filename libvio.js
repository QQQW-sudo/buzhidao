// FongMi / CatVod QuickJS — LIBVIO，仅在线观看线路。
// 每次播放重新获取签名地址；仅保留站内在线观看分组。
import { Spider } from 'catvod';

const ROOT = 'https://www.libvio.lat';
const API = 'https://hd.ticktockwow.com/smartplay-cache/api/webvideo_ty.php';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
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
function pageUrl(id, kind) {
  let s = text(id);
  if (/^\d+$/.test(s) && kind === 'detail') s = '/detail/' + s + '.html';
  const u = abs(s);
  return new RegExp('^https://www\\.libvio\\.lat/' + kind + '/\\d+' + (kind === 'play' ? '-\\d+-\\d+' : '') + '\\.html$').test(u) ? u : '';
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
  async request(url, opts = {}) {
    const headers=Object.assign({'User-Agent':UA,Referer:ROOT+'/'},opts.headers||{});
    const r=await this.net.req(url,Object.assign({timeout:20000,callTimeout:25000,redirect:0},opts,{headers}));
    const code=Number(r && r.code)||0;
    if(code<200 || code>=300) throw new Error('HTTP '+code+'：'+url.split('?')[0]);
    const body=text(r.content);
    if(!body) throw new Error('响应为空');
    return body;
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
        if(!u || seen[u] || (vid && u.indexOf('/play/'+vid[1]+'-')<0)) continue;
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
      const result={parse:0,url,header:{'User-Agent':UA},subs};
      if(/\.mp4(?:[?#]|$)/i.test(url)) result.format='video/mp4';
      if(choices.length>1) result.url={values:choices.map(q=>({n:q.name,v:q.url})),position:0};
      if(/\.m3u8(?:[?#]|$)|\/m3u8\/getM3u8(?:\?|$)/i.test(url)) result.format='application/x-mpegURL';
      return result;
    } catch(e) {return {parse:0,url:'',msg:'LIBVIO：'+text(e.message||e)};}
  }
}
