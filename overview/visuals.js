// Project parametric surfaces into SVG. Visible faces keep the mesh readable at thumbnail sizes.
function instrumentMesh(parent,type,small){
  const tau=2*Math.PI;
  const sin=Math.sin,cos=Math.cos;
  const forms={
    Router:(u,v)=>{
      const a=u*tau,b=v*tau;
      // A flattened tube twists around the ring, like a folded metal ribbon.
      const phase=1.5*a+.35;
      const broad=23*cos(b),narrow=9*sin(b);
      const radial=broad*cos(phase)-narrow*sin(phase);
      const lift=broad*sin(phase)+narrow*cos(phase);
      const radius=53+radial+3.5*sin(3*a);
      return [radius*cos(a),radius*sin(a),lift+11*sin(3*a+.6)];

    },
    Worker:(u,v)=>[(u-.5)*114,(v-.5)*92,13*sin(u*tau+.3)*cos(v*tau*.8)+7*sin(v*tau*1.2)],
    Outbox:(u,v)=>{
      const a=u*tau,rad=21+28*v;
      return [rad*cos(a),rad*sin(a),42*v*v-20];
    },
    Intake:(u,v)=>[25*cos(u*tau),25*sin(u*tau),(v-.5)*54]
  };
  const sample=forms[type];
  const turns=type==="Router"?96:type==="Worker"?22:32;
  const rows=type==="Router"?24:14;
  const tilt=type==="Router"?.97:.54, spin=type==="Router"?-.52:.64;
  const project=(u,v)=>{
    const [x,y,z]=sample(u,v),across=x*cos(spin)-y*sin(spin),depth=x*sin(spin)+y*cos(spin);
    const size=type==="Router"?(small?.94:2.24):small?.7:1.05;
    return [across*size,(depth*sin(tilt)-z*cos(tilt))*size,depth*cos(tilt)+z*sin(tilt)];
  };
  if(type==="Router"){
    const ring=el("g",{"aria-hidden":"true","pointer-events":"none"},parent);
    const r=small?73:169;
    el("circle",{r,fill:"none",stroke:"var(--line)","stroke-width":.65},ring);
    const ticks=[];
    for(let i=0;i<96;i++){
      const a=tau*i/96,inside=r+(i%8===0?6:2);
      ticks.push("M"+(r*cos(a)).toFixed(2)+","+(r*sin(a)).toFixed(2)+"L"+(inside*cos(a)).toFixed(2)+","+(inside*sin(a)).toFixed(2));
    }
    el("path",{d:ticks.join(" "),stroke:"var(--dim)","stroke-width":.75},ring);
  }
  const faces=[];
  for(let i=0;i<turns;i++)for(let j=0;j<rows;j++){
    const p=[project(i/turns,j/rows),project((i+1)/turns,j/rows),project((i+1)/turns,(j+1)/rows),project(i/turns,(j+1)/rows)];
    const depth=p.reduce((total,q)=>total+q[2],0)/4;
    const opacity=Math.max(.26,Math.min(.92,.6+depth*.004));
    const band=type==="Router"&&(j===1||j===2);
    faces.push({depth,opacity,band,d:'M'+p.map(q=>q[0].toFixed(1)+','+q[1].toFixed(1)).join('L')+'Z'});
  }
  const mesh=el("g",{"aria-hidden":"true","pointer-events":"none","stroke-linejoin":"round",fill:"var(--bg)","stroke-width":small?.66:.78},parent);
  faces.sort((a,b)=>a.depth-b.depth);
  for(const f of faces) el("path",{d:f.d,stroke:f.band?"var(--accent)":"var(--ink)","stroke-opacity":f.opacity.toFixed(2)},mesh);
  // A single filled hit surface also covers the spaces between mesh lines.
  const radius=type==="Router"?(small?50:164):61*(small?.64:1);
  el("circle",{r:radius,fill:"transparent",class:"mesh-hit"},parent);
}
