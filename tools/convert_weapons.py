"""Rebuild public/models/weapons.glb from the supplied OBJ ZIP (Python 3.11, stdlib only).

The Blender 2.76 exports use flat faces and named material regions, but every
MTL Kd is the same gray. Bake a curated palette instead of loading 21 materials.
No source archive is extracted, edited, served, or needed at runtime.
"""

import argparse
import json
import struct
from pathlib import Path
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
PALETTE = {
    'LightWood': 'af754c', 'DarkWood': '70452e', 'Black': '353c43',
    'Barrels': '58636d', 'Barrel': '58636d', 'Metal': '78858e',
    'DarkMetal': '505b66', 'Green': '71825b', 'Trigger': '747d83', 'Magazine': '465149',
}
# Local -Z flash coordinate; measured OBJ receiver-top (Y, Z) for the shared attachments.
FITS = {'Rifle': (-.64, .57, 1.62), 'SniperRifle': (-.82, .395, 1.66), 'Shotgun': (-.72, .514, -1.75)}


def color_bytes(hex_rgb):
    srgb = [c / 255 for c in bytes.fromhex(hex_rgb)]
    return tuple(round(255 * (v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4)) for v in srgb)


def triangulate(ids, points, normal):
    # Project onto the dominant face plane; a fan would cut across concave OBJ n-gons.
    axis = max(range(3), key=lambda i: abs(normal[i]))
    uv = [(p[(axis + 1) % 3], p[(axis + 2) % 3]) for p in (points[i] for i in ids)]
    ring = list(range(len(ids)))
    sign = 1 if sum(a[0] * b[1] - a[1] * b[0] for a, b in zip(uv, uv[1:] + uv[:1])) > 0 else -1

    def turn(i, j, k):
        a, b, c = uv[i], uv[j], uv[k]
        return sign * ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))

    while len(ring) > 2:
        for n, j in enumerate(ring):
            i, k = ring[n - 1], ring[(n + 1) % len(ring)]
            area = turn(i, j, k)
            if abs(area) <= 1e-12:
                break
            if area > 0 and not any(min(turn(i, j, p), turn(j, k, p), turn(k, i, p)) >= -1e-12
                                    for p in ring if p not in (i, j, k)):
                yield (ids[i], ids[j], ids[k])
                break
        else:
            raise ValueError(f'Cannot triangulate face {ids}')
        ring.pop(n)


def source_meshes(archive, name):
    def lines(suffix):
        return archive.read(f'OBJ/{name}.{suffix}').decode('ascii').splitlines()

    regions = {line.split()[1] for line in lines('mtl') if line.startswith('newmtl ')}
    points, normals, body, scope = [], [], [], []
    material = None
    for line in lines('obj'):
        row = line.split()
        if not row:
            continue
        if row[0] == 'v':
            points.append(tuple(map(float, row[1:])))
        elif row[0] == 'vn':
            normals.append(tuple(map(float, row[1:])))
        elif row[0] == 'usemtl':
            material = row[1]
            if material not in regions:
                raise ValueError(f'{name}: undefined MTL region {material}')
        elif row[0] == 'f' and not material.startswith('Bullet'):
            corners = [token.split('/') for token in row[1:]]
            ids = [int(v[0]) - 1 for v in corners]
            # Vertices 1..242 are the disconnected fixed optic in this particular export.
            target = scope if name == 'SniperRifle' and max(ids) < 242 else body
            for tri in triangulate(ids, points, normals[int(corners[0][-1]) - 1]):
                target.append((material, tri))

    used = {i for _, tri in body for i in tri}
    front = min(points[i][2] for i in used)
    rear = max(points[i][2] for i in used)
    tip = [points[i] for i in used if points[i][2] < front + .00001]
    cx, cy = [(min(p[k] for p in tip) + max(p[k] for p in tip)) / 2 for k in (0, 1)]
    flash_z, mount_y, mount_z = FITS[name]
    scale = (.245 - flash_z) / (rear - front)

    def transform(i):
        x, y, z = points[i]
        return ((x - cx) * scale, .075 + (y - mount_y) * scale, flash_z + (z - front) * scale)

    mount = [0, .075, round(flash_z + (mount_z - front) * scale, 6)]
    tip_y = round(.075 + (cy - mount_y) * scale, 6)
    extras = {'muzzle': [0, tip_y, flash_z], 'mount': mount}
    if name == 'Shotgun':
        extras['sightY'] = round(max(transform(i)[1] for i in used), 6)
    yield name, transform, body, extras
    if scope:
        yield 'Scope2x', lambda i: tuple(a - b for a, b in zip(transform(i), mount)), scope, {}


def convert(source, destination):
    data = bytearray()
    gltf = {
        'asset': {'version': '2.0', 'generator': 'tools/convert_weapons.py'},
        'scene': 0, 'scenes': [{'nodes': []}], 'nodes': [], 'meshes': [], 'bufferViews': [], 'accessors': [],
        'materials': [{'name': 'MattePalette', 'pbrMetallicRoughness': {'roughnessFactor': .72, 'metallicFactor': .12}}],
    }

    def accessor(raw, target, component_type, count, shape, **fields):
        data.extend(b'\0' * (-len(data) % 4))
        vi = len(gltf['bufferViews'])
        gltf['bufferViews'].append({'buffer': 0, 'byteOffset': len(data), 'byteLength': len(raw), 'target': target})
        data.extend(raw)
        ai = len(gltf['accessors'])
        gltf['accessors'].append({'bufferView': vi, 'componentType': component_type, 'count': count, 'type': shape, **fields})
        return ai

    with ZipFile(source) as archive:
        for source_name in FITS:
            for name, transform, triangles, extras in source_meshes(archive, source_name):
                lookup, xyz, rgb, indices, seen = {}, [], [], [], set()
                for region, tri in triangles:
                    positions = [struct.unpack('<3f', struct.pack('<3f', *transform(i))) for i in tri]
                    key = tuple(sorted(positions))
                    if key in seen or len(set(positions)) != 3:
                        continue
                    seen.add(key)
                    color = color_bytes(PALETTE[region])
                    for p in positions:
                        if (p, color) not in lookup:
                            lookup[p, color] = len(xyz)
                            xyz.append(p)
                            rgb.append(bytes((*color, 255)))
                        indices.append(lookup[p, color])
                pos = accessor(b''.join(struct.pack('<3f', *p) for p in xyz), 34962, 5126, len(xyz), 'VEC3',
                               min=list(map(min, zip(*xyz))), max=list(map(max, zip(*xyz))))
                col = accessor(b''.join(rgb), 34962, 5121, len(xyz), 'VEC4', normalized=True)
                ind = accessor(struct.pack(f'<{len(indices)}H', *indices), 34963, 5123, len(indices), 'SCALAR')
                node = len(gltf['nodes'])
                gltf['scenes'][0]['nodes'].append(node)
                gltf['nodes'].append({'name': name, 'mesh': node, 'extras': extras})
                # The exports have s off throughout. Omitting NORMAL requests flat triangle normals in core glTF.
                gltf['meshes'].append({'name': name, 'primitives': [{'attributes': {'POSITION': pos, 'COLOR_0': col},
                                                                      'indices': ind, 'material': 0}]})
                print(f'{name:12} {len(xyz):4} vertices, {len(indices) // 3:4} triangles, 1 draw; {extras}')

    data.extend(b'\0' * (-len(data) % 4))
    gltf['buffers'] = [{'byteLength': len(data)}]
    doc = json.dumps(gltf, separators=(',', ':'), allow_nan=False).encode('ascii')
    doc += b' ' * (-len(doc) % 4)
    blob = (struct.pack('<4sII', b'glTF', 2, 28 + len(doc) + len(data)) + struct.pack('<I4s', len(doc), b'JSON')
            + doc + struct.pack('<I4s', len(data), b'BIN\0') + data)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(blob)
    print(f'{destination}: {len(blob):,} bytes; one self-contained GLB')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, default=ROOT / '3d' / 'OBJ-20261130T065458Z-1-001.zip')
    parser.add_argument('--out', type=Path, default=ROOT / 'public' / 'models' / 'weapons.glb')
    args = parser.parse_args()
    convert(args.source, args.out)
