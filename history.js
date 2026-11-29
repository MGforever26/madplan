(function(){
  const HISTORY_KEY='madplan_meal_history_v1';
  const MAX_WEEKS=520;
  const DAY_MS=86400000;
  const SUGGESTION_GAP_MS=14*DAY_MS;
  const KID_FRIENDLY_BONUS=1.15;
  let mealHistory=loadHistory();

  function norm(x){
    const name=String(x||'').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
    // De tidligere pitabrød og den samlede pita tæller som samme ret i historikken.
    return name==='pitabrød'?'pita med barbecuekikærter'.normalize('NFD').replace(/[\u0300-\u036f]/g,''):name;
  }

  function loadHistory(){
    try{
      const x=JSON.parse(localStorage.getItem(HISTORY_KEY)||'[]');
      return normalizeHistory(x);
    }catch(e){return [];}
  }

  function calendarWeekKey(timestamp){
    try{
      const date=new Date(timestamp);
      if(!Number.isFinite(date.getTime()))return '';
      const week=isoWeek(date);
      return week.y+'-W'+String(week.w).padStart(2,'0');
    }catch(e){return '';}
  }

  function normalizeHistory(list){
    if(!Array.isArray(list)) return [];
    const valid=list.map(x=>({
      startedAt:x&&x.startedAt||null,
      endedAt:x&&x.endedAt||null,
      label:x&&x.label||'',
      recipes:Array.isArray(x&&x.recipes)?x.recipes.map(v=>String(v||'').trim()).filter(Boolean):[],
      suggestions:Array.isArray(x&&x.suggestions)?x.suggestions.map(v=>String(v||'').trim()).filter(Boolean):[],
      confidence:Number(x&&x.confidence)||0
    })).filter(x=>x.startedAt&&x.endedAt&&x.recipes.length);
    // Flere nulstillinger i samme kalenderuge må højst give én
    // afsluttet uge i statistikken – behold den mest troværdige.
    const byWeek=new Map();
    valid.forEach(x=>{
      const key=calendarWeekKey(x.startedAt)||x.startedAt;
      const existing=byWeek.get(key);
      if(!existing){
        byWeek.set(key,x);
        return;
      }
      const duration=x=>Math.max(0,Date.parse(x.endedAt)-Date.parse(x.startedAt));
      if(x.confidence>existing.confidence
         ||(x.confidence===existing.confidence&&duration(x)>duration(existing))
         ||(x.confidence===existing.confidence&&duration(x)===duration(existing)&&x.endedAt>existing.endedAt)){
        byWeek.set(key,x);
      }
    });
    return [...byWeek.values()]
      .sort((a,b)=>new Date(a.endedAt)-new Date(b.endedAt))
      .slice(-MAX_WEEKS);
  }

  function historyKey(x){
    return String(x.startedAt||'');
  }

  function mergeHistory(incoming){
    const map=new Map();
    normalizeHistory([].concat(mealHistory||[],incoming||[])).forEach(x=>map.set(historyKey(x),x));
    mealHistory=[...map.values()].sort((a,b)=>new Date(a.endedAt)-new Date(b.endedAt)).slice(-MAX_WEEKS);
    saveHistory();
  }

  function saveHistory(){
    try{localStorage.setItem(HISTORY_KEY,JSON.stringify(mealHistory));}catch(e){}
  }

  function currentRecipeNames(){
    try{
      return (plan||[]).map(x=>{
        const r=byId(x);
        return r&&r.name?String(r.name).trim():'';
      }).filter(Boolean);
    }catch(e){return [];}
  }

  function hasShoppingUse(){
    try{
      return (shopping||[]).some(i=>(i&&i.on===false)||i&&['manuelt','ekstra'].includes(i.source));
    }catch(e){return false;}
  }

  function dayIsWeekendish(d){
    const n=d.getDay();
    return n===0||n===1||n===6;
  }

  function archiveConfidence(meta,names,endedAt){
    if(!meta||!meta.createdAt||names.length<3) return 0;
    const start=new Date(meta.createdAt),end=new Date(endedAt);
    if(!isFinite(start)||!isFinite(end)) return 0;
    const age=(end-start)/DAY_MS;
    if(age<3.25) return 0;

    let score=age>=5?3:2;
    const distinct=new Set(names.map(norm)).size;
    if(distinct>=4) score+=1;
    else if(distinct>=3) score+=0.5;
    if(dayIsWeekendish(start)) score+=1;
    if(dayIsWeekendish(end)) score+=1;
    if(hasShoppingUse()) score+=0.5;
    return score;
  }

  function credibleWeek(meta,names,endedAt){
    if(archiveConfidence(meta,names,endedAt)<4.5)return false;
    const elapsed=(Date.parse(endedAt)-Date.parse(meta.createdAt))/DAY_MS;
    // Midtuge-testforløb er ikke en reel afsluttet uge.
    if(elapsed<5&&calendarWeekKey(meta.createdAt)===calendarWeekKey(endedAt))return false;
    return true;
  }

  function archiveCurrentWeek(){
    try{
      const names=currentRecipeNames();
      const endedAt=new Date().toISOString();
      const meta=activeWeek||{};
      const confidence=archiveConfidence(meta,names,endedAt);
      if(!credibleWeek(meta,names,endedAt))return false;
      if(mealHistory.some(x=>x.startedAt===meta.createdAt
        ||calendarWeekKey(x.startedAt)===calendarWeekKey(meta.createdAt)))return false;
      const suggestions=(Array.isArray(meta.suggestionIds)?meta.suggestionIds:[])
        .map(rid=>{const r=(recipes||[]).find(x=>x.id===rid);return r&&r.name?String(r.name).trim():'';})
        .filter(Boolean);
      mealHistory.push({
        startedAt:meta.createdAt,
        endedAt,
        label:meta.label||'',
        recipes:names,
        suggestions,
        confidence:Math.round(confidence*10)/10
      });
      mealHistory=normalizeHistory(mealHistory);
      saveHistory();
      return true;
    }catch(e){return false;}
  }

  function ensureWeekMeta(){
    try{
      if(!activeWeek) return;
      const now=new Date().toISOString();
      if(!activeWeek.createdAt) activeWeek.createdAt=now;
      activeWeek.lastSeenAt=now;
      if(typeof store!=='undefined'&&store&&store.set) store.set('madplan_week_meta_v1',activeWeek);
    }catch(e){}
  }

  ensureWeekMeta();
  try{if(window.madplanLastRemotePayload&&Array.isArray(window.madplanLastRemotePayload.h))mergeHistory(window.madplanLastRemotePayload.h);}catch(e){}

  if(typeof newWeekMeta==='function'){
    const oldNewWeekMeta=newWeekMeta;
    newWeekMeta=function(){
      const lastSuggestions=activeWeek&&Array.isArray(activeWeek.suggestionIds)
        ?activeWeek.suggestionIds.slice(0,5):[];
      const olderSuggestions=activeWeek&&Array.isArray(activeWeek.suggestionRecentIds)
        ?activeWeek.suggestionRecentIds.slice(0,5):[];
      const previousSuggestions=new Set([...lastSuggestions,...olderSuggestions]);
      const oldReference=activeWeek?.suggestionReferenceAt||activeWeek?.createdAt;
      const oldCold=!!activeWeek?.suggestionCold;
      const archived=archiveCurrentWeek();
      const m=oldNewWeekMeta();
      const now=new Date().toISOString();
      // En kort testnulstilling er ikke en ny reel madplanuge.
      const retain=!archived&&lastSuggestions.length>0;
      const reference=retain?(oldReference||now):now;
      const suggestions=retain?{ids:lastSuggestions,cold:oldCold}
        :calculateSuggestionState(new Set(),previousSuggestions,suggestionPool(reference));
      m.createdAt=now;
      m.lastSeenAt=now;
      m.suggestionIds=(suggestions.ids||[]).slice(0,5);
      m.suggestionReferenceAt=reference;
      m.suggestionRecentIds=retain?olderSuggestions:lastSuggestions;
      m.suggestionCold=!!suggestions.cold;
      m.suggestionsAligned=true;
      m.suggestionAssignments={};
      kidFilterPositions=null;
      return m;
    };
  }

  if(typeof applyState==='function'){
    const oldApplyState=applyState;
    applyState=function(d){
      const out=oldApplyState(d);
      try{if(d&&Array.isArray(d.h)) mergeHistory(d.h);}catch(e){}
      return out;
    };
  }

  if(typeof stateObj==='function'){
    const oldStateObj=stateObj;
    stateObj=function(){
      ensureWeekMeta();
      const o=oldStateObj();
      try{
        o.h=mealHistory;
        o.w=o.w||{};
        o.w.createdAt=(activeWeek&&activeWeek.createdAt)||null;
        o.w.lastSeenAt=(activeWeek&&activeWeek.lastSeenAt)||null;
        o.w.suggestionIds=(activeWeek&&Array.isArray(activeWeek.suggestionIds))?activeWeek.suggestionIds.slice(0,5):[];
        o.w.suggestionRecentIds=(activeWeek&&Array.isArray(activeWeek.suggestionRecentIds))?activeWeek.suggestionRecentIds.slice(0,5):[];
        o.w.suggestionReferenceAt=activeWeek?.suggestionReferenceAt||activeWeek?.createdAt||null;
        o.w.suggestionCold=!!(activeWeek&&activeWeek.suggestionCold);
        o.w.suggestionsAligned=!!(activeWeek&&activeWeek.suggestionsAligned);
        o.w.suggestionAssignments=(activeWeek&&activeWeek.suggestionAssignments)||{};
        saveHistory();
      }catch(e){}
      return o;
    };
  }

  function median(values){
    const a=(values||[]).filter(Number.isFinite).sort((x,y)=>x-y);
    if(!a.length)return null;
    const m=Math.floor(a.length/2);
    return a.length%2?a[m]:(a[m-1]+a[m])/2;
  }

  function historyStats(recipeName){
    const target=norm(recipeName);
    const newest=[...mealHistory].sort((a,b)=>new Date(b.endedAt)-new Date(a.endedAt));
    let usedWeeks=0,lastIndex=-1,suggestedWeeks=0,skippedSuggestions=0;
    const usedDates=[];
    newest.forEach((w,idx)=>{
      const used=new Set((w.recipes||[]).map(norm)).has(target);
      const suggested=new Set((w.suggestions||[]).map(norm)).has(target);
      if(used){
        usedWeeks++;
        const ts=Date.parse(w.endedAt||w.startedAt||'');
        if(Number.isFinite(ts))usedDates.push(ts);
        if(lastIndex<0)lastIndex=idx;
      }
      if(suggested){
        suggestedWeeks++;
        if(!used)skippedSuggestions++;
      }
    });
    usedDates.sort((a,b)=>a-b);
    return {usedWeeks,lastIndex,total:newest.length,suggestedWeeks,skippedSuggestions,usedDates};
  }

  function recurrenceMultiplier(s){
    if(!s||s.usedDates.length<3)return 1;
    const gaps=[];
    for(let i=1;i<s.usedDates.length;i++)gaps.push((s.usedDates[i]-s.usedDates[i-1])/(7*DAY_MS));
    const typical=median(gaps);
    if(!typical||typical<1)return 1;
    const since=(Date.now()-s.usedDates[s.usedDates.length-1])/(7*DAY_MS);
    const ratio=since/typical;
    if(ratio<0.45)return 0.72;
    if(ratio<0.70)return 0.86;
    if(ratio<0.90)return 0.96;
    if(ratio<1.15)return 1.08;
    if(ratio<1.50)return 1.15;
    return 1.22;
  }

  function seasonalMultiplier(s){
    if(!s||s.usedDates.length<4||mealHistory.length<20)return 1;
    const chronological=[...mealHistory].sort((a,b)=>new Date(a.endedAt)-new Date(b.endedAt));
    const first=Date.parse(chronological[0]&&chronological[0].endedAt||'');
    const last=Date.parse(chronological[chronological.length-1]&&chronological[chronological.length-1].endedAt||'');
    if(!first||!last||last-first<180*DAY_MS)return 1;
    const month=new Date().getMonth();
    const near=s.usedDates.filter(ts=>{
      const m=new Date(ts).getMonth();
      const d=Math.abs(m-month);
      return Math.min(d,12-d)<=1;
    }).length;
    const expected=s.usedDates.length*3/12;
    if(near>=2&&near>expected*1.5)return 1.12;
    if(expected>=1.5&&near<expected*0.45)return 0.92;
    return 1;
  }

  function suggestionResponseMultiplier(s){
    if(!s||s.skippedSuggestions<2)return 1;
    return Math.max(0.70,1-Math.min(3,s.skippedSuggestions)*0.09);
  }

  function learnedPreferenceMultiplier(recipeName){
    try{
      if(window.madplanLearning&&typeof window.madplanLearning.preferenceMultiplier==='function'){
        return Number(window.madplanLearning.preferenceMultiplier(recipeName))||1;
      }
    }catch(e){}
    return 1;
  }

  function recipeWeight(r){
    // En aktiv børnesikring er et moderat positivt signal, også uden børnefilter.
    const kidBonus=typeof isKidFriendly==='function'&&isKidFriendly(r)?KID_FRIENDLY_BONUS:1;
    if(!mealHistory.length) return kidBonus*learnedPreferenceMultiplier(r.name);
    const s=historyStats(r.name);
    if(!s.usedWeeks) return 0.85*kidBonus*suggestionResponseMultiplier(s)*learnedPreferenceMultiplier(r.name);
    const freq=s.usedWeeks/Math.max(1,s.total);
    let recency=1;
    if(s.lastIndex===0) recency=0.18;
    else if(s.lastIndex===1) recency=0.70;
    else if(s.lastIndex===2) recency=1.00;
    else if(s.lastIndex===3) recency=1.20;
    else recency=Math.min(1.55,1.30+(s.lastIndex-4)*0.06);
    const score=(0.65+1.9*freq)
      *recency
      *recurrenceMultiplier(s)
      *seasonalMultiplier(s)
      *suggestionResponseMultiplier(s)
      *learnedPreferenceMultiplier(r.name)
      *kidBonus;
    return Math.max(0.12,Math.min(4.5,score));
  }

  function pairCompatibility(candidate,context){
    if(mealHistory.length<8||!context||!context.length)return 1;
    const cn=norm(candidate.name),total=mealHistory.length;
    const cWeeks=mealHistory.filter(w=>new Set((w.recipes||[]).map(norm)).has(cn)).length;
    if(cWeeks<3)return 1;
    let mult=1,signals=0;
    (context||[]).forEach(other=>{
      const on=norm(other&&other.name);
      if(!on||on===cn)return;
      let oWeeks=0,co=0;
      mealHistory.forEach(w=>{
        const set=new Set((w.recipes||[]).map(norm));
        const a=set.has(cn),b=set.has(on);
        if(b)oWeeks++;
        if(a&&b)co++;
      });
      if(oWeeks<3)return;
      const expected=(cWeeks*oWeeks)/Math.max(1,total);
      if(co>=2&&co>expected*1.35){mult*=1.07;signals++;}
      else if(total>=12&&cWeeks>=4&&oWeeks>=4&&co===0){mult*=0.96;signals++;}
    });
    if(!signals)return 1;
    return Math.max(0.88,Math.min(1.16,mult));
  }

  function weightedPick(pool,count,context=[]){
    const left=[...(pool||[])],picked=[];
    while(left.length&&picked.length<count){
      const weights=left.map(r=>recipeWeight(r)*pairCompatibility(r,[...context,...picked]));
      const total=weights.reduce((a,b)=>a+b,0);
      let x=Math.random()*(total||left.length),idx=0;
      if(total){
        for(;idx<left.length-1;idx++){
          x-=weights[idx];
          if(x<=0) break;
        }
      }else idx=Math.floor(Math.random()*left.length);
      picked.push(left.splice(idx,1)[0]);
    }
    return picked;
  }

  function canFillPlan(pool, daysLeft, meatLeft, kidDaysLeft, excludedId){
    let meat=0, other=0, kidMeat=0, kidOther=0;
    for(const recipe of pool){
      if(recipe.id===excludedId)continue;
      if(recipe.type==='kød'){
        meat++;
        if(isKidFriendly(recipe))kidMeat++;
      }else{
        other++;
        if(isKidFriendly(recipe))kidOther++;
      }
    }
    const otherLeft=daysLeft-meatLeft;
    return meatLeft>=0&&meatLeft<=meat&&otherLeft>=0&&otherLeft<=other
      &&Math.min(meatLeft,kidMeat)+Math.min(otherLeft,kidOther)>=kidDaysLeft;
  }

  function distinctRecipes(pool){
    return [...new Map(pool.map(recipe=>[recipe.id,recipe])).values()];
  }

  function weightedKidFriendlyPlan(pool){
    const picked=[];
    let meatLeft=meatDays;
    let remaining=pool;
    for(let day=0;day<days;day++){
      const daysLeft=days-day-1;
      const kidDaysLeft=kidFilterDayIndices().filter(d=>d>day).length;
      // Hvert valg skal efterlade nok retter til begge krav på de resterende dage.
      const candidates=remaining.filter(recipe=>recipeFitsDay(day,recipe)
        &&canFillPlan(remaining,daysLeft,meatLeft-Number(recipe.type==='kød'),kidDaysLeft,recipe.id));
      const [chosen]=weightedPick(candidates,1,picked);
      if(!chosen)return null;
      picked.push(chosen);
      meatLeft-=Number(chosen.type==='kød');
      remaining=remaining.filter(recipe=>recipe.id!==chosen.id);
    }
    return picked;
  }

  function finishGeneratedPlan(pick,persist){
    plan=pick.map(r=>r.id);
    weekRecipes=[];
    if(activeWeek)activeWeek.suggestionsAligned=true;
    excluded={};
    buildShopping();
    if(persist!==false)saveSession();
  }

  if(typeof generatePlan==='function'){
    generatePlan=function(persist=true){
      // Oplagte retter er også gyldige kandidater til den genererede plan.
      // Variationen kommer fra vægtene og udvælgelse uden gentagelser.
      const all=distinctRecipes(recipes||[]);
      if(kidFriendlyDays){
        const pool=all;
        const pick=canFillPlan(pool,days,meatDays,kidFriendlyDays)?weightedKidFriendlyPlan(pool):null;
        if(!pick){
          if(persist!==false)alert('Der er for få retter til at kombinere de valgte køddage og børnesikre dage. Prøv at justere et af tallene.');
          return false;
        }
        finishGeneratedPlan(pick,persist);
        return;
      }
      const requiredMeat=Math.min(Math.max(0,meatDays),days,all.filter(r=>r.type==='kød').length);
      const pool=all;
      const meat=pool.filter(r=>r.type==='kød');
      const other=pool.filter(r=>r.type!=='kød');
      let pick=weightedPick(meat,Math.min(meatDays,meat.length),[]);
      const chosen=new Set(pick.map(r=>r.id));
      pick=pick.concat(weightedPick(other.filter(r=>!chosen.has(r.id)),Math.max(0,days-pick.length),pick));
      pick.forEach(r=>chosen.add(r.id));
      if(pick.length<days){
        pick=pick.concat(weightedPick(pool.filter(r=>!chosen.has(r.id)),days-pick.length,pick));
      }
      finishGeneratedPlan(shuffle(pick).slice(0,days),persist);
    };
  }

  function suggestionPool(weekStart=activeWeek?.suggestionReferenceAt||activeWeek?.createdAt){
    const available=new Set(),regular=new Set();
    // De arkiverede uger kan indeholde noget af perioden, vi skal udelukke.
    const waiting=window.madplanArchive?.pendingHydration().some(id=>id.endsWith('-0'));
    if(waiting)return {available,regular,waiting};
    const parsed=Date.parse(weekStart);
    const reference=Number.isFinite(parsed)?parsed:Date.now();
    // Kalenderdage: to søndage med forskellige klokkeslæt tæller stadig som to uger.
    const calendarDay=ts=>{const d=new Date(ts);return Date.UTC(d.getFullYear(),d.getMonth(),d.getDate());};
    const seen=new Map();
    for(const week of mealHistory){
      const ended=Date.parse(week.endedAt);
      if(!Number.isFinite(ended)||ended>reference)continue;
      for(const name of new Set(week.recipes.map(norm))){
        const old=seen.get(name);
        seen.set(name,{weeks:(old?.weeks||0)+1,last:Math.max(old?.last||0,ended)});
      }
    }
    for(const recipe of recipes){
      const usage=seen.get(norm(recipe.name));
      if(usage&&calendarDay(usage.last)>calendarDay(reference)-SUGGESTION_GAP_MS)continue;
      available.add(recipe.id);
      if(usage?.weeks>=2)regular.add(recipe.id);
    }
    return {available,regular,waiting:false,reference};
  }

  // Kun afsluttede, troværdige uger giver et negativt signal. Et aktivt
  // fravalg tæller højst én gang pr. uge og kun hvis retten ikke endte på planen.
  function rejectionWeeks(){
    const completed=new Map(mealHistory.map(w=>[w.startedAt,new Set(w.recipes.map(norm))]));
    const out=new Map();
    const events=window.madplanLearning?.events?.()||[];
    for(const e of events){
      const final=completed.get(e.week);
      const name=norm(e.before);
      if(e.type!=='meal_change'||!final||!name||name===norm(e.after)||final.has(name))continue;
      if(!out.has(name))out.set(name,new Set());
      out.get(name).add(e.week);
    }
    return out;
  }

  function weeklyTie(id,reference){
    const key=(calendarWeekKey(reference)||'')+'|'+id;
    let h=2166136261;
    for(let i=0;i<key.length;i++)h=Math.imul(h^key.charCodeAt(i),16777619);
    h^=h>>>16;h=Math.imul(h,0x7feb352d);h^=h>>>15;h=Math.imul(h,0x846ca68b);h^=h>>>16;
    return h>>>0;
  }

  function calculateSuggestionState(exclude=new Set(),previouslySuggested=new Set(),pool=suggestionPool(),retained=[]){
    const keep=new Set(retained);
    const rejected=rejectionWeeks();
    const candidates=recipes.filter(r=>pool.available.has(r.id)&&!exclude.has(r.id)).map(r=>{
      const s=historyStats(r.name);
      const regularity=1+Math.min(0.75,Math.max(0,s.usedWeeks-1)*0.15);
      const negative=rejected.get(norm(r.name))?.size||0;
      const previous=previouslySuggested.has(r.id);
      return {
        r,s,score:recipeWeight(r)*regularity*Math.pow(0.75,Math.min(4,negative))*(previous?0.86:1),
        regular:Number(pool.regular.has(r.id)), familiar:Number(s.usedWeeks>0), kept:Number(keep.has(r.id)),
        tie:weeklyTie(r.id,pool.reference||Date.now())
      };
    });
    candidates.sort((a,b)=>b.regular-a.regular||b.familiar-a.familiar||b.kept-a.kept
      ||b.score-a.score||b.s.lastIndex-a.s.lastIndex||a.tie-b.tie||a.r.id.localeCompare(b.r.id));
    const ids=candidates.slice(0,5).map(candidate=>candidate.r.id);
    return {ids,cold:ids.some(id=>!pool.regular.has(id))};
  }

  function saveWeekSuggestions(state){
    try{
      if(!activeWeek)return state;
      activeWeek.suggestionIds=(state.ids||[]).slice(0,5);
      activeWeek.suggestionCold=!!state.cold;
      if(typeof store!=='undefined'&&store&&store.set)store.set('madplan_week_meta_v1',activeWeek);
    }catch(e){}
    return state;
  }

  function ensureAlternativeSuggestions(pool=suggestionPool()){
    try{
      if(pool.waiting||!activeWeek||!Array.isArray(plan)||!plan.length)return false;
      const aligned=activeWeek.suggestionsAligned===true;
      const saved=(activeWeek.suggestionIds||[]).slice(0,5);
      const allowed=[...new Set(saved.filter(id=>pool.available.has(id)))];
      // Forslagslisten må ikke afhænge af den tilfældigt genererede plan.
      const excluded=new Set();
      const capacity=[...pool.available].filter(id=>!excluded.has(id)).length;
      const regularCapacity=[...pool.regular].filter(id=>!excluded.has(id)).length;
      const keptRegular=allowed.filter(id=>pool.regular.has(id)).length;
      const familiar=new Set(recipes.filter(r=>pool.available.has(r.id)&&historyStats(r.name).usedWeeks>0).map(r=>r.id));
      const familiarCapacity=[...familiar].filter(id=>!excluded.has(id)).length;
      const keptFamiliar=allowed.filter(id=>familiar.has(id)).length;
      const needsChange=allowed.length!==saved.length||allowed.length<Math.min(5,capacity)
        ||keptRegular<Math.min(5,regularCapacity)||keptFamiliar<Math.min(5,familiarCapacity);
      if(aligned&&!needsChange)return false;
      if(needsChange){
        const replacement=calculateSuggestionState(excluded,new Set(activeWeek.suggestionRecentIds||[]),pool,allowed);
        saveWeekSuggestions(replacement);
        const assignments=aligned?Object.entries(activeWeek.suggestionAssignments||{}):[];
        activeWeek.suggestionAssignments=Object.fromEntries(assignments.filter(([id])=>replacement.ids.includes(id)));
      }else if(!aligned){
        activeWeek.suggestionAssignments={};
      }
      activeWeek.suggestionsAligned=true;
      if(typeof store!=='undefined'&&store&&store.set)store.set('madplan_week_meta_v1',activeWeek);
      return needsChange;
    }catch(e){return false;}
  }

  function suggestionState(){
    const pool=suggestionPool();
    if(pool.waiting)return {ids:[],cold:false,pool};
    try{
      ensureAlternativeSuggestions(pool);
      if(activeWeek&&Array.isArray(activeWeek.suggestionIds)){
        const ids=[...new Set(activeWeek.suggestionIds.filter(id=>pool.available.has(id)))].slice(0,5);
        return {ids,cold:ids.some(id=>!pool.regular.has(id)),pool};
      }
    }catch(e){}
    const state=saveWeekSuggestions(calculateSuggestionState(new Set(),new Set(activeWeek?.suggestionRecentIds||[]),pool));
    if(activeWeek){
      activeWeek.suggestionsAligned=true;
      if(typeof store!=='undefined'&&store&&store.set)store.set('madplan_week_meta_v1',activeWeek);
    }
    return {...state,pool};
  }

  function suggestionIds(limit=5){
    return suggestionState().ids.slice(0,limit);
  }

  function pickerRow(day,r,selected,library=false,restricted=false){
    const attrs=library?' data-library-choice="1" data-kid-safe="'+Number(!!isKidFriendly(r))+'"':'';
    const display=library&&restricted&&!isKidFriendly(r)?'none':'block';
    return '<button type="button" data-meal-day="'+day+'" data-meal-id="'+esc(r.id)+'"'+attrs+' style="display:'+display+';width:100%;text-align:left;padding:10px 11px;border:0;background:'+(selected?'var(--soft)':'transparent')+';border-radius:10px;font:inherit;color:inherit;cursor:pointer;font-weight:'+(selected?'700':'500')+'">'+esc(cap(r.name))+(selected?' <span class="sub" style="float:right">valgt</span>':'')+'</button>';
  }

  function libraryFilterButton(mode,restricted){
    const active=(mode==='kids')===restricted;
    return '<button type="button" class="pill" data-meal-filter="'+mode+'" aria-pressed="'+active+'" style="flex:1;cursor:pointer;font:inherit;font-size:12px;padding:7px 8px;background:'+(active?'var(--soft)':'#fff')+';border:1px solid '+(active?'var(--accent)':'var(--line)')+';font-weight:'+(active?'700':'500')+'">'+(mode==='kids'?'Børnesikre retter':'Alle retter')+'</button>';
  }

  function setLibraryFilter(menu,mode){
    if(mode!=='kids'&&mode!=='all')return;
    menu.dataset.mealMode=mode;
    let visible=0;
    menu.querySelectorAll('[data-library-choice]').forEach(row=>{
      const show=mode==='all'||row.dataset.kidSafe==='1';
      row.style.display=show?'block':'none';
      if(show)visible++;
    });
    menu.querySelectorAll('[data-meal-filter]').forEach(button=>{
      const active=button.dataset.mealFilter===mode;
      button.setAttribute('aria-pressed',String(active));
      button.style.background=active?'var(--soft)':'#fff';
      button.style.borderColor=active?'var(--accent)':'var(--line)';
      button.style.fontWeight=active?'700':'500';
    });
    const empty=menu.querySelector('[data-library-empty]');
    if(empty){empty.style.display=visible?'none':'block';empty.textContent=mode==='kids'?'Sæt kryds ved børnesikre retter i retbiblioteket.':'Ingen retter i retbiblioteket.';}
  }

  if(typeof dayCard==='function'){
    dayCard=function(i,rid){
      const r=byId(rid);
      const state=suggestionState();
      const allowed=recipes.filter(recipe=>recipeFitsDay(i,recipe));
      const restricted=isKidFilterDay(i);
      const allowedById=new Map(allowed.map(recipe=>[recipe.id,recipe]));
      const excluded=new Set(plan.filter(id=>!state.ids.includes(id)));
      const suggestedIds=restricted
        ?calculateSuggestionState(new Set([...excluded,...recipes.filter(recipe=>!allowedById.has(recipe.id)).map(recipe=>recipe.id)]),
          new Set(activeWeek?.suggestionRecentIds||[]),state.pool,state.ids).ids
        :state.ids;
      const suggested=suggestedIds.map(id=>allowedById.get(id)).filter(Boolean);
      const picker='<details data-meal-picker="'+i+'" style="margin:10px 0">'
        +'<summary style="cursor:pointer;border:1px solid var(--line);border-radius:12px;padding:11px 12px;background:#fff;font-weight:600">'+esc(cap(r.name))+'</summary>'
        +'<div data-meal-menu="'+i+'" data-meal-mode="'+(restricted?'kids':'all')+'" style="margin-top:6px;border:1px solid var(--line);border-radius:14px;padding:8px;background:#fff;max-height:360px;overflow:auto">'
        +(suggested.length?'<div class="sub" style="font-weight:700;padding:5px 8px 6px">Oplagte denne uge</div>'+suggested.map(x=>pickerRow(i,x,x.id===rid)).join(''):'')
        +'<div role="group" aria-label="Filtrér retter" style="display:flex;gap:6px;margin:9px 3px 6px">'+libraryFilterButton('kids',restricted)+libraryFilterButton('all',restricted)+'</div>'
        +recipes.map(x=>pickerRow(i,x,x.id===rid,true,restricted)).join('')
        +'<div data-library-empty class="sub" style="padding:8px;display:'+(allowed.length?'none':'block')+'">'+(restricted?'Sæt kryds ved børnesikre retter i retbiblioteket.':'Ingen retter i retbiblioteket.')+'</div>'
        +'</div></details>';
      return '<div class="card day"><div class="bubble">'+(i+1)+'</div><div><div class="row" style="justify-content:space-between"><h3>Dag '+(i+1)+'</h3><span class="pill">'+esc(r.type)+'</span></div>'
        +(restricted?'<span class="sub">Børnefilter</span>':'')
        +picker
        +(window.madplanIngredientQuantities&&typeof window.madplanIngredientQuantities.renderDay==='function'
          ?window.madplanIngredientQuantities.renderDay(i,r)
          :'<details><summary class="sub">Ingredienser ('+r.ingredients.filter(x=>ingOn(i,x)).length+'/'+r.ingredients.length+' valgt)</summary><div style="margin-top:8px">'
            +r.ingredients.map((x,idx)=>'<div class="item" style="grid-template-columns:32px 1fr"><button class="check '+(ingOn(i,x)?'on':'')+'" onclick="toggleIng('+i+','+idx+')">'+(ingOn(i,x)?'✓':'')+'</button><div><b>'+esc(x.name)+'</b><div class="sub" style="margin:2px 0 0">'+esc(x.category)+'</div></div></div>').join('')
            +'</div></details>')
        +'</div></div>';
    };
  }

  function attachMealPickers(){
    try{
      document.querySelectorAll('details[data-meal-picker]').forEach(d=>{
        d.addEventListener('toggle',()=>{
          if(!d.open)return;
          document.querySelectorAll('details[data-meal-picker]').forEach(other=>{if(other!==d)other.open=false;});
          const menu=d.querySelector('[data-meal-menu]');
          if(menu){
            setLibraryFilter(menu,isKidFilterDay(Number(d.dataset.mealPicker))?'kids':'all');
            menu.scrollTop=0;
          }
        });
      });
      document.querySelectorAll('[data-meal-filter]').forEach(button=>{
        button.onclick=()=>{
          const menu=button.closest('[data-meal-menu]');
          if(menu)setLibraryFilter(menu,button.dataset.mealFilter);
        };
      });
      document.querySelectorAll('[data-meal-day][data-meal-id]').forEach(b=>{
        b.onclick=()=>{
          const day=Number(b.dataset.mealDay),recipeId=b.dataset.mealId;
          const recipe=recipes.find(r=>r.id===recipeId);
          if(!Number.isInteger(day)||day<0||day>=plan.length||!recipe)return;
          // Et aktivt valg af Alle retter må gerne fravige genereringskravet.
          const manualAll=b.dataset.libraryChoice==='1'&&b.closest('[data-meal-menu]')?.dataset.mealMode==='all';
          if(!manualAll&&!recipeFitsDay(day,recipe))return;
          const fromSuggestion=b.dataset.suggestionChoice==='1';
          const changed=plan[day]!==recipeId;
          const assignments=Object.assign({},(activeWeek&&activeWeek.suggestionAssignments)||{});
          if(changed)Object.keys(assignments).forEach(id=>{if(assignments[id]===day)delete assignments[id];});
          if(fromSuggestion)assignments[recipeId]=day;
          if(activeWeek)activeWeek.suggestionAssignments=assignments;
          selectedSuggestionId=null;
          if(!changed){if(fromSuggestion)saveSession();renderPlan();return;}
          plan[day]=recipeId;
          Object.keys(excluded).forEach(k=>{if(k.startsWith(day+'|'))delete excluded[k];});
          buildShopping();
          saveSession();
          renderAll();
        };
      });
    }catch(e){}
  }

  let selectedSuggestionId=null;

  function renderSuggestionStrip(){
    try{
      const host=document.querySelector('#plan .grid.days');
      if(!host||!host.parentNode)return;
      const old=document.getElementById('meal-history-suggestions');
      if(old)old.remove();
      const state=suggestionState();
      const suggested=state.ids.map(id=>(recipes||[]).find(r=>r.id===id)).filter(Boolean);
      if(!suggested.length)return;
      if(!suggested.some(r=>r.id===selectedSuggestionId))selectedSuggestionId=null;

      const box=document.createElement('div');
      box.id='meal-history-suggestions';
      box.className='card no-print';
      box.style.padding='13px 16px';
      box.style.marginBottom='14px';
      const note='Retter, vi ofte vælger, men ikke har fået i et stykke tid. Forslagene bygger på vores tidligere madplaner.';

      const chosen=suggested.find(r=>r.id===selectedSuggestionId);
      const buttons=chosen?plan.map((currentId,day)=>{
        if(!recipeFitsDay(day,chosen))return '';
        const selected=currentId===chosen.id;
        return '<button type="button" class="pill" data-meal-day="'+day+'" data-meal-id="'+esc(chosen.id)+'" data-suggestion-choice="1" aria-label="Vælg '+esc(cap(chosen.name))+' til dag '+(day+1)+'" style="cursor:pointer;font-family:inherit;padding:7px 10px;background:'+(selected?'var(--soft)':'#fff')+';border:1px solid var(--line)">Dag '+(day+1)+(selected?' ✓':'')+'</button>';
      }).join(''):'';
      const chooser=chosen
        ?'<div class="row" style="gap:7px;margin-top:9px;align-items:center">'
          +(buttons?'<span class="sub" style="margin-right:2px">Vælg dag:</span>'+buttons:
            '<span class="sub">Retten kan vælges på en dag uden børnefilter.</span>')
          +'</div>'
        :'';

      box.innerHTML='<div class="sub" style="font-weight:700;margin-bottom:7px">Oplagte denne uge</div>'
        +'<div class="row" style="gap:7px">'
        +suggested.map(r=>{
          const assignedDay=plan.indexOf(r.id);
          const label=assignedDay>=0?' · Dag '+(assignedDay+1):'';
          return '<button type="button" class="pill" data-suggestion-id="'+esc(r.id)+'" aria-expanded="'+(r.id===selectedSuggestionId?'true':'false')+'" style="cursor:pointer;opacity:.88;font-family:inherit;border:1px solid '+(r.id===selectedSuggestionId?'var(--accent)':'transparent')+'">'+esc(cap(r.name))+esc(label)+'</button>';
        }).join('')
        +'</div>'
        +chooser
        +'<div class="sub" style="margin-top:6px">'+esc(note)+'</div>';
      host.parentNode.insertBefore(box,host);
      box.querySelectorAll('[data-suggestion-id]').forEach(button=>{
        button.onclick=()=>{
          const id=button.dataset.suggestionId;
          selectedSuggestionId=(id===selectedSuggestionId)?null:id;
          renderPlan();
        };
      });
    }catch(e){}
  }

  if(typeof renderPlan==='function'){
    const oldRenderPlan=renderPlan;
    renderPlan=function(){
      const out=oldRenderPlan();
      renderSuggestionStrip();
      attachMealPickers();
      return out;
    };
  }

  window.madplanMealHistory={
    count:()=>mealHistory.length,
    entries:()=>mealHistory.map(x=>Object.assign({},x,{recipes:[...(x.recipes||[])],suggestions:[...(x.suggestions||[])]})),
    score:name=>{
      const r=(recipes||[]).find(x=>norm(x.name)===norm(name));
      return r?recipeWeight(r):null;
    },
    suggestions:()=>suggestionIds().map(x=>{const r=(recipes||[]).find(y=>y.id===x);return r?r.name:x;}),
    ensureAlternativeSuggestions,
    canGenerateKidFriendlyPlan:(pool=recipes)=>!kidFriendlyDays||canFillPlan(distinctRecipes(pool),days,meatDays,kidFriendlyDays),
    mergeArchive:entries=>mergeHistory(entries),
    currentWeekEligible:()=>credibleWeek(activeWeek||{},currentRecipeNames(),new Date().toISOString())
  };
})();