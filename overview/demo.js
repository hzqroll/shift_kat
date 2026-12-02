function demoTime(sec){
  return new Date(Date.UTC(2026,10,26,14,32,0)+sec*1000).toISOString().slice(11,19);
}
// Offline fixtures use seconds relative to 14:32:00.
// The scope and edit are separate evidence records in this replay.
const exportRequest = {
  quote:"只改导出接口，保留原下载行为。",
  allowedFiles:["src/routes/export.ts"]
};
const sharedEdit = {
  session:"export", at:-138, file:"src/shared/download-name.ts",
  diff:"− return encodeURI(name);\n+ return encodeURIComponent(name);",
  callers:["src/routes/export.ts","src/routes/attachment.ts"]
};
function describeImpact(request,edit){
  const outside=request.allowedFiles && !request.allowedFiles.includes(edit.file);
  const reason=outside?"你要求只改导出接口。这次修改超出了约定范围。":"这次修改也可能影响附件下载。";
  return reason+"导出和附件共用这个函数，任务仍在继续。这版附件下载还要验证。";
}
const sessions = [
  {id:"auth",client:"Claude Code",name:"保留旧版登录入口",plan:"保持旧客户端兼容。",step:"等你选旧入口保留 7 天还是 30 天。",state:"waiting",last:-12,start:-780,tokens:"8.2k"},
  {id:"sync",client:"ZCode",name:"排查同步队列超时",plan:"定位后台同步失败的原因。",step:"连续两次请求超时，同步步骤已停下，失败记录已保存。",state:"error",last:-32,start:-540,tokens:null},
  {id:"export",client:"Codex",name:"修复中文导出文件名",plan:exportRequest.quote,step:"正在修改下载响应头，补充中文文件名用例。",state:"editing",last:-2,start:-875,tokens:"14.6k"},
  {id:"test",parent:"export",client:"Codex",name:"验证附件下载",plan:"检查原有下载路径。",step:"正在运行 6 条回归用例。",state:"running",last:-4,start:-177,tokens:"2.1k"},
  {id:"design",client:"DSH",name:"整理事件订阅设计",plan:"比较两种订阅方式。",step:"客户端报告正在思考，上一步已读完两份方案。",state:"thinking",last:-5,start:-420,tokens:"6.4k"},
  {id:"api",client:"DSH",name:"导出接口变更说明",plan:"整理接口差异。",step:"《接口变更说明》已写好，请核对第 2 节迁移步骤。",state:"done",last:-840,start:-1120,tokens:"4.3k"},
  {id:"search",client:"ZCode",name:"核对搜索缓存",plan:"比较缓存命中结果。",step:"完成样本核对。",state:"done",last:-2260,start:-2800,tokens:null},
  {id:"css",client:"Codex",name:"校对菜单样式",plan:"检查键盘焦点。",step:"已完成键盘导航检查。",state:"done",last:-3900,start:-4300,tokens:"1.3k"}
];
const states = {running:["运行中","◴","#b6eac8"],thinking:["思考中","◌","#c7bced"],editing:["改文件中","✎","#a9cdef"],waiting:["等待输入","Ⅱ","#efc58d"],error:["异常","!","#eea39a"],done:["已结束","✓","#a5b0a8"],unknown:["状态待确认","?","#a0aba4"]};
// Requests from the same session and turn keep separate opening-event identities.
const loginQuestions = [
  {id:"auth/q17",at:-12,title:"登录兼容期限",prompt:"旧登录入口保留 7 天还是 30 天？"},
  {id:"auth/q24",at:40,title:"迁移公告",prompt:"迁移公告发给所有用户，还是只发给旧版用户？"}
];
const loginAnswers = [
  {id:"auth/q17",at:37,text:"已选择保留 30 天。"}
];
function answerAt(questionId, time){
  return loginAnswers.find(answer=>answer.id===questionId && answer.at<=time);
}

// This fixture has one worktree and two required checks declared by the project.
const exportTarget = {revision:"v2", required:["导出","附件"]};
const testResults = [
  {at:32,revision:"v1",check:"附件",passed:true},
  {at:36,revision:"v2",check:"导出",passed:true},
  {at:42,revision:"v2",check:"附件",passed:true}
];
function passedExportChecks(time){
  const runs=testResults.filter(run=>run.at<=time && run.revision===exportTarget.revision);
  return exportTarget.required.filter(check=>runs.findLast(run=>run.check===check)?.passed);
}
function exportStatus(time){
  const passed=passedExportChecks(time);
  const missing=exportTarget.required.filter(check=>!passed.includes(check));
  if(!missing.length) return "导出和附件都已在当前版本通过，可以检查这份差异，准备提交。";
  if(!passed.length) return "当前版本的导出和附件测试都还待验证。";
  return passed.join("、")+"已通过，当前版本还缺"+missing.join("、")+"测试。";
}
const handoffs=testResults.filter(run=>
  passedExportChecks(run.at).length===exportTarget.required.length &&
  passedExportChecks(run.at-1).length<exportTarget.required.length
).map(run=>[run.at,"result","export",exportTarget.revision+" 的两组测试通过",demoTime(run.at)+"，导出和附件两组测试在 "+exportTarget.revision+" 上通过。回 Codex 的“修复中文导出文件名”查看最新验收状态。"]);
const notices = [
  ...handoffs,
  [32,"result","test","旧版的 6 条附件用例通过","14:32:32，附件测试通过，测的是修改前的 v1。打开这条记录，可查看当前版本还缺哪些检查。"],
  [16,"progress","design","订阅方案开始成稿","两份方案已经比较完毕，正在整理适用条件。"],
  ...loginQuestions.map(q=>[q.at,"attention","auth",q.title+"有一项提问",q.prompt+" 回 Claude Code 的“保留旧版登录入口”查看这次提问。",q.id]),
  [-32,"error","sync","同步请求连续两次超时","ZCode 的“排查同步队列超时”停在同步步骤。打开该会话看失败记录，再决定是否重试。"],
  [-85,"progress","export","两项任务仍在推进","Codex 正在修复导出文件名；DSH 已开始比较订阅方案。"],
  [sharedEdit.at,"impact",sharedEdit.session,"附件下载也会受到影响",describeImpact(exportRequest,sharedEdit)],
  [-840,"result","api","接口变更说明可以验收","《接口变更说明》写好了。打开示例文档，核对第 2 节迁移步骤。"],
  [-2260,"result","search","搜索缓存核对完成","抽查样本均已命中预期缓存，无需继续处理。"]
].sort((first,second)=>second[0]-first[0]);
const kinds={attention:["需要决定","#efc58d"],error:["异常","#eea39a"],impact:["影响提醒","#e1c097"],progress:["进展摘要","#a9cdef"],result:["成果交接","#b6eac8"]};
const clients=["Codex","Claude Code","DSH","ZCode"];
const updates=[
  [6,"export","running","已改完响应头，正在检查导出测试。"],
  [16,"design","editing","两份方案已比较，正在整理适用条件。"],
  [32,"test","done","旧版 v1 的 6 条附件用例已通过。"],
  [38,"test","running","正在用 v2 重跑附件下载测试。"],
  [42,"test","done","v2 的附件下载测试已通过。"],
  [42,"export","done","导出和附件两组检查都已完成。"]
];

function demoSnapshot(t){
  const data=sessions.map(s=>({...s}));
  for(const [at,id,state,step] of updates) if(at<=t) Object.assign(data.find(s=>s.id===id),{state,step,last:at});
  const auth=data.find(s=>s.id==="auth");
  const question=loginQuestions.find(q=>q.at<=t && !answerAt(q.id,t));
  if(question){
    auth.state="waiting";
    auth.step=question.id===loginQuestions[0].id ? "等你选旧入口保留 7 天还是 30 天。" : question.prompt;
    auth.last=question.at;
  }else{
    const lastAnswer=loginAnswers.filter(a=>a.at<=t).at(-1);
    if(lastAnswer) Object.assign(auth,{state:"running",step:lastAnswer.text+"正在更新迁移步骤。",last:lastAnswer.at});
  }
  if(t>=32) data.find(s=>s.id==="export").step=exportStatus(t);
  return data;
}

const additionalDemoWork = [
  ['Codex','接口联调','核对分页返回值','接口联调'],['Claude Code','结算文案','校对订单取消说明','文案校对'],
  ['DSH','事件索引','整理查询条件','索引维护'],['ZCode','构建缓存','比较两轮构建记录','构建检查'],
  ['Codex','键盘导航','复核弹窗焦点顺序','无障碍验证'],['Claude Code','接入文档','整理回调字段','技术写作'],
  ['DSH','权限配置','核对可读目录','权限审核'],['ZCode','账单校验','核对税额样例','财务校验'],
  ['Codex','消息重试','验证退避间隔','队列维护'],['Claude Code','版本说明','梳理本次修正','发布编辑'],
  ['DSH','归档清单','整理过期附件','数据归档'],['ZCode','日志采样','检查时间戳','日志校验'],
  ['Codex','图标适配','核对窄屏间距','界面适配'],['Claude Code','验收清单','校对迁移步骤','交付整理'],
  ['DSH','查询计划','检查索引覆盖','性能分析'],['ZCode','上传校验','验证分片顺序','传输测试']
];
function demoWorkspace(time, size=20) {
  const base=new Date(2026,10,26,14,32,0).getTime();
  const stamp=sec=>base+sec*1000;
  const publicRoles={auth:'兼容策略',sync:'同步排查',export:'导出实现',test:'附件回归',design:'订阅设计',api:'迁移说明',search:'缓存验证',css:'界面校对'};
  const rows=demoSnapshot(time).map(s=>{
    const questions=s.id==='auth'?loginQuestions.filter(q=>q.at<=time).map(q=>({
      id:q.id,text:q.prompt,at:stamp(q.at),turn:'demo',reason:q.id===loginQuestions[0].id?'这次选择决定旧版客户端还能登录多久。':'收件范围确定后，才能准备对应的迁移公告。',
      answeredAt:answerAt(q.id,time)?stamp(answerAt(q.id,time).at):undefined,
    })): [];
    const facts=[{id:'goal',turn:'demo',kind:'goal',at:stamp(s.start),text:s.plan}];
    if(s.id==='export')facts.push({id:'shared-edit',turn:'demo',kind:'action',at:stamp(sharedEdit.at),
      text:'共享文件 '+sharedEdit.file+' 的改动同时影响导出和附件。调用处为 '+sharedEdit.callers.join('、')+'。'});
    const matching=notices.filter(n=>n[2]===s.id&&n[0]<=time&&n[1]!=='attention').reverse();
    for(const n of matching)facts.push({id:n[1]+n[0],turn:'demo',kind:n[1]==='result'?'result':'note',at:stamp(n[0]),text:n[3]});
    if(s.id==='test'&&time>=38&&time<42)facts.push({id:'rerun',turn:'demo',kind:'action',at:stamp(38),text:'旧版结果已归档，正在用 v2 重跑附件下载测试。'});
    const risk=s.id==='export'&&!passedExportChecks(time).includes('附件');
    return {id:s.id,client:s.client,title:s.name,role:publicRoles[s.id],turn:'demo',state:s.state,activity:s.step,step:s.step,
      workspace:['auth','export','test','api'].includes(s.id)?'示例 / 导出与兼容':'示例 / 开发工具',
      createdAt:stamp(s.start-350),turnStartedAt:stamp(s.start),endedAt:['done','error'].includes(s.state)?stamp(s.last):undefined,
      openTurn:!['done','error'].includes(s.state),inCurrentView:s.state!=='done',withinLastHour:time-s.last<3600,startedAt:stamp(s.start),lastAt:stamp(s.last),
      questions,facts,online:true,previousTurns:[],displayTokens:s.tokens,parentId:s.parent,relation:s.parent?'spawn':undefined,
      review:risk?describeImpact(exportRequest,sharedEdit):'',artifact:s.id==='api'?'examples/export-api.html':undefined,
      analysis:{status:'demo',packet:[]}};
  });
  const visible=rows.filter(s=>s.inCurrentView || s.id==='api').length;
  for (const [i,[client,title,step,role]] of additionalDemoWork.slice(0,Math.max(0,size-visible)).entries()) {
    const at=stamp(-1350+i*43);
    const latest=stamp(time-8-i);
    rows.push({id:'team-'+i,client,title,role,activity:step,step,turn:'demo',state:'running',openTurn:true,
      workspace:'示例 / 开发工具',inCurrentView:true,withinLastHour:true,online:true,startedAt:at,turnStartedAt:at,
      createdAt:i===4?undefined:stamp(-2700+i*36),lastAt:latest,questions:[],facts:[
        {id:'goal',turn:'demo',kind:'goal',at,text:title},{id:'result',turn:'demo',kind:'result',at:at+1000,text:'已核对上一条样例'},
        {id:'work',turn:'demo',kind:'action',at:latest,text:step}],previousTurns:[],
      ...(i===3?{toolWait:{at:stamp(-59),label:'构建工具'}}:{}),
      ...(i===0?{contextWindow:{used:time<23?176000:time<34?192000:time<40?164000:132000,capacity:200000,
        observedAt:stamp(time<23?-6:time<34?23:time<40?34:40),verified:true,level:time<23?'warning':time<40?'critical':'normal',
        episodeAt:stamp(-6),raisedAt:stamp(time<23?-6:23)}}:{})});
  }
  const actionItems=[];
  for(const s of rows) {
    const identity={client:s.client,sessionId:s.id,sessionTitle:s.title,turn:'demo',notifyEligible:false};
    for(const q of s.questions.filter(q=>q.answeredAt==null)) actionItems.push({...identity,
      id:q.id,kind:'decision',at:q.at,title:q.text,context:q.reason,actionLabel:'查看待答问题',questionId:q.id});
    if(s.contextWindow && s.contextWindow.level!=='normal') {
      const win=s.contextWindow, pct=Math.floor(100*win.used/win.capacity);
      actionItems.push({...identity,id:'team-context/'+win.level,kind:'context',at:win.raisedAt,severity:win.level,
        title:pct<85?'上下文已回落至 '+pct+'%，仍需复查':'上下文已用 '+pct+'%，先保存交接摘要',context:'剩余 '+(win.capacity-win.used).toLocaleString('zh-CN')+' tokens。复制后到 Codex 压缩上下文。',actionLabel:'查看处理方案'});
    }
    if(s.id==='sync') actionItems.push({...identity,id:'sync/timeout',kind:'stopped',at:s.lastAt,
      title:'同步连续超时 2 次，任务已停',context:'失败记录已保存。到 ZCode 查看本次运行，再决定是否重试。',actionLabel:'查看失败记录'});
    if(s.id==='api') actionItems.push({...identity,id:'api/doc',kind:'review',at:s.lastAt,
      title:'请验收《导出接口变更说明》',context:'DSH 已写好说明，请核对第 2 节的迁移步骤。',actionLabel:'查看交付文件',artifactUrl:s.artifact});
  }
  const rank=i=>i.severity==='critical'?-1:{decision:0,stopped:1,context:2,review:3}[i.kind];
  actionItems.sort((a,b)=>rank(a)-rank(b));
  return {asOf:stamp(time),sessions:rows,actionItems,sourceHealth:Object.fromEntries(clients.map(c=>[c,'演示样例'])),checkedAt:{},version:time};
}
