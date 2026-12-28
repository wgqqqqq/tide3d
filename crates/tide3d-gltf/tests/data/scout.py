"""Build Scout, Tide3D's original, forward-facing articulated survey robot."""
import json
import struct
from math import radians, sin, cos
from pathlib import Path

binary = bytearray()
views, accessors, nodes, bind, animations, primitives = [], [], [], [], [], []
parts = {}


def accessor(data, shape, integer=False, bounds=False):
    binary.extend(b'\0' * (-len(binary) % 4))
    layout = struct.Struct('<' + ('H' if integer else 'f') * len(data[0]))
    views.append(dict(buffer=0, byteOffset=len(binary), byteLength=layout.size * len(data)))
    for row in data:
        binary.extend(layout.pack(*row))
    a = dict(bufferView=len(views) - 1, componentType=5123 if integer else 5126,
             count=len(data), type=shape)
    if bounds:
        a.update(min=list(map(min, zip(*data))), max=list(map(max, zip(*data))))
    accessors.append(a)
    return len(accessors) - 1


def joint(name, parent, x, y, z=0):
    pos = [x, y, z]
    local = pos
    if parent is not None:
        nodes[parent].setdefault('children', []).append(len(nodes))
        local = [a - b for a, b in zip(pos, bind[parent])]
    nodes.append(dict(name=name, translation=local))
    bind.append(pos)
    return len(bind) - 1


def box(bone, color, pos, size):
    positions, normals, joints, indices = parts.setdefault(color, ([], [], [], []))
    for axis in range(3):
        for sign in [-1, 1]:
            i = len(positions)
            for u, v in [(-1, -1), (1, -1), (1, 1), (-1, 1)]:
                d = [0, 0, 0]
                d[axis], d[(axis + 1) % 3], d[(axis + 2) % 3] = sign, u * sign, v
                positions.append([x + w * t / 2 for x, w, t in zip(pos, size, d)])
                normals.append([sign if k == axis else 0 for k in range(3)])
                joints.append((bone, 0, 0, 0))
            indices.extend((i + j,) for j in (0, 1, 2, 2, 3, 0))


dark, amber, ivory, light = '142032', 'FF9017', 'E7EFE9', '28F4EA'
root = joint('Pelvis', None, 0, .81)
body = joint('Chest', root, 0, 1)
head = joint('Head', body, 0, 1.44)
box(root, dark, [0, .91, 0], [.39, .33, .27])
box(body, ivory, [0, 1.2, 0], [.51, .38, .32])
box(body, amber, [0, 1.29, .02], [.53, .15, .33])
box(body, dark, [0, 1.22, .19], [.23, .13, .03])
box(body, light, [0, 1.22, .21], [.16, .04, .02])
box(body, amber, [0, 1.14, -.2], [.37, .44, .16])
box(body, dark, [0, 1.42, 0], [.24, .14, .23])
box(head, amber, [0, 1.64, 0], [.62, .35, .41])
box(head, dark, [0, 1.62, .11], [.56, .24, .28])
box(head, dark, [.21, 1.85, -.06], [.03, .12, .03])
box(head, light, [.21, 1.93, -.06], [.07, .07, .07])
limbs = []
for side, prefix in [(1, 'Left'), (-1, 'Right')]:
    box(head, light, [side * .127, 1.62, .255], [.073, .108, .024])
    box(head, ivory, [side * .32, 1.63, -.03], [.066, .2, .19])
    a, b = side * .15, side * .39
    hip = joint(prefix + 'Hip', root, a, .81)
    knee = joint(prefix + 'Knee', hip, a, .44)
    shoulder = joint(prefix + 'Shoulder', body, b, 1.28)
    elbow = joint(prefix + 'Elbow', shoulder, b, .99)
    limbs.append((hip, knee, shoulder, elbow))
    box(hip, dark, [a, .62, 0], [.14, .42, .14])
    box(hip, ivory, [a, .63, 0], [.194, .2, .21])
    box(knee, amber, [a, .296, 0], [.2, .274, .23])
    box(knee, dark, [a, .127, .05], [.23, .2, .32])
    box(knee, ivory, [a, .055, .05], [.234, .11, .345])
    box(body, dark, [b * .74, 1.28, 0], [.17, .105, .13])
    box(shoulder, dark, [b, 1.13, 0], [.13, .38, .15])
    box(shoulder, amber, [b, 1.25, 0], [.203, .19, .23])
    box(elbow, ivory, [b, .86, 0], [.18, .215, .21])
    box(elbow, dark, [b, .71, .016], [.153, .14, .17])


def clip(name, duration, bob):
    times = accessor([(duration * i / 4,) for i in range(5)], 'SCALAR', bounds=True)
    channels, samplers = [], []
    animations.append(dict(name=name, channels=channels, samplers=samplers))

    def track(node, path, values):
        channels.append(dict(sampler=len(samplers), target=dict(node=node, path=path)))
        out = accessor(values, 'VEC4' if path == 'rotation' else 'VEC3')
        samplers.append(dict(input=times, output=out))

    def rotate(node, axis, degrees):
        quats = []
        for d in degrees:
            q = [0, 0, 0, cos(radians(d / 2))]
            q[axis] = sin(radians(d / 2))
            quats.append(q)
        track(node, 'rotation', quats)

    track(root, 'translation', [[0, .81 + dy, 0] for dy in bob])
    return rotate


idle = clip('Idle', 2, [0, .012, .024, .012, 0])
idle(head, 1, [0, 14, 0, -14, 0])
walk = clip('Walk', 1, [0, .02, 0, .02, 0])
for sign, (hip, knee, shoulder, elbow) in zip([1, -1], limbs):
    stride = [sign * d for d in [-28, 0, 28, 0, -28]]
    walk(hip, 0, stride)
    walk(knee, 0, [7, 0, 7, 30, 7] if sign == 1 else [7, 30, 7, 0, 7])
    walk(shoulder, 0, [-d for d in stride])
    walk(elbow, 0, [-13] * 5)
wave = clip('Wave', 1.6, [0, .03, .02, .03, 0])
wave(limbs[0][2], 2, [0, 110, 115, 110, 0])
wave(limbs[0][3], 2, [0, 42, -10, 42, 0])
wave(head, 2, [0, -8, -6, -8, 0])

inverse = accessor([[1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -x, -y, -z, 1]
                    for x, y, z in bind], 'MAT4')
materials = []
for color, (positions, normals, joints, indices) in parts.items():
    rgba = [(c / 255) ** 2.2 for c in bytes.fromhex(color)] + [1]
    materials.append(dict(pbrMetallicRoughness=dict(baseColorFactor=rgba,
                                                    metallicFactor=.15, roughnessFactor=.61)))
    attr = dict(POSITION=accessor(positions, 'VEC3', bounds=True),
                NORMAL=accessor(normals, 'VEC3'),
                JOINTS_0=accessor(joints, 'VEC4', integer=True),
                WEIGHTS_0=accessor([(1, 0, 0, 0)] * len(joints), 'VEC4'))
    primitives.append(dict(attributes=attr, material=len(materials) - 1,
                           indices=accessor(indices, 'SCALAR', integer=True)))

nodes.append(dict(name='Scout', mesh=0, skin=0))
doc = dict(asset=dict(version="2.0", generator="Tide3D Scout"), scene=0,
           scenes=[dict(nodes=[root, len(bind)])], nodes=nodes, animations=animations,
           skins=[dict(joints=list(range(len(bind))), inverseBindMatrices=inverse)],
           meshes=[dict(primitives=primitives)], materials=materials, accessors=accessors,
           bufferViews=views, buffers=[dict(byteLength=len(binary))])
metadata = json.dumps(doc, separators=(',', ':')).encode()
metadata += b' ' * (-len(metadata) % 4)
binary.extend(b'\0' * (-len(binary) % 4))
header = struct.pack('<4sIII4s', b'glTF', 2, 28 + len(metadata) + len(binary), len(metadata), b'JSON')
Path(__file__).with_suffix('.glb').write_bytes(header + metadata + struct.pack('<I4s', len(binary), b'BIN\0') + binary)
