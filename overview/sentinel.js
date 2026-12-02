/* Shared by the live workbench, offline replay and diagnostics. */
const Sentinel = (() => {
  const kinds = {decision:'等你决定',stopped:'任务已停',context:'上下文将满',review:'等你验收'};
  const clients = ['Codex','Claude Code','DSH','ZCode'];
  const escape = value => String(value ?? '').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const shapes = {
    terminal:'<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3m6 0h4"/>',
    claude:'<path d="m12 2 1 7 5-6-3 7 7-2-6 4 6 3-7-1 3 7-5-6-2 7v-7l-6 5 4-7-7 1 7-3-6-4 7 2-1-7z"/>',
    code:'<path d="m7 7-5 5 5 5m10-10 5 5-5 5m-3-13-4 16"/>',
    document:'<path d="M6 2h8l4 4v16H6zM14 2v5h4M9 12h6m-6 4h6"/>',
    testing:'<path d="M9 3h6m-5 0v7L4 19q-.5 2 2 2h12q2.5 0 2-2l-6-9V3M7 16h10"/>',
    sync:'<path d="M4 11a8 8 0 0 1 14-5l2 2m0-5v5h-5M20 13A8 8 0 0 1 6 18l-2-2m0 5v-5h5"/>',
    graph:'<circle cx="5" cy="12" r="2"/><circle cx="19" cy="5" r="2"/><circle cx="19" cy="19" r="2"/><path d="m7 11 10-5M7 13l10 5"/>',
    layers:'<path d="m2 8 10-5 10 5-10 5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
    search:'<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>',
    shield:'<path d="m12 2 8 4v6c0 5-4 8-8 10-4-2-8-5-8-10V6z"/><path d="m8 12 3 3 5-6"/>',
    brush:'<path d="m11 14 8-10a2 2 0 0 1 2 2l-9 9M10 13c-7 0-3 6-8 7 6 2 12-1 10-6z"/>',
    queue:'<path d="M6 6h15M6 12h12M6 18h9M2 6h.1M2 12h.1M2 18h.1"/>',
    key:'<circle cx="8" cy="9" r="5"/><path d="m12 12 9 9m-1-5-3 3"/>'
  };
  function glyph(name) {
    return '<svg class="line-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(shapes[name]||shapes.terminal)+'</svg>';
  }
  function clientMark(client) {
    const src = {DSH:'dsh.png',ZCode:'zcode.png'}[client];
    return src ? '<img class="client-icon" alt="" src="'+src+'">' : glyph(client==='Claude Code'?'claude':'terminal');
  }
  function agentMark(s) {
    const matches = [[/测试|回归|验[证收]|test/i,'testing'],[/登录|权限|认证|auth/i,'key'],[/安全|审查|校验/,'shield'],[/文档|说明|报告|写作/,'document'],
      [/搜索|排查|核对/,'search'],[/同步|缓存|重试/,'sync'],[/设计|界面|样式|字体/,'brush'],[/接口|订阅|联调|API/i,'graph'],[/队列|清单/,'queue']];
    const role = matches.find(([re])=>re.test((s.role||'')+' '+s.title));
    return '<span class="agent-icon">'+glyph(role?.[1] || (s.relation==='spawn'?'layers':'code'))+'</span>';
  }
  function span(from,to) {
    if (!Number.isSafeInteger(from) || from<=0 || !Number.isSafeInteger(to) || to<from) return '未提供';
    const sec=Math.floor((to-from)/1000), m=Math.floor(sec/60), h=Math.floor(m/60), d=Math.floor(h/24);
    return d ? d+'天 '+h%24+'时' : h ? h+'时 '+m%60+'分' : m ? m+'分 '+String(sec%60).padStart(2,'0')+'秒' : sec+'秒';
  }
  function vitals(s,items,now,offline=false) {
    const human=items.filter(i=>i.kind!=='context').sort((a,b)=>a.at-b.at)[0];
    const frozen=offline || !s.online || s.state==='unknown' && !human;
    const terminal=s.ended || ['done','error'].includes(s.state);
    const end=terminal ? s.endedAt : frozen ? s.lastAt : now;
    const wait=human ? {at:human.at,label:{decision:'等你答复',review:'等你验收',stopped:'等你处理'}[human.kind]} :
      !terminal && s.toolWait ? {at:s.toolWait.at,label:'等工具返回'} : null;
    const waitEnd = frozen ? s.lastAt : now;
    return {total:span(s.createdAt,end),turn:span(s.turnStartedAt,end),wait:wait?span(wait.at,waitEnd):'—',who:wait?.label||'',at:wait?.at,frozen};
  }
  function handoff(s) {
    const facts=(s.facts||[]).filter(f=>f.turn===s.turn);
    const goal=facts.find(f=>f.kind==='goal'), result=facts.findLast(f=>f.kind==='result');
    const action=facts.findLast(f=>f.kind==='action'||f.kind==='note');
    const open=(s.questions||[]).filter(q=>q.answeredAt==null && !q.resolution && (q.turn===s.turn || q.mode==='async'));
    return ['会话 · '+s.client+' / '+s.title,'本轮目标 · '+(goal?.text||'原会话尚未记录'),
      '最近结果 · '+(result?.text||'本轮尚无已确认的结果'),
      ...(action?['最近动作 · '+action.text]:[]),
      '待接续 · '+(open.length?open.map(q=>q.text).join('；'):s.openTurn?'本轮尚在进行，请从最近动作继续核对。':'请核对原会话的最新进度。')].join('\n');
  }
  const search = (s,query) => [s.title,s.client,s.role,s.id,s.step,s.activity,s.workspace].some(v=>String(v??'').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return {kinds,clients,escape,glyph,clientMark,agentMark,span,vitals,handoff,search};
})();
if (typeof document !== 'undefined' && new URLSearchParams(location.search).get('live')==='1') {
  for (const link of document.querySelectorAll('.channels-link')) link.href='channels.html?live=1';
}
