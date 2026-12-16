const fs=require('fs');
const addDays=(dt,n)=>new Date(+new Date(dt+'T00:00:00Z')+n*864e5).toISOString().slice(0,10);
eval(fs.readFileSync(process.env.HOME+'/tmp/shiftinv/rt/fc_module.js','utf8')+';globalThis.glFcCompute=glFcCompute;');
const rows=JSON.parse(fs.readFileSync('/tmp/btres.json','utf8'));
const o=glFcCompute(rows,'2026-12-16',{cap:8,cycle:40,yard:1},183);
console.log('n',o.n,'F',JSON.stringify(Object.fromEntries(Object.entries(o.F).map(([k,v])=>[k,+v.toFixed(3)]))),'avgLen',o.avgLen.toFixed(2),'people',o.avgPeople.toFixed(2));
console.log('bt',JSON.stringify(o.bt),'level',JSON.stringify(o.level));
console.log('pSh',o.pSh.slice(7,21).map(x=>x.toFixed(2)).join(' '));console.log('rSh',o.rSh.slice(7,21).map(x=>x.toFixed(2)).join(' '));
for(const i of [0,3,7,14,21,30,45,60,90,150]){const d=o.days[i];console.log(d.dt,'on',d.puOn,d.rtOn,'fc',d.pu.toFixed(1),d.rt.toFixed(1),d.m,d.band&&d.band.toFixed(2),'u',d.uLoMax.toFixed(2),d.uHiMax.toFixed(2),d.cls1,'need',d.peakNeed1,d.n2lo,d.n2hi,'x2',d.x2lo,d.x2hi);}
