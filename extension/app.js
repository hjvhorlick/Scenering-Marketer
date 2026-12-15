'use strict';
const $=id=>document.getElementById(id), key='scenering-brands-v2';
const networks=['Facebook','Instagram','LinkedIn','X'];
const defaults={
  Facebook:'{title}\n\n{summary}\n\nWatch: {url}\n\n{hashtags}',
  Instagram:'{title}\n\n{summary}\n\nWatch the full video via the link in our bio.\n\n{hashtags}',
  LinkedIn:'{title}\n\n{summary}\n\nWatch: {url}\n\n{hashtags}',
  X:'{title}\n\n{url} {hashtags}'
};
const platformTips={
  Facebook:'Clean hook, short context, 1–3 hashtags. Avoid walls of text.',
  Instagram:'Short lead line + summary + bio CTA + 3–5 targeted hashtags.',
  LinkedIn:'Clear value headline + brief insight + 3–5 niche hashtags.',
  X:'Keep concise under 280 characters with 1–2 focused hashtags.'
};
const defaultTagLimits={Facebook:3,Instagram:5,LinkedIn:4,X:2};
const stopWords=new Set(['the','and','for','with','that','this','from','your','you','are','was','were','have','has','had','not','but','what','when','where','how','why','who','into','about','just','more','than','then','also','very','can','will','out','our','all','new','video','watch','part','episode']);
let data;try{data=JSON.parse(localStorage.getItem(key))||{brands:[]}}catch{data={brands:[]}}if(!Array.isArray(data.brands))data={brands:[]};
let brandId=null,source=null,video=null,view='home',pendingVideoImport=null,pendingFacebookPages=null;
const isExtension=typeof chrome!=='undefined'&&!!chrome.runtime?.id&&!!chrome.storage?.local;
const platformHosts={Facebook:['facebook.com'],Instagram:['instagram.com'],LinkedIn:['linkedin.com'],X:['x.com','twitter.com']};
let loadingChannelKey=null;
function normalizeUrl(value){
  let v=(value||'').trim();
  if(!v)return '';
  if(!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(v))v='https://'+v;
  if(v.startsWith('http://'))v='https://'+v.slice(7);
  return v;
}
function destinationOk(value,p){try{let u=new URL(value),h=u.hostname.toLowerCase();return u.protocol==='https:'&&!u.username&&!u.password&&platformHosts[p].some(x=>h===x||h.endsWith('.'+x))}catch{return false}}
function shareUrlFor(platform,text,videoUrl){
  if(platform==='Facebook')return 'https://www.facebook.com/sharer/sharer.php?u='+encodeURIComponent(videoUrl)+'&quote='+encodeURIComponent(text);
  if(platform==='LinkedIn')return 'https://www.linkedin.com/feed/?shareActive=true&text='+encodeURIComponent(text);
  if(platform==='X')return 'https://x.com/intent/tweet?text='+encodeURIComponent(text);
  return 'https://www.instagram.com/';
}
function platformSearchUrl(platform,query){
  const q=(query||'').trim();
  if(platform==='Facebook')return 'https://www.facebook.com/search/pages/?q='+encodeURIComponent(q);
  if(platform==='LinkedIn')return 'https://www.linkedin.com/search/results/companies/?keywords='+encodeURIComponent(q);
  if(platform==='Instagram'){
    const handle=q.replace(/^@/,'').trim();
    if(handle&&!/\s/.test(handle))return 'https://www.instagram.com/'+encodeURIComponent(handle)+'/';
    return 'https://www.instagram.com/';
  }
  return 'https://x.com/search?q='+encodeURIComponent(q)+'&f=user';
}
function cleanSummary(raw,maxLen=140){
  if(!raw||typeof raw!=='string')return '';
  const lines=raw
    .replace(/https?:\/\/\S+/gi,'')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g,'')
    .replace(/#\S+/g,'')
    .split(/\r?\n+/)
    .map(l=>l.trim())
    .filter(l=>l.length>12&&!/^(subscribe|follow us|like & subscribe|like and subscribe|business inquiries|support us|merch|patreon|discord|timestamps)/i.test(l));
  let text=lines.join(' ').replace(/\s+/g,' ').trim();
  if(!text)return '';
  const sentences=text.match(/[^.!?]+[.!?]+/g);
  if(sentences&&sentences.length){
    text=sentences.slice(0,2).join(' ').trim();
  }
  if(text.length<=maxLen)return text;
  const cut=text.slice(0,maxLen).replace(/\s+\S*$/,'').trim();
  return (cut||text.slice(0,maxLen-1).trim())+'…';
}
function suggestHashtags(vid,_brandName,platform){
  const limit=defaultTagLimits[platform]||3;
  const tags=[];
  const seen=new Set();
  const addTag=word=>{
    const clean=word.replace(/[^a-zA-Z0-9]/g,'');
    if(clean.length<4||seen.has(clean.toLowerCase()))return;
    seen.add(clean.toLowerCase());
    tags.push('#'+clean);
  };
  const words=(vid?.title||'').split(/[\s\-_|/:,.!?()]+/).map(w=>w.replace(/[^a-zA-Z0-9]/g,'')).filter(w=>w.length>=3&&!stopWords.has(w.toLowerCase()));
  for(let i=0;i<words.length-1&&tags.length<limit;i++){
    const pair=words[i][0].toUpperCase()+words[i].slice(1)+words[i+1][0].toUpperCase()+words[i+1].slice(1);
    if(pair.length>=7&&pair.length<=26)addTag(pair);
  }
  for(const w of words){
    if(tags.length>=limit)break;
    if(w.length>=4)addTag(w[0].toUpperCase()+w.slice(1));
  }
  return tags.slice(0,limit).join(' ');
}
function formatPostText(template,vid,platform,tagsText){
  const maxSummary=platform==='X'?80:(platform==='Instagram'?120:145);
  const summary=cleanSummary(vid?.description||'',maxSummary);
  const tags=(tagsText||'').trim();
  return template
    .replace(/\{(title|summary|description|url|hashtags|tags)\}/g,(_,k)=>{
      if(k==='title')return vid?.title||'';
      if(k==='summary'||k==='description')return summary;
      if(k==='url')return vid?.url||'';
      return tags;
    })
    .replace(/[ \t]+\n/g,'\n')
    .replace(/\n{3,}/g,'\n\n')
    .trim();
}
function applyTagsToPost(currentText,oldTags,newTags,platform){
  const next=(newTags||'').trim();
  const prev=(oldTags||'').trim();
  let body=(currentText||'').trim();
  if(prev&&body.includes(prev)){
    body=body.replace(prev,'').trim();
  }else{
    const lines=body.split(/\n/);
    if(lines.length>1&&/^(#\S+\s*)+$/.test(lines[lines.length-1].trim())){
      lines.pop();
      body=lines.join('\n').trim();
    }
  }
  if(!next)return body.replace(/\n{3,}/g,'\n\n');
  const sep=platform==='X'?' ':'\n\n';
  return (body?body+sep+next:next).replace(/\n{3,}/g,'\n\n').trim();
}
function composeGeneratedPost(postText,hashtags,platform){
  let body=(postText||'').trim();
  const tags=(hashtags||'').trim();
  if(!tags)return body;
  if(body.toLowerCase().includes(tags.toLowerCase()))return body;
  const sep=platform==='X'?' ':'\n\n';
  return (body?body+sep+tags:tags).trim();
}
let cachedApiOrigin=null;
async function resolveApiOrigin(){
  if(!isExtension)return '';
  if(cachedApiOrigin!==null)return cachedApiOrigin;
  try{
    const res=await fetch(chrome.runtime.getURL('api_origin.json'));
    if(res.ok){
      const cfg=await res.json();
      if(cfg&&typeof cfg.apiOrigin==='string'&&/^https?:\/\//.test(cfg.apiOrigin)){
        cachedApiOrigin=cfg.apiOrigin.replace(/\/+$/,'');
        return cachedApiOrigin;
      }
    }
  }catch{}
  cachedApiOrigin='';
  return '';
}
async function generateSocialWithGemini(payload){
  const base=await resolveApiOrigin();
  const endpoint=(base||'')+'/api/social/generate';
  if(isExtension&&!base){
    throw new Error('Download the latest browser extension from the web app so it links to your Gemini backend.');
  }
  let apiKey='';
  try{apiKey=localStorage.getItem('scenering-gemini-api-key')||''}catch{throw new Error('Cannot read the saved API key. Check browser storage settings.')}
  const headers={'Content-Type':'application/json'};
  if(apiKey){
    const target=new URL(endpoint,location.href);
    const local=target.hostname==='localhost'||target.hostname==='127.0.0.1'||target.hostname==='[::1]';
    if(target.protocol!=='https:'&&!(target.protocol==='http:'&&local))throw new Error('For security, use HTTPS to send your Gemini API key (HTTP is allowed only on localhost).');
    headers['X-Gemini-Api-Key']=apiKey;
  }
  const res=await fetch(endpoint,{
    method:'POST',
    headers,
    body:JSON.stringify(payload)
  });
  const out=await res.json().catch(()=>({}));
  if(!res.ok)throw new Error(out.error||'Could not generate posts with Gemini.');
  return out.platforms||{};
}
async function copyText(text){
  try{
    const ta=document.createElement('textarea');
    ta.value=text;
    ta.setAttribute('readonly','');
    ta.style.cssText='position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    const ok=document.execCommand('copy');
    ta.remove();
    if(ok)return true;
  }catch{}
  try{await navigator.clipboard.writeText(text);return true}catch{return false}
}
async function fetchYouTubeInExtension(channelUrl){
  const u=new URL(channelUrl);
  let channelId=u.pathname.match(/\/channel\/(UC[a-zA-Z0-9_-]{20,30})/)?.[1]||null;
  let channelAvatar='';
  if(!channelId){
    const cleanPath=u.pathname.replace(/\/+$/,'')||'/';
    const pageRes=await fetch('https://www.youtube.com'+cleanPath);
    if(!pageRes.ok)throw new Error('Could not open that YouTube channel.');
    const html=await pageRes.text();
    channelId=(html.match(/"externalId":"(UC[a-zA-Z0-9_-]{20,30})"/)||html.match(/<meta\s+itemprop="channelId"\s+content="(UC[a-zA-Z0-9_-]{20,30})"/i)||html.match(/"channelId":"(UC[a-zA-Z0-9_-]{20,30})"/)||[])[1]||null;
    channelAvatar=(html.match(/<meta\s+property=["']og:image["']\s+content=["'](https:\/\/yt3\.[^"']+)["']/i)||html.match(/<link\s+rel=["']image_src["']\s+href=["'](https:\/\/yt3\.[^"']+)["']/i)||[])[1]||'';
  }
  if(!channelId)throw new Error('Could not find a YouTube channel ID for that URL.');
  const feedRes=await fetch('https://www.youtube.com/feeds/videos.xml?channel_id='+encodeURIComponent(channelId));
  if(!feedRes.ok)throw new Error('YouTube did not return a video feed for this channel.');
  const xml=await feedRes.text();
  const doc=new DOMParser().parseFromString(xml,'application/xml');
  const channelTitle=doc.querySelector('feed > title')?.textContent?.trim()||'';
  const videos=[];
  doc.querySelectorAll('entry').forEach(entry=>{
    const videoId=entry.getElementsByTagName('yt:videoId')[0]?.textContent?.trim();
    const title=entry.querySelector('title')?.textContent?.trim();
    if(!videoId||!title)return;
    const desc=entry.getElementsByTagName('media:description')[0]?.textContent?.trim()||'';
    const published=entry.querySelector('published')?.textContent?.trim()||'';
    videos.push({id:videoId,title:title.slice(0,300),url:'https://www.youtube.com/watch?v='+videoId,description:desc.slice(0,2000),published,thumbnail:'https://i.ytimg.com/vi/'+videoId+'/mqdefault.jpg'});
  });
  return {channelId,channelTitle,channelAvatar,videos};
}
async function fetchYouTubeChannelVideos(b,channelUrl,statusEl){
  const reqKey=b.id+':'+channelUrl;
  if(loadingChannelKey===reqKey)return;
  loadingChannelKey=reqKey;
  if(statusEl)statusEl.textContent='Fetching videos from your YouTube channel…';
  try{
    let payload;
    if(isExtension){
      payload=await fetchYouTubeInExtension(channelUrl);
    }else{
      const res=await fetch('/api/youtube/videos?url='+encodeURIComponent(channelUrl));
      payload=await res.json().catch(()=>({}));
      if(!res.ok)throw new Error(payload.error||'Could not fetch videos from that YouTube channel.');
    }
    const incoming=Array.isArray(payload.videos)?payload.videos:[];
    b.videos=b.videos||{YouTube:[],TikTok:[]};
    const existing=Array.isArray(b.videos.YouTube)?b.videos.YouTube:[];
    const existingByUrl=new Map(existing.map(x=>[x.url,x]));
    const merged=[];
    const seen=new Set();
    incoming.forEach(item=>{
      if(!item||typeof item.url!=='string'||typeof item.title!=='string'||!linkOk(item.url,'YouTube'))return;
      const prev=existingByUrl.get(item.url)||{};
      merged.push({
        ...prev,
        id:item.id||prev.id||'',
        title:item.title.slice(0,300),
        url:item.url,
        description:(item.description||prev.description||'').slice(0,2000),
        published:item.published||prev.published||'',
        thumbnail:item.thumbnail||prev.thumbnail||''
      });
      seen.add(item.url);
    });
    existing.forEach(item=>{if(item&&item.url&&!seen.has(item.url))merged.push(item)});
    b.videos.YouTube=merged;
    b.fetchedChannelUrls=b.fetchedChannelUrls||{};
    b.fetchedChannelUrls.YouTube=channelUrl;
    if(payload.channelAvatar&&logoUrlOk(payload.channelAvatar)&&!b.channelLogos?.YouTube){
      b.channelLogos=b.channelLogos||{};
      b.channelLogos.YouTube=payload.channelAvatar;
    }
    save();
    if(view==='videos'&&brandId===b.id&&source==='YouTube'){
      videosScreen();
      notify(incoming.length?'Fetched '+incoming.length+' video(s)'+(payload.channelTitle?' from '+payload.channelTitle:'')+'. Select any video below to repost on your social pages.':'No public videos were found on that channel yet. You can also add a video link manually.');
    }
  }catch(e){
    if(b.fetchedChannelUrls?.YouTube!==channelUrl){
      b.fetchedChannelUrls=b.fetchedChannelUrls||{};
      b.fetchedChannelUrls.YouTube=channelUrl;
      save();
    }
    if(statusEl)statusEl.textContent=e?.message||'Could not fetch videos from YouTube.';
    notify(e?.message||'Could not fetch videos from YouTube.');
  }finally{
    if(loadingChannelKey===reqKey)loadingChannelKey=null;
  }
}
const sessionFetchedTikTok=new Set();
async function fetchTikTokInExtension(channelUrl){
  const target=new URL(channelUrl);
  const handleMatch=target.pathname.match(/^\/@([^/]+)/);
  const handle=handleMatch?handleMatch[1].toLowerCase():'';
  const tabs=await chrome.tabs.query({});
  let tab=tabs.find(t=>{
    try{
      const u=new URL(t.url);
      const h=u.hostname.toLowerCase();
      if(!(h==='tiktok.com'||h.endsWith('.tiktok.com')))return false;
      return handle?u.pathname.toLowerCase().startsWith('/@'+handle):true;
    }catch{return false}
  });
  let openedNew=false;
  let returnTabId=null;
  if(!tab){
    try{
      const [activeTab]=await chrome.tabs.query({active:true,currentWindow:true});
      returnTabId=activeTab?.id??null;
    }catch{}
    tab=await chrome.tabs.create({url:channelUrl,active:true});
    openedNew=true;
    if(tab.id!=null)await waitForTabLoad(tab.id,12000);
  }
  let payload={channelTitle:'',channelAvatar:'',videos:[]};
  if(tab?.id!=null){
    try{
      const [res]=await chrome.scripting.executeScript({
        target:{tabId:tab.id},
        args:[handle],
        func:(profileHandle)=>{
          const sleep=ms=>new Promise(r=>setTimeout(r,ms));
          const isViewCount=s=>/^\d+(?:[.,]\d+)?\s*[KMB]?$/i.test((s||'').trim());
          return (async()=>{
            for(let i=0;i<16;i++){
              if(document.querySelectorAll('a[href*="/video/"], a[href*="/photo/"]').length>0)break;
              if(i===2||i===6)window.scrollBy(0,380);
              await sleep(350);
            }
            const meta=name=>document.querySelector(`meta[property="${name}"],meta[name="${name}"]`)?.content||'';
            const avatarEl=document.querySelector('[data-e2e="user-avatar"] img, img[class*="ImgAvatar"]');
            const channelAvatar=(avatarEl?.currentSrc||avatarEl?.src||meta('og:image')||'').startsWith('https://')?(avatarEl?.currentSrc||avatarEl?.src||meta('og:image')):'';
            const channelTitle=(document.querySelector('[data-e2e="user-title"]')?.innerText||meta('og:title')||document.title||'').replace(/\s*\(@[^)]+\).*$/,'').trim();
            const videos=[];
            const seen=new Set();
            const add=(rawUrl,rawTitle,description='',thumbnail='')=>{
              try{
                const u=new URL(rawUrl,location.href),h=u.hostname.toLowerCase();
                if(!(h==='tiktok.com'||h.endsWith('.tiktok.com')))return;
                let m=u.pathname.match(/^\/(@[^/]+)\/(?:video|photo)\/(\d+)/);
                let canonical='',vidId='';
                if(m){
                  canonical='https://www.tiktok.com/'+m[1]+'/video/'+m[2];
                  vidId=m[2];
                }else{
                  const m2=u.pathname.match(/^\/(?:video|photo)\/(\d+)/);
                  if(!m2||!profileHandle)return;
                  canonical='https://www.tiktok.com/@'+profileHandle+'/video/'+m2[1];
                  vidId=m2[1];
                }
                if(seen.has(canonical))return;
                let title=(rawTitle||'').replace(/\s+/g,' ').trim();
                if(isViewCount(title))title='';
                if(!title)title='TikTok video '+vidId;
                seen.add(canonical);
                videos.push({
                  id:vidId,
                  url:canonical,
                  title:title.slice(0,300),
                  description:(description||'').slice(0,2000),
                  thumbnail:(thumbnail||'').startsWith('https://')&&!/tiktok\.com\/api\/img\//i.test(thumbnail)?thumbnail:''
                });
              }catch{}
            };
            add(location.href,meta('og:title')||document.title,meta('og:description')||meta('description'),meta('og:image'));
            document.querySelectorAll('a[href]').forEach(a=>{
              if(videos.length>=100)return;
              const card=a.closest('[data-e2e="user-post-item"]')||a.parentElement;
              const img=a.querySelector('img')||card?.querySelector('img');
              const descEl=card?.querySelector('[data-e2e="user-post-item-desc"]');
              const candidates=[a.getAttribute('title'),a.getAttribute('aria-label'),descEl?.innerText,img?.alt,a.innerText];
              const chosen=candidates.map(x=>(x||'').replace(/\s+/g,' ').trim()).find(x=>x&&!isViewCount(x))||'';
              add(a.href,chosen,'',img?.currentSrc||img?.src||'');
            });
            return {channelTitle,channelAvatar,videos};
          })();
        }
      });
      if(res?.result)payload=res.result;
    }catch{}
  }
  if(!payload.videos?.length){
    const base=await resolveApiOrigin();
    if(base){
      try{
        const r=await fetch(base+'/api/tiktok/videos?url='+encodeURIComponent(channelUrl));
        const apiData=await r.json().catch(()=>null);
        if(r.ok&&apiData){
          if(apiData.videos?.length)payload.videos=apiData.videos;
          if(!payload.channelTitle&&apiData.channelTitle)payload.channelTitle=apiData.channelTitle;
          if(!payload.channelAvatar&&apiData.channelAvatar)payload.channelAvatar=apiData.channelAvatar;
        }
      }catch{}
    }
  }
  if(openedNew&&payload.videos?.length&&returnTabId!=null){
    try{await chrome.tabs.update(returnTabId,{active:true})}catch{}
  }
  return payload;
}
async function fetchTikTokChannelVideos(b,channelUrl,statusEl,quietEmpty=false){
  const reqKey=b.id+':tiktok:'+channelUrl;
  if(loadingChannelKey===reqKey)return;
  loadingChannelKey=reqKey;
  sessionFetchedTikTok.add(reqKey);
  if(statusEl)statusEl.textContent='Fetching videos from your TikTok account…';
  try{
    let payload;
    if(isExtension){
      payload=await fetchTikTokInExtension(channelUrl);
    }else{
      const res=await fetch('/api/tiktok/videos?url='+encodeURIComponent(channelUrl));
      payload=await res.json().catch(()=>({}));
      if(!res.ok)throw new Error(payload.error||'Could not fetch videos from that TikTok account.');
    }
    const incoming=Array.isArray(payload.videos)?payload.videos:[];
    b.videos=b.videos||{YouTube:[],TikTok:[]};
    const existing=Array.isArray(b.videos.TikTok)?b.videos.TikTok:[];
    const existingByUrl=new Map(existing.map(x=>[x.url,x]));
    const merged=[];
    const seen=new Set();
    incoming.forEach(item=>{
      if(!item||typeof item.url!=='string'||typeof item.title!=='string'||!linkOk(item.url,'TikTok'))return;
      const prev=existingByUrl.get(item.url)||{};
      merged.push({
        ...prev,
        id:item.id||prev.id||'',
        title:item.title.slice(0,300),
        url:item.url,
        description:(item.description||prev.description||'').slice(0,2000),
        published:item.published||prev.published||'',
        thumbnail:item.thumbnail||prev.thumbnail||''
      });
      seen.add(item.url);
    });
    existing.forEach(item=>{if(item&&item.url&&!seen.has(item.url))merged.push(item)});
    b.videos.TikTok=merged;
    b.fetchedChannelUrls=b.fetchedChannelUrls||{};
    b.fetchedChannelUrls.TikTok=channelUrl;
    if(payload.channelAvatar&&logoUrlOk(payload.channelAvatar)&&!b.channelLogos?.TikTok){
      b.channelLogos=b.channelLogos||{};
      b.channelLogos.TikTok=payload.channelAvatar;
    }
    save();
    if(view==='videos'&&brandId===b.id&&source==='TikTok'){
      videosScreen();
      if(incoming.length){
        notify('Fetched '+incoming.length+' TikTok video(s)'+(payload.channelTitle?' from '+payload.channelTitle:'')+'. Select any video below to repost on your social pages.');
      }else if(!quietEmpty){
        const msg=isExtension
          ?'No public videos were found on that TikTok tab yet. Scroll down on the TikTok tab so videos appear, or click "+ Add a video link" below.'
          :'No public videos were returned for that TikTok link yet. Check that the account is public and uses https://www.tiktok.com/@username, or paste a video link with "+ Add a video link".';
        notify(msg);
      }
    }
  }catch(e){
    if(b.fetchedChannelUrls?.TikTok!==channelUrl){
      b.fetchedChannelUrls=b.fetchedChannelUrls||{};
      b.fetchedChannelUrls.TikTok=channelUrl;
      save();
    }
    if(statusEl)statusEl.textContent=e?.message||'Could not load videos from TikTok.';
    if(!quietEmpty)notify(e?.message||'Could not load videos from TikTok.');
  }finally{
    if(loadingChannelKey===reqKey)loadingChannelKey=null;
  }
}
function waitForTabLoad(tabId,timeoutMs=11000){
  return new Promise(resolve=>{
    let done=false;
    const isReady=tab=>tab&&tab.status==='complete'&&typeof tab.url==='string'&&tab.url.startsWith('https://')&&!tab.pendingUrl;
    const finish=()=>{if(done)return;done=true;chrome.tabs.onUpdated.removeListener(onUpdated);clearTimeout(timer);resolve()};
    const onUpdated=(id,info,tab)=>{if(id===tabId&&info.status==='complete'&&isReady(tab))finish()};
    const timer=setTimeout(finish,timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId,tab=>{if(chrome.runtime.lastError||!tab||isReady(tab))finish()});
  });
}
function injectAndPastePost(platform,text){
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const norm=s=>(s||'').replace(/[\u2018\u2019]/g,"'").replace(/\s+/g,' ').trim();
  const isVisible=el=>{
    if(!el)return false;
    const r=el.getBoundingClientRect();
    return r.width>20&&r.height>20;
  };
  const findEditor=()=>{
    const selectors=[
      'textarea[name="xhpc_message_text"]',
      'textarea[name="xhpc_message"]',
      'div[aria-label*="Say something" i][contenteditable="true"]',
      'textarea[aria-label*="Say something" i]',
      'div[aria-placeholder*="Say something" i]',
      '[data-test-id*="share-box"] [contenteditable="true"]',
      'div[role="textbox"][aria-label*="Text editor" i]',
      '[role="dialog"] [role="textbox"][contenteditable="true"]',
      '[role="dialog"] div[contenteditable="true"]',
      'div[data-testid="tweetTextarea_0"][contenteditable="true"]',
      '.ql-editor[contenteditable="true"]',
      '[role="main"] [role="textbox"][contenteditable="true"]',
      '[role="textbox"][contenteditable="true"]',
      'div[aria-label*="Write a caption" i][contenteditable="true"]',
      'textarea[aria-label*="Write a caption" i]',
      'div[contenteditable="true"][aria-label*="mind" i]',
      'div[contenteditable="true"][aria-label*="post" i]',
      'div[contenteditable="true"][aria-label*="write" i]',
      'textarea[aria-label*="caption" i]',
      'div[aria-label*="caption" i][contenteditable="true"]',
      'textarea'
    ];
    for(const sel of selectors){
      const els=[...document.querySelectorAll(sel)].filter(isVisible);
      if(els.length)return els[0];
    }
    return null;
  };
  const clickComposerTrigger=()=>{
    if(platform==='X'){
      const postBtn=document.querySelector('[data-testid="SideNav_NewTweet_Button"]');
      if(isVisible(postBtn)){postBtn.click();return true}
    }
    if(platform==='Instagram'){
      const igCreate=[...document.querySelectorAll('a[href*="/create/"], [role="button"], button, a')].filter(isVisible).find(el=>{
        const lbl=norm(el.getAttribute('aria-label')||el.innerText||el.querySelector('svg[aria-label]')?.getAttribute('aria-label')||'');
        return /^(new post|create)$/i.test(lbl);
      });
      if(igCreate){igCreate.click();return true}
    }
    const root=document.querySelector('[role="main"]')||document.body;
    const candidates=[...root.querySelectorAll('[role="button"], button')].filter(isVisible);
    const triggers=/create post|create a post|what's on your mind|write something|write a post|share something|start a post|share an update|new post|make a post/i;
    for(const el of candidates){
      const label=norm(el.innerText||el.getAttribute('aria-label')||'');
      if(label&&label.length<90&&triggers.test(label)){el.click();return true}
    }
    return false;
  };
  const readEditor=el=>(el.tagName==='TEXTAREA'||el.tagName==='INPUT'?el.value:el.innerText)||'';
  const snippet=norm(text).slice(0,14);
  const hasInserted=el=>snippet&&norm(readEditor(el)).includes(snippet);
  return (async()=>{
    await sleep(900);
    let editor=findEditor();
    let clickedTrigger=false;
    for(let attempt=0;attempt<18&&!editor;attempt++){
      if(!clickedTrigger){
        clickedTrigger=clickComposerTrigger();
      }
      await sleep(300);
      editor=findEditor();
    }
    if(!editor)return {pasted:false,reason:'composer_not_found'};
    if(hasInserted(editor))return {pasted:true,reason:'already_filled'};
    editor.focus();
    editor.click();
    await sleep(120);
    if(editor.tagName==='TEXTAREA'||editor.tagName==='INPUT'){
      const proto=editor.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
      const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;
      if(setter)setter.call(editor,text);else editor.value=text;
      editor.dispatchEvent(new Event('input',{bubbles:true}));
      editor.dispatchEvent(new Event('change',{bubbles:true}));
      return {pasted:hasInserted(editor)};
    }
    try{
      const sel=window.getSelection();
      const range=document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand('insertText',false,text);
    }catch{}
    await sleep(150);
    if(!hasInserted(editor)){
      try{
        const dt=new DataTransfer();
        dt.setData('text/plain',text);
        editor.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));
      }catch{}
      await sleep(150);
    }
    if(!hasInserted(editor)){
      try{
        const dt=new DataTransfer();
        dt.setData('text/plain',text);
        editor.dispatchEvent(new InputEvent('beforeinput',{bubbles:true,cancelable:true,inputType:'insertFromPaste',data:text,dataTransfer:dt}));
        editor.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:text}));
      }catch{}
      await sleep(120);
    }
    return {pasted:hasInserted(editor)};
  })();
}
async function openAndPastePlatform(platform,text,videoUrl,destUrl,statusEl,active=true,preferShareComposer=false){
  const useSaved=destUrl&&destinationOk(destUrl,platform);
  const targetUrl=(useSaved&&!preferShareComposer)?destUrl:shareUrlFor(platform,text,videoUrl);
  if(isExtension){
    await copyText(text);
    if(statusEl)statusEl.textContent='Opening '+platform+' and pasting your post…';
    try{
      const tab=await chrome.tabs.create({url:targetUrl,active});
      if(tab.id!=null){
        await waitForTabLoad(tab.id);
        let results=await chrome.scripting.executeScript({target:{tabId:tab.id},func:injectAndPastePost,args:[platform,text]}).catch(()=>[]);
        let res=results?.[0]?.result;
        if(!res?.pasted){
          await new Promise(r=>setTimeout(r,650));
          results=await chrome.scripting.executeScript({target:{tabId:tab.id},func:injectAndPastePost,args:[platform,text]}).catch(()=>[]);
          res=results?.[0]?.result;
        }
        if(statusEl){
          statusEl.textContent=res?.pasted
            ?'Opened '+platform+' and pasted your post automatically!'
            :(platform==='Instagram'
              ?'Opened Instagram and copied your caption — select your clip/reel and press Ctrl+V (or Cmd+V) in the caption box.'
              :'Opened '+platform+' and copied your post to clipboard — click inside the post box and press Ctrl+V (or Cmd+V).');
        }
      }
      return true;
    }catch(e){
      if(statusEl)statusEl.textContent='Could not auto-paste on '+platform+': '+(e?.message||'open the tab and paste with Ctrl+V.');
      return false;
    }
  }
  const copyPromise=copyText(text);
  const opened=window.open(targetUrl,'_blank');
  if(opened){try{opened.opener=null}catch{}}
  const copied=await copyPromise;
  if(opened){
    if(statusEl){
      if(platform==='Facebook'){
        statusEl.textContent='Opened Facebook with your video link and copied your post to clipboard — click "Say something about this..." and press Ctrl+V (or Cmd+V) to paste your caption (or use the browser extension for automatic pasting).';
      }else if(platform==='Instagram'){
        statusEl.textContent='Opened Instagram and copied your caption — click Create (+), choose your video/reel, and press Ctrl+V (or Cmd+V).';
      }else if(!useSaved||preferShareComposer){
        statusEl.textContent='Opened '+platform+' post box with your post pre-filled (and copied to clipboard).';
      }else{
        statusEl.textContent='Opened '+platform+' page and copied your post to clipboard — click Start/Create post and press Ctrl+V (or Cmd+V).';
      }
    }
    return true;
  }
  if(statusEl)statusEl.textContent=(copied?'Copied post to clipboard, but your browser blocked the popup. ':'Your browser blocked the automatic popup. ')+'Click the '+platform+' button inside this card directly.';
  return false;
}
async function openChannel(url,platform,status){
  try {
    if(!linkOk(url,platform))throw new Error('The saved channel address is invalid. Edit and save it again.');
    if(isExtension){await chrome.tabs.create({url});status.textContent='Channel opened in a new browser tab. Your browser handles login.';return}
    status.textContent='Channel link is ready.';
  } catch(e){status.textContent='Could not open the channel: '+(e?.message||'Unknown error');}
}
const extensionFiles=['manifest.json','popup.html','popup.js','index.html','app.js','styles.css'];
let cachedExtensionBlobUrl=null;
function bindVerifiedExtensionZip(link){
  if(cachedExtensionBlobUrl){link.href=cachedExtensionBlobUrl;return}
  fetch('/api/extension.zip',{credentials:'same-origin'})
    .then(async res=>{
      if(!res.ok)return;
      const buf=await res.arrayBuffer();
      const bytes=new Uint8Array(buf);
      if(bytes.length<22||bytes[0]!==0x50||bytes[1]!==0x4b)return;
      cachedExtensionBlobUrl=URL.createObjectURL(new Blob([buf],{type:'application/zip'}));
      link.href=cachedExtensionBlobUrl;
    })
    .catch(()=>{});
}
function extensionDownloadControls(){
  let status=node('p',{class:'help','aria-live':'polite'});
  let downloadLink=node('a',{
    class:'btn',
    href:'/api/extension.zip',
    download:'scenering-marketer-extension.zip',
    text:'Download browser extension',
    on:{
      click:()=>{
        status.textContent='Downloading scenering-marketer-extension.zip… Unzip it, open edge://extensions or chrome://extensions, enable Developer mode, choose Load unpacked, and select the unzipped folder.';
      }
    }
  });
  bindVerifiedExtensionZip(downloadLink);
  return node('div',{},[node('div',{class:'actions'},[downloadLink,button('Manual setup instructions',()=>show('extensionInstall'),'btn secondary')]),status]);
}
function extensionInstallScreen(){
  let b=brand();breadcrumbs([['Brands',()=>show('home')],...(b?[[b.name,()=>show('brand')],['Social accounts',()=>show('accounts')]]:[]),['Extension setup']]);
  let v=$('view');v.replaceChildren(title('BROWSER EXTENSION','Set up the extension','Download and install the unpacked extension in Edge or Chrome.'));
  let zipBtn=node('a',{class:'btn',href:'/api/extension.zip',download:'scenering-marketer-extension.zip',text:'Download extension ZIP'});
  bindVerifiedExtensionZip(zipBtn);
  let card=node('div',{class:'card form-card'},[node('p',{text:'1. Download the extension ZIP package below and unzip it into a new folder (for example, Scenering-Marketer-Extension), or download the six individual files into a folder:'}),node('div',{class:'actions'},[zipBtn])]);
  let list=node('ul');extensionFiles.forEach(name=>list.append(node('li',{},[node('a',{href:'extension/'+name,download:name,text:name})])));
  card.append(list,node('p',{text:'2. Open edge://extensions or chrome://extensions, enable Developer mode, choose Load unpacked, and select the folder containing manifest.json.'}),node('p',{class:'help',text:'The app and extension have separate saved brand lists. No social accounts are connected automatically.'}),node('div',{class:'actions'},[button('Back',()=>show(b?'accounts':'home'),'btn secondary')]));v.append(card);
}
function accountInfo(b,p){let a=(b.accounts||{})[p];return typeof a==='string'?{name:a,url:''}:(a||{name:'',url:''})}
function savedDestinationsFor(b,p){
  const list=Array.isArray(b.savedDestinations?.[p])?b.savedDestinations[p]:[];
  const out=[],seen=new Set();
  const push=item=>{
    if(!item||typeof item.url!=='string'||!destinationOk(item.url,p))return;
    const key=item.url.toLowerCase();
    if(seen.has(key))return;
    seen.add(key);
    out.push({name:(item.name||item.url).trim(),url:item.url});
  };
  const cur=accountInfo(b,p);
  if(cur.url)push(cur);
  list.forEach(push);
  return out;
}
function isRememberedDestination(b,p,url){
  if(!url)return false;
  return savedDestinationsFor(b,p).some(x=>x.url.toLowerCase()===url.toLowerCase());
}
function rememberDestination(b,p,name,url){
  if(!destinationOk(url,p))return false;
  b.savedDestinations=b.savedDestinations||{};
  const list=savedDestinationsFor(b,p).filter(x=>x.url.toLowerCase()!==url.toLowerCase());
  const cleanName=(name||url).trim();
  list.unshift({name:cleanName,url});
  b.savedDestinations[p]=list.slice(0,25);
  b.accounts=b.accounts||{};
  b.accounts[p]={name:cleanName,url};
  return save();
}
function inferNameFromUrl(url,platform){
  try{
    const u=new URL(url);
    const parts=u.pathname.split('/').filter(Boolean);
    if(parts.length)return parts[parts.length-1].replace(/[-_]+/g,' ');
  }catch{}
  return platform+' page';
}
async function scanOpenSocialTabs(platform){
  if(!isExtension)return [];
  const hosts=platformHosts[platform]||[];
  const tabs=await chrome.tabs.query({});
  const matches=tabs.filter(t=>{
    try{const u=new URL(t.url);return u.protocol==='https:'&&hosts.some(h=>u.hostname===h||u.hostname.endsWith('.'+h))}catch{return false}
  });
  if(!matches.length)throw new Error('Open '+platform+' in a browser tab first, then click Scan open tab.');
  const all=[],seen=new Set();
  for(const tab of matches.slice(0,3)){
    try{
      const [res]=await chrome.scripting.executeScript({
        target:{tabId:tab.id},
        args:[platform,hosts],
        func:(plat,allowedHosts)=>{
          const excluded=new Set(['pages','login','watch','reel','reels','groups','marketplace','settings','help','notifications','messages','friends','events','gaming','search','share','stories','photo','photos','video','videos','home','home.php','index.php','profile.php','people','hashtag','ads','business','feed','jobs','mynetwork','explore','i','intent','compose']);
          const out=[],localSeen=new Set();
          const add=(name,href)=>{
            if(!href||out.length>=50)return;
            let u;try{u=new URL(href,location.href)}catch{return}
            if(u.protocol!=='https:'||!allowedHosts.some(h=>u.hostname===h||u.hostname.endsWith('.'+h)))return;
            const parts=u.pathname.split('/').filter(Boolean);
            let canonical='';
            if(plat==='Facebook'){
              if(u.pathname==='/profile.php'&&/^\d+$/.test(u.searchParams.get('id')||''))canonical='https://www.facebook.com/profile.php?id='+u.searchParams.get('id');
              else if(parts.length===1&&!excluded.has(parts[0].toLowerCase())&&/^[a-zA-Z0-9.]{3,}$/.test(parts[0]))canonical='https://www.facebook.com/'+parts[0];
              else if(parts[0]==='pages'&&parts.length===3&&/^\d+$/.test(parts[2]))canonical='https://www.facebook.com/pages/'+parts[1]+'/'+parts[2];
            }else if(plat==='LinkedIn'){
              if((parts[0]==='company'||parts[0]==='in'||parts[0]==='showcase')&&parts[1])canonical='https://www.linkedin.com/'+parts[0]+'/'+parts[1]+'/';
            }else if(plat==='Instagram'){
              if(parts.length===1&&!excluded.has(parts[0].toLowerCase())&&/^[a-zA-Z0-9._]{2,}$/.test(parts[0]))canonical='https://www.instagram.com/'+parts[0]+'/';
            }else if(plat==='X'){
              if(parts.length===1&&!excluded.has(parts[0].toLowerCase())&&/^[a-zA-Z0-9_]{2,}$/.test(parts[0]))canonical='https://x.com/'+parts[0];
            }
            if(!canonical||localSeen.has(canonical))return;
            const cleanName=(name||'').trim().replace(/\s+/g,' ');
            if(!cleanName||cleanName.length<2||cleanName.length>120)return;
            localSeen.add(canonical);
            out.push({name:cleanName,url:canonical});
          };
          add(document.title.replace(/\s*[|\-–].*$/,''),location.href);
          document.querySelectorAll('a[href]').forEach(a=>add(a.innerText||a.getAttribute('aria-label')||a.querySelector('img')?.alt||'',a.href));
          return out;
        }
      });
      (res?.result||[]).forEach(item=>{
        if(item&&destinationOk(item.url,platform)&&!seen.has(item.url)){seen.add(item.url);all.push(item)}
      });
    }catch{}
  }
  return all;
}
function save(){try{localStorage.setItem(key,JSON.stringify(data));return true}catch{notify('Could not save. Please check browser storage.');return false}}
function brand(){return data.brands.find(x=>x.id===brandId)}
function node(tag,opts={},children=[]){let el=document.createElement(tag);for(const [k,v] of Object.entries(opts)){if(k==='class')el.className=v;else if(k==='text')el.textContent=v;else if(k==='on')Object.entries(v).forEach(([e,f])=>el.addEventListener(e,f));else if(k==='checked')el.checked=v;else if(k==='disabled')el.disabled=v;else el.setAttribute(k,v)}for(const c of children)el.append(typeof c==='string'?document.createTextNode(c):c);return el}
function button(text,fn,cls='btn'){return node('button',{type:'button',class:cls,text,on:{click:fn}})}
function notify(text){let m=$('message');m.textContent=text;m.hidden=!text}
function title(eyebrow,heading,description,action){return node('div',{class:'hero'},[node('div',{},[node('div',{class:'eyebrow',text:eyebrow}),node('h1',{text:heading}),node('p',{text:description})]),...(action?[action]:[])])}
function breadcrumbs(items){let root=$('breadcrumbs');root.replaceChildren();items.forEach(([label,fn],i)=>{if(i)root.append('  /  ');root.append(fn?button(label,fn,''):document.createTextNode(label))})}
function show(name){view=name;notify('');render()}
function linkOk(value,platform){try{let u=new URL(value),host=u.hostname.toLowerCase();return ['https:'].includes(u.protocol)&&!u.username&&!u.password&&(platform==='YouTube'?(host==='youtube.com'||host.endsWith('.youtube.com')||host==='youtu.be'):(host==='tiktok.com'||host.endsWith('.tiktok.com')))}catch{return false}}
function field(label,value,placeholder,type='text'){let box=node('div',{class:'field'});let id='f-'+Math.random().toString(36).slice(2);let l=node('label',{for:id,text:label});let input=node(type==='textarea'?'textarea':'input',{id,placeholder,...(type==='textarea'?{rows:'4'}:{type})});input.value=value||'';box.append(l,input);return {box,input}}
function logoUrlOk(value){
  const v=(value||'').trim();
  if(!v)return false;
  if(/^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-zA-Z0-9+/=]+$/i.test(v))return v.length<200000;
  try{
    const u=new URL(v);
    return u.protocol==='https:'&&!u.username&&!u.password;
  }catch{return false}
}
function resizeLogoFile(file){
  return new Promise((resolve,reject)=>{
    if(!file||!file.type.startsWith('image/')){reject(new Error('Choose a PNG, JPG, or WebP image file.'));return}
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error('Could not read that image file.'));
    reader.onload=()=>{
      const img=new Image();
      img.onerror=()=>reject(new Error('Unsupported image format.'));
      img.onload=()=>{
        const size=128;
        const canvas=document.createElement('canvas');
        canvas.width=size;canvas.height=size;
        const ctx=canvas.getContext('2d');
        const scale=Math.max(size/img.width,size/img.height);
        const w=img.width*scale,h=img.height*scale;
        ctx.drawImage(img,(size-w)/2,(size-h)/2,w,h);
        resolve(canvas.toDataURL('image/png',0.9));
      };
      img.src=reader.result;
    };
    reader.readAsDataURL(file);
  });
}
function channelLogoBadge(b,p,cls='network-icon'){
  const fallback=p==='YouTube'?'▶':'♪';
  const wrap=node('span',{class:cls});
  const src=(b?.channelLogos||{})[p];
  if(src&&logoUrlOk(src)){
    const img=node('img',{class:'channel-logo-img',src,alt:p+' channel logo',referrerpolicy:'no-referrer'});
    img.onerror=()=>{wrap.replaceChildren(fallback)};
    wrap.append(img);
  }else{
    wrap.textContent=fallback;
  }
  return wrap;
}
function brandAvatarNode(b){
  const wrap=node('span',{class:'avatar'});
  const src=b?.channelLogos?.YouTube||b?.channelLogos?.TikTok||'';
  if(src&&logoUrlOk(src)){
    const img=node('img',{src,alt:b.name+' logo',referrerpolicy:'no-referrer'});
    img.onerror=()=>{wrap.replaceChildren((b.name||'S').slice(0,1).toUpperCase())};
    wrap.append(img);
  }else{
    wrap.textContent=(b?.name||'S').slice(0,1).toUpperCase();
  }
  return wrap;
}
function exportBrandsBackup(){
  const payload=JSON.stringify({version:2,exportedAt:new Date().toISOString(),brands:data.brands},null,2);
  const blob=new Blob([payload],{type:'application/json'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url;
  a.download='scenering-marketer-backup.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function settingsScreen(){
  breadcrumbs([['Brands',()=>show('home')],['Settings']]);
  const v=$('view');
  v.replaceChildren(title('APP SETTINGS','Gemini API key','Add your own key to generate AI content.'));
  let revealed=false;
  const savedHeading=node('strong'),savedDetail=node('p'),savedValue=node('code',{class:'key-saved-value'});
  const savedBox=node('div',{class:'key-status','aria-live':'polite'},[savedHeading,savedDetail,savedValue]);
  const status=node('p',{class:'key-feedback','aria-live':'polite'});
  const input=field('New or replacement Gemini API key','','Paste your Gemini API key','password');
  input.input.autocomplete='off';input.input.spellcheck=false;input.input.maxLength=512;
  const showInput=button('Show typed key',()=>{
    const visible=input.input.type==='password';input.input.type=visible?'text':'password';
    showInput.textContent=visible?'Hide typed key':'Show typed key';showInput.setAttribute('aria-pressed',String(visible));
  },'btn secondary sm');
  showInput.setAttribute('aria-pressed','false');
  const revealButton=button('Show saved key',()=>{revealed=!revealed;refreshSavedKey()},'btn secondary sm');
  const removeButton=button('Remove saved key',()=>{try{localStorage.removeItem('scenering-gemini-api-key');input.input.value='';revealed=false;refreshSavedKey();status.textContent='The saved key was removed from this browser.'}catch{status.textContent='Could not remove the key. Check browser storage settings.'}},'btn secondary');
  function refreshSavedKey(){
    try{
      const key=localStorage.getItem('scenering-gemini-api-key')||'';
      savedBox.dataset.state=key?'saved':'empty';
      savedHeading.textContent=key?'✓ API key saved':'No API key saved';
      savedDetail.textContent=key?'Saved in this browser. Its validity has not been checked with Gemini.':'Paste your Gemini API key below and select Save API key.';
      savedValue.textContent=key?(revealed?key:(key.length>4?'••••••••'+key.slice(-4):'••••')):'';
      savedValue.hidden=!key;
      revealButton.hidden=!key;removeButton.disabled=!key;
      revealButton.textContent=revealed?'Hide saved key':'Show saved key';
      revealButton.setAttribute('aria-pressed',String(revealed));
    }catch{
      savedBox.dataset.state='error';savedHeading.textContent='Browser storage unavailable';
      savedDetail.textContent='The saved key could not be read. Check browser storage settings.';
      savedValue.hidden=true;revealButton.hidden=true;removeButton.disabled=true;
    }
  }
  const help=node('p',{class:'help',text:'Saved only in this browser on this device, not in brand backups. The web app and browser extension have separate settings. When you generate a post, the key is sent to this app’s backend over HTTPS (or localhost) and then to Gemini. Anyone with access to this browser profile or its scripts may be able to read it.'});
  const form=node('form',{class:'card form-card'});
  form.append(savedBox,node('div',{class:'actions key-reveal-actions'},[revealButton]),input.box,node('div',{class:'actions key-reveal-actions'},[showInput]),help,node('div',{class:'actions'},[node('button',{type:'submit',class:'btn',text:'Save API key'}),removeButton,button('Back',()=>show('home'),'btn secondary')]),status);
  form.onsubmit=e=>{
    e.preventDefault();const value=input.input.value.trim();
    if(!value){status.textContent='Paste your Gemini API key first.';return}
    if(!/^[\x21-\x7e]+$/.test(value)||value.length>512){status.textContent='The key cannot contain spaces or line breaks.';return}
    try{localStorage.setItem('scenering-gemini-api-key',value);input.input.value='';input.input.type='password';showInput.textContent='Show typed key';showInput.setAttribute('aria-pressed','false');revealed=false;refreshSavedKey();status.textContent='Saved successfully. Generate a post to test whether Gemini accepts the key.'}catch{status.textContent='Could not save the key. Check browser storage settings.'}
  };
  refreshSavedKey();v.append(form);
}
function brandHome(){
  brandId=null;
  breadcrumbs([['Brands']]);
  let v=$('view');
  v.replaceChildren(title('VIDEO PROMOTION STUDIO','Scenering Marketer','Your brands: select a brand to manage its channels, channel logos, and social video posts.',button('+  Add brand',()=>show('add'))));
  if(!data.brands.length){
    v.append(node('div',{class:'empty'},[
      node('div',{class:'empty-icon',text:'▶'}),
      node('h2',{text:'Your brands start here'}),
      node('p',{text:'Add your first brand to connect your YouTube or TikTok channels, attach channel logos, and create SEO social posts.'}),
      button('+  Add your first brand',()=>show('add'))
    ]));
  }else{
    let grid=node('div',{class:'grid'});
    data.brands.forEach(b=>{
      const chCount=['YouTube','TikTok'].filter(p=>!!b.channels?.[p]).length;
      const vidCount=(b.videos?.YouTube?.length||0)+(b.videos?.TikTok?.length||0);
      const destCount=networks.filter(p=>savedDestinationsFor(b,p).length>0||!!accountInfo(b,p).url).length;
      const summaryParts=[
        chCount+' channel'+(chCount===1?'':'s'),
        vidCount+' video'+(vidCount===1?'':'s'),
        destCount+' of 4 social pages'
      ].join(' · ');
      let content=node('button',{type:'button',class:'card brand-card',on:{click:()=>{brandId=b.id;show('brand')}}},[
        brandAvatarNode(b),
        node('span',{class:'brand-card-meta'},[node('strong',{text:b.name}),node('small',{text:summaryParts})]),
        node('span',{class:'arrow',text:'Open →'})
      ]);
      grid.append(content);
    });
    v.append(grid);
  }
  let importInput=node('input',{type:'file',accept:'application/json,.json',class:'file-input-hidden','aria-label':'Import brands backup file'});
  importInput.onchange=async()=>{
    const file=importInput.files?.[0];
    if(!file)return;
    try{
      const txt=await file.text();
      const parsed=JSON.parse(txt);
      const list=Array.isArray(parsed?.brands)?parsed.brands:(Array.isArray(parsed)?parsed:null);
      if(!list)throw new Error('Backup file does not contain brands.');
      const existingNames=new Set(data.brands.map(x=>x.name.toLowerCase()));
      let added=0;
      list.forEach(item=>{
        if(!item||typeof item.name!=='string'||!item.name.trim())return;
        if(existingNames.has(item.name.trim().toLowerCase()))return;
        existingNames.add(item.name.trim().toLowerCase());
        data.brands.push({...item,id:item.id||('brand-'+Date.now()+'-'+Math.random().toString(36).slice(2))});
        added++;
      });
      if(save()){brandHome();notify(added?'Imported '+added+' brand(s) from backup.':'No new brands were imported (matching brand names already exist).')}
    }catch(err){notify(err?.message||'Could not read that backup JSON file.')}
    importInput.value='';
  };
  let bar=node('div',{class:'workspace-bar'},[
    node('span',{class:'muted',text:'Transfer or back up your brands, channel logos, templates, and saved social pages:'}),
    node('div',{class:'actions',style:'margin-top:0'},[
      ...(data.brands.length?[button('Export backup',exportBrandsBackup,'btn secondary sm')]:[]),
      button('Import backup',()=>importInput.click(),'btn secondary sm'),
      importInput
    ])
  ]);
  v.append(bar);
}
function addBrand(){
  breadcrumbs([['Brands',()=>show('home')],['Add brand']]);
  let v=$('view');
  v.replaceChildren(title('ADD A BRAND','Create a brand','Give this brand a name. You can set up its video channels and channel logos next.'));
  let form=node('form',{class:'card form-card'});
  let f=field('Brand name','','e.g. Scenering');
  let error=node('p',{class:'help','aria-live':'polite'});
  form.append(f.box,node('div',{class:'actions'},[node('button',{class:'btn',type:'submit',text:'Create brand'}),button('Cancel',()=>show('home'),'btn secondary')]),error);
  form.onsubmit=e=>{
    e.preventDefault();
    let name=f.input.value.trim();
    if(!name){error.textContent='Please enter a brand name.';return}
    if(data.brands.some(b=>b.name.toLowerCase()===name.toLowerCase())){error.textContent='A brand with that name already exists.';return}
    let b={id:(globalThis.crypto?.randomUUID?.()||'brand-'+Date.now()+'-'+Math.random().toString(36).slice(2)),name,channels:{},channelLogos:{},videos:{YouTube:[],TikTok:[]},accounts:{},templates:{}};
    data.brands.push(b);
    if(save()){brandId=b.id;show('brand');notify('Brand created. Add your channels and logos below.')}
  };
  v.append(form);
}
function brandScreen(){
  let b=brand();
  if(!b){show('home');return}
  breadcrumbs([['Brands',()=>show('home')],[b.name]]);
  let v=$('view');
  v.replaceChildren(title('BRAND SETUP',b.name,'Add your YouTube or TikTok channel links and channel logos here. Save them, then open a channel below to load its videos.'));
  v.append(node('div',{class:'section-label',text:'YOUR VIDEO CHANNELS & LOGOS'}));
  let setup=node('div',{class:'card'}),fields={};
  ['YouTube','TikTok'].forEach(p=>{
    const block=node('div',{class:'channel-setup-block'});
    block.append(node('div',{class:'channel-setup-head'},[node('h3',{text:p+' channel'})]));
    const urlField=field(p+' channel URL',b.channels[p]||'',p==='YouTube'?'https://www.youtube.com/@yourchannel':'https://www.tiktok.com/@yourprofile','url');
    const savedLogo=(b.channelLogos||{})[p]||'';
    const logoPreview=node('div',{class:'logo-preview-thumb'});
    const renderPreview=val=>{
      logoPreview.replaceChildren();
      if(val&&logoUrlOk(val)){
        const img=node('img',{src:val,alt:p+' logo preview',referrerpolicy:'no-referrer'});
        img.onerror=()=>{logoPreview.replaceChildren(p==='YouTube'?'▶':'♪')};
        logoPreview.append(img);
      }else{
        logoPreview.textContent=p==='YouTube'?'▶':'♪';
      }
    };
    renderPreview(savedLogo);
    const logoField=field(p+' channel logo (image URL or upload)',savedLogo,'https://... or click Upload logo image');
    const fileInput=node('input',{type:'file',accept:'image/*',class:'file-input-hidden','aria-label':'Upload '+p+' channel logo'});
    const uploadBtn=button('Upload logo',()=>fileInput.click(),'btn secondary sm');
    const clearBtn=button('Clear',()=>{logoField.input.value='';renderPreview('')},'btn secondary sm');
    logoField.input.addEventListener('input',()=>renderPreview(logoField.input.value.trim()));
    fileInput.onchange=async()=>{
      const file=fileInput.files?.[0];
      if(!file)return;
      try{
        const dataUrl=await resizeLogoFile(file);
        logoField.input.value=dataUrl;
        renderPreview(dataUrl);
        feedback.textContent=p+' logo loaded. Click Save channels & logos to keep it.';
      }catch(err){feedback.textContent=err?.message||'Could not load image.'}
      fileInput.value='';
    };
    const logoRow=node('div',{class:'logo-preview-row'},[logoPreview,node('div',{class:'flex-grow'},[logoField.input]),uploadBtn,clearBtn,fileInput]);
    logoField.box.replaceChildren(logoField.box.querySelector('label'),logoRow,node('p',{class:'help',text:'Shown inside the '+p+' channel button below. YouTube logos also auto-fill when videos are fetched.'}));
    fields[p]={url:urlField,logo:logoField};
    block.append(urlField.box,logoField.box);
    setup.append(block);
  });
  let feedback=node('p',{class:'help','aria-live':'polite'});
  setup.append(
    node('p',{class:'help',text:'You can save one channel now and add the other later. Open your saved channel below to load its videos.'}),
    node('div',{class:'actions'},[
      button('Save channels & logos',()=>{
        for(const p of ['YouTube','TikTok']){
          let value=normalizeUrl(fields[p].url.input.value);
          if(value&&!linkOk(value,p)){feedback.textContent='Please enter a valid HTTPS '+p+' channel URL.';return}
          let logoVal=fields[p].logo.input.value.trim();
          if(logoVal&&!logoUrlOk(logoVal)){feedback.textContent='Please enter a valid HTTPS image URL or upload an image file for '+p+' logo.';return}
        }
        b.channelLogos=b.channelLogos||{};
        for(const p of ['YouTube','TikTok']){
          let value=normalizeUrl(fields[p].url.input.value);
          if(value){
            if(b.channels[p]!==value&&b.fetchedChannelUrls)delete b.fetchedChannelUrls[p];
            b.channels[p]=value;
            fields[p].url.input.value=value;
          }else{
            delete b.channels[p];
            if(b.fetchedChannelUrls)delete b.fetchedChannelUrls[p];
          }
          let logoVal=fields[p].logo.input.value.trim();
          if(logoVal)b.channelLogos[p]=logoVal;
          else delete b.channelLogos[p];
        }
        if(save()){brandScreen();notify('Channels and channel logos saved.')}
      })
    ]),
    feedback
  );
  v.append(setup,node('div',{class:'section-label',text:'OPEN A SAVED CHANNEL'}));
  let grid=node('div',{class:'grid'});
  ['YouTube','TikTok'].forEach(p=>{
    let value=b.channels[p],vidCount=((b.videos||{})[p]||[]).length;
    grid.append(node('button',{class:'channel',type:'button',disabled:!value,on:{click:()=>{if(!value)return;source=p;show('videos')}}},[
      channelLogoBadge(b,p,'network-icon'),
      node('span',{style:'min-width:0'},[node('strong',{text:p}),node('small',{text:value||'Save a channel link above first'})]),
      node('span',{class:value?'status':'arrow',text:value?(vidCount?'Open ('+vidCount+') →':'Open →'):'Not added'})
    ]));
  });
  v.append(grid,node('div',{class:'section-label',text:'DESTINATION ACCOUNTS'}));
  let readyCount=networks.filter(p=>savedDestinationsFor(b,p).length>0||!!accountInfo(b,p).url).length;
  let card=node('div',{class:'card'},[node('div',{class:'card-head'},[node('span',{class:'network-icon',text:'↗'}),node('div',{},[node('h2',{text:'Social accounts & pages'}),node('p',{text:readyCount?readyCount+' of 4 platforms remembered for '+b.name+'.':'Keep destination details separate for this brand.'})]),button('Set up',()=>show('accounts'),'btn secondary')])]);
  v.append(card,node('div',{class:'section-label',text:'POST TEMPLATES'}),node('div',{class:'card'},[node('div',{class:'card-head'},[node('span',{class:'network-icon',text:'✎'}),node('div',{},[node('h2',{text:'Messages for this brand'}),node('p',{text:'Choose how posts are suggested on each platform.'})]),button('Edit',()=>show('templates'),'btn secondary')])]));
  v.append(node('div',{class:'section-label',text:'BRAND SETTINGS'}));
  let renameInput=node('input',{type:'text',value:b.name,'aria-label':'Brand name'});
  let settingsMsg=node('p',{class:'help','aria-live':'polite'});
  let confirmDeleteBtn=button('Confirm delete',()=>{
    data.brands=data.brands.filter(x=>x.id!==b.id);
    if(save()){brandId=null;show('home');notify('Deleted brand "'+b.name+'".')}
  },'btn danger sm');
  confirmDeleteBtn.hidden=true;
  let cancelDeleteBtn=button('Cancel',()=>{confirmDeleteBtn.hidden=true;cancelDeleteBtn.hidden=true;deleteStartBtn.hidden=false},'btn secondary sm');
  cancelDeleteBtn.hidden=true;
  let deleteStartBtn=button('Delete brand',()=>{deleteStartBtn.hidden=true;confirmDeleteBtn.hidden=false;cancelDeleteBtn.hidden=false},'btn danger sm');
  let settingsCard=node('div',{class:'card'},[
    node('div',{class:'inline-row'},[
      node('div',{class:'flex-grow'},[renameInput]),
      button('Rename brand',()=>{
        const next=renameInput.value.trim();
        if(!next){settingsMsg.textContent='Enter a brand name.';return}
        if(data.brands.some(x=>x.id!==b.id&&x.name.toLowerCase()===next.toLowerCase())){settingsMsg.textContent='Another brand already uses that name.';return}
        b.name=next;
        if(save()){brandScreen();notify('Brand renamed to '+next+'.')}
      },'btn secondary sm'),
      deleteStartBtn,
      confirmDeleteBtn,
      cancelDeleteBtn
    ]),
    settingsMsg
  ]);
  v.append(settingsCard);
}
function channelScreen(){
  let b=brand();
  breadcrumbs([['Brands',()=>show('home')],[b.name,()=>show('brand')],[source]]);
  let v=$('view');
  v.replaceChildren(title('VIDEO CHANNEL','Add '+source,'Save the channel or profile URL for this brand.'));
  let form=node('form',{class:'card form-card'});
  let f=field(source+' channel URL',b.channels[source]||'',source==='YouTube'?'https://www.youtube.com/@yourchannel':'https://www.tiktok.com/@yourprofile','url'),err=node('p',{class:'help','aria-live':'polite'});
  form.append(f.box,node('div',{class:'actions'},[node('button',{class:'btn',type:'submit',text:'Save channel'}),button('Cancel',()=>show('brand'),'btn secondary')]),err);
  form.onsubmit=e=>{
    e.preventDefault();
    let u=normalizeUrl(f.input.value);
    if(!linkOk(u,source)){err.textContent='Please enter a valid HTTPS '+source+' URL.';return}
    if(b.channels[source]!==u&&b.fetchedChannelUrls)delete b.fetchedChannelUrls[source];
    b.channels[source]=u;
    if(save())show('brand');
  };
  v.append(form);
}
function videosScreen(){
  let b=brand();
  if(!b){show('home');return}
  breadcrumbs([['Brands',()=>show('home')],[b.name,()=>show('brand')],[source]]);
  let v=$('view');
  v.replaceChildren(title('CHOOSE A VIDEO',source+' videos','Select a video from your channel to auto-fill and repost it on your social pages.',button('Edit channels & logos',()=>show('brand'),'btn secondary')));
  let url=b.channels[source];
  let canFetchYouTube=source==='YouTube';
  let instructions=canFetchYouTube
    ?'Linked channel: '+url+'. Videos are fetched automatically from your channel — click any video below to repost it on your social pages.'
    :'Linked TikTok account: '+url+'. Click "Fetch TikTok videos" below to load videos from your account, or click "+ Add a video link" to paste any TikTok video URL.';
  let openStatus=node('p',{class:'help','aria-live':'polite'});
  let actionBar=node('div',{class:'actions'});
  let list=(b.videos||{})[source]||[];
  if(canFetchYouTube){
    actionBar.append(button(b.fetchedChannelUrls?.YouTube===url?'Refresh channel videos':'Fetch channel videos',()=>fetchYouTubeChannelVideos(b,url,openStatus)));
  }else{
    actionBar.append(button(list.length?'Refresh TikTok videos':'Fetch TikTok videos',()=>fetchTikTokChannelVideos(b,url,openStatus,false)));
  }
  let openChannelBtn;
  if(isExtension){
    openChannelBtn=button('',()=>openChannel(url,source,openStatus),'btn secondary');
  }else{
    openChannelBtn=node('a',{class:'btn secondary',href:url,target:'_blank',rel:'noopener noreferrer'});
  }
  const hasLogo=logoUrlOk((b.channelLogos||{})[source]);
  if(hasLogo){
    const img=node('img',{class:'btn-logo-img',src:b.channelLogos[source],alt:'',referrerpolicy:'no-referrer'});
    img.onerror=()=>img.remove();
    openChannelBtn.append(img);
  }
  openChannelBtn.append('Open '+source+' channel ↗');
  actionBar.append(openChannelBtn);
  if(!canFetchYouTube)actionBar.append(button('How to import videos',()=>show('importHelp'),'btn secondary'));
  actionBar.append(button('+  Add a video link',()=>show('addVideo'),'btn secondary'));
  v.append(node('div',{class:'note',text:instructions}),actionBar,openStatus);
  v.append(node('div',{class:'section-label',text:'YOUR VIDEOS'}));
  if(canFetchYouTube&&b.fetchedChannelUrls?.YouTube!==url){fetchYouTubeChannelVideos(b,url,openStatus)}
  const tkSessionKey=b.id+':tiktok:'+url;
  if(!canFetchYouTube&&!sessionFetchedTikTok.has(tkSessionKey)&&(b.fetchedChannelUrls?.TikTok!==url||!list.length)){
    fetchTikTokChannelVideos(b,url,openStatus,!isExtension);
  }
  if(!list.length){
    v.append(node('div',{class:'empty'},[
      node('div',{class:'empty-icon',text:canFetchYouTube?'▶':'♪'}),
      node('h2',{text:canFetchYouTube?'No videos loaded yet':'No TikTok videos loaded yet'}),
      node('p',{text:canFetchYouTube?'Click Fetch channel videos above to load videos from your YouTube channel, or add a video link manually.':'Click Fetch TikTok videos above to load videos from your TikTok account link, or click + Add a video link and paste any TikTok video URL.'})
    ]));
    return;
  }
  let searchBox=node('input',{type:'search',class:'video-search',placeholder:'Search loaded videos by title…','aria-label':'Search loaded videos'});
  let countLabel=node('span',{class:'video-count',text:list.length+' video'+(list.length===1?'':'s')});
  let box=node('div',{class:'video-list'});
  const renderVideoRows=(q='')=>{
    const query=q.trim().toLowerCase();
    const filtered=query?list.filter(item=>(item.title||'').toLowerCase().includes(query)||(item.url||'').toLowerCase().includes(query)):list;
    countLabel.textContent=query?(filtered.length+' of '+list.length+' matching'):(list.length+' video'+(list.length===1?'':'s'));
    box.replaceChildren();
    if(!filtered.length){
      box.append(node('p',{class:'muted',text:'No videos match "'+q+'".'}));
      return;
    }
    filtered.forEach(item=>{
      let media;
      if(item.thumbnail){
        const img=node('img',{class:'video-thumb',src:item.thumbnail,alt:'',loading:'lazy',referrerpolicy:'no-referrer'});
        img.onerror=()=>{img.replaceWith(node('span',{class:'play',text:canFetchYouTube?'▶':'♪'}))};
        media=img;
      }else{
        media=node('span',{class:'play',text:canFetchYouTube?'▶':'♪'});
      }
      let sub=item.url+(item.published?' · '+String(item.published).slice(0,10):'');
      box.append(node('button',{class:'video',type:'button',on:{click:()=>{video=item;show('social')}}},[
        media,
        node('span',{class:'video-meta'},[node('strong',{text:item.title}),node('small',{text:sub})]),
        node('span',{class:'status',text:'Select & repost →'})
      ]));
    });
  };
  searchBox.addEventListener('input',()=>renderVideoRows(searchBox.value));
  renderVideoRows();
  v.append(node('div',{class:'video-toolbar'},[searchBox,countLabel]),box);
}
function importHelpScreen(){let b=brand();breadcrumbs([['Brands',()=>show('home')],[b.name,()=>show('brand')],[source,()=>show('videos')],['Import help']]);let v=$('view');v.replaceChildren(title('VIDEO IMPORT','How to import videos','The browser extension reads video links only when you ask it to.'));let card=node('div',{class:'card form-card'},[node('p',{text:'1. Download the browser extension below, unzip it, open edge://extensions or chrome://extensions, enable Developer mode, and choose Load unpacked.'}),node('p',{text:'2. Open Scenering Marketer from the extension and create or import your brand there.'}),node('p',{text:'3. Open your YouTube or TikTok channel, scroll to show your videos, and click the extension icon. Choose Import visible videos.'}),node('p',{text:'4. In the app that opens, select the brand and confirm Import videos. You can also add a video link manually.'})]);let actions=node('div',{class:'actions'});if(!isExtension)actions.append(extensionDownloadControls());actions.append(button('Back to videos',()=>show('videos'),'btn secondary'));card.append(actions);v.append(card)}
function addVideo(){
  let b=brand();
  breadcrumbs([['Brands',()=>show('home')],[b.name,()=>show('brand')],[source,()=>show('videos')],['Add video']]);
  let v=$('view');
  v.replaceChildren(title('ADD VIDEO','Add a '+source+' video link','Paste a '+source+' video link and click Auto-fill from link to load its title & thumbnail automatically.'));
  let form=node('form',{class:'card form-card'}),u=field('Video URL','','https://','url'),t=field('Video title (or leave blank to auto-fill)','','Video title'),d=field('Description (optional)','','Add a short description','textarea'),err=node('p',{class:'help','aria-live':'polite'});
  let detectedThumb='';
  const lookupVideoMeta=async rawUrl=>{
    const url=normalizeUrl(rawUrl);
    if(!linkOk(url,source))throw new Error('Enter a valid '+source+' video link first.');
    let payload;
    if(isExtension){
      const base=await resolveApiOrigin();
      if(base&&source==='TikTok'){
        const r=await fetch(base+'/api/tiktok/videos?url='+encodeURIComponent(url));
        payload=await r.json().catch(()=>({}));
      }
      if(!payload?.videos?.[0]?.title){
        const oembedUrl=source==='YouTube'
          ?'https://www.youtube.com/oembed?url='+encodeURIComponent(url)+'&format=json'
          :'https://www.tiktok.com/oembed?url='+encodeURIComponent(url);
        const r=await fetch(oembedUrl);
        if(!r.ok)throw new Error('Could not auto-fill from that '+source+' link. Enter a title manually.');
        const info=await r.json();
        payload={videos:[{url,title:info.title||'',thumbnail:info.thumbnail_url||''}]};
      }
    }else{
      const endpoint=source==='YouTube'?'/api/youtube/videos':'/api/tiktok/videos';
      const r=await fetch(endpoint+'?url='+encodeURIComponent(url));
      payload=await r.json().catch(()=>({}));
      if(!r.ok)throw new Error(payload.error||'Could not auto-fill from that '+source+' link.');
    }
    const found=payload?.videos?.[0];
    if(!found||!found.title)throw new Error('No video details found for that link. Enter a title manually.');
    if(found.url&&linkOk(found.url,source))u.input.value=found.url;
    t.input.value=found.title;
    if(found.thumbnail)detectedThumb=found.thumbnail;
    err.textContent='Loaded title and thumbnail from '+source+'.';
    return found;
  };
  let autoFillBtn=button('Auto-fill from link',async()=>{
    autoFillBtn.disabled=true;
    err.textContent='Fetching details from '+source+'…';
    try{await lookupVideoMeta(u.input.value)}catch(e){err.textContent=e?.message||'Could not load video details.'}
    finally{autoFillBtn.disabled=false}
  },'btn secondary sm');
  let urlRow=node('div',{class:'inline-row'},[u.input,autoFillBtn]);
  u.box.replaceChildren(u.box.querySelector('label'),urlRow);
  form.append(u.box,t.box,d.box,node('div',{class:'actions'},[node('button',{class:'btn',type:'submit',text:'Add video'}),button('Cancel',()=>show('videos'),'btn secondary')]),err);
  form.onsubmit=async e=>{
    e.preventDefault();
    let url=normalizeUrl(u.input.value),name=t.input.value.trim();
    if(!linkOk(url,source)){err.textContent='Enter a valid '+source+' video link.';return}
    if(!name){
      try{
        const found=await lookupVideoMeta(url);
        url=u.input.value.trim()||url;
        name=found.title;
      }catch(ex){err.textContent=ex?.message||'Please enter a video title.';return}
    }
    b.videos[source]=b.videos[source]||[];
    b.videos[source].unshift({url,title:name,description:d.input.value.trim(),thumbnail:detectedThumb});
    if(save())show('videos');
  };
  v.append(form);
}
function accountsScreen(){
  let b=brand();
  if(!b){show('home');return}
  breadcrumbs([['Brands',()=>show('home')],[b.name,()=>show('brand')],['Social accounts']]);
  let v=$('view');
  v.replaceChildren(title('DESTINATION SETUP','Social accounts','Remember your Page or profile URLs per platform for '+b.name+', or search across all 4 platforms to find the right Page.'));
  let extCard=node('div',{class:'card',style:'margin-bottom:16px'});
  extCard.append(node('h2',{text:isExtension?'Auto-find your social Pages':'Browser extension for automatic page opening & pasting'}),node('p',{class:'muted',text:isExtension?'Open any social network, log in if needed, then scan open tabs on the Social posts screen—or open your Facebook Pages list directly below.':'Install the browser extension so Scenering Marketer can scan your open tabs for Pages, open your social pages, and paste your post content automatically.'}));
  let fbActions=node('div',{class:'actions'});
  if(isExtension)fbActions.append(button('Open Facebook Pages',async()=>{try{let tab=await chrome.tabs.create({url:'https://www.facebook.com/pages/?category=your_pages'});if(tab.id!=null)await chrome.storage.session.set({facebookSetupTabId:tab.id})}catch(e){notify('Could not open Facebook: '+(e?.message||'Unknown error'))}}));
  else fbActions.append(extensionDownloadControls());
  extCard.append(fbActions);
  v.append(extCard);
  let form=node('form',{class:'card form-card'}),fields={};
  networks.forEach(p=>{
    const group=node('div',{class:'account-group'});
    group.append(node('div',{class:'account-group-title',text:p}));
    let a=accountInfo(b,p),savedList=savedDestinationsFor(b,p),name=field(p+' account or Page name (optional)',a.name,p==='Facebook'?'e.g. Scenering':'Account or Page name'),url=field(p+' Page or profile URL (optional)',a.url,'https://','url');
    fields[p]={name,url};
    if(savedList.length){
      let savedSelect=node('select',{'aria-label':'Remembered '+p+' pages'});
      savedSelect.append(node('option',{value:'',text:'Remembered '+p+' pages ('+savedList.length+')…'}));
      savedList.forEach(item=>savedSelect.append(node('option',{value:item.url,text:item.name+' — '+item.url})));
      savedSelect.onchange=()=>{const chosen=savedList.find(x=>x.url===savedSelect.value);if(chosen){name.input.value=chosen.name;url.input.value=chosen.url}};
      group.append(node('div',{class:'field',style:'margin-top:8px'},[node('label',{text:'Remembered '+p+' pages for '+b.name}),savedSelect]));
    }
    let findLink=node('a',{class:'btn secondary sm',href:platformSearchUrl(p,a.name||b.name),target:'_blank',rel:'noopener noreferrer',text:'Search '+p+' ↗'});
    name.input.addEventListener('input',()=>{findLink.href=platformSearchUrl(p,name.input.value.trim()||b.name)});
    let urlRow=node('div',{class:'inline-row'},[url.input,findLink]);
    url.box.replaceChildren(url.box.querySelector('label'),urlRow);
    group.append(name.box,url.box);
    form.append(group);
  });
  let err=node('p',{class:'help','aria-live':'polite'});
  form.append(node('div',{class:'actions'},[node('button',{type:'submit',class:'btn',text:'Save & remember pages'}),button('Back',()=>show('brand'),'btn secondary')]),err);
  form.onsubmit=e=>{
    e.preventDefault();
    for(const p of networks){let u=normalizeUrl(fields[p].url.input.value);if(u&&!destinationOk(u,p)){err.textContent='Enter a valid HTTPS '+p+' profile or Page link.';return}}
    networks.forEach(p=>{const u=normalizeUrl(fields[p].url.input.value),nm=fields[p].name.input.value.trim();if(u)rememberDestination(b,p,nm||inferNameFromUrl(u,p),u);else b.accounts[p]={name:nm,url:''}});
    if(save()){show('brand');notify('Saved remembered social pages for '+b.name+'.')}
  };
  v.append(form);
}
function templatesScreen(){let b=brand();if(!b){show('home');return}breadcrumbs([['Brands',()=>show('home')],[b.name,()=>show('brand')],['Templates']]);let v=$('view');v.replaceChildren(title('BRAND TEMPLATES','Post suggestions','Create a clean, concise starting format for each platform.'));v.append(node('div',{class:'note',text:'Use {title}, {summary}, {url}, and {hashtags} to keep posts crisp and uncluttered. Templates are saved separately for this brand.'}));let form=node('form',{class:'card form-card'}),fields={};networks.forEach(p=>{fields[p]=field(p+' template',(b.templates||{})[p]??defaults[p],'','textarea');form.append(fields[p].box)});let defaultTags=field('Default brand hashtags (optional)',b.defaultHashtags||'','e.g. #Scenering #VideoMarketing');form.append(defaultTags.box,node('div',{class:'actions'},[node('button',{type:'submit',class:'btn',text:'Save templates'}),button('Back',()=>show('brand'),'btn secondary')]));form.onsubmit=e=>{e.preventDefault();b.templates={};networks.forEach(p=>b.templates[p]=fields[p].input.value);b.defaultHashtags=defaultTags.input.value.trim();if(save()){show('brand');notify('Templates saved for '+b.name+'.')}};v.append(form)}
function socialScreen(){let b=brand();if(!b||!video){show(b?'videos':'home');return}breadcrumbs([['Brands',()=>show('home')],[b.name,()=>show('brand')],[source,()=>show('videos')],['Social posts']]);let v=$('view');v.replaceChildren(title('AUTO-FILL & REPOST','Repost video to social pages',isExtension?'Follow steps 1–3 below to generate SEO copy, pick your remembered pages, and auto-paste across every selected platform.':'Follow steps 1–3 below to generate SEO copy, pick your remembered pages, and open pre-filled posts across your selected platforms.',button('Change video',()=>show('videos'),'btn secondary')));let thumb=video.thumbnail?node('img',{class:'video-thumb',src:video.thumbnail,alt:'',referrerpolicy:'no-referrer'}):channelLogoBadge(b,source,'play');v.append(node('div',{class:'card'},[node('div',{class:'card-head'},[thumb,node('div',{},[node('h2',{text:video.title}),node('a',{class:'summary-link',href:video.url,target:'_blank',rel:'noopener noreferrer',text:video.url})])])]));let step1=node('span',{class:'active',text:'1. Generate SEO copy & tags'}),step2=node('span',{text:'2. Pick destination pages'}),step3=node('span',{text:'3. Open & post in order'});const setActiveStep=n=>{[step1,step2,step3].forEach((el,idx)=>{el.className=(idx+1===n)?'active':''})};v.append(node('div',{class:'steps'},[step1,step2,step3]));let controls={};let savedDraft=(b.drafts||{})[video.url]||{};const toneOptions=[
  ['warm, personal, and conversational','Warm & personal (attracts comments & likes)'],
  ['friendly, helpful, and educational','Helpful & educational (high saves & shares)'],
  ['storytelling, authentic, and behind-the-scenes','Storytelling & authentic'],
  ['curious, punchy, and discussion-focused','Curious & discussion-focused']
];let toneSelect=node('select',{'aria-label':'AI post tone'});toneOptions.forEach(([val,txt])=>{const opt=node('option',{value:val,text:txt});if(b.aiTone===val)opt.selected=true;toneSelect.append(opt)});toneSelect.onchange=()=>{b.aiTone=toneSelect.value;save()};let aiStatus=node('p',{class:'help','aria-live':'polite'});let generateAllBtn=button('Generate SEO posts, hashtags & comments with Gemini',async()=>{const checked=networks.filter(p=>controls[p]?.check.checked);const targets=checked.length?checked:networks;generateAllBtn.disabled=true;aiStatus.textContent='Writing SEO-friendly, personal posts and ranking hashtags for '+targets.join(', ')+'…';try{const generated=await generateSocialWithGemini({brandName:b.name,source,video:{title:video.title,url:video.url,description:video.description||''},platforms:targets,tone:toneSelect.value});let updatedCount=0;targets.forEach(p=>{const g=generated[p];if(!g||!controls[p])return;controls[p].applyGenerated(g);updatedCount++});let draft={};networks.forEach(p=>draft[p]={selected:controls[p].check.checked,text:controls[p].text.value,tags:controls[p].tags.value,comment:controls[p].comment.value});b.drafts=b.drafts||{};b.drafts[video.url]=draft;save();if(updatedCount)setActiveStep(2);aiStatus.textContent=updatedCount?'Generated SEO posts, ranking hashtags, and engagement comments for '+targets.join(', ')+'. Review or open your platforms below.':'No posts were returned. Please try again.'}catch(e){aiStatus.textContent=e?.message||'Could not generate copy with Gemini.'}finally{generateAllBtn.disabled=false}});let aiCard=node('div',{class:'card ai-box'},[node('h2',{text:'Gemini AI post & hashtag writer'}),node('p',{class:'muted',text:'Create concise, SEO-friendly posts, platform hashtags, and a conversation-starter comment tailored to attract comments and likes.'}),node('div',{class:'inline-row',style:'margin-top:12px'},[toneSelect,generateAllBtn]),aiStatus]);v.append(aiCard);v.append(node('div',{class:'section-label',text:'SOCIAL MEDIA PLATFORMS'}));let hasAnySavedAccount=networks.some(p=>savedDestinationsFor(b,p).length>0||!!accountInfo(b,p).name);networks.forEach(p=>{let wrap=node('div',{class:'card social'}),check=node('input',{type:'checkbox',id:'check-'+p}),label=node('label',{for:'check-'+p,text:p}),details=node('div',{hidden:''});let template=(b.templates||{})[p]??defaults[p];let initialTags=savedDraft[p]?.tags??(b.defaultHashtags||suggestHashtags(video,b.name,p));let initialText=savedDraft[p]?.text??formatPostText(template,video,p,initialTags);let initialComment=savedDraft[p]?.comment??'';let lastAppliedTags=initialTags;let f=field('Post content',initialText,'','textarea');let tagsField=field('Tags / Hashtags (optional)',initialTags,'e.g. #HomeStudioLighting #KeyLightSetup');let charHint=node('div',{class:'char-hint'});const updateCharHint=()=>{const len=f.input.value.length;charHint.textContent=p==='X'?(len+' / 280 chars — '+platformTips[p]):(len+' chars — '+platformTips[p])};updateCharHint();let aiPlatformBtn=button('Write with Gemini',async()=>{aiPlatformBtn.disabled=true;status.textContent='Writing '+p+' post, ranking hashtags & comment with Gemini…';try{const generated=await generateSocialWithGemini({brandName:b.name,source,video:{title:video.title,url:video.url,description:video.description||''},platforms:[p],tone:toneSelect.value});if(generated[p]){applyGenerated(generated[p]);setActiveStep(2);status.textContent='Generated SEO post, ranking hashtags, and engagement comment for '+p+'.'}}catch(e){status.textContent=e?.message||'Could not generate '+p+' post.'}finally{aiPlatformBtn.disabled=false}},'btn secondary sm');let suggestBtn=button('+ Quick tags',()=>{const suggested=suggestHashtags(video,b.name,p);tagsField.input.value=suggested;f.input.value=applyTagsToPost(f.input.value,lastAppliedTags,suggested,p);lastAppliedTags=suggested;updateCharHint();syncActionHref()},'btn secondary sm');let tagsHelp=node('p',{class:'help',text:savedDraft[p]?.seoFocus?'SEO ranking focus: '+savedDraft[p].seoFocus:'Edit tags to update them in the post, or click Write with Gemini for search-backed ranking tags.'});let tagsRow=node('div',{class:'inline-row'},[tagsField.input,suggestBtn,aiPlatformBtn]);tagsField.box.replaceChildren(tagsField.box.querySelector('label'),tagsRow,tagsHelp);tagsField.input.addEventListener('input',()=>{f.input.value=applyTagsToPost(f.input.value,lastAppliedTags,tagsField.input.value,p);lastAppliedTags=tagsField.input.value.trim();updateCharHint();syncActionHref()});let commentBox=node('div',{class:'comment-box'});let commentInput=node('input',{type:'text',placeholder:'Generate with Gemini or write a friendly pinned first comment to invite replies…'});commentInput.value=initialComment;let copyCommentBtn=button('Copy comment',async()=>{if(!commentInput.value.trim()){status.textContent='Generate or enter a first comment to copy.';return}if(await copyText(commentInput.value.trim()))status.textContent='Copied engagement comment — paste it in the comments right after posting!'},'btn secondary sm');commentBox.append(node('label',{text:'Suggested engagement comment (reply starter to attract comments & likes)'}),node('div',{class:'inline-row'},[commentInput,copyCommentBtn]));let currentSeoFocus=savedDraft[p]?.seoFocus||'';const applyGenerated=g=>{tagsField.input.value=g.hashtags||'';lastAppliedTags=tagsField.input.value.trim();f.input.value=composeGeneratedPost(g.postText||'',tagsField.input.value,p);if(g.firstComment)commentInput.value=g.firstComment;currentSeoFocus=g.seoFocus||'';if(currentSeoFocus)tagsHelp.textContent='SEO ranking focus: '+currentSeoFocus;updateCharHint();syncActionHref()};let a=accountInfo(b,p);let currentDest={name:a.name||'',url:a.url||''};let defaultChecked=savedDraft[p]!==undefined?!!savedDraft[p]?.selected:(hasAnySavedAccount?(savedDestinationsFor(b,p).length>0||!!a.name):p==='Facebook');check.checked=defaultChecked;details.hidden=!check.checked;let status=node('p',{class:'help','aria-live':'polite'});let destBox=node('div',{class:'dest-box'});let destSummary=node('p',{class:'help',style:'margin-top:0'});let savedSelect=node('select',{'aria-label':'Remembered '+p+' pages'});let searchInput=node('input',{type:'text',placeholder:'Search remembered pages, paste a '+p+' page URL, or type a page name…'});let searchExternalLink=node('a',{class:'btn secondary sm',href:platformSearchUrl(p,''),target:'_blank',rel:'noopener noreferrer',text:'Search '+p+' ↗',hidden:''});let scannedSelect=node('select',{'aria-label':'Found '+p+' pages',hidden:''});let rememberPrompt=node('div',{class:'remember-box',hidden:''});let rememberText=node('span');let rememberYes=button('Remember for '+b.name,()=>{if(!currentDest.url||!destinationOk(currentDest.url,p))return;if(rememberDestination(b,p,currentDest.name||inferNameFromUrl(currentDest.url,p),currentDest.url)){refreshSavedSelect();updateRememberPrompt();status.textContent='Remembered '+currentDest.name+' for future '+p+' posts on '+b.name+'.'}},'btn sm');let rememberOnce=button('Use once',()=>{rememberPrompt.hidden=true;status.textContent='Using for this post only.'},'btn secondary sm');rememberPrompt.append(rememberText,node('div',{class:'inline-row'},[rememberYes,rememberOnce]));const updateRememberPrompt=()=>{if(currentDest.url&&destinationOk(currentDest.url,p)&&!isRememberedDestination(b,p,currentDest.url)){rememberText.textContent='Remember "'+(currentDest.name||currentDest.url)+'" for future '+p+' posts in '+b.name+'?';rememberPrompt.hidden=false}else{rememberPrompt.hidden=true}};const refreshSavedSelect=(filterText='')=>{const q=filterText.trim().toLowerCase();const all=savedDestinationsFor(b,p);const filtered=q?all.filter(x=>x.name.toLowerCase().includes(q)||x.url.toLowerCase().includes(q)):all;savedSelect.replaceChildren();if(!all.length){savedSelect.hidden=true}else{savedSelect.hidden=false;savedSelect.append(node('option',{value:'',text:q?'Matching remembered pages ('+filtered.length+')':'Remembered '+p+' pages ('+all.length+')…'}));filtered.forEach(item=>{const opt=node('option',{value:item.url,text:item.name+' — '+item.url});if(currentDest.url&&currentDest.url.toLowerCase()===item.url.toLowerCase())opt.selected=true;savedSelect.append(opt)})}destSummary.textContent=currentDest.url?'Active destination: '+(currentDest.name||currentDest.url)+' ('+currentDest.url+')':'No saved page selected — opens '+p+' composer directly (or search below to find & remember your Page).'};refreshSavedSelect();savedSelect.onchange=()=>{const chosen=savedDestinationsFor(b,p).find(x=>x.url===savedSelect.value);if(chosen){currentDest={name:chosen.name,url:chosen.url};b.accounts=b.accounts||{};b.accounts[p]=chosen;save();refreshSavedSelect(searchInput.value);updateRememberPrompt();syncActionHref();setActiveStep(3)}};searchInput.addEventListener('input',()=>{const raw=searchInput.value.trim();refreshSavedSelect(raw);const maybeUrl=normalizeUrl(raw);if(raw&&destinationOk(maybeUrl,p)){searchExternalLink.hidden=true;currentDest={name:inferNameFromUrl(maybeUrl,p),url:maybeUrl};refreshSavedSelect('');updateRememberPrompt();syncActionHref();setActiveStep(3);return}if(raw){searchExternalLink.href=platformSearchUrl(p,raw);searchExternalLink.textContent='Search '+p+' for "'+raw.slice(0,24)+'" ↗';searchExternalLink.hidden=false}else{searchExternalLink.hidden=true}});let scanBtn=isExtension?button('Scan open '+p+' tab',async()=>{status.textContent='Scanning open '+p+' tab…';try{const found=await scanOpenSocialTabs(p);if(!found.length){status.textContent='No '+p+' pages found on open tabs. Open your '+p+' Page in a tab and try again.';return}scannedSelect.replaceChildren(node('option',{value:'',text:'Select a found '+p+' page ('+found.length+')…'}));found.forEach((item,idx)=>scannedSelect.append(node('option',{value:String(idx),text:item.name+' — '+item.url})));scannedSelect.hidden=false;scannedSelect._items=found;status.textContent='Found '+found.length+' '+p+' page(s). Choose the right one below.'}catch(e){status.textContent=e?.message||'Could not scan '+p+' tab.'}},'btn secondary sm'):null;scannedSelect.onchange=()=>{const item=scannedSelect._items?.[Number(scannedSelect.value)];if(!item)return;currentDest={name:item.name,url:item.url};refreshSavedSelect();updateRememberPrompt();syncActionHref();setActiveStep(3)};let searchRow=node('div',{class:'inline-row',style:'margin-top:8px'},[searchInput,searchExternalLink,...(scanBtn?[scanBtn]:[])]);destBox.append(node('label',{text:p+' destination page or site'}),destSummary,savedSelect,searchRow,scannedSelect,rememberPrompt);let actionBtn,pageOpenBtn=null;const syncActionHref=()=>{if(!actionBtn||isExtension)return;const useSaved=currentDest.url&&destinationOk(currentDest.url,p);if(p==='Facebook'||p==='LinkedIn'||p==='X'){actionBtn.href=shareUrlFor(p,f.input.value,video.url);if(pageOpenBtn){pageOpenBtn.href=useSaved?currentDest.url:shareUrlFor(p,f.input.value,video.url);pageOpenBtn.hidden=!useSaved}}else{actionBtn.href=useSaved?currentDest.url:shareUrlFor(p,f.input.value,video.url)}};let initialUseSaved=currentDest.url&&destinationOk(currentDest.url,p);let targetHref=(!isExtension&&(p==='Facebook'||p==='LinkedIn'||p==='X'))?shareUrlFor(p,f.input.value,video.url):(initialUseSaved?currentDest.url:shareUrlFor(p,f.input.value,video.url));actionBtn=isExtension
  ?button('Open & auto-paste to '+p+' ↗',()=>{setActiveStep(3);updateRememberPrompt();openAndPastePlatform(p,f.input.value,video.url,currentDest.url,status,true)})
  :node('a',{class:'btn',href:targetHref,target:'_blank',rel:'noopener noreferrer',text:(p==='Instagram'?'Open Instagram ↗':'Open pre-filled '+p+' post ↗'),on:{click:()=>{setActiveStep(3);updateRememberPrompt();copyText(f.input.value);status.textContent=p==='Instagram'?'Opened Instagram and copied post — click Create (+), select your clip, and press Ctrl+V (or Cmd+V).':(p==='Facebook'?'Opened Facebook with your video link and copied your post — click "Say something about this..." and press Ctrl+V (or Cmd+V) (or use the browser extension to auto-paste).':'Opened '+p+' post box with your post pre-filled (and copied to clipboard).')}}});if(!isExtension&&(p==='Facebook'||p==='LinkedIn'||p==='X')){pageOpenBtn=node('a',{class:'btn secondary',href:initialUseSaved?currentDest.url:targetHref,target:'_blank',rel:'noopener noreferrer',hidden:!initialUseSaved,text:'Open saved '+p+' page ↗',on:{click:()=>{setActiveStep(3);updateRememberPrompt();copyText(f.input.value);status.textContent='Opened your saved '+p+' page and copied your post — click Create/Start post and press Ctrl+V (or Cmd+V).'}}})}else if(isExtension&&(p==='Facebook'||p==='LinkedIn'||p==='X')){pageOpenBtn=button('Open pre-filled '+p+' dialog ↗',()=>{setActiveStep(3);openAndPastePlatform(p,f.input.value,video.url,currentDest.url,status,true,true)},'btn secondary')}let copyPostBtn=button('Copy post',async()=>{if(await copyText(f.input.value))status.textContent='Copied '+p+' post to clipboard.'},'btn secondary');f.input.addEventListener('input',()=>{updateCharHint();syncActionHref()});details.append(destBox,f.box,charHint,tagsField.box,commentBox,node('div',{class:'actions'},[actionBtn,...(pageOpenBtn?[pageOpenBtn]:[]),copyPostBtn]),status);check.onchange=()=>{details.hidden=!check.checked};controls[p]={check,text:f.input,tags:tagsField.input,comment:commentInput,applyGenerated,getDest:()=>currentDest,status};wrap.append(node('div',{class:'social-title'},[check,label]),details);v.append(wrap)});let feedback=node('p',{class:'help','aria-live':'polite'});if(!isExtension){v.append(node('div',{class:'card',style:'margin-bottom:14px'},[node('p',{class:'muted',text:'Install the browser extension to scan open social tabs, remember Pages automatically, and paste posts directly into the composer.'}),extensionDownloadControls()]))}v.append(node('div',{class:'actions'},[button(isExtension?'Auto-open & paste selected platforms':'Open & pre-fill selected platforms',async()=>{const selected=networks.filter(p=>controls[p].check.checked);if(!selected.length){feedback.textContent='Select at least one social platform above.';return}setActiveStep(3);let draft={};networks.forEach(p=>draft[p]={selected:controls[p].check.checked,text:controls[p].text.value,tags:controls[p].tags.value,comment:controls[p].comment.value});b.drafts=b.drafts||{};b.drafts[video.url]=draft;save();feedback.textContent=isExtension?'Opening selected platforms and pasting your posts…':'Opening selected platforms…';if(!isExtension){await Promise.all(selected.map((p,i)=>openAndPastePlatform(p,controls[p].text.value,video.url,controls[p].getDest().url,controls[p].status,i===0,p==='Facebook'||p==='LinkedIn'||p==='X')))}else{for(let i=0;i<selected.length;i++){const p=selected[i];await openAndPastePlatform(p,controls[p].text.value,video.url,controls[p].getDest().url,controls[p].status,i===0)}}feedback.textContent=isExtension?'Finished opening and pasting to '+selected.join(', ')+'. Review each tab and click Post!':'Opened '+selected.join(', ')+'. If your browser blocked extra tabs, click the button inside each platform card above.'}),button('Save draft',()=>{let draft={};networks.forEach(p=>draft[p]={selected:controls[p].check.checked,text:controls[p].text.value,tags:controls[p].tags.value,comment:controls[p].comment.value});b.drafts=b.drafts||{};b.drafts[video.url]=draft;if(save())feedback.textContent='Draft saved for this brand and video.'},'btn secondary'),button('Back to videos',()=>show('videos'),'btn secondary')]),feedback)}
function render(){
  const nb=$('nav-brands'),ne=$('nav-extension');
  if(nb)nb.classList.toggle('active',view==='home'||view==='brand'||view==='videos'||view==='social'||view==='accounts'||view==='templates');
  if(ne)ne.classList.toggle('active',view==='extensionInstall');
  if(view==='home')brandHome();else if(view==='add')addBrand();else if(view==='brand')brandScreen();else if(view==='channel')channelScreen();else if(view==='videos')videosScreen();else if(view==='addVideo')addVideo();else if(view==='importHelp')importHelpScreen();else if(view==='extensionInstall')extensionInstallScreen();else if(view==='accounts')accountsScreen();else if(view==='templates')templatesScreen();else if(view==='social')socialScreen();else if(view==='settings')settingsScreen();
  if(view==='home'){renderPendingImport();renderPendingFacebookPages()}
}
$('home').onclick=()=>show('home');
if($('nav-brands'))$('nav-brands').onclick=()=>show('home');
if($('nav-extension'))$('nav-extension').onclick=()=>show('extensionInstall');
if($('nav-settings'))$('nav-settings').onclick=()=>show('settings');
if($('nav-add-brand'))$('nav-add-brand').onclick=()=>show('add');
render();
// Imported links remain pending until the user chooses a brand and confirms.
function renderPendingImport(){if(!pendingVideoImport||view!=='home')return;let pending=pendingVideoImport,v=$('view'),box=node('div',{class:'card',style:'margin-bottom:20px'});box.append(node('h2',{text:'Import '+pending.videos.length+' '+pending.platform+' video(s)'}),node('p',{class:'muted',text:'Choose the brand that owns this channel. Only videos visible on the page were collected.'}));if(!data.brands.length){box.append(node('div',{class:'actions'},[button('Create a brand first',()=>show('add'))]),node('p',{class:'help',text:'Your imported videos will wait until you create a brand.'}));v.prepend(box);return}let select=node('select',{'aria-label':'Choose brand for import'});data.brands.forEach(b=>select.append(node('option',{value:b.id,text:b.name})));box.append(select,node('div',{class:'actions'},[button('Import videos',()=>{let b=data.brands.find(x=>x.id===select.value),platform=pending.platform;if(!b)return;b.videos=b.videos||{};b.videos[platform]=b.videos[platform]||[];let existing=new Set(b.videos[platform].map(x=>x.url)),added=0;pending.videos.filter(x=>x&&typeof x.title==='string'&&typeof x.url==='string'&&linkOk(x.url,platform)).forEach(x=>{if(!existing.has(x.url)){b.videos[platform].push({title:x.title.slice(0,300),url:x.url,description:typeof x.description==='string'?x.description.slice(0,2000):''});existing.add(x.url);added++}});if(save()){chrome.storage.local.remove('pendingImport');pendingVideoImport=null;brandId=b.id;source=platform;show(b.channels?.[platform]?'videos':'brand');notify(added+' video(s) added to '+b.name+'.'+(b.channels?.[platform]?'':' Save your channel URL to continue.'))}}),button('Cancel import',()=>{chrome.storage.local.remove('pendingImport');pendingVideoImport=null;show('home')},'btn secondary')]));v.prepend(box)}
if(isExtension){chrome.storage.local.get('pendingImport',({pendingImport})=>{if(!pendingImport||!Array.isArray(pendingImport.videos)||!['YouTube','TikTok'].includes(pendingImport.platform))return;pendingVideoImport=pendingImport;show('home')})}

// Page candidates are unverified links visible on the user's current Facebook tab.
function renderPendingFacebookPages(){if(!pendingFacebookPages||view!=='home')return;const pages=pendingFacebookPages;let box=node('div',{class:'card',style:'margin-bottom:20px'});box.append(node('h2',{text:'Choose a Facebook Page'}),node('p',{class:'muted',text:'These are links found on the page you scanned, not verified Pages. Check the name and address carefully. Nothing will be posted.'}));if(!data.brands.length){box.append(node('p',{class:'help',text:'Create your brand first. Your Page choices will wait here.'}),node('div',{class:'actions'},[button('Create a brand first',()=>show('add'))]));$('view').prepend(box);return}let brandSelect=node('select',{'aria-label':'Choose a brand'});brandSelect.append(node('option',{value:'',text:'Select a brand'}));data.brands.forEach(b=>brandSelect.append(node('option',{value:b.id,text:b.name})));let pageSelect=node('select',{'aria-label':'Choose a Facebook Page'});pageSelect.append(node('option',{value:'',text:'Select the correct Facebook Page'}));pages.forEach((p,i)=>pageSelect.append(node('option',{value:String(i),text:p.name+' — '+p.url})));let f1=node('div',{class:'field'},[node('label',{text:'Brand'}),brandSelect]),f2=node('div',{class:'field'},[node('label',{text:'Facebook Page (review the name and address)'}),pageSelect]);box.append(f1,f2,node('div',{class:'actions'},[button('Save & remember selected Page',()=>{let b=data.brands.find(x=>x.id===brandSelect.value),p=pageSelect.value===''?null:pages[Number(pageSelect.value)];if(!b||!p||!destinationOk(p.url,'Facebook')){notify('Choose a valid Facebook Page.');return}if(rememberDestination(b,'Facebook',p.name,p.url)){chrome.storage.local.remove('pendingFacebookPages');pendingFacebookPages=null;closeFacebookSetupTab();brandId=b.id;show('brand');notify('Facebook Page remembered for '+b.name+'.')} }),button('Cancel',()=>{chrome.storage.local.remove('pendingFacebookPages');pendingFacebookPages=null;show('home')},'btn secondary')]));$('view').prepend(box)}
if(isExtension){chrome.storage.local.get('pendingFacebookPages',({pendingFacebookPages:pages})=>{if(!Array.isArray(pages))return;pendingFacebookPages=pages.filter(p=>p&&typeof p.name==='string'&&typeof p.url==='string'&&destinationOk(p.url,'Facebook')).slice(0,100);if(pendingFacebookPages.length)show('home')})}

// Close only the same Facebook Pages tab this extension opened in this browser session.
async function closeFacebookSetupTab(){
  try{
    const {facebookSetupTabId,facebookLastScannedTabId}=await chrome.storage.session.get(['facebookSetupTabId','facebookLastScannedTabId']);
    if(!Number.isInteger(facebookSetupTabId)||facebookSetupTabId!==facebookLastScannedTabId)return;
    await chrome.storage.session.remove(['facebookSetupTabId','facebookLastScannedTabId']);
    const tab=await chrome.tabs.get(facebookSetupTabId);
    if(!tab.url)return;
    const u=new URL(tab.url);
    if(u.protocol==='https:'&&(u.hostname==='facebook.com'||u.hostname.endsWith('.facebook.com'))&&u.pathname.startsWith('/pages/'))await chrome.tabs.remove(facebookSetupTabId);
  }catch{/* Never close another tab if the setup tab cannot be positively identified. */}
}
