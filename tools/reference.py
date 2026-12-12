"""Offline reference implementation for synthetic device data and market sessions."""
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
import json
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
def read(path):
    return json.loads((ROOT / path).read_text(encoding="utf-8"))
CAL = read("config/calendar.json")
SYM = read("config/symbols.json")
UTC = timezone.utc
def z(t):
    return t.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
def day_kind(m,d):
    if d.year not in CAL["years"]:
        return None
    return d.weekday()<5 and str(d) not in CAL[m]["closed"]
def fmt_time(d,t,tz):
    return z(datetime.combine(d,datetime.strptime(t,"%H:%M").time(),tz))
def session(m,stamp):
    tz=ZoneInfo(CAL[m]["tz"])
    now=stamp.astimezone(tz)
    d=now.date()
    valid=day_kind(m,d)
    out=dict(day=str(d),phase="unknown",next_event="unknown",next_at=None)
    if valid is None:
        return out
    times=([("09:00","pre","open"),("11:30","open","break"),("12:30","break","resume"),("15:30","open","close")]
           if m=="JP" else [("09:30","pre","open"),(CAL[m]["early"].get(str(d),"16:00"),"open","close")])
    if valid:
        for t,phase,event in times:
            if now.strftime("%H:%M")<t:
                return dict(day=str(d),phase=phase,next_event=event,next_at=fmt_time(d,t,tz))
    out["phase"]="post" if valid else "closed"
    for i in range(1,15):
        nx=d+timedelta(days=i)
        flag=day_kind(m,nx)
        if flag is None:
            break
        if flag:
            out.update(next_event="open",next_at=fmt_time(nx,times[0][0],tz))
            break
    return out
def focus(jp,us):
    if us=="open": return "GSPC"
    if jp in ("open","break","post"): return "N225"
    if jp=="pre": return "SOX"
    return "GSPC"
def bp(x,p):
    return int((Decimal(x-p)*10000/p).quantize(Decimal(1),rounding=ROUND_HALF_UP))
def scenes():
    # Each instant produces reproducible, synthetic quotes.
    samples=[("morning","2026-12-10T22:45:00Z"),("tokyo","2026-12-11T01:15:00Z"),
             ("lunch","2026-12-11T02:50:00Z"),("partial","2026-12-11T04:45:00Z"),
             ("us","2026-12-11T15:30:00Z"),("weekend","2026-12-12T01:00:00Z")]
    for seq,(name,at) in enumerate(samples,1):
        now=datetime.fromisoformat(at.replace("Z","+00:00"))
        j,u=session("JP",now),session("US",now)
        a=focus(j["phase"],u["phase"])
        extra=name=="us"
        qs=[]
        for i,s in enumerate(SYM[:10 if extra else 7]):
            m=s["market"]
            fx=m=="FX"
            jp=m=="JP"
            reg=j if jp else u
            d=date.fromisoformat(reg["day"])
            delayed=(fx and name!="weekend") or (not fx and s["id"]!="TOPX" and reg["phase"] in ("open","break"))
            if fx: d=now.date()-timedelta(days=1)
            elif reg["phase"]!="post": d-=timedelta(days=1)
            days=[]
            while len(days)<5:
                if (d.weekday()<5 if fx else day_kind(m,d)): days.insert(0,str(d))
                d-=timedelta(days=1)
            base=[52000,3300,6800,22000,8100,19,157,47000,25000,16000][i]*10000
            vs=[base+(k-2)*base//250 for k in (1,5,2,0,3)]
            if i%2: vs=vs[::-1]
            series=[dict(d=day,c=val) for day,val in zip(days,vs)]
            if delayed:
                stamp=now-timedelta(minutes=1 if fx else 15)
                if name=="lunch" and jp: stamp=stamp.replace(minute=30)
                trading_day=str(stamp.astimezone(UTC if fx else ZoneInfo(CAL[m]["tz"])).date())
                p=vs[-1]; x=p+(seq+i+1)*base//1000*(1 if i%2==0 else -1)
            else:
                stamp=None; trading_day=days[-1]
                p,x=vs[-2:]
            q=dict(id=s["id"],kind="delayed" if delayed else "daily",source="fixture",
                   quality="ok",day=trading_day,as_of=z(stamp) if delayed else None,
                   fetched_at=z(now-timedelta(seconds=15)),price_e4=x,prev_e4=p,change_bp=bp(x,p),series=series)
            if name=="partial" and i==0:
                q.update(quality="stale",as_of="2026-12-11T01:15:00Z",fetched_at="2026-12-11T01:30:00Z")
            if name=="partial" and i==5:
                q.update(quality="missing",source="none",kind="missing",day=None,as_of=None,fetched_at=None,
                         price_e4=None,prev_e4=None,change_bp=None,series=[])
            qs.append(q)
        yield name,dict(version=1,mode="replay",seq=seq,generated_at=at,calendar=CAL["edition"],jp=j,us=u,
                        focus=a,extra_us=extra,poll_s=(30 if j["phase"]=="open" or u["phase"]=="open"
                            else 60 if j["phase"] in ("pre","break","post") else 300),quotes=qs)
if __name__=="__main__":
    for name,board in scenes():
        (ROOT/"fixtures"/"board"/(name+".json")).write_text(json.dumps(board,separators=(",",":"))+"\n",encoding="utf-8")
