// FongMi/CatVod QuickJS 测试适配器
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
function isVideoDetail(href) {
  if(!/^https?:\/\/[^/]*missav\.[^/]+\/en\//i.test(href)) return false;
  const tail=href.replace(/^.*?\/en\//i,'').split(/[?#]/)[0];
  return !!tail && !/^(?:release|new|random|tags|search|actresses|actress|makers|studio|genre|uncensored-leak)(?:\/|$)/i.test(tail);
}
function parseCards(html, pageUrl) {
  const out=[], seen=new Set();
  // 网站既往使用 thumbnail group 卡片；按下一张卡片边界分隔，避免误把整页归为一条。
  const starts=[...html.matchAll(/<div\b[^>]*\bclass\s*=\s*["'][^"']*\bthumbnail\b[^"']*["'][^>]*>/gi)].map(x=>x.index);
  let blocks=[];
  if (starts.length) {
    for(let i=0;i<starts.length;i++) blocks.push(html.slice(starts[i],i+1<starts.length?starts[i+1]:Math.min(html.length,starts[i]+16000)));
  } else {
    // 兼容旧版布局；只选包含图片及详情链接的 a 卡片。
    blocks=[...html.matchAll(/<a\b[^>]*href\s*=\s*["'][^"']+["'][^>]*>[\s\S]*?<\/a>/gi)].map(x=>x[0]);
  }
  for(const block of blocks) {
    const anchors=[...block.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>/gi)];
    let link='', aTag='';
    for(const a of anchors) {
      const cand=absolute(a[1],pageUrl);
      if(isVideoDetail(cand)) {link=cand; aTag=a[0]; break;}
    }
    if(!link || seen.has(link)) continue;
    const img=(block.match(/<img\b[^>]*>/i)||[])[0] || '';
    const image=absolute(attr(img,'data-src')||attr(img,'data-original')||attr(img,'src'),pageUrl);
    const heading=firstMatch(block,[/<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]>/i, /<a\b[^>]*class\s*=\s*["'][^"']*title[^"']*["'][^>]*>([\s\S]*?)<\/a>/i]);
    const title=cleanText(attr(aTag,'title')||attr(img,'alt')||heading || (link.split('/').pop()||''));
    if(!title || /^(?:not found|404)$/i.test(title)) continue;
    const duration=firstMatch(block,[/\b(?:duration|time)\b[^>]*>([\s\S]*?)<\//i]);
    seen.add(link);
    out.push({vod_id:link,vod_name:title,vod_pic:image,vod_remarks:cleanText(duration).slice(0,40)});
  }
  return out;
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
  homeVideoContent() {
    return {list:[{vod_id:'__verify__',vod_name:'先在影视内验证网站',vod_remarks:'点击打开验证页面',action:'verify'}]};
  }
  action(action) {
    if(String(action).includes('verify')) return {web:{url:ROOT+'/en/release?page=1'}};
    return {msg:'未知操作'};
  }
  async getPage(url) {
    const r=await this.net.req(url,{cookie:true,headers:{'User-Agent':UA,'Referer':ROOT+'/'},timeout:10000,callTimeout:15000});
    const content=typeof r.content==='string'?r.content:'';
    if(r.code===403||r.code===429||/Just a moment|Verify you are human|cf-chl|challenge-platform/i.test(content))
      throw new Error('网站需要人机验证。请先使用影视App的内置网页完成验证后重试。外部浏览器Cookie不一定共享。');
    if(r.code<200||r.code>=400)throw new Error('网页请求失败 HTTP '+r.code+' '+(r.error||''));
    return content;
  }
  async categoryContent(tid,pg) {
    const page=Math.max(1,Number(pg)||1);
    const url=ROOT+'/en/'+tid+'?page='+page;
    const html=await this.getPage(url);
    const list=parseCards(html,url);
    return {list,page,pagecount:list.length? page+1:page,limit:list.length,total:0};
  }
  async searchContent(key,quick,pg) {
    const page=Math.max(1,Number(pg)||1);
    const url=ROOT+'/en/search/'+encodeURIComponent(String(key||''))+'?page='+page;
    const list=parseCards(await this.getPage(url),url);
    return {list,page,pagecount:list.length?page+1:page,limit:list.length,total:0};
  }
  async detailContent(ids) {
    const out=[];
    for(const id of ids||[]) {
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
        const r=await this.net.req(url,{cookie:true,headers:{'User-Agent':UA,'Referer':page},timeout:10000,callTimeout:15000});
        const qualities=r.code>=200&&r.code<300?parseHls(url,r.content):[];
        if(qualities.length) return {parse:0,url:{values:qualities,position:0},header:{'User-Agent':UA,'Referer':page}};
      } catch(e) { /* 保留可用的原始播放列表 */ }
    }
    const values=formatQuality(streams);
    return values.length===1?{parse:0,url:values[0].v,header:{'User-Agent':UA,'Referer':page}}
      :{parse:0,url:{values,position:0},header:{'User-Agent':UA,'Referer':page}};
  }
}
