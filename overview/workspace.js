(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const live = new URLSearchParams(location.search).get('live') === '1';
  const kindNames = Sentinel.kinds;
  const icon = name => '<svg class="icon" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
  const clients = ['Codex', 'Claude Code', 'DSH', 'ZCode'];
  const coverage = { Codex: '可看进度和可配对的结构化提问。工具权限请回原端核对。',
    'Claude Code': '可看进度和 AskUserQuestion。工具权限请回原端核对。', DSH: '可配对原生工具审批及答复。', ZCode: '可看工具与轮次进度。是否在等你需回原端核对。' };
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const key = s => s.client + '/' + s.id;
  const shortProject = p => p?.split('/').map(v => v.trim()).filter(Boolean).at(-1) || '未归组';
  const mark = Sentinel.clientMark;
  const clock = ms => new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  const when = ms => new Date(ms).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  let snapshot = live ? null : demoWorkspace(0), tab = 'current', project = '', selected = null, playing = true, replay = 0, disconnected = false;
  let focusedItem = null, previousItems = null, openedHash = '', systemBusy = false, toastItem = null;
  let inboxExpanded = false, pairingFull = false, promptedHere = false;
  const expandedGroups = new Set();
  let query = '', demoSize = 20;
  const acknowledgedDemo = new Set();
  let groups = {};
  try {
    groups = JSON.parse(localStorage.getItem('shiftkat-projects-' + (live ? 'local' : 'demo')) || '{}') || {};
  }
  catch { }
  const projectOf = s => groups[key(s)] || s.workspace || '未归组';
  const openQs = s => (s.questions || []).filter(q => q.answeredAt == null);
  const facts = s => s.facts || [];
  const deliverables = s => WorkResults.deliverables(s, !live);
  const resultLabel = s => WorkResults.listText(s, !live, currentRows()) || s.artifacts?.at(-1)?.label || progress(s);
  const report = s => s.analysis?.status === 'ready' ? s.analysis.report : null;
  const actionItems = () => disconnected ? [] : (snapshot?.actionItems || []).filter(i => live || !acknowledgedDemo.has(i.id));
  const ownItems = s => actionItems().filter(i => i.client === s.client && i.sessionId === s.id);
  const sessionFor = item => currentRows().find(s => s.client === item.client && s.id === item.sessionId);
  function handled(s) {
    const records=live?snapshot?.attentionLog:snapshot?.actionItems;
    return records?.find(i=>i.client===s.client && i.sessionId===s.id && (live?i.active && i.acknowledged:acknowledgedDemo.has(i.id)));
  }
  function attention(s) {
    const item = ownItems(s)[0];
    if (item) return {rank:item.severity==='critical' ? -1 : {decision:0,stopped:1,context:2,review:3}[item.kind], cls:{decision:'ask',stopped:'stopped',review:'review',context:'pressure'}[item.kind], label:kindNames[item.kind]};
    if (!s.online || disconnected) return {rank:4,cls:'unknown',label:'待核对'};
    const seen=handled(s);
    if (seen?.kind==='review') return {rank:5,cls:'done',label:'已验收'};
    if (seen?.kind==='stopped') return {rank:3,cls:'unknown',label:'停工已查看'};
    if (s.state === 'error') return {rank:3,cls:'unknown',label:'本轮出错'};
    if (s.state === 'unknown') return {rank:4,cls:'unknown',label:'状态待确认'};
    if (s.state === 'done') return {rank:5,cls:'done',label:'已结束'};
    if (s.review || s.reviewHint || report(s)?.attention==='review') return {rank:3,cls:'unknown',label:'建议查看'};
    return {rank:3,cls:'',label:'运行中'};
  }
  function progress(s) {
    const item = ownItems(s)[0];
    if (item?.kind === 'decision') return item.title;
    if (item?.kind === 'stopped') return item.title;
    if (item?.kind === 'context') return item.title+' · '+(s.activity||s.step||'');
    if (handled(s)?.kind==='review') return '本轮交付已在工作台标记验收。';
    if (!s.online || disconnected)
      return s.activity || s.step;
    if (report(s)?.progress)
      return report(s).progress;
    if (s.reviewHint)
      return '收尾时提到 · ' + s.reviewHint;
    const action = s.activity || s.step || '尚无可核对的动作';
    if (/^(?:工具已返回结果|工具执行成功|Codex 请求运行 (?:exec|wait)|这一轮已结束)$/.test(action)) {
      const known = facts(s).findLast(f => f.turn === s.turn && f.kind !== 'goal' &&
        !/^(?:工具已返回结果|工具执行成功|Codex 请求运行 (?:exec|wait))$/.test(f.text));
      if (known)
        return (s.state === 'done' ? '本轮结束 · ' : '最近确认 · ') + known.text;
    }
    return action;
  }
  const badge = s => { const a = attention(s); return '<span class="pill ' + a.cls + '">' + esc(a.label) + '</span>'; };
  const compare = (a, b) => {
    const priority = attention(a).rank - attention(b).rank;
    if (priority)
      return priority;
    if (attention(a).rank === 0) {
      const oldest = s => Math.min(...openQs(s).map(q => q.at));
      return oldest(a) - oldest(b) || key(a).localeCompare(key(b));
    }
    return String(a.title).localeCompare(String(b.title), 'zh-CN') || key(a).localeCompare(key(b));
  };
  const currentRows = () => snapshot?.sessions || [];
  const inProject = s => !project || projectOf(s) === project;
  function selectedRows() {
    return currentRows().filter(inProject).filter(s => (tab === 'results' ? deliverables(s).length || s.artifact || s.artifacts?.length :
      tab === 'ended' ? ['done','error'].includes(s.state) && s.withinLastHour : s.inCurrentView || ownItems(s).length) || false)
      .sort(compare);
  }
  function setHTML(node, html) {
    if (node._html === html)
      return;
    const active = node.contains(document.activeElement) ? document.activeElement : null;
    const focused = active && (active.dataset.row || active.dataset.item || active.dataset.group || active.id);
    node.innerHTML = html;
    node._html = html;
    if (focused)
      Array.from(node.querySelectorAll('button, a, input, summary')).find(b => (b.dataset.row || b.dataset.item || b.dataset.group || b.id) === focused)?.focus({preventScroll:true});
  }
  function age(at) {
    const delta = Math.max(0, (snapshot.asOf - at) / 1000);
    if (delta < 60)
      return '刚刚';
    if (delta < 3600)
      return Math.floor(delta / 60) + ' 分钟前';
    return when(at);
  }
  function knownSource(c) { const s = snapshot?.sourceHealth?.[c]; return s && !/不可读|未接入|无法|暂未/.test(s); }
  function sourceHtml() {
    return clients.map(c => '<div class="source-card"><strong>' + mark(c) + esc(c) + '</strong><p>' + esc(snapshot?.sourceHealth?.[c] || '未接入') +
      (snapshot?.checkedAt?.[c] ? ' · 最近成功 ' + clock(snapshot.checkedAt[c]) : '') + '</p><p>' + esc(coverage[c]) + '</p></div>').join('') +
      '<div class="source-card"><strong>AI 判断</strong><p>' + (!live ? '演示使用预设场景。' : snapshot?.modelEnabled ? '已启用。会话详情中可核对发送的证据和模型引用。' :
      '使用原生证据。启动服务时设置 SHIFTKAT_AI_URL 和 SHIFTKAT_AI_MODEL 可启用模型解释。') + '</p></div>';
  }
  function caseMeta(item, lead) {
    return '<div class="case-meta">' + (lead ? '<span class="case-kind">' + icon(item.kind) + kindNames[item.kind] + '</span><span aria-hidden="true">/</span>' : '') +
      '<span class="agent-name">' + mark(item.client) + esc(item.client) + '</span><span>·</span><span>' + esc(item.sessionTitle) + '</span></div>';
  }
  function hideToast() {
    const toast=$('alertToast');
    if (typeof toast.hidePopover==='function' && toast.matches(':popover-open')) toast.hidePopover();
    toast.hidden=true; toastItem=null;
  }
  function showToast(item) {
    if (!item || document.hidden || document.querySelector('dialog[open]')) return;
    const toast=$('alertToast');
    toastItem=item.id;
    setHTML($('toastText'),'<div class="'+item.kind+'">'+caseMeta(item,true)+'</div><h3>'+esc(item.title)+'</h3><p>'+esc(item.context)+'</p>');
    $('toastOpen').textContent=(item.kind==='review'?'验收成果':item.actionLabel)+' →';
    toast.hidden=false;
    if (typeof toast.showPopover==='function' && !toast.matches(':popover-open')) toast.showPopover();
  }
  $('alertToast').querySelector('.toast-close').onclick=hideToast;
  $('toastOpen').onclick=()=>{const id=toastItem;hideToast();if (id) openItem(id);};
  function renderInbox(items) {
    $('attentionCount').hidden = false;
    $('attentionCount').textContent = items.length;
    if (!items.length) {
      const offline = disconnected || currentRows().some(s=>inProject(s) && !s.online && openQs(s).length);
      const noSource = live && !Object.values(snapshot?.sourceHealth || {}).some(v=>v==='已连接' || /^已读取/.test(v));
      const title = offline ? '有来源已断开，待办需要重新核对' : noSource && !currentRows().length ? '等待客户端工作记录' : '眼下没有需要你处理的事';
      const note = offline ? '恢复连接后会核对原会话的最新状态。' : noSource && !currentRows().length ? '在页底的采集来源中查看连接情况。' : '';
      setHTML($('inbox'), '<div class="quiet">' + icon(offline?'bell':'check') + '<div><h3>' + title + '</h3>' + (note?'<p>'+note+'</p>':'')+'</div></div>');
      return;
    }
    const cards = (inboxExpanded ? items : items.slice(0,1)).map((i,n) => {
      const lead=n===0;
      const doc = i.artifactUrl && i.kind==='review';
      const label = doc ? '验收成果' : i.actionLabel;
      return '<article class="case '+i.kind+(lead?' lead':' compact')+'">'+
        (lead?'':'<span class="case-kind">'+icon(i.kind)+kindNames[i.kind]+'</span>')+
        '<div class="case-main">'+caseMeta(i,lead)+'<h3>'+esc(i.title)+'</h3>'+
        (lead && i.context?'<p>'+esc(i.context)+'</p>':'')+'</div>'+
        '<button class="case-action action-link'+(lead?' primary':'')+'" data-item="'+esc(i.id)+'">'+esc(label)+' '+icon('arrow')+'</button></article>';
    }).join('');
    const expand=items.length>1?'<button class="more-cases" data-expand aria-expanded="'+inboxExpanded+'">'+
      (inboxExpanded?'收起其余待办':'查看其余 '+(items.length-1)+' 项待办')+'</button>':'';
    setHTML($('inbox'),cards+expand);
  }
  function renderSettings() {
    const status = snapshot?.notification || {};
    const perm = status.permission || 'unavailable';
    const limited = snapshot?.scope === 'notice';
    const states = {granted:'系统提醒已开启',notDetermined:'开启系统提醒',denied:'系统提醒被关闭',unavailable:'检查系统提醒'};
    $('notifyLabel').textContent=live && snapshot ? states[perm] : '系统提醒';
    if (live && perm==='notDetermined' && systemBusy) $('notifyLabel').textContent='等待系统授权';
    $('notifications').classList.toggle('attention',live && snapshot && perm!=='granted');
    const needs = live && snapshot && !limited && (perm!=='granted' || status.error);
    $('permissionNote').hidden=!needs && !limited;
    if (limited) setHTML($('permissionNote'),'从系统提醒打开，仅显示这条会话。<button data-connect>连接完整工作台 →</button>');
    else if (needs) {
      const notes = {notDetermined:'允许 ShiftKat 发出系统提醒，切到其他窗口或关闭网页也能收到待办。',denied:'macOS 已关闭 ShiftKat 提醒。',unavailable: status.detail};
      setHTML($('permissionNote'),'<span>'+esc(status.error || notes[perm])+'</span><button data-settings>'+esc(perm==='notDetermined'?'开启系统提醒':'查看设置')+' →</button>');
    }
    $('systemState').textContent=!live?'演示模式 · 可预览提醒卡':status.detail || '连接本机服务后可设置 macOS 提醒。';
    $('settingsHelp').textContent=!live?'演示事件仅在此页播放。打开本机服务的连接链接，可收取真实会话的系统通知。':
      limited?'使用终端打印的连接链接打开完整工作台，可管理系统提醒。':
      perm==='denied'?'在「系统设置 → 通知 → ShiftKat」中允许通知并选择横幅或提醒。':'本机服务运行期间，关掉网页也会继续采集。横幅和声音遵循 macOS 通知设置。';
    const action=$('systemAction');
    action.hidden = !live ? !actionItems().length : !snapshot || limited;
    action.disabled=systemBusy;
    action.textContent=!live?'预览一条提醒':perm==='granted'?'发送测试提醒':perm==='notDetermined'?'允许 macOS 通知':'重新检查权限';
  }
  function render() {
    $('board').hidden = !snapshot;
    $('share').disabled = !snapshot || !currentRows().some(s => s.inCurrentView || s.withinLastHour);
    if ($('sources').open) setHTML($('sourcesBody'),sourceHtml());
    renderSettings();
    if (!snapshot) { $('attentionCount').textContent='—'; $('headlineText').textContent='等待连接'; $('caseSummary').textContent=''; $('headcount').textContent=''; $('runCount').textContent=''; setHTML($('teamMeter'),''); return; }
    const all = currentRows();
    const projects = [...new Set(all.map(projectOf))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
    if (project && !projects.includes(project)) projects.push(project);
    setHTML($('project'),'<option value="">全部项目</option>'+projects.map(p=>'<option value="'+esc(p)+'">'+esc(projects.filter(q=>shortProject(p)===shortProject(q)).length>1?p:shortProject(p))+'</option>').join(''));
    $('project').value=project;
    const actions=actionItems();
    const active=all.filter(s=>(s.inCurrentView || ownItems(s).length) && inProject(s));
    const here=actions.filter(i=>{const s=sessionFor(i); return s && inProject(s);});
    renderInbox(here);
    $('headlineText').textContent=here.length?'件事等你处理':'件待办';
    $('caseSummary').textContent=Object.entries(kindNames).map(([kind,label])=>[here.filter(i=>i.kind===kind).length,label]).filter(([n])=>n).map(([n,label])=>n+' '+label).join('  ·  ');
    $('headcount').textContent=active.length+' 个 agent';
    const running=active.filter(s=>s.online && !ownItems(s).length && ['running','editing','thinking'].includes(s.state));
    $('runCount').textContent=running.length+' 正常运行 · '+new Set(here.map(i=>i.client+'/'+i.sessionId)).size+' 需关注';
    setHTML($('teamMeter'),active.slice(0,56).map(s=>'<i class="'+attention(s).cls+'"></i>').join(''));
    for (const link of document.querySelectorAll('.channels-link')) link.hidden=snapshot.scope==='notice';
    if (toastItem && !actions.some(i=>i.id===toastItem)) hideToast();
    if (previousItems && !disconnected && !document.querySelector('dialog[open]')) {
      const fresh=here.filter(i=>!previousItems.has(i.id));
      if (fresh.length) {
        const msg=fresh[0].client+'，'+fresh[0].title+(fresh.length>1?'。另有 '+(fresh.length-1)+' 项待处理。':'');
        if (typeof document.ariaNotify==='function') document.ariaNotify(msg,{priority:'high'});
        else $('announce').textContent=msg;
        if ($('inbox').getBoundingClientRect().bottom<=0) showToast(fresh[0]);
        if (document.hidden && live) document.title='('+actions.length+') 待你处理 · ShiftKat';
      }
    }
    if (!disconnected) previousItems=new Set(actions.map(i=>i.id));
    const other=actions.length-here.length;
    $('otherProjects').hidden=!other;
    $('otherProjects').textContent='其他项目还有 '+other+' 项待处理 →';
    $('day').textContent=new Date(snapshot.asOf).toLocaleDateString('zh-CN',{year:'numeric',month:'long',day:'numeric',weekday:'long'});
    $('currentCount').textContent=active.length;
    document.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.tab===tab)));
    const rows=selectedRows(), matches=rows.filter(s=>Sentinel.search(s,query));
    const row = s => {
      const own=ownItems(s), v=Sentinel.vitals(s,own,snapshot.asOf,disconnected), context=own.find(i=>i.kind==='context');
      return '<tr class="workrow'+(own.length?' urgent-row':'')+'" data-open-row="'+esc(key(s))+'"><th scope="row"><button class="task" data-row="'+esc(key(s))+'">'+Sentinel.agentMark(s)+
        '<span><strong>'+esc(s.title)+'</strong><small>'+mark(s.client)+esc(s.client+' · '+shortProject(projectOf(s)))+'</small></span></button></th><td class="step"><span>'+esc(tab==='results'?resultLabel(s):progress(s))+
        '</span></td><td class="state">'+badge(s)+(context && own[0]?.id!==context.id?'<small>上下文将满</small>':context && s.state==='running'?'<small>运行中</small>':'')+
        '</td><td class="time-cell total" title="'+(v.frozen?'截至最近确认':'从会话创建起')+'"><span>'+esc(v.total)+'</span></td><td class="time-cell wait"><span>'+esc(v.wait)+'</span><small>'+esc(v.who)+'</small></td></tr>';
    };
    let table='';
    if (tab==='current' && rows.length>10 && !query.trim()) {
      table=matches.filter(s=>ownItems(s).length).map(row).join('');
      for (const client of clients) {
        const group=matches.filter(s=>s.client===client && !ownItems(s).length);
        if (!group.length) continue;
        const open=expandedGroups.has(client);
        const latest=[...group].sort((a,b)=>Number(b.state==='running')-Number(a.state==='running') || b.lastAt-a.lastAt)[0];
        const working=group.filter(s=>s.online&&['running','editing','thinking'].includes(s.state)).length;
        table+='<tr class="client-group"><th colspan="5"><button data-group="'+esc(client)+'" aria-expanded="'+open+'"><span class="disclosure">'+(open?'▾':'▸')+'</span>'+mark(client)+'<b>'+esc(client)+'</b><span>'+group.length+' 个 agent · '+working+' 运行中</span><em>'+esc(latest.title+' · '+progress(latest))+'</em></button></th></tr>';
        if(open) table+=group.map(row).join('');
      }
    } else table=matches.map(row).join('');
    setHTML($('rows'),table || '<tr><td colspan="5" class="empty">'+(query.trim()?'没有匹配的会话。':tab==='current'?'当前没有进行中的会话。':tab==='ended'?'近一小时没有已结束的会话。':'还没有可核对的成果。')+'</td></tr>');
    const events = [];
    for (const s of all.filter(inProject)) {
      for (const q of s.questions || []) {
        events.push({ s, at: q.at, type: '等你决定', text: q.text });
        if (q.answeredAt != null)
          events.push({ s, at: q.answeredAt, type: q.resolution === 'dismissed' ? '已拒绝' : '已答复', text: q.text });
      }
      for (const f of facts(s))
        if (f.kind !== 'goal')
          events.push({ s, at: f.at, type: f.kind === 'result' ? '执行结果' : '工作进展', text: f.text });
    }
    const recent = events.filter(e => e.at <= snapshot.asOf && snapshot.asOf - e.at < 3600000).sort((a, b) => b.at - a.at).slice(0, 5);
    $('historyScope').textContent = '近 1 小时';
    setHTML($('history'), recent.map(e => '<button class="event" data-row="' + esc(key(e.s)) + '"><time>' + clock(e.at) + '</time><b>' + esc(e.type) + '</b><span>' + esc(e.s.title + ' · ' + e.text) + '</span></button>').join('') || '<div class="empty">近期没有新的工作记录。</div>');
    if ($('detail').open && (selected || focusedItem))
      renderDetail();
  }
  function renderDetail() {
    const s = currentRows().find(s => key(s) === selected), body = $('detailBody');
    const item = focusedItem && actionItems().find(i=>i.id===focusedItem);
    if (focusedItem && !item) {
      const unknown=disconnected || s?.online===false;
      setHTML(body,'<h2 id="detailTitle">'+(unknown?'来源暂时不可读':'这项提醒已结束或已更新')+'</h2><p>'+(unknown?'恢复连接后会重新核对。':'可以关闭详情，查看当前仍需处理的事。')+'</p>'); return;
    }
    if (!s) { setHTML(body,'<h2 id="detailTitle">这条会话已离开采集范围</h2>');return; }
    if (body.contains(document.activeElement) && document.activeElement.matches('input')) return;
    const draftSelection = document.activeElement?.id==='handoffDraft' ?
      [document.activeElement.selectionStart,document.activeElement.selectionEnd] : undefined;
    const qs=openQs(s), allFacts=facts(s), goal=allFacts.findLast(f=>f.kind==='goal' && f.turn===s.turn);
    const currentReport=report(s);
    const rawQuestion=item?.questionId && qs.find(q=>q.id===item.questionId);
    const relevant=qs.filter(q=>q.id!==item?.questionId).map(q=>'<div class="question-box"><strong>'+esc(q.text)+'</strong>'+
      (q.options?.length?'<p>'+q.options.map(esc).join(' / ')+'</p>':'')+
      (q.reason?'<p>'+esc(q.reason)+'</p>':'')+'<small>'+when(q.at)+(s.online&&!disconnected?' · 等待答复':' · 待重新核对')+'</small></div>').join('');
    const focused = !item?'':'<section class="focused-case '+item.kind+'"><span class="case-kind">'+icon(item.kind)+kindNames[item.kind]+'</span><h3>'+esc(item.title)+'</h3><p>'+esc(item.context)+'</p>'+
      (rawQuestion && rawQuestion.text!==item.title?'<details data-part="sourceQuestion"><summary>原问题</summary><p>'+esc(rawQuestion.text)+'</p></details>':'')+
      (item.optionDescriptions?'<ul class="fact-list">'+item.options.map(o=>'<li><strong>'+esc(o)+'</strong> '+esc(item.optionDescriptions[o]||'')+'</li>').join('')+'</ul>':
        item.options?.length?'<p>'+item.options.map(esc).join(' / ')+'</p>':'')+
      (item.briefRef?'<details data-part="brief"><summary>AI 如何解释这条问题</summary><p>'+esc(item.nativeContext)+'</p></details>':'')+'<div class="case-buttons">'+
      (item.artifactUrl?'<a class="small-btn" href="'+esc(item.artifactUrl)+'" target="_blank" rel="noopener">打开交付文件 ↗</a>':'')+
      (item.kind==='context'?'':item.kind==='decision'?'<a href="#sessionLocator" id="locate">定位到 '+esc(s.client)+' 会话 ↓</a>':'<button class="small-btn" id="ackItem">'+(item.kind==='review'?'标为已验收':'我已看过这次停工')+'</button>')+'</div><p id="ackFeedback" role="status"></p></section>';
    const answered = (s.questions || []).filter(q => q.answeredAt != null).map(q => '<li><small>' + when(q.answeredAt) + ' · ' + (q.resolution === 'dismissed' ? '已在原端拒绝' : '已答复') + '</small>' + esc(q.text) + '</li>').join('');
    const evidence = [...allFacts].reverse().map(f => '<li><small>' + when(f.at) + ' · ' + ({ goal: '任务目标', action: '工具动作', result: '当次结果', note: '会话记录' }[f.kind] || '记录') + '</small>' + esc(f.text) + '</li>').join('');
    const ai = s.analysis || {};
    const packet = ai.packet || [];
    const aiStatus = { off: '未配置模型 · 当前使用原生证据', insufficient: '当前缺少可分析的本轮证据', pending: '正在分析本轮证据', queued: '等待分析', unavailable: '模型暂不可用 · 已保留原生证据', demo: '演示判断', ready: '模型已解释本轮证据' }[ai.status] || '按原生证据展示';
    const usage = (Number.isSafeInteger(s.turnTokens) ? s.turnTokens.toLocaleString('zh-CN') : s.displayTokens) || '尚无记录';
    const limits = (s.accountLimits?.windows || []).map(w => '<li>' + esc(w.minutes + ' 分钟窗口 · ' + (w.resetsAt <= snapshot.asOf ?
      '窗口已结束，等新快照' : '剩余 ' + Number((100 - w.usedPercent).toFixed(2)) + '% · ' + when(w.resetsAt) + ' 重置')) + '</li>').join('');
    const prior = (s.previousTurns || []).map(t => '<li>' + esc(when(t.startedAt) + ' · ' + t.tokens + ' tokens') + '</li>').join('');
    const kept = [...body.querySelectorAll('details[open]')].map(d => d.dataset.part);
    const hint = s.client === 'Codex' ? 'Codex' : s.client;
    const parent = s.relation === 'spawn' && currentRows().find(p => p.client === s.client && p.id === s.parentId);
    const resume = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s.id) &&
      ({ Codex: 'codex resume ', 'Claude Code': 'claude --resume ' }[s.client]);
    const artifact = s.artifact ? '<p><a href="' + esc(s.artifact) + '" target="_blank" rel="noopener">打开示例文档 ↗</a></p>' :
      (s.artifacts || []).map(f => '<p><a href="' + esc(f.url) + '" target="_blank" rel="noopener">查看当前文件 · ' + esc(f.label) + ' ↗</a></p>').join('');
    const own=ownItems(s), v=Sentinel.vitals(s,own,snapshot.asOf,disconnected), win=s.contextWindow;
    const currentWindow=win?.verified && Number.isSafeInteger(win.capacity) && win.capacity>0 && win.observedAt >= (s.turnStartedAt||0);
    const hasAlert=own.some(i=>i.kind==='context');
    const metrics='<dl class="session-metrics">'+[['会话总耗时',v.total],['本轮耗时',v.turn],['已等待',v.wait+(v.who?' · '+v.who:'')]].map(([label,value])=>'<div><dt>'+label+'</dt><dd>'+esc(value)+'</dd></div>').join('')+'</dl>';
    const read=currentWindow?Math.floor(100*win.used/win.capacity):null;
    const contextBlock='<section class="window-read"><h3>会话上下文'+(read!==null?'<b>'+read+'%</b>':'')+'</h3>'+
      (read===null?'<p>来源尚未提供同次采样的占用量与容量。</p>':'<meter min="0" max="100" value="'+Math.min(100,read)+'" aria-label="上下文占用"></meter><p>'+win.used.toLocaleString()+' / '+win.capacity.toLocaleString()+' tokens · 剩余 '+Math.max(0,win.capacity-win.used).toLocaleString()+' · '+esc(when(win.observedAt))+' 采样</p>')+
      (hasAlert?'<ol class="recovery"><li>复制下面的交接摘要，保留本轮目标和已有结果。</li><li>到 '+esc(s.client)+' 原会话压缩上下文。</li><li>如果余量仍不足，把摘要贴入新会话继续。</li></ol><label class="handoff-label" for="handoffDraft">交接摘要</label><textarea id="handoffDraft" rows="5" readonly>'+esc(Sentinel.handoff(s))+'</textarea><button class="primary-btn" id="copyHandoff">复制交接摘要</button><span id="copyFeedback" role="status"></span>':'')+'</section>';
    const trace='<a class="trace-link" href="diagnostics.html'+(live?'?live=1':'')+'#trace='+encodeURIComponent(key(s))+(item?'&amp;event='+encodeURIComponent(item.id):'')+'">查看这条链路 →</a>';
    setHTML(body, '<span class="meta">' + esc(s.client + ' · ' + shortProject(projectOf(s))) + '</span><h2 id="detailTitle">' + esc(s.title) + '</h2>' + (focused || badge(s)) + metrics + (hasAlert?contextBlock:'') + trace +
      (relevant ? '<h3>待答问题</h3>' + relevant : '') + '<h3>当前进展</h3><p>' + esc(progress(s)) + '</p>' +
      (currentReport || s.review || s.reviewHint ? '<p>' + esc(currentReport?.reason || s.review || '本轮结束时留下了需要核对的问题，是否在等你请回原端确认。') + '</p>' : '') +
      (goal ? '<h3>本轮目标</h3><p>' + esc(goal.text) + '</p>' : '') +
      '<h3 id="sessionLocator" tabindex="-1">回到原会话</h3><p>在 ' + esc(hint) + ' 中查找「' + esc(s.title) + '」。</p><code>' + esc(s.id) + '</code> <button class="small-btn" id="copySession">复制会话 ID</button>' + artifact +
      (resume ? '<p>终端定位命令<br><code>' + esc(resume + s.id) + '</code></p>' : '') +
      (parent ? '<p>该子任务由「' + esc(parent.title) + '」派发。</p>' : '') +
      '<h3>工作依据</h3><ul class="fact-list">' + (evidence || '<li>尚无更多可归属的工作记录。</li>') + '</ul>' +
      (answered ? '<h3>已处理的问题</h3><ul class="fact-list">' + answered + '</ul>' : '') +
      '<details data-part="analysis"><summary>AI 判断依据</summary><p>' + esc(aiStatus) + '</p>' +
      (currentReport ? '<p>本次引用 ' + esc(currentReport.refs.join('、')) + '</p>' : '') + (packet.length ? '<pre>' + esc(packet.map(p => p.ref + ' · ' + p.text).join('\n')) + '</pre>' : '') + '</details>' +
      '<details data-part="usage"><summary>用量与工作区</summary>'+(hasAlert?'':contextBlock)+'<p>本轮 tokens · ' + esc(usage) + '</p>' +
      (Number.isSafeInteger(s.lastCallTokens) ? '<p>最近一次模型调用 · ' + esc(s.lastCallTokens.toLocaleString('zh-CN')) + ' tokens</p>' : '') +
      (prior || limits ? '<ul>' + prior + limits + '</ul>' : '') + (limits ? '<p>账号共享 · 采样于 ' + esc(when(s.accountLimits.observedAt)) + '</p>' : '') +
      '<p>' + esc(s.workspace || '工作目录未知') + '</p><label>本机项目分组 <input class="group-input" maxlength="180" id="groupValue" placeholder="沿用原工作区" value="' + esc(groups[key(s)] || '') + '"></label><button class="small-btn" id="groupSave">保存分组</button></details>');
    if(draftSelection && $('handoffDraft')) $('handoffDraft').setSelectionRange(...draftSelection);
    for (const d of body.querySelectorAll('details'))
      if (kept.includes(d.dataset.part))
        d.open = true;
  }
  function openDetail(id, itemId=null) {
    selected=id; focusedItem=itemId; $('detailBody')._html=null; $('detailBody').replaceChildren(); renderDetail();
    if (!$('detail').open) $('detail').showModal();
    $('detail').scrollTop=0;
  }
  function openItem(id) {
    const item=actionItems().find(i=>i.id===id), s=item && sessionFor(item);
    openDetail(s?key(s):null,id);
  }
  function readHash() {
    const hash=location.hash;
    if (!snapshot || $('detail').open || !hash.startsWith('#item=') || hash===openedHash) return;
    openedHash=hash;
    let id; try { id=decodeURIComponent(hash.slice(6)); } catch { return; }
    openItem(id);
  }
  addEventListener('hashchange',()=>{openedHash='';readHash();});
  document.addEventListener('visibilitychange',()=>{if (!document.hidden) document.title='工作台 · ShiftKat';});
  function showSources() { setHTML($('sourcesBody'), sourceHtml()); $('sources').showModal(); }
  $('detailBody').addEventListener('click', async (e) => {
    const s = currentRows().find(s => key(s) === selected);
    if (!s)
      return;
    if (e.target.id==='copyHandoff') {
      const field=$('handoffDraft');
      try {await navigator.clipboard.writeText(field.value); $('copyFeedback').textContent='已复制';}
      catch {field.focus();field.select();$('copyFeedback').textContent='已选中摘要，请复制。';}
      return;
    }
    if (e.target.id==='locate') {
      e.preventDefault(); $('sessionLocator').focus(); $('sessionLocator').scrollIntoView({block:'center'}); return;
    }
    if (e.target.id==='ackItem' && focusedItem) {
      const id=focusedItem;
      try {
        if (live) {
          const response=await fetch('/api/attention/'+encodeURIComponent(id)+'/ack',{method:'POST'});
          if (!response.ok) throw Error();
          snapshot.actionItems=snapshot.actionItems.filter(i=>i.id!==id);
        } else acknowledgedDemo.add(id);
        $('detail').close(); render();
      } catch { if ($('ackFeedback')) $('ackFeedback').textContent='状态已变化或服务暂未连接，请重试。'; }
      return;
    }
    if (e.target.id === 'copySession') {
      try {
        await navigator.clipboard.writeText(s.id);
        e.target.textContent = '已复制';
      }
      catch {
        const code = e.target.previousElementSibling;
        const range = document.createRange();
        range.selectNodeContents(code);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        e.target.textContent = '已选中，请复制';
      }
    }
    if (e.target.id === 'groupSave') {
      const name = $('groupValue').value.trim();
      if (name)
        groups[key(s)] = name;
      else
        delete groups[key(s)];
      try {
        localStorage.setItem('shiftkat-projects-' + (live ? 'local' : 'demo'), JSON.stringify(groups));
      }
      catch { }
      render();
    }
  });
  for (const id of ['rows','history']) $(id).onclick=e=>{
    const group=e.target.closest('[data-group]');
    if(group) { const client=group.dataset.group; if(expandedGroups.has(client)) expandedGroups.delete(client); else expandedGroups.add(client); render(); return; }
    const el=e.target.closest('[data-row],[data-open-row]'); if (el) openDetail(el.dataset.row||el.dataset.openRow);
  };
  $('inbox').onclick=e=>{
    if(e.target.closest('[data-expand]')) {inboxExpanded=!inboxExpanded;render();$('inbox').querySelector('[data-expand]')?.focus({preventScroll:true});return;}
    const el=e.target.closest('[data-item]'); if(el) openItem(el.dataset.item);
  };
  $('detail').addEventListener('close',()=>{
    if ($('detail').open) return;
    selected=null; focusedItem=null;
    if(location.hash.startsWith('#item=')) {try {history.replaceState(null,'',location.pathname+location.search);}catch{}}
  });
  document.querySelectorAll('dialog').forEach(d=>{
    d.querySelector('.close').onclick=()=>d.close();
    d.addEventListener('click',e=>{if(e.target===d){const r=d.getBoundingClientRect();
      if(e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) d.close();
    }});
  });
  $('alertToast').addEventListener('keydown',e=>{if(e.key==='Escape'){hideToast();$('work').focus({preventScroll:true});}});
  function requestInitialSystemPermission(){
    if (!live || disconnected || promptedHere || document.hidden || systemBusy || snapshot?.scope!=='all' ||
        snapshot.notification?.permission!=='notDetermined') return;
    promptedHere=true;
    try {
      if(localStorage.getItem('shiftkat-native-permission-requested')==='1') return;
      localStorage.setItem('shiftkat-native-permission-requested','1');
    } catch { /* Private browsing can still request once during this visit. */ }
    $('systemAction').click();
  }
  function showSettings(){
    renderSettings(); $('systemFeedback').textContent=''; $('settings').showModal();
    if (live && snapshot?.scope!=='notice' && snapshot?.notification?.permission==='notDetermined') $('systemAction').click();
  }
  $('notifications').onclick=showSettings;
  $('permissionNote').onclick=e=>{
    if (e.target.closest('[data-connect]')) { pairingFull=true; $('connect').hidden=false; $('connectForm').hidden=false; $('connectTitle').textContent='连接完整工作台'; $('connectText').textContent='粘贴此服务在终端打印的连接链接。'; $('connectUrl').focus(); }
    if (e.target.closest('[data-settings]')) showSettings();
  };
  $('systemAction').onclick=async()=>{
    if (!live) {const item=actionItems()[0]; $('settings').close(); showToast(item); return;}
    if(systemBusy) return;
    systemBusy=true; renderSettings();
    const perm=snapshot?.notification?.permission;
    $('systemFeedback').textContent=perm==='notDetermined'?'请在 macOS 弹窗中选择是否允许。':'正在检查…';
    try {
      const response=await fetch('/api/notifications/'+(perm==='granted'?'test':perm==='notDetermined'?'enable':'status'),{method:'POST'});
      const result=await response.json();
      if(result.permission) snapshot.notification=result;
      $('systemFeedback').textContent=result.message || result.detail;
    } catch { $('systemFeedback').textContent='连接中断，请稍后再试。'; }
    finally {systemBusy=false;renderSettings();}
  };
  $('rosterSearch').oninput=e=>{query=e.target.value;render();};
  if ($('demoSize')) {
    $('demoSize').closest('label').hidden=live;
    $('demoSize').onchange=e=>{demoSize=Number(e.target.value);snapshot=demoWorkspace(replay,demoSize);render();};
  }
  $('sourceFoot').onclick=showSources;
  $('navWork').onclick=()=>{project='';tab='current';render();};
  $('otherProjects').onclick=()=>{project='';tab='current';render();$('work').focus();};
  $('project').onchange=e=>{project=e.target.value;render();};
  document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{tab=b.dataset.tab;render();});
  function publicRow(s, chosen, index) {
    const text = String(s.title) + ' ' + String(progress(s));
    const role = s.role || (/文档|说明|写作/.test(text) ? '文档整理' : /测试|回归|验证/.test(text) ? '验证工作' : /修复|实现|编码/.test(text) ? '功能实现' : /设计|方案/.test(text) ? '方案设计' : '任务成员 ' + (index + 1));
    const state = attention(s);
    const activeItem=ownItems(s)[0];
    const action = !live ? progress(s) : activeItem?.kind==='stopped' ? '本轮工作已经停下' : activeItem?.kind==='review' ? '已交付文件，等候验收' :
      activeItem?.kind==='decision' ? '等待任务中的一项决定' : s.state === 'done' ? '已结束本轮工作' : s.state === 'unknown' ? '等待新的进展记录' :
      /测试|回归/.test(progress(s)) ? '正在核对测试结果' : /编辑|改动/.test(progress(s)) ? '正在处理项目改动' : /读取|查找/.test(progress(s)) ? '正在查阅项目资料' : role === '文档整理' ? '正在整理说明' : '正在跟进当前任务';
    const style = Array.from(key(s)).reduce((n, ch) => (Math.imul(n, 31) + ch.codePointAt(0)) >>> 0, 7) % 65536;
    const accepted=handled(s)?.kind==='review';
    return {role,action:accepted?'交付文件已完成验收':action,result:accepted?'':WorkResults.publicText(s,!live,currentRows()),state:state.label,stateClass:state.cls,chosen,style};
  }
  $('share').onclick = () => {
    const rows = currentRows().filter(inProject).filter(s => s.inCurrentView || s.withinLastHour).sort(compare);
    const selectedSet = new Set(selectedRows().map(key));
    if (!rows.length)
      return;
    const links = rows.flatMap((s, to) => {
      const from = s.relation === 'spawn' ? rows.findIndex(p => p.client === s.client && p.id === s.parentId) : -1;
      return from >= 0 ? [{ from, to }] : [];
    });
    TeamImage.open({ demo: !live, title: live ? '我的项目' : project ? shortProject(project) : '产品开发团队', time: when(snapshot.asOf), links,
      rows: rows.map((s, i) => publicRow(s, selectedSet.size ? selectedSet.has(key(s)) : true, i)) }, rows.map(s => s.client + ' · ' + s.title));
  };
  $('playback').onclick = () => { playing = !playing; $('playback').textContent = playing ? 'Ⅱ' : '▷'; $('playback').setAttribute('aria-label', playing ? '暂停回放' : '继续回放'); };
  if (!live) {
    render(); readHash();
    setInterval(() => { if (playing && !document.hidden && !$('detail').open && !$('team').open) {
      replay = (replay + 1) % 45;
      if (!replay) acknowledgedDemo.clear();
      snapshot = demoWorkspace(replay,demoSize);
      render();
    } }, 1000);
    return;
  }
  $('playback').hidden = true;
  $('connection').textContent = '正在连接';
  $('brandHome').href = './?live=1';
  document.querySelectorAll('.diagnostics').forEach(a => a.href = 'diagnostics.html?live=1');
  $('connectForm').onsubmit = async (e) => {
    e.preventDefault();
    const input = $('connectUrl');
    let url;
    try {
      url = new URL(input.value.trim());
    }
    catch { }
    if (!url || url.origin !== location.origin || url.search || url.hash || url.username || url.password || !/^\/connect\/[a-f0-9]{48}$/.test(url.pathname)) {
      $('connectResult').textContent = '请使用当前服务打印的完整本机链接。';
      return;
    }
    input.value = '';
    try {
      const response = await fetch(url.pathname, { credentials: 'same-origin', cache: 'no-store' });
      $('connectResult').textContent = response.ok ? '链接已验证，正在读取数据。' : '链接已失效，请使用本次启动的链接。';
    }
    catch {
      $('connectResult').textContent = '暂时连不上本机服务。';
    }
  };
  async function refresh() {
    try {
      const res = await fetch('/api/overview', { cache: 'no-store', credentials: 'same-origin' });
      if (res.status === 401) {
        snapshot = null;
        disconnected = true;
        for (const d of document.querySelectorAll('dialog[open]'))
          d.close();
        $('connect').hidden = false;
        $('connectForm').hidden = false;
        $('connectTitle').textContent = '连接本机工作清单';
        $('connectText').textContent = '打开终端打印的本机链接，或在这里粘贴链接。';
        $('connection').textContent = '等待连接';
      }
      else {
        if (!res.ok)
          throw new Error();
        const next = await res.json();
        if (!Array.isArray(next.sessions) || !Number.isFinite(next.asOf))
          throw new Error();
        snapshot = next;
        disconnected = false;
        if (next.scope!=='notice') pairingFull=false;
        $('connect').hidden=!pairingFull;
        $('connection').textContent=(next.scope==='notice'?'单个会话':'本机实时')+' · '+clock(next.asOf);
      }
    }
    catch {
      disconnected = true;
      $('connection').textContent = snapshot ? '重连中 · 最后更新 ' + clock(snapshot.asOf) : '连接中断';
      if (!snapshot) {
        $('connect').hidden = false;
        $('connectForm').hidden = true;
        $('connectTitle').textContent = '暂时连不上本机服务';
        $('connectText').textContent = '请确认 ShiftKat 服务仍在运行，网页会自动重试。';
      }
    }
    $('signal').classList.toggle('off', disconnected);
    render();
    if (!disconnected) { readHash();requestInitialSystemPermission(); }
    setTimeout(refresh, 1000);
  }
  render();
  void refresh();
})();
