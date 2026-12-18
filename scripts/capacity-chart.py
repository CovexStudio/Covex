#!/usr/bin/env python3
"""Render the observed latency and throughput in docs/capacity/local.json. Standard library only."""
import json
import math
from pathlib import Path
from xml.sax.saxutils import escape

DIRECTORY = Path(__file__).resolve().parents[1] / 'docs' / 'capacity'
data = json.loads((DIRECTORY / 'local.json').read_text())
rows = data['stages']
if len(rows) < 3 or any(r['count'] != r['success'] for r in rows):
    raise ValueError('Check failed requests and update chart notes before rendering')
total = sum(r['count'] for r in rows)
svg = ['''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1060 700" role="img" aria-labelledby="title description">
<title id="title">Covex local read capacity</title>
<desc id="description">Measured median and tail response times and successful reads per second, by synchronized client count. Full figures appear in the report table.</desc>
<rect width="1060" height="700" fill="#0b1621" rx="18"/>
<g font-family="Inter,DejaVu Sans,sans-serif">''']


def text(x, y, value, size=14, color='#b6c8d8', align='start', weight=400):
    svg.append(f'<text x="{x}" y="{y}" text-anchor="{align}" font-size="{size}" fill="{color}" '
               f'font-weight="{weight}">{escape(value)}</text>')


def rule(y):
    svg.append(f'<path d="M92 {y}H1008" stroke="#284151" stroke-width="1"/>')


def x(i):
    return round(142 + i * (812 / (len(rows)-1)), 1)


def latency(ms):
    return round(406 - (math.log10(ms) - low) * (270/(high-low)), 2)


low = min(0, math.floor(math.log10(min(r['p50'] for r in rows))))
high = max(1, math.log10(max(r['p99'] for r in rows))+.2)
text(38, 48, 'Covex   /   Concurrent API reads', 27, '#eaf3fa', weight=700)
text(38, 78, f"Isolated release build   •   {total:,} validated responses   •   {data['tables']['events']:,} history records", 15)
text(38, 115, 'RESPONSE TIME    /    milliseconds, log scale', 14, '#eaf3fa', weight=600)
for power in range(low, math.floor(high) + 1):
    level = 10**power
    y = latency(level)
    rule(y)
    text(79, y+5, f'{level:,}', 13, align='end')
for j, (field, color) in enumerate([('p50','#4ee5c9'),('p95','#f8c763'),('p99','#c39afb')]):
    k = 721+j*96
    svg.append(f'<path d="M{k} 110h26" stroke="{color}" stroke-width="3"/>')
    text(k+34, 115, field, 15, color, weight=600)
    points = [(x(i), latency(r[field])) for i, r in enumerate(rows)]
    svg.append('<polyline fill="none" stroke="'+color+'" stroke-width="2.8" points="' +
               ' '.join(f'{a},{b}' for a,b in points)+'"/>')
    for a,b in points:
        svg.append(f'<circle cx="{a}" cy="{b}" r="3.5" fill="{color}"/>')
text(38, 452, 'THROUGHPUT    /    validated responses per second', 14, '#eaf3fa', weight=600)
rule(601)
top = max(r['successful_rps'] for r in rows)
for i,r in enumerate(rows):
    a = x(i)
    height = round(110*r['successful_rps']/top,1)
    svg.append(f'<rect x="{a-29}" y="{601-height}" width="58" height="{height}" rx="4" fill="#3396ad"/>')
    text(a, 592-height, f"{r['successful_rps']:,.0f}", 14, '#eaf3fa', 'middle', 600)
    text(a, 627, f"{r['clients']:,}", 15, '#eaf3fa', 'middle')
text(548, 664, 'Open HTTP connections per wave    •    48% details, 48% actions, 2% event feed, 2% listings',
     15, '#b6c8d8', 'middle')
svg.append('</g></svg>')
(DIRECTORY / 'reads.svg').write_text('\n'.join(svg)+'\n')
