const path = require('node:path');
const P = require(path.join(__dirname, '..', 'payoff-math.js'));
const T = require(process.argv[2] || path.join(__dirname, 'templates-snapshot.json'));
const L=65, S=24000, DAYS=30, VOL=0.15;
const ATM=Math.round(S/50)*50;
const sweep=(legs)=>{ // independent: exact payoff at expiry, net of model entry prices
  const f=(sp)=>legs.reduce((n,l)=>n+(l.action==='BUY'?1:-1)*l.qty*L*((l.type==='CE'?Math.max(0,sp-l.strike):Math.max(0,l.strike-sp))-l.entryPrice),0);
  const hi=f(1e6)-f(1e6-1000), lo=f(0)-f(1000);  // tail slopes per 1000 pts
  const e=1e-3; return {unlimitedProfit: hi>e || lo>e, unlimitedLoss: hi<-e || lo<-e}; // lo = pnl change as spot falls to 0
};
const rows=[];
for(const t of T){
  if(!t.legs.length){rows.push([t.name,'NO LEGS']);continue}
  const legs=t.legs.map(([a,ty,o,q])=>({action:a,type:ty,strike:ATM+o,qty:q,entryPrice:P.optionModelPrice(ty,S,ATM+o,DAYS/365,VOL,P.CONFIG.RISK_FREE_RATE)}));
  const st=P.computePayoffStats({legs,lotSize:L,spot:S,years:DAYS/365,vol:VOL});
  const tail=sweep(legs);
  const net=legs.reduce((n,l)=>n+(l.action==='SELL'?1:-1)*l.qty*l.entryPrice*L,0);
  const fmt=(x)=>x==null?'UNLIMITED':Math.round(x).toLocaleString('en-IN');
  const agreeTail = (st.maxProfit==null)===tail.unlimitedProfit && (st.maxLoss==null)===tail.unlimitedLoss;
  rows.push([t.name.slice(0,58),legs.length,Math.round(net).toLocaleString('en-IN'),fmt(st.maxProfit),fmt(st.maxLoss),st.breakevens.map(b=>Math.round(b)).join('/')||'-',agreeTail?'ok':'MISMATCH']);
}
console.table(rows.map(r=>Object.fromEntries(['strategy','legs','netCredit','maxProfit','maxLoss','breakevens','tailCheck'].map((k,i)=>[k,r[i]]))));
const bad = rows.filter(r => r.includes('MISMATCH') || r.includes('NO LEGS'));
if (bad.length) {
  console.error(`audit-templates: ${bad.length} failing row(s)`);
  process.exitCode = 1;
}
