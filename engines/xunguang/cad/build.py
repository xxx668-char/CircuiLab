"""Build local review geometry and check its STEP and binary STL round trips.

Called by export.js in an isolated working directory. All lengths in mm.
A successful kernel check only certifies the geometric model supplied.
"""
from collections import Counter
from itertools import combinations
from pathlib import Path
import json
import math
import os
import re
import struct
import sys


class Reject(Exception):
    def __init__(self, code, **details):
        self.code, self.details = code, details


def require(condition, code, **details):
    if not condition:
        raise Reject(code, **details)


def bounds(solid):
    b = solid.BoundingBox()
    return (b.xmin, b.ymin, b.zmin, b.xmax, b.ymax, b.zmax)


def extent(p):
    return tuple(v + k * d for k in (-.5, .5) for v, d in zip(p['center'], p['size']))


def delta(a, b):
    return max(abs(x - y) for x, y in zip(a, b))


def build(p, bores):
    name = p['id']
    x, y, z = p['center']
    a, b, h = p['size']
    if p['shape'] == 'box':
        part = cq.Workplane('XY').box(a, b, h)
        if p.get('radius'):
            part = part.edges('|Z').fillet(p['radius'])
        shape = part.val().translate((x, y, z))
    else:
        axis = 'xyz'.index(p['axis'])
        anchor = [x, y, z]
        length = p['size'][axis]
        anchor[axis] -= length / 2
        normal = [0, 0, 0]
        normal[axis] = 1
        shape = cq.Solid.makeCylinder(p['size'][(axis+1) % 3] / 2, length,
                                      tuple(anchor), tuple(normal))

    for bore in bores:
        radius = bore['diameter'] / 2
        cut = cq.Solid.makeCylinder(radius, h + 2, (bore['x'], bore['y'], z-h/2-1))
        before = shape.Volume()
        shape = shape.cut(cut)
        removed = before - shape.Volume()
        require(abs(removed - math.pi * radius**2 * h) < 1e-4, 'CAD_BORE_CLIPPED', target=name)
    require(len(shape.Solids()) == 1 and shape.isValid(), 'CAD_INVALID_SOLID', target=name)
    return shape.Solids()[0]


def preflight(design, parts):
    # Structural checks are independent of the JS metrics.
    q = design['params']
    r, t, s = q['wheelDiameter']/2, q['trackWidth']/2, q['sensorOffset']
    for side, key in [(1, 'left'), (-1, 'right')]:
        w = parts[key+'-wheel']
        require(delta(w['center'], (0, side*t, r)) < 1e-5 and
                delta(w['size'], (r*2, 16, r*2)) < 1e-5 and w['axis'] == 'y',
                'CAD_WHEEL_DATUM', target=key)
    for i, y in enumerate([20, 10, 0, -10, -20], 1):
        k = 'probe-'+str(i)
        require(delta(parts[k]['center'][:2], (s, y)) < 1e-5 and
                abs(extent(parts[k])[2] - 5) < 1e-5, 'CAD_PROBE_DATUM', target=k)
    for p in parts.values():
        require(re.fullmatch(r'[a-z0-9-]+', p['id']), 'CAD_BAD_ID')
        require(extent(p)[2] > -1e-5, 'CAD_GROUND_CLIP', target=p['id'])
    def through(x, y, ids):
        for pid in ids:
            require(any(h['part'] == pid and abs(h['x']-x) < 1e-5 and
                        abs(h['y']-y) < 1e-5 and abs(h['diameter']-3.3) < 1e-5
                        for h in design['holes']), 'CAD_HOLE_ALIGNMENT', target=pid)
    for side, key in [(1, 'left'), (-1, 'right')]:
        through(s, side*28, ('plate','array','sensor-post-'+key[0]))
        for x in [-11,11]:
            through(x, side*(t-30), ('plate',key+'-mount'))
    through(-91, 0, ('plate','cast-post'))
    require(len(parts) == len(design['parts']) and len(parts) > 0, 'CAD_DUPLICATE')
    for h in design['holes']:
        require(h['part'] in parts, 'CAD_UNKNOWN_BORE')
    for pid, holes in ((key,[h for h in design['holes'] if h['part']==key]) for key in parts):
        for h in holes:
            min_x, min_y, _, max_x, max_y, _ = extent(parts[pid])
            cx, cy = h['x'], h['y']
            web = min(cx-min_x, max_x-cx, cy-min_y, max_y-cy) - h['diameter']/2
            require(web > 1 - 1e-6, 'CAD_BORE_EDGE', target=pid)
        for a,b in combinations(holes,2):
            web = math.hypot(a['x']-b['x'], a['y']-b['y']) - (a['diameter']+b['diameter'])/2
            require(web > 1 - 1e-6, 'CAD_BORE_WEB', target=pid)


def check_assembly(shapes):
    boxes = {k:bounds(v) for k,v in shapes.items()}
    narrow = 0
    for x,y in combinations(shapes, 2):
        a,b = boxes[x], boxes[y]
        if min(min(a[i+3],b[i+3])-max(a[i],b[i]) for i in range(3)) > 1e-5:
            volume = shapes[x].intersect(shapes[y]).Volume()
            narrow += 1
            require(volume < 1e-5, 'CAD_INTERSECTION', target=[x,y], volumeMm3=volume)
    distances = [shapes['plate'].distance(shapes[k+'-wheel']) for k in ('left','right')]
    require(min(distances) >= 4.99, 'CAD_WHEEL_CLEARANCE', mm=min(distances))
    return {'id':'interference','ok':True,'pairCount':len(shapes)*(len(shapes)-1)//2,
            'kernelIntersections':narrow,'minWheelGapMm':round(min(distances),5)}


def check_step(path, shapes, parts, bores):
    reread = [s for obj in cq.importers.importStep(str(path), unit='MM').vals() for s in obj.Solids()]
    require(len(reread)==len(shapes), 'CAD_STEP_COUNT', actual=len(reread), required=len(shapes))
    available = [(bounds(s),s) for s in reread]
    max_d = 0
    max_v = 0
    checked = 0
    for key, geom in shapes.items():
        reference = extent(parts[key])
        i = min(range(len(available)),key=lambda i:delta(available[i][0],reference))
        bb, part = available.pop(i)
        d = delta(bb, reference)
        v = abs(part.Volume() / geom.Volume() - 1)
        require(part.isValid() and d < 1e-4 and v < 1e-5, 'CAD_STEP_BODY', target=key, mm=d)
        max_d, max_v = max(max_d,d), max(max_v,v)
        for h in bores[key]:
            x,y,z = h['x'],h['y'],parts[key]['center'][2]
            radius = h['diameter']/2
            for dx,dy in [(1,0),(-1,0),(0,1),(0,-1)]:
                def at(dr):
                    return part.isInside((x + (radius+dr)*dx,y+(radius+dr)*dy,z))
                require(not at(-.01) and at(.01),'CAD_STEP_HOLE',target=key)
            checked += 1
    return {'id':'step','ok':True,'solids':len(reread),'checkedHoles':checked,
            'maxExtentErrorMm':max_d,'maxRelativeVolumeError':max_v}


def check_stl(path, geom):
    data = Path(path).read_bytes()
    triangles, = struct.unpack_from('<I',data,80)
    require(len(data) == 84+50*triangles and triangles > 3, 'CAD_STL_SIZE')
    edges = Counter()
    points = set()
    volume = 0
    for tri in struct.iter_unpack('<12fH', memoryview(data)[84:]):
        a,b,c = tri[3:6],tri[6:9],tri[9:12]
        require(all(map(math.isfinite,a+b+c)), 'CAD_STL_COORD')
        u,v,w = (b[1]*c[2]-b[2]*c[1],b[2]*c[0]-b[0]*c[2],b[0]*c[1]-b[1]*c[0])
        volume += (a[0]*u+a[1]*v+a[2]*w) / 6
        points.update((a,b,c))
        edges.update(((a,b),(b,c),(c,a)))
    require(all(a!=b and n==1 and edges[b,a]==1 for (a,b),n in edges.items()),'CAD_STL_OPEN')
    bbox=tuple(f(c) for f in (min,max) for c in zip(*points))
    error = abs(volume/geom.Volume()-1)
    require(error < .005 and delta(bbox, bounds(geom)) < .05, 'CAD_STL_DIMENSIONS', target=path)
    return {'id':'stl','ok':True,'file':path,'triangles':triangles,
            'watertight':True,'relativeVolumeError':error}


def run():
    design=json.loads(Path('geometry.json').read_text(encoding='utf8'))
    require(design['ok'] and design['unit']=='mm', 'CAD_INVALID_PLAN')
    parts={p['id']:p for p in design['parts']}
    preflight(design, parts)
    bores={key:[h for h in design['holes'] if h['part']==key] for key in parts}
    shapes={key:build(p,bores[key]) for key,p in parts.items()}
    checks=[{'id':'solid','ok':True,'count':len(parts)},check_assembly(shapes)]
    doc=cq.Assembly(name='XunGuang_Review_mm')
    for key, solid in shapes.items():
        color=parts[key]['color']
        rgb=[int(color[i:i+2],16)/255 for i in (1,3,5)]
        doc.add(solid,name=key,color=cq.Color(*rgb))
    step='review.step'
    doc.export(step,exportType='STEP',unit='MM')
    checks.append(check_step(step,shapes,parts,bores))
    for key, name in [('plate','deck-review.stl'),('sensor-post-l','sensor-post-review.stl')]:
        part=shapes[key]
        # Put STL lower faces at zero while keeping the STEP coordinate frame.
        part=part.translate((0,0,-bounds(part)[2]))
        require(part.exportStl(name,tolerance=.01,angularTolerance=.12,relative=False,parallel=False),
                'CAD_STL_WRITE',target=name)
        checks.append(check_stl(name,part))
    return {'ok':True,'unit':'mm','fabricationReady':False,'kernel':'CadQuery '+cq.__version__,
            'checks':checks,'files':[step,'deck-review.stl','sensor-post-review.stl']}


if __name__=='__main__':
    try:
        import cadquery as cq
        result=run()
    except Reject as e:
        result={'ok':False,'code':e.code,**e.details}
    except (ImportError,ModuleNotFoundError):
        result={'ok':False,'code':'CAD_MISSING_ENGINE'}
    except Exception as exc:
        if os.environ.get('XG_CAD_DEBUG')=='1':
            raise
        result={'ok':False,'code':'CAD_KERNEL_ERROR','type':type(exc).__name__}
    print(json.dumps(result, allow_nan=False))
    sys.exit(0 if result['ok'] else 1)
