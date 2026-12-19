#!/usr/bin/env python3
"""Check both private SQL/HTTP runs and render the comparison using only measured values."""
import json
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / 'docs/capacity'


def check(ok, label):
    if not ok:
        raise ValueError('Invalid or incomplete comparison: '+label)


def read(name, mode):
    run = json.loads((OUT/name).read_text())
    check(run['activity_mode']==mode and run['seed']==2000, 'workload')
    check(len(run['stages'])==5 and len(run['boots'])==2, 'restart')
    for s, w, r in zip(run['stages'], [1,4,8,8,4], [1,2,4,4,2]):
        check((s['writers'],s['readers'])==(w,r) and len(s['samples'])==32, 'stage')
        check(s['timings_ms']['http']['n']==16*r, 'read count')
        check(s['attempts']==s['timings_ms']['listing']['n']==80*w, 'offer count')
        check(s['conflicts']==20*(w-1) and s['listings']==60*w+20, 'listing keys')
        check(s['event_rows']==s['listings']+s['extra_events'], 'activity count')
        check(0<=s['extra_events']<=s['conflicts'], 'activity excess')
        if mode=='serialized':
            check(s['extra_events']==0,'duplicate activity')
    for n,key in ((3,'pre_restart'),(5,'final')):
        group = run['stages'][:n]
        check(run[key]['listings']==run[key]['distinct_events']==sum(s['listings'] for s in group),
              key+' unique rows')
        check(run[key]['events']==sum(s['event_rows'] for s in group),key+' events')
    return run


def chart(old, new):
    # The two panels have separate, zero-based scales. Label every bar for accessibility.
    pairs = list(zip(old['stages'],new['stages']))
    parts = ['<svg xmlns="http://www.w3.org/2000/svg" width="930" height="416" viewBox="0 0 930 416" role="img" aria-labelledby="title description">',
             '<title id="title">Repeated activity and completion time across five controlled stages</title>',
             '<desc id="description">Comparison of the earlier activity query and the serialized recheck. The local API restarted before stage four. Values appear in the report tables.</desc>',
             '<rect width="930" height="416" fill="#10151b"/>',
             '<g font-family="system-ui, sans-serif" fill="#eef5f7" font-size="15">']
    def text(x,y,value,weight=400):
        parts.append(f'<text x="{x}" y="{y}" font-weight="{weight}">{value}</text>')
    colors = ['#d4a165','#48e7c9']
    for i, label in enumerate(['Previous SQL','Serialized recheck']):
        x = 25+i*180
        parts.append(f'<rect x="{x}" y="22" width="18" height="10" fill="{colors[i]}"/>')
        text(x+26,32,label)
    text(25,72,'Writer count',600)
    text(184,72,'Excess activity rows',600)
    text(531,72,'Activity SQL p95, milliseconds',600)
    for i,(before,after) in enumerate(pairs):
        y = 93+i*62
        if i==3:
            parts.append(f'<path d="M25 {y-10}H900" stroke="#718291" stroke-dasharray="4 6"/>')
        text(25,y+23,str(after['writers'])+(' after restart' if i==3 else ''))
    for x,metric in [(184,lambda s:s['extra_events']),
                     (531,lambda s:s['timings_ms']['event_check_and_insert']['p95'])]:
        scale = max(1,max(metric(s) for pair in pairs for s in pair))
        for i,pair in enumerate(pairs):
            for j,s in enumerate(pair):
                y = 93+i*62+j*20
                value = metric(s)
                width = round(250*value/scale,2)
                parts.append(f'<rect x="{x}" y="{y}" height="12" width="{width}" fill="{colors[j]}"/>')
                text(x+width+9,y+12,value)
    parts.append('</g></svg>')
    return '\n'.join(parts)+'\n'


if __name__=='__main__':
    old = read('writes-legacy.json','legacy')
    new = read('writes.json','serialized')
    for key in ('binary_sha256','postgres','cpu_count','nice'):
        check(old[key]==new[key],key)
    for run in (old,new):
        for s in run['stages']:
            times = [' / '.join(str(s['timings_ms'][k][p]) for p in ('p50','p95','p99'))
                     for k in ('listing','event_check_and_insert','http')]
            print('|', ' | '.join(map(str,[run['activity_mode'],s['stage'],s['writers'],s['extra_events'],*times])),'|')
    (OUT/'writes.svg').write_text(chart(old,new))
