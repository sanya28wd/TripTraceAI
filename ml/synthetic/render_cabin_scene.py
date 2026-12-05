import blenderproc as bproc  # must be the first import (BlenderProc requirement)

"""Render one synthetic car-cabin image with left-behind objects.

Run through BlenderProc:  blenderproc run render_cabin_scene.py --config C --assets A --output O --index N

Writes O/images/N.jpg, O/masks/N.png (uint8 instance ids, 0 = background) and
O/meta/N.json (boxes, RLE masks, scene facts and a natural-language description
per object). Every word in a description comes from known scene state or from
the rendered albedo pass (colour); nothing is guessed.

Coordinates: +x = car's right, +y = forward, +z = up, metres. Floor top is z=0.
"""
import argparse
import json
import math
import os
import random
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import procedural_objects  # noqa: E402  (needs bpy, so imported after it)
import procedural_people  # noqa: E402

# ---------------------------------------------------------------- utilities


def article(phrase: str) -> str:
    return "an" if phrase[:1].lower() in "aeiou" else "a"


def rle_encode(mask: np.ndarray) -> dict:
    """COCO uncompressed RLE (column-major)."""
    flat = mask.T.reshape(-1).astype(np.uint8)
    changes = np.flatnonzero(flat[1:] != flat[:-1]) + 1
    bounds = np.concatenate([[0], changes, [flat.size]])
    counts = np.diff(bounds).tolist()
    if flat[0] == 1:
        counts = [0] + counts
    return {"size": [int(mask.shape[0]), int(mask.shape[1])], "counts": counts}


# ------------------------------------------------------------------ colour

PALETTE = {
    "black": (22, 22, 22), "charcoal grey": (62, 62, 66), "grey": (128, 128, 128),
    "silver": (192, 192, 196), "white": (242, 242, 242), "cream": (238, 228, 198),
    "beige": (210, 190, 152), "tan": (190, 150, 100), "brown": (125, 78, 42),
    "dark brown": (72, 46, 26), "maroon": (112, 22, 34), "red": (200, 32, 36),
    "orange": (236, 122, 32), "yellow": (242, 210, 44), "gold": (200, 166, 72),
    "olive green": (110, 112, 42), "khaki": (176, 166, 112), "sage green": (138, 158, 118), "green": (44, 142, 62), "dark green": (26, 76, 42),
    "teal": (22, 120, 120), "turquoise": (62, 192, 192), "light blue": (132, 182, 230),
    "blue": (40, 82, 200), "navy blue": (26, 36, 82), "purple": (112, 52, 142),
    "lavender": (182, 162, 212), "pink": (236, 142, 172), "magenta": (210, 42, 132),
}
NEUTRAL = {"black", "charcoal grey", "grey", "silver", "white"}


def srgb_to_lab(rgb: np.ndarray) -> np.ndarray:
    c = rgb.astype(np.float64) / 255.0
    c = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    m = np.array([[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]])
    xyz = c @ m.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[:, 1] - 16, 500 * (f[:, 0] - f[:, 1]), 200 * (f[:, 1] - f[:, 2])], 1)


PAL_NAMES = list(PALETTE)
PAL_LAB = srgb_to_lab(np.array([PALETTE[n] for n in PAL_NAMES]))


def name_colour(lab: np.ndarray) -> str:
    return PAL_NAMES[int(np.argmin(((PAL_LAB - lab) ** 2).sum(1)))]


def describe_colour(pixels: np.ndarray, rng: np.random.Generator) -> dict:
    """pixels: N x 3 uint8 albedo. Returns names with pixel shares."""
    if len(pixels) < 20:
        return {"phrase": None, "detail": None, "colours": []}
    if len(pixels) > 5000:
        pixels = pixels[rng.choice(len(pixels), 5000, replace=False)]
    lab = srgb_to_lab(pixels)
    k = 3
    centres = lab[rng.choice(len(lab), k, replace=False)]
    for _ in range(12):
        assign = np.argmin(((lab[:, None, :] - centres[None]) ** 2).sum(2), 1)
        centres = np.array([lab[assign == i].mean(0) if np.any(assign == i) else centres[i] for i in range(k)])
    shares = np.bincount(assign, minlength=k) / len(lab)
    merged = {}
    for i in np.argsort(-shares):
        n = name_colour(centres[i])
        merged[n] = merged.get(n, 0.0) + float(shares[i])
    ranked = sorted(merged.items(), key=lambda kv: -kv[1])
    colours = [{"name": n, "share": round(s, 3)} for n, s in ranked if s >= 0.08]
    main, detail = ranked[0][0], None
    if len(ranked) > 1 and ranked[1][1] >= 0.35:
        main = f"{main} and {ranked[1][0]}"
    elif len(ranked) > 1 and ranked[1][1] >= 0.18:
        detail = ranked[1][0]
    return {"phrase": main, "detail": detail, "colours": colours}


# ------------------------------------------------------------------- cabin

SEAT_TINTS = {
    "black": (0.03, 0.03, 0.03), "charcoal grey": (0.07, 0.07, 0.075), "grey": (0.18, 0.18, 0.18),
    "beige": (0.42, 0.35, 0.25), "tan": (0.36, 0.22, 0.11), "brown": (0.14, 0.075, 0.04),
    "cream": (0.58, 0.53, 0.42),
}
PANEL_TINTS = {"black": (0.025, 0.025, 0.025), "dark grey": (0.06, 0.06, 0.065), "grey": (0.16, 0.16, 0.16), "beige": (0.35, 0.3, 0.22)}
CARPET_TINTS = {"black": (0.02, 0.02, 0.02), "dark grey": (0.05, 0.05, 0.05), "brown": (0.08, 0.05, 0.03), "beige": (0.22, 0.18, 0.12)}


def textured_material(name, tex, tint, scale, normal_strength=0.6, rough=None):
    mat = bproc.material.create(name)
    nodes, links = mat.nodes, mat.links
    bsdf = mat.get_the_one_node_with_type("BsdfPrincipled")
    if tex is None:
        bsdf.inputs["Base Color"].default_value = (*tint, 1.0)
        bsdf.inputs["Roughness"].default_value = rough if rough is not None else 0.55
        return mat
    coord = nodes.new("ShaderNodeTexCoord")
    mapping = nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = (scale, scale, scale)
    links.new(coord.outputs["Object"], mapping.inputs["Vector"])

    def image(path, colour):
        n = nodes.new("ShaderNodeTexImage")
        n.image = bpy.data.images.load(path, check_existing=True)
        n.image.colorspace_settings.name = "sRGB" if colour else "Non-Color"
        n.projection = "BOX"
        n.projection_blend = 0.25
        links.new(mapping.outputs["Vector"], n.inputs["Vector"])
        return n

    diff = image(tex["diffuse"], True)
    grey = nodes.new("ShaderNodeRGBToBW")
    links.new(diff.outputs["Color"], grey.inputs["Color"])
    mul = nodes.new("ShaderNodeVectorMath")
    mul.operation = "SCALE"
    links.new(grey.outputs["Val"], mul.inputs["Scale"])
    mul.inputs[0].default_value = tuple(2.2 * c for c in tint)
    links.new(mul.outputs["Vector"], bsdf.inputs["Base Color"])
    if "rough" in tex:
        links.new(image(tex["rough"], False).outputs["Color"], bsdf.inputs["Roughness"])
    if "normal" in tex:
        nm = nodes.new("ShaderNodeNormalMap")
        nm.inputs["Strength"].default_value = normal_strength
        links.new(image(tex["normal"], False).outputs["Color"], nm.inputs["Color"])
        links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def box(name, size, loc, mat, rot=(0, 0, 0), bevel=0.0):
    o = bproc.object.create_primitive("CUBE")
    o.set_name(name)
    o.set_scale([size[0] / 2, size[1] / 2, size[2] / 2])
    o.persist_transformation_into_mesh(location=False, rotation=False, scale=True)
    o.set_location(loc)
    o.set_rotation_euler(rot)
    bo = o.blender_obj
    if bevel > 0:
        m = bo.modifiers.new("bevel", "BEVEL")
        m.width = min(bevel, min(size) / 2 - 1e-3)
        m.segments = 4
        with bpy.context.temp_override(object=bo, active_object=bo, selected_objects=[bo]):
            bpy.ops.object.modifier_apply(modifier=m.name)
        for p in bo.data.polygons:
            p.use_smooth = True
    o.replace_materials(mat)
    o.set_cp("category_id", 0)
    o.set_cp("cabin_part", name)
    return o


def build_cabin(rng, textures, open_side, driver_x=0.38, occupied=()):
    seat_name = rng.choice(list(SEAT_TINTS))
    seat_tex = rng.choice(textures["seat"]) if textures["seat"] else None
    seat = textured_material("seat", seat_tex, SEAT_TINTS[seat_name], rng.uniform(3, 7))
    seat_dark = textured_material("seat_base", seat_tex, tuple(c * 0.6 for c in SEAT_TINTS[seat_name]), 5)
    panel_name = rng.choice(list(PANEL_TINTS))
    panel = textured_material("panel", None, PANEL_TINTS[panel_name], 1, rough=rng.uniform(0.35, 0.7))
    carpet_name = rng.choice(list(CARPET_TINTS))
    carpet_tex = rng.choice(textures["carpet"]) if textures["carpet"] else None
    carpet = textured_material("carpet", carpet_tex, CARPET_TINTS[carpet_name], rng.uniform(4, 9), 1.0)
    mat_tint = rng.choice(list(CARPET_TINTS.values()))
    mats = textured_material("mat", carpet_tex, mat_tint, 10, 1.0)
    headliner = textured_material("headliner", seat_tex, (0.45, 0.43, 0.4), 6, 0.3)

    parts = []
    B = lambda *a, **k: parts.append(box(*a, **k))  # noqa: E731
    B("floor", (1.6, 2.6, 0.04), (0, 0.2, -0.02), carpet)
    B("tunnel", (0.24, 1.8, 0.12), (0, 0.45, 0.06), carpet, bevel=0.04)
    for s in (-1, 1):
        B(f"floor_mat_{s}", (0.46, 0.36, 0.012), (s * 0.4, 0.12, 0.006), mats, bevel=0.004)
    # Rear bench: 60/40 split cushions on a base, reclined back, headrests.
    split = rng.choice([-1, 1])
    wl, wr = (0.78, 0.52) if split > 0 else (0.52, 0.78)
    B("rear_base", (1.34, 0.48, 0.30), (0, -0.37, 0.15), seat_dark)
    B("rear_cushion_l", (wl - 0.01, 0.54, 0.16), (-0.66 + wl / 2, -0.37, 0.38), seat, bevel=0.05)
    B("rear_cushion_r", (wr - 0.01, 0.54, 0.16), (0.66 - wr / 2, -0.37, 0.38), seat, bevel=0.05)
    tilt = math.radians(rng.uniform(15, 22))
    for nm, w, x in (("rear_back_l", wl, -0.66 + wl / 2), ("rear_back_r", wr, 0.66 - wr / 2)):
        B(nm, (w - 0.01, 0.15, 0.64), (x, -0.62 - 0.32 * math.sin(tilt) - 0.05, 0.46 + 0.32 * math.cos(tilt)), seat, rot=(tilt, 0, 0), bevel=0.05)
    top_y, top_z = -0.67 - 0.64 * math.sin(tilt), 0.46 + 0.64 * math.cos(tilt)
    for x in (-0.42, 0.42):
        B(f"rear_headrest_{x}", (0.26, 0.11, 0.16), (x, top_y, min(top_z + 0.06, 1.12)), seat, rot=(tilt, 0, 0), bevel=0.04)
    B("parcel_shelf", (1.5, 0.3, 0.03), (0, -1.08, 0.98), panel)
    B("rear_wall", (1.6, 0.05, 1.0), (0, -1.25, 0.5), panel)
    # Front seats (backs face the rear cabin), console, dashboard.
    ftilt = math.radians(rng.uniform(12, 20))
    for s in (-1, 1):
        B(f"front_base_{s}", (0.46, 0.44, 0.30), (s * 0.38, 0.62, 0.15), seat_dark)
        B(f"front_cushion_{s}", (0.5, 0.5, 0.14), (s * 0.38, 0.62, 0.37), seat, bevel=0.05)
        B(f"front_back_{s}", (0.48, 0.13, 0.52), (s * 0.38, 0.40 - 0.26 * math.sin(ftilt), 0.44 + 0.26 * math.cos(ftilt)), seat, rot=(ftilt, 0, 0), bevel=0.05)
        B(f"front_headrest_{s}", (0.24, 0.1, 0.15), (s * 0.38, 0.40 - 0.6 * math.sin(ftilt), 0.44 + 0.6 * math.cos(ftilt)), seat, rot=(ftilt, 0, 0), bevel=0.04)
    B("console", (0.2, 0.45, 0.32), (0, 0.66, 0.24), panel, bevel=0.03)
    wheel_tilt = math.radians(rng.uniform(55, 70))
    bm = bmesh.new()
    procedural_objects.add_torus(bm, rng.uniform(0.17, 0.19), 0.016, 0, rot=Matrix.Rotation(wheel_tilt, 4, "X"), u=40, v=10)
    w, _ = procedural_objects._finish(bm, "steering_wheel", [textured_material("wheel", None, (0.02, 0.02, 0.02), 1, rough=0.6)])
    w.set_location((driver_x, 1.02, 0.78))
    w.set_cp("category_id", 0)
    w.set_cp("cabin_part", "steering_wheel")
    parts.append(w)
    B("wheel_hub", (0.14, 0.05, 0.14), (driver_x, 1.03, 0.78), panel, rot=(wheel_tilt, 0, 0), bevel=0.03)
    B("steering_column", (0.07, 0.3, 0.07), (driver_x, 1.17, 0.85), panel, rot=(wheel_tilt - math.pi / 2, 0, 0), bevel=0.02)
    B("dashboard", (1.5, 0.45, 0.35), (0, 1.35, 0.78), panel, bevel=0.06)
    B("firewall", (1.6, 0.05, 0.8), (0, 1.55, 0.4), panel)
    # Sides: doors (removed on the open side), pillars, roof.
    for s in (-1, 1):
        if s != open_side:
            B(f"door_{s}", (0.06, 2.3, 0.92), (s * 0.81, 0.15, 0.46), panel)
            B(f"armrest_{s}", (0.1, 0.5, 0.06), (s * 0.75, -0.3, 0.66), panel, bevel=0.02)
            # Door pocket: a bin between the door and a lip below the armrest.
            B(f"door_pocket_floor_{s}", (0.09, 0.55, 0.02), (s * 0.735, -0.4, 0.21), panel)
            B(f"door_pocket_lip_{s}", (0.02, 0.55, 0.13), (s * 0.68, -0.4, 0.265), panel, bevel=0.006)
        for nm, y, w in (("a_pillar", 1.25, 0.12), ("b_pillar", 0.42, 0.12), ("c_pillar", -1.0, 0.3)):
            B(f"{nm}_{s}", (0.06, w, 0.36), (s * 0.81, y, 1.1), panel)
    B("roof", (1.68, 2.6, 0.05), (0, 0.15, 1.3), headliner)

    # Seat frames (where people sit), buckles, and retracted belts on empty seats.
    frames = {}
    for s in (-1, 1):
        name = f"front_{'right' if s > 0 else 'left'}"
        frames[name] = procedural_people.seat_frame(name, s * 0.38, 0.44, (0.40 - 0.26 * math.sin(ftilt), 0.44 + 0.26 * math.cos(ftilt)), 0.13, ftilt, 0.0)
    for name, x in (("rear_left", -0.42), ("rear_middle", 0.0), ("rear_right", 0.42)):
        frames[name] = procedural_people.seat_frame(name, x, 0.46, (-0.62 - 0.32 * math.sin(tilt) - 0.05, 0.46 + 0.32 * math.cos(tilt)), 0.15, tilt,
                                                    0.12 if x == 0 else 0.0)
    plastic = textured_material("buckle", None, (0.015, 0.015, 0.015), 1, rough=0.4)
    strap = textured_material("belt", None, rng.choice([(0.015, 0.015, 0.018), (0.1, 0.1, 0.1), (0.2, 0.17, 0.12)]), 1, rough=0.8)
    for x in (-0.28, -0.05, 0.08, 0.3):
        B(f"buckle_{x}", (0.032, 0.02, 0.07), (x + rng.gauss(0, 0.01), -0.62, 0.5), plastic, rot=(tilt, 0, 0), bevel=0.006)
    for s in (-1, 1):
        B(f"front_buckle_{s}", (0.032, 0.02, 0.08), (s * 0.13, 0.42, 0.5), plastic, rot=(ftilt, 0, 0), bevel=0.006)
    belts = []
    for name in ("rear_left", "rear_right", "front_left", "front_right"):
        if name in occupied:
            continue
        s = -1 if "left" in name else 1
        if name.startswith("rear"):
            n = (0, math.cos(tilt), math.sin(tilt))
            p0, p1 = (s * 0.6, top_y + 0.16, top_z - 0.04), (s * 0.58, -0.6, 0.5)
        else:
            n = (-s, 0, 0)
            p0, p1 = (s * 0.76, 0.43, 1.12), (s * 0.7, 0.47, 0.42)
        o = procedural_people._to_object(procedural_people.make_belt(p0, p1, n), f"belt_{name}", [strap])
        parts.append(o)
        belts.append(name)
    for o in parts:
        o.enable_rigidbody(False, collision_shape="MESH", friction=0.9)
    info = {"seat_colour": seat_name, "seat_texture": seat_tex["id"] if seat_tex else None,
            "panel_colour": panel_name, "carpet_colour": carpet_name, "split": "60/40" if split > 0 else "40/60",
            "open_door_side": {-1: "left", 1: "right", 0: None}[open_side],
            "door_pockets": [s for s in (-1, 1) if s != open_side], "retracted_belts": belts}
    return parts, info, frames


# ----------------------------------------------------------------- objects


def import_model(path, target, max_faces, min_aspect):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    new = [o for o in bpy.data.objects if o not in before]
    meshes = [o for o in new if o.type == "MESH" and len(o.data.polygons) > 0]
    for o in meshes:
        mw = o.matrix_world.copy()
        o.parent = None
        o.matrix_world = mw
        for m in list(o.modifiers):
            o.modifiers.remove(m)
        if o.data.shape_keys:
            o.shape_key_clear()
    for o in new:
        if o not in meshes:
            bpy.data.objects.remove(o, do_unlink=True)
    if not meshes:
        raise ValueError("no mesh")
    if len(meshes) > 1:
        with bpy.context.temp_override(active_object=meshes[0], object=meshes[0], selected_objects=meshes, selected_editable_objects=meshes):
            bpy.ops.object.join()
    obj = meshes[0]
    if obj.data.users > 1:
        obj.data = obj.data.copy()
    obj.data.transform(obj.matrix_world)
    obj.matrix_world = Matrix.Identity(4)
    n = len(obj.data.vertices)
    co = np.empty(n * 3)
    obj.data.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3)
    lo, hi = co.min(0), co.max(0)
    dims = hi - lo
    if dims.max() <= 1e-6:
        raise ValueError("degenerate")
    sd = np.sort(dims)[::-1]
    if min_aspect and sd[0] / max(sd[1], 1e-6) < min_aspect:
        raise ValueError("aspect")
    s = target / dims.max()
    obj.data.transform(Matrix.Diagonal((s, s, s, 1.0)) @ Matrix.Translation(Vector(-(lo + hi) / 2)))
    faces = len(obj.data.polygons)
    if faces > max_faces:
        m = obj.modifiers.new("dec", "DECIMATE")
        m.ratio = max_faces / faces
        with bpy.context.temp_override(object=obj, active_object=obj, selected_objects=[obj]):
            bpy.ops.object.modifier_apply(modifier=m.name)
    return bproc.types.MeshObject(obj), (dims * s).tolist()


def region_of(c, bottom_z, driver_side):
    """Natural-language location from the object's final world position."""
    x, y = c[0], c[1]
    side = "right" if x > 0 else "left"
    behind = "driver's seat" if side == driver_side else "front passenger seat"
    if abs(x) > 0.64 and 0.17 < bottom_z < 0.4 and -0.72 < y < -0.08:
        return f"door_pocket_{side}", f"in the {side} rear door pocket"
    if abs(x) <= 0.13 and 0.4 < y < 0.95 and bottom_z > 0.3:
        return "centre_console", "on the centre console between the front seats"
    if y > 1.1 and bottom_z > 0.55:
        return "dashboard", "on the dashboard"
    if 0.3 < y < 0.95 and bottom_z > 0.28:
        seat = "driver's seat" if side == driver_side else "front passenger seat"
        return f"front_seat_{side}", f"on the {seat}"
    if bottom_z > 0.28 and -0.75 < y < -0.05:
        if abs(x) <= 0.2:
            return "rear_seat_middle", "in the middle of the rear seat"
        return f"rear_seat_{side}", f"on the {side} side of the rear seat (behind the {behind})"
    if bottom_z < 0.2 and y < 0.4:
        if abs(x) <= 0.13:
            return "rear_floor_middle", "on the floor between the rear footwells"
        return f"rear_footwell_{side}", f"in the {side} rear footwell (behind the {behind})"
    if bottom_z < 0.2:
        return f"front_footwell_{side}", f"on the floor under the {behind}"
    return "rear_seat_edge", "at the front edge of the rear seat"


def pose_of(obj, local_dims):
    R = np.array(obj.get_local2world_mat())[:3, :3]
    up = int(np.argmax([abs(R[2, i]) / max(np.linalg.norm(R[:, i]), 1e-9) for i in range(3)]))
    order = np.argsort(local_dims)
    d = np.sort(local_dims)
    if up == order[0] and d[0] < 0.6 * d[1]:
        return "lying flat"
    if up == order[2] and d[2] > 1.4 * d[1]:
        return "standing upright"
    if up != order[2] and d[2] > 1.4 * d[1]:
        return "lying on its side"
    return None


def project(p, cam, scene, fisheye):
    """(u, v, in_front) in 0..1 image coordinates, for perspective or equisolid fisheye cameras."""
    if fisheye is None:
        v = world_to_camera_view(scene, cam, p)
        return v.x, v.y, v.z > 0
    q = cam.matrix_world.inverted() @ p  # camera looks along -z
    theta = math.atan2(math.hypot(q.x, q.y), -q.z)
    if theta > fisheye["fov"] / 2:
        return -1.0, -1.0, False
    r_mm = 2 * fisheye["lens_mm"] * math.sin(theta / 2)
    phi = math.atan2(q.y, q.x)
    W, H = scene.render.resolution_x, scene.render.resolution_y
    px_per_mm = W / fisheye["sensor_mm"]
    return 0.5 + r_mm * math.cos(phi) * px_per_mm / W, 0.5 + r_mm * math.sin(phi) * px_per_mm / H, True


def visibility(obj, cam, scene, depsgraph, rng, fisheye=None, samples=300):
    me = obj.blender_obj.data
    n = len(me.vertices)
    idx = rng.choice(n, min(samples, n), replace=False)
    mw = obj.blender_obj.matrix_world
    cam_loc = cam.matrix_world.translation
    in_frame = visible = 0
    for i in idx:
        p = mw @ me.vertices[int(i)].co
        u, v, front = project(p, cam, scene, fisheye)
        if not front or not (0 <= u <= 1 and 0 <= v <= 1):
            continue
        in_frame += 1
        d = p - cam_loc
        dist = d.length
        hit, loc, _, _, hobj, _ = scene.ray_cast(depsgraph, cam_loc, d.normalized(), distance=dist + 1e-3)
        if not hit or hobj.original == obj.blender_obj or (loc - cam_loc).length >= dist - 5e-3:
            visible += 1
    total = len(idx)
    return {"in_frame_fraction": round(in_frame / total, 3),
            "unoccluded_fraction": round(visible / in_frame, 3) if in_frame else 0.0}


# -------------------------------------------------------------------- main


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--assets", required=True)
    ap.add_argument("--output", required=True)
    ap.add_argument("--index", type=int, required=True)
    ap.add_argument("--cpu", action="store_true", help="render on CPU (testing only)")
    args = ap.parse_args()

    cfg = json.loads(Path(args.config).read_text())
    manifest = json.loads((Path(args.assets) / "manifest.json").read_text())
    out = Path(args.output)
    for d in ("images", "masks", "meta"):
        (out / d).mkdir(parents=True, exist_ok=True)
    stem = f"{args.index:05d}"
    seed = cfg["seed"] * 1000 + args.index
    rng = random.Random(seed)
    nrng = np.random.default_rng(seed)
    W, H = cfg["resolution"]

    bproc.init()
    bproc.renderer.set_max_amount_of_samples(cfg["render_samples"])
    bproc.renderer.set_noise_threshold(0.02)
    if args.cpu:
        bproc.renderer.set_render_devices(use_only_cpu=True)
    else:
        bproc.renderer.set_render_devices(desired_gpu_device_type=["OPTIX", "CUDA"])
        bproc.renderer.set_denoiser("OPTIX")
    bproc.renderer.enable_diffuse_color_output()

    modes = cfg["camera_modes"]
    mode = rng.choices(list(modes), weights=list(modes.values()))[0]
    open_side = rng.choice([-1, 1]) if mode == "open_door" else 0
    driver_x = 0.38 if cfg["driver_side"] == "right" else -0.38
    pcfg = cfg.get("people", {})
    driver_seat = "front_right" if driver_x > 0 else "front_left"
    passenger_seat = "front_left" if driver_x > 0 else "front_right"
    occupants = {}
    if rng.random() < pcfg.get("driver", 0):
        occupants[driver_seat] = "driver"
    if rng.random() < pcfg.get("front_passenger", 0):
        occupants[passenger_seat] = "passenger"
    for seat in ("rear_left", "rear_middle", "rear_right"):
        if seat != "rear_middle" and rng.random() < pcfg.get("child_seat", 0):
            occupants[seat] = "child_seat"
        elif rng.random() < pcfg.get("rear_seat", 0) * (0.4 if seat == "rear_middle" else 1.0):
            occupants[seat] = "passenger"
    cabin, cabin_info, frames = build_cabin(rng, manifest["textures"], open_side, driver_x, occupied=set(occupants))
    people, people_info = [], []
    for seat, role in occupants.items():
        frame = frames[seat]
        outer = 1 if frame["x"] > 0.1 else -1 if frame["x"] < -0.1 else rng.choice([-1, 1])
        if role == "child_seat":
            o, info = procedural_people.make_child_seat(rng, frame)
        else:
            o, info = procedural_people.make_person(rng, frame, role, outer, wheel=(driver_x, 1.02, 0.78) if role == "driver" else None,
                                                    belt=rng.random() < pcfg.get("seat_belt", 0.7))
        o.enable_rigidbody(False, collision_shape="MESH", friction=0.9)
        people.append(o)
        people_info.append(info)
    occupied_x = {"front": [frames[k]["x"] for k in occupants if k.startswith("front")],
                  "rear": [frames[k]["x"] for k in occupants if k.startswith("rear")]}

    # ---- choose and import objects
    cats = {c["id"]: c for c in cfg["categories"]}
    by_cat = {}
    for m in manifest["models"]:
        by_cat.setdefault(m["category"], []).append(m)
    proc_frac = cfg.get("procedural_fraction", {})
    usable = [c for c in cats if by_cat.get(c) or proc_frac.get(c, 0) > 0]
    cw = cfg.get("category_weights", {})
    weight = {c: cw.get(c, cw.get("default_detector", 1.5) if cats[c]["detector_class"] else cw.get("default_other", 1.0)) for c in usable}
    max_per = cfg.get("max_per_image", {})
    lo, hi = cfg["objects_per_image"]
    n_obj = 0 if rng.random() < cfg["empty_cabin_fraction"] else rng.choices(range(lo, hi + 1), weights=[3, 4, 3, 2, 1][: hi - lo + 1])[0]

    placed, chosen = [], []
    attempts = 0
    while len(placed) < n_obj and attempts < n_obj * 4:
        attempts += 1
        pool = [c for c in usable if chosen.count(c) < max_per.get(c, 1)] or usable
        cid = rng.choices(pool, weights=[weight[c] for c in pool])[0]
        cat = cats[cid]
        procedural = cid in procedural_objects.BUILDERS and (not by_cat.get(cid) or rng.random() < proc_frac.get(cid, 0))
        model = None if procedural else rng.choice(by_cat[cid])
        try:
            if procedural:
                obj, dims, model = procedural_objects.BUILDERS[cid](rng, f"{seed}-{attempts}")
                target = max(dims)
            else:
                target = cat["size_m"] * rng.uniform(0.85, 1.15)
                obj, dims = import_model(model["path"], target, cfg["max_faces"], cat.get("min_aspect"))
        except Exception as e:  # noqa: BLE001 - a bad asset must not abort the image
            print(f"skip {'procedural' if procedural else model['uid']} ({cid}): {e}", file=sys.stderr)
            continue
        k = len(placed) + 1
        obj.set_name(f"item_{k}_{cid}")
        obj.set_cp("category_id", k)
        small = cfg.get("small_item_surfaces")
        if small and target <= cfg.get("small_item_max_m", 0.2):
            options = {k: v for k, v in small.items() if (k != "door_pocket" or cabin_info["door_pockets"])
                       and (k != "front_seat" or len(occupied_x["front"]) < 2)}
            surface = rng.choices(list(options), weights=list(options.values()))[0]
        else:
            surface = "floor" if target <= 0.36 and rng.random() < cat["floor_weight"] else "seat"
            if surface == "seat" and len(occupied_x["front"]) < 2 and rng.random() < cfg.get("large_item_front_seat_fraction", 0):
                surface = "front_seat"
        obj.set_cp("surface", surface)
        obj.enable_rigidbody(True, collision_shape="CONVEX_HULL", mass=max(0.05, target * 2), friction=0.8, linear_damping=0.3, angular_damping=0.3)
        placed.append({"obj": obj, "cat": cat, "model": model, "local_dims": dims, "small": target <= 0.2})
        chosen.append(cid)

    clutter, clutter_info = [], []
    ccfg = cfg.get("clutter", {})
    if ccfg:
        weights = ccfg["weights"]
        for i in range(rng.randint(*ccfg["per_image"])):
            kind = rng.choices(list(weights), weights=list(weights.values()))[0]
            try:
                o, dims, info = procedural_objects.CLUTTER_BUILDERS[kind](rng, f"{seed}-c{i}")
            except Exception as e:  # noqa: BLE001
                print(f"skip clutter {kind}: {e}", file=sys.stderr)
                continue
            o.set_name(f"clutter_{i}_{kind}")
            o.set_cp("category_id", 0)
            options = {k: v for k, v in cfg["small_item_surfaces"].items() if (k != "door_pocket" or cabin_info["door_pockets"])
                       and (k != "front_seat" or len(occupied_x["front"]) < 2)}
            surface = rng.choices(list(options), weights=list(options.values()))[0]
            o.set_cp("surface", surface)
            o.enable_rigidbody(True, collision_shape="CONVEX_HULL", mass=0.05, friction=0.8, linear_damping=0.3, angular_damping=0.3)
            clutter.append(o)
            clutter_info.append({**info, "placement": surface})

    # Some bags and clothes are dropped on top of a small item (partial occlusion).
    covers = {}
    smalls = [p for p in placed if p["small"]]
    for p in placed:
        if smalls and p["cat"]["id"] in cfg.get("cover_categories", []) and rng.random() < cfg.get("cover_fraction", 0):
            covers[p["obj"].get_name()] = rng.choice(smalls)["obj"]
    placed.sort(key=lambda p: p["obj"].get_name() in covers)  # covered items must be posed first

    def free_x(row, lo, hi):
        for _ in range(20):
            x = rng.uniform(lo, hi)
            if all(abs(x - ox) > 0.24 for ox in occupied_x[row]):
                return x
        return x

    def sample_pose(o):
        surface = o.get_cp("surface")
        if o.get_name() in covers:
            t = covers[o.get_name()].get_location()
            loc = [t[0] + rng.gauss(0, 0.05), t[1] + rng.gauss(0, 0.05), t[2] + 0.3]
        elif surface == "floor":
            s = rng.choice([-1, 1])
            loc = [s * rng.uniform(0.18, 0.6), rng.uniform(-0.04, 0.28), 0.25]
        elif surface == "seat_edge":
            loc = [free_x("rear", -0.55, 0.55), rng.uniform(-0.16, -0.1), 0.6]
        elif surface == "seat_crease":
            loc = [free_x("rear", -0.55, 0.55), rng.uniform(-0.6, -0.54), 0.62]
        elif surface == "console":
            loc = [rng.uniform(-0.06, 0.06), rng.uniform(0.47, 0.85), 0.5]
        elif surface == "front_seat":
            free = [s for s in (-1, 1) if all(abs(s * 0.38 - ox) > 0.1 for ox in occupied_x["front"])] or [-1, 1]
            loc = [rng.choice(free) * rng.uniform(0.22, 0.54), rng.uniform(0.45, 0.8), 0.68]
        elif surface == "front_footwell":
            loc = [rng.choice([-1, 1]) * rng.uniform(0.22, 0.6), rng.uniform(0.9, 1.2), 0.25]
        elif surface == "dashboard":
            loc = [rng.uniform(-0.6, 0.6), rng.uniform(1.2, 1.45), 1.1]
        elif surface == "door_pocket":
            s = rng.choice(cabin_info["door_pockets"])
            loc = [s * 0.735, rng.uniform(-0.62, -0.18), 0.36]
        else:
            loc = [free_x("rear", -0.55, 0.55), rng.uniform(-0.52, -0.18), 0.72]
        o.set_location(loc)
        o.set_rotation_euler([rng.uniform(0, 2 * math.pi) for _ in range(3)])

    objs = [p["obj"] for p in placed] + clutter
    if objs:
        bproc.object.sample_poses(objs, sample_pose_func=sample_pose, objects_to_check_collisions=objs + cabin + people, max_tries=200)
        bproc.object.simulate_physics_and_fix_final_poses(min_simulation_time=2, max_simulation_time=10, check_object_interval=1)

    # Drop anything that left the cabin during simulation.
    kept = []
    for p in placed:
        bb = np.array(p["obj"].get_bound_box())
        c = bb.mean(0)
        if abs(c[0]) > 0.8 or not (-1.2 < c[1] < 1.5) or bb[:, 2].min() < -0.05 or c[2] > 1.25:
            print(f"dropped {p['obj'].get_name()} ({p['obj'].get_cp('surface')}): centre={np.round(c, 2).tolist()} "
                  f"bottom={bb[:, 2].min():.2f}", file=sys.stderr)
            p["obj"].delete()
            continue
        p["centre"], p["bottom_z"] = c, float(bb[:, 2].min())
        kept.append(p)
    placed = kept
    for o in list(clutter):
        c = np.array(o.get_bound_box()).mean(0)
        if abs(c[0]) > 0.8 or not (-1.2 < c[1] < 1.5) or c[2] < -0.05 or c[2] > 1.25:
            i = clutter.index(o)
            clutter_info.pop(i)
            clutter.pop(i)
            o.delete()

    # ---- camera
    focus = [p for p in placed if p["cat"]["id"] in cfg.get("aim_categories", [])]
    if focus and rng.random() < cfg.get("aim_at_target_fraction", 0):
        aim = rng.choice(focus)["centre"] + np.array([rng.gauss(0, 0.06), rng.gauss(0, 0.06), 0])
    elif placed:
        aim = np.mean([p["centre"] for p in placed], 0) + np.array([rng.gauss(0, 0.08), rng.gauss(0, 0.08), 0])
    else:
        aim = np.array([rng.uniform(-0.4, 0.4), rng.uniform(-0.4, 0.2), rng.uniform(0.1, 0.45)])
    if mode == "front_roof":
        cam = np.array([rng.uniform(-0.15, 0.15), rng.uniform(0.95, 1.15), rng.uniform(1.2, 1.26)])
        fov = rng.uniform(85, 105)
    elif mode == "overhead":
        cam = np.array([rng.uniform(-0.2, 0.2), rng.uniform(-0.12, 0.12), rng.uniform(1.12, 1.22)])
        fov = rng.uniform(90, 110)
    elif mode == "front_cabin":
        # Windscreen-top camera looking back over the front seats to the rear bench
        # (the deployment view: driver, front passenger seat and rear seat all in frame).
        # Mirror position, just behind the dashboard edge so the dash does not hide the front seats.
        cam = np.array([rng.uniform(-0.1, 0.1), rng.uniform(1.03, 1.12), rng.uniform(1.08, 1.2)])
        aim = np.array([rng.gauss(0, 0.08), rng.uniform(-0.45, 0.05), rng.uniform(0.25, 0.45)])
        fov = rng.uniform(95, 120)
    elif mode == "rear_view":
        # Rear roof (dome-light) camera above the rear bench, looking forward and down: it sees the
        # rear seat, the footwells and the backs of the front seats. (A camera behind the rear
        # headrests only sees the back of the rear bench.)
        cam = np.array([rng.uniform(-0.15, 0.15), rng.uniform(-0.82, -0.66), rng.uniform(1.2, 1.25)])
        aim = np.array([rng.gauss(0, 0.1), rng.uniform(-0.25, 0.35), rng.uniform(0.15, 0.45)])
        fov = rng.uniform(95, 115)
    elif mode == "fisheye_roof":
        cam = np.array([rng.uniform(-0.05, 0.05), rng.uniform(0.0, 0.3), rng.uniform(1.2, 1.25)])
        fov = rng.uniform(180, 200)
        aim = cam + np.array([rng.gauss(0, 0.04), rng.gauss(0, 0.04), -1.0])
    else:
        cam = np.array([open_side * rng.uniform(0.95, 1.2), rng.uniform(-0.45, 0.05), rng.uniform(0.8, 1.12)])
        fov = rng.uniform(65, 85)
    bproc.camera.set_resolution(W, H)
    bproc.camera.set_intrinsics_from_blender_params(lens=math.radians(min(fov, 120)), lens_unit="FOV", clip_start=0.01, clip_end=20)
    # Fisheye: car front points left or right in the image (LeftInCAR has it on the left).
    inplane = rng.choice([math.pi / 2, -math.pi / 2]) + rng.gauss(0, 0.05) if mode == "fisheye_roof" else rng.gauss(0, 0.04)
    rot = bproc.camera.rotation_from_forward_vec(aim - cam, inplane_rot=inplane)
    bproc.camera.add_camera_pose(bproc.math.build_transformation_mat(cam, rot))
    fisheye = None
    if mode == "fisheye_roof":
        cd = bpy.context.scene.camera.data
        cd.type = "PANO"
        cd.panorama_type = "FISHEYE_EQUISOLID"
        cd.fisheye_fov = math.radians(fov)
        cd.sensor_fit = "HORIZONTAL"
        # Horizon circle (theta=90 deg) radius 1.3-1.7x half the image height: like LeftInCAR,
        # the circle is cut off at the top and bottom of the frame.
        half_h_mm = cd.sensor_width * H / W / 2
        cd.fisheye_lens = half_h_mm * rng.uniform(1.3, 1.7) / (2 * math.sin(math.radians(45)))
        fisheye = {"lens_mm": cd.fisheye_lens, "sensor_mm": cd.sensor_width, "fov": math.radians(fov)}

    # ---- lighting
    night = rng.random() < cfg.get("night_fraction", 0.15)
    hdris = [h for h in manifest["hdris"] if h["night"] == night] or manifest["hdris"]
    hdri = rng.choice(hdris)
    strength = rng.uniform(0.5, 1.5) if night else rng.uniform(0.4, 1.6)
    bproc.world.set_world_background_hdr_img(hdri["path"], strength=strength, rotation_euler=[0, 0, rng.uniform(0, 2 * math.pi)])
    interior = None
    if night or rng.random() < 0.3:
        light = bproc.types.Light()
        light.set_type("POINT")
        light.set_location([rng.uniform(-0.2, 0.2), rng.uniform(-0.3, 0.3), 1.2])
        light.set_energy(rng.uniform(12, 35) if night else rng.uniform(2, 10))
        light.set_color([1.0, rng.uniform(0.8, 0.92), rng.uniform(0.62, 0.8)])
        interior = round(light.get_energy(), 2)
    bpy.context.scene.view_settings.exposure = rng.uniform(-0.2, 0.9) if not night else rng.uniform(0.3, 1.4)

    # ---- visibility (before render, geometry is final)
    bpy.context.scene.frame_set(0)
    scene, camobj = bpy.context.scene, bpy.context.scene.camera
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for p in placed:
        p["vis"] = visibility(p["obj"], camobj, scene, depsgraph, nrng, fisheye)

    # Must run after every object exists: BlenderProc assigns pass indices here.
    bproc.renderer.enable_segmentation_output(map_by=["category_id"], default_values={"category_id": 0})
    data = bproc.renderer.render()
    print("segmap ids/pixels:", dict(zip(*[a.tolist() for a in np.unique(np.asarray(data["category_id_segmaps"][0]), return_counts=True)])))
    rgb = np.asarray(data["colors"][0])[..., :3]
    seg = np.asarray(data["category_id_segmaps"][0]).astype(np.uint8)
    diffuse = np.asarray(data["diffuse"][0])[..., :3]
    if diffuse.dtype != np.uint8:
        diffuse = np.clip(diffuse * 255 if diffuse.max() <= 1.0 else diffuse, 0, 255).astype(np.uint8)

    from PIL import Image, ImageFilter  # installed into Blender's Python by the setup job
    post = cfg.get("camera_effects", {})
    img = Image.fromarray(rgb.astype(np.uint8))
    effects = {}
    if rng.random() < post.get("blur_probability", 0):
        effects["blur_px"] = round(rng.uniform(*post["blur_px"]), 2)
        img = img.filter(ImageFilter.GaussianBlur(effects["blur_px"]))
    if post.get("noise_sigma"):
        effects["noise_sigma"] = round(rng.uniform(*post["noise_sigma"]), 2)
        arr = np.asarray(img).astype(np.float32)
        arr += nrng.normal(0, effects["noise_sigma"], arr.shape[:2] + (1,)) + nrng.normal(0, effects["noise_sigma"] / 2, arr.shape)
        img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    effects["jpeg_quality"] = rng.randint(*post.get("jpeg_quality", [94, 94]))
    img.save(out / "images" / f"{stem}.jpg", quality=effects["jpeg_quality"])
    Image.fromarray(seg).save(out / "masks" / f"{stem}.png")

    # ---- per-object facts and descriptions
    records = []
    for k, p in enumerate(placed, start=1):
        mask = seg == p["obj"].get_cp("category_id")
        px = int(mask.sum())
        cat = p["cat"]
        rec = {
            "instance_id": int(p["obj"].get_cp("category_id")), "category": cat["id"], "detector_class": cat["detector_class"],
            "noun": cat["noun"], "model": {k2: p["model"][k2] for k2 in ("uid", "name", "license", "author", "source", "style") if k2 in p["model"]},
            "procedural": p["model"]["license"] == "generated", "placement": p["obj"].get_cp("surface"),
            "size_cm": round(100 * max(p["local_dims"])), "visible_pixels": px, **p["vis"],
        }
        rec["region"], rec["location_phrase"] = region_of(p["centre"], p["bottom_z"], cfg["driver_side"])
        rec["pose"] = pose_of(p["obj"], p["local_dims"]) if cat["pose"] else None
        style = p["model"].get("style") or {}
        if style.get("type") == "phone":
            rec["screen_facing"] = procedural_objects.screen_facing(p["obj"])
            rec["screen"] = style["screen"]
        rec["annotated"] = px >= 80
        if rec["annotated"]:
            ys, xs = np.nonzero(mask)
            rec["bbox_xywh"] = [int(xs.min()), int(ys.min()), int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1)]
            rec["segmentation"] = rle_encode(mask)
            rec["colour"] = describe_colour(diffuse[mask], nrng)
            rec["difficult"] = rec["unoccluded_fraction"] < 0.3 or px < 400
        records.append(rec)

    for p, rec in zip(placed, records):
        if not rec["annotated"]:
            continue
        cat = cats[rec["category"]]
        noun, colour, detail = rec["noun"], (rec["colour"]["phrase"] or ""), rec["colour"]["detail"]
        bare = noun[8:] if noun.startswith("pair of ") else noun
        if noun.startswith("pair of "):
            head = f"a pair of {colour + ' ' if colour else ''}{bare}"
        else:
            phrase = f"{colour} {noun}".strip()
            head = f"{article(phrase)} {phrase}"
        if detail:
            head += f" with {detail} details"
        parts = [head[0].upper() + head[1:]]
        if rec["pose"]:
            parts.append(rec["pose"] + ("," if detail else ""))
        if rec.get("screen_facing") in ("up", "down"):
            lit = rec["screen"] == "on" and rec["screen_facing"] == "up"
            cracked = rec["screen"] == "cracked" and rec["screen_facing"] == "up"
            parts.append(f"with its screen facing {rec['screen_facing']}" + (" and lit" if lit else " and cracked" if cracked else ""))
        parts.append(rec["location_phrase"])
        sentence = " ".join(parts)
        near = [(np.linalg.norm(p["centre"] - q["centre"]), r) for q, r in zip(placed, records) if r is not rec and r["annotated"]]
        near = [x for x in near if x[0] < 0.35]
        if near:
            r = min(near, key=lambda x: x[0])[1]
            nphrase = r["noun"][8:] if r["noun"].startswith("pair of ") else r["noun"]
            c2 = r["colour"]["phrase"]
            other = f"{c2 + ' ' if c2 else ''}{nphrase}"
            sentence += f", next to {'some' if r['noun'].startswith('pair of ') else article(other)} {other}"
        sentence += "."
        notes = []
        if rec["unoccluded_fraction"] < 0.6:
            notes.append("partly hidden from view")
        if rec["in_frame_fraction"] < 0.7:
            notes.append("partly outside the camera frame")
        if notes:
            sentence += " It is " + " and ".join(notes) + "."
        sentence += f" It is roughly {rec['size_cm']} cm at its longest."
        rec["description"] = sentence
        rec["short_description"] = (f"{colour} " if colour else "") + bare + (f" with {detail} details" if detail else "")
        names = [c["name"] for c in rec["colour"]["colours"]]
        rec["search_terms"] = sorted({noun, *cat["synonyms"], *names, rec["region"].replace("_", " ")})

    visible = [r for r in records if r["annotated"]]
    light_word = "at night with the cabin light on" if night else ("in daylight with the cabin light on" if interior else "in daylight")
    view_word = {"front_roof": "from a camera at the front of the roof", "overhead": "from directly above",
                 "front_cabin": "from a camera at the top of the windscreen looking back", "rear_view": "from a camera in the roof above the rear seats looking forward",
                 "fisheye_roof": "from a fisheye camera in the roof looking straight down", "open_door": f"through the open {cabin_info['open_door_side']} rear door"}[mode]
    caption = f"Rear cabin of a car with {cabin_info['seat_colour']} seats, seen {view_word} {light_word}. "
    n_people = sum(1 for i in people_info if i["role"] != "child_seat")
    if n_people:
        caption += f"{n_people} {'person is' if n_people == 1 else 'people are'} seated in the car. "
    caption += ("Items left behind: " + "; ".join(r["short_description"] + " " + r["location_phrase"] for r in visible) + ".") if visible else "No items are visible."

    meta = {
        "image_id": args.index, "file_name": f"images/{stem}.jpg", "mask_file": f"masks/{stem}.png", "width": W, "height": H,
        "seed": seed, "synthetic": True, "generator": "blenderproc-cabin-v3",
        "camera_effects": effects,
        "camera": {"mode": mode, "fov_deg": round(fov, 1), "fisheye_lens_mm": round(fisheye["lens_mm"], 2) if fisheye else None, "location": [round(float(v), 3) for v in cam], "target": [round(float(v), 3) for v in aim]},
        "lighting": {"hdri": hdri["id"], "night": night, "hdri_strength": round(strength, 2), "interior_light_w": interior,
                     "exposure": round(bpy.context.scene.view_settings.exposure, 2)},
        "cabin": cabin_info, "people": people_info, "clutter": clutter_info, "caption": caption, "objects": records,
    }
    # ---- before/after pair (config "pair"): render the same cab, camera and light again with the
    # left-behind items hidden, as the photo taken before the ride. With driver_item_fraction one
    # item may stay in both photos: something already in the cab that must not be reported.
    # Uses its own random streams, so configs without "pair" render exactly as before.
    if cfg.get("pair"):
        prng = random.Random(seed + 1)
        kept_item = prng.choice(placed) if len(placed) >= 2 and prng.random() < cfg["pair"].get("driver_item_fraction", 0) else None
        for p in placed:
            if p is not kept_item:
                p["obj"].blender_obj.hide_render = True
        before = Image.fromarray(np.asarray(bproc.renderer.render()["colors"][0])[..., :3].astype(np.uint8))
        if "blur_px" in effects:
            before = before.filter(ImageFilter.GaussianBlur(effects["blur_px"]))
        if "noise_sigma" in effects:
            brng = np.random.default_rng(seed + 1)
            arr = np.asarray(before).astype(np.float32)
            arr += brng.normal(0, effects["noise_sigma"], arr.shape[:2] + (1,)) + brng.normal(0, effects["noise_sigma"] / 2, arr.shape)
            before = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
        before.save(out / "images" / f"{stem}_before.jpg", quality=effects["jpeg_quality"])
        meta["pair"] = {"before_file": f"images/{stem}_before.jpg",
                        "in_both": [] if kept_item is None else [int(kept_item["obj"].get_cp("category_id"))]}
    (out / "meta" / f"{stem}.json").write_text(json.dumps(meta, indent=1))
    print(f"rendered {stem}: mode={mode} objects={len(placed)} annotated={len(visible)} people={len(people)} clutter={len(clutter)}")


main()
