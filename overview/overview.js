const liveMode = new URLSearchParams(location.search).get("live") === "1";
let liveData = {asOf:null,sessions:[],notices:[],traffic:[]};
let liveDetail = null;
if (liveMode) {
  document.getElementById("worklistBack").href="./?live=1";
  document.getElementById("brandHome").href="./?live=1";
}
// Each row records one component transfer. A trigger may fan out or be folded into a batch.
const transfers=[];
for(let sec=-62;sec<=44;sec+=2){
  const n=(sec+62)/2,client=clients[[0,2,0,1,3,2,0][n%7]];
  transfers.push([sec,client],[sec+0.2,"route"]);
  if(n%3===0) transfers.push([sec+0.5,"work"],[sec+1.2,"report"]);
}
for(const row of notices) transfers.push([row[0],"notice"]);
let t=0, playing=true, scope="active",filter="all";
let pickedScope=false;
const get=id=>document.getElementById(id);
function fmt(sec){
  if(liveMode) return new Date(sec*1000).toLocaleTimeString("zh-CN",{hour12:false});
  return new Date(Date.UTC(2026,10,26,14,32,0)+sec*1000).toISOString().slice(11,19);
}
function escapeHtml(value){
  return String(value).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
    .replaceAll('"',"&quot;").replaceAll("'","&#39;");
}
function currentNotices(){
  if(!liveMode) return notices;
  if(Array.isArray(liveData.attentionLog)){
    const kinds={decision:"attention",stopped:"error",review:"result",context:"impact"};
    return liveData.attentionLog.map(n=>[Math.floor(n.at/1000),kinds[n.kind],n.client.toLowerCase()+"/"+n.sessionId,n.title,n.context,n.id]);
  }
  return liveData.notices.map(n=>[Math.floor(n.at/1000),"attention","dsh/"+n.session,"DSH 审批请求",n.text,n.id]);
}
function currentAnswer(id){
  return liveMode
    ? (liveData.notices.find(n=>n.id===id)?.answered ? {text:"已在 DSH 处理。"} : undefined)
    : answerAt(id,t);
}
function currentTransfers(){
  return liveMode ? liveData.traffic.map(sample=>[Math.floor(sample.at/1000),sample.client??"DSH",sample.count]) : transfers;
}
function snapshot(){
  if(liveMode) return liveData.sessions.map(s=>{
    const client=s.client??"DSH";
    const namespace=client.toLowerCase()+"/";
    const parent=(s.relation==="spawn"||client==="Codex")&&s.parentId&&liveData.sessions.some(candidate=>candidate.id===s.parentId&&candidate.client===client)
      ? namespace+s.parentId : undefined;
    const age=liveData.asOf-s.lastAt;
    const withinLastHour=s.withinLastHour??(age>=0&&age<3_600_000);
    const hasOpenTurn=s.hasOpenTurn??(!s.ended&&s.activity!=="已读到会话记录");
    const retained=s.state==="unknown"&&hasOpenTurn&&withinLastHour;
    const step=retained&&!s.hasOpenTurn ? "本轮尚未收到结束记录。上次活动："+s.step : s.step;
    return {
      client,id:namespace+s.id,parent,nativeId:s.id,name:s.title,step,state:s.state,
      start:Math.floor(s.startedAt/1000),last:Math.floor(s.lastAt/1000),withinLastHour,
      inCurrentView:(s.inCurrentView??(!["done","unknown"].includes(s.state)||retained)) ||
        liveData.actionItems?.some(i=>i.client===client && i.sessionId===s.id),
      plan:"计划待确认",tokens:Number.isSafeInteger(s.turnTokens)?s.turnTokens.toLocaleString("zh-CN"):null,
      lastCallTokens:s.lastCallTokens,accountLimits:s.accountLimits,previousTurns:s.previousTurns??[],
    };
  });
  const demo=demoWorkspace(t), base=demo.asOf-t*1000, original=demoSnapshot(t);
  return demo.sessions.map(s=>{
    const native=original.find(v=>v.id===s.id);
    return {...native,client:s.client,id:s.id,name:s.title,state:s.state,step:s.step,plan:native?.plan||s.title,
      start:(s.startedAt-base)/1000,last:(s.lastAt-base)/1000,withinLastHour:s.withinLastHour,
      inCurrentView:s.inCurrentView || demo.actionItems.some(i=>i.sessionId===s.id && i.client===s.client),
      tokens:s.displayTokens??null};
  });
}

function isCurrent(s){
  return s.inCurrentView;
}
function isRecent(s){
  return liveMode ? s.withinLastHour : s.last>t-3600&&s.last<=t;
}
function stateColor(state){
  return ({waiting:"var(--accent)",error:"var(--danger)",running:"var(--good)",done:"var(--dim)",unknown:"var(--dim)"})[state]||"var(--muted)";
}
function chip(s){
  const [label,icon]=states[s.state];
  return '<span class="state '+s.state+'" style="--state:'+stateColor(s.state)+'"><i aria-hidden="true">'+icon+'</i>'+label+'</span>';
}
function usageDate(ms){
  return new Date(ms).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false});
}
function quotaLines(s){
  const quota=s.accountLimits;
  if(!quota?.windows?.length)return [];
  return quota.windows.map(w=>{
    const windowName=w.minutes%1440===0?(w.minutes/1440)+" 天":w.minutes%60===0?(w.minutes/60)+" 小时":w.minutes+" 分钟";
    if(w.resetsAt<=liveData.asOf)return windowName+"额度窗口已结束，等新快照";
    const remaining=Number((100-w.usedPercent).toFixed(2));
    return windowName+"额度剩 "+remaining+"% · "+usageDate(w.resetsAt)+" 重置";
  }).concat("账号共享 · 采样于 "+usageDate(quota.observedAt));
}
function usageDetails(s){
  const rows=[["本轮用量",s.tokens!=null?s.tokens+" tokens":liveMode?"尚无本轮用量记录":"客户端未提供"]];
  if(Number.isSafeInteger(s.lastCallTokens))rows.push(["最近一次模型调用",s.lastCallTokens.toLocaleString("zh-CN")+" tokens"]);
  const quota=quotaLines(s);
  if(quota.length)rows.push(["账号额度快照",quota.join("　")]);
  else if(liveMode&&s.client==="ZCode")rows.push(["账号额度","本地会话库只记录用量，套餐余量尚未接入"]);
  let html=rows.map(([label,value])=>"<dt>"+escapeHtml(label)+"</dt><dd>"+escapeHtml(value)+"</dd>").join("");
  if(s.previousTurns?.length){
    const history=s.previousTurns.slice().reverse().map(turn=>"<li>"+escapeHtml(usageDate(turn.startedAt))+" · "+
      escapeHtml(turn.tokens.toLocaleString("zh-CN"))+" tokens</li>").join("");
    html+="<dt>以前各轮</dt><dd><details class='usage-history'><summary>查看 "+s.previousTurns.length+" 轮用量</summary><ul>"+history+"</ul></details></dd>";
  }
  return html;
}
function row(s){
  const duration=Math.max(0,Math.floor(((s.state==="done"||s.state==="unknown"?s.last:t)-s.start)/60));
  return '<button class="session '+(s.parent?"child":"")+'" data-session="'+escapeHtml(s.id)+'"><span class="client">'+s.client+(s.parent?" · 子任务":"")+'</span><span><h3>'+escapeHtml(s.name)+'</h3><p><span class="label">原计划</span>'+escapeHtml(s.plan)+'</p><p><span class="label">当前</span>'+escapeHtml(s.step)+'</p></span><span>'+chip(s)+'<span class="session-meta" title="本轮经过时间 · token 用量" style="display:block">'+duration+'m · '+(s.tokens!=null?s.tokens+" tokens":"—")+'</span></span></button>';
}
function noticeKey(n){
  return n[5] || n[2]+"/"+n[1]+"/"+n[0];
}
function notice(n){
  const [at,kind,id,title,body,questionId]=n;
  const answered=questionId && currentAnswer(questionId);
  const label=answered ? "已答复" : kinds[kind][0];
  const color=answered ? "var(--muted)" : ({attention:"var(--accent)",error:"var(--danger)",result:"var(--good)"})[kind]||"var(--muted)";
  const action=kind==="impact"?"查看依据":id==="api"?"打开示例文档":"";
  const c=title==="两项任务仍在推进"?"Codex + DSH":liveMode?"DSH":sessions.find(s=>s.id===id).client;
  return '<button class="notice" data-kind="'+kind+'" style="--tone:'+color+'" data-notice="'+escapeHtml(noticeKey(n))+'"><span class="notice-top">'+label+'<time>'+fmt(at)+'</time></span><strong>'+escapeHtml(title)+'</strong><p>'+escapeHtml(body)+'</p><span class="channel">'+c+(action?' · <span class="notice-action">'+action+' ↗</span>':'')+'</span></button>';

}
const ledgerKinds={
  decision:["等你决定","决策请求","var(--accent)"],
  stopped:["任务已停","停工记录","var(--danger)"],
  context:["上下文将满","容量预警","var(--accent)"],
  review:["等你验收","验收请求","var(--good)"]
};
const deliveryLabels={pending:"系统提醒待投递",sending:"正在发往 macOS",accepted:"macOS 已接收",unknown:"macOS 接收状态未知",quiet:"仅记录，无系统补发"};
function ledgerNotice(entry){
  const [action,category,tone]=ledgerKinds[entry.kind]||["提醒","提醒记录","var(--muted)"];
  const current=entry.active&&!entry.acknowledged;
  let label=action;
  const state=[current?"当前待办":category];
  if(entry.acknowledged){
    label=entry.kind==="review"?"工作台已标为验收":"工作台已标为看过";
    if(!entry.active)state.push("已离开当前待办");
  }else if(!entry.active)label="已离开当前待办";
  state.push(deliveryLabels[entry.delivery]||"系统投递状态未知");
  for (const receipt of entry.receipts||[]) {
    const labels={queued:"待投递",sending:"投递中",accepted:"平台已接收",withdrawn:"已撤回",unknown:"待核对",rejected:"被拒绝"};
    state.push((receipt.channel==="dingtalk"?"钉钉":"飞书")+" · "+(labels[receipt.state]||"待核对"));
  }
  const href="./?live=1#item="+encodeURIComponent(entry.id);
  const context=entry.context&&entry.context!==entry.title?"<p>"+escapeHtml(entry.context)+"</p>":"";
  return '<a class="notice" href="'+escapeHtml(href)+'" data-item="'+escapeHtml(entry.id)+'" style="--tone:'+(current?tone:"var(--muted)")+'">'+
    '<span class="notice-top">'+label+' · '+escapeHtml(entry.client)+'<time>'+escapeHtml(usageDate(entry.at))+'</time></span>'+
    '<span class="ledger-title"><strong>'+escapeHtml(entry.title)+'</strong><span>在工作台查看 ↗</span></span>'+context+
    '<span class="channel">'+state.join(' · ')+'</span></a>';
}
function renderFeed(ready){
  const log=liveMode&&Array.isArray(liveData.attentionLog)?liveData.attentionLog:null;
  get("ledgerFilters").hidden=!log;
  get("noticeFilters").hidden=Boolean(log);
  const filters=log?get("ledgerFilters"):get("noticeFilters");
  if(![...filters.querySelectorAll("button")].some(b=>b.dataset.filter===filter))filter="all";
  for(const b of filters.querySelectorAll("button"))b.setAttribute("aria-pressed",String(b.dataset.filter===filter));
  const feed=log??currentNotices().filter(n=>n[0]<=t);
  let visible=feed;
  if(filter!=="all"){
    if(log)visible=feed.filter(n=>n.kind===filter);
    else visible=feed.filter(n=>filter==="attention"?["attention","impact","error"].includes(n[1]):n[1]==="result");
  }
  get("noticeCount").textContent=!ready?"—":filter==="all"?feed.length+" 条":visible.length+" / "+feed.length+" 条";
  const container=get("feed");
  const html=visible.length?visible.map(log?ledgerNotice:notice).join(""):'<p class="empty-feed">当前筛选下没有通知记录。</p>';
  if(container.dataset.mark!==html){
    const focus=container.contains(document.activeElement)?document.activeElement.dataset.item:undefined;
    container.innerHTML=html;container.dataset.mark=html;
    if(focus)container.querySelector('[data-item="'+CSS.escape(focus)+'"]')?.focus({preventScroll:true});
  }
}
const ns="http://www.w3.org/2000/svg";
function el(tag,attrs,parent,text){
  const node=document.createElementNS(ns,tag);
  for(const [k,v] of Object.entries(attrs)) node.setAttribute(k,v);
  if(text!==undefined)node.textContent=text;
  parent.append(node);return node;
}
const narrowMap=matchMedia("(max-width:560px)");
const nodeNames={route:"Intake → Router",work:"Router → Worker",report:"Worker → Router",notice:"Router → Outbox"};
const roles={Intake:"去重、落库，保留每次观察的来源。",Router:"将事件归入观察工单，并决定是否需要通知。",Worker:"核对目标与改动，提交有依据的进度报告。",Outbox:"记录本地通知，提供进展、待办和验收入口。"};
const pigments={source:"var(--dim)",route:"var(--ink)",work:"var(--muted)",report:"var(--dim)",notice:"var(--accent)"};
const glyphs={
  Codex:"M-9 -5l5 5-5 5m9 0h8","Claude Code":"M0 -9v18M-9 0H9M-6 -6L6 6M6 -6L-6 6",
  DSH:"M-9 4q5-16 12-6l5-2-2 6q-5 9-15 2Z",ZCode:"M-7 -6H7L-7 6H7",
  editing:"M-7 6l2-6 8-8 4 4-8 8Zm7-11 4 4",thinking:"M-7 0h.1M0 0h.1M7 0h.1",
  waiting:"M-4 -6V6M4 -6V6",error:"M0 -5v6M0 5h.1",
  unknown:"M-2 -3a2 2 0 1 1 3 2l-1 1m0 3h.1",running:"M-7 2a7 7 0 1 1 4 5",done:"M-6 0l4 4 8-9"
};
let edgeViews=new Map(), graphItems=new Map(), selected=null, previousLayout="";
let tracePath=null;
function svgText(parent,x,y,value,size=12,color="var(--ink)",attrs={}){
  return el("text",{x,y,fill:color,"font-size":size,...attrs},parent,value);
}
function icon(parent,type,x,y,scale=1,color="currentColor"){
  const group=el("g",{transform:"translate("+x+" "+y+") scale("+scale+")"},parent);
  const ink=el("g",{class:"glyph"},group);
  el("path",{d:glyphs[type],stroke:color,fill:"none","stroke-width":type==="thinking"?4:1.9,"stroke-linecap":"round","stroke-linejoin":"round"},ink);
}
function target(parent,id,title,neighbors=[],classes=""){
  const group=el("g",{class:"hit "+classes,"data-object":id,role:"button",tabindex:"0","aria-label":title},parent);
  el("title",{},group,title);
  graphItems.set(id,{group,neighbors});
  return group;
}
function box(parent,x,y,width,height,fill,stroke,rx=8){
  return el("rect",{class:"frame",x,y,width,height,rx,fill,stroke},parent);
}
function curved(a,b,c,d){return "M"+a+" C"+b+" "+c+" "+d}
function layout(small){
  if(small)return {w:440,h:610,card:171,groups:[[8,15],[8,157],[8,299],[8,441]],intake:[224,290],router:[333,290],worker:[350,102],out:[350,492],scale:.72};
  return {w:1160,h:614,card:250,groups:[[26,64],[26,190],[26,316],[26,442]],intake:[402,294],router:[706,291],worker:[1028,163],out:[1028,432],scale:1};
}
function wires(l,small){
  const [x,y]=l.intake,[rx,ry]=l.router,[wx,wy]=l.worker,[ox,oy]=l.out;
  const r=l.scale;
  if(!small){
    const feeds=clients.map((client,i)=>{
      const [gx,gy]=l.groups[i],sy=gy+49,ey=y+(i-1.5)*6;
      return [client,curved([gx+l.card,sy],[gx+l.card+72,sy],[x-89,ey],[x-26,ey])];
    });
    return Object.fromEntries([...feeds,
      ["route","M429 294H558"],
      ["work",curved([813,218],[898,199],[902,163],[965,163])],
      ["report",curved([1006,198],[962,250],[916,245],[851,269])],
      ["notice",curved([843,346],[913,363],[921,432],[976,432])]
    ]);
  }
  const connections=clients.map((c,i)=>{
    const [a,b]=l.groups[i];
    return [c,curved([a+l.card,b+55],[x-25,b+55],[x-39,y],[x-22,y])];
  });
  return Object.fromEntries([...connections,
    ["route","M"+[x+29*r,y]+" H"+(rx-46*r)],
    ["work",curved([rx+33*r,ry-31*r],[rx+90*r,ry-70*r],[wx-85*r,wy],[wx-38*r,wy])],
    ["report",curved([wx,wy+36*r],[wx,wy+100*r],[rx+115*r,ry-16*r],[rx+45*r,ry-7*r])],
    ["notice",curved([rx+38*r,ry+24*r],[rx+122*r,ry+55*r],[ox-95*r,oy],[ox-37*r,oy])]
  ]);
}
function drawWire(svg,key,d,ends){
  const color=pigments[key]||pigments.source;
  const name=nodeNames[key]||key+" → Intake";
  const g=target(svg,"edge:"+key,name,ends);
  const line=el("path",{class:"track",d,fill:"none",stroke:color,"stroke-opacity":.7,"marker-end":"url(#arrow-"+(pigments[key]?key:"source")+")"},g);
  const particles=el("g",{"pointer-events":"none"},g);
  const point=line.getPointAtLength(line.getTotalLength()*.51);
  const length=line.getTotalLength();
  const arrow=line.getPointAtLength(length*.7),ahead=line.getPointAtLength(length*.7+1);
  const degrees=Math.atan2(ahead.y-arrow.y,ahead.x-arrow.x)*180/Math.PI;
  el("path",{d:"M-4 -4 3 0-4 4",fill:"none",stroke:color,"stroke-width":2,transform:"translate("+arrow.x+" "+arrow.y+") rotate("+degrees+")"},g);
  const countText=clients.includes(key)?null:svgText(g,point.x,point.y-9,"",11,color,{"text-anchor":"middle",class:"wire-count"});
  el("path",{d,fill:"none",stroke:"transparent","stroke-width":18,"pointer-events":"stroke"},g);
  edgeViews.set(key,{line,particles,d,color,countText});
}
function component(svg,type,at,scale){
  const g=target(svg,type,type+" · "+roles[type]);
  const local=el("g",{transform:"translate("+at+") scale("+scale+")"},g);
  const small=narrowMap.matches;
  instrumentMesh(local,type,small);
  const labels={Router:["事件路由",205],Intake:["采集入库",73],Worker:["分析回报",74],Outbox:["通知交接",72]};
  const [caption,below]=labels[type];
  if(small){
    const offset={Router:86,Worker:-55,Intake:67,Outbox:67}[type];
    svgText(local,0,offset,caption,16,"var(--ink)",{"text-anchor":"middle"});
    return;
  }
  svgText(local,0,below,type.toUpperCase(),type==="Router"?25:15,"var(--ink)",{"text-anchor":"middle","font-weight":500,"letter-spacing":2});
  svgText(local,0,below+20,caption,12,"var(--muted)",{"text-anchor":"middle"});
}
function mapTitle(name,available){
  let used=0, result="";
  for(const ch of name){
    used+=ch.codePointAt(0)<128?.62:1;
    if(used>available)return result+"…";
    result+=ch;
  }
  return name;
}
function source(svg,client,i,l,shown){
  const [x,y]=l.groups[i],width=l.card,small=narrowMap.matches;
  const all=shown.filter(s=>s.client===client);
  const items=all.slice(0,2);
  const g=target(svg,client,client+" · "+all.length+" 个会话",items.map(s=>s.id));
  const top=items.length>1?11:22;
  // The client frame and individual session rows each have their own keyboard target.
  box(g,x,y,width,small?111:101,"var(--surface)","var(--line)",4);
  icon(g,client,x+22,y+top+10,.84,"var(--muted)");
  svgText(g,x+41,y+top+15,client,small?13:16,"var(--ink)",{"font-weight":600});
  svgText(g,x+width-13,y+top+14,small?String(all.length):all.length+" 会话",11,"var(--muted)",{"text-anchor":"end"});
  items.forEach((s,i)=>{
    const cy=y+top+40+i*29,left=x+(s.parent?31:13);
    const node=target(svg,s.id,s.name+" · "+states[s.state][0],[client,...(s.parent?[s.parent]:[])]);
    if(s.parent){
      const branch=target(svg,"parent:"+s.id,"主会话派发子任务",[s.parent,s.id]);
      const d="M"+(x+18)+" "+(cy-17)+"v16h8";
      el("path",{d,fill:"none",class:"track",stroke:"var(--dim)"},branch);
      el("path",{d,fill:"none",stroke:"transparent","stroke-width":12},branch);
    }
    box(node,left,cy-12,width-(left-x)-8,25,"var(--raised)","var(--line)",2);
    const tone=stateColor(s.state);
    const status=el("g",{class:s.state},node);
    if(s.state==="error")el("path",{d:"M"+(left+12)+" "+(cy-9)+"l10 17h-20z",stroke:tone,fill:"var(--surface)"},status);
    else if(s.state==="waiting")box(status,left+4,cy-8,16,16,"var(--surface)",tone,2);
    icon(status,s.state,left+12,cy,.68,tone);
    const labelRoom=width-(left-x)-28-(small?17:68);
    const size=small?11.5:12.5;
    svgText(node,left+28,cy+4,mapTitle(s.name,labelRoom/size-1),size,"var(--ink)");
    if(!small)svgText(node,x+width-14,cy+4,states[s.state][0],10,tone,{"text-anchor":"end"});
  });
}
function drawMap(shown){
  const svg=get("map"),small=narrowMap.matches,l=layout(small),paths=wires(l,small);
  const focus=document.activeElement?.dataset?.object;
  svg.replaceChildren();edgeViews.clear();graphItems.clear();
  svg.setAttribute("viewBox","0 0 "+l.w+" "+l.h);
  const defs=el("defs",{},svg);
  for(const [key,color] of Object.entries(pigments)){
    const marker=el("marker",{id:"arrow-"+key,viewBox:"0 0 8 8",refX:7,refY:4,markerWidth:5,markerHeight:5,orient:"auto",markerUnits:"userSpaceOnUse"},defs);
    el("path",{d:"M0 0L8 4L0 8Z",fill:color},marker);
  }
  tracePath=null;
  if(!small){
    const tags=[[26,"客户端"],[558,"事件处理"],[963,"交付"]];
    for(const [x,name] of tags){
      el("path",{d:"M"+x+" 34h15",stroke:"var(--line)","stroke-width":1.7},svg);
      svgText(svg,x+23,38,name,12,"var(--muted)");
    }
    const trace=el("g",{transform:"translate(0 -41)","aria-label":"近 60 秒采集脉冲，每道刻线为一个采集事件"},svg);
    svgText(trace,26,614,"采集事件",11,"var(--muted)");
    svgText(trace,27,634,"−60 s",10,"var(--dim)");
    svgText(trace,1130,634,"0 s",10,"var(--dim)",{"text-anchor":"end"});
    el("path",{d:"M121 624H1100",stroke:"var(--line)"},trace);
    tracePath=el("path",{fill:"none",stroke:"var(--muted)","stroke-width":1.1},trace);
  }
  const ends={route:["Intake","Router"],work:["Router","Worker"],report:["Worker","Router"],notice:["Router","Outbox"]};
  for(const [key,d] of Object.entries(paths))drawWire(svg,key,d,ends[key]||[key,"Intake"]);
  clients.forEach((c,i)=>source(svg,c,i,l,shown));
  component(svg,"Intake",l.intake,l.scale);component(svg,"Router",l.router,l.scale);
  component(svg,"Worker",l.worker,l.scale);component(svg,"Outbox",l.out,l.scale);
  if(focus)graphItems.get(focus)?.group.focus({preventScroll:true});
}
function highlight(id){
  const neighbors=new Set([id,...(graphItems.get(id)?.neighbors||[])]);
  for(const [key,item] of graphItems)if(item.neighbors.includes(id))neighbors.add(key);
  for(const [key,{group}] of graphItems){
    group.classList.toggle("dim",!!id&&!neighbors.has(key));group.classList.toggle("hot",key===id);
  }
}
function selectionDetails(id){
  const data=snapshot(),s=data.find(s=>s.id===id);
  let title=id,section="组件",description=roles[id]||"",entries=[];
  if(s){
    section=s.client+" · "+states[s.state][0];title=s.name;description=s.step;
    entries=["原计划 · "+s.plan,"本轮用量 · "+(s.tokens!=null?s.tokens+" tokens":"尚无本轮用量记录"),...quotaLines(s),...currentNotices().filter(n=>n[2]===id&&n[0]<=t).slice(0,2).map(n=>fmt(n[0])+"　"+n[3])];
  }else if(id.startsWith("edge:")){
    const key=id.slice(5),rows=currentTransfers().filter(([at,k])=>k===key&&at<=t&&at>t-60);
    title=nodeNames[key]||key+" → Intake";section="事件传递 · 最近 60 秒";description="该方向共传递 "+rows.reduce((sum,row)=>sum+(row[2]??1),0)+" 条。";
    entries=rows.slice(-3).reverse().map(([at])=>fmt(at)+"　"+title);
  }else if(id.startsWith("parent:")){
    const child=data.find(s=>s.id===id.slice(7)),parent=data.find(s=>s.id===child.parent);
    section="派发关系";title="主会话 → 子任务";description=parent.name+" → "+child.name;entries=[child.step];
  }else if(clients.includes(id)){
    section="客户端";description=liveMode?(liveData.sourceHealth?.[id]??"未接入"):"此时间范围内的会话";
    entries=data.filter(s=>s.client===id&&(scope==="active"?isCurrent(s):isRecent(s))).map(s=>s.name+" · "+states[s.state][0]);
  }else if(id==="Outbox"){
    entries=currentNotices().filter(n=>n[0]<=t).slice(0,3).map(n=>fmt(n[0])+"　"+n[3]);
  }else{
    for(const [key,item] of graphItems)if(key.startsWith("edge:")&&item.neighbors.includes(id)){
      const edge=key.slice(5);
      entries.push((nodeNames[edge]||edge+" → Intake")+" · "+currentTransfers().filter(([at,k])=>k===edge&&at<=t&&at>t-60).reduce((sum,row)=>sum+(row[2]??1),0)+" 条 / 分钟");
    }
  }
  return "<small>"+escapeHtml(section)+"</small><h2>"+escapeHtml(title)+"</h2><p>"+escapeHtml(description)+"</p><ul>"+entries.map(text=>"<li>"+escapeHtml(text)+"</li>").join("")+"</ul>";
}
function clearGraph(){
  selected=null;get("inspector").hidden=true;highlight(null);
}
function selectGraph(id){
  if(liveMode&&liveData.asOf===null)return;
  selected=id;highlight(id);
  if(matchMedia("(max-width:800px)").matches){
    get("detailBody").innerHTML=selectionDetails(id);get("detail").showModal();
  }else{
    get("inspectorBody").innerHTML=selectionDetails(id);get("inspector").hidden=false;
  }
}
get("map").addEventListener("click",e=>{const id=e.target.closest("[data-object]")?.dataset.object;if(id)selectGraph(id);else clearGraph()});
get("map").addEventListener("keydown",e=>{
  if(e.key==="Escape"){clearGraph();return}
  if(e.key==="Enter"||e.key===" "){const id=e.target.dataset.object;if(id){e.preventDefault();selectGraph(id)}}
});
get("map").addEventListener("pointerover",e=>{if(!selected)highlight(e.target.closest("[data-object]")?.dataset.object)});
get("map").addEventListener("pointerleave",()=>highlight(selected));
get("clearSelection").onclick=()=>{
  const previous=selected;
  clearGraph();
  graphItems.get(previous)?.group.focus();
};
get("detail").addEventListener("close",clearGraph);
function updateGraph(shown,ready){
  const signature=[narrowMap.matches,...shown.map(s=>[s.id,s.state,s.name,s.parent].join(":"))].join("/");
  if(previousLayout!==signature){
    drawMap(shown);previousLayout=signature;
    if(selected&&!graphItems.has(selected))clearGraph();else highlight(selected);
  }
  const counts=new Map();
  for(const [at,key,count=1] of currentTransfers())if(at>t-60&&at<=t)counts.set(key,(counts.get(key)||0)+count);
  if(tracePath){
    const segments=[];
    for(const [at,source] of currentTransfers()){
      if(at<=t-60||at>t||!clients.includes(source))continue;
      const x=121+(at-t+60)*979/60;
      segments.push("M"+(x-2)+" 624l2 -8 2 13 2 -5");
    }
    tracePath.setAttribute("d",segments.join(" "));
  }
  get("rate").textContent=ready?clients.reduce((sum,c)=>sum+(counts.get(c)||0),0):"—";
  for(const c of clients){
    const count=counts.get(c)||0;
    const row=trafficRows.get(c);
    row.value.textContent=ready?count:"—";
    row.bar.style.width=(100*count/Math.max(1,...clients.map(id=>counts.get(id)||0)))+"%";
  }
  for(const [key,{line,particles,countText,d,color}] of edgeViews){
    const count=counts.get(key)||0;
    line.setAttribute("stroke-width",.7+Math.log2(1+count)*.28);
    if(countText)countText.textContent=ready?count:"—";
    const many=reduce.matches?0:Math.min(3,Math.ceil(count/6));
    if(particles.childElementCount===many)continue;
    particles.replaceChildren();
    for(let i=0;i<many;i++){
      const dot=el("circle",{r:3,fill:color},particles);
      el("animateMotion",{path:d,dur:"4s",begin:(-i*4/many)+"s",repeatCount:"indefinite"},dot);
    }
  }
  if(selected&&!get("inspector").hidden)get("inspectorBody").innerHTML=selectionDetails(selected);
}
narrowMap.addEventListener("change",()=>{clearGraph();render()});
get("legend").innerHTML=Object.entries(states).filter(([key])=>liveMode||key!=="unknown").map(([key,[label,mark]])=>'<span><i aria-hidden="true" style="--tone:'+stateColor(key)+'">'+mark+'</i>'+label+'</span>').join("");

function renderHandoff(waiting){
  const panel=get("handoff");
  const html=waiting.map(s=>'<button data-session="'+escapeHtml(s.id)+'"><b>等待输入</b><span>'+escapeHtml(s.step)+' · '+escapeHtml(s.client)+'</span><span aria-hidden="true">↗</span></button>').join("");
  if(panel.dataset.mark!==html){panel.innerHTML=html;panel.dataset.mark=html}
  get("attentionCount").textContent=waiting.length;
}
function render(){
  const all=snapshot(),live=all.filter(isCurrent),hour=all.filter(isRecent);
  const ready=!liveMode||liveData.asOf!==null;
  get("connectionPanel").hidden=ready;
  get("dashboardGrid").hidden=!ready;
  if(liveMode&&ready&&!pickedScope)scope=!live.length&&hour.length?"hour":"active";
  get("activeTab").setAttribute("aria-pressed",String(scope==="active"));
  get("hourTab").setAttribute("aria-pressed",String(scope==="hour"));
  get("clock").textContent=ready?fmt(t):"—";
  get("activeLabel").textContent="当前会话";
  get("activeCount").textContent=ready?live.length:"—";
  get("hourCount").textContent=ready?hour.length:"—";
  if(ready) {
    const decisions=(liveMode?liveData:demoWorkspace(t)).actionItems?.filter(i=>i.kind==="decision");
    const waiting=new Set(decisions?.map(i=>i.client+"/"+i.sessionId));
    renderHandoff(live.filter(s=>decisions ? waiting.has(s.client+"/"+(s.nativeId||s.id)) : s.state==="waiting"));
    document.querySelectorAll('.channels-link').forEach(link=>{link.hidden=liveMode&&liveData.scope==='notice';});
  }
  else get("attentionCount").textContent="—";
  if(ready && !get("topology").hidden) {
    const data=liveMode?liveData:demoWorkspace(t);
    const eligible=(s)=>scope==="hour"?s.withinLastHour:s.inCurrentView || data.actionItems?.some(i=>i.client===s.client && i.sessionId===s.id);
    // A deep link may point to a completed session outside the current filter.
    const traced=new URLSearchParams(location.hash.slice(1)).get("trace");
    Pipeline.update({...data,sessions:data.sessions.filter(s=>eligible(s)||s.client+"/"+s.id===traced)},liveMode);
  }
  renderFeed(ready);
  let sessionHTML=(scope==="active"?live:hour).map(row).join("");
  if(!sessionHTML&&liveMode&&ready){
    const message=hour.length?"当前没有进行中的会话。点「近 1 小时」查看最近的会话明细。"
      :"已连接。最近 1 小时没有采集到会话活动。";
    sessionHTML='<p class="empty-sessions">'+message+'</p>';
  }
  if(get("sessions").dataset.mark!==sessionHTML){
    get("sessions").innerHTML=sessionHTML;get("sessions").dataset.mark=sessionHTML;
  }
  if(ready&&!get("topology").hidden)updateGraph(scope==="active"?live:hour,ready);
}
function viewSession(id,info){
  const s=snapshot().find(s=>s.id===id);
  if(!s)return;
  if(liveMode)liveDetail={id,noticeId:info?noticeKey(info):null};
  const body=get("detailBody"),sameSession=body.dataset.session===id;
  const historyOpen=sameSession&&Boolean(body.querySelector(".usage-history[open]"));
  body.dataset.session=id;
  const mainHTML='<small>'+s.client+(liveMode?' · 本机会话':' · 演示会话')+'</small><h2>'+escapeHtml(info?info[3]:s.name)+'</h2><p>'+escapeHtml(info?info[4]:s.step)+'</p><dl><dt>原计划</dt><dd>'+escapeHtml(s.plan)+'</dd><dt>当前状态</dt><dd>'+states[s.state][0]+'</dd>'+usageDetails(s)+'<dt>定位会话</dt><dd>在 '+s.client+' 中查找「'+escapeHtml(s.name)+'」。'+(liveMode?' 会话 ID '+escapeHtml(s.nativeId):'')+'</dd></dl>';
  if(!liveMode||info||!sameSession||body.dataset.main!==mainHTML||!body.firstChild){
    body.innerHTML=mainHTML;
    body.dataset.main=info?"":mainHTML;
    if(historyOpen)body.querySelector(".usage-history")?.setAttribute("open","");
  }
  if(info){
    const status=document.createElement("p");
    const answer=info[5] && currentAnswer(info[5]);
    const current=(id==="export" || id==="test") && t>=32 ? exportStatus(t) : s.step;
    status.textContent=(answer ? "这次提问已答复 · "+answer.text+" " : "")+"当前进展 · "+current;
    get("detailBody").append(status);
  }
  if(!liveMode && info?.[1]==="impact"){
    const evidence=document.createElement("section");
    evidence.className="evidence";
    evidence.innerHTML='<h3>查看依据 · 演示记录</h3><dl><dt>用户原话</dt><dd class="request"></dd><dt class="edit-origin"></dt><dd><code></code></dd></dl><pre><code></code></pre><p class="callers"></p><p>提醒发出时，附件用例正在测试修改前的快照。</p><p class="test-status"></p>';
    evidence.querySelector(".request").textContent="“"+exportRequest.quote+"”";
    evidence.querySelector(".edit-origin").textContent="Codex 会话「"+s.name+"」的编辑记录 · "+fmt(sharedEdit.at);
    evidence.querySelector("dd code").textContent=sharedEdit.file;
    evidence.querySelector("pre code").textContent=sharedEdit.diff;
    evidence.querySelector(".callers").textContent="调用位置 · "+sharedEdit.callers.join("、");
    evidence.querySelector(".test-status").textContent=t>=32?"最新验收 · "+exportStatus(t):"最近一次测试 · 附件用例运行中，尚无结果。";
    get("detailBody").append(evidence);
  }
  if(s.id==="api"){
    const action=document.createElement("button");
    action.className="notice-action";action.textContent="打开示例文档 ↗";action.onclick=viewArtifact;
    get("detailBody").append(action);
  }
  if(!get("detail").open)get("detail").showModal();
}

// The offline fixture identifies itself after loading, including under file://.
// Production artifacts are resolved and verified by the local artifact-ID service.
let artifactTimeout;
function viewArtifact(){
  const body=get("detailBody");
  clearTimeout(artifactTimeout);
  body.innerHTML='<small>DSH · 演示交付</small><h2>接口变更说明</h2><p>请核对第 2 节迁移步骤。需要修改时，回到 DSH 的「导出接口变更说明」。</p><p id="artifactStatus" role="status">正在打开随包提供的文件…</p>';
  const frame=document.createElement("iframe");
  frame.id="artifactPreview";frame.title="示例文件《接口变更说明》";
  frame.setAttribute("sandbox","allow-scripts");
  frame.src="examples/export-api.html";
  body.append(frame);
  if(!get("detail").open)get("detail").showModal();
  artifactTimeout=setTimeout(()=>{
    if(body.contains(frame)){
      frame.remove();
      get("artifactStatus").textContent="无法打开示例文档。请确认 examples/export-api.html 仍在解压后的 overview 目录内，或回到 DSH 的「导出接口变更说明」查找产物。";
    }
  },3500);
}
window.addEventListener("message",event=>{
  const frame=get("artifactPreview");
  if(!frame || event.source!==frame.contentWindow || event.data?.artifactId!=="export-api-guide" || event.data.ready!==true)return;
  clearTimeout(artifactTimeout);
  get("artifactStatus").textContent="已打开 · examples/export-api.html";
});
get("detail").addEventListener("close",()=>{clearTimeout(artifactTimeout);liveDetail=null;get("detailBody").replaceChildren()});
get("handoff").onclick=e=>{const b=e.target.closest("[data-session]");if(b)viewSession(b.dataset.session)};
get("sessions").onclick=e=>{const b=e.target.closest("[data-session]");if(b)viewSession(b.dataset.session)};
get("feed").onclick=e=>{const b=e.target.closest("[data-notice]");if(b){const n=currentNotices().find(n=>noticeKey(n)===b.dataset.notice);if(!n)return;if(n[2]==="api")viewArtifact();else viewSession(n[2],n)}};
get("close").onclick=()=>get("detail").close();
for(const [id,value] of [["activeTab","active"],["hourTab","hour"]])get(id).onclick=()=>{
  scope=value;pickedScope=true;render();
};
document.querySelectorAll("[data-filter]").forEach(b=>b.onclick=()=>{
  filter=b.dataset.filter;render();
});
const reduce=matchMedia("(prefers-reduced-motion: reduce)");
function motion(){
  const svg=get("map");if(!playing||reduce.matches)svg.pauseAnimations();else svg.unpauseAnimations();
  const label=playing?"暂停演示":"继续演示";
  get("play").textContent=playing?"Ⅱ":"▷";get("play").title=label;get("play").setAttribute("aria-label",label);
}
get("play").onclick=()=>{playing=!playing;motion()};
reduce.addEventListener("change",()=>{motion();render()});
const trafficRows=new Map();
clients.forEach(client=>{
  const row=document.createElement("button");row.className="traffic-row";
  row.title="查看 "+client+" 的采集详情";
  row.innerHTML="<span>"+client+"</span><i aria-hidden='true'><b></b></i><strong></strong>";
  row.onclick=()=>selectGraph(client);
  get("trafficBars").append(row);
  trafficRows.set(client,{value:row.querySelector("strong"),bar:row.querySelector("b")});
});
const diagnosticViews=[...document.querySelectorAll(".views a")];
function showView(hash){
  const active=diagnosticViews.find(link=>link.hash===hash)||diagnosticViews[0];
  for(const link of diagnosticViews){
    get(link.hash.slice(1)).hidden=link!==active;
    if(link===active)link.setAttribute("aria-current","page");
    else link.removeAttribute("aria-current");
  }
  get("timeScope").hidden=active.hash==="#outbox";
  clearGraph();
  render();
}
diagnosticViews.forEach(link=>link.addEventListener("click",event=>{
  if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  event.preventDefault();
  if(location.hash!==link.hash)history.pushState(null,"",link.hash);
  showView(link.hash);
}));
window.addEventListener("hashchange",()=>{
  if(location.hash!=="#main")showView(location.hash);
});
showView(location.hash);
motion();
if(liveMode){
  const indicator=document.querySelector(".demo");
  indicator.setAttribute("role","status");
  get("play").hidden=true;
  get("activeLabel").textContent="当前会话";
  get("activeTab").textContent="当前会话";
  get("activeTab").title="显示进行中、等待输入及尚未收到结束记录的近一小时会话";
  const sources=get("sourceStatus");
  sources.hidden=false;
  function renderSources(){
    if(liveData.asOf===null){sources.textContent="";return}
    const status=liveData.sourceHealth??{DSH:liveData.health};
    sources.textContent=clients.map(name=>name+" · "+(status[name]??"未接入")).join("　");
  }

  const form=get("connectForm"),input=get("connectLink"),feedback=get("connectFeedback");
  let linkAccepted=false;
  function connectionMessage(title,message,allowLink){
    indicator.textContent=title;
    get("connectionTitle").textContent=title;
    get("connectionMessage").textContent=message;
    form.hidden=!allowLink;
  }
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    const submit=form.querySelector("button");
    if(submit.disabled)return;
    let link;
    try{link=new URL(input.value.trim())}catch{}
    if(!link||link.origin!==location.origin||link.username||link.password||link.search||link.hash||
        !/^\/connect\/[a-f0-9]{48}$/.test(link.pathname)){
      feedback.textContent="请粘贴这个运行台的完整连接链接，地址中应含有 /connect/。";
      return;
    }
    linkAccepted=false;
    submit.disabled=true;
    input.value="";
    feedback.textContent="正在验证连接链接…";
    try{
      const result=await fetch(link.pathname,{mode:"same-origin",credentials:"same-origin",cache:"no-store"});
      if(result.status===403){
        feedback.textContent="这条链接已失效。请使用本次启动运行台时给出的链接。";
      }else if(result.ok){
        linkAccepted=true;
        feedback.textContent="链接已确认，正在读取会话。";
      }else{
        feedback.textContent="运行台暂时无法验证链接。请稍后重试。";
      }
    }catch{
      feedback.textContent="暂时连不上本机运行台，请确认服务仍在运行。";
    }finally{
      submit.disabled=false;
    }
  });

  async function refresh(){
    try{
      const checkingCookie=linkAccepted;
      const response=await fetch("/api/overview",{cache:"no-store"});
      if(response.status===401){
        liveData={asOf:null,sessions:[],notices:[],traffic:[]};
        const panel=get("handoff");
        panel.replaceChildren();
        delete panel.dataset.mark;
        if(get("detail").open)get("detail").close();
        connectionMessage("此浏览器尚未连接","在此浏览器打开或粘贴 ShiftKat 本次启动时给出的完整连接链接，即可查看本机会话。",true);
        if(checkingCookie){
          feedback.textContent="链接有效，但浏览器未保存连接。请允许此站点使用 Cookie，再在地址栏打开完整链接。";
          linkAccepted=false;
        }
        renderSources();
        render();
        return;
      }
      if(!response.ok)throw new Error("Overview unavailable");
      const data=await response.json();
      // A running service from before this update still supplies its own time in HTTP Date.
      const asOf=data.asOf??Date.parse(response.headers.get("Date")??"")+999;
      if(!Number.isFinite(asOf)||![data.sessions,data.traffic].every(Array.isArray)||
          (!Array.isArray(data.notices)&&!Array.isArray(data.attentionLog))){
        throw new Error("Invalid overview");
      }
      liveData={...data,notices:Array.isArray(data.notices)?data.notices:[],asOf};
      linkAccepted=false;
      feedback.textContent="";
      input.value="";
      form.hidden=true;
      if(indicator.textContent!==liveData.health)indicator.textContent=liveData.health;
      t=Math.floor(liveData.asOf/1000);
      renderSources();
      render();
      if(liveDetail && get("detail").open){
        const notice=currentNotices().find(n=>noticeKey(n)===liveDetail.noticeId);
        viewSession(liveDetail.id,notice);
      }
    }catch{
      if(liveData.asOf===null){
        connectionMessage("暂时连不上本机运行台","正在重试。请确认 ShiftKat 服务仍在运行。",false);
      }else{
        indicator.textContent="正在重连 · 显示 "+fmt(Math.floor(liveData.asOf/1000))+" 的数据";
      }
    }finally{
      setTimeout(refresh,1000);
    }
  }
  indicator.textContent="正在连接本机运行台";
  void refresh();
}else{
  setInterval(()=>{if(playing&&!document.hidden&&!get("detail").open){t=t>=44?0:t+1;render()}},1000);
}
