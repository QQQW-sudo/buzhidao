// FongMi CatVod QuickJS - Jav.Guru 独立测试站点 (2026-11)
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
function parseCards(html,ref){
  const source=str(html); const chosen=new Map();
  // 站点曾使用 .grid1 列表，优先按这一类卡片抓取，避免误收侧边栏推荐。
  const grids=[...source.matchAll(/<div\b[^>]*class\s*=\s*["'][^"']*\bgrid1\b[^"']*["'][^>]*>/gi)].map(m=>m.index);
  const posts=[...source.matchAll(/<article\b[^>]*>/gi)].map(m=>m.index);
  const boundaries=grids.length?grids:posts;
  function collect(chunk){
    const anchors=[...chunk.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>/gi)];
    for(const a of anchors){
      const url=abs(a[1],ref);
      if(!isPost(url))continue;
      const info=videoInfo(chunk,url,ref);
      if(info.vod_name && info.vod_name.length>2){
        const old=chosen.get(url);
        if(!old||(!old.vod_pic&&info.vod_pic)) chosen.set(url,info);
      }
    }
  }
  if(boundaries.length){
    for(let i=0;i<boundaries.length;i++){
      const end=i+1<boundaries.length?boundaries[i+1]:Math.min(source.length,boundaries[i]+18000);
      collect(source.slice(boundaries[i],end));
    }
  }
  if(!chosen.size){
    // 备用：只保留 /数字ID/slug/ 详情链接，并要求附近有标题或图片。
    const anchors=[...source.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)];
    for(const a of anchors){
      const url=abs(a[1],ref);
      if(!isPost(url))continue;
      const around=source.slice(Math.max(0,a.index-600),Math.min(source.length,a.index+a[0].length+700));
      if(!/<img\b|<h[1-4]\b/i.test(a[0]+around))continue;
      const info=videoInfo(a[0]+around,url,ref);
      if(!chosen.has(url))chosen.set(url,info);
    }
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
function mediaUrls(html,ref){
  const content=str(html).replace(/\\\//g,'/'); const out=[]; const seen=new Set();
  function add(url){url=abs(url,ref).replace(/&amp;/g,'&'); if(!/^https?:\/\//.test(url)||seen.has(url))return; seen.add(url);out.push(url);}
  const re=/(?:https?:\/\/|\/\/)[^\s'"<>\\]+?\.(?:m3u8|mp4|mpd)(?:\?[^\s'"<>\\]*)?/gi;
  for(const match of content.matchAll(re))add(match[0]);
  for(const tag of content.match(/<(?:source|video)\b[^>]*>/gi)||[]){
    const url=attribute(tag,'src')||attribute(tag,'data-src');
    if(/\.(?:m3u8|mp4|mpd)(?:\?|$)/i.test(url))add(url);
  }
  return out;
}
function qualityRank(s){
  const m=str(s).match(/(?:^|[\\/._-])(2160|1440|1080|720|540|480|360|240)p?(?:[\\/._-]|$)/i);
  return m?+m[1]:0;
}
function parseMaster(text, url){
  const lines=str(text).split(/\r?\n/), variants=[];
  for(let i=0;i<lines.length;i++){
    if(!/^#EXT-X-STREAM-INF:/i.test(lines[i].trim()))continue;
    const meta=lines[i], res=meta.match(/RESOLUTION\s*=\s*(\d+)x(\d+)/i);
    const br=meta.match(/(?:AVERAGE-)?BANDWIDTH\s*=\s*(\d+)/i);
    let next='';
    for(let j=i+1;j<lines.length;j++){
      const line=lines[j].trim(); if(!line)continue; if(line.startsWith('#'))break; next=line;break;
    }
    if(!next)continue;
    const v=abs(next,url), h=res?+res[2]:qualityRank(v), b=br?+br[1]:0;
    if(v)variants.push({n:h?h+'P':b?Math.round(b/1000)+' kbps':'自动',v,h,b});
  }
  const set=new Set();
  return variants.sort((a,b)=>b.h-a.h||b.b-a.b).filter(x=>{if(set.has(x.v))return false;set.add(x.v);return true;})
    .map(x=>({n:x.n,v:x.v}));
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
      const url=str(id), html=await this.get(url);
      const name=clean(first(html,[/<h1\b[^>]*>([\s\S]*?)<\/h1>/i,
        /<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i]));
      const image=abs(first(html,[/<meta\b[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i,
        /<div\b[^>]*class=["'][^"']*large-screenimg[^"']*["'][^>]*>[\s\S]*?<img\b[^>]*src=["']([^"']+)["']/i]),url);
      const content=clean(first(html,[/<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']+)["']/i,
        /<div\b[^>]*class=["'][^"']*inside-article[^"']*["'][^>]*>([\s\S]*?)<\/div>/i]));
      // 以原站播放页面作为稳定ID；真正视频 URL 由 playerContent 再提取。
      list.push({vod_id:url,vod_name:name||'Jav.Guru 视频',vod_pic:image,vod_content:content.slice(0,800),
        vod_play_from:'网页线路',vod_play_url:'播放$'+url});
    }
    return {list};
  }
  async playerContent(flag,id){
    const page=abs(id,ROOT+'/');
    if(!isPost(page))return {parse:1,url:ROOT+'/'};
    let html='';
    try{html=await this.get(page);}catch(e){return {parse:1,url:page};}
    const streams=mediaUrls(html,page);
    // 如果 HTML 里有 HLS 主播放列表，优先解析真实最高画质 + 手动可选画质。
    for(const s of streams.filter(x=>/\.m3u8(?:\?|$)/i.test(x))){
      try{
        const r=await this.net.req(s,{cookie:true,headers:{'User-Agent':this.getUA(),'Referer':page},timeout:10000,callTimeout:15000});
        const qs=r.code>=200&&r.code<300?parseMaster(r.content,s):[];
        if(qs.length)return {parse:0,url:{values:qs,position:0},header:{'User-Agent':this.getUA(),'Referer':page}};
      }catch(e){}
    }
    if(streams.length){
      const qs=[...new Set(streams)].map(v=>({n:qualityRank(v)?qualityRank(v)+'P':'线路',v}));
      qs.sort((a,b)=>qualityRank(b.v)-qualityRank(a.v));
      return {parse:0,url:qs.length===1?qs[0].v:{values:qs.map((x,i)=>({n:x.n==='线路'?'线路'+(i+1):x.n,v:x.v})),position:0},
        header:{'User-Agent':this.getUA(),'Referer':page}};
    }
    // JAV.GURU 的多个 STREAM 按钮可能在网页互动之后才加载真实媒体。
    // 不猜造资源地址，交给 FongMi 内置网页嗅探；可能需要手动在网页中点击播放。
    return {parse:1,url:page};
  }
}
