"""adjust109 Grok ladder: breach>SL>PT>time7>IV>MTM.
MTM (% entry credit): +25 arm trail-to-BE, -100 hedge wing3 +1500,
-200 buyback 2 shorts, -300 close. Wing qty3 vs naked, credit>=25k PT50 SL3x.
Real daily spot/IV, BS ~model, full costs+0.5 slip. Research only."""
import json, statistics, sys
sys.path.insert(0,'nifty_quant')
from ratio_1x4_grok_ab_backtest import load, bs_call, costs, d, LOT, summarize

def run(obs,expiries,wing=False,ladder=False,slip=0.5):
    dates=sorted(obs); trades=[]
    for exp in expiries:
        exp_d=d(exp); cand=[x for x in dates if abs((exp_d-d(x)).days-45)<=7]
        if not cand: continue
        entry=min(cand,key=lambda x:abs((exp_d-d(x)).days-45)); e=obs[entry]
        spot0,iv0=e['spot'],e['ce_iv']; atm=round(spot0/50)*50; lot=LOT(exp); dte0=(exp_d-d(entry)).days
        legs=[['BUY',atm+300,1],['SELL',atm+700,4]]+([['BUY',atm+1500,3]] if wing else [])
        prem=[bs_call(spot0,k,dte0/365,iv0) for _,k,_ in legs]
        credit=sum((p if a=='SELL' else -p)*q for (a,_,q),p in zip(legs,prem))*lot
        if credit<25000: continue
        ec=costs([(a,p,q) for (a,_,q),p in zip(legs,prem)],lot,entry,slip)
        banked=0.0; hedged=wing; bought=False; trail=False; reason='expiry'; exit_pnl=None; exit_iso=None; acts=[]
        for iso in dates:
            if iso<=entry or iso>exp: continue
            o=obs[iso]; dte=(exp_d-d(iso)).days
            def marks(): return [bs_call(o['spot'],k,max(dte,0)/365,o['ce_iv']) for _,k,_ in legs]
            def pnl_now():
                m=marks(); return banked+credit-sum((p if a=='SELL' else -p)*q for (a,_,q),p in zip(legs,m))*lot, m
            pnl,m=pnl_now()
            def close_all(why):
                flipped=[('SELL' if a=='BUY' else 'BUY',p,q) for (a,_,q),p in zip(legs,m)]
                return pnl-ec-costs(flipped,lot,iso,slip),why
            hit=None
            if ladder:
                # 1 breach
                if o['spot']>=atm+700 and not hedged:
                    wk=atm+1500; hp=bs_call(o['spot'],wk,max(dte,0)/365,o['ce_iv'])
                    banked-=hp*3*lot+costs([('BUY',hp,3)],lot,iso,slip); legs.append(['BUY',wk,3]); hedged=True; acts.append('breach-hedge'); pnl,m=pnl_now()
                # 2 SL / -300 close
                if pnl<=-3*credit: hit='SL3x'
                # 3 PT
                elif pnl>=0.5*credit: hit='PT50'
                # 4 time7
                elif dte<=7: hit='time7'
                # 5 IV spike +5pts while losing
                elif o['ce_iv']>=iv0+0.05 and pnl<0: hit='IVspike'
                # 6 MTM ladder
                elif trail and pnl<=0: hit='trailBE'
                elif pnl<=-2*credit and not bought:
                    # buyback 2 shorts at mark, bank that slice
                    sp=m[1]; banked+= -sp*2*lot-costs([('BUY',sp,2)],lot,iso,slip)
                    # credit included 4 shorts; reducing qty to 2 + banked debit keeps pnl continuous minus costs
                    legs[1][2]=2; bought=True; acts.append('buyback2'); pnl,m=pnl_now()
                    if pnl<=-3*credit: hit='SL3x-after-buyback'
                elif pnl<=-1*credit and not hedged:
                    wk=atm+1500; hp=bs_call(o['spot'],wk,max(dte,0)/365,o['ce_iv'])
                    banked-=hp*3*lot+costs([('BUY',hp,3)],lot,iso,slip); legs.append(['BUY',wk,3]); hedged=True; acts.append('mtm-100-hedge'); pnl,m=pnl_now()
                if pnl>=0.25*credit: trail=True
            else:
                if pnl<=-3*credit: hit='SL3x'
                elif pnl>=0.5*credit: hit='PT50'
            if hit:
                exit_pnl,reason=close_all(hit); exit_iso=iso; break
        if exit_pnl is None:
            settle=[x for x in dates if x<=exp]; ss=obs[settle[-1]]['spot']
            payoff=sum((1 if a=='BUY' else -1)*max(0.0,ss-k)*q for a,k,q in legs)*lot
            itm=[('SELL' if a=='BUY' else 'BUY',max(0.0,ss-k),q) for a,k,q in legs if ss>k]
            exit_iso=settle[-1]; exit_pnl=banked+credit+payoff-ec-(costs(itm,lot,exit_iso,slip) if itm else 0)
        trades.append({'entry':entry,'expiry':exp,'exit':exit_iso,'reason':reason,'credit':credit,'net':exit_pnl,'acts':acts})
    return trades

if __name__=='__main__':
    obs,expiries,fixed=load('chain-data-daily.csv')
    out={}
    for name,wing,ladder in [('naked base credit25k PT50 SL3x',False,False),('naked + ladder',False,True),('wing3+1500 base',True,False),('wing3+1500 + ladder',True,True)]:
        t=run(obs,expiries,wing,ladder); t2=run(obs,expiries,wing,ladder,1.0)
        out[name]={**summarize(t),'slip2_net':round(sum(x['net'] for x in t2)),'actions':{a:sum(x['acts'].count(a) for x in t) for a in ['breach-hedge','mtm-100-hedge','buyback2']}}
    print(json.dumps(out,indent=1))
