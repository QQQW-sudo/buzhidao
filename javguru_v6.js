// FongMi CatVod QuickJS - Jav.Guru 独立多线路测试版 V6 (2026-11)
// 列表结构、页面地址由公开网页及旧版站点选择器推断；实际播放需在应用中验证。
// 不绕过验证码、不采集登录信息；网页验证请用户自行完成。
import { Spider } from 'catvod';

const ROOT = 'https://jav.guru';
const USER_AGENT = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36';
const CLASSES = [
  {type_id:'latest', type_name:'最新发布'},
  {type_id:'jav', type_name:'JAV'},
  {type_id:'english-subbed', type_name:'英文字幕'},
  {type_id:'decensored', type_name:'去码分类'},
  {type_id:'4k', type_name:'4K专区'}
];

const str = x => x == null ? '' : String(x);
function decode(s) {
  return str(s).replace(/&amp;/gi,'&').replace(/&quot;/gi,'"')
    .replace(/&#(?:39|0*39);|&apos;/gi,"'").replace(/&lt;/gi,'<').replace(/&gt;/gi,'>')
    .replace(/&#x([0-9a-f]+);/gi, (_,h)=>String.fromCodePoint(parseInt(h,16)))
    .replace(/&#(\d+);/g, (_,n)=>String.fromCodePoint(+n));
}
function clean(s) {
  return decode(str(s).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,' ')
    .replace(/<[^>]*>/g,' ')).replace(/\s+/g,' ').trim();
}
function attribute(tag, name) {
  const re=new RegExp('\\b'+name+'\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))','i');
  const m=str(tag).match(re);
  return decode(m ? (m[1]||m[2]||m[3]||'') : '');
}
function abs(path, base=ROOT+'/') {
  const p=decode(path).replace(/\\\//g,'/').trim();
  if(!p || /^(?:javascript:|data:|blob:|#)/i.test(p)) return '';
  if(/^https?:\/\//i.test(p))return p;
  if(p.startsWith('//'))return 'https:'+p;
  const host=(base.match(/^https?:\/\/[^/]+/i)||[ROOT])[0];
  if(p.startsWith('/'))return host+p;
  return base.split('?')[0].replace(/\/[^/]*$/,'/')+p;
}
function first(s, patterns) {
  for(const re of patterns){const m=str(s).match(re); if(m && m[1])return decode(m[1]);}
  return '';
}
function isPost(url) {
  return /^https?:\/\/(?:www\.)?jav\.guru\/\d{4,}\/[^/?#]+\/?(?:\?.*)?$/i.test(str(url));
}
function imageIn(s, ref) {
  const m=str(s).match(/<img\b[^>]*>/i);
  if(!m)return '';
  const tag=m[0];
  const src=attribute(tag,'data-src')||attribute(tag,'data-lazy-src')||attribute(tag,'data-original')||attribute(tag,'src');
  if(src && !/^(?:data:|about:)/i.test(src))return abs(src,ref);
  const srcset=attribute(tag,'data-srcset')||attribute(tag,'srcset');
  return abs(srcset.split(',')[0].trim().split(/\s+/)[0],ref);
}
function videoInfo(part, url, ref) {
  const heading=clean(first(part,[/<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]>/i,
    /<div\b[^>]*class=["'][^"']*titl[^"']*["'][^>]*>([\s\S]*?)<\/div>/i]));
  const matched=[...str(part).matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>[\s\S]*?<\/a>/gi)]
    .filter(m=>abs(m[1],ref)===url);
  let linkTitle='', alt='';
  for(const m of matched){
    const t=clean(m[0]);
    if(t.length>linkTitle.length)linkTitle=t;
    const img=str(m[0]).match(/<img\b[^>]*>/i);
    if(img)alt=attribute(img[0],'alt')||alt;
  }
  const title=heading||linkTitle||alt||decodeURIComponent(url.split('/').filter(Boolean).pop()||'');
  const pic=imageIn(part,ref)||imageIn(matched.map(x=>x[0]).join(''),ref);
  const date=clean(first(part,[/<time\b[^>]*>([\s\S]*?)<\/time>/i]));
  return {vod_id:url,vod_name:title.slice(0,185),vod_pic:pic,vod_remarks:date.slice(0,30)};
}
function parseCards(html, ref) {
  const source=str(html), chosen=new Map();
  // Current Jav.Guru post cards use inside-article. Scope each title and image to its own card.
  const start=[...source.matchAll(/<div\b[^>]*class\s*=\s*["'][^"']*\binside-article\b[^"']*["'][^>]*>/gi)].map(m=>m.index);
  if(start.length){
    for(let i=0;i<start.length;i++){
      const chunk=source.slice(start[i], i+1<start.length?start[i+1]:Math.min(source.length,start[i]+10000));
      const head=chunk.match(/<h2\b[^>]*>[\s\S]*?<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/h2>/i);
      if(!head) continue;
      const url=abs(head[1],ref); if(!isPost(url)) continue;
      const title=clean(head[2]); if(!title) continue;
      // Prefer the image near this post's title/thumbnail over site-wide logos and adverts.
      const pic=imageIn(chunk,ref);
      chosen.set(url,{vod_id:url,vod_name:title.slice(0,185),vod_pic:pic,vod_remarks:''});
    }
  }
  if(chosen.size) return [...chosen.values()];
  // Fallback for older designs: dedicated heading links only; do not reuse unrelated posters.
  for(const head of source.matchAll(/<h[1-3]\b[^>]*>[\s\S]*?<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/h[1-3]>/gi)){
    const url=abs(head[1],ref); if(!isPost(url))continue;
    const title=clean(head[2]); if(!title||chosen.has(url))continue;
    const around=source.slice(Math.max(0,head.index-900),Math.min(source.length,head.index+head[0].length+700));
    chosen.set(url,{vod_id:url,vod_name:title.slice(0,185),vod_pic:imageIn(around,ref),vod_remarks:''});
  }
  return [...chosen.values()];
}
function challengePage(html){
  const title=clean(first(html,[/<title[^>]*>([\s\S]*?)<\/title>/i]));
  return /just a moment|verify you are human|checking your browser|attention required/i.test(title)
    || (/\/cdn-cgi\/challenge-platform\/|id=["']challenge-form["']|cf-turnstile/i.test(html)
      && !/\bgrid1\b|\binside-article\b/i.test(html));
}
function diagnostic(title,msg,page){
  const info=str(msg).slice(0,1000);
  const list=[{vod_id:'diag:'+encodeURIComponent(info),vod_name:'诊断：'+title,vod_remarks:'点击查看详细原因（非影片）'}];
  if(/验证|403|429|challenge|captcha/i.test(title+info)){
    list.push({vod_id:'verify',vod_name:'打开站点网页手动验证',vod_remarks:'完成验证后返回刷新',action:'verify'});
  }
  return {list,page,pagecount:page,total:list.length,limit:list.length};
}
// iframe_url is a per-post, per-server base64 string used by the site player.
// Keep sources in the same order as the buttons; never use an unrelated page as a playable URL.
function decodeBase64(s){
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let raw=str(s).replace(/-/g,'+').replace(/_/g,'/').replace(/\s+/g,'').replace(/=+$/,'');
  let acc=0,bits=0,out='';
  for(const ch of raw){const val=alphabet.indexOf(ch); if(val<0)return ''; acc=(acc<<6)|val;bits+=6;
    if(bits>=8){bits-=8;out+=String.fromCharCode((acc>>bits)&255);acc&=(1<<bits)-1;}}
  return out;
}
function safeUrl(u){
  const s=str(u).replace(/\\\//g,'/').replace(/&amp;/gi,'&').trim();
  if(!/^https?:\/\/[^\s<>"']+$/i.test(s))return '';
  // Reject URLs to localhost/LAN if an untrusted site publishes them as iframe sources.
  const host=(s.match(/^https?:\/\/([^/:?#]+)/i)||[])[1]||'';
  if(/^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[?::1\]?|172\.(?:1[6-9]|2\d|3[01])\.)/i.test(host))return '';
  return s;
}
function lineNames(html) {
  // These are visual labels, not image quality presets.
  const noScript=str(html).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,' ');
  const names=[];
  for(const m of noScript.matchAll(/\bSTREAM\s*(SB|VO|LU|DD|JK|HG)\b/gi)){
    const name='STREAM'+m[1].toUpperCase(); if(!names.includes(name))names.push(name);
  }
  return names;
}
function extractLines(html){
  // The original site can escape quotes in its embedded script or HTML-encode them.
  const content=decode(str(html)).replace(/\\(["'])/g,'$1');
  const labels=lineNames(html), sources=[], seen=new Set();
  const re=/["']iframe_url["']\s*:\s*["']([^"']+)["']/gi;
  for(const m of content.matchAll(re)){
    let val=m[1].trim(), u=safeUrl(val);
    if(!u)u=safeUrl(decodeBase64(val));
    if(!u||seen.has(u))continue;
    seen.add(u);sources.push(u);
  }
  // Display site names only when count and order can be matched; otherwise neutral IDs.
  const reliableLabels=labels.length===sources.length;
  return sources.map((url,i)=>({name:reliableLabels?labels[i]:'线路'+(i+1),url}));
}
function playID(index,postUrl){return 'jgv6:'+index+':'+encodeURIComponent(postUrl);}
function parsePlayID(id){
  const m=str(id).match(/^jgv6:(\d+):(.+)$/);
  if(!m)return null;
  let post='';try{post=decodeURIComponent(m[2]);}catch(e){return null;}
  if(!isPost(post))return null;
  return {index:+m[1],post};
}
function failPlay(msg){return {parse:0,url:'',msg:'Jav.Guru：'+msg};}

export default class JavGuru extends Spider {
  homeContent(){return {class:CLASSES};}
  async homeVideoContent(){return this.categoryContent('latest','1',false,{});}
  action(action){
    if(str(action)==='verify')return {web:{url:ROOT+'/',mode:'view'}};
    return {msg:'未知操作'};
  }
  getUA(){try{const ua=this.net.getUserAgent(); if(ua)return ua;}catch(e){}return USER_AGENT;}
  async get(url){
    const r=await this.net.req(url,{cookie:true,headers:{'User-Agent':this.getUA(),'Referer':ROOT+'/'},timeout:10000,callTimeout:15000});
    const html=str(r.content), code=Number(r.code)||0;
    if(code===403||code===429)throw Error('HTTP '+code+'：网站限制访问；请先在应用内网页手动验证');
    if(code<200||code>=400)throw Error('HTTP '+code+'：网页请求失败');
    if(challengePage(html))throw Error('疑似网站人机验证页（HTTP '+code+'）');
    return html;
  }
  listUrl(tid,page){
    let base=tid==='latest'?ROOT+'/':ROOT+'/category/'+tid+'/';
    if(page>1)base+='page/'+page+'/';
    return base;
  }
  async categoryContent(tid,pg){
    const page=Math.max(1,Number(pg)||1), url=this.listUrl(tid,page);
    try {
      const html=await this.get(url), list=parseCards(html,url);
      if(list.length)return {list,page,pagecount:page+1,limit:list.length,total:0};
      if(page>1)return {list:[],page,pagecount:page,total:0,limit:0};
      const title=clean(first(html,[/<title[^>]*>([\s\S]*?)<\/title>/i]));
      return diagnostic('列表为空','网页返回成功，但没有解析到影片卡片。标题：'+title+'；长度：'+html.length+'；URL：'+url+'。可能是网页结构调整或返回了特殊页面。',page);
    }catch(e){return diagnostic('列表请求失败',str(e&&e.message||e),page);}
  }
  async searchContent(key,quick,pg){
    const page=Math.max(1,Number(pg)||1), term=encodeURIComponent(str(key).trim());
    const url=page===1?ROOT+'/?s='+term:ROOT+'/page/'+page+'/?s='+term;
    try {
      const html=await this.get(url),list=parseCards(html,url);
      if(list.length||page>1)return {list,page,pagecount:list.length?page+1:page,total:0,limit:list.length};
      return diagnostic('搜索无结果','没有解析到相关内容。搜索地址：'+url,1);
    }catch(e){return diagnostic('搜索请求失败',str(e&&e.message||e),page);}
  }
  async detailContent(ids){
    const list=[];
    for(const id of ids||[]){
      if(str(id).startsWith('diag:')){
        list.push({vod_id:id,vod_name:'诊断结果（非影片）',vod_content:decodeURIComponent(str(id).slice(5)),vod_play_from:'',vod_play_url:''});
        continue;
      }
      if(!isPost(id))continue;
      const url=str(id),html=await this.get(url);
      const name=clean(first(html,[/<h1\b[^>]*>([\s\S]*?)<\/h1>/i,
        /<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i]));
      const image=abs(first(html,[/<meta\b[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i,
        /<div\b[^>]*class=["'][^"']*large-screenshot[^"']*["'][^>]*>[\s\S]*?<img\b[^>]*src=["']([^"']+)["']/i]),url);
      const content=clean(first(html,[/<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']+)["']/i,
        /<div\b[^>]*class=["'][^"']*infoleft[^"']*["'][^>]*>([\s\S]*?)<\/div>/i]));
      const lines=extractLines(html);
      const from=lines.map(line=>line.name).join('$$$');
      const play=lines.map((line,i)=>'播放$'+playID(i,url)).join('$$$');
      list.push({vod_id:url,vod_name:name||'Jav.Guru 视频',vod_pic:image,
        vod_content:(content.slice(0,800)||'')+(lines.length?'\n已识别 '+lines.length+' 条独立播放线路。':'\n未识别到此影片的独立播放线路（iframe_url）。'),
        vod_play_from:from,vod_play_url:play});
    }
    return {list};
  }
  async playerContent(flag,id){
    const item=parsePlayID(id);
    if(!item)return failPlay('播放 ID 无效，请重新打开该影片详情。');
    let html='';
    try{html=await this.get(item.post);}
    catch(e){return failPlay('重新获取影片详情失败：'+str(e&&e.message||e));}
    const lines=extractLines(html);
    if(!lines.length)return failPlay('本片没有检测到线路，请检查网页源码中 iframe_url 字段。');
    const selected=lines[item.index];
    if(!selected)return failPlay('本片线路序号已变化，请退出详情后重新进入。');
    // Never pass the post page back to generic sniffing (the previous same-video bug).
    // Media URLs are direct-playable; server-specific embedded player is sniffed separately.
    if(/\.(?:m3u8|mp4|mpd)(?:\?|$)/i.test(selected.url)){
      return {parse:0,url:selected.url,header:{'User-Agent':this.getUA(),'Referer':item.post}};
    }
    return {parse:1,url:selected.url,header:{'User-Agent':this.getUA(),'Referer':item.post}};
  }
}
