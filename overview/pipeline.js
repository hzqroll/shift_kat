const Pipeline = (() => {
  const root=document.getElementById('pipeline'), esc=Sentinel.escape;
  const stages={ingest:'采集入库',judge:'事件判断',queue:'通知队列'};
  const destinations={work:'工作台',mac:'macOS',dingtalk:'钉钉',feishu:'飞书'};
  const receiptText={queued:'排队中',pending:'等待投递',sending:'投递中',accepted:'平台已接收',unknown:'接收待核对',rejected:'被平台拒绝',withdrawn:'已撤回',quiet:'仅本地记录'};
  let data,live,selected='',eventId='',node='judge',view='config',source='',lastHash='';
  function set(id,html) {
    const el=document.getElementById(id);
    if (el.dataset.html===html) return;
    const focused=el.contains(document.activeElement)?document.activeElement.dataset.pick:undefined;
    el.innerHTML=html; el.dataset.html=html;
    if(focused) [...el.querySelectorAll('[data-pick]')].find(b=>b.dataset.pick===focused)?.focus({preventScroll:true});
  }
  const key=s=>s.client+'/'+s.id;
  const options=rows=>rows.map(([value,label])=>'<option value="'+esc(value)+'">'+esc(label)+'</option>').join('');
  const status=(client)=>data.sourceHealth?.[client]||'未接入';
  function channel(id,incident) {
    if(id==='work') return incident ? '已记录' : '显示会话';
    if(id==='mac') return incident?.delivery ? receiptText[incident.delivery] || '待核对' :
      live ? ({granted:'已授权',denied:'已关闭',notDetermined:'待授权',unavailable:'不可用'}[data.notification?.permission]||'待核对') : '演示';
    const receipt=incident?.receipts?.find(r=>r.channel===id), cfg=data.pipeline?.channels.find(c=>c.id===id);
    if(receipt) return receiptText[receipt.state]||'待核对';
    if(!live) return '演示未投递';
    if(data.scope==='notice') return '限当前提醒';
    if(incident) return '无投递记录';
    return cfg?.enabled?'已启用':'未启用';
  }
  const niceTime=ms=>ms?new Date(ms).toLocaleTimeString('zh-CN',{hour12:false}):'未提供';
  function facts(rows) {
    return '<dl class="pipe-facts">'+rows.map(([k,v])=>'<div><dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd></div>').join('')+'</dl>';
  }
  function wires() {
    const xs=[[24,23],[68,63],[112,109],[156,149]];
    let mesh='';
    for(let j=0;j<4;j++) for(let i=0;i<5;i++){
      const y=xs[j][0]+(i-2)*1.4, mid=88+(j-1.5)*4+(i-2)*1.1, end=xs[j][1]+(i-2)*1.8;
      mesh+='<path data-input="'+j+'" d="M 162 '+y+' C 230 '+y+' 246 '+mid+' 310 '+mid+'"/><path data-output="'+j+'" d="M 700 '+mid+' C 774 '+mid+' 795 '+end+' 840 '+end+'"/>';
    }
    for(let i=0;i<24;i++) {
      const o=(i-11.5)*1.23, wave=Math.sin(i*.25)*10;
      mesh+='<path d="M310 '+(88+o)+' C386 '+(39-o+wave)+' 425 '+(135+o)+' 502 '+(88+o*.3)+' S620 '+(38-o)+' 700 '+(88+o)+'"/>';
    }
    return '<svg class="flow-wires" viewBox="0 0 1000 180" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="oil"><stop stop-color="#817055"/><stop offset=".36" stop-color="#efbc7e"/><stop offset=".62" stop-color="#b98250"/><stop offset="1" stop-color="#8b815d"/></linearGradient><pattern id="etch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(42)"><path d="M0 0v4" stroke="#c69d6a"/></pattern></defs><g fill="none" stroke="url(#oil)" stroke-width=".85">'+mesh+'</g><g fill="url(#etch)" stroke="#bb9568"><path d="m288 122 13-60 28-23-11 65z"/><path d="m680 122 13-60 28-23-11 65z"/></g><path id="traceWire" fill="none" stroke="#f8ce8e" stroke-width="1.8"/></svg>';
  }
  root.innerHTML='<div class="flow-heading"><h2>全局链路</h2><label>追踪会话<select id="traceAgent" aria-label="追踪会话"></select></label></div>'+
    '<div class="flow-labels" aria-hidden="true"><span>接入来源</span><span>事件处理</span><span>送达</span></div><div class="flow-chart">'+wires()+
    '<div id="flowSources" class="flow-sources"></div><div class="flow-stages">'+Object.entries(stages).map(([id,name])=>'<button data-node="'+id+'"><i></i><b>'+name+'</b></button>').join('')+
    '</div><div id="flowEnds" class="flow-ends"></div></div><section class="flow-inspect"><header><h3 id="stationName"></h3><div role="group" aria-label="节点详情">'+
    '<button data-view="config" aria-pressed="true">生效配置</button><button data-view="event" aria-pressed="false">本次事件</button></div></header><div id="flowDetail"></div></section>';
  root.onclick=e=>{
    const b=e.target.closest('button');
    if(!b) return;
    if(b.dataset.node) {node=b.dataset.node;source='';}
    if(b.dataset.source) {source=b.dataset.source;node='source';}
    if(b.dataset.end) {node=b.dataset.end;source='';}
    if(b.dataset.view) view=b.dataset.view;
    if(b.dataset.pick) {selected=b.dataset.pick;eventId='';node='judge';source='';view='event';}
    draw();
  };
  root.onchange=e=>{
    if(e.target.id==='traceAgent'){selected=e.target.value;eventId='';}
    if(e.target.id==='traceEvent')eventId=e.target.value;
    draw();
  };
  function draw() {
    if(!data) return;
    const sessions=data.sessions||[], active=data.actionItems||[], logs=data.attentionLog||[];
    const first=active[0];
    if(!sessions.some(s=>key(s)===selected)) selected=first?first.client+'/'+first.sessionId:sessions.length?key(sessions[0]):'';
    const s=sessions.find(v=>key(v)===selected);
    const incidents=logs.filter(i=>i.client===s?.client && i.sessionId===s?.id);
    for(const item of active.filter(i=>i.client===s?.client && i.sessionId===s?.id)) if(!incidents.some(i=>i.id===item.id)) incidents.push(item);
    const incident=incidents.find(i=>i.id===eventId) || incidents.find(i=>active.some(v=>v.id===i.id)) || incidents[0];
    set('traceAgent',options(sessions.length?sessions.map(v=>[key(v),v.title+' · '+v.client]):[['','尚无会话']]));
    document.getElementById('traceAgent').value=selected;
    const allowed=data.scope==='notice'?Sentinel.clients.filter(c=>c===s?.client):Sentinel.clients;
    set('flowSources',allowed.map(c=>'<button data-source="'+c+'" aria-pressed="'+(source===c)+'" class="'+(s?.client===c?'tracked':'')+'">'+Sentinel.clientMark(c)+'<b>'+c+'</b><small>'+sessions.filter(v=>v.client===c).length+'</small></button>').join(''));
    set('flowEnds',Object.entries(destinations).map(([id,name])=>'<button data-end="'+id+'" aria-pressed="'+(node===id)+'"><b>'+name+'</b><small>'+esc(channel(id,incident))+'</small></button>').join(''));
    root.querySelectorAll('[data-node]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.node===node)));
    root.querySelectorAll('[data-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.view===view)));
    const y=24+44*Math.max(0,allowed.indexOf(s?.client));
    document.getElementById('traceWire').setAttribute('d',s?'M162 '+y+' C230 '+y+' 246 88 310 88 C386 41 425 135 502 88 S620 40 700 88':'');
    document.getElementById('stationName').textContent=stages[node]||destinations[node]||source;
    let heading='',copy='',rows=[],extra='';
    if(view==='config') {
      if(node==='source'||node==='ingest') {
        heading=node==='source'?source+' 会话':'从本机记录读取';copy='读取已配置的客户端记录，按会话和轮次归档。';
        rows=(node==='source'?[source]:allowed).map(c=>{
          const cfg=data.pipeline?.sources?.find(v=>v.client===c);
          return [c,status(c)+(cfg?.path?' · '+cfg.intervalMs/1000+' 秒轮询 · '+cfg.path:'')];
        });
        if(!source && data.pipeline?.database) rows.push(['本机事件库',data.pipeline.database+' · SQLite']);
        if(source) extra='<div class="source-sessions">'+sessions.filter(v=>v.client===source).map(v=>'<button data-pick="'+esc(key(v))+'">'+Sentinel.agentMark(v)+esc(v.title)+' ↗</button>').join('')+'</div>';
      } else if(node==='judge') {
        heading='哪些事需要你介入';copy='同一会话可以继续运行，同时出现容量预警。';
        rows=[['决策 / 停工 / 验收','按原生问题、失败终态和明确的文件交付识别'],['上下文预警','85% 提醒 · 95% 升级 · 低于 75% 后重新布防'],['解释来源',data.modelEnabled?'已启用 AI 解释，有可核对的证据时补充后果':live?'本机原生证据':'演示样例']];
      } else if(node==='queue') {
        heading='按渠道分别投递';copy='工作台记录事件，各通知渠道分别保存回执。';
        rows=[['调度间隔',(data.pipeline?.queueIntervalMs||1000)/1000+' 秒'],...Object.entries(destinations).map(([id,name])=>[name,channel(id,null)])];
        if(data.scope!=='notice') extra='<a class="trace-link" href="channels.html'+(live?'?live=1':'')+'">查看机器人订阅 →</a>';
      } else {
        const cfg=data.pipeline?.channels?.find(c=>c.id===node);
        heading=destinations[node];copy=node==='mac'?'系统授权后，本机服务在网页关闭时也能发出提醒。':node==='work'?'待办保留在工作台，可以回到原会话核对。':'按此机器人的订阅类型发送到目标群。';
        rows=[['渠道状态',channel(node,null)],...(cfg?[['本机群备注',cfg.name||'未填写'],['订阅',cfg.kinds.map(k=>Sentinel.kinds[k]).join('、')||'无']]:[])];
        if(['dingtalk','feishu'].includes(node)&&data.scope!=='notice') extra='<a class="trace-link" href="channels.html'+(live?'?live=1':'')+'#'+node+'">配置'+destinations[node]+'机器人 →</a>';
      }
    } else {
      heading=incident?.title||s?.title||'尚无可追踪的事件';copy=incident?.context||s?.step||'等待客户端产生会话记录。';
      if(s) {
        if(node==='ingest'||node==='source') rows=[['来源',s.client],['会话',s.title],['最后活动',niceTime(s.lastAt)]];
        else if(node==='judge') rows=[['当前进展',s.activity||s.step],['事件类型',Sentinel.kinds[incident?.kind]||'普通进展'],['事件时间',niceTime(incident?.at)],['来源会话',s.title]];
        else rows=Object.entries(destinations).filter(([id])=>node==='queue'||node===id).map(([id,name])=>[name,channel(id,incident)]);
        if(incidents.length>1) extra='<label class="trace-event-label">选择本会话事件<select id="traceEvent">'+options(incidents.map(i=>[i.id,i.title]))+'</select></label>';
      }
    }
    set('flowDetail','<div><h4>'+esc(heading)+'</h4><p>'+esc(copy)+'</p>'+extra+'</div>'+facts(rows));
    if(document.getElementById('traceEvent')) document.getElementById('traceEvent').value=incident.id;
  }
  return {update(snapshot,isLive){
    data=snapshot;live=isLive;
    if(location.hash!==lastHash){
      lastHash=location.hash;
      if(lastHash.startsWith('#trace=')){const params=new URLSearchParams(lastHash.slice(1));selected=params.get('trace');eventId=params.get('event')||'';view='event';node='judge';}
    }
    draw();
  }};
})();
