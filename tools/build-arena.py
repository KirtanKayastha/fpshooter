"""Export the complete ResoForge Blender 2.79 scene without executing Blender data.

Offline dependency: Python 3.11 with blender-asset-tracer==1.23. Run
`python tools/build-arena.py`; `--inspect` inventories the source without writing.
"""

import argparse
from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import struct
import tempfile
from zipfile import ZipFile

from blender_asset_tracer import blendfile
from blender_asset_tracer.blendfile.iterators import listbase


ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = ROOT / "3d/lowpoly-fps-tdm-game-map-by-resoforge (1).zip"
MEMBER = "source/map.blend"
SOURCE_SHA256 = "6a2458281a15599f01e29f38dc9b71c91e17b8003876dbb7efcadf8877ff98a5"
OUTPUT = ROOT / "public/models/arena.glb"
VEC3 = struct.Struct('<3f')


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
    mesh: str
    matrix: list
    points: list
    faces: list
    box: list


def records(block, field, fmt):
    raw, stride = block.raw_data(), block.dna_type.size
    offset = block.abs_offset(field)[0] - block.file_offset
    return [struct.unpack_from(fmt, raw, offset + stride*i) for i in range(block.count)]


def name(block):
    return block.id_name[2:].decode()


def material(mat):
    slots = []
    for i in range(18):  # Blender 2.79 MAX_MTEX
        slot = mat.get_pointer((b'mtex', i))
        if slot and (tex := slot.get_pointer(b'tex')):
            slots.append(name(tex))
            if not (mat[b'septex'] & (1 << i)) and (tex[b'type'] or tex[b'use_nodes']):
                raise ValueError(f'Unexpected active texture {name(tex)} on {name(mat)}')
    if mat[b'use_nodes']:
        raise ValueError(f'Unexpected node material: {name(mat)}')
    return {
        'name': name(mat),
        'pbrMetallicRoughness': {
            'baseColorFactor': [mat[k] for k in (b'r', b'g', b'b', b'alpha')],
            'metallicFactor': 0,
            'roughnessFactor': (2 / (mat[b'har'] + 2)) ** .25,
        },
        'extensions': {'KHR_materials_specular': {
            'specularFactor': mat[b'spec'], 'specularColorFactor': [mat[k] for k in (b'specr', b'specg', b'specb')],
        }},
        'extras': {'blenderDiffuseIntensity': mat[b'ref'], 'blenderSpecularHardness': mat[b'har'],
                   'blenderTextureSlots': slots},
    }


def read_pieces(source, inspect):
    materials = {name(m): material(m) for m in source.code_index[b'MA']}
    scene, = source.code_index[b'SC']
    objects = (base.get_pointer(b'object') for base in listbase(scene.get_pointer((b'base', b'first'))))
    pieces = {}
    for obj in sorted(objects, key=name):
        mesh = obj.get_pointer(b'data')
        if not mesh or mesh.code != b'ME':
            continue
        matrix = obj[b'obmat']
        pts = [world(p, matrix) for p in records(mesh.get_pointer(b'mvert'), b'co', '<3f')]
        loops = [v[0] for v in records(mesh.get_pointer(b'mloop'), b'v', '<I')]
        mats = [name(m) for m in mesh.iter_array_of_pointers(b'mat', mesh[b'totcol'])]
        flags = obj.get_pointer(b'matbits')
        if (flags and any(flags.raw_data()[:len(mats)])) or mesh[b'mtpoly'] or obj[(b'modifiers', b'first')]:
            raise ValueError(f'Unexpected object material override, textured faces or modifiers on {name(obj)}')
        mirrored = sum(matrix[k] * (matrix[4+(k+1)%3]*matrix[8+(k+2)%3] - matrix[4+(k+2)%3]*matrix[8+(k+1)%3]) for k in range(3)) < 0
        faces = []
        for first, count, slot, flag in records(mesh.get_pointer(b'mpoly'), b'loopstart', '<iihB'):
            if flag & 1:  # ME_SMOOTH; absent glTF NORMAL means flat shading, as authored here.
                raise ValueError(f'Unexpected smooth shading on {name(obj)}')
            face = loops[first:first+count]
            faces.append((face[::-1] if mirrored else face, mats[slot]))
        box = bounds(pts)
        pieces[name(obj)] = Piece(name(mesh), matrix, pts, faces, box)
        if inspect:
            print(name(obj), name(mesh), len(pts), len(faces), box, mats)
    return materials, pieces


def scene_frame(pieces):
    floor, top = pieces['Plane'].box
    if floor[1] != top[1]:
        raise ValueError('Expected the authored Plane to be level')
    # Ground-floor doorway at the middle of the room's +Z facade, not a window sill.
    room, lintels = pieces['room'], []
    for face, _ in room.faces:
        polygon = [room.points[i] for i in face]
        lo, hi = bounds(polygon)
        if (lo[0] < 0 < hi[0] and lo[2] < .9 < hi[2] and lo[1] > floor[1]
                and hi[1] - lo[1] < 1e-6 and surface(polygon)[1] < 0):
            lintels.append(lo[1])
    height = min(lintels) - floor[1]
    # A 2.10 m opening leaves 30 cm of clearance for a 1.80 m standing player.
    scale = round(2.10 / height, 6)
    lo, hi = bounds([p for piece in pieces.values() for p in piece.box])
    origin = [(lo[0]+hi[0])/2, floor[1], (lo[2]+hi[2])/2]
    return origin, scale, height


def write_glb(materials, pieces, provenance, output):
    origin, scale, height = scene_frame(pieces)
    provenance.update({'originYUp': origin, 'metersPerBlenderUnit': scale,
                       'scaleReference': {'object': 'room', 'feature': '+Z ground-floor doorway',
                                          'sourceHeight': height, 'meters': 2.10}})
    slots = {key: i for i, key in enumerate(materials)}
    indices = [[] for _ in materials]
    vertices, objects = [], []
    for key, piece in pieces.items():
        first = len(vertices)
        pts = [VEC3.unpack(VEC3.pack(*((v-o)*scale for v,o in zip(p, origin)))) for p in piece.points]
        vertices.extend(pts)  # One POSITION per source vertex, still in source mesh vertex order.
        starts = [len(batch) for batch in indices]
        for face, mat in piece.faces:
            batch = indices[slots[mat]]
            for tri in triangles(piece.points, face):
                if any(surface([pts[i] for i in tri])):
                    batch.extend(first+i for i in tri)
        ranges = [{'primitive': i, 'firstIndex': start, 'indexCount': len(batch)-start}
                  for i, (batch, start) in enumerate(zip(indices, starts)) if len(batch) != start]
        if not ranges:
            raise ValueError(f'No triangles from scene object {key}')
        objects.append({'name': key, 'mesh': piece.mesh, 'blenderMatrix': piece.matrix,
                        'firstVertex': first, 'vertexCount': len(pts), 'polygonCount': len(piece.faces), 'ranges': ranges})

    lo, hi = bounds(vertices)
    data = bytearray(b''.join(VEC3.pack(*p) for p in vertices))
    views = [{'buffer': 0, 'byteOffset': 0, 'byteLength': len(data), 'target': 34962}]
    accessors = [{'bufferView': 0, 'componentType': 5126, 'count': len(vertices), 'type': 'VEC3', 'min': lo, 'max': hi}]
    primitives = []
    fmt, component = ('H', 5123) if len(vertices) <= 65535 else ('I', 5125)
    for i, batch in enumerate(indices):
        raw = struct.pack(f'<{len(batch)}{fmt}', *batch)
        views.append({'buffer': 0, 'byteOffset': len(data), 'byteLength': len(raw), 'target': 34963})
        data.extend(raw)
        data.extend(b'\0' * (-len(data) % 4))
        accessors.append({'bufferView': len(views)-1, 'componentType': component, 'count': len(batch), 'type': 'SCALAR'})
        primitives.append({'attributes': {'POSITION': 0}, 'indices': len(accessors)-1, 'material': i, 'mode': 4})

    doc = {'asset': {'version': '2.0', 'generator': 'tools/build-arena.py', 'extras': provenance},
           'scene': 0, 'scenes': [{'name': provenance['scene'], 'nodes': [0]}], 'nodes': [{'name': 'Arena', 'mesh': 0}],
           'meshes': [{'name': 'Arena', 'primitives': primitives, 'extras': {'sourceObjects': objects}}],
           'materials': list(materials.values()), 'extensionsUsed': ['KHR_materials_specular'],
           'accessors': accessors, 'bufferViews': views, 'buffers': [{'byteLength': len(data)}]}
    meta = json.dumps(doc, separators=(',', ':'), allow_nan=False).encode('ascii')
    meta += b' ' * (-len(meta) % 4)
    size = 28 + len(meta) + len(data)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(struct.pack('<4sIII4s', b'glTF', 2, size, len(meta), b'JSON') + meta
                       + struct.pack('<I4s', len(data), b'BIN\0') + data)
    print(f'{output.name}: {size:,} bytes, {len(objects)} objects, {len(vertices):,} vertices, '
          f'{sum(map(len, indices))//3:,} triangles, {len(primitives)} material batches')
    print(f'{scale:g} m/Blender unit; world bounds: {lo} .. {hi}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--inspect', action='store_true', help='inventory the source scene')
    parser.add_argument('--output', type=Path, default=OUTPUT, help='destination GLB (default: public/models/arena.glb)')
    args = parser.parse_args()
    with open_source() as source:
        materials, pieces = read_pieces(source, args.inspect)
        provenance = {'archive': ARCHIVE.relative_to(ROOT).as_posix(), 'source': MEMBER, 'sha256': SOURCE_SHA256,
                      'blenderVersion': source.header.version, 'scene': name(source.code_index[b'SC'][0]),
                      'blenderTextures': [{'name': name(t), 'type': t[b'type']} for t in source.code_index[b'TE']],
                      'blenderImages': [{'name': name(i), 'type': i[b'type']} for i in source.code_index[b'IM']]}
    if args.inspect:
        print('Materials:', json.dumps(list(materials.values()), indent=2))
        print('Source:', provenance, 'origin/scale/door height:', scene_frame(pieces))
    else:
        write_glb(materials, pieces, provenance, args.output)
