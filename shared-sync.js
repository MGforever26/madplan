(function(){
  const API='https://script.google.com/macros/s/AKfycbzJyz-EbpidFmHsylCUqJ16uuDPHWUDfQde2bcOwYs6egreJwKqeKsYUshl8ov7RnA/exec';
  const CURRENT_ID='madplan-faelles-aktiv';
  const LOCAL_STATE_KEY='madplan_state_local_v1';
  // Beskyt den seneste uge mod forsinkede svar fra en tidligere uge.
  const LAST_RESET_KEY='madplan_last_new_week_reset_v2';
  function lastReset(){
    try{
      const v=JSON.parse(localStorage.getItem(LAST_RESET_KEY)||'null');
      return v && v.createdAt ? v : null;
    }catch(e){return null;}
  }
  function rememberReset(){
    try{
      if(activeWeek && activeWeek.createdAt) localStorage.setItem(LAST_RESET_KEY,JSON.stringify({
        createdAt:activeWeek.createdAt, changedAt:activeWeek.changedAt
      }));
    }catch(e){}
  }
  function olderThanLastReset(remoteMeta){
    const reset=lastReset();
    if(!reset) return false;
    const localEpoch=Date.parse(reset.createdAt);
    const remoteEpoch=Date.parse((remoteMeta||{}).createdAt||'');
    return Number.isFinite(localEpoch) && (!Number.isFinite(remoteEpoch) || remoteEpoch < localEpoch);
  }
  if(!API) return;
  let syncing=false,timer=null,dirty=false,sending=false,retryCount=0;
  let lastFailureReason='Ukendt fejl';
  let remoteAppliedVersion=null;
  const PENDING_KEY='madplan_pending_sync_v1';
  function pendingLocal(){
    try{
      const v=JSON.parse(localStorage.getItem(PENDING_KEY)||'null');
      return !!(v&&v.version&&activeWeek&&v.version===activeWeek.changedAt);
    }catch(e){return false;}
  }
  function clearPending(version){
    try{
      const v=JSON.parse(localStorage.getItem(PENDING_KEY)||'null');
      if(!v||!version||v.version===version)localStorage.removeItem(PENDING_KEY);
    }catch(e){}
  }
  let retryTimer=null;

  function currentLabel(){
    try{return 'Uge '+isoWeek().w}catch(e){return (activeWeek&&activeWeek.label)||'Uge'}
  }

  function saveWeekMeta(){
    try{localStorage.setItem('madplan_week_meta_v1',JSON.stringify(activeWeek));}catch(e){}
  }

  function deviceEditor(){
    try{return (localStorage.getItem('madplan_editor_name')||'').trim()||'app';}catch(e){return 'app';}
  }

  function showSyncStatus(text){
    try{
      window.madplanSyncStatus={label:text||''};
      const node=document.querySelector('[data-week-sync-status]');
      if(node)node.textContent=text||'';
    }catch(e){}
  }

  function confirmedStatus(){
    try{
      const archive=window.madplanArchive;
      if(archive&&archive.unuploaded(stateObj()).length)
        return 'Madplan gemt · historikarkiv afventer';
    }catch(e){}
    return 'Synkroniseret';
  }

  function refreshWeekHeader(){
    try{
      const node=document.querySelector('[data-week-last-change]');
      if(!node)return;
      const changed=activeWeek&& (activeWeek.changedAt||activeWeek.updatedAt);
      const date=typeof formatDateTime==='function'?formatDateTime(changed):(changed?new Date(changed).toLocaleString('da-DK'):'ikke ændret endnu');
      const editor=activeWeek&&activeWeek.lastEditor;
      node.textContent='Senest ændret '+date+(editor&&editor!=='app'?' af '+editor:'');
    }catch(e){}
  }

  function markChanged(){
    try{
      const now=new Date().toISOString();
      activeWeek=Object.assign({},activeWeek||{}, {changedAt:now, updatedAt:now,lastEditor:deviceEditor()});
      dirty=true;
      retryCount=0;
      try{localStorage.setItem(PENDING_KEY,JSON.stringify({version:now,weekId:activeWeek.id||CURRENT_ID}));}catch(e){}
      saveWeekMeta();
      showSyncStatus('Synkroniserer…');
      refreshWeekHeader();
    }catch(e){dirty=true;}
  }

  function markSaved(ts,editor){
    try{
      activeWeek=Object.assign({},activeWeek||{}, {savedAt:ts||new Date().toISOString(), lastEditor:editor||((activeWeek&&activeWeek.lastEditor)||'app')});
      saveWeekMeta();
      refreshWeekHeader();
    }catch(e){}
  }

  if(typeof touchWeek==='function'){
    touchWeek=function(){markChanged();};
  }

  function useCurrentPlanId(){
    activeWeek=Object.assign({},activeWeek||{}, {id:CURRENT_ID,label:currentLabel()});
    saveWeekMeta();
  }

  function fixCategory(name,cat){
    let n=cleanName(name).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim();
    if(n==='peanutbutter'||n==='marmelade') return 'grøntsager og frugt';
    if(['havregryn','grove havregryn'].includes(n)) return 'mel og gryn';
    if(['hakkede tomater','tomatpure','tomatpuré','kokosmælk','kokosmaelk','ris','grødris','grodris','nudler','bulgur','couscous','linser','bønner','bonner','kikærter','kikaerter','pasta','lasagneplader','suppehorn'].includes(n)) return 'konserves og tørvarer';
    if(['blomkålsris','blomkalsris'].includes(n)) return 'frostvarer';
    if(['spidskommen','spidskommenfrø','spidskommenfro','karry','kardemomme','stødt koriander','stodt koriander','gurkemeje','sennepsfrø','sennepsfro','krydderier','kanel','sesamfrø','sesamfro','peanuts','honning','mandler','rosiner','pinjekærner','pinjekaerner'].includes(n)) return 'mel og gryn';
    // Samme butikskategorier som i opskriftsdatabasen og kategori-reglerne.
    if(['grøntsagsbouillon','grontsagsbouillon','lage fra ananas'].includes(n)) return 'konserves og tørvarer';
    if(['sukker','majsstivelse','laurbærblade','laurbaerblade'].includes(n)) return 'mel og gryn';
    if(['frisk pasta','tortellini'].includes(n)) return 'mælkeprodukter og pålæg';
    if(['kylling'].includes(n)) return 'andet';
    if(['pølser','pølse','polser','polse','bacon','pulled pork','pepperoni','kyllingepålæg','kyllingepalaeg'].includes(n)) return 'mælkeprodukter og pålæg';
    return cat||'andet';
  }

  function resolvedCategory(name,cat,source){
    source=source==='ekstra'?'manuelt':(source||'ret');
    return source==='manuelt'&&!['marmelade','peanutbutter'].includes(cleanName(name).toLowerCase()) ? (cat||'andet') : fixCategory(name,cat);
  }

  function shoppingKey(name,cat,source){
    source=source==='ekstra'?'manuelt':(source||'ret');
    cat=resolvedCategory(name,cat,source);
    return source+'|'+cat+'|'+cleanName(name).toLowerCase();
  }

  function shoppingSnapshot(){
    try{return shopping.map(i=>{let source=i.source==='ekstra'?'manuelt':(i.source||'ret');let cat=resolvedCategory(i.name,i.category,source);return [i.name,Math.max(0,CATS.indexOf(cat||'andet')),source,Number(i.qty)||1,i.on!==false];});}
    catch(e){return []}
  }

  function applyShoppingSnapshot(data){
    try{
      let arr=(data&&Array.isArray(data.sx))?data.sx:[];
      if(!arr.length) return;
      let map={};
      arr.forEach(x=>{
        let name=x[0],cat=typeof x[1]==='number'?(CATS[x[1]]||'andet'):(x[1]||'andet'),source=x[2]==='ekstra'?'manuelt':(x[2]||'ret');
        cat=resolvedCategory(name,cat,source);
        map[shoppingKey(name,cat,source)]={qty:Number(x[3])||1,on:x[4]!==false};
      });
      shopping.forEach(i=>{i.category=resolvedCategory(i.name,i.category,i.source);let v=map[shoppingKey(i.name,i.category,i.source)];if(v){i.qty=v.qty;i.on=v.on;}});
    }catch(e){}
  }

  // Compare every saved item, not only the version string returned by the server.
  function sameShoppingSnapshots(a,b){
    if(!Array.isArray(a)||!Array.isArray(b)||a.length!==b.length)return false;
    const keyed=rows=>{
      const out=new Map();
      for(const item of rows){
        if(!Array.isArray(item)||item.length<5)return null;
        const cat=typeof item[1]==='number'?(CATS[item[1]]||'andet'):(item[1]||'andet');
        const key=shoppingKey(item[0],cat,item[2]);
        if(out.has(key))return null;
        out.set(key,JSON.stringify([Number(item[3])||1,item[4]!==false]));
      }
      return out;
    };
    const expected=keyed(a),actual=keyed(b);
    if(!expected||!actual||expected.size!==actual.size)return false;
    for(const [k,value] of expected)if(actual.get(k)!==value)return false;
    return true;
  }

  function shoppingMatchesSnapshot(data){
    if(!data||!Array.isArray(data.sx)||!data.sx.length)return true;
    try{
      const actual=new Map(shoppingSnapshot().map(x=>{
        const cat=typeof x[1]==='number'?(CATS[x[1]]||'andet'):(x[1]||'andet');
        return [shoppingKey(x[0],cat,x[2]),{qty:Number(x[3])||1,on:x[4]!==false}];
      }));
      return data.sx.every(x=>{
        const cat=typeof x[1]==='number'?(CATS[x[1]]||'andet'):(x[1]||'andet');
        const item=actual.get(shoppingKey(x[0],cat,x[2]));
        return !!item&&item.qty===(Number(x[3])||1)&&item.on===(x[4]!==false);
      });
    }catch(e){return false;}
  }

  if(typeof stateObj==='function'){
    const oldStateObj=stateObj;
    stateObj=function(){
      let o=oldStateObj();
      try{o.sx=shoppingSnapshot();}catch(e){}
      try{o.w={id:(activeWeek&&activeWeek.id)||CURRENT_ID,label:(activeWeek&&activeWeek.label)||currentLabel(),createdAt:(activeWeek&&activeWeek.createdAt)||null,changedAt:(activeWeek&&activeWeek.changedAt)||null,updatedAt:(activeWeek&&activeWeek.changedAt)||null,savedAt:(activeWeek&&activeWeek.savedAt)||null,lastEditor:(activeWeek&&activeWeek.lastEditor)||null};}catch(e){}
      return o;
    };
  }

  function writeLocalState(){
    try{
      if(typeof stateObj!=='function')return;
      const current=stateObj();
      const archive=window.madplanArchive;
      localStorage.setItem(LOCAL_STATE_KEY,JSON.stringify(archive?archive.compactLocal(current):current));
    }catch(e){}
  }

  function restoreLocalState(){
    try{
      let raw=localStorage.getItem(LOCAL_STATE_KEY);
      if(!raw) return false;
      let data=JSON.parse(raw);
      if(!data) return false;
      shopping=[]; pendingShopping=null;
      applyState(data);
      if(data.w) activeWeek=Object.assign({},activeWeek||{},data.w,{changedAt:data.w.changedAt||data.w.updatedAt||null});
      if(pendingShopping){
        shopping=pendingShopping.map(i=>{let source=i.source==='ekstra'?'manuelt':(i.source||'manuelt');return {id:Math.random().toString(36).slice(2,9),name:cleanName(i.name),category:resolvedCategory(i.name,i.category,source),qty:Number(i.qty)||1,on:i.on!==false,source};});
        pendingShopping=null;
        buildShopping();
      }else buildShopping();
      applyShoppingSnapshot(data);
      renderAll();
      return true;
    }catch(e){return false;}
  }

  async function outgoingBody(weekId,version,editor){
    const source=stateObj();
    const archive=window.madplanArchive;
    const payload=archive?archive.compact(source):source;
    const createBody=value=>new URLSearchParams({
      action:'save',id:weekId,version,payload:JSON.stringify(value),
      lastEditor:editor,note:activeWeek.label||''
    });
    let storedPayload=payload;
    let body=createBody(storedPayload);
    // Use lossless compression only when the original data exceeds
    // the safe cell or form size. Never silently discard history.
    if(JSON.stringify(storedPayload).length>44000||body.toString().length>55000){
      const codec=window.madplanPayloadCodec;
      if(!codec)throw new Error('Komprimering mangler i den indlæste appversion');
      storedPayload=await codec.compress(payload);
      body=createBody(storedPayload);
    }
    if(JSON.stringify(storedPayload).length>44000||body.toString().length>55000)
      throw new Error('Fælles uge overskrider størrelsesgrænsen selv efter komprimering; ingen historik er kasseret');
    return {body,expectedItems:source.sx,expectedPlan:source.plan};
  }

  async function uploadArchiveParts(){
    const archive=window.madplanArchive;
    if(!archive||typeof archive.unuploaded!=='function')return;
    const missing=archive.unuploaded(stateObj());
    for(const part of missing){
      const version=new Date().toISOString();
      const body=new URLSearchParams({
        action:'save',id:part.id,version,
        payload:JSON.stringify(part.payload),
        lastEditor:deviceEditor(),note:'Arkiveret madplanhistorik'
      });
      if(JSON.stringify(part.payload).length>44000||body.toString().length>55000)
        throw new Error('Arkivpost er for stor');
      await fetch(API,{
        method:'POST',mode:'no-cors',keepalive:false,
        headers:{'Content-Type':'application/x-www-form-urlencoded;charset=UTF-8'},
        body
      });
      let confirmed=false;
      for(let attempt=0;attempt<3&&!confirmed;attempt++){
        if(attempt)await new Promise(resolve=>setTimeout(resolve,600*attempt));
        const response=await jsonp({action:'get',id:part.id});
        confirmed=!!(response&&response.ok&&response.found&&response.week
          &&response.week.version===version
          &&response.week.payload
          &&Array.isArray(response.week.payload.h));
      }
      if(!confirmed)throw new Error('Arkivposten blev ikke bekræftet af serveren');
      archive.register(part.id);
      // Kilden har allerede hele denne arkivpost lokalt.
      archive.markLoaded(part.id);
    }
  }

  let hydratingArchive=false;
  let archiveRetryAfter=0;
  async function hydrateArchiveParts(){
    const archive=window.madplanArchive;
    if(!archive||hydratingArchive)return;
    const pending=archive.pendingHydration();
    if(!pending.length)return;
    hydratingArchive=true;
    let failed=0;
    try{
      // Hent i små parallelle grupper, så en ny telefon gradvist
      // kan genopbygge flere års historik uden at blokere ugeplanen.
      for(let offset=0;offset<pending.length;offset+=4){
        const batch=pending.slice(offset,offset+4);
        await Promise.all(batch.map(async id=>{
          try{
            const response=await jsonp({action:'get',id});
            if(!response||!response.ok||!response.found||!response.week||!response.week.payload){
              failed++;return;
            }
            archive.mergeFromArchive(response.week.payload);
            archive.markLoaded(id);
          }catch(e){failed++;}
        }));
      }
      try{renderAll();}catch(e){}
      if(failed&&!dirty)showSyncStatus('Madplan synkroniseret, men ældre historik mangler');
    }finally{
      hydratingArchive=false;
    }
  }

  function describeSyncFailure(error){
    const message=String((error&&error.message)||error||'');
    if(message.includes('størrelsesgrænsen')) return 'Datamængden er stadig for stor efter komprimering';
    if(message.includes('Arkivpost er for stor')) return 'En historikpost er for stor';
    if(message.includes('Serveren gemte ikke de samme vareantal som sendt')) return 'Vareantal på serveren afviger fra ændringen';
    if(message.includes('Serveren gemte ikke den samme madplan som sendt')) return 'Madplan på serveren afviger fra ændringen';
    if(message.includes('Serveren bekræftede ikke den gemte version')) return 'Serveren bekræfter ikke den gemte version';
    if(/failed to fetch|networkerror|load failed|timeout/i.test(message)) return 'Serveren svarer ikke på forespørgslen';
    return message ? message.slice(0,100) : 'Ukendt fejl';
  }

  function retryUnconfirmed(){
    clearTimeout(retryTimer);
    if(retryCount>=3){
      showSyncStatus('Synkronisering mislykkedes · '+lastFailureReason);
      return;
    }
    retryCount++;
    retryTimer=setTimeout(()=>{if(dirty&&!sending)saveRemoteNow(false);},retryCount*2500);
  }

  async function saveRemoteNow(force=false){
    if(sending||syncing)return;
    if(!activeWeek||!activeWeek.id||typeof stateObj!=='function')return;
    if(!force&&!dirty)return;
    clearTimeout(timer);
    clearTimeout(retryTimer);
    sending=true;
    const weekId=activeWeek.id;
    const version=activeWeek.changedAt||new Date().toISOString();
    const editor=deviceEditor();
    try{
      writeLocalState();
      showSyncStatus('Synkroniserer…');
      let archiveFailed=false;
      if(Date.now()>=archiveRetryAfter){
        try{
          await uploadArchiveParts();
          archiveRetryAfter=0;
        }catch(e){
          // Hvis arkivserveren fejler, må den aktuelle uge stadig
          // gemmes, forudsat at ALLE endnu uarkiverede data kan være
          // i hovedposten. outgoingBody afviser ellers skrivningen.
          archiveFailed=true;
          archiveRetryAfter=Date.now()+15*60000;
        }
      }else archiveFailed=true;
      const {body,expectedItems,expectedPlan}=await outgoingBody(weekId,version,editor);
      // Do not clear 'dirty' before a real read-back confirms the save.
      await fetch(API,{
        method:'POST',mode:'no-cors',keepalive:true,
        headers:{'Content-Type':'application/x-www-form-urlencoded;charset=UTF-8'},
        body
      });
      // no-cors returns an opaque response even for server-side errors.
      // The only reliable confirmation available with this backend is GET.
      let confirmed=null;
      for(let attempt=0;attempt<3&&!confirmed;attempt++){
        if(attempt)await new Promise(resolve=>setTimeout(resolve,600*attempt));
        const response=await jsonp({action:'get',id:weekId});
        if(!response||!response.ok||!response.found||!response.week)continue;
        const remote=response.week, meta=(remote.payload&&remote.payload.w)||{};
        const stored=remote.version||meta.changedAt||meta.updatedAt;
        if(stored===version){
          // Confirm that a newly written compressed record can actually
          // be decoded before reporting successful synchronization.
          const codec=window.madplanPayloadCodec;
          const unpacked=codec?await codec.decompress(remote.payload):remote.payload;
          if(unpacked&&Array.isArray(unpacked.plan)&&Array.isArray(unpacked.shopping)){
            if(!sameShoppingSnapshots(expectedItems,unpacked.sx))
              throw new Error('Serveren gemte ikke de samme vareantal som sendt');
            if(JSON.stringify(expectedPlan)!==JSON.stringify(unpacked.plan))
              throw new Error('Serveren gemte ikke den samme madplan som sendt');
            confirmed=remote;
          }
        }
      }
      if(!confirmed)throw new Error('Serveren bekræftede ikke den gemte version');
      if(activeWeek.id===weekId&&activeWeek.changedAt===version){
        dirty=false;
        retryCount=0;
        lastFailureReason='';
        remoteAppliedVersion=version;
        clearPending(version);
        markSaved(confirmed.updatedAt||new Date().toISOString(),confirmed.lastEditor||editor);
        showSyncStatus(archiveFailed?'Madplan gemt · historikarkiv afventer':'Synkroniseret');
      }
    }catch(e){
      dirty=true;
      lastFailureReason=describeSyncFailure(e);
      showSyncStatus('Synkronisering ikke bekræftet · '+lastFailureReason+' · prøver igen');
      retryUnconfirmed();
    }finally{
      sending=false;
      if(dirty&&activeWeek&&activeWeek.changedAt!==version){
        clearTimeout(timer);
        timer=setTimeout(()=>saveRemoteNow(false),250);
      }
    }
  }

  function saveRemoteSoon(){
    writeLocalState();
    if(syncing)return;
    clearTimeout(timer);
    timer=setTimeout(()=>saveRemoteNow(false),500);
  }

  function jsonp(params){
    return new Promise((resolve,reject)=>{
      const cb='madplan_cb_'+Math.random().toString(36).slice(2,10);
      const s=document.createElement('script');
      let done=false;
      const timeout=setTimeout(()=>{
        if(done) return;
        done=true; delete window[cb]; s.remove(); reject(new Error('timeout'));
      },10000);
      window[cb]=data=>{
        if(done) return;
        done=true; clearTimeout(timeout); delete window[cb]; s.remove(); resolve(data);
      };
      s.onerror=()=>{
        if(done) return;
        done=true; clearTimeout(timeout); delete window[cb]; s.remove(); reject(new Error('load failed'));
      };
      params=Object.assign({},params,{callback:cb,_:Date.now()});
      s.src=API+'?'+new URLSearchParams(params).toString();
      document.body.appendChild(s);
    });
  }

  const RECIPE_LIBRARY_ID='madplan-faelles-retter-v1';
  let syncingRecipes=false, recipeSyncRequested=false;

  async function readRecipeLibrary(){
    const result=await jsonp({action:'get',id:RECIPE_LIBRARY_ID});
    if(!result?.ok)throw new Error('Retbiblioteket kunne ikke hentes');
    if(!result.found)return window.madplanRecipeLibrary.read(null);
    const payload=result.week?.payload;
    if(!payload)throw new Error('Retbiblioteket mangler på serveren');
    const codec=window.madplanPayloadCodec;
    const decoded=codec?await codec.decompress(payload):payload;
    if(decoded?.v!==1||!decoded.recipes||!decoded.marks)
      throw new Error('Retbiblioteket har et ukendt format');
    return window.madplanRecipeLibrary.read(decoded);
  }

  async function writeRecipeLibrary(snapshot){
    const version=new Date().toISOString();
    const makeBody=payload=>new URLSearchParams({
      action:'save',id:RECIPE_LIBRARY_ID,version,payload:JSON.stringify(payload),
      lastEditor:deviceEditor(),note:'Fælles retbibliotek'
    });
    let payload=snapshot;
    let body=makeBody(payload);
    if(JSON.stringify(payload).length>44000||body.toString().length>55000){
      const codec=window.madplanPayloadCodec;
      if(!codec)throw new Error('Retbiblioteket er for stort til at gemme');
      payload=await codec.compress(payload);
      body=makeBody(payload);
    }
    if(JSON.stringify(payload).length>44000||body.toString().length>55000)
      throw new Error('Retbiblioteket er for stort til at gemme');
    await fetch(API,{
      method:'POST',mode:'no-cors',keepalive:true,
      headers:{'Content-Type':'application/x-www-form-urlencoded;charset=UTF-8'},
      body
    });
  }

  function applyRecipeLibrary(incoming){
    if(window.madplanRecipeLibrary.merge(incoming)){
      renderRecipes();
      renderPlan();
    }
  }

  async function syncRecipeLibrary(){
    if(syncingRecipes||window.madplanBootstrapping)return;
    const library=window.madplanRecipeLibrary;
    syncingRecipes=true;
    recipeSyncRequested=false;
    try{
      const remote=await readRecipeLibrary();
      applyRecipeLibrary(remote);
      if(!library.includes(remote)){
        updateRecipeSyncStatus('Synkroniserer retbibliotek…');
        const snapshot=library.snapshot();
        await writeRecipeLibrary(snapshot);
        let checked;
        for(let attempt=0;attempt<3;attempt++){
          if(attempt)await new Promise(resolve=>setTimeout(resolve,600*attempt));
          checked=await readRecipeLibrary();
          applyRecipeLibrary(checked);
          if(library.includes(checked,snapshot))break;
        }
        if(!library.includes(checked,snapshot))throw new Error('Gemningen blev ikke bekræftet');
        if(!library.includes(checked))recipeSyncRequested=true;
      }
      updateRecipeSyncStatus('');
    }catch(error){
      updateRecipeSyncStatus('Retbibliotek afventer synkronisering. '+describeSyncFailure(error));
    }finally{
      syncingRecipes=false;
      if(recipeSyncRequested)syncRecipeLibrary();
    }
  }

  window.madplanSyncRecipeLibrary=function(){
    recipeSyncRequested=true;
    updateRecipeSyncStatus('Synkroniserer retbibliotek…');
    syncRecipeLibrary();
  };

  if(typeof buildShopping==='function'){
    buildShopping=function(opts={}){
      let keepManual=opts.keepManual!==false;
      let prior=keepManual?shoppingSnapshot():[];
      let manual=keepManual?shopping.filter(i=>(i.source==='manuelt'||i.source==='ekstra')&&i.name).map(i=>({
        id:i.id||id(),name:cleanName(i.name),category:i.category||'andet',qty:Number(i.qty)||1,on:i.on!==false,source:'manuelt'
      })) : [];
      let m={};
      function add(name,cat,qty=1,source='ret'){
        name=cleanName(name);cat=fixCategory(name,cat||'andet');
        let key=shoppingKey(name,cat,source);
        if(!m[key])m[key]={id:id(),name,category:cat,qty:0,on:true,source};
        m[key].qty+=qty;
      }
      plan.map(byId).forEach((r,di)=>(r.ingredients||[]).forEach(i=>{if(ingOn(di,i))add(i.name,i.category,1,'ret')}));
      STANDARD.forEach(i=>add(i.name,i.category,i.qty,'standard'));
      manual.forEach(i=>{let key=shoppingKey(i.name,i.category,'manuelt');if(!m[key])m[key]=i;else m[key].qty+=i.qty});
      shopping=Object.values(m).sort((a,b)=>CATS.indexOf(a.category)-CATS.indexOf(b.category)||a.source.localeCompare(b.source,'da')||a.name.localeCompare(b.name,'da'));
      applyShoppingSnapshot({sx:prior});
    };
  }

  window.madplanRebuildAfterRecipeEdit=function(previous,recipe){
    const delta=new Map();
    for(const [definition,sign] of [[previous,-1],[recipe,1]]){
      for(const ingredient of definition.ingredients){
        const key=shoppingKey(ingredient.name,ingredient.category,'ret');
        const entry=delta.get(key)||{name:ingredient.name.toLowerCase(),count:0};
        entry.count+=sign;
        delta.set(key,entry);
      }
    }
    const affected=new Set([...delta.values()].filter(entry=>entry.count).map(entry=>entry.name));
    if(!affected.size)return;
    const retained=shoppingSnapshot().filter(([name,,source])=>source!=='ret'||!affected.has(name.toLowerCase()));
    buildShopping();
    applyShoppingSnapshot({sx:retained});
  };

  if(typeof itemRow==='function'){
    itemRow=function(i){
      i.category=resolvedCategory(i.name,i.category,i.source);
      return '<div class="item"><button class="check '+(i.on?'on':'')+'" data-toggle="'+i.id+'">'+(i.on?'✓':'')+'</button><div><b>'+esc(i.name)+'</b><div class="sub" style="margin:2px 0 0">'+esc(sourceLabel(i.source))+'</div></div><div class="qty"><button data-minus="'+i.id+'">−</button><span>'+i.qty+'</span><button data-plus="'+i.id+'">+</button></div></div>';
    };
  }

  if(typeof addItem==='function'){
    addItem=function(cat,name){
      name=cleanName(name);cat=cat||'andet';
      let found=shopping.find(i=>i.category===cat&&i.name.toLowerCase()===name.toLowerCase()&&(i.source==='manuelt'||i.source==='ekstra'));
      if(found){found.qty++;found.on=true;found.source='manuelt'}
      else shopping.push({id:id(),name,category:cat,qty:1,on:true,source:'manuelt'});
      saveSession();renderList();renderPrint();
    };
  }

  async function loadRemote(weekId,force){
    try{
      if(!weekId || syncing || sending || dirty) return;
      const data=await jsonp({action:'get',id:weekId});
      if(data&&data.ok&&data.found&&data.week&&data.week.payload){
        const codec=window.madplanPayloadCodec;
        if(data.week.payload.__madplan_format&&!codec)
          throw new Error('Opdater appen for at læse komprimeret madplan');
        data.week.payload=codec?await codec.decompress(data.week.payload):data.week.payload;
      }
      // En ændring kan være lavet på telefonen, mens serveren svarede.
      if(sending||dirty)return;
      if(!data || !data.ok || !data.found || !data.week || !data.week.payload){
        showSyncStatus('Fælles madplan kunne ikke findes');
        return;
      }
      try{window.madplanLastRemotePayload=data.week.payload;}catch(e){}
      let remoteMeta=data.week.payload.w||{};
      let remoteChanged=remoteMeta.changedAt||remoteMeta.updatedAt||data.week.version||data.week.updatedAt||null;
      let localChanged=(activeWeek&&activeWeek.changedAt)||null;
      // En indledende tvungen hentning må ikke overskrive en nyere lokal uge.
      // Et lokalt tidsstempel uden en uafsendt ændring er ikke bevis
      // på, at planen er indlæst. Hent serverens uge ved første åbning.
      if(weekId===CURRENT_ID && pendingLocal() && (
        olderThanLastReset(remoteMeta) ||
        (localChanged&&remoteChanged&&new Date(remoteChanged)<new Date(localChanged))
      )){
        dirty=true;
        showSyncStatus('Lokale ændringer afventer synkronisering');
        saveRemoteNow(true);
        return;
      }
      if(remoteAppliedVersion===remoteChanged && localChanged && remoteChanged &&
         new Date(remoteChanged).getTime()===new Date(localChanged).getTime() &&
         shoppingMatchesSnapshot(data.week.payload)){
        activeWeek.lastEditor=data.week.lastEditor||remoteMeta.lastEditor||activeWeek.lastEditor;
        activeWeek.savedAt=data.week.updatedAt||remoteMeta.savedAt||activeWeek.savedAt;
        saveWeekMeta();
        refreshWeekHeader();
        showSyncStatus(confirmedStatus());
        return;
      }
      const archive=window.madplanArchive;
      if(archive&&Array.isArray(data.week.payload.archiveIndex)){
        archive.mergeIndex(data.week.payload.archiveIndex);
      }
      syncing=true;
      shopping=[];
      pendingShopping=null;
      applyState(data.week.payload);
      activeWeek=Object.assign({},activeWeek||{},remoteMeta,{id:data.week.id||weekId,changedAt:remoteChanged,updatedAt:remoteChanged,savedAt:remoteMeta.savedAt||data.week.updatedAt||null,lastEditor:data.week.lastEditor||remoteMeta.lastEditor||'app'});
      if(weekId===CURRENT_ID){
        activeWeek.label=currentLabel();
        rememberReset();
      }
      saveWeekMeta();
      if(pendingShopping){
        shopping=pendingShopping.map(i=>{let source=i.source==='ekstra'?'manuelt':(i.source||'manuelt');return {id:Math.random().toString(36).slice(2,9),name:cleanName(i.name),category:resolvedCategory(i.name,i.category,source),qty:Number(i.qty)||1,on:i.on!==false,source};});
        pendingShopping=null;
        buildShopping();
      }else{
        buildShopping({keepManual:false});
      }
      applyShoppingSnapshot(data.week.payload);
      // Også gamle, allerede aktive uger skal få fem alternativer uden
      // at brugerens madplan eller indkøbsliste nulstilles.
      let repairedSuggestions=false;
      try{
        if(window.madplanMealHistory&&typeof window.madplanMealHistory.ensureAlternativeSuggestions==='function'){
          repairedSuggestions=window.madplanMealHistory.ensureAlternativeSuggestions();
        }
      }catch(e){}
      saveSession(false);
      writeLocalState();
      renderAll();
      // Presentation extensions must not silently replace downloaded counts.
      if(!shoppingMatchesSnapshot(data.week.payload)){
        applyShoppingSnapshot(data.week.payload);
        renderList();
        renderPrint();
        saveSession(false);
        writeLocalState();
        if(!shoppingMatchesSnapshot(data.week.payload)){
          syncing=false;
          showSyncStatus('Synkronisering ufuldstændig · vareantal stemmer ikke med serveren');
          return;
        }
      }
      syncing=false;
      remoteAppliedVersion=remoteChanged;
      clearPending(remoteChanged);
      showSyncStatus(confirmedStatus());
      if(archive)hydrateArchiveParts();
      if(repairedSuggestions)saveSession();
    }catch(e){
      syncing=false;
      showSyncStatus('Kunne ikke kontrollere fælles madplan · '+describeSyncFailure(e));
    }
  }

  if(typeof saveSession==='function'){
    const oldSave=saveSession;
    saveSession=function(touch=true){
      if(window.madplanBootstrapping)return;
      oldSave(touch);
      writeLocalState();
      if(touch!==false) saveRemoteSoon();
    };
  }

  if(typeof shareWeek==='function'){
    shareWeek=async function(){
      saveSession();
      saveRemoteNow(true);
      let longLink=location.origin+location.pathname+'?week='+encodeURIComponent(activeWeek.id||CURRENT_ID);
      let link=longLink;
      try{
        let r=await fetch('https://tinyurl.com/api-create.php?url='+encodeURIComponent(longLink));
        let t=(await r.text()).trim();
        if(r.ok && /^https?:\/\//.test(t)) link=t;
      }catch(e){}
      let msg=['Her er ugens madplan:',link].join(String.fromCharCode(10));
      try{
        if(navigator.share){await navigator.share({title:'Madplan',text:msg});return;}
        await navigator.clipboard.writeText(msg);
        alert('Madplan-linket er kopieret. Send det til hende.');
      }catch(e){prompt('Kopiér Madplan-linket:',msg);}
    };
  }

  startNewWeek=function(){
    if(!confirm('Start ny uge? Den aktuelle madplan og manuelt tilføjede varer ryddes for jer begge.')) return;
    const now=new Date().toISOString();
    activeWeek=newWeekMeta();
    activeWeek.id=CURRENT_ID;
    activeWeek.label=currentLabel();
    activeWeek.changedAt=now;
    activeWeek.updatedAt=now;
    activeWeek.savedAt=null;
    activeWeek.lastEditor=null;
    rememberReset();
    dirty=true;
    saveWeekMeta();
    plan=[]; excluded={}; shopping=[]; pendingShopping=null;
    generatePlan();
    buildShopping({keepManual:false});
    saveSession();
    renderAll();
    saveRemoteNow(true);
  };

  async function bootstrapSharedWeek(){
    try{
      if(window.madplanInitReady)await window.madplanInitReady;
      // restoreLocalState builds the list and reapplies its stored quantities.
      // Rebuilding it again here silently reset edited recipe counts to defaults.
      try{if(!restoreLocalState())buildShopping();renderAll();}catch(e){}
      const urlWeek=new URLSearchParams(location.search).get('week');
      if(urlWeek){
        activeWeek=Object.assign({},activeWeek,{id:urlWeek});
        saveWeekMeta();
        await loadRemote(urlWeek,true);
      }else{
        useCurrentPlanId();
        await loadRemote(CURRENT_ID,true);
      }
    }catch(e){
      showSyncStatus('Kunne ikke hente den fælles madplan');
    }finally{
      window.madplanBootstrapping=false;
      syncRecipeLibrary();
      try{
        if(!plan.length)generatePlan(false);
        saveSession(false);
        renderAll();
      }catch(e){}
    }
  }
  bootstrapSharedWeek();

  // Also refresh while both phones remain open. Focus/visibility still checks immediately.
  setInterval(()=>{
    if(!document.hidden)syncRecipeLibrary();
    if(document.hidden||dirty||sending||syncing)return;
    loadRemote(activeWeek.id||CURRENT_ID,false);
  },30000);

  window.addEventListener('pagehide',()=>saveRemoteNow(false));
  window.addEventListener('beforeunload',()=>saveRemoteNow(false));
  window.addEventListener('online',syncRecipeLibrary);
  window.addEventListener('focus',()=>{
    syncRecipeLibrary();
    if(dirty)saveRemoteNow(false);
    else loadRemote(activeWeek.id||CURRENT_ID,false);
  });
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden)syncRecipeLibrary();
    if(document.hidden){if(dirty)saveRemoteNow(false);}
    else if(dirty)saveRemoteNow(false);
    else loadRemote(activeWeek.id||CURRENT_ID,false);
  });
})();