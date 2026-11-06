// FongMi CatVod QuickJS - Jav.Guru 独立线路 + JavClan 搜索规则补丁 V9.2 (2026-11)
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
  const value=str(url);
  if(/^https?:\/\/(?:www\.)?jav\.guru\/\d{4,}\/[^/?#]+\/?(?:\?.*)?$/i.test(value))return true;
  // Also accept slug-only permalinks like /snos-461-long-title/ if present.
  const m=value.match(/^https?:\/\/(?:www\.)?jav\.guru\/([^/?#]+)\/?(?:\?.*)?$/i);
  return !!(m&&m[1].length>14&&/[a-z]{2,}-?\d{2,}/i.test(m[1]));
}
function imageIn(s, ref) {
  // WordPress/GeneratePress cards may use <img src="data:..." data-src="real.jpg">
  // or wrap the image in <picture><source srcset="...">. Prefer real images.
  const tags=[...str(s).matchAll(/<(?:img|source)\b[^>]*>/gi)].map(m=>m[0]);
  const candidates=[];
  for(const tag of tags){
    for(const k of ['data-src','data-lazy-src','data-original','data-cfsrc','data-image','data-thumb','src','data-srcset','srcset']){
      let val=attribute(tag,k); if(!val)continue;
      if(/srcset/i.test(k)){
        const entries=val.split(',').map(x=>x.trim().split(/\s+/)[0]).filter(Boolean);
        val=entries[entries.length-1]||'';
      }
      const u=abs(val,ref);
      if(!u || !/^https?:\/\//i.test(u))continue;
      if(/(?:placeholder|blank\.|pixel\.|loading\.|spinner|1x1|avatar|logo|icon|gravatar|base64)/i.test(u))continue;
      candidates.push(u);
    }
  }
  if(candidates.length)return candidates[0];
  const bg=str(s).match(/(?:background(?:-image)?\s*:\s*url\(|data-bg\s*=\s*["'])([^"')]+)["')]/i);
  return bg?abs(bg[1],ref):'';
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
  function addCard(part, url, title){
    if(!isPost(url)||!title)return;
    const pic=imageIn(part,ref);
    const old=chosen.get(url);
    const item={vod_id:url,vod_name:title.slice(0,185),vod_pic:pic,vod_remarks:''};
    if(!old || (!old.vod_pic && pic))chosen.set(url,item);
  }
  // Extract complete post articles; earlier version began at .inside-article and
  // could exclude <div class="post-image"> which is often outside that div.
  const opens=[...source.matchAll(/<article\b[^>]*>/gi)];
  if(opens.length){
    for(let i=0;i<opens.length;i++){
      const start=opens[i].index;
      const stop=i+1<opens.length?opens[i+1].index:source.length;
      const closing=source.indexOf('</article>',start);
      const end=closing>=start&&closing<stop?closing+10:stop;
      const part=source.slice(start,end);
      const heads=[...part.matchAll(/<h[1-4]\b[^>]*>[\s\S]*?<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/h[1-4]>/gi)];
      for(const h of heads){const url=abs(h[1],ref);addCard(part,url,clean(h[2]));}
    }
  }
  if(chosen.size)return [...chosen.values()];
  // Theme fallback: per-heading region, with a wider slice BEFORE the title.
  const heads=[...source.matchAll(/<h[1-4]\b[^>]*>[\s\S]*?<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/h[1-4]>/gi)];
  for(let i=0;i<heads.length;i++){
    const h=heads[i], url=abs(h[1],ref);
    if(!isPost(url))continue;
    const prev=i>0?heads[i-1].index:0, next=i+1<heads.length?heads[i+1].index:source.length;
    const part=source.slice(Math.max(prev,h.index-4000),Math.min(next,h.index+5000));
    addCard(part,url,clean(h[2]));
  }
  return [...chosen.values()];
}
// Search pages sometimes use .grid1 link cards instead of <article><h2><a>.
// This parser is a fallback for SEARCH ONLY; normal category and playback logic stays intact.
function parseSearchGrid(html, ref, query){
  const source=str(html), results=new Map();
  const norm=s=>str(s).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g,'');
  const target=norm(query);
  const grids=[...source.matchAll(/<(?:div|section|article)\b[^>]*\bclass\s*=\s*(?:"[^"]*\bgrid1\b[^"]*"|'[^']*\bgrid1\b[^']*')[^>]*>/gi)];
  function collect(fragment){
    const links=[...fragment.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>/gi)];
    for(const a of links){
      const url=abs(a[1]||a[2],ref);
      if(!isPost(url))continue;
      const open=(a[0].match(/^<a\b[^>]*>/i)||[''])[0];
      const image=(a[0].match(/<img\b[^>]*>/i)||[''])[0];
      const title=attribute(open,'title')||attribute(image,'alt')||clean(a[3])||clean(first(fragment,[/<(?:h2|h3|h4)\b[^>]*>([\s\S]*?)<\/(?:h2|h3|h4)>/i]))||decodeURIComponent(url.split('/').filter(Boolean).pop()||'');
      // Avoid sidebars, unrelated links and site navigation on search results.
      if(target && !norm(title+' '+url).includes(target))continue;
      const pic=imageIn(a[0],ref)||imageIn(fragment,ref);
      const current=results.get(url);
      if(!current||(!current.vod_pic&&pic))results.set(url,{vod_id:url,vod_name:title.slice(0,185),vod_pic:pic,vod_remarks:''});
    }
  }
  if(grids.length){
    for(let i=0;i<grids.length;i++){
      const start=grids[i].index;
      const end=i+1<grids.length?grids[i+1].index:Math.min(source.length,start+12000);
      collect(source.slice(start,end));
    }
  }
  // A few theme versions have bare post links without .grid1 wrappers.
  if(!results.size) collect(source);
  return [...results.values()];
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
function playID(index,postUrl){return 'jgv9:'+index+':'+encodeURIComponent(postUrl);}
function parsePlayID(id){
  const m=str(id).match(/^jgv9:(\d+):(.+)$/);
  if(!m)return null;
  let post='';try{post=decodeURIComponent(m[2]);}catch(e){return null;}
  if(!isPost(post))return null;
  return {index:+m[1],post};
}
function failPlay(msg){return {parse:0,url:'',msg:'Jav.Guru：'+msg};}

function directMedia(html, ref){
  const raw=str(html).replace(/\\\//g,'/').replace(/&amp;/g,'&');
  if(/^\s*#EXTM3U/i.test(raw))return ref;
  const sources=[];
  // Prefer a media tag or structured player field rather than arbitrary ad URLs.
  for(const m of raw.matchAll(/<(?:source|video)\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi))sources.push(m[1]);
  for(const m of raw.matchAll(/["'](?:file|url|src|source)["']\s*:\s*["']([^"']+)["']/gi))sources.push(m[1]);
  for(const m of raw.matchAll(/https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4|mpd)(?:\?[^\s"'<>\\]*)?/gi))sources.push(m[0]);
  for(const v of sources){
    const u=abs(v,ref);
    if(safeUrl(u)&&/\.(?:m3u8|mp4|mpd)(?:\?|$)/i.test(u) && !/(?:sample|trailer|advert|ads\/|preview)/i.test(u))return u;
  }
  return '';
}

// Diagnose third-party hosted HLS: the URL is generated at playback time; never hard-code a signed m3u8.
function mediaReferer(media, embed) {
  // Both referrers are used by hosters; public extractor currently recommends jav.guru for javclan.
  return /(?:javclan|javlesbians|streamhg)\./i.test(media) ? ROOT+'/' : embed;
}
function imgMeta(html, base) {
  const tags=[...str(html).matchAll(/<meta\b[^>]*>/gi)].map(m=>m[0]);
  for(const tag of tags) {
    const prop=attribute(tag,'property')||attribute(tag,'name');
    if(!/^(og:image|twitter:image|twitter:image:src)$/i.test(prop))continue;
    const u=abs(attribute(tag,'content'),base);
    if(u && /^https?:\/\//i.test(u))return u;
  }
  return imageIn(html,base);
}
function jsUnescape(s){
  return str(s).replace(/\\x([a-f\d]{2})/ig,(_,x)=>String.fromCharCode(parseInt(x,16)))
    .replace(/\\u([a-f\d]{4})/ig,(_,x)=>String.fromCharCode(parseInt(x,16)))
    .replace(/\\\//g,'/');
}
function baseWord(n,radix){
  const chars='0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  if(n===0)return '0';let out='';
  while(n>0){out=chars[n%radix]+out;n=Math.floor(n/radix);}return out;
}
function parseJsLiteral(src, start){
  // Read a complete quoted JS literal including escaped quotes; no eval on page scripts.
  const quote=src[start];
  if(quote!=="'" && quote!=='"')return null;
  let i=start+1,out='';
  while(i<src.length){
    const c=src[i++];
    if(c===quote)return {value:out,end:i};
    if(c!=='\\'){out+=c;continue;}
    if(i>=src.length)return null;
    const d=src[i++];
    switch(d){
      case 'n':out+='\n';break;
      case 'r':out+='\r';break;
      case 't':out+='\t';break;
      case 'b':out+='\b';break;
      case 'f':out+='\f';break;
      case 'v':out+='\v';break;
      case '0':out+='\0';break;
      case '\n':break;
      case '\r':if(src[i]==='\n')i++;break;
      case 'x': {
        const v=src.slice(i,i+2);
        if(/^[\da-f]{2}$/i.test(v)){out+=String.fromCharCode(parseInt(v,16));i+=2;}
        else out+='x';
        break;
      }
      case 'u':{
        const v=src.slice(i,i+4);
        if(/^[\da-f]{4}$/i.test(v)){out+=String.fromCharCode(parseInt(v,16));i+=4;}
        else out+='u';
        break;
      }
      default:out+=d;
    }
  }
  return null;
}
function unpackPacker(html){
  // Decode Dean Edwards P.A.C.K.E.R. lexical literals without evaluating website code.
  // V8's regex stopped at a quote escaped INSIDE the packed payload; this reader does not.
  const text=str(html), out=[];
  const re=/eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[\w$]+\s*\)/g;
  let m;
  while((m=re.exec(text))!==null && out.length<3){
    const region=text.slice(m.index,Math.min(text.length,m.index+500000));
    const tail=/return\s+p\s*\}\s*\(\s*/.exec(region);
    if(!tail)continue;
    let cursor=m.index+tail.index+tail[0].length;
    const payload=parseJsLiteral(text,cursor);
    if(!payload || payload.value.length>300000)continue;
    cursor=payload.end;
    const args=/^\s*,\s*(\d{1,2})\s*,\s*(\d{1,4})\s*,\s*/.exec(text.slice(cursor,cursor+80));
    if(!args)continue;
    const radix=Number(args[1]), count=Number(args[2]);
    if(radix<2||radix>62||count>1500)continue;
    cursor+=args[0].length;
    const dictLiteral=parseJsLiteral(text,cursor);
    if(!dictLiteral||!/^\s*\.split\s*\(\s*['"]\|['"]\s*\)/.test(text.slice(dictLiteral.end,dictLiteral.end+40)))continue;
    const dict=dictLiteral.value.split('|');
    // One-pass substitution does not mutate newly inserted words.
    const decoded=payload.value.replace(/\b[0-9a-zA-Z]+\b/g,token=>{
      const index=parseInt(token,radix);
      return Number.isInteger(index)&&index>=0&&index<count&&baseWord(index,radix)===token&&dict[index] ? dict[index] : token;
    });
    out.push(decoded);
    re.lastIndex=dictLiteral.end;
  }
  return out.join('\n');
}
function packedHls(unpacked,base){
  // Player in the supplied JavClan response defines hls4/hls3/hls2;
  // jwplayer.setup(sources:[{file: o.hls4||o.hls3||o.hls2}]).
  const s=str(unpacked), found=[];
  for(const key of ['hls4','hls3','hls2']){
    const m=s.match(new RegExp('[\\"\\\']?'+key+'[\\"\\\']?\\s*:\\s*([\\"\\\'])(.*?)\\1','i'));
    if(m){const url=abs(jsUnescape(m[2]),base);if(safeUrl(url)&&/\.(?:m3u8|mp4|mpd)(?:\?|$)/i.test(url))found.push({name:key,url});}
  }
  // The page also has a 'sources' array in some variants.
  for(const m of s.matchAll(/\bfile\s*:\s*['"]([^'"\n]+)['"]/gi)){
    const url=abs(jsUnescape(m[1]),base);
    if(safeUrl(url)&&/\.(?:m3u8|mp4|mpd)(?:\?|$)/i.test(url)&&!found.some(x=>x.url===url))found.push({name:'file',url});
  }
  return found;
}
function embedTargets(html, base){
  const raw=jsUnescape(html), out=[];
  const tags=[...raw.matchAll(/<iframe\b[^>]*>/gi)].map(m=>m[0]);
  for(const t of tags)out.push(attribute(t,'src'),attribute(t,'data-src'));
  for(const m of raw.matchAll(/(?:window\.)?location(?:\.href)?\s*=\s*['"]([^'"]+)['"]/gi))out.push(m[1]);
  const meta=raw.match(/<meta\b[^>]*http-equiv\s*=\s*['"]refresh['"][^>]*content\s*=\s*['"][^'"]*url=([^'";]+)[^'"]*['"]/i);
  if(meta)out.push(meta[1]);
  return [...new Set(out.map(u=>abs(u,base)).filter(u=>safeUrl(u)&&/javclan|javlesbians|streamhg|streamhihi|lulustream|streamwish|streamsb|streamvo|streamjk|streamdd|vidhide|voe/i.test(u)))];
}
async function enhancePosters(spider, list){
  // Site often lazy-loads thumbnails. Ask each post for og:image only when needed;
  // bound to 9 items to avoid excessive traffic or long page loading.
  const missing=list.filter(x=>!x.vod_pic).slice(0,9);
  let cursor=0;
  async function worker(){while(cursor<missing.length){
    const item=missing[cursor++];
    try{
      const body=await spider.get(item.vod_id);
      const pic=imgMeta(body,item.vod_id);
      if(pic)item.vod_pic=pic;
    }catch(e){}
  }}
  await Promise.all([worker(),worker(),worker()]);
  return list;
}
export default class JavGuru extends Spider {
  homeContent(){return {class:CLASSES};}
  async homeVideoContent(){return this.categoryContent('latest','1',false,{});}
  action(action){
    if(str(action)==='verify')return {web:{url:ROOT+'/',mode:'view'}};
    return {msg:'未知操作'};
  }
  getUA(){try{const ua=this.net.getUserAgent(); if(ua)return ua;}catch(e){}return USER_AGENT;}
  async get(url){
    // Diagnostic network request: preserve FongMi net.req error details.
    // Retry once without WebView cookie only for transport failures (HTTP code 0).
    // Never retry an HTTP challenge / block response as if it were a transport error.
    const ua=this.getUA();
    const host=(String(url).match(/^https?:\/\/([^\/?#]+)/i)||[])[1]||'unknown';
    const attempts=[
      {cookie:true, headers:{'User-Agent':ua,'Referer':ROOT+'/'}, timeout:10000, callTimeout:15000},
      {cookie:false, headers:{'User-Agent':ua}, timeout:10000, callTimeout:15000}
    ];
    const problems=[];
    const brief=(x)=>str(x).replace(/https?:\/\/[^\s"']+/gi,'[URL]').slice(0,180);
    for(let i=0;i<attempts.length;i++){
      let r;
      try { r=await this.net.req(url,attempts[i]); }
      catch(e){ problems.push('方式'+(i+1)+'抛错：'+brief(e && (e.message||e))); continue; }
      const code=Number(r&&r.code)||0, body=str(r&&r.content);
      const err=brief(r&&r.error||'未提供错误详情');
      if(code>=200&&code<400){
        if(challengePage(body)) throw Error('疑似网站人机验证页（HTTP '+code+'）；请在影视应用内手动验证');
        return body;
      }
      if(code===403||code===429) throw Error('HTTP '+code+'：网站拒绝请求；内置网页验证可能不会共享到脚本');
      if(code!==0) throw Error('HTTP '+code+'：网页请求失败 '+err);
      problems.push('方式'+(i+1)+' HTTP 0：'+err);
    }
    throw Error('连接 '+host+' 失败：'+problems.join('；'));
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
      if(list.length){await enhancePosters(this,list);return {list,page,pagecount:page+1,limit:list.length,total:0};}
      if(page>1)return {list:[],page,pagecount:page,total:0,limit:0};
      const title=clean(first(html,[/<title[^>]*>([\s\S]*?)<\/title>/i]));
      return diagnostic('列表为空','网页返回成功，但没有解析到影片卡片。标题：'+title+'；长度：'+html.length+'；URL：'+url+'。可能是网页结构调整或返回了特殊页面。',page);
    }catch(e){return diagnostic('列表请求失败',str(e&&e.message||e),page);}
  }
  async searchContent(key,quick,pg){
    const page=Math.max(1,Number(pg)||1), term=encodeURIComponent(str(key).trim());
    const url=page===1?ROOT+'/?s='+term:ROOT+'/page/'+page+'/?s='+term;
    try {
      const html=await this.get(url);
      let list=parseCards(html,url);
      // Search-specific fallback: .grid1 a is used in Jav.Guru search themes.
      if(!list.length)list=parseSearchGrid(html,url,key);
      if(list.length||page>1){if(list.length)await enhancePosters(this,list);return {list,page,pagecount:list.length?page+1:page,total:0,limit:list.length};}
      const title=clean(first(html,[/<title[^>]*>([\s\S]*?)<\/title>/i]));
      return diagnostic('搜索解析为空','没有识别到影片卡片。网页标题：'+title+'；HTML长度：'+html.length+'；grid1节点数：'+(html.match(/\bgrid1\b/gi)||[]).length+'；页面链接数：'+(html.match(/<a\b/gi)||[]).length+'；搜索地址：'+url,1);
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
      const image=imgMeta(html,url);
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
    if(!item)return failPlay('播放 ID 无效，请退出重进详情。');
    let html='';
    try{html=await this.get(item.post);}catch(e){return failPlay('读取影片页失败：'+str(e&&e.message||e));}
    const selected=extractLines(html)[item.index];
    if(!selected)return failPlay('线路已发生变化，请重新打开详情。');
    const ua=this.getUA();
    const initial=selected.url;
    if(/\.(?:m3u8|mp4|mpd)(?:\?|$)/i.test(initial))
      return {parse:0,url:initial,header:{'User-Agent':ua,'Referer':mediaReferer(initial,item.post)}};
    const queue=[initial],visited=new Set();
    let failReasons=[];
    while(queue.length && visited.size<5){
      const embed=queue.shift();
      if(!safeUrl(embed)||visited.has(embed))continue;
      visited.add(embed);
      try{
        const r=await this.net.req(embed,{cookie:true,headers:{'User-Agent':ua,'Referer':ROOT+'/'},timeout:9000,callTimeout:13000});
        if(r.code<200||r.code>=400){failReasons.push('HTTP '+r.code);continue;}
        const raw=str(r.content),unpacked=unpackPacker(raw),body=raw+'\n'+unpacked;
        const variants=packedHls(unpacked,embed);
        const media=(variants[0]&&variants[0].url)||directMedia(jsUnescape(body),embed);
        if(media)return {parse:0,url:media,header:{'User-Agent':ua,'Referer':embed}};
        for(const url of embedTargets(body,embed))if(!visited.has(url) && !queue.includes(url))queue.push(url);
      }catch(e){failReasons.push(str(e&&e.message||e).slice(0,110));}
    }
    // Ask FongMi to WebView-sniff the *actual selected hoster*, using the
    // v8 config rules containing javclan and other hoster domains.
    // This is an experimental fallback; no static link or unrelated movie is substituted.
    return {parse:1,url:initial,header:{'User-Agent':ua,'Referer':ROOT+'/'},
      msg:'Packer 脚本或动态媒体地址未能解析，改用页面嗅探测试。'+(failReasons.length?' '+failReasons.join('; ').slice(0,200):'')};
  }
}
