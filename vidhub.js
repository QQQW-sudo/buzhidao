// FongMi / CatVod / QuickJS — VidHub，仅在线观看。
// 官方发布页 vidhub.link；vidhub1.cc 已实测可访问。探测 RPM 限制不写入运行脚本。
import { Spider } from 'catvod';
const ROOT='https://vidhub1.cc';
const UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CLASSES=['电影','电视剧','综艺','动漫'].map((name,i)=>({type_id:String(i+1),type_name:name}));
const DOWNLOAD=/下载|下載|网盘|網盤|磁力|迅雷|夸克|百度|pikpak|quark|baidu|ucpan|download|magnet|ed2k/i;
const STREAMS=new Set();
let port=0;
const str=v=>String(v==null?'':v);
function decode(s){return str(s).replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&nbsp;/g,' ').replace(/&#39;|&apos;/g,"'").replace(/&#(\d+);/g,(_,v)=>String.fromCharCode(Number(v)));}
function clean(s){return decode(str(s).replace(/<[^>]*>/g,' ')).replace(/\s+/g,' ').trim();}
function attr(s,k){const m=new RegExp('(?:^|\\s)'+k+'\\s*=\\s*["\']([^"\']*)["\']','i').exec(s);return m?decode(m[1]):'';}
function absolute(value,base=ROOT+'/'){
  const u=decode(value).trim();if(/^https?:\/\//i.test(u))return u;
  if(!u)return '';const origin=(/^(https?:\/\/[^/]+)/i.exec(base)||[])[1];if(!origin)return '';
  if(u.slice(0,2)==='//')return base.split(':')[0]+':'+u;
  if(u.charAt(0)==='?')return base.split('?')[0]+u;
  const joined=u.charAt(0)==='/'?origin+u:base.split(/[?#]/)[0].replace(/[^/]*$/,'')+u;
  const path=joined.slice(origin.length).split('/'),parts=[];
  for(const p of path){if(p==='..')parts.pop();else if(p!=='.')parts.push(p);}
  return origin+parts.join('/');
}
function pageUrl(value,kind){const u=absolute(value);return new RegExp('^https://vidhub1\\.cc/vod'+kind+'/\\d+'+(kind==='play'?'-\\d+-\\d+':'')+'\\.html$').test(u)?u:'';}
function register(url){if(STREAMS.size>=128)STREAMS.delete(STREAMS.values().next().value);STREAMS.add(url);return url;}

export default class VidHub extends Spider{
  async request(url,referer=ROOT+'/'){
    const r=await this.net.req(url,{headers:{'User-Agent':UA,Referer:referer},timeout:18000,callTimeout:25000,redirect:1});
    const code=Number(r&&r.code)||0,body=str(r&&r.content);
    if(code<200||code>=300||!body)throw new Error('HTTP '+code+'：'+url.split('?')[0]);
    if(/<title>\s*(?:Just a moment|请稍候)/i.test(body))throw new Error('站点需要浏览器验证，请检查网络或官方发布页 vidhub.link');
    return body;
  }
  homeContent(){return {class:CLASSES};}
  diagnostic(e,page=1){return {list:[{vod_id:'diag:'+encodeURIComponent(str(e.message||e)),vod_name:'VidHub 请求提示',vod_remarks:'点开查看原因'}],page,pagecount:page,limit:1,total:1};}
  async homeVideoContent(){try{return {list:this.parseCards(await this.request(ROOT+'/'))};}catch(e){return this.diagnostic(e);}}
  parseCards(html){
    const list=[],seen=new Set(),re=/<a\b([^>]*href=["']([^"']*\/voddetail\/\d+\.html)["'][^>]*)>([\s\S]*?)<\/a>/gi;let m;
    while((m=re.exec(html))){
      const id=pageUrl(m[2],'detail');if(!id||seen.has(id))continue;
      const context=html.slice(Math.max(0,m.index-200),m.index)+m[1];
      if(!/module-item-pic|module-item-cover|module-poster-item|module-search-item/i.test(context)&&!/<img\b/i.test(m[3]))continue;
      const nearby=m[0]+html.slice(re.lastIndex,re.lastIndex+1000),img=(/<img\b[^>]*>/i.exec(nearby)||[])[0]||'';
      const title=attr(m[1],'title')||attr(img,'alt')||clean(m[3]);if(!title)continue;
      seen.add(id);list.push({vod_id:id,vod_name:title,vod_pic:absolute(attr(img,'data-src')||attr(img,'data-original')||attr(img,'src')),vod_remarks:clean((/<div[^>]*class=["']module-item-text["'][^>]*>([\s\S]*?)<\/div>/i.exec(nearby)||[])[1])});
    }
    return list;
  }
  parseList(html,page){
    const list=this.parseCards(html);let max=page,m;const re=/\/vodshow\/\d+--------(\d+)---\.html/g;
    while((m=re.exec(html)))max=Math.max(max,Number(m[1]));
    return {list,page,pagecount:max,limit:list.length,total:0};
  }
  async categoryContent(tid,pg){
    const page=Math.max(1,Number(pg)||1),id=CLASSES.some(c=>c.type_id===str(tid))?str(tid):'1';
    const url=ROOT+'/vodshow/'+id+(page===1?'-----------':'--------'+page+'---')+'.html';
    try{return this.parseList(await this.request(url),page);}catch(e){return this.diagnostic(e,page);}
  }
  async searchContent(key,quick,pg){
    const page=Math.max(1,Number(pg)||1),word=str(key).trim();
    // 官方建议 API 固定返回第一页；完整搜索页需要人工验证码，避免伪造重复分页。
    if(!word||page>1)return {list:[],page,pagecount:1,limit:20,total:0};
    try{
      const data=JSON.parse(await this.request(ROOT+'/index.php/ajax/suggest?mid=1&wd='+encodeURIComponent(word)));
      if(Number(data.code)!==1||!Array.isArray(data.list))throw new Error('搜索建议接口格式变化');
      const seen=new Set(),list=[];
      for(const item of data.list){const id=str(item.id);if(!/^\d+$/.test(id)||seen.has(id))continue;seen.add(id);list.push({vod_id:ROOT+'/voddetail/'+id+'.html',vod_name:clean(item.name),vod_pic:absolute(item.pic),vod_remarks:'搜索建议'});}
      return {list,page:1,pagecount:1,limit:Number(data.limit)||20,total:list.length};
    }catch(e){return this.diagnostic(e,page);}
  }
  parseDetail(html,id){
    const source=str(html).replace(/<!--[\s\S]*?-->/g,''),names=[];
    const tabs=/<div\b([^>]*class=["'][^"']*module-tab-item[^"']*["'][^>]*)>/gi;let m;
    while((m=tabs.exec(source))){const name=attr(m[1],'data-dropdown-value');if(name)names.push(name);}
    const from=[],urls=[],blocks=/<div\b[^>]*id=["']sort-item-(\d+)["'][^>]*>([\s\S]*?)<\/div>/gi;
    const vid=/\/voddetail\/(\d+)\.html$/.exec(id)?.[1];
    while((m=blocks.exec(source))){
      const name=names[Number(m[1])-1]||'线路'+m[1];if(DOWNLOAD.test(name))continue;
      const links=/<a\b([^>]*)>([\s\S]*?)<\/a>/gi,episodes=[],seen=new Set();let a;
      while((a=links.exec(m[2]))){const u=pageUrl(attr(a[1],'href'),'play');if(!u||seen.has(u)||(vid&&!u.includes('/vodplay/'+vid+'-')))continue;seen.add(u);episodes.push((clean(a[2])||String(episodes.length+1)).replace(/[$#]/g,' ')+'$'+u);}
      if(episodes.length){from.push(name.replace(/[$#]/g,' '));urls.push(episodes.join('#'));}
    }
    const img=(/<img\b[^>]*data-src=["'][^"']+["'][^>]*>/i.exec(source)||[])[0]||'';
    const info=label=>clean((new RegExp('video-info-itemtitle["\'][^>]*>'+label+'[：:]<\\/span>\\s*<div[^>]*>([\\s\\S]*?)<\\/div>','i').exec(source)||[])[1]).replace(/\s*\/\s*/g,' / ').replace(/^\s*\/\s*|\s*\/\s*$/g,'');
    return {vod_id:id,vod_name:clean((/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(source)||[])[1])||'VidHub',vod_pic:absolute(attr(img,'data-src')||attr(img,'src')),vod_actor:info('主演'),vod_director:info('导演'),vod_content:clean((/<div[^>]*class=["'][^"']*video-info-content[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(source)||[])[1]),vod_play_from:from.join('$$$'),vod_play_url:urls.join('$$$')};
  }
  async detailContent(ids){
    const list=[];for(const value of ids||[]){
      if(str(value).startsWith('diag:')){list.push({vod_id:value,vod_name:'VidHub 请求提示',vod_content:decodeURIComponent(value.slice(5)),vod_play_from:'',vod_play_url:''});continue;}
      const id=pageUrl(value,'detail');if(!id)continue;
      try{list.push(this.parseDetail(await this.request(id),id));}catch(e){list.push({vod_id:id,vod_name:'详情请求失败',vod_content:str(e.message),vod_play_from:'',vod_play_url:''});}
    }return {list};
  }
  parseFrame(html){
    const re=/<iframe\b([^>]*)>/gi;let m;while((m=re.exec(html))){const u=absolute(attr(m[1],'src'));if(/^https:\/\/vidhub1\.cc\/player\/\?/.test(u))return u;}
    throw new Error('播放页未找到站内播放器');
  }
  parseConfig(html){
    const m=/\bvar\s+config\s*=\s*(\{[\s\S]*?\})\s*;/.exec(html);if(!m)throw new Error('播放器媒体配置不存在');
    const c=JSON.parse(m[1]);if(!/^https?:\/\/[^\s]+\.(?:m3u8|mp4)(?:[?#].*)?$/i.test(str(c.url))||DOWNLOAD.test(str(c.url)))throw new Error('播放器未返回在线媒体');
    return c;
  }
  manualProxy(target,p=port){return 'http://127.0.0.1:'+p+'/proxy?do=js&e=playlist.m3u8&siteKey=vidhub_v1&u='+encodeURIComponent(target);}
  proxyAddress(target){
    register(target);try{if(typeof this.proxyUrl==='function'){const u=this.proxyUrl({u:target});if(u)return /\.m3u8(?:[?&]|$)/i.test(u)?u:u+(u.includes('?')?'&':'?')+'e=playlist.m3u8';}}catch{}
    return port?this.manualProxy(target):'';
  }
  async buildProxy(target){
    let u=this.proxyAddress(target);if(u)return u;
    // FongMi 5.8.7 原生 proxyUrl 可能返回空，沿用项目已验证的 /device + /proxy 兜底。
    for(let p=9978;p<=9990;p++){
      try{const r=await this.net.req('http://127.0.0.1:'+p+'/device',{timeout:1000,callTimeout:1500});if(Number(r.code)!==200||!str(r.content).includes('uuid'))continue;
        const candidate=this.manualProxy(target,p),probe=await this.net.req(candidate,{timeout:5000,callTimeout:7000});if(Number(probe.code)===200&&/^\s*#EXTM3U/.test(str(probe.content))){port=p;return candidate;}
      }catch{}
    }
    throw new Error('本地清单代理未就绪，请检查 FongMi 服务');
  }
  rewritePlaylist(body,base){
    const master=/#EXT-X-STREAM-INF|#EXT-X-MEDIA:/.test(body);let variant=false;
    return str(body).split(/\r?\n/).map(line=>{
      if(line.startsWith('#EXT-X-STREAM-INF')){variant=true;return line;}
      if(line.startsWith('#'))return line.replace(/URI="([^"]+)"/g,(_,raw)=>{const u=absolute(raw,base),playlist=/#EXT-X-(?:MEDIA|I-FRAME-STREAM-INF):/.test(line)||/\.m3u8(?:[?#]|$)/i.test(u);return 'URI="'+(playlist?(this.proxyAddress(u)||u):u)+'"';});
      if(!line.trim())return line;const u=absolute(line.trim(),base),playlist=variant||(master&&/\.m3u8(?:[?#]|$)/i.test(u));variant=false;return playlist?(this.proxyAddress(u)||u):u;
    }).join('\n');
  }
  async proxy(params){
    const target=str(params&&params.u);if(!STREAMS.has(target))return [403,'text/plain','unregistered playlist'];
    try{const body=await this.request(target);if(!/^\s*#EXTM3U/.test(body))throw new Error('invalid HLS playlist');return [200,'application/vnd.apple.mpegurl',this.rewritePlaylist(body,target),{'Access-Control-Allow-Origin':'*','Cache-Control':'no-store'}];}
    catch(e){return [502,'text/plain',str(e.message)];}
  }
  variants(body,base){
    const out=[],lines=str(body).split(/\r?\n/);for(let i=0;i<lines.length;i++){if(!/^#EXT-X-STREAM-INF:/.test(lines[i]))continue;const res=/RESOLUTION=\d+x(\d+)/.exec(lines[i]);let j=i+1;while(j<lines.length&&(!lines[j].trim()||lines[j].startsWith('#')))j++;if(j<lines.length)out.push({n:res?res[1]+'P':'画质'+(out.length+1),v:absolute(lines[j].trim(),base)});}return out;
  }
  async playerContent(flag,id){
    const page=pageUrl(id,'play');if(!page||DOWNLOAD.test(str(flag)))return {parse:0,url:'',msg:'仅支持站内在线观看'};
    try{
      const frame=this.parseFrame(await this.request(page)),config=this.parseConfig(await this.request(frame,page));
      if(/\.mp4(?:[?#]|$)/i.test(config.url))return {parse:0,url:config.url,header:{'User-Agent':UA},format:'video/mp4',subs:[]};
      register(config.url);const master=await this.request(config.url);if(!/^\s*#EXTM3U/.test(master))throw new Error('线路没有返回有效HLS清单');
      const variants=this.variants(master,config.url),values=[];
      if(variants.length){for(const item of variants)values.push({n:item.n,v:await this.buildProxy(item.v)});}else values.push({n:'默认',v:await this.buildProxy(config.url)});
      return {parse:0,url:values.length>1?{values,position:0}:values[0].v,header:{'User-Agent':UA},format:'application/x-mpegURL',subs:[]};
    }catch(e){return {parse:0,url:'',msg:'VidHub：'+str(e.message||e)};}
  }
}
