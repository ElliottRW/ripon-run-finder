const {Engine}=require('../site/engine.js'); const G=require('../site/data/graph.json'); const fs=require('fs');
const E=Engine(G);
const key=(a,b)=>Math.round(a*1e6)+','+Math.round(b*1e6);
const idx=new Map(); for(let i=0;i<E.N;i++) idx.set(key(E.lat[i],E.lon[i]),i);
const out=[];
for (const dir of ['club','trail']) for (const f of fs.readdirSync(__dirname+'/../curated/'+dir).filter(f=>f.endsWith('.geojson'))) {
  const g=JSON.parse(fs.readFileSync(__dirname+'/../curated/'+dir+'/'+f));
  const near=(la,lo)=>{ let v=idx.get(key(la,lo)); if(v!==undefined) return v; for(let dy=-3;dy<=3;dy++)for(let dx=-3;dx<=3;dx++){v=idx.get(key(la+dy*1e-6,lo+dx*1e-6)); if(v!==undefined) return v;} return undefined; };
  const ns=g.geometry.coordinates.map(([lo,la])=>near(la,lo));
  const miss=ns.filter(x=>x===undefined).length;
  const hs=miss?null:E.fromNodes(ns);
  if(!hs){console.log(f,'could not map',miss);continue;}
  for (const o of (dir==='club'?[{km:5,night:true,cross:'min'}]:[{km:+g.properties.km,surface:'trail',cross:'med'}])) {
    const P=E.profile(o); const st=E.evaluate(hs,P);
    console.log(f,(st.len/1000).toFixed(2),'fits',E.fits(hs,st,P,o.km),E.misses(hs,st,P,o.km).join('; '), st.cross.filter(c=>!c.ends).map(c=>c.kind+':'+c.road+'@'+Math.round(c.at)).join(', '));
  }
  out.push({name:g.properties.name, nodes:ns});
}
fs.writeFileSync(__dirname+'/../site/data/curated.json',JSON.stringify(out.map(r=>({name:r.name,d:r.nodes.map((n,i)=>i?n-r.nodes[i-1]:n)}))));
