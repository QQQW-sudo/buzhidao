// FongMi/CatVod QuickJS 验证页误判排查适配器 v4
// 适配范围: 公共网页列表、搜索、详情；HLS 主播放列表多码率识别。
// 注意: 不绕过人机验证。须由使用者在应用内 WebView 手动完成验证。
import { Spider } from 'catvod';

const ROOT = 'https://missav.ai';
const UA = 'Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const CATEGORIES = [
  {type_id: 'release', type_name: '新发布'},
  {type_id: 'new', type_name: '最近更新'},
  {type_id: 'uncensored-leak', type_name: '无码泄漏'},
  {type_id: 'search/mature', type_name: '熟女'},
  {type_id: 'search/big%20tits', type_name: '巨乳'}
];

function decode(s) {
  return String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&#39;|&#039;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_,n)=>String.fromCharCode(parseInt(n,16)))
    .replace(/&#(\d+);/g, (_,n)=>String.fromCharCode(parseInt(n,10)));
}
function cleanText(s) {
  return decode(String(s||'').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,' ')
    .replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}
function absolute(url, ref=ROOT) {
  let s=decode(url).replace(/\\\//g,'/').trim();
  if(!s) return '';
  if(/^https?:\/\//i.test(s)) return s;
  if(s.startsWith('//')) return 'https:'+s;
  const origin = (ref.match(/^https?:\/\/[^/]+/i)||[ROOT])[0];
  if(s.startsWith('/')) return origin+s;
  const p=ref.split('?')[0].replace(/\/[^/]*$/, '/');
  return p+s;
}
function attr(tag, name) {
  const m=tag.match(new RegExp('\\b'+name+'\\s*=\\s*["\\\']([^"\\\']*)["\\\']','i'));
  return m?decode(m[1]):'';
}
function firstMatch(text, patterns) {
  for (const p of patterns) { const m=text.match(p); if (m && m[1]) return m[1]; }
  return '';
}
// 分类与详情链接有时包含站点动态前缀（例如 /dm635/en/）。
// 旧版只接受根目录 /en/，会把已成功获取的视频全部丢弃。
function isVideoDetail(href) {
  const m=String(href||'').match(/^https?:\/\/(?:www\.)?missav\.ai\/(?:dm\d+\/)?(?:en|ja)\/([^?#]+)/i);
  if(!m)return false;
  const tail=m[1].replace(/\/$/,'');
  if(!tail || tail.includes('/'))return false;
  return !/^(?:release|new|random|tags|search|actresses?|makers?|studios?|genres?|uncensored-leak|login|signin|privacy|terms|contact|faq)$/i.test(tail);
}
function cardFromBlock(block, url, pageUrl, seen) {
  const tag=(block.match(/<a\b[^>]*\bhref\s*=\s*["'][^"']+["'][^>]*>/i)||[])[0]||'';
  const href=attr(tag,'href');
  const link=absolute(href,pageUrl);
  if(!isVideoDetail(link)||seen.has(link))return null;
  const img=(block.match(/<img\b[^>]*>/i)||[])[0]||'';
  const image=absolute(attr(img,'data-src')||attr(img,'data-original')||attr(img,'data-lazy-src')||attr(img,'src'),pageUrl);
  const heading=firstMatch(block,[/<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]>/i,
    /<span\b[^>]*class\s*=\s*["'][^"']*(?:title|name)[^"']*["'][^>]*>([\s\S]*?)<\/span>/i]);
  const anchorText=cleanText((block.match(/<a\b[^>]*>[\s\S]*?<\/a>/i)||[])[0]||'');
  const title=cleanText(attr(tag,'title')||attr(img,'alt')||heading||anchorText||decodeURIComponent((link.split('?')[0].split('/').pop()||'')));
  if(!title||/^(?:not found|404|access denied)$/i.test(title))return null;
  const duration=firstMatch(block,[/\b(?:duration|time)\b[^>]*>([\s\S]*?)<\//i]);
  seen.add(link);
  return {vod_id:link,vod_name:title.slice(0,180),vod_pic:image,vod_remarks:cleanText(duration).slice(0,40)};
}
function parseCards(html, pageUrl) {
  const out=[], seen=new Set();
  const source=String(html||'');
  // 1. 优先按 thumbnail 卡片切块；2. 扫描直接链接作为兼容回退。
  const starts=[...source.matchAll(/<div\b[^>]*\bclass\s*=\s*["'][^"']*\bthumbnail\b[^"']*["'][^>]*>/gi)].map(m=>m.index);
  if(starts.length){
    for(let i=0;i<starts.length;i++){
      const block=source.slice(starts[i], i+1<starts.length?starts[i+1]:Math.min(source.length,starts[i]+12000));
      const anchors=[...block.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>/gi)];
      for(const a of anchors){
        const href=absolute(a[1],pageUrl);
        if(!isVideoDetail(href)||seen.has(href))continue;
        // 确保所选链接在卡片开头，避免图片链接与标题链接不同的页面结构。
        const candidate='<a href="'+a[1]+'">'+block;
        const item=cardFromBlock(candidate,href,pageUrl,seen);
        if(item)out.push(item);
        break;
      }
    }
  }
  // 直接扫描视频详情锚点，兼容卡片从 div 改为 a/article 的页面结构。
  for(const a of source.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>[\s\S]*?<\/a>/gi)) {
    const link=absolute(a[1],pageUrl);
    if(!isVideoDetail(link)||seen.has(link))continue;
    const context=source.slice(Math.max(0,a.index-200),Math.min(source.length,a.index+a[0].length+700));
    const imgInside=/<img\b/i.test(a[0]);
    const tag=(a[0].match(/^<a\b[^>]*>/i)||[])[0]||'';
    // 避免把侧栏菜单、文本链接误当成影片卡片：必须有封面或名称。
    if(!imgInside && !/<img\b/i.test(context) && !attr(tag,'title'))continue;
    const item=cardFromBlock(a[0]+context,link,pageUrl,seen);
    if(item)out.push(item);
  }
  return out;
}
function diagnosticCard(subject, detail){
  const msg=String(detail||'').slice(0,900);
  return {vod_id:'diagnostic:'+encodeURIComponent(msg),
    vod_name:'诊断：'+subject,
    vod_remarks:'这不是视频，请点开查看原因',
    vod_content:msg};
}
function diagnosticPage(subject, detail, page){
  const list=[diagnosticCard(subject,detail)];
  // 当响应被识别为验证页，提供 FongMi 原生 action 卡片。
  // 点击后在影视 App 的 WebView 内由用户手动完成验证，不自动绕过验证。
  if (/人机验证|captcha|challenge|403|429/i.test(subject+' '+detail)) {
    list.push({
      vod_id:'verify-in-app',
      vod_name:'打开影视内置网页 · 手动验证',
      vod_remarks:'点击打开验证页，验证完成后返回刷新',
      vod_content:'请在影视 App 弹出的网页里手动完成人机验证；外部浏览器的验证结果不一定共享。',
      action:'verify'
    });
  }
  return {list,page:page,pagecount:page,limit:list.length,total:list.length};
}
function extractMaster(html) {
  const src=String(html||'').replace(/\\\//g,'/').replace(/&amp;/g,'&');
  const direct=firstMatch(src,[/(https?:\/\/[^\s"'<>]+\/playlist\.m3u8(?:\?[^\s"'<>]*)?)/i,
    /["']([^"']+\/playlist\.m3u8(?:\?[^"']*)?)["']/i]);
  if(direct) return absolute(direct,ROOT);
  // 站点旧版脚本可能在 seek 文本前引用 Surrit 的视频 UUID；仅作为兼容回退。
  const seek=src.indexOf('seek');
  if(seek>=0) {
    const nearby=src.slice(Math.max(0,seek-250),seek+80);
    const ids=[...nearby.matchAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/ig)];
    if(ids.length) return 'https://surrit.com/'+ids[ids.length-1][0]+'/playlist.m3u8';
  }
  return '';
}
function extractMedia(html, ref) {
  const src=String(html||'').replace(/\\\//g,'/').replace(/&amp;/g,'&');
  const found=[],seen=new Set();
  const re=/(?:https?:\/\/|\/\/)[^\s"'<>\\]+?\.(?:m3u8|mp4|mpd)(?:\?[^\s"'<>\\]*)?/gi;
  let m;
  while((m=re.exec(src))!==null) {
    const url=absolute(m[0],ref);
    if(!seen.has(url)){found.push(url);seen.add(url);}
  }
  // HTML5 video 标签可能是相对地址。
  for(const tag of src.match(/<(?:source|video)\b[^>]*>/gi)||[]) {
    const url=absolute(attr(tag,'src')||attr(tag,'data-src'),ref);
    if(/\.(?:m3u8|mp4|mpd)(?:\?|$)/i.test(url)&&!seen.has(url)){seen.add(url);found.push(url);}
  }
  return found;
}
function qualityRank(url) {
  const m=url.match(/(?:^|[\/._-])(?:\d{2,4}x)?(2160|1440|1080|720|540|480|360|240)(?:p|\/|[._-]|$)/i);
  if(m)return Number(m[1]);
  const res=url.match(/(\d{3,4})x(\d{3,4})/);
  return res ? Math.min(Number(res[1]),Number(res[2])) : 0;
}
function parseHls(master, content) {
  const lines=String(content||'').split(/\r?\n/);
  const qualities=[];
  for(let i=0;i<lines.length;i++) {
    if(!/^#EXT-X-STREAM-INF:/i.test(lines[i].trim())) continue;
    const meta=lines[i];
    let next='';
    for(let j=i+1;j<lines.length;j++) {let s=lines[j].trim(); if(!s)continue; if(s.startsWith('#'))break; next=s;break;}
    if(!next) continue;
    const url=absolute(next,master);
    const res=meta.match(/RESOLUTION\s*=\s*(\d+)x(\d+)/i);
    const bandwidth=meta.match(/(?:AVERAGE-)?BANDWIDTH\s*=\s*(\d+)/i);
    const width=res?+res[1]:0, height=res?+res[2]:qualityRank(url),bitrate=bandwidth?+bandwidth[1]:0;
    qualities.push({n:height?`${height}P`:(bitrate?`${Math.round(bitrate/1000)} kbps`:'线路'),v:url,height,width,bitrate});
  }
  const uniq=[],seen=new Set();
  for(const q of qualities)if(!seen.has(q.v)){uniq.push(q);seen.add(q.v);}
  uniq.sort((a,b)=>b.height-a.height||b.width-a.width||b.bitrate-a.bitrate);
  // 同高不同码率提供辨识；优先保留最高分辨率在最前面。
  const count={};
  for(const q of uniq){count[q.n]=(count[q.n]||0)+1;}
  for(const q of uniq){if(count[q.n]>1 && q.bitrate)q.n+=` · ${Math.round(q.bitrate/1000)} kbps`;}
  return uniq.map(({n,v})=>({n,v}));
}
function formatQuality(urls) {
  const uniq=[...new Set(urls)].map(url=>({url,rank:qualityRank(url)}));
  uniq.sort((a,b)=>b.rank-a.rank);
  return uniq.map(({url,rank},i)=>({n:rank?`${rank}P`:`线路${i+1}`,v:url}));
}

export default class MissAV extends Spider {
  homeContent() {return {class:CATEGORIES};}
  async homeVideoContent() {
    return this.categoryContent('release',1,false,{});
  }
  action(action) {
    if(String(action)==='verify') {
      return {web:{url:ROOT+'/en/release?page=1',mode:'view'}};
    }
    return {msg:'未知操作'};
  }
  getUA() {
    try { const s=this.net.getUserAgent(); if(typeof s==='string' && s.trim()) return s; } catch(e) {}
    return UA;
  }
  async getPage(url) {
    // 列表页发黄/不刷新多数是 HTTP 层缓存（OkHttp 磁盘缓存或 CF 边缘缓存）。
    // 这里强制不走缓存，并带一个一次性查询参数把中间层缓存打穿。
    const noCache={
      'User-Agent':this.getUA(),
      'Referer':ROOT+'/',
      'Cache-Control':'no-cache, no-store, max-age=0',
      'Pragma':'no-cache',
      'Accept':'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
    };
    let r=await this.net.req(url,{cookie:true,headers:noCache,timeout:10000,callTimeout:15000});
    let content=typeof r.content==='string'?r.content:'';
    let code=Number(r.code)||0;
    // 一次重试：换 cache-buster 再取，排除边缘节点缓存读到旧页
    if(code>=200&&code<400&&parseCards(content,url).length===0){
      const bust=url+(url.indexOf('?')>=0?'&':'?')+'_t='+Date.now();
      try{
        const r2=await this.net.req(bust,{cookie:true,headers:noCache,timeout:10000,callTimeout:15000});
        const c2=typeof r2.content==='string'?r2.content:'';
        if(Number(r2.code)>=200&&Number(r2.code)<400&&c2.length>content.length){ r=r2; content=c2; code=Number(r2.code)||0; }
      }catch(e){}
    }
    const title=cleanText(firstMatch(content,[/<title\b[^>]*>([\s\S]*?)<\/title>/i])).slice(0,120);
    const statusInfo='HTTP '+code+'；页面标题：'+(title||'（无）')+'；HTML长度：'+content.length;
    if(code===403||code===429)
      throw new Error('服务器返回限制访问状态。'+statusInfo+'。请在影视应用内部网页手动验证。');
    if(code<200||code>=400)
      throw new Error('网页请求失败。'+statusInfo);
    // 先识别真实视频卡片：验证脚本代码片段不能盖过成功解析出的正常列表。
    // 这只避免明显误判，不代表可以绕过任何验证码或反爬虫限制。
    const parsed=parseCards(content,url);
    if(parsed.length) return content;
    const signals=[];
    if(/(?:Just a moment|Attention Required|Verify you are human|Checking your browser)/i.test(title)) signals.push('验证页标题');
    if(/(?:id=["']challenge-form["']|cf-turnstile|window\._cf_chl_opt|\/cdn-cgi\/challenge-platform\/)/i.test(content)) signals.push('验证脚本或表单');
    if(signals.length) {
      throw new Error('网页疑似验证页。'+statusInfo+'；识别依据：'+signals.join('、')+'。这是HTTP返回内容判断，并非网络连接失败。外部浏览器通过验证不保证爬虫请求能共享同一会话。');
    }
    // 如果只有普通 cf-chl 等字样，不立即判定为验证页，交给分类解析并输出完整诊断。
    return content;
  }
  async categoryContent(tid,pg) {
    const page=Math.max(1,Number(pg)||1);
    // _t 打穿中间层缓存：首页/分类每次都拿最新一版
    const url=ROOT+'/en/'+tid+'?page='+page+'&_t='+Date.now();
    try {
      const html=await this.getPage(url);
      const list=parseCards(html,url);
      if(list.length) return {list,page,pagecount:page+1,limit:list.length,total:0};
      if(page>1)return {list:[],page,pagecount:page,limit:0,total:0};
      const title=cleanText(firstMatch(html,[/<title\b[^>]*>([\s\S]*?)<\/title>/i])).slice(0,130);
      const weak=/cf-chl|challenge-platform|cloudflare/i.test(html);
      const anchorCount=(html.match(/<a\b/gi)||[]).length;
      const imgCount=(html.match(/<img\b/gi)||[]).length;
      const note='HTTP 200，但没有识别出视频卡片。请求地址：'+url+'；网页标题：'+(title||'无')+'；HTML长度：'+html.length+'；a标签：'+anchorCount+'；img标签：'+imgCount+'；普通Cloudflare字符串：'+(weak?'存在':'未见')+'。这可能是网站改版、动态渲染、跳转地址变化或验证页，不能只凭HTTP 200区分。请使用“设置→爬虫测试”查看实际响应。';
      return diagnosticPage('网页有返回，列表解析为空',note,page);
    }catch(e){
      return diagnosticPage('列表请求失败',String(e&&e.message||e),page);
    }
  }
  async searchContent(key,quick,pg) {
    const page=Math.max(1,Number(pg)||1);
    const url=ROOT+'/en/search/'+encodeURIComponent(String(key||''))+'?page='+page+'&_t='+Date.now();
    try {
      const html=await this.getPage(url);
      const list=parseCards(html,url);
      if(list.length || page>1)return {list,page,pagecount:list.length?page+1:page,limit:list.length,total:0};
      return diagnosticPage('搜索没有识别到结果','检查站点网页是否真的有该关键词的视频，并在“爬虫测试”检查 HTML 网络响应。',page);
    }catch(e){
      return diagnosticPage('搜索请求失败',String(e&&e.message||e),page);
    }
  }
  async detailContent(ids) {
    const out=[];
    for(const id of ids||[]) {
      if(String(id).startsWith('diagnostic:')){
        const message=decodeURIComponent(String(id).slice('diagnostic:'.length));
        out.push({vod_id:id,vod_name:'诊断结果（非影片）',vod_content:message,vod_play_from:'',vod_play_url:''});
        continue;
      }
      const url=absolute(id,ROOT);
      const html=await this.getPage(url);
      const title=cleanText(firstMatch(html,[/<h1\b[^>]*>([\s\S]*?)<\/h1>/i,
        /<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i]))||url.split('/').pop();
      const image=absolute(firstMatch(html,[/<meta\b[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i,
        /<img\b[^>]*data-src=["']([^"']+)["']/i]),url);
      const desc=cleanText(firstMatch(html,[/<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']+)["']/i,
        /<div\b[^>]*class=["'][^"']*description[^"']*["'][^>]*>([\s\S]*?)<\/div>/i]));
      out.push({vod_id:url,vod_name:title,vod_pic:image,vod_content:desc,
        vod_play_from:'主线路',vod_play_url:'播放$'+url});
    }
    return {list:out};
  }
  async playerContent(flag,id) {
    const page=absolute(id,ROOT);
    const html=await this.getPage(page);
    const master=extractMaster(html);
    const direct=extractMedia(html,page);
    const streams=master?[master,...direct.filter(x=>x!==master)]:direct;
    if(!streams.length) {
      // 无法从静态HTML直接提取媒体时，交给应用的网页解析/嗅探流程。
      // 验证页未通过时不保证可播放。
      return {parse:1,url:page};
    }
    for(const url of streams) {
      if(!/\.m3u8(?:\?|$)/i.test(url))continue;
      try {
        const r=await this.net.req(url,{cookie:true,headers:{'User-Agent':this.getUA(),'Referer':page},timeout:10000,callTimeout:15000});
        const qualities=r.code>=200&&r.code<300?parseHls(url,r.content):[];
        if(qualities.length) return {parse:0,url:{values:qualities,position:0},header:{'User-Agent':this.getUA(),'Referer':page}};
      } catch(e) { /* 保留可用的原始播放列表 */ }
    }
    const values=formatQuality(streams);
    return values.length===1?{parse:0,url:values[0].v,header:{'User-Agent':this.getUA(),'Referer':page}}
      :{parse:0,url:{values,position:0},header:{'User-Agent':this.getUA(),'Referer':page}};
  }
}
