"""Asia range strategy backtest on NQ 5-minute bars. All times are New York.

Range: high and low of the 14:00-17:00 candle. Entries: 18:00-03:00.
Signals use closed bars only. Entry is at the close of the confirmation bar, or a limit order after it."""
from dataclasses import dataclass, replace
import numpy as np, pandas as pd
PT, TICK = 20.0, 0.25

@dataclass(frozen=True)
class Cfg:
    entry: str = 'fits'        # fits: enter at confirmation close only if a stop past the wick fits | limit: wait up to wait_bars for a price where it fits | fixed: max-size stop, ignore the wick
    minis: int = 1
    rr: float = 6
    cons_target: str = 'rr'    # rr: full multiple | line: take profit at the opposite line if it is closer
    max_trades: int = 3
    exit_at: str = 'day'       # day: flat by 16:55 next day | london: flat at 03:00
    near: float = .03          # "close to the line" as a share of the range height
    wick: float = 0.           # minimum rejection wick, share of the candle. 
    fat: float = .6            # strong close back inside: body share of the candle
    room: float = 2.0          # points past the wick
    wait_bars: int = 6
    early: bool = True         # before Tokyo + 30 min only breakouts with a clear 4H bias
    lock: bool = True
    path: str = 'mid'          # inside a bar: mid = open, nearer extreme, other extreme, close | worst | best
    slip: float = TICK         # market and stop orders, per side
    comm: float = 4.5          # round trip per mini
BAND = {1: (10., 20.), 2: (12.5, 17.5)}; LOCK = {1: (25., 5.), 2: (17.5, 4.5)}

def nights(d, skip=()):
    m = (d.et.dt.hour*60 + d.et.dt.minute).values; day = d.et.dt.date.values; out = []
    O,H,L,C,t = (d[k].values.astype(float) for k in ('o','h','l','c','t'))
    for dd in pd.unique(day):
        r = np.where((day==dd)&(m>=840)&(m<1020))[0]
        if len(r)<36 or r[-1]+1>=len(d) or str(dd) in skip: continue
        i0 = r[-1]+1
        if m[i0]!=1080: continue
        end = i0
        while end<len(d) and t[end]<t[i0]+9*3600: end+=1
        flat = i0
        while flat<len(d) and t[flat]<t[i0]+(22*60+55)*60: flat+=1
        # 4H bias proxy: net move over the last four 4H candles before Asia, as a share of their range
        b0 = max(0, r[0]-144); b0 = max(b0, np.searchsorted(t, t[r[0]]-12*3600))
        rg = H[b0:i0].max()-L[b0:i0].min(); net = (C[i0-1]-O[b0])/rg
        out.append(dict(date=str(dd), hi=H[r].max(), lo=L[r].min(), i0=i0, end=end, flat=flat, bias=1 if net>.25 else -1 if net<-.25 else 0, net=net))
    return out, (O,H,L,C,t,m)

def signals(n, A, c):
    """Yield (bar index of confirmation close, dir, kind, wick extreme). Closed bars only."""
    O,H,L,C,t,m = A; hi,lo = n['hi'],n['lo']; tol = c.near*(hi-lo); out=[]
    outside = {+1: C[n['i0']-1]>hi, -1: C[n['i0']-1]<lo}           # has price closed beyond this line
    pend=None
    for i in range(n['i0'], n['end']):
        o,h,l,cl = O[i],H[i],L[i],C[i]; rng=max(h-l,TICK)
        if pend:                                                   # confirmation bar after a rejection
            j,dr,kind,ext,line = pend; pend=None
            ok = (cl>o and cl>line) if dr>0 else (cl<o and cl<line)
            if ok: out.append((i,dr,kind,min(ext,l) if dr>0 else max(ext,h)))
        prev = C[i-1]
        for side,line in ((+1,hi),(-1,lo)):
            inside_dir = -side                                     # trade direction back into the range
            # strong close back inside after closing outside
            if (prev-line)*side>0 and (cl-line)*side<0 and abs(cl-o)>=c.fat*rng:
                a=i; ext = h if side>0 else l
                k=i-1
                if (H[k]-0 if side>0 else -L[k])>(ext if side>0 else -ext): ext = H[k] if side>0 else L[k]
                out.append((i,inside_dir,'consolidation',ext)); continue
            # rejection from inside
            touch = (h>=line-tol) if side>0 else (l<=line+tol)
            w = (h-max(o,cl))/rng if side>0 else (min(o,cl)-l)/rng
            if touch and (cl-line)*side<0 and w>=c.wick: pend=(i,inside_dir,'consolidation',h if side>0 else l,line)
            # rejection from outside, after a break: breakout retest
            touch2 = (l<=line+tol) if side>0 else (h>=line-tol)
            w2 = (min(o,cl)-l)/rng if side>0 else (h-max(o,cl))/rng
            if touch2 and (cl-line)*side>0 and (prev-line)*side>0 and w2>=c.wick: pend=(i,side,'breakout',l if side>0 else h,line)
    return out

def walk(o,h,l,c,path,dr):
    if path=='mid': return (o,h,l,c) if h-o<=o-l else (o,l,h,c)
    good,bad = (h,l) if dr>0 else (l,h)
    return (o,bad,good,c) if path=='worst' else (o,good,bad,c)

def manage(A,i,dr,entry,risk,target,last,c):
    """Walk bars after entry. Returns exit price, index, reason, best open points."""
    O,H,L,C = A[:4]; stop=entry-dr*risk; trig,to = LOCK[c.minis]; locked=False; mfe=0.
    for k in range(i,last):
        pts=walk(O[k],H[k],L[k],C[k],c.path,dr); p=pts[0]
        if (p-stop)*dr<=0: return p-dr*c.slip,k,'lock' if locked else 'stop',mfe    # gapped through
        for q in pts[1:]:
            if (q-p)*dr<0:
                if (q-stop)*dr<=0: return stop-dr*c.slip,k,'lock' if locked else 'stop',mfe
            else:
                mfe=max(mfe,(min(q*dr,target*dr)-entry*dr))
                if (q-target)*dr>=0: return target,k,'target',mfe
                if c.lock and not locked and (q-entry)*dr>=trig: stop=entry+dr*to; locked=True
            p=q
    k=last-1; return C[k]-dr*c.slip,k,'time',mfe

def run(ns,A,c,sig=None):
    O,H,L,C,t,m = A; lo_r,hi_r = BAND[c.minis]; tr=[]; funnel=dict(signals=0,early=0,too_wide=0,unfilled=0,taken=0)
    for n in ns:
        cnt=0; free=n['i0']; last = n['flat'] if c.exit_at=='day' else n['end']
        for (i,dr,kind,ext) in (sig[n['date']] if sig else signals(n,A,c)):
            if i<free or cnt>=c.max_trades or i+1>=last: continue
            funnel['signals']+=1
            if c.early and m[i]>=1080 and m[i]+5<1170 and not (kind=='breakout' and n['bias']==dr): funnel['early']+=1; continue
            stop_px = ext-dr*c.room; e=C[i]; need=(e-stop_px)*dr; j=i+1
            if c.entry=='fixed': entry=e+dr*c.slip; risk=hi_r
            elif need<=hi_r-c.slip: entry=e+dr*c.slip; risk=max(need+c.slip,lo_r)
            elif c.entry=='fits': funnel['too_wide']+=1; continue
            else:                                                  # limit where the wick stop costs exactly the maximum
                entry=stop_px+dr*hi_r; risk=hi_r; j=None
                for k in range(i+1,min(i+1+c.wait_bars,n['end'])):
                    if (L[k]<entry-TICK/2 if dr>0 else H[k]>entry+TICK/2): j=k; break
                if j is None: funnel['unfilled']+=1; continue
            tgt=entry+dr*c.rr*risk
            if kind=='consolidation' and c.cons_target=='line':
                opp=n['hi'] if dr>0 else n['lo']
                if (opp-entry)*dr>risk: tgt=min(tgt*dr,opp*dr)*dr
            if c.entry=='limit' and j!=i+1 or (c.entry=='limit' and need>hi_r-c.slip):
                # the fill bar itself: only the part after the fill counts; assume the adverse extreme can still come
                if (L[j]-(entry-risk) if dr>0 else (entry+risk)-H[j])<=0:
                    x,k,why,mfe = entry-dr*risk-dr*c.slip,j,'stop',0.
                else: x,k,why,mfe = manage(A,j+1,dr,entry,risk,tgt,last,c)
            else: x,k,why,mfe = manage(A,j,dr,entry,risk,tgt,last,c)
            pts=(x-entry)*dr; usd=pts*PT*c.minis-c.comm*c.minis
            tr.append(dict(date=n['date'],bias=n['bias'],kind=kind,dir=dr,ei=j if c.entry=='limit' else i,entry_t=int(t[j]) if c.entry=='limit' and need>hi_r-c.slip else int(t[i])+300,entry=entry,risk=risk,target=tgt,exit=x,exit_t=int(t[k]),why=why,mfe=mfe*PT*c.minis,usd=usd,R=usd/(risk*PT*c.minis),hi=n['hi'],lo=n['lo'],ext=ext))
            cnt+=1; free=k+1; funnel['taken']+=1
    return pd.DataFrame(tr),funnel

def stats(T,nn):
    if not len(T): return dict(n=0)
    w=T.usd>0; eq=T.usd.cumsum(); dd=(eq.cummax().clip(lower=0)-eq).max(); s=mx=0
    for x in T.usd: s=s+1 if x<0 else 0; mx=max(mx,s)
    return dict(n=len(T),per_night=round(len(T)/nn,2),win=round(w.mean()*100,1),target=int((T.why=='target').sum()),lock=int((T.why=='lock').sum()),stop=int((T.why=='stop').sum()),time=int((T.why=='time').sum()),avgR=round(T.R.mean(),3),usd=round(T.usd.sum()),dd=round(dd),streak=mx,pf=round(T.usd[w].sum()/max(1,-T.usd[~w].sum()),2))
