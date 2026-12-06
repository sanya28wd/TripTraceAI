"""Seated people and child seats for the cabin renderer (never labelled).

The front-view test images (SVIRO, the reviewed windscreen-camera frames) and
real taxi footage almost always show a driver and often passengers. Renders
without people taught the detector that any fabric is "clothing" or a bag, so
worn clothes and child seats are added here as unlabelled scene content
(segmentation id 0).

A person is a low-detail mannequin: ellipsoid and capsule parts posed in a
sitting position against the seat back. Outfits include western clothes, the
kandura with ghutra, and the abaya with sheila, as seen in Dubai taxis.

Every builder works in cabin coordinates (metres, +y towards the front of the
car, +z up). Imported only inside Blender (BlenderProc run).
"""
import math

import bmesh
import bpy
from mathutils import Matrix, Vector

import blenderproc as bproc
from procedural_objects import _mat, _two_tone, add_ellipsoid, add_limb, add_slab

SKIN = [(0.6, 0.42, 0.33), (0.5, 0.33, 0.24), (0.36, 0.22, 0.14), (0.25, 0.14, 0.08), (0.15, 0.08, 0.045), (0.07, 0.04, 0.025)]
HAIR = [(0.01, 0.008, 0.006), (0.04, 0.025, 0.012), (0.1, 0.06, 0.03), (0.25, 0.18, 0.1), (0.3, 0.3, 0.3)]
TOPS = {"white": (0.75, 0.75, 0.73), "black": (0.02, 0.02, 0.02), "grey": (0.2, 0.2, 0.2), "navy": (0.02, 0.03, 0.12),
        "light blue": (0.35, 0.5, 0.7), "red": (0.45, 0.03, 0.03), "green": (0.05, 0.2, 0.08), "beige": (0.5, 0.42, 0.3),
        "maroon": (0.2, 0.02, 0.04), "yellow": (0.7, 0.55, 0.08), "pink": (0.7, 0.35, 0.42), "brown": (0.15, 0.08, 0.04)}
BOTTOMS = {"jeans": (0.04, 0.07, 0.16), "black": (0.02, 0.02, 0.02), "khaki": (0.4, 0.33, 0.2), "grey": (0.15, 0.15, 0.16),
           "navy": (0.02, 0.03, 0.1), "brown": (0.1, 0.06, 0.03)}
SHOES = [(0.02, 0.02, 0.02), (0.7, 0.7, 0.7), (0.12, 0.06, 0.03), (0.3, 0.3, 0.3)]


def _fabric(rng, name, colour, pattern=0.15):
    mat = _mat(name, colour, rng.uniform(0.7, 0.95), bump=rng.uniform(0.15, 0.4), bump_scale=rng.uniform(15, 45))
    if rng.random() < pattern:
        other = tuple(min(1.0, c * rng.uniform(0.3, 2.5) + rng.uniform(0, 0.1)) for c in colour)
        _two_tone(mat, other, rng.choice(["checker", "stripes"]), rng.uniform(8, 25))
    return mat


def _to_object(bm, name, mats):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for m in mats:
        mesh.materials.append(m.blender_obj)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    o = bproc.types.MeshObject(obj)
    o.set_cp("category_id", 0)
    o.set_cp("cabin_part", name)
    return o


def _elbow(shoulder, target, a, b, pole):
    """Two-bone IK: elbow and wrist positions for a reach from shoulder towards target."""
    d = target - shoulder
    length = min(max(d.length, abs(a - b) + 1e-3), a + b - 1e-3)
    dn = d.normalized()
    x = (a * a - b * b + length * length) / (2 * length)
    h = math.sqrt(max(a * a - x * x, 0.0))
    p = pole - dn * pole.dot(dn)
    p = p.normalized() if p.length > 1e-6 else Vector((0, 0, -1))
    return shoulder + dn * x + p * h, shoulder + dn * length


def seat_frame(name, x, cushion_top, back_centre, back_thickness, tilt, floor_z):
    """Where a person sits: hip height, the seat back's front face and its recline."""
    n = Vector((0, math.cos(tilt), math.sin(tilt)))  # seat-back front normal (forward and up)
    face = Vector((x, *back_centre)) + n * (back_thickness / 2)
    return {"name": name, "x": x, "hip_z": cushion_top + 0.04, "face": face, "tilt": tilt, "floor_z": floor_z}


def make_person(rng, frame, role, outer, wheel=None, belt=True, outfit=None):
    """A seated person on the seat described by frame. outer is +1/-1, the door side."""
    s = rng.uniform(0.82, 0.92)
    wf, bf = rng.uniform(0.9, 1.15), rng.uniform(0.9, 1.3)  # build: width, belly
    t = frame["tilt"] + math.radians(rng.uniform(-4, 6))
    up = Vector((0, -math.sin(t), math.cos(t)))
    fwd = Vector((0, math.cos(t), math.sin(t)))
    xv = Vector((1, 0, 0))
    hip = Vector((frame["x"] + rng.gauss(0, 0.02), 0, frame["hip_z"]))
    # Slide forward until the back of the chest touches the seat back's face.
    n = Vector((0, math.cos(frame["tilt"]), math.sin(frame["tilt"])))
    hip.y = frame["face"].y + (0.11 * s + rng.uniform(0, 0.03) - (hip.z - frame["face"].z) * n.z) / n.y

    outfit = outfit or rng.choices(["western", "kandura", "abaya"], [0.55, 0.3, 0.15])[0]
    skin_c = rng.choice(SKIN)
    if outfit == "kandura":
        robe = rng.choices([(0.8, 0.8, 0.78), (0.6, 0.55, 0.45), (0.25, 0.25, 0.27), (0.05, 0.07, 0.15)], [0.75, 0.1, 0.1, 0.05])[0]
        top_c = bottom_c = robe
        sleeves, head = "long", rng.choices(["ghutra", "short", "bald"], [0.6, 0.3, 0.1])[0]
    elif outfit == "abaya":
        top_c = bottom_c = (0.012, 0.012, 0.014)
        sleeves, head = "long", rng.choices(["sheila", "long"], [0.9, 0.1])[0]
    else:
        top_name = rng.choice(list(TOPS))
        top_c, bottom_c = TOPS[top_name], BOTTOMS[rng.choice(list(BOTTOMS))]
        sleeves = rng.choice(["short", "long"])
        head = rng.choices(["short", "long", "bald", "cap"], [0.55, 0.25, 0.1, 0.1])[0]
    robe_like = outfit in ("kandura", "abaya")
    top = _fabric(rng, "top", top_c, pattern=0 if robe_like else 0.2)
    bottom = top if robe_like else _fabric(rng, "bottom", bottom_c, pattern=0.05)
    skin = _mat("skin", skin_c, rng.uniform(0.4, 0.6))
    hair = _mat("hair", rng.choice(HAIR), 0.6, bump=0.4, bump_scale=200)
    shoe = _mat("shoe", rng.choice(SHOES), 0.5)
    cover_c = {"ghutra": rng.choice([(0.82, 0.82, 0.8), (0.75, 0.75, 0.73)]), "sheila": (0.012, 0.012, 0.014)}.get(head, rng.choice(list(TOPS.values())))
    cover = _fabric(rng, "headwear", cover_c, pattern=0.3 if head == "ghutra" else 0.0)
    if head == "ghutra" and rng.random() < 0.3:
        _two_tone(cover, (0.5, 0.03, 0.03), "checker", rng.uniform(40, 80))  # red-and-white shemagh
    strap = _mat("belt_strap", (0.02, 0.02, 0.025), 0.7, bump=0.2, bump_scale=900)
    mats = [top, bottom, skin, hair, shoe, cover, strap]
    TOP, BOT, SKN, HAI, SHO, COV, STR = range(7)
    bm = bmesh.new()

    # Torso.
    add_ellipsoid(bm, hip + up * 0.07 * s, (0.17 * s * wf, 0.12 * s, 0.1 * s), BOT)
    add_ellipsoid(bm, hip + up * 0.2 * s + fwd * 0.01, (0.15 * s * wf, 0.1 * s * bf, 0.13 * s), TOP)
    add_ellipsoid(bm, hip + up * 0.37 * s, (0.18 * s * wf, 0.11 * s, 0.15 * s), TOP)
    shoulders = {side: hip + up * 0.47 * s + xv * side * 0.17 * s * wf for side in (-1, 1)}
    for sh in shoulders.values():
        add_ellipsoid(bm, sh, (0.06 * s, 0.06 * s, 0.055 * s), TOP)
    neck0, neck1 = hip + up * 0.5 * s, hip + up * 0.6 * s
    add_limb(bm, neck0, neck1, 0.05 * s, 0.045 * s, COV if head in ("ghutra", "sheila") else SKN)
    # Head, turned a little.
    yaw = Matrix.Rotation(rng.gauss(0, 0.35), 4, "Z") @ Matrix.Rotation(rng.gauss(0, 0.1) - (t - frame["tilt"]), 4, "X")
    hc = hip + up * 0.69 * s + fwd * 0.015
    add_ellipsoid(bm, hc, (0.075 * s, 0.095 * s, 0.11 * s), SKN, rot=yaw)
    face = (yaw @ Vector((0, 1, 0)).to_4d()).to_3d()
    add_ellipsoid(bm, hc + face * 0.09 * s + Vector((0, 0, -0.01)), (0.012 * s, 0.02 * s, 0.025 * s), SKN)  # nose
    back = -face
    if head == "short":
        add_ellipsoid(bm, hc + back * 0.015 + Vector((0, 0, 0.02 * s)), (0.08 * s, 0.098 * s, 0.1 * s), HAI, rot=yaw)
    elif head == "long":
        add_ellipsoid(bm, hc + back * 0.02 + Vector((0, 0, 0.015 * s)), (0.085 * s, 0.1 * s, 0.105 * s), HAI, rot=yaw)
        add_ellipsoid(bm, hc + back * 0.06 * s - up * 0.12 * s, (0.08 * s, 0.04 * s, 0.13 * s), HAI)
    elif head == "cap":
        add_ellipsoid(bm, hc + Vector((0, 0, 0.035 * s)), (0.082 * s, 0.1 * s, 0.085 * s), COV, rot=yaw)
        add_slab(bm, 0.12 * s, 0.07 * s, 0.006, 0.02, COV, centre=hc + face * 0.11 * s + Vector((0, 0, 0.045 * s)))
    elif head in ("ghutra", "sheila"):
        # Cloth over the head, falling behind it onto the shoulders; the face stays bare.
        add_ellipsoid(bm, hc + back * 0.012 + Vector((0, 0, 0.01)), (0.088 * s, 0.103 * s, 0.12 * s), COV, rot=yaw)
        add_ellipsoid(bm, hc + back * 0.05 * s - up * 0.14 * s, (0.15 * s, 0.07 * s, 0.17 * s), COV)
        if head == "ghutra":
            add_limb(bm, hc + Vector((0, 0, 0.09 * s)) - xv * 0.07 * s, hc + Vector((0, 0, 0.09 * s)) + xv * 0.07 * s,
                     0.012, 0.012, HAI, seg=8)  # agal (black cord)

    # Legs: thighs forward along the cushion, shins down to the floor.
    shin_a = math.radians(rng.uniform(5, 28))
    pitch = math.radians(rng.uniform(-12, 2))
    knees = {}
    for side in (-1, 1):
        start = hip + xv * side * 0.09 * s * wf + up * 0.03
        splay = rng.uniform(0, 0.05) * side
        knee = start + Vector((splay, math.cos(pitch), math.sin(pitch))) * 0.44 * s
        knees[side] = knee
        add_limb(bm, start, knee, 0.085 * s, 0.06 * s, BOT)
        foot_z = frame["floor_z"] + 0.06
        shin_len = max((knee.z - foot_z) / math.cos(shin_a), 0.2)
        ankle = knee + Vector((splay * 0.3, math.sin(shin_a), -math.cos(shin_a))) * shin_len
        add_limb(bm, knee, ankle, 0.06 * s if robe_like else 0.055 * s, 0.05 * s if robe_like else 0.04 * s, BOT)
        add_ellipsoid(bm, ankle + Vector((0, 0.06 * s, -0.02)), (0.045 * s, 0.12 * s, 0.04 * s), SHO if not robe_like or rng.random() < 0.5 else SKN)

    # Arms: hands on the wheel (driver), in the lap, or resting on the seat.
    for side in (-1, 1):
        sh = shoulders[side]
        mode = "wheel" if wheel is not None and rng.random() < 0.65 else rng.choice(["lap", "lap", "seat"])
        if mode == "wheel":
            target = Vector(wheel) + xv * side * rng.uniform(0.12, 0.17) + Vector((0, 0, rng.uniform(-0.02, 0.06)))
        elif mode == "lap":
            target = (knees[side] + hip) / 2 + xv * -side * rng.uniform(0.0, 0.08) + Vector((0, 0, 0.09 * s))
        else:
            target = hip + xv * side * 0.26 * s + fwd * rng.uniform(0.0, 0.15) + Vector((0, 0, 0.02))
        pole = Vector((side * 0.6, -0.3, -1.0))
        elbow, wrist = _elbow(sh, target, 0.28 * s, 0.26 * s, pole)
        add_limb(bm, sh, elbow, 0.048 * s, 0.042 * s, TOP)
        add_limb(bm, elbow, wrist, 0.04 * s, 0.032 * s, SKN if sleeves == "short" else TOP)
        hand_dir = (target - elbow).normalized()
        add_limb(bm, wrist, wrist + hand_dir * 0.07 * s, 0.026 * s, 0.022 * s, SKN, flatten=0.6)

    if belt:  # shoulder belt from the door-side shoulder to the inner hip, plus the lap belt
        p_sh = shoulders[outer] + fwd * 0.05 + up * 0.03
        p_mid = hip + up * 0.33 * s + fwd * 0.115 * s * bf
        p_hip = hip - xv * outer * 0.16 * s + fwd * 0.12 * s * bf + up * 0.08
        p_out = hip + xv * outer * 0.18 * s + fwd * 0.1 + up * 0.08
        for a, b in ((p_sh, p_mid), (p_mid, p_hip), (p_out, p_hip)):
            add_limb(bm, a, b, 0.022, 0.022, STR, seg=8, rings=1, flatten=0.18)

    obj = _to_object(bm, f"person_{role}", mats)
    return obj, {"role": role, "seat": frame["name"], "outfit": outfit, "head": head, "sleeves": sleeves, "seat_belt": belt,
                 "scale": round(s, 2)}


def make_child_seat(rng, frame):
    """A forward-facing child seat (shell with side wings) strapped onto a rear seat."""
    colour = rng.choice([(0.02, 0.02, 0.02), (0.15, 0.15, 0.16), (0.03, 0.05, 0.15), (0.3, 0.05, 0.05), (0.25, 0.2, 0.15)])
    shell = _mat("child_seat_shell", tuple(c * 0.7 for c in colour), 0.5)
    pad = _fabric(rng, "child_seat_pad", colour, pattern=0.2)
    bm = bmesh.new()
    t = frame["tilt"]
    x, z = frame["x"], frame["hip_z"] - 0.02
    y = frame["face"].y + 0.22
    back = Matrix.Rotation(t, 4, "X")
    add_slab(bm, 0.42, 0.42, 0.12, 0.06, 0, centre=(x, y, z), bevel=0.03)  # base
    add_slab(bm, 0.34, 0.32, 0.06, 0.05, 1, centre=(x, y + 0.02, z + 0.08), bevel=0.02)  # cushion
    add_slab(bm, 0.4, 0.62, 0.08, 0.08, 0, centre=(x, frame["face"].y + 0.07, z + 0.36), rot=back @ Matrix.Rotation(math.pi / 2, 4, "X"), bevel=0.03)
    for side in (-1, 1):
        add_slab(bm, 0.06, 0.24, 0.5, 0.03, 0, centre=(x + side * 0.2, frame["face"].y + 0.17, z + 0.3), bevel=0.02)  # wings
    obj = _to_object(bm, "child_seat", [shell, pad])
    return obj, {"role": "child_seat", "seat": frame["name"]}


def make_belt(p0, p1, normal, width=0.045):
    """A flat seat-belt strap between two points (for empty seats)."""
    p0, p1, normal = Vector(p0), Vector(p1), Vector(normal)
    d = (p1 - p0).normalized()
    z = (normal - d * normal.dot(d)).normalized()
    x = d.cross(z)
    rot = Matrix((x, d, z)).transposed().to_4x4()
    bm = bmesh.new()
    add_slab(bm, width, (p1 - p0).length, 0.003, 0.002, 0, rot=rot, centre=(p0 + p1) / 2)
    return bm
