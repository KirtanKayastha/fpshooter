"""Convert ResoForge's supplied map.blend. Never runs Blender, scripts, or drivers.

Offline: Python 3.11, blender-asset-tracer==1.23, and the project's Node executable.
Run `python tools/build-arena.py` from any directory. `--inspect` inventories the source.
"""

import argparse
from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import json
import math
from pathlib import Path
import struct
import subprocess
import tempfile
from zipfile import ZipFile

from blender_asset_tracer import blendfile


ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = ROOT / "3d/lowpoly-fps-tdm-game-map-by-resoforge (1).zip"
MEMBER = "source/map.blend"
SOURCE_SHA256 = "6a2458281a15599f01e29f38dc9b71c91e17b8003876dbb7efcadf8877ff98a5"
OUTPUT = ROOT / "public/models/arena.glb"
WALL_H = 6


@contextmanager
def open_source():
    with ZipFile(ARCHIVE) as archive:
        entry = archive.getinfo(MEMBER)
        if entry.file_size != 4005884:
            raise ValueError("Unexpected source .blend size")
        data = archive.read(entry)
    if hashlib.sha256(data).hexdigest() != SOURCE_SHA256:
        raise ValueError("Unexpected source .blend digest")
    scratch = Path(tempfile.gettempdir()) / "kilo"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=scratch) as directory:
        path = Path(directory) / "map.blend"
        path.write_bytes(data)
        with blendfile.BlendFile(path, mode='rb') as source:
            yield source


def world(point, matrix):
    x, y, z = [matrix[i] * point[0] + matrix[4+i] * point[1] + matrix[8+i] * point[2] + matrix[12+i]
               for i in range(3)]
    return x, z, -y  # Blender Z-up -> glTF Y-up, retaining handedness.


def bounds(points):
    return [tuple(f(axis) for axis in zip(*points)) for f in (min, max)]


def surface(points):
    # Newell normal also handles quads with a collinear first edge.
    return tuple(sum((a[(k+1) % 3] - b[(k+1) % 3]) * (a[(k+2) % 3] + b[(k+2) % 3])
                     for a, b in zip(points, points[1:] + points[:1])) for k in range(3))


def triangles(points, face):
    if len(face) <= 3:
        return [face]
    normal = surface([points[i] for i in face])
    axis = max(range(3), key=lambda k: abs(normal[k]))
    lo, hi = bounds([points[i] for i in face])
    if abs(normal[axis]) < 1e-6 * max(b-a for a,b in zip(lo,hi))**2:
        return []  # The source vehicle contains folded, effectively zero-area n-gons.
    u, v = (axis+1) % 3, (axis+2) % 3
    sign = 1 if normal[axis] >= 0 else -1

    def turn(a, b, c):
        a, b, c = points[a], points[b], points[c]
        return sign * ((b[u]-a[u])*(c[v]-a[v]) - (b[v]-a[v])*(c[u]-a[u]))

    if all(turn(face[j-1], face[j], face[(j+1) % len(face)]) >= -1e-12 for j in range(len(face))):
        return [(face[0], face[j], face[j+1]) for j in range(1, len(face)-1)]
    # The warehouse windows and the small vehicles also use concave n-gons.
    ring, out = list(face), []
    while len(ring) > 3:
        for j, b in enumerate(ring):
            a, c = ring[j-1], ring[(j+1) % len(ring)]
            if turn(a, b, c) <= 1e-12:
                continue
            if any(turn(a,b,p) >= -1e-12 and turn(b,c,p) >= -1e-12 and turn(c,a,p) >= -1e-12
                   for p in ring if p not in (a,b,c)):
                continue
            out.append((a,b,c))
            del ring[j]
            break
        else:
            raise ValueError('Cannot triangulate source polygon')
    return out + [ring]


@dataclass
class Piece:
    points: list
    faces: list
    box: list


def records(block, field, fmt):
    raw, stride = block.raw_data(), block.dna_type.size
    offset = block.abs_offset(field)[0] - block.file_offset
    return [struct.unpack_from(fmt, raw, offset + stride*i) for i in range(block.count)]


def read_pieces(source, inspect):
    palette, pieces = {}, {}
    for mat in source.code_index[b'MA']:
        palette[mat.id_name[2:].decode()] = tuple(mat[k] for k in (b'r', b'g', b'b'))
    if inspect:
        print('Blender', source.header.version, {k.decode(): len(source.code_index[k]) for k in (b'OB', b'ME', b'MA', b'IM', b'TX', b'LI')})
        print('Linear diffuse palette:', {k: tuple(round(c, 4) for c in v) for k,v in palette.items()})
    for obj in source.code_index[b'OB']:
        mesh = obj.get_pointer(b'data')
        if not mesh or mesh.code != b'ME':
            continue
        name, matrix = obj.id_name[2:].decode(), obj[b'obmat']
        pts = [world(p, matrix) for p in records(mesh.get_pointer(b'mvert'), b'co', '<3f')]
        loops = [v[0] for v in records(mesh.get_pointer(b'mloop'), b'v', '<I')]
        mats = [m.id_name[2:].decode() for m in mesh.iter_array_of_pointers(b'mat', mesh[b'totcol'])]
        mirrored = sum(matrix[k] * (matrix[4+(k+1)%3]*matrix[8+(k+2)%3] - matrix[4+(k+2)%3]*matrix[8+(k+1)%3]) for k in range(3)) < 0
        faces = []
        for first, count, slot in records(mesh.get_pointer(b'mpoly'), b'loopstart', '<iih'):
            face = loops[first:first+count]
            faces.append((face[::-1] if mirrored else face, mats[slot]))
        box = bounds(pts)
        pieces[name] = Piece(pts, faces, box)
        if inspect:
            print(name, len(pts), len(faces), [tuple(round(v,3) for v in p) for p in box], mats)
    return palette, pieces


class Batch:
    def __init__(self, name, palette, extras):
        self.name, self.palette, self.extras = name, palette, extras
        self.vertices, self.indices, self.lookup = [], [], {}

    def face(self, points, color):
        color = tuple(max(0, min(255, round(v*255))) for v in color)
        face = []
        for point in points:
            vertex = (tuple(round(v, 5) for v in point), color)
            i = self.lookup.get(vertex)
            if i is None:
                i = self.lookup[vertex] = len(self.vertices)
                self.vertices.append(vertex)
            face.append(i)
        for a,b,c in triangles(points, list(range(len(points)))):
            if len({face[a],face[b],face[c]}) == 3:
                self.indices.extend((face[a],face[b],face[c]))

    def add(self, piece, transform, replace=None, fit=False, inset=0):
        pts = [transform(*p) for p in piece.points]
        lo, hi = bounds(pts)
        tags = {}
        if fit:
            # Pull recessed panels close to the physics hull, but keep their in-plane
            # outline. Share the deformed vertices with their bevels to keep a closed mesh.
            for face, _ in piece.faces:
                polygon = [pts[i] for i in face]
                n = surface(polygon)
                k = max(range(3), key=lambda j: abs(n[j]))
                edge = hi[k] if n[k] > 0 else lo[k]
                if abs(n[k]) < .85 * math.hypot(*n) or max(abs(p[k]-edge) for p in polygon) > .18*(hi[k]-lo[k]):
                    continue
                for i in face:
                    tags[i,k] = edge
            deformed = [list(p) for p in pts]
            for (i,k), edge in tags.items():
                delta = pts[i][k]-edge
                deformed[i][k] = edge + delta / (1 + abs(delta)/.022)
        for face, key in piece.faces:
            polygon = [pts[i] for i in face]
            color = self.palette[(replace or {}).get(key, key)]
            if inset:
                # Keep the source cube's exact silhouette, recess only the panel
                # interiors. A uniformly shrunk box leaves daylight at corners.
                n = surface(polygon)
                k = max(range(3), key=lambda j: abs(n[j]))
                mid = [(a+b)/2 for a,b in zip(lo,hi)]
                inner = [tuple(v-math.copysign(inset,n[k]) if j==k else v+(mid[j]-v)*.015
                               for j,v in enumerate(p)) for p in polygon]
                for j,p in enumerate(polygon):
                    self.face([polygon[j-1], p, inner[j], inner[j-1]], color)
                polygon = inner
            if fit:
                # Preserve the shaded recesses of the original die-stamped cargo faces.
                n = surface(polygon)
                k = max(range(3), key=lambda j: abs(n[j]))
                edge = hi[k] if n[k] > 0 else lo[k]
                recess = abs(sum(p[k] for p in polygon)/len(polygon)-edge)/(hi[k]-lo[k])
                color = tuple(c * (1 - .32 * min(1, 12*recess)) for c in color)
                polygon = [deformed[i] for i in face]
            self.face(polygon, color)

    def compact(self, half):
        # Remove collapsed triangles, unused vertices and exterior faces that
        # point away from every playable (or overhead menu) camera position.
        indices, vertices, remap = [], [], {}
        for i in range(0, len(self.indices), 3):
            tri = self.indices[i:i+3]
            points = [self.vertices[j][0] for j in tri]
            n = surface(points)
            if math.hypot(*n) < 1e-8:
                continue
            corner = (half if n[0]>0 else -half, 100 if n[1]>0 else -.1, half if n[2]>0 else -half)
            if self.name == 'Yard' and sum(n[k]*(corner[k]-points[0][k]) for k in range(3)) < -1e-6:
                continue
            for j in tri:
                if j not in remap:
                    remap[j] = len(vertices)
                    vertices.append(self.vertices[j])
                indices.append(remap[j])
        self.indices, self.vertices = indices, vertices


def turn(x, y, z, side):
    return ((x,y,z), (-z,y,x), (-x,y,-z), (z,y,-x))[side]


def build_yard(pieces, palette, half):
    yard = Batch('Yard', palette, {'half': half, 'wallHeight': WALL_H})
    yard.add(pieces['Plane'], lambda x,y,z: (x*35, y, z*18), {'plane':'apron'})
    for bottom, top, mat in [(0,.34,'A'), (.34,4.65,'barier'), (4.65,5.55,'5'), (5.55,WALL_H,'A')]:
        yard.add(pieces['floors'], lambda x,y,z: (x*half/4, bottom + y*(top-bottom)/2, z*half/8), {'5': mat})

    # Keep the original multi-level facilities and their grouped upper-deck cargo,
    # not their walk-through interiors, in view beyond the four opaque inside faces.
    def facility(names, pivot, target, scale, side):
        def transform(x, y, z):
            t = turn((x-pivot[0])*scale, (y-pivot[1])*scale, (z-pivot[2])*scale, side)
            return tuple(a+b for a,b in zip(t,target))
        for name in names:
            p = pieces[name]
            if name.startswith(('Box','BigBox','miniBox','Barrel')):
                # The millimetre bevel loops on cargo outside the fence are
                # subpixel. Cluster those vertices but retain the original faces,
                # eight-sided barrel profiles, painted bands and outer bounds.
                a,b = p.box
                def coarse(*coords):
                    return transform(*(lo+round((v-lo)/(hi-lo)*8)*(hi-lo)/8 for v,lo,hi in zip(coords,a,b)))
                yard.add(p, coarse)
            else:
                yard.add(p, transform)

    cargo = [n for n in pieces if n.startswith(('Box','BigBox','miniBox','Barrel'))]
    aft = [n for n in cargo if pieces[n].box[0][1] > 1.03 and pieces[n].box[0][2] > 6.1]
    fore = [n for n in cargo if pieces[n].box[0][1] > 1.03 and pieces[n].box[1][2] < -6.1 and pieces[n].box[1][0] < .2]
    central = [n for n in cargo if .98 < pieces[n].box[0][1] < 1.45 and -1.42 < pieces[n].box[0][2] < 1.0 and pieces[n].box[1][2] <= 1.01]
    facility(['Cube.004', *aft], (0,-.05,6.12), (0,0,half+1.3), 6.2, 0)
    facility(['Cube.016', *fore], (-1.94,-.05,-6.12), (-19.7,0,-half-1.3), 4.9, 0)
    facility(['room', *central], (.9,0,1), (9.2,0,-half-1.8), 5.7, 0)
    facility(['Cube.016', *fore], (-1.94,-.05,-6.12), (-half-1.9,0,-7), 6.5, 3)
    # A second container stack and one of the source's red/blue low-poly vehicles
    # mark the open end of the shorter loading dock.
    for x, y, key, scale in [(6,0,'Cube.005',7.5), (19,0,'Cube.005',5.5), (19,4.4,'Cube.005',5.5), (6,6,'Cube.007',3.8)]:
        p = pieces[key]
        a,b = p.box
        facility([key], ((a[0]+b[0])/2, a[1], (a[2]+b[2])/2), (half+4.6,y,x-12), scale, 1)

    # Baked, flush yard paint provides a depth cue on the author's plain asphalt.
    for side in range(4):
        def rect(u, v, w, h, color, floor=False):
            corners = [(u,v), (u+w,v), (u+w,v+h), (u,v+h)]
            if floor:
                pts = [turn(x,.012,-z,side) for x,z in corners]
            else:
                pts = [turn(x,z,-half+.012,side) for x,z in corners]
            yard.face(pts, color)

        for j in range(-2,3):
            rect(j*half/3-.035,.38,.07,4.22, palette['A'])
        for j in (-1,1):
            rect(j*(half-2.8)/2-(half-6)/2,half-2.8,half-6,.095,(.14,.135,.108),True)
        for j in range(-3,4):
            rect(j*7.6-.34,half-2.6,.68,.12,(.13,.123,.092),True)
        for k in range(5, 26, 4):
            rect(-.055, k, .11, 1.35, (.095,.090,.071), True)
        for j in (-1,1):
            rect(j*11.5-.06,half-1.95,.12,3.2,(.14,.135,.108),True)
        # Four numbered loading sectors; the digits are paint, never colliders.
        segments = [(0,2,.75,.12),(.64,1.08,.12,.92),(.64,.12,.12,.9),(0,0,.75,.12),
                    (0,.12,.12,.9),(0,1.08,.12,.92),(0,1,.75,.12)]
        for digit, mask in enumerate(('abcdef', ('bc','abdeg','abcdg','bcfg')[side])):
            for i,(u,v,w,h) in enumerate(segments):
                if 'abcdefg'[i] in mask:
                    rect(2.2+digit*1.04+u,1.18+v,w,h,palette['A'])
    return yard


def build_layout(pieces, palette, map_id, layout):
    batch = Batch('Layout'+map_id, palette, {'layout': layout})
    for index,(x,z,width,depth,height) in enumerate(layout):
        def cargo(key, cx,cz,w,d,h, bottom=0, rotate=False, replace=None, inset=0):
            p = pieces[key]
            a, b = p.box
            def transform(u,v,t):
                u = (u-a[0])/(b[0]-a[0])-.5
                t = (t-a[2])/(b[2]-a[2])-.5
                if rotate:
                    u,t = -t,u
                return cx+u*w, bottom+(v-a[1])/(b[1]-a[1])*h, cz+t*d
            batch.add(p, transform, replace, fit=not inset, inset=inset)

        # The die-stamped cases and adjoining rack bays have intentional grooves.
        # A recessed, closed wall from the source seals even their shared seams.
        long = max(width,depth) / min(width,depth) > 2
        framed = long and x+z < 0
        cargo('Cube', x,z,width,depth,height, replace={'1':'dock' if framed else 'A'}, inset=.032)
        if framed:
            cargo('Cube.004', x,z,width,depth,height,rotate=depth>width)
        elif long:
            n = max(2, round(max(width,depth)/2.7))
            for i in range(n):
                t = (i+.5)/n-.5
                if width > depth:
                    cargo('Cube.005', x+t*width,z,width/n,depth,height)
                else:
                    cargo('Cube.005', x,z+t*depth,width,depth/n,height,rotate=True)
        elif height > 3:
            cargo('BigBox', x,z,width,depth,height/2)
            cargo('BigBox.007', x,z,width,depth,height/2,height/2)
        elif width >= 5:
            for i in (-1,1):
                for j in (-1,1):
                    cargo('BigBox.007' if i==j else 'BigBox', x+i*width/4,z+j*depth/4,width/2,depth/2,height)
        else:
            key = ('Box' if index % 3 else 'BigBox.007') if height < 1.5 else ('BigBox' if x<0 else 'BigBox.007')
            cargo(key, x,z,width,depth,height)

        # Project the stationary blocker in the key light's direction. These
        # flush paint/shadow polygons never participate in collision or raycasts.
        l, r, n, s = x-width/2, x+width/2, z-depth/2, z+depth/2
        dx, dz = height*30/48, -height*24/48
        shadow = [(l,n), (l,s), (r,s), (r+dx,s+dz), (r+dx,n+dz), (l+dx,n+dz)]
        batch.face([(u,.007,v) for u,v in shadow], palette['shade'])
        def paint(u, v, w, d):
            batch.face([(u,.015,v+d), (u+w,.015,v+d), (u+w,.015,v), (u,.015,v)], palette['stripe'])
        for u, su in [(l-.45,1), (r+.45,-1)]:
            for v, sv in [(n-.45,1), (s+.45,-1)]:
                arm = .82 if long or width>=5 else .45
                paint(min(u,u+su*arm),v-.046,arm,.092)
                paint(u-.046,min(v,v+sv*arm),.092,arm)
    return batch


def write_glb(batches):
    doc = {'asset': {'version': '2.0', 'generator': 'tools/build-arena.py',
                     'extras': {'source': 'ResoForge / '+MEMBER, 'sha256': SOURCE_SHA256}},
           'scene': 0, 'scenes': [{'nodes': list(range(len(batches)))}], 'nodes': [], 'meshes': [],
           'materials': [{'name': 'ResoForge_Paint', 'pbrMetallicRoughness': {'metallicFactor': 0, 'roughnessFactor': .88}}],
           'bufferViews': [], 'accessors': [], 'buffers': []}
    data = bytearray()
    for i, batch in enumerate(batches):
        vs, ind = batch.vertices, batch.indices
        at, v, a = len(data), len(doc['bufferViews']), len(doc['accessors'])
        assert len(vs) < 65536
        for p,c in vs:
            data.extend(struct.pack('<3f4B', *p,*c,255))
        doc['bufferViews'].append({'buffer':0, 'byteOffset':at, 'byteLength':len(vs)*16, 'byteStride':16, 'target':34962})
        lo, hi = bounds([p for p,_ in vs])
        doc['accessors'].extend([{'bufferView':v,'componentType':5126,'count':len(vs),'type':'VEC3','min':lo,'max':hi},
                                 {'bufferView':v,'byteOffset':12,'componentType':5121,'normalized':True,'count':len(vs),'type':'VEC4'},
                                 {'bufferView':v+1,'componentType':5123,'count':len(ind),'type':'SCALAR'}])
        doc['bufferViews'].append({'buffer':0,'byteOffset':len(data),'byteLength':2*len(ind),'target':34963})
        data.extend(struct.pack('<'+'H'*len(ind), *ind))
        data.extend(b'\0'*(-len(data)%4))
        doc['nodes'].append({'name':batch.name,'mesh':i,'extras':batch.extras})
        doc['meshes'].append({'name':batch.name,'primitives':[{'attributes':{'POSITION':a,'COLOR_0':a+1},'indices':a+2,'material':0}]})
        print(f'{batch.name}: {len(vs):,} indexed vertices, {len(ind)//3:,} triangles, 1 draw')
    doc['buffers'].append({'byteLength':len(data)})
    meta = json.dumps(doc,separators=(',',':')).encode('ascii')
    meta += b' '*(-len(meta)%4)
    size = 28+len(meta)+len(data)
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_bytes(struct.pack('<4sIII4s',b'glTF',2,size,len(meta),b'JSON') + meta + struct.pack('<I4s',len(data),b'BIN\0') + data)
    print(f'{OUTPUT.name}: {size:,} bytes')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--inspect', action='store_true', help='inventory the source scene')
    args = parser.parse_args()
    with open_source() as source:
        palette, pieces = read_pieces(source, args.inspect)
    if not args.inspect:
        config = json.loads(subprocess.check_output(['node', '-p', "JSON.stringify(require('./public/js/arena.js'))"], cwd=ROOT))
        def mix(a,b,t):
            return tuple(x+(y-x)*t for x,y in zip(palette[a],palette[b]))
        palette['apron'] = mix('plane','A',.13)
        palette['shade'] = tuple(c*.39 for c in palette['apron'])
        palette['stripe'] = mix('apron','3',.28)
        palette['dock'] = mix('A','blue',.52)
        batches = [build_yard(pieces, palette, config['HALF'])]
        batches += [build_layout(pieces, palette, key, layout) for key,layout in config['MAP_LAYOUTS'].items()]
        for batch in batches:
            batch.compact(config['HALF'])
        write_glb(batches)
