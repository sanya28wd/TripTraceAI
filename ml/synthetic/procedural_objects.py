"""Procedural smartphones, wallets and key bunches for the cabin renderer.

Objaverse has few usable phones (33) and wallets (13), so the renderer can also
build them from parameters. Every object is one mesh in metres, centred on the
origin, lying flat (+z up, longest side along y). Each builder returns
(MeshObject, local_dims, record), where record has the same keys as an
Objaverse manifest entry plus a "style" dict of the facts it was built from.
Those facts feed the description (for example "screen facing down").

Imported only inside Blender (BlenderProc run).
"""
import math

import blenderproc as bproc
import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

GENERATOR = "ml/synthetic/procedural_objects.py"

# Linear-ish base colours. Names are not used for descriptions (those come from
# the rendered albedo), only to keep the styles readable in metadata.
PHONE_BODY = {
    "black": (0.02, 0.02, 0.022), "white": (0.8, 0.8, 0.78), "silver": (0.55, 0.56, 0.58),
    "graphite": (0.08, 0.085, 0.09), "gold": (0.6, 0.45, 0.25), "blue": (0.05, 0.12, 0.35),
    "red": (0.45, 0.03, 0.03), "green": (0.08, 0.2, 0.1), "purple": (0.2, 0.12, 0.35), "pink": (0.7, 0.35, 0.4),
}
CASE = {
    "black": (0.015, 0.015, 0.015), "clear": None, "navy": (0.02, 0.03, 0.1), "red": (0.4, 0.02, 0.03),
    "pink": (0.75, 0.4, 0.45), "brown leather": (0.2, 0.09, 0.04), "olive": (0.12, 0.13, 0.05),
    "yellow": (0.7, 0.5, 0.05), "lavender": (0.45, 0.38, 0.6), "white": (0.75, 0.75, 0.72), "teal": (0.02, 0.2, 0.2),
}
LEATHER = {
    "black": (0.015, 0.015, 0.015), "dark brown": (0.06, 0.03, 0.015), "brown": (0.16, 0.07, 0.03),
    "tan": (0.33, 0.17, 0.07), "maroon": (0.17, 0.02, 0.03), "navy": (0.02, 0.03, 0.09),
    "grey": (0.12, 0.12, 0.12), "red": (0.4, 0.03, 0.03), "pink": (0.6, 0.3, 0.33), "beige": (0.5, 0.4, 0.28),
    "olive": (0.12, 0.12, 0.05), "green": (0.03, 0.15, 0.06), "white": (0.7, 0.68, 0.64), "purple": (0.15, 0.06, 0.25),
    "orange": (0.6, 0.2, 0.03), "yellow": (0.65, 0.5, 0.06), "teal": (0.02, 0.2, 0.2),
}
NYLON = {"black": (0.02, 0.02, 0.025), "navy": (0.02, 0.04, 0.15), "red": (0.5, 0.03, 0.03), "grey": (0.2, 0.2, 0.21),
         "royal blue": (0.03, 0.1, 0.5), "olive": (0.1, 0.12, 0.04), "orange": (0.7, 0.2, 0.02), "pink": (0.7, 0.2, 0.35)}
CARD = [(0.6, 0.6, 0.62), (0.05, 0.1, 0.35), (0.6, 0.45, 0.1), (0.02, 0.02, 0.02), (0.4, 0.04, 0.05), (0.05, 0.3, 0.15)]
METAL = {"steel": ((0.6, 0.6, 0.62), 0.25), "brass": ((0.65, 0.45, 0.18), 0.3), "dark steel": ((0.25, 0.25, 0.27), 0.35)}
STRAP = [(0.02, 0.02, 0.02), (0.4, 0.02, 0.03), (0.02, 0.05, 0.3), (0.6, 0.45, 0.05), (0.05, 0.25, 0.1), (0.5, 0.5, 0.5)]


# ---------------------------------------------------------------- materials


def _mat(name, colour, rough, metallic=0.0, bump=0.0, bump_scale=300.0, coat=0.0, alpha=1.0):
    mat = bproc.material.create(name)
    bsdf = mat.get_the_one_node_with_type("BsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (*colour, 1.0)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Coat Weight"].default_value = coat
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
    if bump > 0:
        nodes, links = mat.nodes, mat.links
        noise = nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = bump_scale
        noise.inputs["Detail"].default_value = 6.0
        b = nodes.new("ShaderNodeBump")
        b.inputs["Strength"].default_value = bump
        links.new(noise.outputs["Fac"], b.inputs["Height"])
        links.new(b.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def _screen_mat(rng, state):
    """Glossy glass. 'on' adds an emissive wallpaper, 'cracked' adds Voronoi cracks."""
    mat = _mat("phone_screen", (0.005, 0.005, 0.006), 0.04, coat=1.0)
    nodes, links = mat.nodes, mat.links
    bsdf = mat.get_the_one_node_with_type("BsdfPrincipled")
    if state == "on":
        coord = nodes.new("ShaderNodeTexCoord")
        grad = nodes.new("ShaderNodeTexNoise")
        grad.inputs["Scale"].default_value = rng.uniform(8, 30)
        links.new(coord.outputs["Object"], grad.inputs["Vector"])
        ramp = nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.elements[0].color = (*[rng.uniform(0, 0.6) for _ in range(3)], 1)
        ramp.color_ramp.elements[1].color = (*[rng.uniform(0.2, 1.0) for _ in range(3)], 1)
        links.new(grad.outputs["Fac"], ramp.inputs["Fac"])
        links.new(ramp.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = rng.uniform(0.6, 3.0)
    elif state == "cracked":
        coord = nodes.new("ShaderNodeTexCoord")
        vor = nodes.new("ShaderNodeTexVoronoi")
        vor.feature = "DISTANCE_TO_EDGE"
        vor.inputs["Scale"].default_value = rng.uniform(25, 70)
        links.new(coord.outputs["Object"], vor.inputs["Vector"])
        lt = nodes.new("ShaderNodeMath")
        lt.operation = "LESS_THAN"
        lt.inputs[1].default_value = rng.uniform(0.015, 0.035)
        links.new(vor.outputs["Distance"], lt.inputs[0])
        mix = nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.inputs[6].default_value = (0.005, 0.005, 0.006, 1)  # A (colour socket)
        mix.inputs[7].default_value = (0.55, 0.57, 0.6, 1)  # B (colour socket)
        links.new(lt.outputs["Value"], mix.inputs[0])
        links.new(mix.outputs[2], bsdf.inputs["Base Color"])
    return mat


# ------------------------------------------------------------------ geometry


def _rounded_rect(w, l, r, seg):
    r = max(1e-4, min(r, w / 2 - 1e-4, l / 2 - 1e-4))
    pts = []
    for cx, cy, a0 in ((w / 2 - r, l / 2 - r, 0), (-w / 2 + r, l / 2 - r, 90), (-w / 2 + r, -l / 2 + r, 180), (w / 2 - r, -l / 2 + r, 270)):
        for i in range(seg + 1):
            a = math.radians(a0 + 90 * i / seg)
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts


def add_slab(bm, w, l, t, r, mat_index=0, centre=(0, 0, 0), rot_z=0.0, rot=None, bevel=0.0, seg=6):
    """Rounded-rectangle prism (w along x, l along y, t along z). Returns its verts."""
    pts = _rounded_rect(w, l, r, seg)
    bot = [bm.verts.new((x, y, -t / 2)) for x, y in pts]
    top = [bm.verts.new((x, y, t / 2)) for x, y in pts]
    faces = [bm.faces.new(list(reversed(bot))), bm.faces.new(top)]
    n = len(pts)
    for i in range(n):
        f = bm.faces.new((bot[i], bot[(i + 1) % n], top[(i + 1) % n], top[i]))
        f.smooth = True
        faces.append(f)
    for f in faces:
        f.material_index = mat_index
    verts = bot + top
    if bevel > 0:
        vs = set(verts)
        rim = [e for e in bm.edges if all(v in vs for v in e.verts) and
               all(abs(v.co.z - e.verts[0].co.z) < 1e-9 for v in e.verts)]
        res = bmesh.ops.bevel(bm, geom=rim, offset=min(bevel, t * 0.45, r * 0.9), segments=3, affect="EDGES", profile=0.5)
        for f in res["faces"]:
            f.smooth = True
            f.material_index = mat_index
        verts = list({v for f in faces + res["faces"] if f.is_valid for v in f.verts} | set(res["verts"]))
    _place(bm, verts, centre, rot_z, rot)
    return verts


def add_torus(bm, major, minor, mat_index=0, centre=(0, 0, 0), rot=None, scale_y=1.0, u=24, v=8):
    rings = []
    for i in range(u):
        a = 2 * math.pi * i / u
        ring = []
        for j in range(v):
            b = 2 * math.pi * j / v
            rr = major + minor * math.cos(b)
            ring.append(bm.verts.new((rr * math.cos(a), scale_y * rr * math.sin(a), minor * math.sin(b))))
        rings.append(ring)
    for i in range(u):
        for j in range(v):
            f = bm.faces.new((rings[i][j], rings[(i + 1) % u][j], rings[(i + 1) % u][(j + 1) % v], rings[i][(j + 1) % v]))
            f.smooth = True
            f.material_index = mat_index
    verts = [x for r in rings for x in r]
    _place(bm, verts, centre, 0.0, rot)
    return verts


def add_ellipsoid(bm, centre, radii, mat_index=0, rot=None, u=16, v=10):
    res = bmesh.ops.create_uvsphere(bm, u_segments=u, v_segments=v, radius=1.0)
    verts = res["verts"]
    bmesh.ops.scale(bm, vec=Vector(radii), verts=verts)
    if rot is not None:
        bmesh.ops.transform(bm, matrix=rot, verts=verts)
    bmesh.ops.translate(bm, vec=Vector(centre), verts=verts)
    for f in {f for v in verts for f in v.link_faces}:
        f.material_index = mat_index
        f.smooth = True
    return verts


def add_limb(bm, p0, p1, r0, r1, mat_index=0, seg=12, rings=4, flatten=1.0):
    """Capsule from p0 (radius r0) to p1 (radius r1). flatten < 1 squashes it into a strap."""
    p0, p1 = Vector(p0), Vector(p1)
    axis = p1 - p0
    length = max(axis.length, 1e-5)
    prof = [(r0 * math.sin(a), r0 * math.cos(a)) for a in (-math.pi / 2 + math.pi / 2 * i / rings for i in range(1, rings + 1))]
    prof += [(length + r1 * math.sin(a), r1 * math.cos(a)) for a in (math.pi / 2 * i / rings for i in range(rings))]
    ring = [[bm.verts.new((r * math.cos(2 * math.pi * j / seg), flatten * r * math.sin(2 * math.pi * j / seg), z)) for j in range(seg)]
            for z, r in prof]
    bot, top = bm.verts.new((0, 0, -r0)), bm.verts.new((0, 0, length + r1))
    faces = []
    for a, b in zip(ring, ring[1:]):
        faces += [bm.faces.new((a[j], a[(j + 1) % seg], b[(j + 1) % seg], b[j])) for j in range(seg)]
    for j in range(seg):
        faces.append(bm.faces.new((bot, ring[0][(j + 1) % seg], ring[0][j])))
        faces.append(bm.faces.new((top, ring[-1][j], ring[-1][(j + 1) % seg])))
    for f in faces:
        f.material_index = mat_index
        f.smooth = True
    verts = [v for r in ring for v in r] + [bot, top]
    m = Matrix.Translation(p0) @ Vector((0, 0, 1)).rotation_difference(axis.normalized()).to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=m, verts=verts)
    return verts


def _place(bm, verts, centre, rot_z, rot):
    m = Matrix.Rotation(rot_z, 4, "Z")
    if rot is not None:
        m = rot @ m
    bmesh.ops.transform(bm, matrix=m, verts=verts)
    bmesh.ops.translate(bm, vec=Vector(centre), verts=verts)


def _finish(bm, name, mats):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    co = np.array([v.co[:] for v in bm.verts])
    lo, hi = co.min(0), co.max(0)
    bmesh.ops.translate(bm, vec=Vector(-(lo + hi) / 2), verts=bm.verts)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for m in mats:
        mesh.materials.append(m.blender_obj)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return bproc.types.MeshObject(obj), (hi - lo).tolist()


def _record(kind, seed, style):
    return {"uid": f"procedural-{kind}-{seed}", "name": f"procedural {kind} ({style['type']})", "license": "generated",
            "author": "TripTraceAI generator", "source": GENERATOR, "style": style}


# -------------------------------------------------------------------- phones


def make_phone(rng, seed):
    length = rng.uniform(0.138, 0.168)
    width = length * rng.uniform(0.46, 0.5)
    thick = rng.uniform(0.0075, 0.0095)
    radius = rng.uniform(0.006, 0.012)
    cased = rng.random() < 0.6
    case_name = rng.choice(list(CASE)) if cased else None
    body_name = rng.choice(list(PHONE_BODY))
    screen = rng.choices(["off", "on", "cracked"], [0.6, 0.3, 0.1])[0]
    bm = bmesh.new()
    mats = []
    if cased and CASE[case_name] is not None:
        c = CASE[case_name]
        leather = "leather" in case_name
        mats.append(_mat("phone_case", c, 0.5 if leather else rng.uniform(0.35, 0.8), bump=0.15 if leather else 0.03))
    elif cased:  # clear case: shows the body colour through slightly glossy plastic
        mats.append(_mat("phone_case", PHONE_BODY[body_name], 0.15, coat=1.0))
    else:
        metallic = body_name in ("silver", "gold", "graphite")
        mats.append(_mat("phone_body", PHONE_BODY[body_name], rng.uniform(0.2, 0.45), metallic=0.8 if metallic else 0.0))
    mats.append(_screen_mat(rng, screen))
    mats.append(_mat("phone_camera", (0.01, 0.01, 0.012), 0.08, coat=1.0))
    pad = 0.0018 if cased else 0.0
    W, L, T = width + 2 * pad, length + 2 * pad, thick + (0.0025 if cased else 0.0)
    add_slab(bm, W, L, T, radius + pad, 0, bevel=T * 0.35)
    # Screen: inset glass just proud of the front (+z); a case leaves a lip.
    border = rng.uniform(0.0012, 0.003) + pad
    add_slab(bm, W - 2 * border, L - 2 * border, 0.0006, max(radius - border + pad, 0.002), 1, centre=(0, 0, T / 2 + 0.0002))
    # Camera bump on the back (-z), top corner.
    bump_w = rng.uniform(0.022, 0.04)
    side = rng.choice([-1, 1])
    add_slab(bm, bump_w, bump_w * rng.uniform(1.0, 1.4), 0.0018, bump_w * rng.uniform(0.15, 0.5), 2,
             centre=(side * (W / 2 - bump_w / 2 - 0.006), L / 2 - bump_w * 0.7 - 0.006, -T / 2 - 0.0008), bevel=0.0006)
    obj, dims = _finish(bm, "procedural_phone", mats)
    style = {"type": "phone", "case": case_name, "body": body_name, "screen": screen, "length_cm": round(100 * L, 1)}
    return obj, dims, _record("phone", seed, style)


# ------------------------------------------------------------------- wallets


def _two_tone(mat, colour_b, kind, scale):
    """Mix a second colour into a material as a checker or stripe pattern (canvas wallets, clothes)."""
    nodes, links = mat.nodes, mat.links
    bsdf = mat.get_the_one_node_with_type("BsdfPrincipled")
    coord = nodes.new("ShaderNodeTexCoord")
    if kind == "checker":
        tex = nodes.new("ShaderNodeTexChecker")
        tex.inputs["Scale"].default_value = scale
        fac = tex.outputs["Fac"]
    else:
        tex = nodes.new("ShaderNodeTexWave")
        tex.inputs["Scale"].default_value = scale
        gt = nodes.new("ShaderNodeMath")
        gt.operation = "GREATER_THAN"
        gt.inputs[1].default_value = 0.6
        links.new(tex.outputs["Fac"], gt.inputs[0])
        fac = gt.outputs["Value"]
    links.new(coord.outputs["Object"], tex.inputs["Vector"])
    mix = nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.inputs[6].default_value = tuple(bsdf.inputs["Base Color"].default_value)
    mix.inputs[7].default_value = (*colour_b, 1)
    links.new(fac, mix.inputs[0])
    links.new(mix.outputs[2], bsdf.inputs["Base Color"])
    return mat


def make_wallet(rng, seed):
    kind = rng.choices(["bifold", "card_holder", "long_zip", "trifold", "coin_purse"], [0.35, 0.2, 0.15, 0.12, 0.18])[0]
    finish = rng.choices(["leather", "nylon", "canvas", "glossy"], [0.55, 0.2, 0.13, 0.12])[0]
    palette = NYLON if finish == "nylon" else LEATHER
    name = rng.choice(list(palette))
    if finish == "nylon":
        outer = _mat("wallet_nylon", palette[name], rng.uniform(0.75, 0.95), bump=0.25, bump_scale=rng.uniform(1200, 2500))
    elif finish == "glossy":
        outer = _mat("wallet_patent", palette[name], rng.uniform(0.05, 0.2), coat=1.0)
    else:
        outer = _mat("wallet_leather", palette[name], rng.uniform(0.35, 0.7), bump=rng.uniform(0.1, 0.35), bump_scale=rng.uniform(250, 600))
        if finish == "canvas":
            _two_tone(outer, LEATHER[rng.choice(list(LEATHER))], rng.choice(["checker", "stripes"]), rng.uniform(20, 70))
    inner = _mat("wallet_inner", tuple(c * rng.uniform(0.5, 1.2) for c in LEATHER[rng.choice(list(LEATHER))]), 0.6, bump=0.1)
    cards = [_mat(f"card_{i}", CARD[i], 0.3, coat=0.5) for i in range(len(CARD))]
    metal = _mat("zip", METAL[rng.choice(["steel", "brass", "dark steel"])][0], 0.3, metallic=1.0)
    stitch = _mat("stitch", rng.choice([(0.6, 0.55, 0.45), (0.02, 0.02, 0.02), (0.5, 0.3, 0.1), (0.7, 0.7, 0.7)]), 0.8)
    leather = outer
    mats = [leather, inner, metal, *cards, stitch]
    stitch_i = len(mats) - 1
    bm = bmesh.new()

    def stitching(w, l, z):
        if rng.random() < 0.5:
            for sx in (-1, 1):
                add_slab(bm, 0.0012, l - 0.012, 0.0006, 0.0003, stitch_i, centre=(sx * (w / 2 - 0.004), 0, z))

    def peek_cards(w, l, z, n):
        for i in range(n):
            cw, cl = 0.054, 0.0856
            add_slab(bm, cw, cl, 0.0008, 0.003, 3 + rng.randrange(len(CARD)),
                     centre=(rng.uniform(-0.004, 0.004), -l / 2 + cl / 2 + rng.uniform(0.008, 0.02) + i * 0.006, z + i * 0.0012),
                     rot_z=rng.uniform(-0.04, 0.04))

    if kind == "bifold":
        w, l = rng.uniform(0.09, 0.1), rng.uniform(0.11, 0.12)
        half = rng.uniform(0.005, 0.008)
        open_deg = rng.choices([0, rng.uniform(8, 35)], [0.7, 0.3])[0]
        add_slab(bm, w, l, half, 0.006, 0, bevel=0.002)
        # Upper half hinged on the -x long edge.
        hinge = Matrix.Translation((-w / 2, 0, half / 2)) @ Matrix.Rotation(math.radians(-open_deg), 4, "Y") @ Matrix.Translation((w / 2, 0, half / 2))
        add_slab(bm, w, l, half, 0.006, 0, rot=hinge, bevel=0.002)
        if open_deg > 0:
            peek_cards(w, l, half / 2 + 0.001, rng.randint(1, 3))
        else:
            stitching(w, l, 1.5 * half + 0.0002)
        style = {"type": "bifold", "leather": name, "open_deg": round(open_deg)}
    elif kind == "trifold":
        w, l, t = rng.uniform(0.085, 0.095), rng.uniform(0.11, 0.125), rng.uniform(0.018, 0.024)
        add_slab(bm, w, l, t, 0.005, 0, bevel=0.003)
        add_slab(bm, w * 0.65, 0.004, t * 0.8, 0.001, 1, centre=(w * 0.17, l / 2, 0))  # flap edge
        style = {"type": "trifold", "leather": name}
    elif kind == "card_holder":
        w, l, t = rng.uniform(0.07, 0.08), rng.uniform(0.1, 0.11), rng.uniform(0.004, 0.007)
        add_slab(bm, w, l, t, rng.uniform(0.003, 0.008), 0, bevel=0.0015)
        n = rng.randint(1, 3)
        for i in range(n):  # cards sticking out of the top slot
            add_slab(bm, 0.054, 0.0856, 0.0008, 0.003, 3 + rng.randrange(len(CARD)),
                     centre=(rng.uniform(-0.006, 0.006), l / 2 - 0.0856 / 2 + rng.uniform(0.008, 0.022), (i - n / 2) * 0.0012))
        stitching(w, l, t / 2 + 0.0002)
        style = {"type": "card_holder", "leather": name, "cards_showing": n}
    elif kind == "coin_purse":
        w, l, t = rng.uniform(0.07, 0.1), rng.uniform(0.09, 0.13), rng.uniform(0.02, 0.035)
        add_ellipsoid(bm, (0, 0, 0), (w / 2, l / 2, t / 2), 0, u=24, v=12)
        add_slab(bm, 0.003, l * 0.8, 0.003, 0.001, 2, centre=(0, 0, t / 2 - 0.001))  # zip along the top seam
        add_slab(bm, 0.008, 0.014, 0.002, 0.002, 2, centre=(0.006, l * 0.4, t / 2))  # pull
        style = {"type": "coin_purse", "leather": name}
    else:
        w, l, t = rng.uniform(0.09, 0.105), rng.uniform(0.18, 0.2), rng.uniform(0.018, 0.026)
        add_slab(bm, w, l, t, 0.01, 0, bevel=0.004)
        # Zip running round three sides at mid height.
        for cx, cy, sw, sl in ((w / 2 + 0.0008, 0, 0.002, l - 0.02), (0, l / 2 + 0.0008, w - 0.02, 0.002), (0, -l / 2 - 0.0008, w - 0.02, 0.002)):
            add_slab(bm, sw, sl, 0.003, 0.0005, 2, centre=(cx, cy, 0))
        add_slab(bm, 0.008, 0.016, 0.002, 0.002, 2, centre=(w / 2 + 0.004, l / 2 - 0.02, 0))  # pull tab
        style = {"type": "long_zip", "leather": name}
    style["finish"] = finish
    obj, dims = _finish(bm, "procedural_wallet", mats)
    return obj, dims, _record("wallet", seed, style)


# ---------------------------------------------------------------------- keys


def _key(bm, mat_index, origin, angle, rng):
    """A house key lying in the xy plane, bow at origin, blade pointing along angle."""
    bow = rng.uniform(0.022, 0.03)
    blade = rng.uniform(0.03, 0.04)
    t = 0.0022
    verts = add_slab(bm, bow, bow * rng.uniform(0.9, 1.15), t, bow * rng.uniform(0.25, 0.5), mat_index, centre=(0, bow / 2, 0))
    verts += add_slab(bm, 0.0085, blade, t * 0.9, 0.0008, mat_index, centre=(0, bow + blade / 2 - 0.002, 0))
    for k in range(rng.randint(3, 5)):  # bitting
        d = rng.uniform(0.0015, 0.0035)
        verts += add_slab(bm, d, 0.003, t * 0.9, 0.0003, mat_index, centre=(0.00425 + d / 2 - 0.0005, bow + 0.006 + k * 0.0055, 0))
    m = Matrix.Translation(Vector(origin)) @ Matrix.Rotation(angle, 4, "Z") @ Matrix.Translation((0, 0.004, 0))
    bmesh.ops.transform(bm, matrix=m, verts=verts)


def make_keys(rng, seed):
    metals = list(METAL)
    mats = [_mat(f"key_{m}", METAL[m][0], METAL[m][1], metallic=1.0) for m in metals]
    fob = _mat("fob", (0.015, 0.015, 0.017), rng.uniform(0.3, 0.6))
    button = _mat("fob_button", (0.12, 0.12, 0.13), 0.7)
    strap = _mat("strap", rng.choice(STRAP), 0.8, bump=0.2, bump_scale=800)
    mats += [fob, button, strap]
    fob_i, button_i, strap_i = len(metals), len(metals) + 1, len(metals) + 2
    bm = bmesh.new()
    ring_r = rng.uniform(0.012, 0.016)
    add_torus(bm, ring_r, 0.0011, 0)
    n_keys = rng.randint(1, 4)
    has_fob = rng.random() < 0.6
    has_strap = rng.random() < 0.3
    items = n_keys + has_fob + has_strap
    spread = rng.uniform(0.5, 1.6)
    angles = [-math.pi / 2 + spread * (i - (items - 1) / 2) / max(items - 1, 1) for i in range(items)]
    rng.shuffle(angles)
    z = 0.0
    for i in range(n_keys):
        a = angles.pop()
        ox, oy = ring_r * math.cos(a + math.pi / 2), ring_r * math.sin(a + math.pi / 2)
        z += 0.0024
        _key(bm, rng.randrange(len(metals)), (ox, oy, z), a, rng)
    if has_fob:
        a = angles.pop()
        fw, fl = rng.uniform(0.028, 0.036), rng.uniform(0.055, 0.075)
        d = ring_r + 0.006 + fl / 2
        c = (d * math.cos(a + math.pi / 2), d * math.sin(a + math.pi / 2), z + 0.008)
        add_slab(bm, fw, fl, rng.uniform(0.011, 0.015), fw * rng.uniform(0.25, 0.5), fob_i, centre=c, rot_z=a, bevel=0.003)
        for k in range(rng.randint(2, 4)):
            off = Matrix.Rotation(a, 3, "Z") @ Vector((0, (k - 1) * 0.012, 0))
            add_slab(bm, 0.009, 0.009, 0.002, 0.004, button_i, centre=(c[0] + off.x, c[1] + off.y, c[2] + 0.007))
    if has_strap:
        a = angles.pop()
        ln = rng.uniform(0.07, 0.14)
        d = ring_r + ln / 2
        add_torus(bm, ln / 2, 0.0015, strap_i, centre=(d * math.cos(a + math.pi / 2), d * math.sin(a + math.pi / 2), 0.001),
                  rot=Matrix.Rotation(a, 4, "Z"), scale_y=0.12, u=32, v=6)
    obj, dims = _finish(bm, "procedural_keys", mats)
    style = {"type": "key_bunch", "keys": n_keys, "car_fob": has_fob, "strap": has_strap}
    return obj, dims, _record("keys", seed, style)


BUILDERS = {"smartphone": make_phone, "wallet": make_wallet, "keys": make_keys}


def screen_facing(obj):
    """'up', 'down' or 'sideways' for a procedural phone (screen is local +z)."""
    R = np.array(obj.get_local2world_mat())[:3, :3]
    zc = R[2, 2] / max(np.linalg.norm(R[:, 2]), 1e-9)
    return "up" if zc > 0.7 else "down" if zc < -0.7 else "sideways"


# ------------------------------------------------------------------- clutter
# Unlabelled look-alikes: small dark or flat things that are not one of the
# detector classes. They teach the detector that "a small slab" is not
# automatically a wallet or a phone.


def make_power_bank(rng, seed):
    colour = rng.choice([(0.02, 0.02, 0.022), (0.75, 0.75, 0.73), (0.3, 0.3, 0.32)])  # no phone-case colours
    mats = [_mat("powerbank", colour, rng.uniform(0.25, 0.6), metallic=rng.choice([0.0, 0.6])),
            _mat("led", (0.1, 0.4, 1.0), 0.3), _mat("port", (0.01, 0.01, 0.01), 0.5)]
    mats[1].get_the_one_node_with_type("BsdfPrincipled").inputs["Emission Strength"].default_value = rng.choice([0.5, 3.0])
    mats[1].get_the_one_node_with_type("BsdfPrincipled").inputs["Emission Color"].default_value = (0.1, 0.4, 1.0, 1)
    # Thicker than a phone, with no screen and visible LEDs: a look-alike, not a phone without a label.
    w, l, t = rng.uniform(0.065, 0.085), rng.uniform(0.09, 0.14), rng.uniform(0.02, 0.03)
    bm = bmesh.new()
    add_slab(bm, w, l, t, rng.uniform(0.004, 0.012), 0, bevel=t * 0.3)
    for k in range(4):
        add_slab(bm, 0.004, 0.004, 0.0008, 0.0015, 1, centre=(-0.012 + k * 0.008, -l / 2 + 0.014, t / 2 + 0.0003))
    for k in (-1, 1):  # two USB ports on the end
        add_slab(bm, 0.012, 0.003, t * 0.35, 0.001, 2, centre=(k * 0.015, l / 2 + 0.0005, 0))
    obj, dims = _finish(bm, "clutter_power_bank", mats)
    return obj, dims, {"type": "power_bank"}


def make_tissue_pack(rng, seed):
    colour = rng.choice([(0.8, 0.8, 0.78), (0.6, 0.3, 0.4), (0.1, 0.3, 0.6), (0.2, 0.5, 0.2), (0.7, 0.6, 0.2)])
    mats = [_mat("tissue_pack", colour, 0.5, bump=0.3, bump_scale=60), _mat("tissue", (0.85, 0.85, 0.85), 0.9)]
    box_kind = rng.random() < 0.35
    w, l, t = (0.11, 0.2, 0.05) if box_kind else (0.055, 0.11, 0.025)
    bm = bmesh.new()
    if box_kind:
        add_slab(bm, w, l, t, 0.004, 0, bevel=0.002)
        add_ellipsoid(bm, (0, 0, t / 2 + 0.008), (0.03, 0.05, 0.015), 1)  # tissue pulled out of the slot
    else:
        add_ellipsoid(bm, (0, 0, 0), (w / 2, l / 2, t / 2), 0, u=20, v=10)
    obj, dims = _finish(bm, "clutter_tissues", mats)
    return obj, dims, {"type": "tissue_box" if box_kind else "tissue_pack"}


def make_receipt(rng, seed):
    mats = [_mat("paper", rng.choice([(0.85, 0.85, 0.82), (0.8, 0.78, 0.7), (0.9, 0.9, 0.9)]), 0.85)]
    w, l = rng.uniform(0.06, 0.1), rng.uniform(0.08, 0.25)
    bm = bmesh.new()
    folded = rng.random() < 0.5
    add_slab(bm, w, l / (2 if folded else 1), 0.0006, 0.0005, 0)
    if folded:  # second half folded up at an angle
        ang = math.radians(rng.uniform(15, 60))
        hinge = Matrix.Translation((0, l / 4, 0)) @ Matrix.Rotation(ang, 4, "X") @ Matrix.Translation((0, l / 4, 0))
        add_slab(bm, w, l / 2, 0.0006, 0.0005, 0, rot=hinge)
    obj, dims = _finish(bm, "clutter_receipt", mats)
    return obj, dims, {"type": "receipt"}


def make_coins(rng, seed):
    mats = [_mat("coin_silver", (0.6, 0.6, 0.6), 0.3, metallic=1.0), _mat("coin_gold", (0.65, 0.48, 0.2), 0.3, metallic=1.0)]
    bm = bmesh.new()
    for i in range(rng.randint(1, 5)):
        r = rng.uniform(0.011, 0.014)
        add_slab(bm, 2 * r, 2 * r, 0.0018, r * 0.999, rng.randrange(2), seg=8,
                 centre=(rng.gauss(0, 0.02), rng.gauss(0, 0.02), i * 0.0019))
    obj, dims = _finish(bm, "clutter_coins", mats)
    return obj, dims, {"type": "coins"}


def make_cable(rng, seed):
    colour = rng.choice([(0.85, 0.85, 0.85), (0.02, 0.02, 0.02), (0.3, 0.3, 0.3)])
    mats = [_mat("cable", colour, 0.4), _mat("plug", colour, 0.3), _mat("plug_metal", (0.6, 0.6, 0.62), 0.2, metallic=1.0)]
    bm = bmesh.new()
    p, heading = Vector((0, 0, 0)), rng.uniform(0, 2 * math.pi)
    pts = [p.copy()]
    for _ in range(rng.randint(10, 22)):
        heading += rng.gauss(0, 0.6)
        p = p + Vector((math.cos(heading), math.sin(heading), 0)) * 0.025
        p.z = 0.0
        pts.append(p.copy())
    for a, b in zip(pts, pts[1:]):
        add_limb(bm, a, b, 0.0018, 0.0018, 0, seg=6, rings=1)
    for end, prev in ((pts[0], pts[1]), (pts[-1], pts[-2])):
        d = (end - prev).normalized()
        add_limb(bm, end, end + d * 0.02, 0.005, 0.005, 1, seg=8, rings=2, flatten=0.6)
        add_limb(bm, end + d * 0.02, end + d * 0.028, 0.003, 0.003, 2, seg=6, rings=1, flatten=0.4)
    obj, dims = _finish(bm, "clutter_cable", mats)
    return obj, dims, {"type": "charging_cable"}


CLUTTER_BUILDERS = {"power_bank": make_power_bank, "tissues": make_tissue_pack, "receipt": make_receipt,
                    "coins": make_coins, "charging_cable": make_cable}
