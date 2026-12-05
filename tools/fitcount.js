const {Engine}=require('../site/engine.js'); const G=require('../site/data/graph.json'); const E=Engine(G);
for (const o of [{km:5,night:true,cross:'min'},{km:8,night:true,cross:'min'},{km:12,night:true,cross:'med'},{km:6,surface:'road',cross:'min'},{km:10,surface:'mixed',cross:'min'},{km:14,surface:'trail',cross:'med'}]){
 const t=Date.now(); const P=E.profile(o); const r=E.generate(o,0,null); const ok=r.filter(x=>E.fits(x.hs,x.st,P,o.km));
 console.log(JSON.stringify(o),'found',r.length,'fit',ok.length,(Date.now()-t)+'ms', ok.slice(0,3).map(x=>`${(x.st.len/1000).toFixed(1)}km L${x.st.nLights}Z${x.st.nZebra}U${x.st.nUnc}F${x.st.nFast} lit${Math.round(100*x.st.lit/x.st.len)} brg${Math.round(x.st.bearing)}`).join(' | '));
}
