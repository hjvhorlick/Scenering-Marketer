'use strict';
function isTikTokOrYouTubeHost(host,kind){
  if(kind==='YouTube')return host==='youtube.com'||host.endsWith('.youtube.com')||host==='youtu.be';
  return host==='tiktok.com'||host.endsWith('.tiktok.com');
}
document.getElementById('select').addEventListener('click',async()=>{
  const status=document.getElementById('status');
  status.textContent='';
  try{
    const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
    const url=new URL(tab.url);
    const host=url.hostname.toLowerCase();
    const yt=isTikTokOrYouTubeHost(host,'YouTube');
    const tk=isTikTokOrYouTubeHost(host,'TikTok');
    if(!yt&&!tk)throw new Error('Open a YouTube or TikTok channel or video first.');
    const [result]=await chrome.scripting.executeScript({
      target:{tabId:tab.id},
      args:[yt?'YouTube':'TikTok'],
      func:(platform)=>{
        const items=[];
        const seen=new Set();
        const isViewCount=s=>/^\d+(?:[.,]\d+)?\s*[KMB]?$/i.test((s||'').trim());
        function add(rawUrl,rawTitle,description='',thumbnail=''){
          try{
            const u=new URL(rawUrl,location.href),h=u.hostname.toLowerCase();
            let canonical,fallbackId='';
            if(platform==='YouTube'){
              if(!(h==='youtube.com'||h.endsWith('.youtube.com')||h==='youtu.be'))return;
              if(u.pathname==='/watch'&&u.searchParams.get('v')){
                fallbackId=u.searchParams.get('v');
                canonical='https://www.youtube.com/watch?v='+encodeURIComponent(fallbackId);
              }else if(/^\/shorts\/[\w-]+/.test(u.pathname)){
                canonical='https://www.youtube.com'+u.pathname;
              }else if(h==='youtu.be'&&u.pathname.length>1){
                canonical='https://youtu.be'+u.pathname;
              }else return;
            }else{
              if(!(h==='tiktok.com'||h.endsWith('.tiktok.com')))return;
              const m=u.pathname.match(/^\/@[^/]+\/(?:video|photo)\/(\d+)/);
              if(!m)return;
              fallbackId=m[1];
              canonical='https://www.tiktok.com'+m[0];
            }
            if(seen.has(canonical))return;
            let title=(rawTitle||'').replace(/\s+/g,' ').trim();
            if(isViewCount(title))title='';
            if(!title){
              if(platform==='TikTok'&&fallbackId)title='TikTok video '+fallbackId;
              else return;
            }
            seen.add(canonical);
            items.push({
              url:canonical,
              title:title.slice(0,300),
              description:(description||'').slice(0,2000),
              thumbnail:(thumbnail||'').startsWith('https://')?thumbnail:''
            });
          }catch{}
        }
        const meta=name=>document.querySelector(`meta[property="${name}"],meta[name="${name}"]`)?.content||'';
        add(location.href,meta('og:title')||document.title,meta('og:description')||meta('description'),meta('og:image'));
        document.querySelectorAll('a[href]').forEach(a=>{
          if(items.length>=100)return;
          const card=a.closest('[data-e2e="user-post-item"], ytd-rich-item-renderer, ytd-grid-video-renderer, ytd-video-renderer')||a.parentElement;
          const img=a.querySelector('img')||card?.querySelector('img');
          const descEl=card?.querySelector('[data-e2e="user-post-item-desc"], #video-title');
          const candidates=[
            a.getAttribute('title'),
            a.getAttribute('aria-label'),
            descEl?.innerText,
            img?.alt,
            a.innerText
          ];
          const chosen=candidates.map(x=>(x||'').replace(/\s+/g,' ').trim()).find(x=>x&&!isViewCount(x))||'';
          add(a.href,chosen,'',img?.currentSrc||img?.src||'');
        });
        return items;
      }
    });
    if(!result?.result?.length)throw new Error('No video links found. Open a video or scroll the profile/channel and try again.');
    await chrome.storage.local.set({pendingImport:{platform:yt?'YouTube':'TikTok',videos:result.result}});
    await chrome.tabs.create({url:chrome.runtime.getURL('index.html')});
    window.close();
  }catch(e){
    status.textContent=e.message||'Could not read this tab.';
  }
});

document.getElementById('open').addEventListener('click',async()=>{
  await chrome.tabs.create({url:chrome.runtime.getURL('index.html')});
  window.close();
});

// Never read passwords or click Facebook buttons. The user explicitly opens and scans a page.
document.getElementById('facebook').addEventListener('click',async()=>{
  try{
    const tab=await chrome.tabs.create({url:'https://www.facebook.com/pages/?category=your_pages'});
    if(tab.id!=null)await chrome.storage.session.set({facebookSetupTabId:tab.id});
    window.close();
  }catch(e){
    document.getElementById('status').textContent='Could not open Facebook: '+e.message;
  }
});
document.getElementById('find-pages').addEventListener('click',async()=>{
  const status=document.getElementById('status');
  status.textContent='';
  try{
    const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
    const url=new URL(tab.url);
    if(url.protocol!=='https:'||!(url.hostname==='facebook.com'||url.hostname.endsWith('.facebook.com')))throw new Error('Open Facebook and log in first, then open your Pages list.');
    const [result]=await chrome.scripting.executeScript({
      target:{tabId:tab.id},
      func:()=>{
        if(/\/(login|checkpoint|recover)(\/|$)/i.test(location.pathname)||document.querySelector('input[type="password"]'))return {loginRequired:true,pages:[]};
        const excluded=new Set(['pages','login','watch','reel','reels','groups','marketplace','settings','help','notifications','messages','friends','events','gaming','search','share','stories','photo','photos','video','videos','home.php','index.php','profile.php','people','hashtag','ads','business']);
        const seen=new Set(),out=[];
        for(const a of document.querySelectorAll('a[href]')){
          if(out.length>=100)break;
          let u;try{u=new URL(a.href,location.href)}catch{continue}
          if(u.protocol!=='https:'||!(u.hostname==='facebook.com'||u.hostname.endsWith('.facebook.com')))continue;
          const parts=u.pathname.split('/').filter(Boolean);
          let canonical='';
          if(u.pathname==='/profile.php'&&/^\d+$/.test(u.searchParams.get('id')||'')){canonical='https://www.facebook.com/profile.php?id='+u.searchParams.get('id')}
          else if(parts.length===1&&!excluded.has(parts[0].toLowerCase())&&/^[a-zA-Z0-9.]{3,}$/.test(parts[0])){canonical='https://www.facebook.com/'+parts[0]}
          else if(parts[0]==='pages'&&parts.length===3&&/^\d+$/.test(parts[2])){canonical='https://www.facebook.com/pages/'+parts[1]+'/'+parts[2]}
          if(!canonical||seen.has(canonical))continue;
          let name=(a.innerText||a.getAttribute('aria-label')||a.querySelector('img')?.alt||'').trim().replace(/\s+/g,' ');
          if(!name||name.length>120||name.length<2)continue;
          seen.add(canonical);
          out.push({name,url:canonical});
        }
        return {loginRequired:false,pages:out};
      }
    });
    if(result.result?.loginRequired)throw new Error('Facebook is asking you to log in or complete a security check. Complete it yourself and try again.');
    if(!result.result?.pages?.length)throw new Error('No Page links found on this screen. Open your Facebook Pages list, wait for it to load, then try again.');
    await chrome.storage.session.set({facebookLastScannedTabId:tab.id});
    await chrome.storage.local.set({pendingFacebookPages:result.result.pages});
    await chrome.tabs.create({url:chrome.runtime.getURL('index.html')});
    window.close();
  }catch(e){
    status.textContent=e.message||'Could not inspect Facebook. Try again.';
  }
});
