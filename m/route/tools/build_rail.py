#!/usr/bin/env python3
"""札幌の地下鉄(3路線)・JR(函館本線/千歳線/札沼線)の「目安ダイヤ」rail.json を作る。
駅の位置＝OpenStreetMap（tools/rail_stops_osm.json）。
時刻は公式ダイヤではなく、一定間隔(headway)で走る前提の目安：区間所要＝距離×1.15÷速度＋停車。
使い方: python3 build_rail.py  →  ../rail.json
"""
import json, math, os
here = os.path.dirname(os.path.abspath(__file__))
src = json.load(open(os.path.join(here, 'rail_stops_osm.json')))   # [{name,ref,la,lo,sub,op}]

def hav(a, b):
    R = 6371000; p = math.pi / 180
    x = math.sin((b[0]-a[0])*p/2)**2 + math.cos(a[0]*p)*math.cos(b[0]*p)*math.sin((b[1]-a[1])*p/2)**2
    return 2*R*math.asin(math.sqrt(x))

sub = {s['ref']: s for s in src if s['sub']}
jr = {}
for s in src:
    if not s['sub']:
        jr.setdefault(s['name'], s)

def codes(prefix, n): return [f'{prefix}{i:02d}' for i in range(1, n+1)]
LINES = [
  # key, 表示名, 駅リスト(コード or JR駅名), 種別, 平均分速m, 停車分, 間隔分, 始発, 終電(分)
  ('N', '地下鉄南北線', [sub[c] for c in codes('N', 16)], 'sub', 480, 0.6, 6, 5*60+50, 24*60),
  ('T', '地下鉄東西線', [sub[c] for c in codes('T', 19)], 'sub', 480, 0.6, 6, 5*60+50, 24*60),
  ('H', '地下鉄東豊線', [sub[c] for c in codes('H', 14)], 'sub', 480, 0.6, 7, 5*60+50, 24*60),
  ('JH', 'JR函館本線', [jr[n] for n in ['星置','稲穂','手稲','稲積公園','発寒','発寒中央','琴似','桑園','札幌','苗穂','白石','厚別','森林公園','大麻','野幌','高砂','江別']], 'jr', 600, 0.7, 12, 5*60+30, 24*60),
  ('JC', 'JR千歳線', [jr[n] for n in ['札幌','苗穂','白石','平和','新札幌','上野幌','北広島']], 'jr', 650, 0.7, 15, 5*60+40, 24*60),
  ('JG', 'JR学園都市線', [jr[n] for n in ['桑園','八軒','新川','新琴似','太平','百合が原','篠路','拓北','あいの里教育大','あいの里公園','ロイズタウン','太美']], 'jr', 560, 0.7, 20, 5*60+40, 24*60),
]
stops = []; idx = {}
def sid(s, kind):
    k = (s['name'], kind, s.get('ref') if kind == 'sub' else '')
    if k not in idx:
        idx[k] = len(stops)
        stops.append([s['name'] + ('(地下鉄)' if kind == 'sub' else '(JR)'), round(s['la'], 5), round(s['lo'], 5)])
    return idx[k]

pats = []
for key, nm, sts, kind, mpm, dwell, hw, t0, t1 in LINES:
    for direction in (0, 1):
        seq = sts if direction == 0 else list(reversed(sts))
        ids = [sid(s, kind) for s in seq]
        o = [0]; cum = [0.0]; dist = 0.0
        for a, b in zip(seq, seq[1:]):
            d = hav((a['la'], a['lo']), (b['la'], b['lo'])) * 1.15
            dist += d
            o.append(round(o[-1] + d/mpm + dwell))
            cum.append(round(dist))
        trips = list(range(t0 + (hw//2 if direction else 0), t1, hw))
        pats.append({'k': key, 'n': nm, 'h': seq[-1]['name'], 'kind': kind, 's': ids, 'o': o, 'c': cum, 'hw': hw,
                     't': [[1000, t] for t in trips] + [[1001, t] for t in trips]})
json.dump({'stops': stops, 'pat': pats,
           'src': '駅位置=OpenStreetMap。時刻は公式ダイヤではなく、間隔運転を仮定した目安（地下鉄6〜7分・JR12〜20分ごと）'},
          open(os.path.join(here, '..', 'rail.json'), 'w'), ensure_ascii=False, separators=(',', ':'))
print('stops', len(stops), 'pats', len(pats), 'trips', sum(len(p['t']) for p in pats))
