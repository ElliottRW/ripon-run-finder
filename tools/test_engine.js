const {Engine}=require('../site/engine.js');
const G=require('../site/data/graph.json');
let t=Date.now(); const E=Engine(G); console.log('init',Date.now()-t,'ms nodes',E.N);
for (const o of [{km:5,night:true,cross:'min'},{km:12,surface:'trail',cross:'med'},{km:8,surface:'road',cross:'any',dir:'E'},{km:15,surface:'mixed',cross:'min',stiles:'avoid'}]){
  t=Date.now(); let last=0;
  const res=E.generate(o,0,(d,tot)=>{last=tot;});
  const ms=Date.now()-t;
  console.log(JSON.stringify(o),'->',res.length,'routes in',ms,'ms; attempts',last);
  res.slice(0,3).forEach(r=>{const s=r.st;console.log(`   ${(s.len/1000).toFixed(2)} km score ${s.score.toFixed(2)} lit ${(100*s.lit/s.len).toFixed(0)}% tagged ${(100*s.tagged/s.len).toFixed(0)}% off ${(100*s.off/s.len).toFixed(0)}% L${s.nLights} Z${s.nZebra} U${s.nUnc} F${s.nFast} stiles ${s.stiles} brg ${s.bearing.toFixed(0)} far ${(s.far/1000).toFixed(1)}`);
   console.log('     ',E.directions(r.hs,s).filter(d=>d.len>300).map(d=>d.txt.split(' onto ')[1]).join(' > ').slice(0,200));});
}
