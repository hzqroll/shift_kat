(() => {
  const $=id=>document.getElementById(id), live=new URLSearchParams(location.search).get('live')==='1', esc=Sentinel.escape;
  const ids=['dingtalk','feishu'], kinds=Object.keys(Sentinel.kinds);
  const names={dingtalk:'钉钉',feishu:'飞书'};
  const samples={
    decision:['Claude Code · 旧登录入口保留多久？','可选 7 天或 30 天。确定后即可更新迁移公告。'],
    stopped:['ZCode · 同步超时，本轮已停','打开原会话核对超时记录，再决定是否重试。'],
    context:['Codex · 接口联调的上下文接近上限','最近采样已用 88%。先复制交接摘要，再到 Codex 压缩上下文。'],
    review:['DSH · 请验收接口变更说明','文档已交付，等待你核对第 2 节迁移步骤。']
  };
  const blank=id=>({id,name:'',enabled:false,kinds:[...kinds],revision:0});
  let selected=location.hash==='#feishu'?'feishu':'dingtalk', configs={}, busy=false;
  const drafts={};
  const state=c=>c.enabled?'已启用':c.revision?'已暂停':'未配置';
  function input(key,label,type,placeholder,saved='') {
    return '<label class="setting-row"><span>'+label+'</span><input id="cfg-'+key+'" name="'+key+'" type="'+type+'" value="'+esc(saved)+'" placeholder="'+esc(placeholder)+'" maxlength="512" spellcheck="false" autocomplete="'+(type==='password'?'new-password':'off')+'"></label>';
  }
  function readForm() {
    const values=Object.fromEntries([...$('credentials').querySelectorAll('input[name]')].map(f=>[f.name,f.value]));
    return {...values,revision:configs[selected].revision,name:$('groupName').value,enabled:$('enabled').checked,
      kinds:[...document.querySelectorAll('.subscriptions input:checked')].map(f=>f.value),clearSecret:$('clearSign')?.checked||false};
  }
  function testState(){
    const c=configs[selected], v=readForm();
    const complete=selected==='dingtalk'?c.hasAppSecret&&c.appKey&&c.robotCode&&c.conversation:c.hasWebhook;
    const changed=v.enabled!==c.enabled || v.name!==(c.name||'') || v.clearSecret ||
      kinds.some(k=>v.kinds.includes(k)!==c.kinds.includes(k)) ||
      (selected==='dingtalk'?v.appSecret||['appKey','robotCode','conversation'].some(k=>(v[k]||'')!==(c[k]||'')):v.webhook||v.secret);
    $('testChannel').disabled=busy||!complete||Boolean(changed);
    $('testChannel').textContent=changed?'先保存更改，再测试':live?'向已保存的目标群发送测试':'模拟测试消息';
  }
  function preview(){
    const k=$('exampleKind').value;
    $('bubbleType').textContent='ShiftKat · '+Sentinel.kinds[k];
    $('bubbleTitle').textContent=samples[k][0];$('bubbleReason').textContent=samples[k][1];
    $('recipient').textContent='目标群 · '+($('groupName').value.trim()||'尚未填写备注');
  }
  function paint(){
    const c=configs[selected], d=drafts[selected]||c;
    for(const b of document.querySelectorAll('[data-provider]')) {b.setAttribute('aria-pressed',String(b.dataset.provider===selected));b.disabled=busy;}
    $('dingState').textContent=state(configs.dingtalk);$('feiState').textContent=state(configs.feishu);
    $('providerTitle').textContent=selected==='dingtalk'?'企业内部应用机器人':'飞书群自定义机器人';
    $('providerHint').textContent=selected==='dingtalk'?'使用企业应用凭据和目标群会话 ID。机器人需要已加入该群。':'接收群由 Webhook 地址决定。群机器人开启签名校验时，请填写签名密钥。';
    const placeholder=has=>has?'已保存 · 留空沿用':'';
    $('credentials').innerHTML=selected==='dingtalk' ? input('appKey','Client ID / AppKey','text','企业应用的 Client ID',d.appKey)+input('appSecret','Client Secret','password',placeholder(c.hasAppSecret),d.appSecret)+
      input('robotCode','Robot Code','text','应用机器人编码',d.robotCode)+input('conversation','OpenConversationId','text','目标群会话 ID',d.conversation):
      input('webhook','Webhook 地址','password',placeholder(c.hasWebhook)||'https://open.feishu.cn/open-apis/bot/v2/hook/…',d.webhook)+input('secret','签名密钥（选填）','password',placeholder(c.hasSecret),d.secret)+
      (c.hasSecret?'<label class="clear-sign"><input id="clearSign" type="checkbox">清除已保存的签名密钥</label>':'');
    if($('clearSign'))$('clearSign').checked=Boolean(d.clearSecret);
    $('groupName').value=d.name||'';$('enabled').checked=d.enabled;
    for(const box of document.querySelectorAll('.subscriptions input'))box.checked=d.kinds.includes(box.value);
    $('pauseChannel').hidden=!c.enabled;
    $('testChannel').textContent=live?'向已保存的目标群发送测试':'模拟测试消息';
    $('testChannel').disabled=busy||!c.revision;
    $('exampleKeys').hidden=live;
    preview();testState();
  }
  function feedback(text){$('feedback').textContent=text;}
  function lock(value) {
    busy=value;
    for(const b of document.querySelectorAll('#channelPanel button, #channelForm input')) b.disabled=busy;
    if(!busy)testState();
  }
  async function post(path,value){
    const response=await fetch('/api/channels/'+selected+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
    const result=await response.json().catch(()=>({}));
    if(!response.ok) throw new Error(result.message||'请使用完整工作台连接，刷新后再试。');
    return result;
  }
  function demoSave(v){
    const old=configs[selected];
    const has=(key,flag)=>Boolean(v[key]?.trim()||old[flag]);
    const safe={id:selected,name:v.name,enabled:v.enabled,kinds:v.kinds,revision:old.revision+1,
      ...(selected==='dingtalk'?{appKey:v.appKey,robotCode:v.robotCode,conversation:v.conversation,hasAppSecret:has('appSecret','hasAppSecret')}:
      {hasWebhook:has('webhook','hasWebhook'),hasSecret:!v.clearSecret&&has('secret','hasSecret')})};
    if(safe.enabled && (!safe.kinds.length || (selected==='dingtalk'?!(safe.appKey&&safe.robotCode&&safe.conversation&&safe.hasAppSecret):!safe.hasWebhook)))
      throw new Error('请补齐配置并选择提醒类型，也可以填入示例。');
    return safe;
  }
  async function save(pause=false) {
    if(busy)return;
    const value=pause?{...configs[selected],enabled:false}:readForm();
    lock(true);
    try {
      configs[selected]=live?await post('',value):demoSave(value);
      delete drafts[selected];paint();feedback(pause?'已暂停，新提醒将保留在工作台。':configs[selected].enabled?'已保存，新产生的订阅提醒会发到目标群。':'已保存，渠道当前已暂停。');
      if(!live) feedback(pause?'演示渠道已暂停。':'演示配置已保存。');
    } catch(e){feedback(e.message||'暂时无法保存，请重试。');}
    finally{lock(false);}
  }
  $('channelForm').onsubmit=e=>{e.preventDefault();void save();};$('pauseChannel').onclick=()=>void save(true);
  $('testChannel').onclick=async()=>{
    if(busy)return;
    lock(true);
    try{feedback(live?(await post('/test',{})).message:'测试完成 · 离线演示群已模拟接收。');}
    catch(e){feedback(e.message||'测试投递未获确认。');}finally{lock(false);}
  };
  $('exampleKeys').onclick=()=>{
    const fields=selected==='dingtalk'?{appKey:'demo-app',appSecret:'demo-secret',robotCode:'demo-robot',conversation:'cid-demo'}:{webhook:'https://open.feishu.cn/open-apis/bot/v2/hook/example',secret:'demo-signing-key'};
    Object.entries(fields).forEach(([key,v])=>$('cfg-'+key).value=v);$('groupName').value='研发值班群';$('enabled').checked=true;preview();testState();
  };
  for(const b of document.querySelectorAll('[data-provider]')) b.onclick=()=>{
    if(busy||b.dataset.provider===selected)return;
    drafts[selected]=readForm();selected=b.dataset.provider;history.replaceState(null,'','#'+selected);feedback('');paint();
  };
  $('channelForm').addEventListener('input',testState);
  $('groupName').oninput=preview;$('exampleKind').onchange=preview;
  (async()=>{
    if(live){
      $('brandHome').href=$('workLink').href='index.html?live=1';$('diagLink').href='diagnostics.html?live=1';$('channelMode').textContent='本机配置';
      try{
        const r=await fetch('/api/channels',{cache:'no-store'});
        if(!r.ok)throw Error();
        configs=Object.fromEntries((await r.json()).map(c=>[c.id,c]));
      }catch{$('channelGate').hidden=false;$('channelGate').textContent='通过终端提供的完整工作台链接连接后，可以管理通知渠道。';return;}
    }else configs=Object.fromEntries(ids.map(id=>[id,blank(id)]));
    $('channelPanel').hidden=false;paint();
  })();
})();
