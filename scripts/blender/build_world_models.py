"""Builds every low-poly model used by the world page and exports them as GLB files.

Run from the repo root:

    blender -b --python scripts/blender/build_world_models.py -- <path-to-Fraunces-Black.ttf> public/world

Everything is generated from code so the models can be tweaked and re-exported without opening
Blender by hand. Each model is one mesh that carries its colours as vertex colours.

The scenery that is drawn hundreds of times (trees, rocks, grass) has nothing else: no textures,
one material, tiny files. The hand-built set pieces (the mill, the cabin, the lookout and so on)
also use a handful of small tiling detail textures, painted by world_textures.py next to this
file and saved to <out>/textures. Their faces are sorted into materials named after the texture
they want (planks, timber, stone, shingles, plaster, cloth, or plain for none), which the glTF
exporter writes as one primitive per material. three.js multiplies texture and vertex colour.

Two optional environment variables help while working on a model:

    WORLD_ONLY=mill,wheel,cog     build and export just these
    WORLD_CLOSEUPS=/some/folder   also render each built model, front and back, into that folder
"""

import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import world_textures  # noqa: E402  (needs the path line above)

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
FONT_PATH = os.path.abspath(argv[0])
OUT_DIR = os.path.abspath(argv[1])
PREVIEW_PATH = os.path.abspath(argv[2]) if len(argv) > 2 else None
TEXTURE_DIR = os.path.join(OUT_DIR, "textures")
ONLY = [name for name in os.environ.get("WORLD_ONLY", "").split(",") if name]
CLOSEUP_DIR = os.environ.get("WORLD_CLOSEUPS")

# Fixed seed so re-running the script gives the same models (and clean git diffs).
random.seed(7)

# The materials a face can be given. The order is the order of the material slots on every textured mesh.
SURFACES = ("plain", "planks", "timber", "stone", "shingles", "plaster", "cloth")
# How much of a model one repeat of each texture covers, in model units.
TILE = {"planks": 1.7, "timber": 1.5, "stone": 2.3, "shingles": 1.7, "plaster": 3.4, "cloth": 1.3}
# The textures are detail maps a little darker than white, so they dim whatever they are laid over.
# Faces that use one have their colour brightened by this much to make up for it. Filled in by main().
BRIGHTEN = {name: 1.0 for name in SURFACES}

X_AXIS, Y_AXIS, Z_AXIS = Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1))


def srgb(hex_colour):
    """Hex string -> linear RGBA. glTF vertex colours are linear, hex codes are sRGB."""
    def lin(c):
        c = c / 255.0
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    h = hex_colour.lstrip("#")
    return (lin(int(h[0:2], 16)), lin(int(h[2:4], 16)), lin(int(h[4:6], 16)), 1.0)


def shade(colour, amount):
    """Brightens or darkens a colour a little, so flat faces do not all look identical."""
    return (colour[0] * amount, colour[1] * amount, colour[2] * amount, 1.0)


class Builder:
    """Small wrapper around bmesh: add primitives, colour the faces they created, lay out their UVs.

    A textured builder gives its mesh a UV layer and all seven material slots. A plain one makes
    the same single-material, colour-only mesh the scenery has always used.
    """

    def __init__(self, textured=False):
        self.bm = bmesh.new()
        self.textured = textured
        if textured:
            self.bm.loops.layers.uv.new("UVMap")
        self.bm.loops.layers.float_color.new("Color")
        # Looked up again by name: adding a layer can leave earlier handles pointing at nothing.
        self.layer = self.bm.loops.layers.float_color["Color"]
        self.uv = self.bm.loops.layers.uv["UVMap"] if textured else None

    def paint(self, faces, colour, vary=0.07, mat="plain"):
        if mat != "plain" and not self.textured:
            raise ValueError("this builder has no UVs, so it cannot use " + mat)
        gain = BRIGHTEN[mat]
        index = SURFACES.index(mat)
        for face in faces:
            k = (1.0 + random.uniform(-vary, vary)) * gain
            c = (min(1.0, colour[0] * k), min(1.0, colour[1] * k), min(1.0, colour[2] * k), 1.0)
            for loop in face.loops:
                loop[self.layer] = c
            face.material_index = index

    def _new_faces(self, before):
        return [f for f in self.bm.faces if f not in before]

    # --- UVs --------------------------------------------------------------
    # One UV unit is one repeat of a texture. Each call starts at a random place in the texture,
    # so two boards cut from the same picture do not show the same knot.

    def map_auto(self, faces, mat, tile=None, grain="u"):
        """Lays the texture flat on each face with its rows level: U runs across a wall or along a
        roof, V runs up it. `grain="v"` turns it a quarter turn, for boards that stand upright."""
        tile = tile or TILE[mat]
        ou, ov = random.random(), random.random()
        for face in faces:
            face.normal_update()
            n = face.normal
            if abs(n.z) > 0.93:
                u_axis, v_axis = X_AXIS, Y_AXIS
            else:
                u_axis = Z_AXIS.cross(n).normalized()
                v_axis = n.cross(u_axis)
            for loop in face.loops:
                p = loop.vert.co
                a, c = p.dot(u_axis) / tile + ou, p.dot(v_axis) / tile + ov
                loop[self.uv].uv = (c, a) if grain == "v" else (a, c)

    def map_box(self, faces, matrix, size, mat, tile=None, grain=None):
        """Lays the texture on a box in the box's own frame, grain along its longest edge, so a beam
        that leans or turns keeps its grain running down its length."""
        tile = tile or TILE[mat]
        ou, ov = random.random(), random.random()
        axes = [matrix.col[i].xyz.normalized() for i in range(3)]
        centre = matrix.translation
        for face in faces:
            face.normal_update()
            k = max(range(3), key=lambda i: abs(face.normal.dot(axes[i])))
            rest = [i for i in range(3) if i != k]
            ui = grain if grain in rest else max(rest, key=lambda i: size[i])
            vi = rest[1] if rest[0] == ui else rest[0]
            for loop in face.loops:
                d = loop.vert.co - centre
                loop[self.uv].uv = (d.dot(axes[ui]) / tile + ou, d.dot(axes[vi]) / tile + ov)

    def map_round(self, faces, matrix, radius, mat, tile=None):
        """For anything turned about the matrix's Z axis (logs, barrels, poles): U runs along the
        axis, V runs round it. Flat ends get the texture laid straight on."""
        tile = tile or TILE[mat]
        ou, ov = random.random(), random.random()
        ax, ay, axis = (matrix.col[i].xyz.normalized() for i in range(3))
        centre = matrix.translation
        for face in faces:
            face.normal_update()
            mid = face.calc_center_median() - centre
            if abs(face.normal.dot(axis)) > 0.9:
                for loop in face.loops:
                    d = loop.vert.co - centre
                    loop[self.uv].uv = (d.dot(ax) / tile + ou, d.dot(ay) / tile + ov)
                continue
            a0 = math.atan2(mid.dot(ay), mid.dot(ax))
            for loop in face.loops:
                d = loop.vert.co - centre
                a = math.atan2(d.dot(ay), d.dot(ax))
                # Measured from the middle of the face, so the face that straddles the +/-180 degree seam is not stretched right round.
                a = a0 + ((a - a0 + math.pi) % math.tau - math.pi)
                loop[self.uv].uv = (d.dot(axis) / tile + ou, a * radius / tile + ov)

    # --- shapes -----------------------------------------------------------

    def cone(self, colour, r1, r2, depth, segments=7, matrix=None, vary=0.07, mat="plain", tile=None, caps=True):
        before = set(self.bm.faces)
        m = matrix or Matrix.Identity(4)
        bmesh.ops.create_cone(
            self.bm, cap_ends=caps, cap_tris=True, segments=segments,
            radius1=r1, radius2=r2, depth=depth, matrix=m,
        )
        faces = self._new_faces(before)
        self.paint(faces, colour, vary, mat)
        if mat != "plain":
            self.map_round(faces, m, max(r1, r2), mat, tile)
        return faces

    def box(self, colour, size, matrix=None, vary=0.05, mat="plain", tile=None, bevel=0.0, top=None, uv=None, grain=None):
        """A box. `bevel` knocks its edges off, `top` (x, y) pinches or flares its upper face,
        `grain` names the axis (0, 1 or 2) the wood grain follows when the longest edge is not it."""
        before_f = set(self.bm.faces)
        before_v = set(self.bm.verts)
        bmesh.ops.create_cube(self.bm, size=1.0, matrix=Matrix.Diagonal((size[0], size[1], size[2], 1.0)))
        verts = [v for v in self.bm.verts if v not in before_v]
        if top:
            for v in verts:
                if v.co.z > 0:
                    v.co.x *= top[0]
                    v.co.y *= top[1]
        if bevel:
            edges = list({e for v in verts for e in v.link_edges})
            bmesh.ops.bevel(self.bm, geom=edges, offset=bevel, segments=1, affect="EDGES", profile=0.5)
            verts = [v for v in self.bm.verts if v not in before_v]
        m = matrix or Matrix.Identity(4)
        bmesh.ops.transform(self.bm, matrix=m, verts=verts)
        faces = self._new_faces(before_f)
        self.paint(faces, colour, vary, mat)
        if mat != "plain":
            # Wood follows the piece it is cut from. Masonry, roofing and cloth stay level with the world.
            if uv == "auto" or (uv is None and mat in ("stone", "shingles", "plaster", "cloth")):
                self.map_auto(faces, mat, tile, "v" if grain == "v" else "u")
            else:
                self.map_box(faces, m, size, mat, tile, grain)
        return faces

    def blob(self, colour, radius, scale=(1, 1, 1), matrix=None, jitter=0.0, subdiv=1, vary=0.07, mat="plain", tile=None):
        before_f = set(self.bm.faces)
        before_v = set(self.bm.verts)
        m = (matrix or Matrix.Identity(4)) @ Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0))
        bmesh.ops.create_icosphere(self.bm, subdivisions=subdiv, radius=radius, matrix=m)
        if jitter:
            for v in self.bm.verts:
                if v not in before_v:
                    v.co += Vector((random.uniform(-1, 1), random.uniform(-1, 1), random.uniform(-1, 1))) * jitter
        faces = self._new_faces(before_f)
        self.paint(faces, colour, vary, mat)
        if mat != "plain":
            self.map_auto(faces, mat, tile)
        return faces

    def poly(self, colour, points, vary=0.04, mat="plain", tile=None, grain="u", uvs=None, both=False):
        """One flat face through the points, seen from the side they run anticlockwise on.
        `both` adds a second, slightly darker face on the back, for thin things seen from either side."""
        verts = [self.bm.verts.new(p) for p in points]
        face = self.bm.faces.new(verts)
        self.paint([face], colour, vary, mat)
        if mat != "plain":
            if uvs:
                for loop, uv in zip(face.loops, uvs):
                    loop[self.uv].uv = uv
            else:
                self.map_auto([face], mat, tile, grain)
        if both:
            self.poly(shade(colour, 0.88), list(reversed(points)), vary, mat, tile, grain, list(reversed(uvs)) if uvs else None)
        return face

    def finish(self, name):
        self.bm.normal_update()
        mesh = bpy.data.meshes.new(name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        return make_object(name, mesh, self.textured)


def surface_material(name):
    """One material per surface, shared by every model. For the export they only need a name and
    the vertex colours: the pictures themselves are added by three.js (and by add_preview_textures()
    for renders), so they are not copied into every GLB."""
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    bsdf = next(n for n in nodes if n.type == "BSDF_PRINCIPLED")
    attr = nodes.new("ShaderNodeVertexColor")
    attr.layer_name = "Color"
    mat.node_tree.links.new(attr.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.9
    return mat


def make_object(name, mesh, textured=False):
    for surface in (SURFACES if textured else SURFACES[:1]):
        mesh.materials.append(surface_material(surface))
    attr = mesh.color_attributes.get("Color")
    if attr:
        mesh.color_attributes.active_color = attr
        mesh.color_attributes.render_color_index = list(mesh.color_attributes).index(attr)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def move(x=0.0, y=0.0, z=0.0):
    return Matrix.Translation((x, y, z))


def rot(axis, degrees):
    return Matrix.Rotation(math.radians(degrees), 4, axis)


# --- parts that many models are built from ------------------------------------

def beam(b, colour, a, c, thick=0.14, vary=0.06, mat=None, tall=None, bevel=0.0):
    """A bar from point a to point c: struts, legs, rails, ropes. `thick` is how wide it is seen
    from above, `tall` how deep it is the other way (the same, unless given). Wood by default on a
    textured model, with the grain running along the bar."""
    a, c = Vector(a), Vector(c)
    length = (c - a).length
    m = Matrix.Translation((a + c) / 2) @ (c - a).to_track_quat("Z", "Y").to_matrix().to_4x4()
    mat = mat or ("timber" if b.textured else "plain")
    return b.box(colour, (thick, tall or thick, length), matrix=m, vary=vary, mat=mat, bevel=bevel)


PALE_WOOD = srgb("#E8CB9A")
HEART_WOOD = srgb("#CFA46C")


def log(b, colour, a, c, radius, sides=6, rings=1, vary=0.08, mat="timber", tile=None):
    """A round log from a to c whose sawn ends show pale wood inside a ring of bark.
    `rings=2` adds the darker heart as well, for ends that are looked at closely. `rings=0` leaves them plain."""
    a, c = Vector(a), Vector(c)
    m = (Matrix.Translation((a + c) / 2) @ (c - a).to_track_quat("Z", "Y").to_matrix().to_4x4()
         @ rot("Z", random.uniform(0, 360)))
    before = set(b.bm.faces)
    bmesh.ops.create_cone(b.bm, cap_ends=True, cap_tris=False, segments=sides, radius1=radius, radius2=radius, depth=(c - a).length, matrix=m)
    faces = b._new_faces(before)
    axis = (c - a).normalized()
    for face in faces:
        face.normal_update()
    ends = [f for f in faces if abs(f.normal.dot(axis)) > 0.9]
    round_faces = [f for f in faces if f not in ends]
    b.paint(round_faces, colour, vary, mat)
    b.map_round(round_faces, m, radius, mat, tile)
    b.paint(ends, shade(colour, 0.8), 0.03)
    if rings >= 1:
        # Shrinking each end inwards leaves a ring of new faces round it: that ring stays bark.
        bmesh.ops.inset_individual(b.bm, faces=ends, thickness=radius * 0.2, depth=0.0)
        b.paint(ends, PALE_WOOD, 0.04)
    if rings >= 2:
        bmesh.ops.inset_individual(b.bm, faces=ends, thickness=radius * 0.3, depth=0.0)
        b.paint(ends, HEART_WOOD, 0.03)
    return faces


def ring(b, colour, r0, r1, half, matrix, segments=16, back=True, vary=0.07, mat="timber", tile=None):
    """A flat hoop lying in the matrix's XY plane, from radius r0 out to r1 and `half` thick each
    way. It is made of separate curved pieces, like the felloes of a cartwheel, and the grain of
    each follows the curve."""
    tile = tile or TILE[mat]
    for i in range(segments):
        a0, a1 = i / segments * math.tau, (i + 1) / segments * math.tau
        ou, ov = random.random(), random.random()
        tone = shade(colour, 1.0 + random.uniform(-vary, vary))

        def at(r, a, z):
            return matrix @ Vector((math.cos(a) * r, math.sin(a) * r, z))

        def uv(r, a, z, flat):
            mid = (r0 + r1) / 2
            return ((a - a0) * mid / tile + ou, ((r - r0) if flat else z) / tile + ov)

        quads = [
            ([(r0, a0, half), (r1, a0, half), (r1, a1, half), (r0, a1, half)], True),
            ([(r1, a0, -half), (r1, a1, -half), (r1, a1, half), (r1, a0, half)], False),
            ([(r0, a1, -half), (r0, a0, -half), (r0, a0, half), (r0, a1, half)], False),
        ]
        if back:
            quads.append(([(r0, a1, -half), (r1, a1, -half), (r1, a0, -half), (r0, a0, -half)], True))
        for corners, flat in quads:
            b.poly(tone, [at(*p) for p in corners], vary=0.02, mat=mat, uvs=[uv(*p, flat) for p in corners])


def roof_slab(b, colour, eave, ridge, y0, y1, thick=0.16, under=None, mat="shingles", tile=None, vary=0.05):
    """One side of a pitched roof whose ridge runs along Y. `eave` and `ridge` are (x, z) points on
    its upper surface. The top is given the roofing texture, the edges and underside are bare wood."""
    (ex, ez), (rx, rz) = eave, ridge
    length = math.hypot(rx - ex, rz - ez)
    up = Vector((-(rz - ez), 0, rx - ex)).normalized()
    if up.z < 0:
        up = -up
    centre = Vector(((ex + rx) / 2, (y0 + y1) / 2, (ez + rz) / 2)) - up * (thick / 2)
    m = Matrix.Translation(centre) @ rot("Y", -math.degrees(math.atan2(rz - ez, rx - ex)))
    faces = b.box(under or srgb("#6B4A2F"), (length, y1 - y0, thick), matrix=m, mat="timber", vary=0.04)
    for face in faces:
        face.normal_update()
    top = [f for f in faces if f.normal.dot(up) > 0.9]
    b.paint(top, colour, vary, mat)
    b.map_auto(top, mat, tile)
    return faces


def wall(x, y, z, turn=0):
    """A frame standing on a wall: origin at (x, y, z) on the wall's face, X along it to the right,
    Z up, and -Y pointing out of it. `turn` is 0 for a wall that faces -Y, 90 for +X, 180 for +Y, 270 for -X."""
    return move(x, y, z) @ rot("Z", turn)


def window(b, frame, width, height, glass_out=0.05, mull_out=0.08, depth=0.14, t=0.1,
           wood=None, glass="#FFD27A", mullions=True, sill=True, shutter=None):
    """A lit window, built on a wall() frame at the middle of its glass. The glass stands
    `glass_out` proud of the wall and the glazing bars start `mull_out` out, which leaves a gap
    between them for the glowing pane three.js lays over the glass."""
    wood = wood or srgb("#6B4A2F")
    b.box(srgb(glass), (width, glass_out + 0.06, height), matrix=frame @ move(y=(0.06 - glass_out) / 2), vary=0.0)
    for z in (-1, 1):
        b.box(wood, (width + 2 * t, depth, t), matrix=frame @ move(y=-depth / 2, z=z * (height + t) / 2), mat="timber")
    for x in (-1, 1):
        b.box(wood, (t, depth, height), matrix=frame @ move(x=x * (width + t) / 2, y=-depth / 2), mat="timber")
    if mullions:
        b.box(wood, (0.06, 0.05, height), matrix=frame @ move(y=-mull_out - 0.025), vary=0.02)
        b.box(wood, (width, 0.05, 0.06), matrix=frame @ move(y=-mull_out - 0.025), vary=0.02)
    if sill:
        b.box(shade(wood, 1.15), (width + 2 * t + 0.16, depth + 0.1, 0.07), matrix=frame @ move(y=-(depth + 0.1) / 2, z=-(height / 2 + t + 0.035)), mat="timber")
    if shutter:
        colour, wide = shutter
        for x in (-1, 1):
            m = frame @ move(x=x * (width / 2 + t + wide / 2 + 0.02), y=-0.045)
            b.box(colour, (wide, 0.05, height + 2 * t), matrix=m, mat="planks", tile=0.9, grain=2)
            for z in (-0.3, 0.3):
                b.box(shade(colour, 0.8), (wide, 0.03, 0.07), matrix=m @ move(y=-0.035, z=z * height), vary=0.02)


def stone_course(b, colour, a, c, height, depth, low=0.5, high=1.0):
    """A row of separate, roughly dressed stones laid along the ground from a to c."""
    a, c = Vector(a), Vector(c)
    total = (c - a).length
    along = (c - a).normalized()
    turn = math.degrees(math.atan2(along.y, along.x))
    pos = 0.0
    while pos < total - 0.05:
        length = random.uniform(low, high)
        if total - pos - length < low * 0.7:
            length = total - pos
        mid = a + along * (pos + length / 2)
        h = height * random.uniform(0.85, 1.12)
        # Narrower at the top than the bottom: a cheap way to make a block look hewn, not cast.
        b.box(shade(colour, random.uniform(0.86, 1.1)), (length - 0.05, depth * random.uniform(0.9, 1.12), h),
              matrix=move(mid.x, mid.y, a.z + h / 2) @ rot("Z", turn), top=(0.9, 0.86), vary=0.05)
        pos += length


def barrel(b, x, y, z, radius, height, colour=None):
    """A coopered barrel standing on its end: staves, two iron hoops and a lid set just below the rim."""
    colour = colour or srgb("#A8733F")
    iron = srgb("#3B3F46")
    for k, (lo, hi) in enumerate(((0.84, 1.0), (1.0, 0.84))):
        b.cone(colour, radius * lo, radius * hi, height / 2, segments=9, matrix=move(x, y, z + height * (0.25 + 0.5 * k)), mat="planks", tile=0.75, caps=False, vary=0.06)
    for t in (0.2, 0.8):
        b.cone(iron, radius * 0.95, radius * 0.95, height * 0.07, segments=9, matrix=move(x, y, z + height * t), vary=0.03, caps=False)
    b.cone(shade(colour, 0.8), radius * 0.8, radius * 0.8, 0.02, segments=9, matrix=move(x, y, z + height - 0.05), vary=0.03)


def sack(b, x, y, z, size, turn=0, lean=0, colour=None):
    """A full sack tied at the neck."""
    colour = colour or srgb("#D8C29A")
    m = move(x, y, z) @ rot("Z", turn) @ rot("X", lean)
    b.blob(colour, size, scale=(0.9, 0.75, 1.15), matrix=m @ move(z=size * 1.05), jitter=size * 0.07, vary=0.06, mat="cloth", tile=0.7)
    b.cone(shade(colour, 0.9), size * 0.2, size * 0.34, size * 0.4, segments=6, matrix=m @ move(z=size * 2.25), vary=0.04)
    b.cone(srgb("#8A6238"), size * 0.24, size * 0.24, size * 0.08, segments=6, matrix=m @ move(z=size * 2.1), vary=0.0)


def crate(b, matrix, size, colour=None):
    """A slatted wooden crate with a batten up each corner. `matrix` puts the middle of its base."""
    colour = colour or srgb("#C39A62")
    sx, sy, sz = size
    b.box(colour, size, matrix=matrix @ move(z=sz / 2), mat="planks", tile=0.9, vary=0.06)
    for x in (-1, 1):
        for y in (-1, 1):
            b.box(shade(colour, 0.78), (0.09, 0.09, sz + 0.03), matrix=matrix @ move(x * (sx / 2 - 0.02), y * (sy / 2 - 0.02), sz / 2), mat="timber")


def lantern(b, x, y, z, out=(0, -1)):
    """A lamp on a bracket. (x, y, z) is where the bracket meets the wall, `out` the way it sticks out."""
    iron = srgb("#2B2E33")
    ex, ey = x + out[0] * 0.38, y + out[1] * 0.38
    beam(b, iron, (x, y, z), (ex, ey, z), 0.05, mat="plain", vary=0.0)
    beam(b, iron, (x, y, z - 0.3), (x + out[0] * 0.3, y + out[1] * 0.3, z), 0.04, mat="plain", vary=0.0)
    b.box(srgb("#FFD27A"), (0.17, 0.17, 0.24), matrix=move(ex, ey, z - 0.2), vary=0.0)
    for dz, wide in ((-0.06, 0.24), (-0.34, 0.2)):
        b.box(iron, (wide, wide, 0.05), matrix=move(ex, ey, z + dz), top=(0.6, 0.6) if dz > -0.1 else None, vary=0.0)


# --- scenery -----------------------------------------------------------------

def build_pine(name, height, radius, tiers, colours):
    """Stacked, slightly overlapping cones on a trunk. Origin sits at the base of the trunk."""
    b = Builder()
    trunk_h = height * 0.22
    b.cone(srgb("#6B4A2F"), radius * 0.13, radius * 0.1, trunk_h, segments=6, matrix=move(z=trunk_h / 2))
    tier_h = (height - trunk_h) / tiers * 1.45
    for i in range(tiers):
        t = i / max(1, tiers - 1)
        r = radius * (1.0 - t * 0.62)
        z = trunk_h + (height - trunk_h) * (i / tiers) + tier_h / 2 - height * 0.03
        # Each tier is turned a bit so the edges do not line up into one straight seam.
        m = move(z=z) @ rot("Z", i * 27 + random.uniform(-8, 8))
        colour = srgb(colours[min(len(colours) - 1, round(t * (len(colours) - 1)))])
        b.cone(colour, r, r * 0.12 if i < tiers - 1 else 0.0, tier_h, segments=7, matrix=m, vary=0.1)
    return b.finish(name)


def build_rock():
    b = Builder()
    b.blob(srgb("#868C94"), 1.0, scale=(1.2, 0.95, 0.75), matrix=move(z=0.45), jitter=0.16, vary=0.14)
    return b.finish("rock")


def build_bush():
    b = Builder()
    b.blob(srgb("#3C9A5F"), 0.8, scale=(1.1, 1.0, 0.8), matrix=move(z=0.5), jitter=0.12, vary=0.12)
    b.blob(srgb("#348A55"), 0.55, scale=(1, 1, 0.85), matrix=move(x=0.7, y=0.2, z=0.35), jitter=0.1, vary=0.12)
    b.blob(srgb("#45A86A"), 0.5, scale=(1, 1, 0.9), matrix=move(x=-0.6, y=-0.3, z=0.32), jitter=0.1, vary=0.12)
    return b.finish("bush")


def build_grass():
    """A tuft of five blades. Each blade is a single triangle, added twice so it shows from both sides."""
    b = Builder()
    greens = ["#8FCB62", "#6DB556", "#A9D974", "#7CC05C", "#5FAE52"]
    for i in range(5):
        a = i / 5 * math.tau + random.uniform(-0.4, 0.4)
        d = random.uniform(0.05, 0.28)
        h = random.uniform(0.55, 1.0)
        base = Vector((math.cos(a) * d, math.sin(a) * d, 0))
        side = Vector((-math.sin(a), math.cos(a), 0)) * 0.11
        tip = base + Vector((math.cos(a) * 0.22, math.sin(a) * 0.22, h))
        points = [base - side, base + side, tip]
        colour = srgb(greens[i])
        b.poly(colour, points)
        b.poly(shade(colour, 0.9), list(reversed(points)))
    return b.finish("grass")


def build_flowers():
    """Three meadow flowers on thin stems: a bit of colour to break up the green."""
    b = Builder()
    stem = srgb("#5FAE52")
    for x, y, h, colour in ((0.0, 0.0, 0.95, "#FFD84D"), (0.42, 0.18, 0.7, "#FFFFFF"), (-0.3, 0.3, 0.8, "#F47FA4")):
        points = [(x - 0.035, y, 0), (x + 0.035, y, 0), (x, y, h)]
        b.poly(stem, points)
        b.poly(stem, list(reversed(points)))
        b.cone(srgb(colour), 0.2, 0.0, 0.16, segments=5, matrix=move(x=x, y=y, z=h + 0.04), vary=0.05)
    return b.finish("flowers")


def build_cloud():
    b = Builder()
    white = srgb("#FFFFFF")
    for x, y, z, r in ((0, 0, 0, 1.5), (1.6, 0.2, -0.15, 1.1), (-1.5, -0.1, -0.2, 1.0), (0.6, 0.5, 0.5, 0.95), (2.7, 0, -0.35, 0.7), (-2.5, 0.1, -0.4, 0.65)):
        b.blob(white, r, scale=(1.15, 1.0, 0.7), matrix=move(x=x, y=y, z=z), jitter=0.08, vary=0.03)
    return b.finish("cloud")


def build_balloon(name, stripe_a, stripe_b):
    """Hot-air balloon. Origin is the bottom of the basket, so it can be placed by its lowest point."""
    b = Builder()
    centre_z, radius, stretch = 7.2, 3.0, 1.12
    before = set(b.bm.verts)
    faces = b.blob(srgb(stripe_a), radius, scale=(1, 1, stretch), matrix=move(z=centre_z), subdiv=3, vary=0.0)
    # Pinch the lower half in towards the burner, which turns the ball into a balloon shape.
    for v in b.bm.verts:
        if v not in before and v.co.z < centre_z:
            t = (centre_z - v.co.z) / (radius * stretch)
            squeeze = 1.0 - 0.72 * t ** 1.5
            v.co.x *= squeeze
            v.co.y *= squeeze
            v.co.z -= t * 0.9
    # Vertical stripes: colour each face by which slice of the circle it sits in.
    for face in faces:
        c = face.calc_center_median()
        slice_index = int((math.atan2(c.y, c.x) + math.pi) / math.tau * 8) % 8
        b.paint([face], srgb(stripe_a if slice_index % 2 == 0 else stripe_b), 0.04)
    basket, rope, burner = srgb("#8A6238"), srgb("#5B4327"), srgb("#3A3A40")
    b.box(basket, (1.0, 1.0, 0.8), matrix=move(z=0.4))
    # The envelope narrows to a point at about z = 2.9, far too thin for four ropes to meet. A short
    # skirt round its mouth gives them something to run up into, so the basket is visibly hung from it.
    b.cone(srgb(stripe_b), 0.68, 0.9, 1.0, segments=8, matrix=move(z=3.2), vary=0.03)
    for x, y in ((-0.4, -0.4), (0.4, -0.4), (-0.4, 0.4), (0.4, 0.4)):
        # From inside the basket to inside the skirt, so neither end is left hanging in the air.
        b.box(rope, (0.06, 0.06, 2.4), matrix=move(x=x, y=y, z=1.9))
    b.box(burner, (0.34, 0.34, 0.3), matrix=move(z=2.6))
    return b.finish(name)


def build_plane():
    """Paper plane, nose towards -Y (three.js +Z) so Object3D.lookAt points it along its flight path."""
    b = Builder()
    top, under, keel_c = srgb("#FFF6E5"), srgb("#E8DCC4"), srgb("#D9CCB2")
    nose, tail = (0, -1.3, 0), (0, 1.0, 0)
    wl, wr, keel = (-0.95, 1.0, 0.14), (0.95, 1.0, 0.14), (0, 1.0, -0.42)
    b.poly(top, [nose, tail, wl])
    b.poly(shade(top, 0.93), [nose, wr, tail])
    b.poly(under, [nose, wl, tail])
    b.poly(under, [nose, tail, wr])
    b.poly(keel_c, [nose, keel, tail])
    b.poly(keel_c, [nose, tail, keel])
    return b.finish("plane")


def build_flag():
    b = Builder()
    b.cone(srgb("#D8D8D8"), 0.05, 0.04, 4.2, segments=6, matrix=move(z=2.1))
    red = srgb("#E8443A")
    b.poly(red, [(0.04, 0, 4.1), (1.6, 0, 3.7), (0.04, 0, 3.3)])
    b.poly(shade(red, 0.9), [(0.04, 0.01, 3.3), (1.6, 0.01, 3.7), (0.04, 0.01, 4.1)])
    return b.finish("flag")


def build_letters():
    """The name as six separate chunky letters, standing upright with their base at z = 0."""
    curve = bpy.data.curves.new("name", "FONT")
    curve.body = "atanas"
    curve.font = bpy.data.fonts.load(FONT_PATH)
    curve.size = 10.0
    curve.extrude = 1.0
    curve.bevel_depth = 0.16
    curve.bevel_resolution = 1
    curve.resolution_u = 3
    curve.align_x = "CENTER"
    text = bpy.data.objects.new("name", curve)
    bpy.context.scene.collection.objects.link(text)
    bpy.context.view_layer.update()
    source = bpy.data.meshes.new_from_object(text.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(text)

    bm = bmesh.new()
    bm.from_mesh(source)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0005)
    # Text is created lying on the floor. Stand it up so it faces -Y (three.js +Z).
    bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=Matrix.Rotation(math.radians(90), 3, "X"))
    bm.normal_update()

    # Split into connected islands: one island per letter.
    seen, islands = set(), []
    for start in bm.verts:
        if start in seen:
            continue
        stack, island = [start], []
        seen.add(start)
        while stack:
            v = stack.pop()
            island.append(v)
            for e in v.link_edges:
                o = e.other_vert(v)
                if o not in seen:
                    seen.add(o)
                    stack.append(o)
        islands.append(island)
    islands.sort(key=lambda isl: sum(v.co.x for v in isl) / len(isl))

    # Cream fronts so the name stands out from the forest behind it, dark green everywhere else.
    front, side, edge = srgb("#FFFEF8"), srgb("#06382B"), srgb("#0E5A45")
    objects = []
    for i, island in enumerate(islands):
        verts = set(island)
        faces = [f for f in bm.faces if f.verts[0] in verts]
        cx = (min(v.co.x for v in island) + max(v.co.x for v in island)) / 2
        b = Builder()
        for f in faces:
            # Only the flat front is cream. The bevel round it is a shade lighter than the sides, which outlines each letter.
            facing = -f.normal.y
            c = front if facing > 0.95 else (edge if facing > 0.3 else side)
            # Origin moves to the letter's own centre line, so it can be dropped and tilted on its own.
            b.poly(c, [(v.co.x - cx, v.co.y, v.co.z) for v in f.verts], vary=0.0)
        obj = b.finish("letter_%d" % i)
        obj.location = (cx, 0, 0)
        objects.append(obj)
    bm.free()
    return objects


# --- the camp, the trail and the lake -------------------------------------------

def build_tent():
    """A-frame tent on crossed poles. The door faces -Y in Blender, which becomes +Z (towards the camera) in three.js.
    The canvas is 3.4 wide, 4.4 long and 2.3 high; the pegs, bedroll and boots reach about 0.8 beyond it."""
    b = Builder(textured=True)
    w, length, h = 1.7, 2.2, 2.3
    fabric, dark, floor = srgb("#E8703A"), srgb("#B9471F"), srgb("#3B3F46")
    trim, wood, rope = srgb("#FFF1D6"), srgb("#8A6238"), srgb("#E9DCC0")
    fl, fr, ft = (-w, -length, 0), (w, -length, 0), (0, -length, h)
    bl, br, bt = (-w, length, 0), (w, length, 0), (0, length, h)
    b.poly(fabric, [fl, ft, bt, bl], mat="cloth")                  # left slope
    b.poly(shade(fabric, 0.85), [fr, br, bt, ft], mat="cloth")     # right slope, a touch darker so the ridge reads
    b.poly(dark, [bl, bt, br], mat="cloth")                        # back wall
    b.poly(floor, [(-w, -length, 0.03), (w, -length, 0.03), (w, length, 0.03), (-w, length, 0.03)])  # ground sheet

    def on_slope(side, t, y, lift=0.02):
        """A point on a slope: t is 0 at the ground and 1 at the ridge. `lift` holds it just off the canvas so the two do not flicker."""
        return (side * (w * (1 - t) + lift), y, h * t + lift * 0.7)

    def panel(side, colour, t0, t1, y0, y1, mat="cloth", lift=0.02):
        corners = [on_slope(side, t0, y0, lift), on_slope(side, t1, y0, lift), on_slope(side, t1, y1, lift), on_slope(side, t0, y1, lift)]
        b.poly(colour, corners if side < 0 else list(reversed(corners)), mat=mat, vary=0.02)

    for side in (-1, 1):
        tint = 1.0 if side < 0 else 0.9
        panel(side, shade(trim, tint), 0.0, 0.14, -length, length)         # a pale hem along the foot
        for y0 in (-1.35, 0.8):
            panel(side, shade(trim, tint), 0.14, 1.0, y0, y0 + 0.55)       # two broad stripes over the top
    # A patch sewn on where a spark from the fire went through.
    panel(-1, srgb("#F2B93B"), 0.4, 0.58, -0.3, 0.22, lift=0.03)
    for y in (-0.24, -0.04, 0.16):
        for t in (0.42, 0.56):
            panel(-1, srgb("#7A4A1E"), t - 0.008, t + 0.008, y - 0.045, y + 0.045, mat="plain", lift=0.04)

    # Front wall: two panels and the strip above the door, so there is no hole at the top, with the dark inside behind.
    top = h * 0.78
    b.poly(dark, [fl, (-0.35, -length, 0), (-0.12, -length, top), ft], mat="cloth")
    b.poly(dark, [(0.35, -length, 0), fr, ft, (0.12, -length, top)], mat="cloth")
    b.poly(dark, [(-0.12, -length, top), (0.12, -length, top), ft], mat="cloth")
    b.poly(srgb("#1D1F24"), [(-0.35, -length + 0.02, 0), (0.35, -length + 0.02, 0), (0.12, -length + 0.02, top), (-0.12, -length + 0.02, top)])
    # The two door flaps, pulled back to either side and tied.
    for side in (-1, 1):
        b.poly(trim, [(side * 0.35, -length - 0.02, 0.02), (side * 0.12, -length - 0.02, top), (side * 0.5, -length - 0.12, 0.95), (side * 0.98, -length - 0.2, 0.32)], both=True, vary=0.03)
        b.box(rope, (0.09, 0.09, 0.09), matrix=move(side * 0.95, -length - 0.2, 0.36), vary=0.0)

    # The frame: a pair of crossed poles at each end with the ridge pole lying in the crooks.
    for y in (-length - 0.07, length + 0.07):
        for side in (-1, 1):
            beam(b, wood, (side * (w + 0.12), y + side * 0.04, -0.08), (-side * 0.3, y + side * 0.04, h + 0.46), 0.1)
        b.box(rope, (0.2, 0.2, 0.14), matrix=move(0, y, h + 0.04), vary=0.03)       # the lashing
    log(b, wood, (0, -length - 0.45, h + 0.14), (0, length + 0.45, h + 0.14), 0.07)
    # Four guy lines pegged out at the corners.
    for sx in (-1, 1):
        for sy in (-1, 1):
            peg = (sx * (w + 0.75), sy * (length + 0.6), 0.0)
            beam(b, rope, (0, sy * (length + 0.4), h + 0.1), peg, 0.03, mat="plain", vary=0.0)
            beam(b, wood, (peg[0] + sx * 0.08, peg[1], -0.12), (peg[0] - sx * 0.07, peg[1], 0.3), 0.06)
    # A pennant on the front of the ridge pole and a storm lantern hung under it.
    front = -length - 0.4
    b.poly(srgb("#2F7D74"), [(0, front, h + 0.22), (0, front, h + 0.66), (0.5, front, h + 0.44)], both=True)
    beam(b, floor, (0, front + 0.08, h + 0.08), (0, front + 0.08, h - 0.2), 0.025, mat="plain", vary=0.0)
    for z, size in ((h - 0.22, (0.17, 0.17, 0.05)), (h - 0.46, (0.17, 0.17, 0.05))):
        b.box(floor, size, matrix=move(0, front + 0.08, z), vary=0.0)
    b.box(srgb("#FFD27A"), (0.12, 0.12, 0.2), matrix=move(0, front + 0.08, h - 0.34), vary=0.0)

    # Outside the door: a rolled-up bedroll and a pair of boots.
    roll = move(-1.0, -length - 0.48, 0.2) @ rot("Z", 14) @ rot("Y", 90)
    b.cone(srgb("#2F7D74"), 0.2, 0.2, 0.85, segments=9, matrix=roll, mat="cloth", tile=0.6, vary=0.05)
    for z in (-0.25, 0.25):
        b.cone(trim, 0.21, 0.21, 0.06, segments=9, matrix=roll @ move(z=z), vary=0.0, caps=False)
    for i, x in enumerate((0.82, 1.02)):
        boot = move(x, -length - 0.4 - 0.06 * i, 0.0) @ rot("Z", -12 + 20 * i)
        b.box(srgb("#5B3F26"), (0.13, 0.16, 0.3), matrix=boot @ move(z=0.15), vary=0.04)
        b.box(srgb("#5B3F26"), (0.13, 0.2, 0.11), matrix=boot @ move(y=-0.15, z=0.055), vary=0.04)
        b.box(rope, (0.14, 0.17, 0.035), matrix=boot @ move(z=0.3), vary=0.0)
    return b.finish("tent")


def build_campfire():
    b = Builder(textured=True)
    # A bed of ash, a ring of stones round it and logs leant together over the middle.
    b.cone(srgb("#3A3530"), 0.66, 0.6, 0.05, segments=9, matrix=move(z=0.03), vary=0.05)
    for i in range(8):
        a = i / 8 * math.tau + random.uniform(-0.12, 0.12)
        size = random.uniform(0.17, 0.25)
        m = move(x=math.cos(a) * 0.8, y=math.sin(a) * 0.8, z=size * 0.55) @ rot("Z", random.uniform(0, 360))
        b.blob(srgb("#8A8E94") if i % 3 else srgb("#A49F96"), size, scale=(1.15, 1.0, 0.8), matrix=m, jitter=0.035, vary=0.12)
    for i in range(5):
        a = math.radians(i * 72 + 20)
        log(b, srgb("#7A5230") if i % 2 else srgb("#5E3F25"),
            (math.cos(a) * 0.55, math.sin(a) * 0.55, 0.06), (math.cos(a + 0.5) * 0.08, math.sin(a + 0.5) * 0.08, 0.86), 0.085)
    # Two that have burnt through and fallen flat, black at the ends.
    log(b, srgb("#3E2C1E"), (-0.5, 0.12, 0.1), (0.42, -0.2, 0.1), 0.075, rings=0)
    log(b, srgb("#4A3320"), (0.1, 0.5, 0.1), (-0.25, -0.42, 0.11), 0.07, rings=0)
    return b.finish("campfire")


def build_flame():
    """Separate from the campfire so three.js can scale it up and down to flicker."""
    b = Builder()
    b.cone(srgb("#FF8A2B"), 0.3, 0.0, 0.95, segments=6, matrix=move(z=0.55), vary=0.05)
    b.cone(srgb("#FFD85A"), 0.17, 0.0, 0.6, segments=5, matrix=move(z=0.42) @ rot("Z", 30), vary=0.03)
    return b.finish("flame")


def build_signpost():
    b = Builder(textured=True)
    wood, board = srgb("#8A6238"), srgb("#E3C493")
    b.box(wood, (0.22, 0.22, 3.5), matrix=move(z=1.5), mat="timber", bevel=0.03)
    b.cone(shade(wood, 0.8), 0.21, 0.0, 0.2, segments=4, matrix=move(z=3.35) @ rot("Z", 45), vary=0.03)

    def arrow(z, angle, length, tip):
        # A board nailed to the face of the post, sawn to a painted point at one end.
        m = rot("Z", angle) @ move(z=z)
        h, d, y = 0.44, 0.045, -0.16
        b.box(board, (length + 0.3, 2 * d, h), matrix=m @ move(x=length / 2 - 0.15, y=y), mat="planks", tile=0.88)
        pts = [Vector((length, y - d, -h / 2)), Vector((length + 0.42, y - d, 0)), Vector((length, y - d, h / 2))]
        back = [p + Vector((0, 2 * d, 0)) for p in pts]
        colour = srgb(tip)
        b.poly(colour, [m @ p for p in pts])
        b.poly(shade(colour, 0.85), [m @ p for p in reversed(back)])
        b.poly(shade(colour, 0.8), [m @ p for p in (pts[1], pts[0], back[0], back[1])])
        b.poly(shade(colour, 0.9), [m @ p for p in (pts[2], pts[1], back[1], back[2])])
        # A band of the same paint behind the point, and the two nails that hold the board up.
        b.box(colour, (0.1, 2 * d + 0.01, h + 0.01), matrix=m @ move(x=length - 0.2, y=y), vary=0.0)
        for dz in (-0.11, 0.11):
            b.box(srgb("#3B3F46"), (0.05, 0.03, 0.05), matrix=m @ move(y=y - d, z=dz), vary=0.0)

    arrow(2.75, 12, 1.5, "#E8703A")
    arrow(2.15, 168, 1.3, "#2F7D74")
    arrow(1.6, -40, 1.1, "#F2B93B")
    # Stones heaped round the foot to hold it upright.
    for i in range(5):
        a = i / 5 * math.tau + 0.4
        size = random.uniform(0.14, 0.2)
        b.blob(srgb("#8A8E94"), size, scale=(1.2, 1.0, 0.8), matrix=move(math.cos(a) * 0.27, math.sin(a) * 0.27, size * 0.4), jitter=0.03, vary=0.12)
    return b.finish("signpost")


def build_board():
    """Trail info board. The 4.0 x 2.25 picture itself is added in three.js, centred at height 2.5
    and 0.07 in front of the back panel, so the frame here has to stay outside that rectangle."""
    b = Builder(textured=True)
    wood, dark, back = srgb("#8A5E38"), srgb("#5B3F26"), srgb("#22262B")
    for x in (-2.32, 2.32):
        b.box(wood, (0.26, 0.26, 4.4), matrix=move(x=x, z=1.9), mat="timber", bevel=0.035)
        for i in range(3):
            a = i / 3 * math.tau + x
            b.blob(srgb("#8A8E94"), 0.17, scale=(1.2, 1.0, 0.75), matrix=move(x + math.cos(a) * 0.26, math.sin(a) * 0.26, 0.07), jitter=0.03, vary=0.12)
    b.box(back, (4.4, 0.1, 2.56), matrix=move(z=2.5), vary=0.02)
    # A raised frame round the picture.
    for z in (1.275, 3.725):
        b.box(dark, (4.5, 0.2, 0.15), matrix=move(y=-0.04, z=z), mat="timber")
    for x in (-2.11, 2.11):
        b.box(dark, (0.15, 0.2, 2.3), matrix=move(x=x, y=-0.04, z=2.5), mat="timber")
    # A small shingled roof to keep the rain off.
    pitch = math.degrees(math.atan2(0.34, 0.62))
    for side in (-1, 1):
        faces = b.box(dark, (5.1, 0.74, 0.09), matrix=move(y=side * 0.31, z=4.2) @ rot("X", -side * pitch), mat="timber")
        for face in faces:
            face.normal_update()
        top = [f for f in faces if f.normal.z > 0.5]
        b.paint(top, srgb("#B5533C"), 0.05, "shingles")
        b.map_auto(top, "shingles", 0.9)
    b.box(shade(dark, 0.8), (5.2, 0.12, 0.1), matrix=move(z=4.4), mat="timber")
    return b.finish("board")


def build_boat():
    """Little rowing boat, bow towards -Y. Hull panels are added facing both ways because the inside is on show."""
    b = Builder(textured=True)
    hull, inner, bench, rail = srgb("#C8553D"), srgb("#EBDDBB"), srgb("#8A6238"), srgb("#F2E6C8")
    sl, sr = (-0.62, 1.7, 0.62), (0.62, 1.7, 0.62)        # top rim: stern corners
    ml, mr = (-0.9, 0.0, 0.6), (0.9, 0.0, 0.6)            # top rim: widest point
    bow = (0.0, -2.1, 0.78)
    bsl, bsr = (-0.38, 1.5, 0.0), (0.38, 1.5, 0.0)        # the same points along the bottom
    bml, bmr = (-0.55, 0.0, -0.05), (0.55, 0.0, -0.05)
    bbow = (0.0, -1.55, 0.05)
    # Point order matters here: each list is wound so its outside faces away from the boat.
    panels = [
        [bsl, bml, ml, sl], [bml, bbow, bow, ml],          # left side
        [bsr, sr, mr, bmr], [bmr, mr, bow, bbow],          # right side
        [bsl, sl, sr, bsr],                                # stern
        [bsl, bsr, bmr, bml], [bml, bmr, bbow],            # bottom
    ]
    for points in panels:
        # Planks laid lengthways: the board gaps in the texture become the strakes of the hull.
        b.poly(hull, points, mat="planks", tile=0.62)
        b.poly(inner, list(reversed(points)), mat="planks", tile=0.62)
    # A pale rubbing strake round the top edge.
    for a, c in ((sl, ml), (ml, bow), (bow, mr), (mr, sr), (sr, sl)):
        beam(b, rail, a, c, 0.08, tall=0.07, vary=0.03)
    b.box(bench, (1.56, 0.32, 0.07), matrix=move(y=0.5, z=0.42), mat="timber")
    b.box(bench, (1.3, 0.32, 0.07), matrix=move(y=-0.7, z=0.45), mat="timber")
    b.box(bench, (1.1, 0.3, 0.07), matrix=move(y=1.48, z=0.5), mat="timber")
    # Two oars shipped across the benches, blades towards the stern.
    for side in (-1, 1):
        a, c = Vector((side * 0.32, -1.25, 0.58)), Vector((side * 0.5, 1.2, 0.62))
        beam(b, srgb("#D9B98A"), a, c, 0.055)
        beam(b, srgb("#F2B93B"), c, c + (c - a).normalized() * 0.62, 0.2, tall=0.03, mat="plain", vary=0.03)
    return b.finish("boat")


def build_postbox():
    """A small red postbox on a post, for the summit where the contact form is. Slot faces -Y."""
    b = Builder(textured=True)
    red, dark, cream = srgb("#D8352B"), srgb("#22262B"), srgb("#FFF6E5")
    b.box(srgb("#8A6238"), (0.18, 0.18, 1.6), matrix=move(z=0.5), mat="timber", tile=0.8, bevel=0.025)
    # A few rocks wedged round the foot: the summit is bare stone, there is nothing to dig into.
    for i in range(4):
        a = i / 4 * math.tau + 0.3
        size = random.uniform(0.13, 0.2)
        b.blob(srgb("#8A8E94"), size, scale=(1.2, 1.0, 0.8), matrix=move(math.cos(a) * 0.24, math.sin(a) * 0.24, size * 0.4), jitter=0.03, vary=0.12)
    b.box(dark, (0.78, 0.62, 0.07), matrix=move(z=1.26), vary=0.02)
    b.box(red, (0.72, 0.56, 0.56), matrix=move(z=1.57), vary=0.04)
    b.cone(red, 0.36, 0.36, 0.56, segments=14, matrix=move(z=1.85) @ rot("X", 90), vary=0.04)
    # The door with its slot under a little hood, and a letter that has not quite gone in.
    b.box(shade(red, 0.86), (0.56, 0.03, 0.52), matrix=move(y=-0.29, z=1.56), vary=0.02)
    b.box(dark, (0.42, 0.05, 0.07), matrix=move(y=-0.29, z=1.9), vary=0.0)
    b.box(shade(red, 0.8), (0.5, 0.12, 0.04), matrix=move(y=-0.33, z=1.97), vary=0.0)
    b.box(cream, (0.3, 0.2, 0.02), matrix=move(x=0.03, y=-0.36, z=1.89) @ rot("X", -14) @ rot("Z", 8), vary=0.0)
    b.box(cream, (0.3, 0.02, 0.2), matrix=move(y=-0.31, z=1.5), vary=0.0)
    b.box(dark, (0.05, 0.04, 0.05), matrix=move(x=0.2, y=-0.31, z=1.72), vary=0.0)
    # The flag on the side, up: there is post inside.
    b.box(srgb("#C9CDD3"), (0.03, 0.05, 0.5), matrix=move(x=0.38, y=0.05, z=1.82), vary=0.0)
    b.box(srgb("#F2B93B"), (0.03, 0.3, 0.2), matrix=move(x=0.38, y=-0.1, z=1.98), vary=0.0)
    return b.finish("postbox")


# --- side trip scenes --------------------------------------------------------
# Models that move in three.js (a wheel, a hammer, a head) are separate files with their origin on the pivot.
# The deer and the walker are the exceptions: each is one skinned mesh with bones and animation clips.

def build_mill():
    """Watermill: a half-timbered upper floor on a stone ground floor. The wheel hangs off its +X
    side and the two cogs sit on the front wall, all three added (and turned) by three.js.

    Numbers three.js relies on, in this file's coordinates (three.js is x, z, -y):
      wheel axle at (3.9, 0, 2.5), wheel drawn 1.28 times its model size;
      cogs at (-1.3, -2.4, 3.5) and (0.03, -2.4, 4.0), drawn 0.75 and 0.5 times their model size;
      glowing panes at (1.3, -2.27, 3.5), 0.8 square, and (0, -2.72, 5.5), 0.6 square.
    """
    b = Builder(textured=True)
    stone, stone_dark = srgb("#B9B3A6"), srgb("#989286")
    timber, plaster, roof = srgb("#74502F"), srgb("#F7ECD4"), srgb("#C45B3F")
    accent, board, iron = srgb("#2F7D74"), srgb("#B98A58"), srgb("#3B3F46")
    w, d = 2.6, 2.2

    # Ground floor: one block of masonry that carries on below ground, because the bank falls away to the pool.
    b.box(stone, (2 * w, 2 * d, 3.4), matrix=move(z=0.5), mat="stone")
    # A plinth of bigger stones round the foot, left open where the door is.
    for a, c in (((-w - 0.12, -d - 0.06), (0.62, -d - 0.06)), ((1.98, -d - 0.06), (w + 0.12, -d - 0.06)),
                 ((w + 0.06, -d - 0.12), (w + 0.06, d + 0.12)), ((w + 0.12, d + 0.06), (-w - 0.12, d + 0.06)),
                 ((-w - 0.06, d + 0.12), (-w - 0.06, -d - 0.12))):
        stone_course(b, stone_dark, (a[0], a[1], -0.25), (c[0], c[1], -0.25), 0.62, 0.34, 0.55, 0.95)
    # Quoins: long and short stones alternating up each corner.
    for sx in (-1, 1):
        for sy in (-1, 1):
            for i in range(5):
                long_x = (i + (sx + sy) // 2) % 2 == 0
                size = (0.66, 0.34, 0.3) if long_x else (0.34, 0.66, 0.3)
                b.box(shade(stone, random.uniform(0.95, 1.16)), size,
                      matrix=move(sx * (w + 0.06 - size[0] / 2), sy * (d + 0.06 - size[1] / 2), 0.62 + i * 0.34), vary=0.04)

    # The door: plank leaf, strap hinges, stone jambs, an oak lintel and a worn step.
    door_x = 1.3
    b.box(accent, (1.0, 0.1, 1.86), matrix=move(door_x, -d - 0.03, 1.0), mat="planks", tile=1.0, grain=2)
    for z in (0.5, 1.5):
        b.box(iron, (0.6, 0.03, 0.09), matrix=move(door_x - 0.18, -d - 0.09, z), vary=0.0)
    b.box(iron, (0.07, 0.07, 0.2), matrix=move(door_x + 0.36, -d - 0.1, 1.0), vary=0.0)
    for side in (-1, 1):
        for i in range(3):
            b.box(shade(stone, random.uniform(0.98, 1.15)), (0.3, 0.3, 0.6), matrix=move(door_x + side * 0.66, -d - 0.05, 0.37 + i * 0.62), bevel=0.04, vary=0.04)
    b.box(timber, (1.74, 0.34, 0.26), matrix=move(door_x, -d - 0.06, 2.06), mat="timber", bevel=0.03)
    b.box(stone_dark, (1.7, 0.8, 0.2), matrix=move(door_x, -d - 0.4, -0.02), bevel=0.05, vary=0.04)
    lantern(b, 0.42, -d, 1.95)
    # A barred cellar window to the left of it.
    b.box(srgb("#241C16"), (0.7, 0.06, 0.5), matrix=move(-1.35, -d - 0.01, 1.25), vary=0.0)
    for z, size in ((1.58, (0.98, 0.2, 0.16)), (0.94, (0.9, 0.24, 0.12))):
        b.box(shade(stone, 1.12), size, matrix=move(-1.35, -d - 0.04, z), bevel=0.03, vary=0.03)
    for x in (-1.5, -1.2):
        b.box(iron, (0.05, 0.05, 0.5), matrix=move(x, -d - 0.05, 1.25), vary=0.0)

    # Upper floor: plaster panels inside a frame of timber that stands proud of them.
    b.box(plaster, (2 * w - 0.06, 2 * d - 0.06, 2.2), matrix=move(z=3.5), mat="plaster")
    for sy in (-1, 1):
        b.box(timber, (2 * w + 0.36, 0.26, 0.24), matrix=move(y=sy * d, z=2.32), mat="timber")     # sill beams
        b.box(timber, (2 * w + 0.3, 0.26, 0.22), matrix=move(y=sy * d, z=4.56), mat="timber")      # wall plates
    for sx in (-1, 1):
        b.box(timber, (0.26, 2 * d - 0.2, 0.24), matrix=move(x=sx * w, z=2.32), mat="timber")
        b.box(timber, (0.26, 2 * d - 0.2, 0.22), matrix=move(x=sx * w, z=4.56), mat="timber")
        for sy in (-1, 1):
            b.box(timber, (0.3, 0.3, 2.02), matrix=move(sx * (w - 0.08), sy * (d - 0.08), 3.44), mat="timber")
    # Front wall: the cogs turn on a boarded panel on the left, the window is on the right.
    b.box(board, (2.92, 0.1, 1.9), matrix=move(-0.86, -d, 3.45), mat="planks", tile=1.9)
    b.box(timber, (0.16, 0.2, 2.02), matrix=move(0.7, -d, 3.44), mat="timber")
    window(b, wall(1.3, -d, 3.5), 0.8, 0.8)
    b.box(timber, (1.5, 0.2, 0.13), matrix=move(1.58, -d, 2.83), mat="timber")
    for x in (1.05, 1.9):
        b.box(timber, (0.13, 0.2, 0.36), matrix=move(x, -d, 2.6), mat="timber")
    beam(b, timber, (2.3, -d - 0.02, 2.48), (2.02, -d - 0.02, 4.44), 0.2, tall=0.14)
    # A window box full of flowers under the sill.
    b.box(accent, (0.98, 0.24, 0.2), matrix=move(1.3, -d - 0.26, 2.83), mat="planks", tile=0.7)
    for i, colour in enumerate(("#E8443A", "#FFD84D", "#F47FA4", "#FFFFFF", "#E8443A")):
        x = 0.92 + i * 0.19
        b.blob(srgb("#3C9A5F"), 0.11, matrix=move(x, -d - 0.26, 2.96), jitter=0.02, vary=0.1)
        b.cone(srgb(colour), 0.09, 0.0, 0.1, segments=5, matrix=move(x + 0.03, -d - 0.3, 3.08), vary=0.04)
    # Side and back walls: a post in the middle, a rail across and a brace in each lower panel.
    for turn, half in ((90, d), (270, d), (180, w)):
        face = wall(0, 0, 0, turn) @ move(y=-(w if turn != 180 else d))
        b.box(timber, (0.22, 0.2, 2.02), matrix=face @ move(z=3.44), mat="timber")
        b.box(timber, (2 * half - 0.4, 0.2, 0.14), matrix=face @ move(z=3.5), mat="timber")
        for side in (-1, 1):
            a, c = face @ Vector((side * (half - 0.3), -0.02, 2.5)), face @ Vector((side * 0.25, -0.02, 3.42))
            beam(b, timber, a, c, 0.2, tall=0.13)
    window(b, wall(-w, 1.05, 4.02, 270), 0.5, 0.46, shutter=(accent, 0.24))
    window(b, wall(-1.3, d, 4.02, 180), 0.6, 0.46, shutter=(accent, 0.26))

    # Roof: steep, with the ridge running front to back and deep eaves all round.
    eave_x, eave_z, ridge_z, over = w + 0.55, 4.5, 7.3, 0.72
    slope = (ridge_z - eave_z) / eave_x
    for sx in (-1, 1):
        roof_slab(b, roof, (sx * eave_x, eave_z), (sx * -0.02, ridge_z + 0.02), -d - over, d + over, under=shade(timber, 0.8))
    b.box(shade(roof, 0.78), (0.4, 2 * (d + over) + 0.1, 0.14), matrix=move(z=ridge_z + 0.06), bevel=0.05, vary=0.04)
    # Gable walls with a collar, a king post and two struts, and bargeboards along the verges.
    for sy in (-1, 1):
        y = sy * (d - 0.03)
        gable = [(-w, y, 4.6), (w, y, 4.6), (w, y, ridge_z - slope * w - 0.05), (0, y, ridge_z - 0.05), (-w, y, ridge_z - slope * w - 0.05)]
        b.poly(plaster, gable if sy < 0 else list(reversed(gable)), mat="plaster")
        face = sy * (d + 0.02)
        beam(b, timber, (-1.62, face, 5.72), (1.62, face, 5.72), 0.2, tall=0.14)
        beam(b, timber, (0, face, 5.72), (0, face, ridge_z - 0.2), 0.2, tall=0.14)
        for sx in (-1, 1):
            beam(b, timber, (sx * 2.25, face, 4.74), (sx * 1.2, face, 5.66), 0.2, tall=0.13)
            verge = sy * (d + over - 0.02)
            beam(b, shade(timber, 0.86), (sx * (eave_x + 0.05), verge, eave_z - 0.14), (0, verge, ridge_z - 0.12), 0.09, tall=0.3)
        b.box(timber, (0.14, 0.14, 0.62), matrix=move(y=sy * (d + over - 0.02), z=ridge_z + 0.2), mat="timber")
    # The lucam: a boarded box built out from the front gable, with the hoist beam the sacks come up on.
    lucam = -d - 0.48
    b.box(board, (1.1, 0.48, 1.15), matrix=move(0, -d - 0.24, 5.525), mat="planks", tile=1.15)
    for sx in (-1, 1):
        b.box(timber, (0.12, 0.52, 1.19), matrix=move(sx * 0.55, -d - 0.25, 5.525), mat="timber")
        beam(b, timber, (sx * 0.5, -d - 0.02, 4.58), (sx * 0.5, lucam + 0.04, 4.97), 0.1)
        roof_slab(b, roof, (sx * 0.84, 6.06), (sx * -0.01, 6.6), lucam - 0.2, -d + 0.2, thick=0.1, under=shade(timber, 0.8), tile=1.0)
    b.box(timber, (1.26, 0.56, 0.1), matrix=move(0, -d - 0.26, 4.95), mat="timber")
    window(b, wall(0, lucam, 5.5), 0.6, 0.6, glass_out=0.02, mull_out=0.045, depth=0.1, t=0.08, sill=False)
    beam(b, timber, (0, -d - 0.2, 6.26), (0, lucam - 0.86, 6.26), 0.14)
    b.box(iron, (0.12, 0.16, 0.2), matrix=move(0, lucam - 0.72, 6.12), vary=0.0)
    beam(b, srgb("#E9DCC0"), (0, lucam - 0.72, 6.05), (0, lucam - 0.72, 5.62), 0.035, mat="plain", vary=0.0)
    b.box(iron, (0.1, 0.05, 0.14), matrix=move(0, lucam - 0.72, 5.56), vary=0.0)
    # Chimney through the back of the left slope.
    cx, cy = -1.5, 0.95
    b.box(stone, (0.74, 0.74, 2.5), matrix=move(cx, cy, 6.75), mat="stone", tile=1.3)
    b.box(stone_dark, (0.96, 0.96, 0.15), matrix=move(cx, cy, 8.0), bevel=0.04, vary=0.04)
    for dx in (-0.17, 0.17):
        b.cone(srgb("#B5533C"), 0.13, 0.1, 0.34, segments=7, matrix=move(cx + dx, cy, 8.24), vary=0.05)

    # The wheel side. A stone corbel and an iron collar where the axle leaves the wall...
    b.box(shade(stone, 1.1), (0.34, 0.8, 0.56), matrix=move(w + 0.12, 0, 2.38), bevel=0.05, vary=0.04)
    b.cone(iron, 0.3, 0.3, 0.14, segments=8, matrix=move(w + 0.34, 0, 2.5) @ rot("Y", 90), vary=0.03)
    b.cone(shade(timber, 0.8), 0.16, 0.16, 2.5, segments=8, matrix=move(w + 1.25, 0, 2.5) @ rot("Y", 90), mat="timber", vary=0.05)
    # ...and a tall frame standing in the pool that carries its far end, and the trough above it.
    out = 4.96
    for sy in (-1, 1):
        b.box(timber, (0.2, 0.2, 7.0), matrix=move(out, sy * 1.0, 2.3), mat="timber")
    b.box(timber, (0.16, 2.3, 0.16), matrix=move(out, 0, 0.8), mat="timber")
    b.box(timber, (0.22, 2.3, 0.24), matrix=move(out, 0, 2.2), mat="timber")
    b.box(timber, (0.22, 2.4, 0.2), matrix=move(out, 0, 5.72), mat="timber")
    b.box(timber, (0.34, 0.62, 0.36), matrix=move(out, 0, 2.5), mat="timber", bevel=0.04)
    b.box(iron, (0.36, 0.2, 0.06), matrix=move(out, 0, 2.7), vary=0.0)
    for y in (0.1, 0.92):
        b.box(timber, (1.9, 0.14, 0.14), matrix=move(out - 0.85, y, 5.89), mat="timber")

    # The flume: a boarded trough on trestles that brings the stream in over the top of the wheel.
    # The wheel is drawn 3.2 units in radius about (3.9, 0, 2.5), so the trough has to clear z = 5.7.
    fx, lip, far, fall = 3.9, -0.35, 4.7, 0.06
    def bed(y):
        return 6.0 + (y - lip) * fall
    tilt = math.degrees(math.atan(fall))
    run = move(fx, (lip + far) / 2, bed((lip + far) / 2)) @ rot("X", tilt)
    length = (far - lip) / math.cos(math.radians(tilt))
    b.box(board, (1.12, length, 0.1), matrix=run, mat="planks", tile=1.3)
    for sx in (-1, 1):
        b.box(shade(board, 0.9), (0.09, length, 0.52), matrix=run @ move(x=sx * 0.56, z=0.21), mat="planks", tile=1.04)
    for i in range(5):
        b.box(timber, (1.32, 0.1, 0.1), matrix=run @ move(y=-length / 2 + 0.3 + i * (length - 0.6) / 4, z=0.5), mat="timber")
    water, foam = srgb("#8FD3EE"), srgb("#D2F0FA")
    b.box(water, (0.94, length - 0.04, 0.06), matrix=run @ move(z=0.22), vary=0.03)
    # Water curling over the lip and down on to the paddles.
    spill = [(lip, 6.3), (lip - 0.22, 6.2), (lip - 0.36, 5.95), (lip - 0.42, 5.62)]
    for (y0, z0), (y1, z1) in zip(spill, spill[1:]):
        b.poly(foam, [(fx - 0.44, y0, z0), (fx + 0.44, y0, z0), (fx + 0.4, y1, z1), (fx - 0.4, y1, z1)], vary=0.03, both=True)
    # Two trestles behind the wheel. The near one only has knee braces: the wheel swings through the bottom of it.
    for y, braced in ((3.12, False), (4.3, True)):
        top = bed(y) - 0.16
        b.box(timber, (2.0, 0.2, 0.2), matrix=move(fx, y, top), mat="timber")
        for sx in (-1, 1):
            beam(b, timber, (fx + sx * 0.98, y, -1.2), (fx + sx * 0.8, y, top - 0.08), 0.18)
            beam(b, timber, (fx + sx * 0.82, y, top - 0.85), (fx + sx * 0.32, y, top - 0.12), 0.11)
        if braced:
            beam(b, timber, (fx - 0.95, y, 0.4), (fx + 0.84, y, 4.6), 0.11)
            beam(b, timber, (fx + 0.95, y, 0.4), (fx - 0.84, y, 4.6), 0.11)
    # A sluice gate at the head of the trough.
    for sx in (-1, 1):
        b.box(timber, (0.12, 0.12, 1.3), matrix=move(fx + sx * 0.64, far - 0.1, bed(far) + 0.55), mat="timber")
    b.box(timber, (1.5, 0.14, 0.12), matrix=move(fx, far - 0.1, bed(far) + 1.2), mat="timber")
    b.box(shade(board, 0.85), (1.0, 0.06, 0.6), matrix=move(fx, far - 0.1, bed(far) + 0.42), mat="planks", tile=0.9, grain=2)
    b.box(iron, (0.06, 0.06, 0.5), matrix=move(fx, far - 0.1, bed(far) + 1.0), vary=0.0)

    # By the front wall: two barrels, sacks of flour, a crate and a worn-out millstone.
    barrel(b, -2.12, -d - 0.62, -0.06, 0.37, 0.98)
    barrel(b, -1.5, -d - 0.82, -0.06, 0.3, 0.8, srgb("#93643A"))
    sack(b, -0.95, -d - 0.5, -0.04, 0.38, turn=15, lean=-8)
    sack(b, -0.6, -d - 1.05, -0.04, 0.34, turn=-30, lean=6)
    crate(b, move(-2.6, -d - 1.3, -0.05) @ rot("Z", 18), (0.7, 0.62, 0.56))
    stone_m = move(0.02, -d - 0.26, 0.56) @ rot("X", 76)
    b.cone(srgb("#CBC6BB"), 0.58, 0.58, 0.17, segments=12, matrix=stone_m, vary=0.05)
    b.box(srgb("#3A3530"), (0.16, 0.16, 0.19), matrix=stone_m, vary=0.0)
    return b.finish("mill")


def build_wheel():
    """The waterwheel. Its axle runs along X through the origin, so three.js spins it with rotation.x.
    Model radius 2.5 to the tips of the paddles."""
    b = Builder(textured=True)
    timber, paddle, iron = srgb("#6F4B2B"), srgb("#B5854F"), srgb("#3B3F46")
    buckets = 16
    turned = rot("Y", 90)   # stands a ring up so that its axis runs along X
    for side in (-0.47, 0.47):
        ring(b, timber, 1.98, 2.36, 0.075, move(x=side) @ turned, segments=buckets)
        ring(b, shade(timber, 0.9), 1.08, 1.28, 0.055, move(x=side) @ turned, segments=buckets)
        for i in range(8):
            a = (i + 0.5) / 8 * math.tau
            beam(b, timber, (side, math.cos(a) * 0.3, math.sin(a) * 0.3), (side, math.cos(a) * 2.08, math.sin(a) * 2.08), 0.11, tall=0.17)
    for i in range(buckets):
        a = i / buckets * 360
        # The sole board closes the back of each bucket, the paddle board is its angled floor.
        b.box(shade(paddle, 0.82), (1.02, 0.8, 0.05), matrix=rot("X", a + 360 / buckets / 2) @ move(z=1.97), mat="planks", tile=1.6, vary=0.08)
        b.box(paddle, (1.04, 0.06, 0.62), matrix=rot("X", a) @ move(z=2.22) @ rot("X", 28), mat="planks", tile=1.3, vary=0.1, grain=0)
    # The hub: an eight-sided block bound with two iron hoops.
    b.cone(shade(timber, 0.85), 0.42, 0.42, 1.36, segments=8, matrix=turned, mat="timber", vary=0.06)
    for side in (-0.5, 0.5):
        b.cone(iron, 0.45, 0.45, 0.1, segments=8, matrix=move(x=side) @ turned, vary=0.03, caps=False)
    return b.finish("wheel")


def build_cog():
    """A wooden gear lying in the XZ plane, facing -Y, origin at its centre. Turned about Y,
    which is rotation.z in three.js. 0.2 thick, 1.21 in radius to the tips of the teeth."""
    b = Builder(textured=True)
    wood, dark, iron = srgb("#D6A55E"), srgb("#8A6238"), srgb("#3B3F46")
    facing = rot("X", 90)   # stands a ring up so that it faces -Y
    ring(b, wood, 0.66, 1.0, 0.1, facing, segments=18, back=False, tile=1.2)
    teeth = 12
    for i in range(teeth):
        # Each tooth is a block pinched towards its tip. Its own Z axis points outwards.
        m = rot("Y", i / teeth * 360) @ move(x=1.09) @ rot("Y", 90)
        b.box(dark, (0.28, 0.2, 0.25), matrix=m, top=(0.6, 1.0), mat="timber", tile=0.8, vary=0.07)
    for i in range(5):
        a = math.radians(36 + i * 72)
        beam(b, shade(wood, 0.9), (math.cos(a) * 0.2, 0, math.sin(a) * 0.2), (math.cos(a) * 0.7, 0, math.sin(a) * 0.7), 0.16)
    b.cone(dark, 0.26, 0.26, 0.3, segments=8, matrix=facing, mat="timber", tile=0.8)
    b.cone(iron, 0.1, 0.1, 0.36, segments=6, matrix=facing, vary=0.0)
    return b.finish("cog")


def build_cabin():
    """A log cabin part way through being built: walls and gables up, one side of the roof boarded
    and half shingled, the other still bare rafters, scaffolding down that side. Door faces -Y.

    Numbers three.js relies on, in this file's coordinates (three.js is x, z, -y):
      glowing pane at (2.0, -2.85, 1.9), 0.9 wide and 0.8 high;
      chimney top, for the smoke, at (-1.6, 3.05, 6.0);
      the hammer hangs over the scaffold and comes down on the eave boards near (3.75, -0.2, 3.6).
    """
    b = Builder(textured=True)
    browns = [srgb("#A9743F"), srgb("#96633A"), srgb("#B88449"), srgb("#8E5C33")]
    new_wood, roof, stone, pole = srgb("#E3C690"), srgb("#B4502F"), srgb("#A9A59B"), srgb("#C9A66B")
    dark, iron, door = srgb("#5B3F26"), srgb("#3B3F46"), srgb("#2F7D74")
    w, d, r, step, rows = 3.2, 2.6, 0.2, 0.375, 8
    end = 0.38   # how far the logs run on past the corners

    def course(a, c, gaps=()):
        """One log of a wall from a to c, left out wherever a door or window gap falls."""
        a, c = Vector(a), Vector(c)
        along = (c - a).normalized()
        cuts = [0.0] + [t for gap in gaps for t in gap] + [(c - a).length]
        for t0, t1 in zip(cuts[0::2], cuts[1::2]):
            if t1 - t0 > 0.1:
                log(b, random.choice(browns), a + along * t0, a + along * t1, r)

    # Walls. The front and back logs sit half a log lower than the side ones, which is what
    # notches them together at the corners. Gaps are measured from the left end of each log.
    x0 = -w - end
    door_gap = (-0.72 - x0, 0.72 - x0)
    window_gap = (1.5 - x0, 2.5 - x0)
    for i in range(rows):
        z = 0.2 + i * step
        gaps = [door_gap] if i < 6 else []
        if i in (4, 5):
            gaps.append(window_gap)
        course((x0, -d, z), (-x0, -d, z), gaps)
        course((x0, d, z), (-x0, d, z))
        for sx in (-1, 1):
            course((sx * w, -d - end, z + step / 2), (sx * w, d + end, z + step / 2))
    # Gables: shorter and shorter logs up to the ridge, front and back.
    ridge_z, eave_z, eave_x = 5.62, 3.52, 3.95
    slope = (ridge_z - eave_z) / eave_x
    for sy in (-1, 1):
        for k in range(6):
            z = 0.2 + (rows + k) * step
            half = min(w + end, (ridge_z - 0.34 - z - r) / slope)
            if half > 0.35:
                course((-half, sy * d, z), (half, sy * d, z))
    # The dark inside, so the open door and the bare rafters do not show the backs of the far walls.
    b.box(srgb("#2A211A"), (2 * w - 0.3, 2 * d - 0.3, 0.1), matrix=move(z=0.06), vary=0.0)
    b.box(srgb("#30251C"), (1.5, 0.1, 2.3), matrix=move(y=-d + 0.24, z=1.15), vary=0.0)

    # Door: a frame of squared posts, and a boarded door standing ajar.
    for sx in (-1, 1):
        b.box(dark, (0.18, 0.5, 2.36), matrix=move(sx * 0.81, -d, 1.14), mat="timber")
    b.box(dark, (1.98, 0.54, 0.2), matrix=move(0, -d, 2.34), mat="timber", bevel=0.03)
    leaf = move(-0.7, -d - 0.26, 1.14) @ rot("Z", -52)
    b.box(door, (1.36, 0.08, 2.12), matrix=leaf @ move(x=0.68), mat="planks", tile=1.1, grain=2)
    for z in (-0.72, 0.72):
        b.box(shade(door, 0.75), (1.24, 0.04, 0.13), matrix=leaf @ move(x=0.68, y=-0.06, z=z), mat="timber", tile=0.8)
    b.box(iron, (0.07, 0.07, 0.22), matrix=leaf @ move(x=1.2, y=-0.08), vary=0.0)
    b.box(stone, (1.8, 0.8, 0.18), matrix=move(0, -d - 0.62, 0.0), bevel=0.05, vary=0.05)
    lantern(b, -1.18, -d - r, 2.1)
    window(b, wall(2.0, -d - r, 1.9), 0.9, 0.8, glass_out=0.03, mull_out=0.055, t=0.12)

    # Roof frame: a ridge pole and two purlins on the gables, rafters over them.
    log(b, browns[3], (0, -d - 0.75, ridge_z - 0.3), (0, d + 0.75, ridge_z - 0.3), 0.17, rings=2)
    for sx in (-1, 1):
        log(b, browns[1], (sx * 1.95, -d - 0.7, ridge_z - 0.36 - slope * 1.95), (sx * 1.95, d + 0.7, ridge_z - 0.36 - slope * 1.95), 0.14)
        for y in (-3.05, -1.55, 0, 1.55, 3.05):
            beam(b, new_wood, (sx * (eave_x + 0.1), y, eave_z - 0.2), (0, y, ridge_z - 0.08), 0.12, tall=0.17)
    front, back = -d - 0.85, d + 0.85
    # Left side: boarded all over, shingled from the eave to a little past half way, battens on the rest.
    roof_slab(b, new_wood, (-eave_x - 0.15, eave_z - 0.08), (-0.06, ridge_z + 0.02), front, back, thick=0.09, under=new_wood, mat="planks", tile=1.5)
    part = 0.58
    roof_slab(b, roof, (-eave_x - 0.25, eave_z - 0.07), (-eave_x * (1 - part), eave_z + (ridge_z - eave_z) * part + 0.1), front - 0.06, back + 0.06, thick=0.08, under=shade(roof, 0.7))
    for t in (0.72, 0.88):
        x, z = -eave_x * (1 - t), eave_z + (ridge_z - eave_z) * t
        b.box(shade(new_wood, 0.85), (0.1, back - front, 0.06), matrix=move(x, 0, z + 0.07) @ rot("Y", -math.degrees(math.atan(slope))), mat="timber")
    # Right side: only the first few boards are on, and the next one is being nailed down.
    for i, (y0, y1) in enumerate(((front, back), (front, back), (front, 0.6), (front + 0.3, -1.2))):
        t0, t1 = i * 0.115, (i + 1) * 0.115 - 0.012
        roof_slab(b, shade(new_wood, 1.0 - 0.04 * (i % 2)), (eave_x + 0.15 - (eave_x + 0.15) * t0, eave_z - 0.08 + (ridge_z - eave_z + 0.1) * t0),
                  (eave_x + 0.15 - (eave_x + 0.15) * t1, eave_z - 0.08 + (ridge_z - eave_z + 0.1) * t1), y0, y1, thick=0.08, under=new_wood, mat="planks", tile=1.9)

    # Stone chimney up the back wall, wide at the hearth and stepped in above it.
    cx, cy = -1.6, d + 0.45
    b.box(stone, (1.4, 0.95, 2.4), matrix=move(cx, cy, 0.8), mat="stone", tile=1.6, top=(0.72, 0.86))
    b.box(stone, (0.9, 0.78, 4.2), matrix=move(cx, cy, 3.78), mat="stone", tile=1.6)
    b.box(shade(stone, 0.85), (1.1, 0.98, 0.16), matrix=move(cx, cy, 5.9), bevel=0.04, vary=0.04)
    for x, y, z in ((cx - 0.46, cy + 0.1, 2.6), (cx + 0.46, cy - 0.12, 3.5), (cx - 0.1, cy + 0.4, 4.3), (cx + 0.2, cy + 0.4, 2.9)):
        b.box(shade(stone, 1.15), (0.34, 0.3, 0.24), matrix=move(x, y, z), bevel=0.05, vary=0.05)

    # Scaffolding down the open side: four poles, ledgers lashed across them, a deck of loose boards.
    sx0, sx1 = w + 0.85, w + 2.25
    for x in (sx0, sx1):
        for y in (-1.9, 1.9):
            log(b, pole, (x, y, -0.3), (x, y, 4.7), 0.085, rings=0)
            b.box(dark, (0.24, 0.24, 0.1), matrix=move(x, y, 2.5), vary=0.03)
        log(b, pole, (x, -2.25, 2.5), (x, 2.25, 2.5), 0.07)
    for y in (-1.9, 0, 1.9):
        log(b, pole, (sx0 - 0.25, y, 2.62), (sx1 + 0.25, y, 2.62), 0.065)
    for i, x in enumerate((sx0 + 0.2, sx0 + 0.68, sx0 + 1.16)):
        b.box(shade(new_wood, 0.95 - 0.06 * i), (0.44, 4.0 + 0.3 * (i % 2), 0.07), matrix=move(x, 0.1 * (i - 1), 2.73) @ rot("Z", (i - 1) * 1.5), mat="planks", tile=1.76)
    log(b, pole, (sx1, -1.9, 3.75), (sx1, 1.9, 3.75), 0.06)
    beam(b, pole, (sx1 + 0.06, -1.9, 0.3), (sx1 + 0.06, 1.9, 2.4), 0.09)
    beam(b, pole, (sx1 + 0.06, 1.9, 0.3), (sx1 + 0.06, -1.9, 2.4), 0.09)
    # A ladder up to the deck from the front.
    for x in (sx0 + 0.3, sx0 + 0.95):
        beam(b, pole, (x, -3.5, -0.1), (x, -2.2, 3.1), 0.09)
    for i in range(7):
        t = (i + 0.7) / 7.6
        beam(b, pole, (sx0 + 0.3, -3.5 + 1.3 * t, 3.2 * t - 0.1), (sx0 + 0.95, -3.5 + 1.3 * t, 3.2 * t - 0.1), 0.07)
    # On the deck: a bundle of shingles waiting to go on, and a bucket of nails.
    for i in range(5):
        b.box(shade(roof, 0.9 + 0.05 * (i % 3)), (0.5, 0.7, 0.05), matrix=move(sx0 + 0.45, 1.25, 2.8 + i * 0.055) @ rot("Z", (i % 3 - 1) * 4), mat="shingles", tile=0.9)
    b.cone(srgb("#8A8E94"), 0.13, 0.17, 0.26, segments=8, matrix=move(sx0 + 1.1, -1.0, 2.9), vary=0.04)

    # The yard. A sawhorse with a plank across it and a saw left in the cut...
    for x in (-5.2, -3.8):
        beam(b, pole, (x, -4.35, -0.05), (x, -3.9, 1.0), 0.12)
        beam(b, pole, (x, -3.45, -0.05), (x, -3.9, 1.0), 0.12)
    b.box(pole, (2.0, 0.17, 0.17), matrix=move(-4.5, -3.9, 1.0), mat="timber")
    b.box(new_wood, (3.3, 0.5, 0.09), matrix=move(-4.5, -3.9, 1.14) @ rot("Z", 8), mat="planks", tile=2.0)
    saw = move(-3.65, -3.82, 1.18) @ rot("Z", 98) @ rot("Y", -28)
    b.box(srgb("#C9CDD3"), (0.95, 0.02, 0.2), matrix=saw @ move(x=0.3, z=0.1), top=(1.0, 1.0), vary=0.02)
    b.box(srgb("#C8553D"), (0.24, 0.05, 0.3), matrix=saw @ move(x=0.86, z=0.14), vary=0.03)
    # ...a stack of sawn boards on two bearers...
    for y in (-2.9, -1.9):
        b.box(dark, (0.14, 0.14, 0.14), matrix=move(-4.5, y, 0.05) @ rot("Z", 90), mat="timber")
    for i in range(5):
        b.box(shade(new_wood, 0.92 + 0.04 * (i % 3)), (0.5, 2.7, 0.08), matrix=move(-4.5 + (i % 2) * 0.06, -2.4, 0.17 + i * 0.085) @ rot("Z", (i % 3 - 1) * 2.5), mat="planks", tile=2.0, grain=1)
    # ...a pile of logs with their sawn ends towards the door...
    pile = [(-5.75, 0.25), (-5.2, 0.25), (-4.65, 0.25), (-5.47, 0.72), (-4.92, 0.72), (-5.2, 1.19)]
    for i, (x, z) in enumerate(pile):
        log(b, browns[i % 4], (x, 0.5 + 0.1 * (i % 2), z), (x, 2.9, z), 0.27, sides=7, rings=2)
    for x in (-6.08, -4.32):
        log(b, pole, (x, 1.7, -0.2), (x, 1.7, 0.75), 0.06, rings=0)
    # ...and a chopping block with the axe left in it, split firewood lying round it.
    log(b, browns[3], (4.6, -4.0, -0.1), (4.6, -4.0, 0.7), 0.5, sides=9, rings=2)
    beam(b, pole, (4.66, -3.98, 0.86), (5.2, -3.9, 1.62), 0.07)
    b.box(srgb("#8A8E94"), (0.32, 0.07, 0.24), matrix=move(4.62, -3.99, 0.8) @ rot("Y", 35), top=(0.3, 1.0), vary=0.03)
    for x, y, turn in ((5.4, -4.5, 20), (5.2, -3.3, -40), (4.0, -4.8, 75)):
        b.box(PALE_WOOD, (0.22, 0.62, 0.18), matrix=move(x, y, 0.07) @ rot("Z", turn), top=(0.5, 1.0), vary=0.06, mat="timber", tile=0.8)
    return b.finish("cabin")


def build_hammer():
    """Claw hammer that taps away at the cabin roof. Origin at the end of the handle, which is the
    hand it swings from. It swings about -Y (rotation.z in three.js), striking with its -X face."""
    b = Builder(textured=True)
    steel = srgb("#6A6F78")
    b.cone(srgb("#B98552"), 0.07, 0.055, 1.2, segments=6, matrix=move(z=0.6), mat="timber", tile=0.7, vary=0.05)
    b.cone(srgb("#C8553D"), 0.085, 0.075, 0.36, segments=6, matrix=move(z=0.2), vary=0.04)
    b.box(steel, (0.3, 0.22, 0.24), matrix=move(z=1.3), bevel=0.03, vary=0.04)
    # The striking face, on a short neck.
    b.cone(steel, 0.11, 0.09, 0.16, segments=8, matrix=move(x=-0.22, z=1.3) @ rot("Y", 90), vary=0.04)
    b.cone(shade(steel, 1.2), 0.14, 0.14, 0.09, segments=8, matrix=move(x=-0.34, z=1.3) @ rot("Y", 90), vary=0.03)
    # The claw: two prongs curving away and down.
    for y in (-0.06, 0.06):
        beam(b, steel, (0.12, y, 1.34), (0.4, y, 1.24), 0.07, mat="plain", tall=0.09)
        beam(b, steel, (0.38, y, 1.25), (0.52, y, 1.08), 0.06, mat="plain", tall=0.07)
    return b.finish("hammer")


def build_lookout():
    """A fire lookout: a glazed cab with propped-up shutters on four braced legs, a railed gallery
    round it and two flights of stairs up to it. Door faces -Y.

    Numbers three.js relies on, in this file's coordinates (three.js is x, z, -y):
      the band of windows runs right round the cab, 3.9 square and 1.16 high, centred at z = 10.72
      (three.js lays a glowing box 3.94 square over it, so everything in front of the glass here
      stands at least 1.98 out from the middle);
      stovepipe top, for the smoke, at (1.1, 0.8, 13.4).
    """
    b = Builder(textured=True)
    timber, dark, wall_c, trim = srgb("#8A6238"), srgb("#5B4327"), srgb("#C4623A"), srgb("#F3E6C8")
    roof, glass, shutter, iron = srgb("#4B6660"), srgb("#FFD27A"), srgb("#2F7D74"), srgb("#3B3F46")
    legs, deck_z, cab, splay = 2.2, 9.0, 2.0, 0.95
    feet = [(-legs - splay, -legs - splay), (legs + splay, -legs - splay), (legs + splay, legs + splay), (-legs - splay, legs + splay)]
    tops = [(-legs, -legs), (legs, -legs), (legs, legs), (-legs, legs)]

    def on_leg(k, z):
        t = z / deck_z
        return (feet[k][0] + (tops[k][0] - feet[k][0]) * t, feet[k][1] + (tops[k][1] - feet[k][1]) * t, z)

    # Four splayed legs on stone footings, tied together at two levels and cross braced between.
    for k in range(4):
        b.box(srgb("#A9A59B"), (0.95, 0.95, 0.9), matrix=move(feet[k][0], feet[k][1], 0.0), bevel=0.08, top=(0.8, 0.8), vary=0.06)
        beam(b, timber, on_leg(k, 0.3), on_leg(k, deck_z - 0.1), 0.34, bevel=0.04)
    for i in range(4):
        j = (i + 1) % 4
        for z in (4.5, 8.45):
            beam(b, timber, on_leg(i, z), on_leg(j, z), 0.2, tall=0.24)
        for z0, z1 in ((0.75, 4.3), (4.7, 8.3)):
            beam(b, dark, on_leg(i, z0), on_leg(j, z1), 0.13)
            beam(b, dark, on_leg(j, z0), on_leg(i, z1), 0.13)
            mid = (Vector(on_leg(i, (z0 + z1) / 2)) + Vector(on_leg(j, (z0 + z1) / 2))) / 2
            b.box(iron, (0.26, 0.26, 0.26), matrix=Matrix.Translation(mid), vary=0.03)   # the bolt plate where the braces cross

    # The gallery: joists, a boarded deck with a fascia round it, and a handrail with a gap for the stairs.
    half = 3.7
    for y in (-3.0, -1.5, 0, 1.5, 3.0):
        b.box(dark, (2 * half - 0.2, 0.18, 0.24), matrix=move(y=y, z=deck_z - 0.24), mat="timber")
    b.box(timber, (2 * half, 2 * half, 0.12), matrix=move(z=deck_z - 0.06), mat="planks", tile=2.2, vary=0.03)
    for turn in (0, 90, 180, 270):
        b.box(dark, (2 * half + 0.12, 0.1, 0.3), matrix=rot("Z", turn) @ move(y=-half, z=deck_z - 0.13), mat="timber")
    rail = half - 0.1
    gap = (-2.25, -0.95)   # where the stairs come up, on the front side
    for turn in (0, 90, 180, 270):
        side = rot("Z", turn)
        runs = [(-rail, gap[0]), (gap[1], rail)] if turn == 0 else [(-rail, rail)]
        for x0, x1 in runs:
            for z, thick in ((deck_z + 1.05, 0.13), (deck_z + 0.55, 0.08)):
                b.box(dark, (x1 - x0 + 0.1, thick, thick), matrix=side @ move((x0 + x1) / 2, -rail, z), mat="timber")
            count = max(1, round((x1 - x0) / 1.25))
            for i in range(count + 1):
                x = x0 + (x1 - x0) * i / count
                b.box(timber, (0.12, 0.12, 1.1), matrix=side @ move(x, -rail, deck_z + 0.52), mat="timber")

    # The cab. Boarded below the sills, glass all the way round above them.
    b.box(wall_c, (2 * cab, 2 * cab, 1.14), matrix=move(z=deck_z + 0.57), mat="planks", tile=1.14)
    b.box(glass, (2 * cab - 0.1, 2 * cab - 0.1, 1.16), matrix=move(z=deck_z + 1.72), vary=0.0)
    b.box(trim, (2 * cab + 0.26, 2 * cab + 0.26, 0.09), matrix=move(z=deck_z + 1.13), vary=0.03)   # the sill
    b.box(trim, (2 * cab + 0.2, 2 * cab + 0.2, 0.26), matrix=move(z=deck_z + 2.43), vary=0.03)    # the head
    for turn in (0, 90, 180, 270):
        side = rot("Z", turn)
        b.box(trim, (0.2, 0.2, 2.3), matrix=side @ move(-cab - 0.02, -cab - 0.02, deck_z + 1.15), vary=0.03)      # corner post
        for x in (-0.67, 0.67):
            b.box(trim, (0.1, 0.1, 1.16), matrix=side @ move(x, -cab - 0.03, deck_z + 1.72), vary=0.03)          # glazing bars
        # A shutter hinged along the top of the windows and propped open like an awning.
        hinge = side @ move(y=-cab - 0.14, z=deck_z + 2.42) @ rot("X", -72)
        b.box(shutter, (3.5, 0.07, 1.16), matrix=hinge @ move(z=-0.58), mat="planks", tile=1.16, grain=0)
        for x in (-1.2, 1.2):
            b.box(shade(shutter, 0.75), (0.1, 0.04, 1.1), matrix=hinge @ move(x=x, y=0.05, z=-0.58), vary=0.03)
            prop_top = hinge @ Vector((x, 0.04, -1.05))
            beam(b, dark, side @ Vector((x, -cab - 0.12, deck_z + 1.2)), prop_top, 0.05)
    # The door, hung outside the glass so the glow does not swallow it.
    b.box(trim, (0.9, 0.08, 1.95), matrix=move(-1.0, -cab - 0.07, deck_z + 0.98), mat="planks", tile=1.0, grain=2)
    b.box(glass, (0.5, 0.03, 0.55), matrix=move(-1.0, -cab - 0.115, deck_z + 1.45), vary=0.0)
    b.box(iron, (0.07, 0.07, 0.07), matrix=move(-0.68, -cab - 0.14, deck_z + 0.95), vary=0.0)
    lantern(b, -0.3, -cab - 0.02, deck_z + 1.05)

    # Roof: a shingled pyramid with deep eaves, a stovepipe, and a pennant on a mast.
    eave = cab + 1.2
    b.box(dark, (2 * eave - 0.1, 2 * eave - 0.1, 0.1), matrix=move(z=deck_z + 2.6), mat="timber")
    b.cone(roof, eave * math.sqrt(2), 0.0, 1.9, segments=4, matrix=move(z=deck_z + 3.56) @ rot("Z", 45), vary=0.06, mat="plain")
    hips = [f for f in b.bm.faces if f.material_index == 0 and abs(f.calc_center_median().z - (deck_z + 3.24)) < 0.2 and f.normal.z > 0.2]
    b.paint(hips, roof, 0.06, "shingles")
    b.map_auto(hips, "shingles")
    for turn in (45, 135, 225, 315):
        a = math.radians(turn)
        beam(b, shade(roof, 0.75), (math.cos(a) * eave * 1.4, math.sin(a) * eave * 1.4, deck_z + 2.66), (0, 0, deck_z + 4.56), 0.16, tall=0.1)
    b.cone(dark, 0.13, 0.13, 1.0, segments=6, matrix=move(1.1, 0.8, deck_z + 3.85), vary=0.04)
    b.cone(dark, 0.26, 0.0, 0.2, segments=6, matrix=move(1.1, 0.8, deck_z + 4.42), vary=0.04)
    b.cone(shade(roof, 0.75), 0.24, 0.16, 0.16, segments=6, matrix=move(1.1, 0.8, deck_z + 3.5), vary=0.04)
    b.cone(srgb("#D8D8D8"), 0.045, 0.04, 2.0, segments=5, matrix=move(z=deck_z + 5.4))
    red = srgb("#E8443A")
    b.poly(red, [(0.03, 0, deck_z + 6.4), (1.05, 0, deck_z + 6.1), (0.03, 0, deck_z + 5.8)], both=True)

    # Stairs: two flights zig-zagging up the front, a landing half way, a handrail on the outside.
    sy = -half - 0.62

    def flight(a, c, steps):
        a, c = Vector(a), Vector(c)
        for dy in (-0.52, 0.52):
            beam(b, dark, a + Vector((0, dy, -0.12)), c + Vector((0, dy, -0.12)), 0.09, tall=0.24)
        for i in range(steps):
            p = a.lerp(c, (i + 0.5) / steps)
            b.box(timber, (0.36, 1.1, 0.07), matrix=move(p.x, p.y, p.z + 0.04), mat="planks", tile=1.1, grain=1)
        beam(b, dark, a + Vector((0, -0.52, 1.0)), c + Vector((0, -0.52, 1.0)), 0.08)
        for t in (0.03, 0.5, 0.97):
            p = a.lerp(c, t)
            b.box(dark, (0.09, 0.09, 1.05), matrix=move(p.x, p.y - 0.52, p.z + 0.5), mat="timber")

    flight((-2.9, sy, 0.0), (2.1, sy, 4.5), 10)
    b.box(timber, (1.5, 1.3, 0.12), matrix=move(2.85, sy, 4.5), mat="planks", tile=1.3)
    for dx, dy in ((0.65, -0.55), (0.65, 0.55), (-0.5, -0.55)):
        b.box(dark, (0.14, 0.14, 4.7), matrix=move(2.85 + dx, sy + dy, 2.1), mat="timber")
    for a, c in (((3.5, sy - 0.55, 5.5), (3.5, sy + 0.55, 5.5)), ((2.2, sy - 0.55, 5.5), (3.5, sy - 0.55, 5.5))):
        beam(b, dark, a, c, 0.08)
    for x, y in ((3.5, sy - 0.55), (3.5, sy + 0.55)):
        b.box(dark, (0.09, 0.09, 1.0), matrix=move(x, y, 5.0), mat="timber")
    flight((2.3, sy, 4.5), (-1.6, sy, deck_z), 10)
    b.box(timber, (1.3, 0.75, 0.1), matrix=move(-1.6, -half - 0.3, deck_z - 0.07), mat="planks", tile=1.3)

    # Up on the gallery: a rain barrel and a crate of supplies. Down below: split wood stacked against a leg.
    barrel(b, 2.9, 2.85, deck_z, 0.36, 0.9)
    crate(b, move(2.95, -2.6, deck_z) @ rot("Z", 12), (0.7, 0.6, 0.5))
    for i, (y, z) in enumerate(((0.0, 0.18), (0.36, 0.18), (0.72, 0.18), (0.18, 0.5), (0.54, 0.5), (0.36, 0.82))):
        log(b, srgb("#A9743F") if i % 2 else srgb("#8E5C33"), (-2.6, 2.2 + y, z), (-1.3, 2.2 + y, z), 0.18, rings=2)
    return b.finish("lookout")


def build_easel():
    """A painter's easel, far bigger than life, with a half-finished painting of the mountain on it. Faces -Y.
    The middle of the canvas is at about (0, 0.4, 3.5), which is where three.js has the brush dab at it."""
    b = Builder(textured=True)
    wood, dark, iron = srgb("#B98552"), srgb("#8A6238"), srgb("#3B3F46")
    lean, set_back = 0.75, 0.32   # the legs stand this far behind the shelf, so the canvas sits in front of them
    # Two front legs and one back leg, meeting at a block near the top.
    beam(b, wood, (-1.7, set_back, -0.15), (-0.5, set_back + lean, 6.4), 0.24, bevel=0.03)
    beam(b, wood, (1.7, set_back, -0.15), (0.5, set_back + lean, 6.4), 0.24, bevel=0.03)
    beam(b, dark, (0, 3.3, -0.15), (0, set_back + lean, 6.2), 0.2)
    b.box(dark, (1.3, 0.34, 0.36), matrix=move(0, set_back + lean + 0.02, 6.25), mat="timber", bevel=0.04)
    b.box(iron, (0.12, 0.4, 0.12), matrix=move(0, set_back + lean + 0.02, 6.25), vary=0.0)
    # The shelf the canvas rests on, with a lip to stop it sliding off, and a bar across the legs lower down.
    b.box(dark, (3.9, 0.94, 0.16), matrix=move(y=0.19, z=1.75), mat="timber", bevel=0.03)
    b.box(wood, (3.9, 0.1, 0.16), matrix=move(y=-0.26, z=1.88), mat="timber")
    beam(b, dark, (-1.48, set_back + 0.14, 1.0), (1.48, set_back + 0.14, 1.0), 0.15)
    beam(b, iron, (0, set_back + 0.2, 1.0), (0, 2.75, 1.05), 0.04, mat="plain", vary=0.0)   # the chain that stops the back leg sliding out

    # The canvas leans back with the legs. `spot` turns a point on its face (u across, v up, both in
    # model units from its bottom middle) into a point in the model.
    width, height, tilt = 4.6, 3.3, math.atan2(lean, 6.4)
    def spot(u, v, out=0.0):
        return (u, 0.2 + math.sin(tilt) * v - out, 1.85 + math.cos(tilt) * v)
    paper, edge = srgb("#FFF8E8"), srgb("#DCCBA6")
    half = width / 2
    # The stretched canvas has some thickness, a wooden stretcher showing at the back, and a clamp holding its top edge.
    slab = move(*spot(0, height / 2, -0.075)) @ rot("X", -math.degrees(tilt))
    b.box(edge, (width, 0.11, height), matrix=slab, mat="cloth", vary=0.02)
    for u in (-half + 0.14, 0, half - 0.14):
        b.box(wood, (0.2, 0.06, height - 0.1), matrix=slab @ move(x=u, y=0.08), mat="timber")
    for v in (-height / 2 + 0.14, height / 2 - 0.14):
        b.box(wood, (width - 0.1, 0.06, 0.2), matrix=slab @ move(y=0.08, z=v), mat="timber")
    clamp = spot(0, height + 0.08)
    b.box(dark, (0.7, 0.62, 0.2), matrix=move(clamp[0], clamp[1] + 0.14, clamp[2]), mat="timber", bevel=0.03)
    b.poly(paper, [spot(-half, 0), spot(half, 0), spot(half, height), spot(-half, height)], vary=0.0, mat="cloth", tile=0.9)
    # The painting so far: sky wash, sun, the mountain with its snow cap, a hill and two pines.
    # Each shape sits a hair in front of the one before so none of them flicker.
    b.poly(srgb("#BFE3F2"), [spot(-2.0, 1.2, 0.01), spot(2.0, 1.2, 0.01), spot(2.0, 3.0, 0.01), spot(-2.0, 3.0, 0.01)], vary=0.0)
    sun = [spot(1.25 + math.cos(i / 8 * math.tau) * 0.36, 2.45 + math.sin(i / 8 * math.tau) * 0.36, 0.02) for i in range(8)]
    b.poly(srgb("#FFC45E"), sun, vary=0.0)
    b.poly(srgb("#8A8F98"), [spot(-1.7, 0.9, 0.03), spot(1.0, 0.9, 0.03), spot(-0.3, 2.75, 0.03)], vary=0.0)
    b.poly(srgb("#F3F7FB"), [spot(-0.66, 2.25, 0.04), spot(0.02, 2.25, 0.04), spot(-0.3, 2.75, 0.04)], vary=0.0)
    b.poly(srgb("#74B95C"), [spot(-2.0, 0.35, 0.05), spot(2.0, 0.35, 0.05), spot(2.0, 1.0, 0.05), spot(0.4, 1.3, 0.05), spot(-2.0, 0.95, 0.05)], vary=0.0)
    for u in (1.15, 1.6):
        b.poly(srgb("#1F6B4A"), [spot(u - 0.2, 0.95, 0.06), spot(u + 0.2, 0.95, 0.06), spot(u, 1.75, 0.06)], vary=0.0)
    # Unpainted pencil lines for the part still to do.
    line = srgb("#9AA0A8")
    for v in (0.55, 0.75):
        b.poly(line, [spot(-1.8, v - 0.2, 0.07), spot(-0.4, v - 0.2, 0.07), spot(-0.4, v - 0.16, 0.07), spot(-1.8, v - 0.16, 0.07)], vary=0.0)

    # Paint pots on the grass, one with brushes standing in it.
    for x, y, colour in ((2.6, -0.9, "#E8703A"), (3.2, -0.3, "#17B487"), (2.9, -1.6, "#F2B93B"), (3.6, -1.2, "#4AA3D6")):
        b.cone(srgb("#D8D8D8"), 0.3, 0.33, 0.58, segments=8, matrix=move(x=x, y=y, z=0.27), vary=0.03)
        b.cone(srgb("#B8BCC2"), 0.345, 0.345, 0.06, segments=8, matrix=move(x=x, y=y, z=0.53), vary=0.02, caps=False)
        b.cone(srgb(colour), 0.28, 0.28, 0.05, segments=8, matrix=move(x=x, y=y, z=0.565), vary=0.0)
        # A dribble of paint down the side.
        b.box(srgb(colour), (0.1, 0.03, 0.28), matrix=move(x=x, y=y - 0.31, z=0.42), vary=0.0)
    for dx, dy, colour in ((0.1, 0.05, "#E8443A"), (-0.08, 0.1, "#3B6FB5"), (0.0, -0.1, "#FFFFFF")):
        tip = Vector((3.2 + dx * 3.2, -0.3 + dy * 3.2, 1.35))
        beam(b, dark, (3.2 + dx, -0.3 + dy, 0.5), tip, 0.045)
        beam(b, srgb(colour), tip, tip + Vector((dx * 0.5, dy * 0.5, 0.2)), 0.07, mat="plain", vary=0.0)
    # A three-legged stool with the palette left on it.
    sx, sy = -2.9, -1.7
    b.cone(dark, 0.58, 0.58, 0.14, segments=9, matrix=move(x=sx, y=sy, z=1.0), mat="timber", vary=0.05)
    for i in range(3):
        a = i / 3 * math.tau
        beam(b, wood, (sx + math.cos(a) * 0.55, sy + math.sin(a) * 0.55, -0.1), (sx + math.cos(a) * 0.25, sy + math.sin(a) * 0.25, 0.95), 0.11)
    b.cone(srgb("#C99A63"), 0.44, 0.44, 0.04, segments=9, matrix=move(sx + 0.05, sy - 0.05, 1.09) @ Matrix.Diagonal((1.2, 0.85, 1, 1)), vary=0.03)
    for i, colour in enumerate(("#E8443A", "#F2B93B", "#17B487", "#3B6FB5", "#FFFFFF")):
        a = 0.6 + i * 0.62
        b.blob(srgb(colour), 0.07, scale=(1, 1, 0.5), matrix=move(sx + 0.05 + math.cos(a) * 0.36, sy - 0.05 + math.sin(a) * 0.24, 1.12), vary=0.0)
    return b.finish("easel")


def build_pencil():
    """A pencil as tall as a tree, point down, to be stuck in the ground at an angle. Origin at the point."""
    b = Builder(textured=True)
    yellow = srgb("#F2B93B")
    b.cone(srgb("#2B2E33"), 0.0, 0.09, 0.3, segments=6, matrix=move(z=0.15), vary=0.0)
    b.cone(srgb("#EBD3A4"), 0.09, 0.34, 0.8, segments=6, matrix=move(z=0.7), vary=0.03, mat="timber", tile=0.6)
    b.cone(yellow, 0.34, 0.34, 4.6, segments=6, matrix=move(z=3.4), vary=0.07)
    b.cone(srgb("#2F7D74"), 0.345, 0.345, 0.28, segments=6, matrix=move(z=5.3), vary=0.03, caps=False)
    b.cone(srgb("#C9CDD3"), 0.37, 0.37, 0.44, segments=6, matrix=move(z=5.9), vary=0.03)
    for z in (5.78, 6.02):
        b.cone(srgb("#9AA0A8"), 0.385, 0.385, 0.06, segments=6, matrix=move(z=z), vary=0.02, caps=False)
    b.cone(srgb("#F47FA4"), 0.33, 0.3, 0.5, segments=6, matrix=move(z=6.35), vary=0.03)
    return b.finish("pencil")


def build_brush():
    """Paintbrush that hovers in front of the easel and dabs at the canvas. Bristles point towards +Y, origin mid-handle."""
    b = Builder()
    along = rot("X", -90)   # turns a shape's own Z axis to point along +Y
    blue, metal = srgb("#3B6FB5"), srgb("#C9CDD3")
    b.cone(blue, 0.05, 0.1, 1.7, segments=7, matrix=along @ move(z=-0.3), vary=0.05)
    b.blob(blue, 0.075, matrix=along @ move(z=-1.17), vary=0.03)
    b.cone(srgb("#FFF1D6"), 0.068, 0.076, 0.16, segments=7, matrix=along @ move(z=-0.62), vary=0.0, caps=False)
    b.cone(metal, 0.105, 0.12, 0.34, segments=7, matrix=along @ move(z=0.72), vary=0.03)
    for z in (0.62, 0.82):
        b.cone(srgb("#9AA0A8"), 0.125, 0.125, 0.04, segments=7, matrix=along @ move(z=z), vary=0.0, caps=False)
    # Bristles: pale where they leave the ferrule, loaded with paint towards the tip.
    b.cone(srgb("#E9D2A6"), 0.125, 0.15, 0.24, segments=7, matrix=along @ move(z=1.0), vary=0.05)
    b.cone(srgb("#E8703A"), 0.15, 0.02, 0.44, segments=7, matrix=along @ move(z=1.34), vary=0.06)
    return b.finish("brush")


# --- wildlife ---------------------------------------------------------------

def sweep(b, points, radii, colours, sides=7, squash=0.85, wide=1.0, vary=0.05):
    """A fat, bendy tube for bodies and tails: a ring of `sides` points round each point of the
    path, joined up. `colours` has one entry per stretch between two rings. A radius of nothing
    ends the tube in a point. `squash` and `wide` flatten the rings from above and from the sides.
    The path must never run straight up: the rings are squared off against the vertical."""
    points = [Vector(p) for p in points]
    rings = []
    for i, (p, r) in enumerate(zip(points, radii)):
        along = (points[min(i + 1, len(points) - 1)] - points[max(i - 1, 0)]).normalized()
        across = along.cross(Z_AXIS).normalized()
        if r < 0.02:
            rings.append([b.bm.verts.new(p)])
            continue
        rings.append([b.bm.verts.new(p + across * math.cos(k / sides * math.tau) * r * wide + Z_AXIS * math.sin(k / sides * math.tau) * r * squash) for k in range(sides)])
    for i, (r0, r1) in enumerate(zip(rings, rings[1:])):
        faces = []
        for k in range(sides):
            a, d = r0[k % len(r0)], r0[(k + 1) % len(r0)]
            e, c = r1[k % len(r1)], r1[(k + 1) % len(r1)]
            corners = [a, e, c, d]
            # A ring that is a single point gives the same corner twice: leave the repeat out and it is a triangle.
            corners = [v for n, v in enumerate(corners) if v not in corners[:n]]
            faces.append(b.bm.faces.new(corners))
        b.paint(faces, colours[i], vary)
    for ring_, colour in ((rings[0], colours[0]), (rings[-1], colours[-1])):
        if len(ring_) > 2:
            b.paint([b.bm.faces.new(ring_)], colour, vary)


def pointed_ear(b, matrix, coat, lining, tip=None, radius=0.115, height=0.32):
    """A thin pyramid of an ear standing on `matrix`, its hollow side towards -Y, with a paler
    lining and, for a fox, a dark tip."""
    thin = Matrix.Diagonal((1.0, 0.55, 1.0, 1.0)) @ rot("Z", 45)
    b.cone(coat, radius, 0.0, height, segments=4, matrix=matrix @ thin, vary=0.04)
    if tip:
        b.cone(tip, radius * 0.45, 0.0, height * 0.42, segments=4, matrix=matrix @ move(z=height * 0.303) @ thin, vary=0.0)

    def front(z):
        # How far forward the hollow side is at this height, plus a hair so the lining does not flicker.
        return -radius * 0.39 * (height / 2 - z) / height - 0.012
    z0, z1 = -height * 0.4, height * 0.08
    points = [(-radius * 0.45, front(z0), z0), (radius * 0.45, front(z0), z0), (0, front(z1), z1)]
    b.poly(lining, [matrix @ Vector(p) for p in points], vary=0.0)


def ball(b, colour, radius, matrix=None, scale=(1, 1, 1), segments=8, rings=4, jitter=0.0, vary=0.06):
    """A faceted ball with real poles, lighter than the icosphere `blob` makes: segments * (2 * rings - 2) triangles."""
    m = (matrix or Matrix.Identity(4)) @ Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0))
    before_f, before_v = set(b.bm.faces), set(b.bm.verts)
    bmesh.ops.create_uvsphere(b.bm, u_segments=segments, v_segments=rings, radius=radius, matrix=m)
    if jitter:
        for v in b.bm.verts:
            if v not in before_v:
                v.co += Vector((random.uniform(-1, 1), random.uniform(-1, 1), random.uniform(-1, 1))) * jitter
    faces = b._new_faces(before_f)
    b.paint(faces, colour, vary)
    return faces


def grow(b, nodes, links, tris, squash=1.0):
    """Grows one flowing skin round a stick skeleton and adds it to the builder, so that a body,
    its neck and its legs are a single surface with no joins. `nodes` are (x, y, z, radius),
    `links` the pairs of nodes joined by a bone; node 0 is the root. Blender's Skin modifier makes
    the surface, one level of subdivision rounds it, and it is then thinned to about `tris`
    triangles, which is what gives the flat hand-cut planes. `squash` narrows the result from
    side to side (a deer is deeper than it is wide). Returns the new faces, unpainted.
    The skin stops dead at the last node of a limb, so a rounded end (a head, a nose, an ear tip)
    needs one more small node just beyond it."""
    mesh = bpy.data.meshes.new("bones")
    mesh.from_pydata([n[:3] for n in nodes], links, [])
    obj = bpy.data.objects.new("bones", mesh)
    bpy.context.scene.collection.objects.link(obj)
    skin = obj.modifiers.new("skin", "SKIN")
    skin.use_smooth_shade = False
    for vert, node in zip(mesh.skin_vertices[0].data, nodes):
        vert.radius = (node[3], node[3])
        vert.use_root = False
    mesh.skin_vertices[0].data[0].use_root = True
    obj.modifiers.new("round", "SUBSURF").levels = 1

    def baked():
        bpy.context.view_layer.update()
        return bpy.data.meshes.new_from_object(obj.evaluated_get(bpy.context.evaluated_depsgraph_get()))

    full = baked()
    count = sum(len(p.vertices) - 2 for p in full.polygons)
    bpy.data.meshes.remove(full)
    thin = obj.modifiers.new("thin", "DECIMATE")
    thin.ratio = min(1.0, tris / count)
    thin.use_symmetry, thin.symmetry_axis = True, "X"
    result = baked()
    before_f, before_v = set(b.bm.faces), set(b.bm.verts)
    b.bm.from_mesh(result)
    faces = [f for f in b.bm.faces if f not in before_f]
    for v in b.bm.verts:
        if v not in before_v:
            v.co.x *= squash
    bmesh.ops.recalc_face_normals(b.bm, faces=faces)
    b.bm.normal_update()
    bpy.data.objects.remove(obj)
    bpy.data.meshes.remove(mesh)
    bpy.data.meshes.remove(result)
    return faces


def touch(b, start, direction):
    """Where a line from `start` along `direction` first meets what has been built so far, or None.
    A decimated skin never lands quite where its skeleton says, so eyes, noses and tails are
    placed by feeling for the surface instead of by guessing."""
    from mathutils.bvhtree import BVHTree
    hit = BVHTree.FromBMesh(b.bm).ray_cast(Vector(start), Vector(direction).normalized())[0]
    return hit


def tint(b, faces, rule, vary=0.05):
    """Paints each face with whatever `rule(centre, normal)` says, which is how one skin gets its
    belly, socks and patches without any of them being a separate lump."""
    for f in faces:
        b.paint([f], rule(f.calc_center_median(), f.normal), vary)


def dapple(b, faces, colour, size=0.035, every=3):
    """Cuts a small paler dot into every few of the given faces: spots."""
    for f in [f for f in faces if f.calc_area() > 0.012][::every]:
        # Shrink the face until what is left is about `size` from its middle to its edges.
        reach = 2 * f.calc_area() / f.calc_perimeter()
        bmesh.ops.inset_individual(b.bm, faces=[f], thickness=max(0.01, reach - size), depth=0.0)
        b.paint([f], colour, 0.0)


def leaf_ear(b, matrix, coat, lining, length=0.36, width=0.17):
    """A leaf-shaped ear standing on `matrix`: hollow side towards -Y with a paler lining inside a
    rim, and a ridge down the back so that it has some body."""
    h, w = length, width / 2
    outline = [(-w * 0.45, 0, 0), (w * 0.45, 0, 0), (w, 0, h * 0.45), (0, 0, h), (-w, 0, h * 0.45)]
    points = [matrix @ Vector(p) for p in outline]
    front = b.poly(coat, points, vary=0.03)
    bmesh.ops.inset_individual(b.bm, faces=[front], thickness=w * 0.3, depth=-w * 0.12)
    b.paint([front], lining, 0.0)
    low, high = matrix @ Vector((0, w * 0.5, h * 0.05)), matrix @ Vector((0, w * 0.6, h * 0.5))
    for corners in ([points[1], points[0], low], [points[0], points[4], high, low], [points[4], points[3], high],
                    [points[3], points[2], high], [points[2], points[1], low, high]):
        b.poly(coat, corners, vary=0.05)


def deer_bones():
    """The deer's skeleton as (name, head, tail, parent). It faces -Y, so its left (_L) is at +X.
    The neck is three bones, and the first starts deep inside the chest, well behind where the
    neck leaves the body. That lets the whole base of the neck swing down in front of the chest
    when the deer grazes, the way a real one's does, where a hinge at the top of the shoulders
    would open like a lid. Each leg is two bones, held on the ground by deer_solve()."""
    bones = [("hips", (0, 0.7, 1.45), (0, 0.7, 1.8), None), ("chest", (0, 0.05, 1.75), (0, -0.6, 1.75), "hips"),
             ("neck1", (0, -0.68, 1.68), (0, -1.12, 2.1), "chest"), ("neck2", (0, -1.12, 2.1), (0, -1.33, 2.42), "neck1"),
             ("neck3", (0, -1.33, 2.42), (0, -1.44, 2.66), "neck2"), ("head", (0, -1.44, 2.66), (0, -2.04, 2.63), "neck3"),
             ("tail", (0, 1.2, 1.9), (0, 1.4, 1.8), "hips")]
    for s, side in ((1, "L"), (-1, "R")):
        ear = deer_ear(s)
        # Every joint of a leg has the same x, so the leg bends in a flat plane and the solver's answer for the rest pose is the rest pose.
        bones += [("ear_" + side, tuple(ear.translation), tuple(ear @ Vector((0, 0, 0.42))), "head"),
                  ("front_upper_" + side, (s * 0.245, -0.66, 1.42), (s * 0.245, -0.72, 0.95), "chest"),
                  ("front_lower_" + side, (s * 0.245, -0.72, 0.95), (s * 0.245, -0.76, 0.0), "front_upper_" + side),
                  ("hind_upper_" + side, (s * 0.268, 0.7, 1.42), (s * 0.268, 0.95, 0.72), "hips"),
                  ("hind_lower_" + side, (s * 0.268, 0.95, 0.72), (s * 0.268, 0.82, 0.0), "hind_upper_" + side)]
    return bones


def deer_ear(s):
    """Where an ear stands (s is 1 for the deer's left, -1 for its right): on the back of the skull, splayed outwards."""
    return move(s * 0.1, -1.48, 2.9) @ rot("Z", s * 14) @ rot("Y", s * 42) @ rot("X", 6)


def build_deer():
    """A deer, antlers and all, as one skin grown round a stick skeleton, so the neck runs into the
    shoulders with no join. Faces -Y, hooves on the origin. It is skinned to the bones in
    deer_bones() and exported with the clips in deer_clip(), so it can lower its head to graze."""
    coat, deep, cream, hoof = srgb("#B9773F"), srgb("#9A5E2F"), srgb("#F4E3BE"), srgb("#3E2B1C")
    dark, antler = srgb("#2E2018"), srgb("#EADBB8")
    b = Builder()
    bm = b.bm
    deform = bm.verts.layers.deform.verify()
    b.layer = bm.loops.layers.float_color["Color"]        # fetched again: adding a layer can orphan earlier handles
    names = [bone[0] for bone in deer_bones()]
    done = set()

    def bind(weights):
        """Binds every vertex made since the last call. `weights` is {bone: share}, or a function
        of a vertex's position that returns one."""
        for v in bm.verts:
            if v in done:
                continue
            share = weights(v.co) if callable(weights) else weights
            for name, amount in share.items():
                if amount > 0:
                    v[deform][names.index(name)] = amount
            done.add(v)

    # The stick skeleton the skin grows round: spine from the chest to the tail, the neck and head, then the four legs.
    nodes = [(0, -0.6, 1.72, 0.45), (0, 0.05, 1.78, 0.36), (0, 0.68, 1.82, 0.4),
             (0, 1.0, 1.84, 0.27), (0, 1.24, 1.93, 0.09), (0, 1.38, 1.82, 0.05)]
    links = [(0, 1), (1, 2), (2, 3), (3, 4), (4, 5)]
    # Neck (thick where it leaves the chest), skull, muzzle, and a last small node to round off the nose.
    # Each node is further from the last than it is wide. Packed any closer, the skin folds a collar round the neck.
    k = len(nodes)
    nodes += [(0, -1.02, 2.0, 0.3), (0, -1.22, 2.3, 0.24), (0, -1.38, 2.58, 0.19), (0, -1.55, 2.78, 0.21),
              (0, -1.8, 2.7, 0.13), (0, -1.97, 2.65, 0.09), (0, -2.04, 2.63, 0.045)]
    links += [(0, k)] + [(k + i, k + i + 1) for i in range(6)]
    for s in (-1, 1):
        k = len(nodes)   # foreleg: shoulder, knee, cannon, fetlock, hoof
        nodes += [(s * 0.3, -0.66, 1.42, 0.2), (s * 0.31, -0.72, 0.95, 0.1), (s * 0.31, -0.69, 0.5, 0.07), (s * 0.31, -0.72, 0.14, 0.075), (s * 0.31, -0.77, 0.04, 0.09)]
        links += [(0, k), (k, k + 1), (k + 1, k + 2), (k + 2, k + 3), (k + 3, k + 4)]
        k = len(nodes)   # hind leg: thigh, stifle, the hock bending back, fetlock, hoof
        nodes += [(s * 0.33, 0.7, 1.42, 0.25), (s * 0.34, 0.6, 1.0, 0.13), (s * 0.34, 0.95, 0.72, 0.08), (s * 0.34, 0.86, 0.16, 0.07), (s * 0.34, 0.81, 0.04, 0.09)]
        links += [(2, k), (k, k + 1), (k + 1, k + 2), (k + 2, k + 3), (k + 3, k + 4)]
    skin = grow(b, nodes, links, 1000, squash=0.8)
    # Decimating pulls the ends of the legs up a little. Stretch the shins back down so the hooves stand on the ground.
    feet = {v for f in skin for v in f.verts if v.co.z < 0.35}
    gap = min(v.co.z for v in feet)
    for v in feet:
        v.co.z -= gap * (1 - v.co.z / 0.35)

    def rule(c, n):
        if c.z < 0.15:
            return hoof
        if c.y < -1.98:
            return dark                                       # nose
        if c.y > 1.12:
            return cream if n.z < 0.15 else deep              # the tail: dark on top, white underneath
        if c.y > 0.92 and n.y > 0.4 and c.z > 1.35:
            return cream                                      # rump patch
        if c.z > 1.2 and n.z < -0.5 and (c.y > -1.0 or c.y < -1.68):
            return cream                                      # belly, and the chin
        if c.y < -0.95 and n.y < -0.35 and 1.45 < c.z < 2.5:
            return cream                                      # the bib, running up the throat
        return deep if c.z < 0.85 else coat
    tint(b, skin, rule)
    back = [f for f in skin if f.normal.z > 0.3 and f.calc_center_median().z > 1.8 and -0.75 < f.calc_center_median().y < 0.95 and abs(f.calc_center_median().x) > 0.06]
    dapple(b, back, cream, every=4)
    bind(deer_weights)

    for s in (-1, 1):
        # Eyes: dark beads sunk half into the skull, found by feeling for its side.
        side = touch(b, (s * 0.6, -1.64, 2.83), (-s, 0, 0)) or Vector((s * 0.15, -1.64, 2.83))
        ball(b, dark, 0.05, Matrix.Translation(side - Vector((s * 0.012, 0, 0))), segments=6, rings=3, vary=0.0)
    bind({"head": 1})
    for s, side in ((1, "L"), (-1, "R")):
        leaf_ear(b, deer_ear(s), coat, cream, length=0.42, width=0.22)
        bind({"ear_" + side: 1})
    # Antlers: grown like the body, a beam and two tines a side, three points each.
    horn, joins = [(0, -1.52, 2.89, 0.06)], []
    for s in (-1, 1):
        k = len(horn)
        horn += [(s * 0.1, -1.5, 3.01, 0.042), (s * 0.24, -1.4, 3.27, 0.036), (s * 0.33, -1.38, 3.53, 0.028), (s * 0.28, -1.52, 3.77, 0.014),
                 (s * 0.22, -1.66, 3.39, 0.014), (s * 0.52, -1.3, 3.71, 0.014)]
        joins += [(0, k), (k, k + 1), (k + 1, k + 2), (k + 2, k + 3), (k + 1, k + 4), (k + 2, k + 5)]
    b.paint(grow(b, horn, joins, 150), antler, 0.05)
    bind({"head": 1})

    obj = b.finish("deer")
    for name in names:
        obj.vertex_groups.new(name=name)       # in the same order as the weights were numbered above
    clips = (("graze", 120, True), ("idle", 180, True), ("alert", 90, True))
    bake_clips(make_rig(obj, deer_bones()), deer_bones(), clips, lambda clip, p: deer_solve(deer_clip(clip, p)))
    return obj


def deer_weights(co):
    """Which bones a point of the deer's skin follows, as {bone: share}: never more than two, and
    the shares add up to 1. The skin is thinned by a modifier, so it has no tidy loops to hang on
    the joints. Each joint gets a band across it instead, and the weight slides from one bone to
    the next over that band."""
    def ramp(lo, hi, value):
        t = min(1.0, max(0.0, (value - lo) / (hi - lo)))
        return t * t * (3 - 2 * t)

    side = "L" if co.x > 0 else "R"
    share = None
    if co.z < 1.5 and (co.z < 1.15 or abs(co.x) > 0.1) and (-1.0 < co.y < -0.38 or 0.4 < co.y < 1.1):
        # A leg. Its top melts into the body, and below that the weight passes from the upper bone to the lower at the knee or hock.
        leg, body, joint = ("front", "chest", 0.95) if co.y < 0 else ("hind", "hips", 0.72)
        if co.z >= 1.15:
            into = ramp(1.15, 1.5, co.z)
            share = {body: into, leg + "_upper_" + side: 1 - into}
        else:
            low = ramp(joint + 0.1, joint - 0.1, co.z)
            share = {leg + "_upper_" + side: 1 - low, leg + "_lower_" + side: low}
    elif co.y > 1.2 and co.z > 1.75:
        wag = ramp(1.2, 1.3, co.y)
        share = {"hips": 1 - wag, "tail": wag}
    elif co.y < -0.55 and co.z > 1.3:
        # The neck leaves the chest through a plane that leans back from the brisket to the withers.
        # In front of it the skin belongs to the neck, behind it to the chest, so the shoulders stay put.
        out = ramp(-0.12, 0.22, (co - Vector((0, -0.88, 1.85))).dot(Vector((0, -0.92, 0.39))))
        if out > 0:
            # Along the neck there is a band across each joint, square to the bend, half of it on either side.
            ends = {name: (Vector(head), Vector(tail)) for name, head, tail, parent in deer_bones()}
            chain, past = ("neck1", "neck2", "neck3", "head"), []
            for before, after, half in zip(chain, chain[1:], (0.13, 0.11, 0.09)):
                across = ((ends[before][1] - ends[before][0]).normalized() + (ends[after][1] - ends[after][0]).normalized()).normalized()
                past.append(ramp(-half, half, (co - ends[after][0]).dot(across)))
            share = {"chest": 1 - out, "neck1": out * (1 - past[0]), "neck2": out * past[0] * (1 - past[1]),
                     "neck3": out * past[1] * (1 - past[2]), "head": out * past[2]}
    if share is None:
        rear = ramp(-0.25, 0.45, co.y)
        share = {"chest": 1 - rear, "hips": rear}
    # Where two bands overlap a point could have three bones. Keep its strongest two.
    best = sorted(share.items(), key=lambda item: -item[1])[:2]
    total = sum(amount for name, amount in best)
    return {name: amount / total for name, amount in best if amount > 0}


def two_bone(start, goal, rest_upper, rest_lower, pole):
    """Bends a two-part limb so that it reaches from `start` to `goal`, its middle joint pushed
    towards `pole`. `rest_upper` and `rest_lower` are the two parts as they lie in the rest pose.
    Returns how far each part has turned from that pose."""
    from mathutils import Quaternion
    upper, lower = rest_upper.length, rest_lower.length

    def solve(reach):
        span = min(max(reach.length, abs(upper - lower) + 1e-4), upper + lower - 1e-4)   # never quite straight, never folded shut
        aim = reach.normalized()
        normal = aim.cross(pole).normalized()
        bend = math.acos(max(-1.0, min(1.0, (upper * upper + span * span - lower * lower) / (2 * upper * span))))
        first = Quaternion(normal, bend) @ aim
        second = (aim * span - first * upper).normalized()
        # A set of axes for each part: along it, across the plane it bends in, and square to both.
        return [Matrix((normal, along.cross(normal), along)).transposed() for along in (first, second)]
    was, now = solve(rest_upper + rest_lower), solve(goal - start)
    return now[0] @ was[0].inverted(), now[1] @ was[1].inverted()


def deer_solve(spec):
    """Turns a pose description into the turn of every bone (from its rest position, in the deer's
    own axes) and the shift of its hips. A description gives the turn of a bone relative to its
    parent, as (rx, ry, rz) for turn_about(), and `offset`, how far the hips have moved. The legs
    are not described: whatever the body does, they are bent to keep all four hooves where they
    stand in the rest pose."""
    bones = deer_bones()
    home = {name: Vector(head) for name, head, tail, parent in bones}
    tip = {name: Vector(tail) for name, head, tail, parent in bones}
    parent = {name: above for name, head, tail, above in bones}
    turn, at = {"hips": turn_about(*spec.get("hips", (0, 0, 0)))}, {"hips": home["hips"] + Vector(spec.get("offset", (0, 0, 0)))}
    for name in ("chest", "neck1", "neck2", "neck3", "head", "tail", "ear_L", "ear_R"):
        above = parent[name]
        at[name] = at[above] + turn[above] @ (home[name] - home[above])
        turn[name] = turn[above] @ turn_about(*spec.get(name, (0, 0, 0)))
    # Knees are pushed forwards and hocks backwards, as they already lean in the rest pose.
    for leg, body, pole in (("front", "chest", (0, -1, 0)), ("hind", "hips", (0, 1, 0))):
        for side in ("L", "R"):
            upper, lower = leg + "_upper_" + side, leg + "_lower_" + side
            start = at[body] + turn[body] @ (home[upper] - home[body])
            turn[upper], turn[lower] = two_bone(start, tip[lower], home[lower] - home[upper], tip[lower] - home[lower], Vector(pole))
    return at["hips"] - home["hips"], turn


def deer_clip(clip, p):
    """The deer's pose `p` of the way (0 to 1) through a clip, as a description for deer_solve().
    About X a positive turn tips the neck and head forwards and down, about Z it swings them to
    the deer's left. The hips never rise or sink by more than a hair: the forelegs are all but
    straight, so the smallest drop would make the knees jump forwards."""
    tau = math.tau

    def wave(cycles=1.0, shift=0.0):
        return math.sin(tau * (cycles * p + shift))

    def flick(when, width=0.03):
        """A quick bump from 0 up to 1 and back, centred `when` of the way through, that also works across the loop's seam."""
        away = ((p - when + 0.5) % 1.0 - 0.5) / width
        return max(0.0, 1 - away * away) ** 2

    def ears(left=(0, 0, 0), right=(0, 0, 0)):
        return {"ear_L": left, "ear_R": right}

    if clip == "graze":
        # The neck unrolls forwards and down until the nose is in the grass ahead of the hooves, and the
        # deer leans a little into it. Then: quick small nibbles, a slow sweep from side to side.
        nibble = (0.5 - 0.5 * math.cos(tau * 8 * p)) * (0.65 + 0.35 * wave(2, 0.1))
        # Leaning 0.18 forward puts each shoulder as far in front of its hoof as it stands behind it at rest, so the forelegs stay straight.
        return {"offset": (0.012 * wave(1, 0.25), -0.18, -0.003), "hips": (0, 0, 0.6 * wave()), "chest": (0, 0, 1.2 * wave()),
                "neck1": (84, 0, 9 * wave()), "neck2": (39 - 1.5 * nibble, 0, 3 * wave(1, 0.05)), "neck3": (23 - 2 * nibble, 0, 0),
                "head": (-76 - 5 * nibble, 0, 4 * wave(1, 0.1)), "tail": (10 * flick(0.3, 0.05), 0, 28 * (flick(0.28) - flick(0.33))),
                **ears((6 * flick(0.62), -14 * flick(0.62), 0), (0, 12 * flick(0.15), 0))}

    if clip == "alert":
        # Head high, ears pricked and turned to the front, staring straight ahead. Almost a statue: one ear twitches.
        twitch = flick(0.55, 0.035)
        return {"offset": (0, 0, -0.004), "neck1": (-10, 0, 0), "neck2": (-6, 0, 0), "neck3": (-4 + 0.4 * wave(), 0, 0),
                "head": (16 + 0.5 * wave(1, 0.2), 0, 0), "tail": (22, 0, 0),
                **ears((8, -24, 0), (8, 24 - 9 * twitch, 8 * twitch))}

    # idle: head up, an unhurried look to one side then the other, an ear flicking now and then, one flick of the tail.
    look = 24 * wave() + 7 * wave(2, 0.13)
    return {"offset": (0.015 * wave(1, 0.1), 0, -0.004), "hips": (0, 0, 0.5 * wave(1, 0.1)),
            "neck1": (5 + 2 * wave(2, 0.2), 0, 0.15 * look), "neck2": (1, 0, 0.25 * look), "neck3": (0, 0, 0.25 * look),
            "head": (2 * wave(1, 0.3), 0, 0.35 * look), "tail": (14 * flick(0.6, 0.06), 0, 30 * (flick(0.58) - flick(0.63))),
            **ears((0, -20 * flick(0.2), 14 * flick(0.2)), (0, 20 * (flick(0.45) + flick(0.82)), -14 * (flick(0.45) + flick(0.82))))}


def build_rabbit():
    """A rabbit sitting up, alert. It hops as one piece. Faces -Y, origin on the ground under its middle."""
    fur, deep, white, pink, dark = srgb("#CDB79A"), srgb("#B59F82"), srgb("#FFFAF0"), srgb("#F2A7A0"), srgb("#2E2018")
    nodes = [(0, 0.2, 0.28, 0.28), (0, 0.0, 0.38, 0.25), (0, -0.2, 0.36, 0.19), (0, -0.27, 0.5, 0.14),
             (0, -0.33, 0.62, 0.16), (0, -0.47, 0.57, 0.09), (0, -0.54, 0.56, 0.04)]
    links = [(0, 1), (1, 2), (2, 3), (3, 4), (4, 5), (5, 6)]
    for s in (-1, 1):
        k = len(nodes)   # ear, cheek, foreleg and paw, haunch and long hind foot
        nodes += [(s * 0.07, -0.28, 0.8, 0.045), (s * 0.085, -0.24, 0.97, 0.06), (s * 0.095, -0.2, 1.09, 0.045), (s * 0.097, -0.19, 1.14, 0.02),
                  (s * 0.09, -0.4, 0.58, 0.1),
                  (s * 0.1, -0.3, 0.2, 0.065), (s * 0.1, -0.37, 0.06, 0.06),
                  (s * 0.21, 0.1, 0.2, 0.17), (s * 0.23, -0.1, 0.07, 0.065), (s * 0.23, -0.3, 0.055, 0.055)]
        links += [(4, k), (k, k + 1), (k + 1, k + 2), (k + 2, k + 3), (4, k + 4), (2, k + 5), (k + 5, k + 6), (0, k + 7), (k + 7, k + 8), (k + 8, k + 9)]
    b = Builder()
    skin = grow(b, nodes, links, 400, squash=0.95)

    def rule(c, n):
        if c.z > 0.84:
            return pink if n.y < -0.5 else fur                # ears, pink inside
        if c.y < -0.4 and c.z < 0.6 and c.z > 0.45:
            return white                                      # muzzle
        if n.y < -0.35 and c.z < 0.5 and c.y < -0.12 and abs(c.x) < 0.17:
            return white                                      # chest
        if n.z < -0.5 and c.z > 0.1:
            return white                                      # belly
        return deep if c.z < 0.12 else fur
    tint(b, skin, rule)
    for s in (-1, 1):
        ball(b, dark, 0.034, move(s * 0.105, -0.38, 0.665), segments=6, rings=3, vary=0.0)
    nose = touch(b, (0, -1, 0.565), (0, 1, 0)) or Vector((0, -0.56, 0.565))
    rump = touch(b, (0, 1, 0.24), (0, -1, 0)) or Vector((0, 0.4, 0.24))
    ball(b, pink, 0.03, Matrix.Translation(nose + Vector((0, 0.008, 0))), scale=(1.2, 1.0, 0.85), segments=4, rings=3, vary=0.0)
    # The scut: a ragged white tuft half sunk in the rump.
    ball(b, white, 0.11, Matrix.Translation(rump + Vector((0, 0.04, 0))), segments=6, rings=3, jitter=0.02, vary=0.03)
    return b.finish("rabbit")


def build_fox():
    """A fox curled up asleep with its brush wrapped round to its nose. Origin on the ground under
    the middle of the curl. It fits inside a circle 0.85 in radius and stands about 0.8 high at the ears."""
    b = Builder()
    coat, deep, pale, dark = srgb("#EC6B2D"), srgb("#C9501F"), srgb("#FFF3DE"), srgb("#3A2A1C")

    def on_arc(cx, cy, radius, degrees, z):
        a = math.radians(degrees)
        return (cx + math.cos(a) * radius, cy + math.sin(a) * radius, z)

    # The body: one fat curve from the shoulders, round the back, to the haunches.
    body_r = [0.2, 0.27, 0.31, 0.33, 0.34, 0.35, 0.33, 0.25]
    body = [on_arc(0, 0.08, 0.4, -25 + i * 28, r * 0.72) for i, r in enumerate(body_r)]
    sweep(b, body, body_r, [coat, coat, deep, coat, coat, deep, coat], sides=7)
    # The brush: out from the haunches, round the front, thickest in the middle, white at the tip.
    tail_r = [0.15, 0.2, 0.235, 0.24, 0.2, 0.13, 0.0]
    tail = [on_arc(0, 0.05, 0.6 + 0.02 * i, 168 + i * 15.5, max(r, 0.08) * 0.74) for i, r in enumerate(tail_r)]
    sweep(b, tail, tail_r, [coat, coat, deep, coat, pale, pale], sides=7, squash=0.88)
    # The near haunch fills the middle of the curl.
    b.blob(deep, 0.3, scale=(1.0, 1.0, 0.62), matrix=move(-0.05, 0.0, 0.1), vary=0.04)
    # A cream chest showing between the forelegs, and three dark socks.
    b.blob(pale, 0.17, scale=(1.0, 0.9, 1.0), matrix=move(0.2, -0.2, 0.16), vary=0.03)
    for x, y, turn in ((0.06, -0.37, 65), (0.12, -0.47, 80), (-0.47, -0.02, 20)):
        b.blob(dark, 0.075, scale=(1.9, 1.0, 0.75), matrix=move(x, y, 0.05) @ rot("Z", turn), vary=0.04)

    # The head, chin down on the forepaws. In `head`'s own space the snout points along -Y.
    head = move(0.31, -0.35, 0.32) @ rot("Z", -72) @ rot("Y", 7) @ Matrix.Diagonal((1.14, 1.14, 1.14, 1.0))
    flat = Matrix.Diagonal((1.12, 0.8, 1.0, 1.0))       # squashes a cone lying along the snout so the face is wider than it is deep
    forward = rot("X", 90)                              # lays a cone down so that its top points along the snout
    b.blob(coat, 0.2, scale=(1.12, 1.05, 0.86), matrix=head, vary=0.04)
    b.cone(coat, 0.175, 0.085, 0.27, segments=6, matrix=head @ move(y=-0.2, z=-0.035) @ forward @ flat, vary=0.04)
    b.cone(pale, 0.088, 0.04, 0.17, segments=6, matrix=head @ move(y=-0.41, z=-0.05) @ forward @ flat, vary=0.02)
    b.blob(dark, 0.042, matrix=head @ move(y=-0.5, z=-0.04), vary=0.0)
    for side in (-1, 1):
        # Cream cheek ruffs sweeping back from the muzzle.
        b.cone(pale, 0.1, 0.0, 0.24, segments=4, matrix=head @ move(side * 0.17, -0.1, -0.08) @ rot("Z", side * 25) @ rot("Y", side * 100) @ Matrix.Diagonal((0.55, 1.0, 1.0, 1.0)), vary=0.03)
        # A closed eye: one short dark line, lower at its outer end, which is what makes it look content.
        b.box(dark, (0.105, 0.026, 0.024), matrix=head @ move(side * 0.088, -0.2, 0.05) @ rot("Y", side * 28), vary=0.0)
        pointed_ear(b, head @ move(side * 0.115, 0.04, 0.29) @ rot("Y", side * 14) @ rot("X", -8), coat, pale, dark)
    bmesh.ops.recalc_face_normals(b.bm, faces=b.bm.faces[:])
    return b.finish("fox")


def build_duck():
    """A mallard drake, afloat. Origin at the waterline under its middle, body a little way under. Faces -Y."""
    green, white, chest, grey, dark, bill, wing, blue = (srgb("#1F7A5A"), srgb("#FFFFFF"), srgb("#8A5636"), srgb("#D9D4C7"),
                                                         srgb("#3A3330"), srgb("#F2B93B"), srgb("#A89B88"), srgb("#3B6FB5"))
    nodes = [(0, 0.05, 0.1, 0.26), (0, 0.42, 0.16, 0.17), (0, 0.64, 0.3, 0.055), (0, -0.3, 0.13, 0.22),
             (0, -0.42, 0.36, 0.1), (0, -0.43, 0.52, 0.09), (0, -0.46, 0.64, 0.13), (0, -0.47, 0.76, 0.05), (0, -0.59, 0.63, 0.06)]
    links = [(0, 1), (1, 2), (0, 3), (3, 4), (4, 5), (5, 6), (6, 7), (6, 8)]
    b = Builder()
    grow(b, nodes, links, 150, squash=0.92)
    # Slice the neck at the top and bottom of its white ring, so the ring comes out as a clean band
    # and not as whichever big triangles happen to sit there. Nothing else of the duck is that high.
    for z in (0.45, 0.53):
        bmesh.ops.bisect_plane(b.bm, geom=list(b.bm.verts) + list(b.bm.edges) + list(b.bm.faces), plane_co=(0, 0, z), plane_no=(0, 0, 1))
    skin = list(b.bm.faces)

    def rule(c, n):
        if c.z > 0.53 and c.y < -0.25:
            return green
        if c.z > 0.45 and c.y < -0.25:
            return white                                      # the ring round its neck
        if c.y > 0.5:
            return white if c.z > 0.3 else dark               # tail
        if c.y > 0.36:
            return dark
        if c.y < -0.22:
            return chest
        return grey
    tint(b, skin, rule)
    face = touch(b, (0, -1, 0.625), (0, 1, 0)) or Vector((0, -0.6, 0.625))
    cheeks = [touch(b, (s, -0.5, 0.67), (-s, 0, 0)) or Vector((s * 0.07, -0.5, 0.67)) for s in (-1, 1)]
    # The bill: a flat wedge, a little upturned, its root sunk in the face.
    b.box(bill, (0.11, 0.14, 0.045), matrix=Matrix.Translation(face + Vector((0, -0.045, 0))) @ rot("X", 6), top=(0.75, 1.0), vary=0.03)
    for s, cheek in zip((-1, 1), cheeks):
        ball(b, dark, 0.026, Matrix.Translation(cheek - Vector((s * 0.008, 0, 0))), segments=4, rings=3, vary=0.0)
        # Folded wings: a long leaf lying half sunk in each flank, with the blue patch drakes have.
        ball(b, wing, 1.0, move(s * 0.2, 0.12, 0.2) @ rot("X", -8), scale=(0.07, 0.3, 0.13), segments=6, rings=3)
        b.poly(blue, [(s * 0.275, 0.12, 0.17), (s * 0.275, 0.26, 0.17), (s * 0.265, 0.26, 0.23), (s * 0.265, 0.12, 0.23)][::s], vary=0.0)
    return b.finish("duck")


# --- the second batch: more things to find along the way ----------------------------

def rod(b, colour, a, c, radius, sides=3, vary=0.04, mat="plain", caps=False):
    """A thin stick from a to c. Three sides and no ends by default, which is all a strut, a rope or a twig needs."""
    a, c = Vector(a), Vector(c)
    turn = (c - a).to_track_quat("Z", "Y").to_matrix().to_4x4()
    return b.cone(colour, radius, radius, (c - a).length, segments=sides, matrix=Matrix.Translation((a + c) / 2) @ turn, vary=vary, mat=mat, caps=caps)


def tube(b, points, radii, colours, sides=6, wide=1.0, belly=None, vary=0.05, caps=(False, True)):
    """A bendy tube like sweep(), but with its rings square to the path, so it can climb straight up:
    for necks and arches. The path has to stay in the plane x = 0. `belly` is a second colour for
    the faces underneath, 'underneath' being the left of the direction of travel seen from +X
    (so run a body from tail to head). A radius of nothing ends the tube in a point."""
    points = [Vector(p) for p in points]
    rings = []
    for i, (p, r) in enumerate(zip(points, radii)):
        along = (points[min(i + 1, len(points) - 1)] - points[max(i - 1, 0)]).normalized()
        out = X_AXIS.cross(along).normalized()
        if r < 0.015:
            rings.append([b.bm.verts.new(p)])
            continue
        angles = [(k + 0.5) / sides * math.tau for k in range(sides)]
        rings.append([b.bm.verts.new(p + X_AXIS * math.cos(t) * r * wide + out * math.sin(t) * r) for t in angles])
    for i, (r0, r1) in enumerate(zip(rings, rings[1:])):
        for k in range(sides):
            corners = [r0[k % len(r0)], r1[k % len(r1)], r1[(k + 1) % len(r1)], r0[(k + 1) % len(r0)]]
            corners = [v for n, v in enumerate(corners) if v not in corners[:n]]
            if len(corners) < 3:
                continue
            under = belly is not None and math.sin((k + 1) / sides * math.tau) > 0.5
            b.paint([b.bm.faces.new(corners)], belly if under else colours[i], vary)
    if caps[0] and len(rings[0]) > 2:
        b.paint([b.bm.faces.new(rings[0])], colours[0], vary)
    if caps[1] and len(rings[-1]) > 2:
        b.paint([b.bm.faces.new(list(reversed(rings[-1])))], colours[-1], vary)


def plate(b, colour, points, thick, vary=0.04, mat="plain", tile=None):
    """A flat shape with some thickness: the outline (anticlockwise seen from its front) is given
    `thick`, half of it either side. Returns the front face, the back face and the list of edge faces,
    the last of which closes the outline."""
    points = [Vector(p) for p in points]
    normal = (points[1] - points[0]).cross(points[2] - points[0]).normalized() * (thick / 2)
    near = [b.bm.verts.new(p + normal) for p in points]
    far = [b.bm.verts.new(p - normal) for p in points]
    front, back = b.bm.faces.new(near), b.bm.faces.new(list(reversed(far)))
    count = len(points)
    edges = [b.bm.faces.new([near[i], far[i], far[(i + 1) % count], near[(i + 1) % count]]) for i in range(count)]
    faces = [front, back] + edges
    b.paint(faces, colour, vary, mat)
    if mat != "plain":
        b.map_auto(faces, mat, tile)
    return front, back, edges


def loft(b, sections, colours, caps=True, vary=0.04):
    """Joins a row of outlines (each the same number of points) into one closed skin: a hull, a
    car body. `colours` is one colour, or a list with one per stretch between two outlines."""
    rings = [[b.bm.verts.new(Vector(p)) for p in section] for section in sections]
    count, made = len(rings[0]), []
    for i, (r0, r1) in enumerate(zip(rings, rings[1:])):
        faces = [b.bm.faces.new([r0[k], r0[(k + 1) % count], r1[(k + 1) % count], r1[k]]) for k in range(count)]
        b.paint(faces, colours[i] if isinstance(colours, list) else colours, vary)
        made += faces
    if caps:
        for ring_, colour in ((rings[0], colours[0] if isinstance(colours, list) else colours), (rings[-1], colours[-1] if isinstance(colours, list) else colours)):
            face = b.bm.faces.new(ring_)
            b.paint([face], colour, vary)
            made.append(face)
    # The outlines can be listed either way round, so let Blender turn the faces outwards.
    bmesh.ops.recalc_face_normals(b.bm, faces=made)
    return made


def spot(b, colour, centre, direction, radius, sides=6, vary=0.0):
    """A flat dot facing `direction`: a pupil, a lens, a sticker."""
    d = Vector(direction).normalized()
    t1 = d.orthogonal().normalized()
    t2 = d.cross(t1)
    points = [Vector(centre) + (t1 * math.cos(k / sides * math.tau) + t2 * math.sin(k / sides * math.tau)) * radius for k in range(sides)]
    return b.poly(colour, points, vary=vary)


def build_sheep():
    """A round woolly sheep, 1.7 long, 1.0 wide and 1.25 high. Faces -Y, origin on the ground under its middle."""
    b = Builder()
    wool, shadow, face, pale = srgb("#FFF6E2"), srgb("#EADCC2"), srgb("#3B332E"), srgb("#FFFFFF")
    b.blob(wool, 1.0, scale=(0.5, 0.6, 0.46), matrix=move(y=0.1, z=0.74), jitter=0.035, subdiv=2, vary=0.06)
    b.blob(wool, 0.2, scale=(1.0, 1.0, 0.8), matrix=move(y=-0.5, z=1.09), jitter=0.02, vary=0.05)     # top-knot
    b.blob(wool, 0.22, matrix=move(y=-0.42, z=0.62), jitter=0.02, vary=0.05)                           # chest ruff
    b.blob(shadow, 0.15, matrix=move(y=0.7, z=0.82), jitter=0.02, vary=0.05)                           # tail
    # A dark wedge of a face, nose a little down, with ears sticking out sideways.
    b.cone(face, 0.2, 0.125, 0.42, segments=6, matrix=move(y=-0.6, z=0.9) @ rot("X", 102) @ Matrix.Diagonal((0.85, 1.0, 1.0, 1.0)), vary=0.05)
    for s in (-1, 1):
        b.cone(face, 0.075, 0.0, 0.22, segments=4, matrix=move(s * 0.2, -0.48, 0.98) @ rot("Y", s * 105) @ Matrix.Diagonal((1.0, 0.5, 1.0, 1.0)), vary=0.03)
        spot(b, pale, (s * 0.158, -0.66, 0.97), (s * 1.0, -0.25, 0.25), 0.035, sides=5)
        spot(b, face, (s * 0.166, -0.667, 0.972), (s * 1.0, -0.25, 0.25), 0.016, sides=4)
        for y in (-0.3, 0.42):
            b.box(face, (0.13, 0.13, 0.5), matrix=move(s * 0.25, y, 0.25), top=(1.25, 1.25), vary=0.05)
    return b.finish("sheep")


def build_ufo():
    """A flying saucer, 5 across and 1.8 high. Origin at the middle of its underside."""
    b = Builder()
    metal, under, rim, glass = srgb("#AEB6C2"), srgb("#7C8594"), srgb("#D5DAE2"), srgb("#4FC3C8")
    light, dark, band, red = srgb("#FFD84D"), srgb("#4A5262"), srgb("#E8703A"), srgb("#E8443A")
    n = 10
    b.cone(dark, 0.5, 0.55, 0.07, segments=8, matrix=move(z=0.035), vary=0.03)                 # the hatch
    b.cone(under, 1.1, 2.42, 0.4, segments=n, matrix=move(z=0.27), vary=0.05)                  # belly
    # The rim: a flat band with its top and bottom edges knocked off.
    b.cone(rim, 2.42, 2.5, 0.05, segments=n, matrix=move(z=0.495), vary=0.03, caps=False)
    b.cone(rim, 2.5, 2.5, 0.08, segments=n, matrix=move(z=0.56), vary=0.03, caps=False)
    b.cone(rim, 2.5, 2.42, 0.05, segments=n, matrix=move(z=0.625), vary=0.03, caps=False)
    b.cone(metal, 2.42, 1.3, 0.45, segments=n, matrix=move(z=0.875), vary=0.05, caps=False)    # top
    b.cone(band, 2.03, 1.75, 0.1125, segments=n, matrix=move(z=0.889), vary=0.03, caps=False)  # a painted ring lying on it
    b.cone(rim, 1.3, 1.3, 0.1, segments=n, matrix=move(z=1.15), vary=0.03)
    b.cone(glass, 1.12, 0.8, 0.26, segments=8, matrix=move(z=1.33), vary=0.06, caps=False)     # dome
    b.cone(glass, 0.8, 0.0, 0.16, segments=8, matrix=move(z=1.54), vary=0.06)
    rod(b, dark, (0, 0, 1.6), (0, 0, 1.74), 0.02)
    b.blob(red, 0.05, matrix=move(z=1.75), vary=0.0)
    for i in range(8):
        # Landing lights: stubby lamps under the rim.
        b.cone(light, 0.09, 0.14, 0.12, segments=4, matrix=rot("Z", i * 45 + 22.5) @ move(x=2.0, z=0.29), vary=0.03)
    return b.finish("ufo")


def build_gondola():
    """A cable car cabin on its hanger. Origin where the carriage grips the cable, which runs along Y;
    the cabin is 1.8 wide, 2.2 long and 2.0 high and its floor is 3.6 below the cable."""
    b = Builder()
    red, cream, glass, steel, dark = srgb("#D8352B"), srgb("#FFF4DC"), srgb("#22303A"), srgb("#8A929E"), srgb("#3B3F46")
    w, l, floor = 1.8, 2.2, -3.6
    b.box(dark, (w - 0.3, l - 0.3, 0.1), matrix=move(z=floor + 0.05), vary=0.03)
    b.box(red, (w, l, 0.88), matrix=move(z=floor + 0.54), bevel=0.06)
    b.box(cream, (w + 0.05, l + 0.05, 0.12), matrix=move(z=-2.62), vary=0.02)                  # waist stripe
    b.box(glass, (w - 0.1, l - 0.1, 0.64), matrix=move(z=-2.25), vary=0.03)                    # windows, set in behind the pillars
    b.box(red, (w, l, 0.16), matrix=move(z=-1.86))
    b.box(cream, (w + 0.14, l + 0.14, 0.2), matrix=move(z=-1.7), top=(0.82, 0.86), vary=0.03)  # roof
    for sx in (-1, 1):
        for sy in (-1, 1):
            b.box(red, (0.14, 0.14, 0.64), matrix=move(sx * (w / 2 - 0.07), sy * (l / 2 - 0.07), -2.25))
            b.box(red, (0.1, 0.1, 0.64), matrix=move(sx * (w / 2 - 0.05), sy * 0.4, -2.25))
        # The doors: two leaves meeting in the middle of each long side.
        x = sx * (w / 2 + 0.008)
        for y, wide in ((-0.4, 0.03), (0.0, 0.02), (0.4, 0.03)):
            b.poly(dark, [(x, y - wide, floor + 0.16), (x, y + wide, floor + 0.16), (x, y + wide, -2.69), (x, y - wide, -2.69)][::sx], vary=0.0)
    for sy in (-1, 1):
        b.box(red, (0.1, 0.1, 0.64), matrix=move(0, sy * (l / 2 - 0.05), -2.25))
    # The hanger: a bracket on the roof, an arm, and a carriage with two wheels that ride the cable.
    b.box(steel, (0.5, 0.3, 0.12), matrix=move(z=-1.56), vary=0.03)
    b.box(steel, (0.12, 0.16, 1.44), matrix=move(z=-0.82), vary=0.03)
    b.box(steel, (0.16, 1.1, 0.16), matrix=move(z=-0.1), vary=0.03)
    b.box(dark, (0.05, 1.0, 0.3), matrix=move(x=0.1, z=0.04), vary=0.03)
    for y in (-0.38, 0.38):
        b.cone(dark, 0.15, 0.15, 0.1, segments=8, matrix=move(y=y, z=0.15) @ rot("Y", 90), vary=0.04)
    return b.finish("gondola")


def build_pylon():
    """A cable car tower, 9 high, on four braced legs. The cable runs along Y over a wheel at each
    end of the crossarm: the tops of the wheels are at (-1.2, 0, 9.0) and (1.2, 0, 9.0)."""
    b = Builder()
    steel, dark, concrete, yellow = srgb("#8E98A6"), srgb("#5F6875"), srgb("#B9B6AE"), srgb("#F2B93B")
    foot, top, height = 1.35, 0.32, 8.45
    signs = [(-1, -1), (1, -1), (1, 1), (-1, 1)]

    def corner(k, z):
        r = foot + (top - foot) * z / height
        return Vector((signs[k][0] * r, signs[k][1] * r, z))
    for k in range(4):
        b.box(concrete, (0.62, 0.62, 0.9), matrix=move(corner(k, 0).x, corner(k, 0).y, -0.15), top=(0.72, 0.72), vary=0.05)
        beam(b, steel, corner(k, 0.2), corner(k, height), 0.16)
        j = (k + 1) % 4
        for z in (3.0, 6.0):
            rod(b, steel, corner(k, z), corner(j, z), 0.05)
        # One diagonal a face in each tier, leaning the other way in the next, so they zigzag up the tower.
        for tier, (z0, z1) in enumerate(((0.3, 3.0), (3.0, 6.0), (6.0, 8.35))):
            a, c = (k, j) if tier % 2 == 0 else (j, k)
            rod(b, dark, corner(a, z0), corner(c, z1), 0.04)
    b.box(steel, (0.8, 0.8, 0.46), matrix=move(z=height + 0.1), vary=0.04)
    b.box(dark, (2.7, 0.2, 0.18), matrix=move(z=8.63), vary=0.04)
    for sx in (-1, 1):
        b.cone(yellow, 0.14, 0.14, 0.12, segments=6, matrix=move(sx * 1.2, 0, 8.86) @ rot("Y", 90), vary=0.04)
    # A ladder up the back.
    def rung(sx, z):
        return Vector((sx * 0.17, foot + (top - foot) * z / height + 0.06, z))
    for sx in (-1, 1):
        rod(b, yellow, rung(sx, 0.4), rung(sx, 8.3), 0.03)
    for i in range(3):
        rod(b, yellow, rung(-1, 1.6 + i * 2.6), rung(1, 1.6 + i * 2.6), 0.025)
    return b.finish("pylon")


def build_sailboat():
    """A little sailing boat, 3.2 long, bow towards -Y. Origin at the waterline amidships; the hull goes 0.25 under."""
    b = Builder(textured=True)
    white, teal, sail, jib, wood, red = srgb("#FFFDF5"), srgb("#2FA3A0"), srgb("#FFF1D6"), srgb("#E8703A"), srgb("#8A6238"), srgb("#E8443A")
    outline = [(-0.42, 1.6), (-0.6, 0.3), (-0.46, -0.8), (0, -1.6), (0.46, -0.8), (0.6, 0.3), (0.42, 1.6)]   # anticlockwise from above

    def ring_at(z, kx, ky):
        return [(x * kx, y * ky, z) for x, y in outline]
    keel, chine, rail, deck = ring_at(-0.25, 0.45, 0.86), ring_at(0.2, 0.95, 0.98), ring_at(0.38, 1.0, 1.0), ring_at(0.3, 0.9, 0.95)
    loft(b, [keel, chine, rail], [white, teal], caps=False)
    b.poly(white, list(reversed(keel)))
    for k in range(len(outline)):
        j = (k + 1) % len(outline)
        b.poly(white, [rail[k], rail[j], deck[j], deck[k]], vary=0.02)       # inside of the bulwark
    b.poly(srgb("#D9A868"), deck, mat="planks", tile=0.9, grain="v")
    b.box(white, (0.6, 0.86, 0.26), matrix=move(y=0.15, z=0.42), top=(0.85, 0.9), bevel=0.04, vary=0.03)   # cabin
    for s in (-1, 1):
        spot(b, srgb("#22303A"), (s * 0.292, 0.15, 0.45), (s, 0, 0.25), 0.07, sides=6)
    b.box(wood, (0.66, 0.12, 0.1), matrix=move(y=1.2, z=0.35), mat="timber", tile=0.6)                       # the helmsman's thwart
    mast = -0.45
    b.cone(wood, 0.05, 0.03, 4.2, segments=5, matrix=move(y=mast, z=2.4), mat="timber", tile=1.2, vary=0.04)
    # Both sails are swung out to one side, as they would be with the wind on the beam.
    swing = move(y=mast) @ rot("Z", 9) @ move(y=-mast)
    rod(b, wood, swing @ Vector((0, mast + 0.04, 0.95)), swing @ Vector((0, 1.15, 0.9)), 0.035, sides=4, mat="timber", caps=True)
    plate(b, sail, [swing @ Vector(p) for p in ((0, mast + 0.06, 1.02), (0, 1.1, 0.98), (0, mast + 0.05, 4.25))], 0.04)
    plate(b, jib, [(0.02, -1.5, 0.55), (0.1, -0.52, 0.75), (0.02, -0.72, 3.4)], 0.04)
    rod(b, wood, (0, -1.58, 0.42), (0, mast, 4.4), 0.012)                                                   # forestay
    b.poly(red, [(0, mast, 4.48), (0, mast, 4.22), (0, mast + 0.5, 4.35)], both=True)
    rod(b, wood, (0, 1.55, 0.52), (0, 1.02, 0.64), 0.03, sides=4, mat="timber", caps=True)                  # tiller
    b.box(wood, (0.05, 0.3, 0.6), matrix=move(y=1.68, z=0.05), mat="timber", tile=0.6)                      # rudder
    return b.finish("sailboat")


def build_nessie():
    """A friendly lake monster lying along Y, head towards -Y and 3.2 above the water, two humps and
    the tip of a tail behind. Origin on the waterline; every piece carries on 0.5 below it."""
    b = Builder()
    skin, deep, belly, white, dark, fin = srgb("#2FA58C"), srgb("#23876F"), srgb("#D8F0C8"), srgb("#FFFFFF"), srgb("#1F2A2E"), srgb("#F28C6A")
    two = [skin, deep]
    tube(b, [(0, 2.62, -0.5), (0, 2.8, 0.1), (0, 3.0, 0.5), (0, 3.16, 0.74)], [0.22, 0.19, 0.13, 0.0], [deep, skin, deep], caps=(False, False))
    tube(b, [(0, 2.2, -0.5), (0, 1.95, 0.15), (0, 1.6, 0.36), (0, 1.25, 0.15), (0, 1.0, -0.5)], [0.28, 0.33, 0.34, 0.33, 0.28], [skin, deep, skin, deep], belly=belly, caps=(False, False))
    tube(b, [(0, 0.8, -0.5), (0, 0.5, 0.25), (0, 0, 0.56), (0, -0.5, 0.25), (0, -0.8, -0.5)], [0.36, 0.42, 0.44, 0.42, 0.36], [deep, skin, deep, skin], belly=belly, caps=(False, False))
    neck = [(0, -1.2, -0.5), (0, -1.08, 0.45), (0, -1.02, 1.35), (0, -1.2, 2.15), (0, -1.58, 2.7), (0, -1.98, 2.9)]
    tube(b, neck, [0.42, 0.4, 0.35, 0.3, 0.27, 0.26], [skin, deep, skin, deep, skin], belly=belly, caps=(False, True))
    # Head: a round skull, a blunt snout, two stubby horns and very large eyes.
    b.blob(skin, 0.34, scale=(0.95, 1.2, 0.9), matrix=move(y=-2.2, z=2.88), vary=0.05)
    b.cone(skin, 0.27, 0.2, 0.4, segments=6, matrix=move(y=-2.58, z=2.8) @ rot("X", 95) @ Matrix.Diagonal((1.0, 0.8, 1.0, 1.0)), vary=0.05)
    rod(b, dark, (-0.13, -2.8, 2.77), (0, -2.8, 2.7), 0.014)
    rod(b, dark, (0, -2.8, 2.7), (0.13, -2.8, 2.77), 0.014)                                # the smile
    for s in (-1, 1):
        look = Vector((s * 0.75, -0.6, 0.2)).normalized()
        eye = Vector((s * 0.25, -2.38, 3.02))
        b.blob(white, 0.13, matrix=Matrix.Translation(eye), vary=0.0)
        b.blob(dark, 0.07, matrix=Matrix.Translation(eye + look * 0.08), vary=0.0)
        b.cone(belly, 0.06, 0.0, 0.16, segments=4, matrix=move(s * 0.14, -2.08, 3.2) @ rot("Y", s * 15), vary=0.03)
        rod(b, dark, (s * 0.235, -2.45, 2.74), (s * 0.19, -2.76, 2.72), 0.012)             # the corners of its mouth, seen from the side
    # Little fins down the back of the neck and over the humps.
    thin = Matrix.Diagonal((0.35, 1.0, 1.0, 1.0)) @ rot("Z", 45)
    for y, z, lean in ((-0.68, 0.6, -80), (-0.66, 1.35, -85), (-0.9, 2.2, -65), (-0.28, 0.93, 0), (0.0, 1.0, 0), (0.28, 0.93, 0), (1.45, 0.7, 0), (1.75, 0.7, 0)):
        b.cone(fin, 0.14, 0.0, 0.22, segments=4, matrix=move(0, y, z) @ rot("X", lean) @ thin, vary=0.04)
    return b.finish("nessie")


def build_kite():
    """A diamond kite, 1.5 wide and 1.9 high, standing in the XZ plane and facing -Y, with a tail
    of four bows hanging 2.5 below it. Origin at the middle of the diamond."""
    b = Builder()
    red, yellow, teal, cream, wood = srgb("#E8443A"), srgb("#F2B93B"), srgb("#2FA3A0"), srgb("#FFF6E2"), srgb("#8A6238")
    top, bottom, left, right, mid = (0, 0, 0.95), (0, 0, -0.95), (-0.75, 0, 0.3), (0.75, 0, 0.3), (0, 0, 0.3)
    plate(b, red, [mid, top, left], 0.03)
    plate(b, yellow, [mid, right, top], 0.03)
    plate(b, teal, [mid, left, bottom], 0.03)
    plate(b, cream, [mid, bottom, right], 0.03)
    # The spars are a touch fatter than the cloth, so they show on both faces.
    rod(b, wood, top, bottom, 0.026, sides=4)
    rod(b, wood, left, right, 0.026, sides=4)
    string = [Vector(bottom), Vector((0.12, 0, -1.6)), Vector((-0.1, 0, -2.2)), Vector((0.1, 0, -2.85)), Vector((0, 0, -3.45))]
    for i, (a, c) in enumerate(zip(string, string[1:])):
        rod(b, cream, a, c, 0.012, vary=0.0)
        for s in (-1, 1):
            wing = [c, c + Vector((s * 0.17, 0, 0.09)), c + Vector((s * 0.17, 0, -0.09))]
            plate(b, (red, yellow, teal, cream)[i], wing if s < 0 else wing[::-1], 0.025)
    return b.finish("kite")


def build_snowman():
    """A snowman 2.3 high, carrot nose towards -Y. Origin on the ground under it."""
    b = Builder()
    snow, coal, carrot, red, stick, hat = srgb("#F4F8FF"), srgb("#2B2E33"), srgb("#F08A2E"), srgb("#D8352B"), srgb("#6B4A2F"), srgb("#2F3540")
    ball(b, snow, 0.58, move(z=0.5), segments=7, rings=4, jitter=0.02, vary=0.05)
    ball(b, snow, 0.43, move(z=1.25), segments=7, rings=4, jitter=0.015, vary=0.05)
    ball(b, snow, 0.31, move(z=1.8), segments=7, rings=4, jitter=0.01, vary=0.05)
    forward = rot("X", 90)
    b.cone(carrot, 0.06, 0.0, 0.34, segments=5, matrix=move(y=-0.44, z=1.8) @ forward, vary=0.05)
    for s in (-1, 1):
        b.cone(coal, 0.045, 0.03, 0.07, segments=4, matrix=move(s * 0.11, -0.27, 1.9) @ forward, vary=0.0)
    for i in range(5):
        x = (i - 2) * 0.065
        z = 1.67 + 0.045 * (i - 2) ** 2 / 4
        y = -math.sqrt(max(0.0, 0.31 ** 2 - x ** 2 - (z - 1.8) ** 2)) + 0.02
        b.cone(coal, 0.028, 0.0, 0.06, segments=3, matrix=move(x, y, z) @ forward, vary=0.0)
    for z in (1.08, 1.25, 1.42):
        y = -math.sqrt(0.43 ** 2 - (z - 1.25) ** 2) + 0.03
        b.cone(coal, 0.045, 0.0, 0.07, segments=3, matrix=move(0, y, z) @ forward, vary=0.0)
    for s in (-1, 1):
        hand = Vector((s * 0.95, -0.08, 1.72))
        rod(b, stick, (s * 0.36, 0, 1.38), hand, 0.025)
        rod(b, stick, (s * 0.78, -0.05, 1.62), (s * 0.86, -0.1, 1.84), 0.018)
    # Scarf: a band round the neck and an end hanging down the front.
    b.cone(red, 0.3, 0.33, 0.15, segments=8, matrix=move(z=1.56), vary=0.05, caps=False)
    end = move(0.17, -0.3, 1.36) @ rot("Y", -12) @ rot("X", 8)
    b.box(red, (0.13, 0.04, 0.4), matrix=end, vary=0.04)
    b.box(srgb("#FFF4DC"), (0.135, 0.045, 0.06), matrix=end @ move(z=-0.12), vary=0.0)
    # A top hat, worn at an angle.
    tilt = move(z=1.8) @ rot("Y", 9) @ rot("X", 4)
    b.cone(hat, 0.3, 0.3, 0.045, segments=6, matrix=tilt @ move(z=0.25), vary=0.04)
    b.cone(hat, 0.2, 0.21, 0.28, segments=6, matrix=tilt @ move(z=0.41), vary=0.04)
    b.cone(red, 0.212, 0.214, 0.07, segments=6, matrix=tilt @ move(z=0.31), vary=0.0, caps=False)
    return b.finish("snowman")


def build_owl():
    """An owl without its head, which is a separate model so that it can turn right round.
    0.7 high to the neck, faces -Y. three.js sits the head on it at (0, 0, 0.62)."""
    b = Builder()
    brown, deep, chest, foot = srgb("#8A5E3C"), srgb("#6B4529"), srgb("#EAD9B8"), srgb("#F2B93B")
    ball(b, brown, 1.0, move(z=0.37), scale=(0.28, 0.25, 0.35), segments=7, rings=4, vary=0.06)
    b.blob(chest, 0.2, scale=(0.95, 0.5, 1.3), matrix=move(y=-0.17, z=0.34), vary=0.03)
    for x, z in ((-0.07, 0.44), (0.06, 0.36), (-0.03, 0.26)):
        # Speckles, each stood on the curve of the chest.
        y = -0.17 - 0.1 * 0.84 * math.sqrt(1 - (x / 0.19) ** 2 - ((z - 0.34) / 0.26) ** 2)
        b.cone(deep, 0.024, 0.0, 0.03, segments=3, matrix=move(x, y, z) @ rot("X", 90), vary=0.0)
    flat = Matrix.Diagonal((0.4, 1.0, 1.0, 1.0)) @ rot("Z", 45)
    for s in (-1, 1):
        b.cone(deep, 0.17, 0.0, 0.46, segments=4, matrix=move(s * 0.215, 0.04, 0.4) @ rot("Y", s * -7) @ rot("X", 180) @ flat, vary=0.05)   # folded wing
        b.cone(foot, 0.055, 0.0, 0.12, segments=3, matrix=move(s * 0.09, -0.16, 0.025) @ rot("X", 80), vary=0.03)
    b.box(deep, (0.16, 0.05, 0.2), matrix=move(y=0.2, z=0.1) @ rot("X", -25), top=(0.6, 1.0), vary=0.04)                               # tail
    return b.finish("owl")


def build_owl_head():
    """The owl's head, 0.45 high with its ear tufts. Origin at the middle of its underside, the neck. Faces -Y."""
    b = Builder()
    brown, deep, pale, dark, beak = srgb("#8A5E3C"), srgb("#6B4529"), srgb("#F4E6C8"), srgb("#22262B"), srgb("#F2B93B")
    ball(b, brown, 1.0, move(z=0.17), scale=(0.27, 0.25, 0.2), segments=7, rings=4, vary=0.06)
    for s in (-1, 1):
        disc = move(s * 0.115, -0.2, 0.2) @ rot("Z", s * 18) @ rot("X", 90)
        b.cone(pale, 0.1, 0.1, 0.06, segments=5, matrix=disc, vary=0.03)
        spot(b, dark, disc @ Vector((0, 0, 0.032)), disc.to_3x3() @ Z_AXIS, 0.05, sides=6)
        spot(b, pale, disc @ Vector((s * 0.018, 0.02, 0.034)), disc.to_3x3() @ Z_AXIS, 0.014, sides=3)
        b.cone(deep, 0.06, 0.0, 0.16, segments=4, matrix=move(s * 0.17, -0.02, 0.38) @ rot("Y", s * 25) @ Matrix.Diagonal((1.0, 0.5, 1.0, 1.0)), vary=0.04)
    b.cone(beak, 0.045, 0.0, 0.1, segments=4, matrix=move(0, -0.255, 0.15) @ rot("X", 125), vary=0.03)
    return b.finish("owl_head")


def build_picnic():
    """A picnic laid out on a gingham blanket 3.2 by 2.6. Origin in the middle of it, on the ground."""
    b = Builder(textured=True)
    red, cream, pink = srgb("#D8352B"), srgb("#FFF6E2"), srgb("#EC8A7C")
    wicker, deep, teal, enamel = srgb("#C89A56"), srgb("#9C7238"), srgb("#2FA3A0"), srgb("#F4F8FF")
    nx, ny, w, d = 8, 6, 3.2, 2.6

    def lie(i, j):
        x, y = -w / 2 + w * i / nx, -d / 2 + d * j / ny
        if i in (0, nx) or j in (0, ny):
            return (x, y, 0.004)                  # the hem lies on the grass
        # Two soft folds, kept clear of where the things stand.
        fold = 0.07 * max(0.0, 1 - abs(x + 0.5 * y - 1.15) / 0.3) + 0.05 * max(0.0, 1 - abs(x - 0.4 * y + 1.25) / 0.25)
        return (x, y, 0.04 + fold)
    for i in range(nx):
        for j in range(ny):
            # Gingham: red where two stripes cross, pink where there is one, cream where there is none.
            colour = (cream, pink, red)[i % 2 + j % 2]
            b.poly(colour, [lie(i, j), lie(i + 1, j), lie(i + 1, j + 1), lie(i, j + 1)], mat="cloth", tile=0.8, vary=0.03)
    # The basket, lid propped open, a cloth tucked in the top.
    bx, by = -0.85, 0.55
    b.box(wicker, (0.8, 0.55, 0.4), matrix=move(bx, by, 0.24), top=(1.12, 1.12), mat="planks", tile=0.4, vary=0.05)
    b.box(deep, (0.94, 0.66, 0.05), matrix=move(bx, by, 0.455), vary=0.04)
    b.box(red, (0.74, 0.48, 0.05), matrix=move(bx, by, 0.475), mat="cloth", tile=0.5)
    b.box(wicker, (0.92, 0.62, 0.04), matrix=move(bx, by + 0.32, 0.48) @ rot("X", -62) @ move(y=-0.31), mat="planks", tile=0.4)
    arch = [(bx - 0.4, by, 0.47), (bx - 0.24, by, 0.8), (bx + 0.24, by, 0.8), (bx + 0.4, by, 0.47)]
    for a, c in zip(arch, arch[1:]):
        rod(b, deep, a, c, 0.025, sides=4)
    # A flask with its cup on top, two mugs, a plate of sandwiches, an apple and a jar of honey.
    b.cone(teal, 0.1, 0.1, 0.42, segments=6, matrix=move(0.2, 0.6, 0.25), vary=0.05)
    b.cone(cream, 0.085, 0.075, 0.12, segments=6, matrix=move(0.2, 0.6, 0.52), vary=0.03)
    for x, y, turn in ((0.55, -0.2, 30), (0.6, 0.25, 200)):
        mug = move(x, y, 0.04) @ rot("Z", turn)
        b.cone(enamel, 0.085, 0.095, 0.16, segments=6, matrix=mug @ move(z=0.08), vary=0.03)
        spot(b, srgb("#5B3A22"), mug @ Vector((0, 0, 0.162)), Z_AXIS, 0.08, sides=6)
        b.box(enamel, (0.03, 0.07, 0.09), matrix=mug @ move(x=0.11, z=0.08), vary=0.03)
    b.cone(enamel, 0.24, 0.3, 0.035, segments=6, matrix=move(-0.2, -0.45, 0.06), vary=0.03)
    for (x, y, turn), z in (((-0.27, -0.47, 20), 0.1), ((-0.12, -0.42, -35), 0.14)):
        lay = move(x, y, z) @ rot("Z", turn) @ rot("X", 6)
        wedge = [(-0.13, -0.09, 0), (0.13, -0.09, 0), (-0.13, 0.13, 0)]
        plate(b, srgb("#F4E3BE"), [lay @ Vector(p) for p in wedge], 0.035)
        plate(b, srgb("#7BC96F"), [lay @ (Vector(p) * 1.06 + Vector((0, 0, 0.028))) for p in wedge], 0.022)
        plate(b, srgb("#F4E3BE"), [lay @ (Vector(p) + Vector((0, 0, 0.056))) for p in wedge], 0.035)
    ball(b, srgb("#E8443A"), 0.11, move(0.9, -0.75, 0.14), scale=(1, 1, 0.9), segments=6, rings=3)
    rod(b, deep, (0.9, -0.75, 0.22), (0.92, -0.74, 0.3), 0.012)
    b.cone(srgb("#F2B93B"), 0.08, 0.08, 0.14, segments=6, matrix=move(0.1, -0.85, 0.11), vary=0.04)
    b.cone(red, 0.086, 0.086, 0.04, segments=6, matrix=move(0.1, -0.85, 0.2), vary=0.03)
    return b.finish("picnic")


def build_van():
    """A retro camper van, 4.6 long, 2.0 wide and about 2.3 high with its roof load. Front towards -Y,
    origin on the ground under its middle. Headlights at (-0.56, -2.36, 0.98) and (0.56, -2.36, 0.98), lens radius 0.13."""
    b = Builder()
    teal, cream, glass, chrome, tyre = srgb("#2FA3A0"), srgb("#FFF4DC"), srgb("#22303A"), srgb("#D9DEE5"), srgb("#2B2E33")
    orange, lamp, red, green, yellow = srgb("#E8703A"), srgb("#FFF3B0"), srgb("#D8352B"), srgb("#5E8C4A"), srgb("#F2B93B")

    def lower(y, w, z0, c=0.1):      # the outline of the bottom half at one point along the van
        return [(-w + c, y, z0), (w - c, y, z0), (w, y, z0 + c), (w, y, 1.2), (-w, y, 1.2), (-w, y, z0 + c)]

    def upper(y, w, z2, c=0.12):     # and of the top half, corners rounded where the roof starts
        return [(-w, y, 1.2), (w, y, 1.2), (w, y, z2 - c), (w - c, y, z2), (-w + c, y, z2), (-w, y, z2 - c)]
    roof = 2.0
    loft(b, [lower(-2.3, 0.86, 0.7), lower(-2.2, 0.97, 0.5), lower(-1.9, 1.0, 0.42), lower(2.15, 1.0, 0.42), lower(2.3, 0.94, 0.52)], teal)
    loft(b, [upper(-2.22, 0.8, 1.33, 0.05), upper(-1.98, 0.93, roof - 0.07), upper(-1.7, 0.95, roof), upper(2.05, 0.95, roof), upper(2.28, 0.9, roof - 0.12)], cream)

    def side(s, y0, y1, z0, z1, colour, x=0.95, proud=0.012):
        points = [(s * (x + proud), y0, z0), (s * (x + proud), y1, z0), (s * (x + proud), y1, z1), (s * (x + proud), y0, z1)]
        b.poly(colour, points[::s], vary=0.0)
    # Split windscreen, on the sloping face at the front of the top half.
    c00, c10 = Vector((-0.75, -2.22, 1.33)), Vector((0.75, -2.22, 1.33))
    c01, c11 = Vector((-0.81, -1.98, roof - 0.07)), Vector((0.81, -1.98, roof - 0.07))
    out = (c10 - c00).cross(c01 - c00).normalized() * 0.012
    for u0, u1 in ((0.07, 0.47), (0.53, 0.93)):
        b.poly(glass, [c00.lerp(c10, u).lerp(c01.lerp(c11, u), v) + out for u, v in ((u0, 0.14), (u1, 0.14), (u1, 0.9), (u0, 0.9))], vary=0.0)
    for s in (-1, 1):
        for i, (y0, y1) in enumerate(((-1.62, -0.78), (-0.62, 0.52), (0.68, 1.78))):
            side(s, y0, y1, 1.32, 1.8, glass)
            if i:   # little curtains drawn back in the two rear windows
                for ya, yb in ((y0, y0 + 0.22), (y1, y1 - 0.22)):
                    points = [(s * 0.968, ya, 1.8), (s * 0.968, ya, 1.4), (s * 0.968, yb, 1.8)]
                    b.poly(orange, points if (yb > ya) == (s < 0) else points[::-1], vary=0.0)
        for y in (-1.72, -0.7):
            side(s, y - 0.014, y + 0.014, 0.5, 1.18, shade(teal, 0.6), x=1.0, proud=0.006)      # door shut lines
        b.box(chrome, (0.03, 0.12, 0.04), matrix=move(s * 1.01, -0.86, 1.05), vary=0.0)
        b.box(chrome, (0.05, 0.03, 0.16), matrix=move(s * 1.12, -1.86, 1.46), vary=0.0)        # wing mirror
        rod(b, chrome, (s * 0.94, -1.86, 1.36), (s * 1.12, -1.86, 1.42), 0.014)
        # Round headlights: a chrome rim and a pale lens.
        b.cone(chrome, 0.17, 0.17, 0.07, segments=8, matrix=move(s * 0.56, -2.32, 0.98) @ rot("X", 90), vary=0.03)
        spot(b, lamp, (s * 0.56, -2.36, 0.98), (0, -1, 0), 0.13, sides=8)
        spot(b, red, (s * 0.74, 2.312, 1.03), (0, 1, 0), 0.07, sides=6)                         # tail light
        for y in (-1.45, 1.35):
            b.cone(tyre, 0.36, 0.36, 0.24, segments=8, matrix=move(s * 0.9, y, 0.36) @ rot("Y", 90), vary=0.04)
            b.cone(cream, 0.2, 0.16, 0.05, segments=6, matrix=move(s * 1.03, y, 0.36) @ rot("Y", s * 90), vary=0.03)
    b.poly(cream, [(-0.36, -2.305, 1.19), (0, -2.305, 0.82), (0.36, -2.305, 1.19)], vary=0.0)   # the cream V on the nose
    for y in (-2.36, 2.36):
        b.box(chrome, (1.92, 0.1, 0.13), matrix=move(y=y, z=0.6), vary=0.03)
    b.poly(glass, [(0.55, 2.292, 1.42), (-0.55, 2.292, 1.42), (-0.55, 2.292, 1.76), (0.55, 2.292, 1.76)], vary=0.0)   # rear window
    b.cone(tyre, 0.33, 0.33, 0.16, segments=8, matrix=move(0, 2.38, 0.98) @ rot("X", 90), vary=0.04)                   # spare wheel
    b.cone(cream, 0.24, 0.2, 0.05, segments=6, matrix=move(0, 2.48, 0.98) @ rot("X", -90), vary=0.03)
    # Travel stickers.
    spot(b, orange, (1.008, 1.55, 0.92), (1, 0, 0), 0.13, sides=6)
    spot(b, yellow, (1.008, 1.2, 0.78), (1, 0, 0), 0.09, sides=3)
    spot(b, yellow, (-0.62, 2.312, 0.82), (0, 1, 0), 0.09, sides=5)
    # Roof rack with a surfboard and a rolled-up tent.
    for y in (-0.6, 0.9):
        b.box(chrome, (1.7, 0.06, 0.05), matrix=move(y=y, z=roof + 0.035), vary=0.03)
    for s in (-1, 1):
        rod(b, chrome, (s * 0.8, -0.9, roof + 0.035), (s * 0.8, 1.2, roof + 0.035), 0.02, sides=4)
    ball(b, orange, 1.0, move(-0.35, 0.15, roof + 0.11), scale=(0.27, 1.45, 0.045), segments=8, rings=3, vary=0.04)
    b.poly(cream, [(-0.38, -1.0, roof + 0.158), (-0.32, -1.0, roof + 0.158), (-0.32, 1.3, roof + 0.158), (-0.38, 1.3, roof + 0.158)], vary=0.0)
    b.cone(teal, 0.06, 0.0, 0.14, segments=4, matrix=move(-0.35, 1.2, roof + 0.2) @ Matrix.Diagonal((0.3, 1.0, 1.0, 1.0)), vary=0.03)
    b.cone(green, 0.13, 0.13, 1.1, segments=7, matrix=move(0.42, 0.15, roof + 0.19) @ rot("X", 90), vary=0.05)
    for y in (-0.2, 0.5):
        b.cone(cream, 0.136, 0.136, 0.06, segments=7, matrix=move(0.42, y, roof + 0.19) @ rot("X", 90), vary=0.0, caps=False)
    return b.finish("van")


def build_telescope():
    """A brass telescope on a wooden tripod, 2.0 high, pointing up at 35 degrees towards -Y. Origin on the ground under the tripod."""
    b = Builder(textured=True)
    brass, band, wood, dark, glass = srgb("#D9A441"), srgb("#A9792A"), srgb("#8A6238"), srgb("#3B3F46"), srgb("#8FD3EE")
    for i in range(3):
        a = math.radians(90 + i * 120)
        rod(b, wood, (math.cos(a) * 0.62, math.sin(a) * 0.62, 0), (math.cos(a) * 0.05, math.sin(a) * 0.05, 1.2), 0.045, sides=4, mat="timber")
    b.cone(dark, 0.1, 0.12, 0.12, segments=6, matrix=move(z=1.2), vary=0.03)
    b.box(band, (0.08, 0.14, 0.22), matrix=move(z=1.34), vary=0.03)
    aim = move(z=1.45) @ rot("X", 55)     # the tube's own Z runs up it towards the big lens, its Y is its top side
    b.cone(brass, 0.09, 0.1, 0.95, segments=8, matrix=aim, vary=0.05)
    b.cone(brass, 0.125, 0.125, 0.36, segments=8, matrix=aim @ move(z=0.65), vary=0.05)
    spot(b, glass, aim @ Vector((0, 0, 0.832)), aim.to_3x3() @ Z_AXIS, 0.1, sides=8)
    b.cone(band, 0.128, 0.128, 0.05, segments=8, matrix=aim @ move(z=0.5), vary=0.0, caps=False)
    b.cone(band, 0.105, 0.105, 0.05, segments=8, matrix=aim @ move(z=-0.3), vary=0.0, caps=False)
    b.cone(dark, 0.05, 0.075, 0.36, segments=5, matrix=aim @ move(z=-0.65), vary=0.05)     # the draw tube and eyepiece
    b.cone(band, 0.03, 0.035, 0.42, segments=5, matrix=aim @ move(y=0.16, z=0.1), vary=0.04)      # finder scope
    b.box(band, (0.03, 0.08, 0.05), matrix=aim @ move(y=0.11, z=0.1), vary=0.0)
    return b.finish("telescope")


def build_fish():
    """A small orange fish, 0.8 long, head towards -Y. Origin at its middle."""
    b = Builder()
    orange, deep, pale, dark = srgb("#F28A2E"), srgb("#D96A1C"), srgb("#FFE9C4"), srgb("#22262B")
    tube(b, [(0, 0.3, 0), (0, 0.18, 0), (0, -0.05, 0), (0, -0.27, 0), (0, -0.4, 0)], [0.03, 0.09, 0.14, 0.1, 0.0], [deep, orange, orange, orange], wide=0.5, belly=pale, caps=(True, False))
    b.poly(deep, [(0, 0.28, 0), (0, 0.42, -0.14), (0, 0.37, 0), (0, 0.42, 0.14)], both=True)
    b.poly(deep, [(0, -0.12, 0.13), (0, 0.12, 0.11), (0, 0.1, 0.22)], both=True)
    for s in (-1, 1):
        b.poly(deep, [(s * 0.06, -0.12, -0.04), (s * 0.16, -0.02, -0.1), (s * 0.06, -0.02, -0.06)], both=True)
        spot(b, dark, (s * 0.052, -0.27, 0.03), (s, 0, 0), 0.025, sides=4)
    return b.finish("fish")


def build_campseat():
    """A log bench 3.0 long along X with a guitar leant on its right end, a mug and a folded
    blanket on it and two marshmallow sticks at the left. You sit facing -Y. Origin on the ground under its middle."""
    b = Builder(textured=True)
    bark, enamel, blue, red, cream, wood, dark = srgb("#7A5433"), srgb("#F4F8FF"), srgb("#3B6FB5"), srgb("#D8352B"), srgb("#FFF4DC"), srgb("#D9A050"), srgb("#4A3320")
    r, top = 0.3, 0.64
    # The seat is half a log, flat side up. The outline is its end, seen from +X.
    arc = [(0, -r, top), (0, -0.707 * r, top - 0.707 * r), (0, 0, top - r), (0, 0.707 * r, top - 0.707 * r), (0, r, top)]
    front, back, edges = plate(b, bark, arc, 3.0, mat="timber", tile=1.4, vary=0.08)
    b.paint([front, back], HEART_WOOD, 0.04, "timber")
    b.paint([edges[-1]], PALE_WOOD, 0.05, "timber")
    for x in (-1.05, 1.05):
        b.cone(bark, 0.3, 0.27, 0.38, segments=7, matrix=move(x, 0, 0.16), mat="timber", vary=0.08)
    b.cone(bark, 0.06, 0.05, 0.16, segments=5, matrix=move(-0.3, 0.24, 0.5) @ rot("X", -65), mat="timber", vary=0.06)   # the stub of a branch
    # On the seat: a folded blanket and an enamel mug.
    b.box(red, (0.5, 0.42, 0.1), matrix=move(-0.6, 0, top + 0.05), bevel=0.03, mat="cloth", tile=0.5)
    b.box(cream, (0.51, 0.1, 0.104), matrix=move(-0.6, 0, top + 0.05), vary=0.0)
    mug = move(0.3, -0.03, top)
    b.cone(enamel, 0.075, 0.085, 0.15, segments=6, matrix=mug @ move(z=0.075), vary=0.03)
    b.cone(blue, 0.087, 0.087, 0.03, segments=6, matrix=mug @ move(z=0.14), vary=0.0, caps=False)
    spot(b, srgb("#5B3A22"), mug @ Vector((0, 0, 0.152)), Z_AXIS, 0.07, sides=6)
    b.box(enamel, (0.07, 0.03, 0.09), matrix=mug @ move(y=-0.1, z=0.075), vary=0.03)
    # The guitar stands on the grass and leans back against the front of the seat.
    g = move(1.15, -0.47, 0.0) @ rot("Z", 12) @ rot("X", -14)
    flat = rot("X", 90)
    b.cone(wood, 0.24, 0.24, 0.1, segments=8, matrix=g @ move(z=0.26) @ flat, vary=0.04)
    b.cone(wood, 0.18, 0.18, 0.1, segments=8, matrix=g @ move(z=0.56) @ flat, vary=0.04)
    b.box(wood, (0.3, 0.1, 0.24), matrix=g @ move(z=0.42), vary=0.04)
    spot(b, dark, g @ Vector((0, -0.052, 0.5)), g.to_3x3() @ Vector((0, -1, 0)), 0.065, sides=6)
    b.box(dark, (0.14, 0.02, 0.035), matrix=g @ move(y=-0.055, z=0.2), vary=0.0)
    b.box(dark, (0.055, 0.03, 0.56), matrix=g @ move(y=-0.035, z=0.98), vary=0.03)
    b.box(dark, (0.085, 0.03, 0.15), matrix=g @ move(y=-0.03, z=1.32), vary=0.03)
    b.poly(cream, [g @ Vector(p) for p in ((-0.012, -0.072, 0.2), (0.012, -0.072, 0.2), (0.012, -0.055, 1.26), (-0.012, -0.055, 1.26))], vary=0.0)
    # Two sticks with marshmallows on, one of them caught the fire.
    for (foot, tip), colour in ((((-1.32, -0.62, 0), (-1.16, -0.24, 0.95)), cream), (((-1.02, -0.64, 0), (-0.92, -0.27, 0.9)), srgb("#C98F52"))):
        foot, tip = Vector(foot), Vector(tip)
        rod(b, dark, foot, tip, 0.014)
        rod(b, colour, tip - (tip - foot).normalized() * 0.1, tip, 0.05, sides=5, caps=True, vary=0.03)
    return b.finish("campseat")


def build_lily():
    """A lily pad 0.9 across with a flower on it. Origin at its middle, on the water."""
    b = Builder()
    green, pink, pale, yellow = srgb("#4FA860"), srgb("#F47FA4"), srgb("#FFD1E0"), srgb("#F2B93B")
    rim = [(math.cos(math.radians(a)) * 0.45, math.sin(math.radians(a)) * 0.45) for a in range(20, 341, 40)]
    for (x0, y0), (x1, y1) in zip(rim, rim[1:]):
        # A fan of wedges, missing one for the notch, each with its own outer edge.
        b.poly(green, [(0, 0, 0.03), (x0, y0, 0.03), (x1, y1, 0.03)], vary=0.08)
        b.poly(shade(green, 0.75), [(x0, y0, 0.03), (x0, y0, 0), (x1, y1, 0), (x1, y1, 0.03)], vary=0.03)
    for count, reach, height, colour in ((5, 0.2, 0.14, pink), (4, 0.1, 0.3, pale)):
        for i in range(count):
            # Each petal is a kite shape: narrow at the heart of the flower, widest past half way, then a point.
            a = i / count * math.tau + (0.6 if count == 4 else 0)
            def at(angle, r, z):
                return (math.cos(angle) * r, math.sin(angle) * r, z)
            b.poly(colour, [at(a, 0.02, 0.04), at(a + 0.5, reach * 0.62, 0.04 + height * 0.5), at(a, reach, height), at(a - 0.5, reach * 0.62, 0.04 + height * 0.5)], both=True, vary=0.05)
    b.cone(yellow, 0.03, 0.0, 0.1, segments=4, matrix=move(z=0.1), vary=0.0)
    return b.finish("lily")


def build_frog():
    """A sitting frog, 0.45 long, facing -Y. Origin on the ground (or lily pad) under it."""
    b = Builder()
    green, deep, pale, dark, eye = srgb("#5DB84E"), srgb("#3F9440"), srgb("#E9F3B8"), srgb("#22262B"), srgb("#F5E9A0")
    ball(b, green, 1.0, move(y=0.02, z=0.11) @ rot("X", -18), scale=(0.14, 0.2, 0.1), segments=6, rings=3, vary=0.06)
    b.blob(pale, 0.1, scale=(1.0, 1.3, 0.7), matrix=move(y=-0.07, z=0.08), vary=0.03)     # throat and belly
    for s in (-1, 1):
        centre = Vector((s * 0.075, -0.1, 0.2))
        b.blob(eye, 0.045, matrix=Matrix.Translation(centre), vary=0.0)
        look = Vector((s * 0.8, -0.5, 0.3)).normalized()
        spot(b, dark, centre + look * 0.045, look, 0.022, sides=4)
        b.cone(deep, 0.065, 0.0, 0.2, segments=4, matrix=move(s * 0.115, 0.1, 0.055) @ rot("Z", s * 12) @ rot("X", 97) @ Matrix.Diagonal((0.75, 1.0, 1.0, 1.0)), vary=0.05)   # folded hind leg, knee forward
        b.poly(deep, [(s * 0.1, 0.16, 0.012), (s * 0.24, 0.1, 0.012), (s * 0.2, 0.2, 0.012)][::s], both=True, vary=0.03)                              # and its long foot
        rod(b, deep, (s * 0.09, -0.11, 0.1), (s * 0.12, -0.17, 0.0), 0.02)
    return b.finish("frog")


def build_waymark():
    """A trail marker: a post 1.3 high with a painted band and arrow near the top and a small cairn
    at its foot. The post carries on 0.4 below the origin. The arrow faces -Y (and +Y)."""
    b = Builder(textured=True)
    wood, cream, orange, stone = srgb("#8A6238"), srgb("#FFF4DC"), srgb("#E8703A"), srgb("#9A9EA6")
    b.box(wood, (0.22, 0.22, 1.6), matrix=move(z=0.4), mat="timber", tile=0.8, vary=0.06)
    b.box(wood, (0.22, 0.22, 0.1), matrix=move(z=1.25), top=(0.55, 0.55), mat="timber", tile=0.8, vary=0.06)   # the chamfered top
    b.box(cream, (0.236, 0.236, 0.24), matrix=move(z=1.0), vary=0.02)
    arrow = [(-0.07, 0.94), (0.0, 0.94), (0.0, 0.9), (0.08, 1.0), (0.0, 1.1), (0.0, 1.06), (-0.07, 1.06)]
    b.poly(orange, [(x, -0.122, z) for x, z in arrow], vary=0.0)
    b.poly(orange, [(-x, 0.122, z) for x, z in arrow], vary=0.0)
    for x, y, z, size in ((0.2, -0.1, 0.07, 0.17), (-0.18, -0.14, 0.06, 0.15), (-0.12, 0.2, 0.07, 0.16), (0.16, 0.17, 0.05, 0.13), (0.02, -0.2, 0.2, 0.11)):
        b.blob(shade(stone, random.uniform(0.85, 1.12)), size, scale=(1.15, 1.0, 0.75), matrix=move(x, y, z) @ rot("Z", random.uniform(0, 360)), jitter=0.025, vary=0.1)
    return b.finish("waymark")


# --- the third batch: a walker, a waterfall with a den behind it, and things for the farm and the summit ---

def make_rig(obj, bones):
    """Makes an armature from rows of (name, head, tail, parent) and hangs the mesh on it."""
    data = bpy.data.armatures.new(obj.name + "_rig")
    rig = bpy.data.objects.new(obj.name + "_rig", data)
    bpy.context.scene.collection.objects.link(rig)
    bpy.ops.object.select_all(action="DESELECT")
    rig.select_set(True)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")       # bones can only be added in edit mode
    for name, head, tail, parent in bones:
        bone = data.edit_bones.new(name)
        bone.head, bone.tail = head, tail
        if parent:
            bone.parent = data.edit_bones[parent]
    bpy.ops.object.mode_set(mode="OBJECT")
    obj.parent = rig
    obj.modifiers.new("rig", "ARMATURE").object = rig
    return rig


def bake_clips(rig, bones, clips, pose):
    """Bakes animation clips onto an armature, one action each, a key on every frame at 30 frames
    a second, and parks each action on its own NLA track so the exporter writes them all.
    `clips` are (name, frames, loops) and `pose(name, p)` gives the pose `p` of the way (0 to 1)
    through a clip as (how far the first bone has moved, {bone: its turn from the rest pose}),
    both in the model's own axes. A clip that loops ends on a copy of its first frame.
    The track carries the clip's name and is what the exporter goes by. The action behind it is
    named after the armature too, because two models with an 'idle' each would otherwise clash and
    Blender would quietly rename the second one."""
    scene = bpy.context.scene
    scene.render.fps = 30
    scene.frame_start = 0
    root = bones[0][0]
    rest = {name: rig.data.bones[name].matrix_local.to_3x3() for name, head, tail, parent in bones}
    rig.animation_data_create()
    for bone in rig.pose.bones:
        bone.rotation_mode = "QUATERNION"
    actions = []
    for clip, frames, loops in clips:
        action = bpy.data.actions.new(rig.name + "_" + clip)
        rig.animation_data.action = action
        before = {}
        for frame in range(frames + 1):
            p = frame / frames
            shift, turn = pose(clip, p % 1.0 if loops else p)
            for name, head, tail, parent in bones:
                bone = rig.pose.bones[name]
                above = turn[parent] if parent else Matrix.Identity(3)
                # From 'turned this much in the model's axes' to what Blender keys: a turn in the bone's own frame, relative to its parent.
                q = (rest[name].inverted() @ above.inverted() @ turn[name] @ rest[name]).to_quaternion()
                if name in before and q.dot(before[name]) < 0:
                    q.negate()                 # the same turn, written the way that does not flip between frames
                before[name] = q.copy()
                bone.rotation_quaternion = q
                bone.keyframe_insert("rotation_quaternion", frame=frame)
            first = rig.pose.bones[root]
            first.location = rest[root].inverted() @ shift
            first.keyframe_insert("location", frame=frame)
        actions.append((clip, action))
    rig.animation_data.action = None
    for clip, action in actions:
        track = rig.animation_data.nla_tracks.new()
        track.name = clip
        strip = track.strips.new(clip, 0, action)
        if hasattr(strip, "action_slot") and len(getattr(action, "slots", [])):
            strip.action_slot = action.slots[0]
    for bone in rig.pose.bones:
        bone.rotation_quaternion = (1, 0, 0, 0)
        bone.location = (0, 0, 0)
    return actions


def turn_about(rx=0.0, ry=0.0, rz=0.0):
    """A rotation in degrees about a rigged model's own axes (it faces -Y): X is the hinge of knees
    and elbows, Z is up. The X turn is made first, then Y, then Z. About X, a positive angle tips an upright part (spine, head) forwards and swings a
    hanging part (leg, arm, the end of his scarf) backwards."""
    from mathutils import Euler
    return Euler((math.radians(rx), math.radians(ry), math.radians(rz)), "XYZ").to_matrix()


def hiker_colours():
    """The walker's palette, shared by his body and by the limbs that are separate files."""
    return {"skin": srgb("#F2C9A0"), "jacket": srgb("#E8703A"), "shorts": srgb("#3B4A6B"), "hat": srgb("#2FA3A0"),
            "cream": srgb("#FFF4DC"), "boot": srgb("#6B4A2F"), "sole": srgb("#3B332E"), "pack": srgb("#5E8C4A"),
            "wood": srgb("#8A6238"), "scarf": srgb("#F2B93B")}


def hiker_bones():
    """The walker's skeleton as (name, head, tail, parent), in the order his vertex groups use.
    He faces -Y, so his left side (the _L bones) is at +X. Names have no dots in them because
    three.js strips dots out of node names."""
    bones = [("hips", (0, 0, 0.85), (0, 0, 1.0), None), ("spine", (0, 0, 1.0), (0, 0, 1.18), "hips"),
             ("chest", (0, 0, 1.18), (0, 0, 1.36), "spine"), ("head", (0, 0, 1.36), (0, 0, 1.9), "chest"),
             ("bobble", (0, 0, 1.9), (0, 0, 2.0), "head"), ("pack", (0, 0.2, 1.36), (0, 0.34, 1.0), "chest"),
             ("scarf", (0.02, -0.2, 1.34), (0.02, -0.22, 1.04), "chest")]
    for s, side in ((1, "L"), (-1, "R")):
        bones += [("upper_arm_" + side, (s * 0.36, 0, 1.26), (s * 0.36, 0, 0.99), "chest"),
                  ("forearm_" + side, (s * 0.36, 0, 0.99), (s * 0.36, 0, 0.76), "upper_arm_" + side),
                  ("hand_" + side, (s * 0.36, 0, 0.76), (s * 0.36, 0, 0.6), "forearm_" + side),
                  ("thigh_" + side, (s * 0.14, 0, 0.85), (s * 0.14, 0, 0.47), "hips"),
                  ("shin_" + side, (s * 0.14, 0, 0.47), (s * 0.14, 0, 0.14), "thigh_" + side),
                  ("foot_" + side, (s * 0.14, 0, 0.14), (s * 0.14, -0.25, 0.03), "shin_" + side)]
    return bones


def build_hiker():
    """The walker who goes up the trail, 2.0 high, facing -Y, feet on the origin: bobble hat, scarf,
    orange jacket, rucksack with a rolled mat, shorts, boots, and a stick in his right hand.
    One mesh skinned to the skeleton in hiker_bones(), posed by hiker_clip() and baked by bake_clips().
    Unlike everything else in this file he is exported with his bones and animations."""
    c = hiker_colours()
    b = Builder()
    bm = b.bm
    deform = bm.verts.layers.deform.verify()
    b.layer = bm.loops.layers.float_color["Color"]        # fetched again: adding a layer can orphan earlier handles
    names = [bone[0] for bone in hiker_bones()]
    dark, pink, strap, mat, enamel = srgb("#2B2E33"), srgb("#F29A8A"), srgb("#C8A15A"), srgb("#3B6FB5"), srgb("#F4F8FF")
    done = set()

    def skin(weights):
        """Binds every vertex made since the last call. `weights` is {bone: share}, or a function
        of a vertex's position that returns one. The shares of a vertex always add up to 1."""
        for v in bm.verts:
            if v in done:
                continue
            share = weights(v.co) if callable(weights) else weights
            for name, amount in share.items():
                if amount > 0:
                    v[deform][names.index(name)] = amount
            done.add(v)

    def limb(x, y, rings, colour, sides=7):
        """A tube standing at (x, y), closed at both ends. `rings` run from the top down as
        (height, radius, weights). Where a joint bends there are four rings close together whose
        weights pass from one bone to the next, so the tube folds like a hinge and does not pinch flat."""
        loops = []
        for z, r, share in rings:
            loop = [bm.verts.new((x + math.cos((k + 0.5) / sides * math.tau) * r, y + math.sin((k + 0.5) / sides * math.tau) * r, z)) for k in range(sides)]
            for v in loop:
                for name, amount in share.items():
                    v[deform][names.index(name)] = amount
                done.add(v)
            loops.append(loop)
        faces = [bm.faces.new(loops[0]), bm.faces.new(list(reversed(loops[-1])))]
        for upper, lower in zip(loops, loops[1:]):
            faces += [bm.faces.new([upper[k], lower[k], lower[(k + 1) % sides], upper[(k + 1) % sides]]) for k in range(sides)]
        b.paint(faces, colour, 0.04)

    def torso(co):
        t = min(1.0, max(0.0, (co.z - 1.0) / 0.2))        # the spine has the bottom of the jacket, the chest the top
        return {"spine": 1 - t, "chest": t}

    # Shorts and jacket. The tops of the legs turn inside the shorts, out of sight.
    b.box(c["shorts"], (0.54, 0.36, 0.26), matrix=move(z=0.85), bevel=0.05, vary=0.04)
    skin({"hips": 1})
    b.box(c["jacket"], (0.56, 0.38, 0.48), matrix=move(z=1.12), bevel=0.07, top=(0.86, 0.9), vary=0.05)
    b.box(shade(c["jacket"], 0.8), (0.575, 0.395, 0.06), matrix=move(z=0.93), vary=0.02)           # hem
    b.box(c["cream"], (0.035, 0.03, 0.36), matrix=move(y=-0.184, z=1.13) @ rot("X", -2), vary=0.0)    # zip
    for s in (-1, 1):
        b.box(strap, (0.07, 0.035, 0.4), matrix=move(s * 0.15, -0.19, 1.15) @ rot("X", -4), vary=0.03)   # rucksack straps
    skin(torso)
    for s in (-1, 1):
        b.box(strap, (0.07, 0.4, 0.035), matrix=move(s * 0.15, 0.02, 1.362), vary=0.03)               # and over his shoulders
    b.cone(c["scarf"], 0.25, 0.22, 0.12, segments=8, matrix=move(z=1.385), vary=0.05)                 # scarf, wound round his neck
    skin({"chest": 1})
    end = move(0.02, -0.205, 1.36) @ rot("Y", -7) @ rot("X", 5)
    b.box(c["scarf"], (0.13, 0.05, 0.32), matrix=end @ move(z=-0.16), vary=0.04)
    b.box(c["cream"], (0.134, 0.054, 0.05), matrix=end @ move(z=-0.24), vary=0.0)
    skin(lambda co: {"chest": 1} if co.z > 1.3 else {"scarf": 1})       # the hanging end swings from where it leaves the knot

    # A big round head, as in a picture book.
    head = 1.62

    def face(x, z, proud=0.0):
        """A point on the front of the head, `proud` in front of the skin."""
        return Vector((x, -0.285 * math.sqrt(max(0.0, 1 - (x / 0.3) ** 2 - ((z - head) / 0.285) ** 2)) - proud, z))
    ball(b, c["skin"], 0.3, move(z=head), scale=(1.0, 0.95, 0.95), segments=10, rings=6, vary=0.03)
    for s in (-1, 1):
        ball(b, dark, 0.036, Matrix.Translation(face(s * 0.105, 1.63, -0.008)), segments=5, rings=3, vary=0.0)
        spot(b, enamel, face(s * 0.105 + 0.012, 1.645, 0.03), (0, -1, 0.2), 0.011, sides=4)
        cheek = face(s * 0.185, 1.535, 0.004)
        spot(b, pink, cheek, (cheek.x / 0.09, cheek.y / 0.081, (cheek.z - head) / 0.081), 0.045, sides=6)
        ball(b, shade(c["skin"], 0.95), 0.055, move(s * 0.295, 0.02, 1.6), segments=5, rings=3, vary=0.0)   # ears
        rod(b, dark, face(s * 0.065, 1.505, 0.006), face(0, 1.48, 0.006), 0.011, vary=0.0)                  # half the smile
    ball(b, shade(c["skin"], 0.9), 0.04, Matrix.Translation(face(0, 1.565, 0.005)), segments=5, rings=3, vary=0.0)   # nose
    b.cone(c["cream"], 0.315, 0.31, 0.11, segments=10, matrix=move(z=1.735), vary=0.03)               # hat: turned-up band,
    b.cone(c["hat"], 0.3, 0.14, 0.14, segments=10, matrix=move(z=1.86), vary=0.05)                    # crown
    b.cone(c["cream"], 0.254, 0.208, 0.04, segments=10, matrix=move(z=1.85), vary=0.0, caps=False)    # and a stripe
    skin({"head": 1})
    b.blob(c["cream"], 0.07, matrix=move(z=1.93), jitter=0.008, vary=0.04)
    skin({"bobble": 1})

    # Rucksack, with a sleeping mat rolled on top and a tin mug swinging from the back.
    b.box(c["pack"], (0.46, 0.26, 0.5), matrix=move(y=0.33, z=1.1), bevel=0.06, vary=0.05)
    b.box(shade(c["pack"], 0.82), (0.48, 0.28, 0.1), matrix=move(y=0.32, z=1.33), bevel=0.03, vary=0.03)   # lid
    b.box(shade(c["pack"], 1.15), (0.3, 0.08, 0.22), matrix=move(y=0.48, z=1.03), bevel=0.02, vary=0.03)   # pocket
    spot(b, strap, (0, 0.522, 1.1), (0, 1, 0), 0.03, sides=4)
    for s in (-1, 1):
        b.cone(c["cream"], 0.096, 0.096, 0.04, segments=8, matrix=move(s * 0.16, 0.36, 1.47) @ rot("Y", 90), vary=0.0, caps=False)
    b.cone(mat, 0.09, 0.09, 0.58, segments=8, matrix=move(0, 0.36, 1.47) @ rot("Y", 90), vary=0.05)
    b.cone(enamel, 0.045, 0.05, 0.08, segments=6, matrix=move(0.16, 0.5, 0.86), vary=0.03)
    rod(b, strap, (0.16, 0.47, 0.98), (0.16, 0.5, 0.9), 0.01)
    skin({"pack": 1})

    for s, side in ((1, "L"), (-1, "R")):
        upper, fore, hand = {"upper_arm_" + side: 1}, {"forearm_" + side: 1}, {"hand_" + side: 1}
        elbow_high = {"upper_arm_" + side: 0.7, "forearm_" + side: 0.3}
        elbow_low = {"upper_arm_" + side: 0.3, "forearm_" + side: 0.7}
        ball(b, c["jacket"], 0.1, move(s * 0.36, 0, 1.26), segments=7, rings=4, vary=0.04)
        skin(upper)
        limb(s * 0.36, 0, [(1.27, 0.088, upper), (1.07, 0.084, upper), (1.02, 0.083, elbow_high), (0.96, 0.082, elbow_low),
                           (0.91, 0.081, fore), (0.8, 0.076, fore)], c["jacket"])
        b.cone(c["cream"], 0.086, 0.086, 0.05, segments=7, matrix=move(s * 0.36, 0, 0.79), vary=0.0)        # cuff
        skin(fore)
        ball(b, c["hat"], 0.095, move(s * 0.36, 0, 0.67), scale=(0.85, 1.0, 1.1), segments=6, rings=4, vary=0.04)   # mitten
        ball(b, c["hat"], 0.04, move(s * 0.36, -0.085, 0.705), segments=5, rings=3, vary=0.03)                      # thumb
        skin(hand)

        thigh, shin, foot = {"thigh_" + side: 1}, {"shin_" + side: 1}, {"foot_" + side: 1}
        knee_high = {"thigh_" + side: 0.7, "shin_" + side: 0.3}
        knee_low = {"thigh_" + side: 0.3, "shin_" + side: 0.7}
        limb(s * 0.14, 0, [(0.89, 0.105, thigh), (0.63, 0.118, thigh)], c["shorts"], sides=8)               # the leg of his shorts
        limb(s * 0.14, 0, [(0.66, 0.086, thigh), (0.55, 0.084, thigh), (0.5, 0.083, knee_high), (0.44, 0.082, knee_low),
                           (0.39, 0.08, shin), (0.3, 0.076, shin)], c["skin"])
        b.cone(c["cream"], 0.09, 0.092, 0.13, segments=7, matrix=move(s * 0.14, 0, 0.29), vary=0.03)        # sock
        b.cone(srgb("#D8352B"), 0.095, 0.095, 0.025, segments=7, matrix=move(s * 0.14, 0, 0.325), vary=0.0, caps=False)
        skin(shin)
        b.box(c["boot"], (0.19, 0.24, 0.17), matrix=move(s * 0.14, -0.01, 0.15), bevel=0.03, vary=0.04)
        b.box(c["boot"], (0.2, 0.2, 0.12), matrix=move(s * 0.14, -0.17, 0.105), bevel=0.04, vary=0.04)      # toe
        b.box(c["sole"], (0.21, 0.42, 0.05), matrix=move(s * 0.14, -0.07, 0.025), vary=0.03)
        b.box(c["cream"], (0.07, 0.02, 0.07), matrix=move(s * 0.14, -0.135, 0.185) @ rot("X", -30), vary=0.0)   # laces
        skin(foot)

    # The stick stands just in front of his right mitten and goes wherever that hand goes.
    rod(b, c["wood"], (-0.36, -0.1, 0.06), (-0.36, -0.1, 0.96), 0.028, sides=5, caps=True, vary=0.06)
    ball(b, shade(c["wood"], 1.2), 0.048, move(-0.36, -0.1, 0.97), segments=5, rings=3, vary=0.03)
    b.cone(c["sole"], 0.012, 0.03, 0.08, segments=5, matrix=move(-0.36, -0.1, 0.04), vary=0.0)             # iron tip
    b.cone(c["cream"], 0.034, 0.034, 0.03, segments=5, matrix=move(-0.36, -0.1, 0.84), vary=0.0, caps=False)   # wrist loop
    skin({"hand_R": 1})

    obj = b.finish("hiker")
    for name in names:
        obj.vertex_groups.new(name=name)       # in the same order as the weights were numbered above
    clips = (("idle", 72, True), ("walk", 30, True), ("run", 18, True), ("climb", 36, True), ("cheer", 36, False), ("wave", 48, True))
    bake_clips(make_rig(obj, hiker_bones()), hiker_bones(), clips, lambda clip, p: hiker_solve(hiker_clip(clip, p)))
    return obj


def hiker_two_bone(start, goal, upper, lower, pole, sign):
    """Bends a two-part limb (thigh and shin, or upper arm and forearm) so that it reaches from
    `start` to `goal`, with the joint pushed towards `pole`. `sign` is -1 when the pole is in
    front of him (knees) and 1 when it is behind (elbows), which keeps the limb's own left and
    right the way they were made. Returns the turn of each part and where the joint ends up."""
    from mathutils import Quaternion
    reach = goal - start
    span = min(max(reach.length, abs(upper - lower) + 1e-4), upper + lower - 1e-4)   # never quite straight, never folded shut
    aim = reach.normalized()
    normal = aim.cross(pole)
    if normal.length < 1e-6:
        normal = Vector((1, 0, 0))
    normal.normalize()
    bend = math.acos(max(-1.0, min(1.0, (upper * upper + span * span - lower * lower) / (2 * upper * span))))
    first = Quaternion(normal, bend) @ aim
    joint = start + first * upper
    second = (start + aim * span - joint).normalized()
    side = normal * sign

    def turned(down):
        # At rest a limb hangs down -Z with its hinge along X and its front towards -Y.
        frame = Matrix((side, down.cross(side), down)).transposed()
        return frame @ Matrix.Diagonal((1, -1, -1))
    return turned(first), turned(second), joint


def hiker_solve(spec):
    """Turns a pose description into the turn of every bone (from its rest position, in the
    walker's own axes) and the shift of his hips. A description gives the turn of a bone relative
    to its parent, as (rx, ry, rz) for turn_about(), and may also give:
      offset          how far the hips have moved
      step_L, step_R  ((x, y, z) of the ankle, pitch of the foot toe-down): the leg is bent to reach it
      stick           ((x, y, z) of the stick's tip, how far its top leans back towards him):
                      the right arm is bent to hold the stick there
      elbow           which way that arm's elbow points (behind his chest if not given)
      grip_R          the right hand's turn in the world, not relative to the forearm"""
    bones = hiker_bones()
    home = {name: Vector(head) for name, head, tail, parent in bones}
    parent = {name: above for name, head, tail, above in bones}
    turn, at = {"hips": turn_about(*spec.get("hips", (0, 0, 0)))}, {"hips": home["hips"] + Vector(spec.get("offset", (0, 0, 0)))}

    def follow(name, world=None):
        above = parent[name]
        at[name] = at[above] + turn[above] @ (home[name] - home[above])
        turn[name] = world if world is not None else turn[above] @ turn_about(*spec.get(name, (0, 0, 0)))
    for name in ("spine", "chest", "head", "bobble", "pack", "scarf"):
        follow(name)
    for side in ("L", "R"):
        thigh, shin, foot = "thigh_" + side, "shin_" + side, "foot_" + side
        follow(thigh)
        step = spec.get("step_" + side)
        if step:
            turn[thigh], turn[shin], at[shin] = hiker_two_bone(at[thigh], Vector(step[0]), 0.38, 0.33, turn["hips"] @ Vector((0, -1, 0)), -1)
            at[foot] = at[shin] + turn[shin] @ Vector((0, 0, -0.33))
            turn[foot] = turn_about(step[1])
        else:
            follow(shin)
            follow(foot)
        upper, fore, hand = "upper_arm_" + side, "forearm_" + side, "hand_" + side
        follow(upper)
        if side == "R" and "stick" in spec:
            tip, lean = spec["stick"]
            grip = turn_about(-lean)
            # At rest the tip of the stick is 0.76 below his wrist and 0.1 in front of it.
            wrist = Vector(tip) - grip @ Vector((0, -0.1, -0.76))
            pole = Vector(spec["elbow"]) if "elbow" in spec else turn["chest"] @ Vector((-0.35, 1, 0))
            turn[upper], turn[fore], at[fore] = hiker_two_bone(at[upper], wrist, 0.27, 0.23, pole, 1)
            at[hand] = at[fore] + turn[fore] @ Vector((0, 0, -0.23))
            turn[hand] = grip
        else:
            follow(fore)
            follow(hand, turn_about(*spec["grip_" + side]) if ("grip_" + side) in spec else None)
    return at["hips"] - home["hips"], turn


def hiker_clip(clip, p):
    """The walker's pose `p` of the way (0 to 1) through a clip, as a description for hiker_solve().
    All the clips stay on the spot: three.js moves him. So that his feet do not slide it should
    move him 0.9 for each cycle of the walk, 1.5 for the run, and 0.72 along and 0.6 up for the climb."""
    tau, pi = math.tau, math.pi

    def wave(cycles=1.0, shift=0.0):
        return math.sin(tau * (cycles * p + shift))

    def ease(t):
        t = min(1.0, max(0.0, t))
        return t * t * (3 - 2 * t)

    def mix(a, c, t):
        return a + (c - a) * t

    def sole(pitch):
        """How far the ankle has to rise to keep the sole out of the ground when the foot is
        tipped `pitch` degrees toe-down (the toe is 0.28 ahead of the ankle, the heel 0.14 behind)."""
        s, c = math.sin(math.radians(pitch)), math.cos(math.radians(pitch))
        return max(0.28 * s, -0.14 * s) - 0.14 * (1 - c)

    swing = math.cos(tau * p)                  # 1 as the left foot lands, -1 as the right one does
    stand = {"offset": (0, 0, -0.03), "step_L": ((0.14, 0, 0.14), 0), "step_R": ((-0.14, 0, 0.14), 0),
             "upper_arm_L": (0, -5, 0), "forearm_L": (-12, 0, 0), "stick": ((-0.4, -0.2, 0.0), 8)}

    if clip == "idle":
        # Breathing, weight drifting from one foot to the other, a slow look left then right.
        return dict(stand, offset=(0.018 * wave(), 0, -0.03 + 0.005 * wave(2)), hips=(0, 0, 1.5 * wave()),
                    spine=(1 + wave(2), 0, 0), chest=(wave(2, 0.08), 0, -1.5 * wave()),
                    head=(2 * wave(2, 0.1), 0, 14 * wave() + 6 * wave(2)), upper_arm_L=(2 * wave(2), -5, 0),
                    pack=(0.8 + 0.8 * wave(2, 0.15), 0, 0), scarf=(-2 - 2 * wave(), 0, 0))

    if clip == "wave":
        return dict(stand, offset=(0.012 * wave(), 0, -0.03), chest=(0, -3, 3 * wave()), head=(-4, 5, 6 * wave()),
                    upper_arm_L=(-10, -128 - 4 * wave(3), 0), forearm_L=(0, -(32 + 28 * wave(3)), 0), hand_L=(0, -12 * wave(3, 0.1), 0),
                    pack=(0.8 + 0.8 * wave(2), 0, 0), scarf=(-2 - 2 * wave(), 3 * wave(3), 0), bobble=(0, 4 * wave(3), 0))

    if clip == "walk":
        travel, stance = 0.9, 0.56             # each foot is down for a little over half the cycle

        def step(q, s):
            if q < stance:
                # On the ground the foot goes backwards at exactly the speed he is moved forwards.
                pitch = mix(-14, 0, ease(q / 0.1)) if q < 0.1 else mix(0, 22, ease((q - (stance - 0.16)) / 0.16))
                return ((s * 0.13, -0.27 + travel * q, 0.14 + sole(pitch)), pitch)
            t = (q - stance) / (1 - stance)
            pitch = mix(22, -14, ease(t))
            return ((s * 0.13, mix(-0.27 + travel * stance, -0.27, ease(t)), 0.14 + sole(pitch) + 0.09 * math.sin(pi * t)), pitch)
        # The stick goes down with the left foot, stays put while he walks past it, then swings forward again.
        if p < 0.45:
            tip, lean = (-0.4, -0.42 + travel * p, 0.0), mix(16, -14, p / 0.45)
        else:
            t = (p - 0.45) / 0.55
            tip, lean = (-0.4, mix(-0.42 + travel * 0.45, -0.42, ease(t)), 0.12 * math.sin(pi * t)), mix(-14, 16, ease(t))
        return {"offset": (0.02 * math.sin(tau * (p - 0.03)), 0, -0.065 + 0.022 * math.cos(2 * tau * (p - 0.28))),
                "hips": (2, 0, -5 * swing), "spine": (3, 0, 0), "chest": (2, 0, 9 * swing), "head": (-3 + 1.5 * wave(2), 0, -4 * swing),
                "step_L": step(p, 1), "step_R": step((p + 0.5) % 1, -1),
                "upper_arm_L": (26 * swing - 4, -5, 0), "forearm_L": (-(20 - 10 * swing), 0, 0), "stick": (tip, lean),
                "pack": (2 + 2.5 * wave(2, 0.2), 0, 0), "bobble": (4 * wave(2, 0.3), 3 * wave(), 0), "scarf": (-6 - 5 * wave(2, 0.1), 4 * wave(), 0)}

    if clip == "run":
        travel, stance = 1.5, 0.36             # both feet are off the ground between steps

        def step(q, s):
            if q < stance:
                pitch = mix(-6, 0, ease(q / 0.08)) if q < 0.08 else mix(0, 30, ease((q - 0.2) / (stance - 0.2)))
                return ((s * 0.11, -0.22 + travel * q, 0.14 + sole(pitch)), pitch)
            t = (q - stance) / (1 - stance)
            # The heel kicks up behind, then the knee carries the foot through high.
            pitch = mix(30, -6, ease(t)) + 20 * math.sin(pi * t) * (1 - t)
            return ((s * 0.11, mix(-0.22 + travel * stance, -0.22, ease(t)), 0.14 + mix(sole(30), sole(-6), t) + 0.38 * math.sin(pi * t ** 0.85)), pitch)
        return {"offset": (0, 0, -0.07 + 0.045 * math.cos(2 * tau * (p - 0.43))),
                "hips": (10, 0, -8 * swing), "spine": (8, 0, 0), "chest": (6, 0, 14 * swing), "head": (-14, 0, -6 * swing),
                "step_L": step(p, 1), "step_R": step((p + 0.5) % 1, -1),
                "upper_arm_L": (45 * swing + 5, -8, 0), "forearm_L": (-(80 - 15 * swing), 0, 0),
                "upper_arm_R": (-45 * swing + 5, 8, 0), "forearm_R": (-(80 + 15 * swing), 0, 0),
                "grip_R": (55 + 8 * wave(2), 0, 0),          # the stick trails behind him, clear of the ground
                "pack": (5 + 6 * wave(2, 0.15), 0, 0), "bobble": (14 * wave(2, 0.25), 6 * wave(), 0), "scarf": (-24 - 18 * wave(2, 0.08), 9 * wave(), 0)}

    if clip == "climb":
        along, up, stance = 0.72, 0.6, 0.54    # how far a cycle takes him, as if up a flight of steps

        def ground(y):
            return (0.06 - y) * up / along

        def step(q, s):
            if q < stance:
                y = -0.3 + along * q
                pitch = mix(0, 25, ease((q - (stance - 0.14)) / 0.14))
                return ((s * 0.13, y, 0.14 + ground(y) + sole(pitch)), pitch)
            t = (q - stance) / (1 - stance)
            behind = -0.3 + along * stance
            return ((s * 0.13, mix(behind, -0.3, ease(t)), 0.14 + mix(ground(behind) + sole(25), ground(-0.3), ease(t)) + 0.16 * math.sin(pi * t)),
                    mix(25, 0, ease(t * 1.5)))
        # The stick is planted well ahead and above, at arm's length, and he pulls himself up past it.
        # Any nearer and his hand, which holds the stick near its top, would be jammed against his shoulder.
        if p < 0.5:
            y, lean = -0.68 + along * p, mix(6, -10, p / 0.5)
            tip = (-0.4, y, ground(y))
        else:
            t = (p - 0.5) / 0.5
            y, lean = mix(-0.68 + along * 0.5, -0.68, ease(t)), mix(-10, 6, ease(t))
            tip = (-0.4, y, ground(y) + 0.1 * math.sin(pi * t))
        return {"offset": (0, 0.02, 0.03 * math.cos(2 * tau * (p - 0.3))),
                "hips": (14, 0, -5 * swing), "spine": (8, 0, 0), "chest": (6, 0, 8 * swing), "head": (-22, 0, -3 * swing),
                "step_L": step(p, 1), "step_R": step((p + 0.5) % 1, -1),
                "upper_arm_L": (-(55 + 10 * wave(2)), -14, 0), "forearm_L": (-(25 + 8 * wave(2, 0.15)), 0, 0),   # reaching out for balance
                # His hand is up by his shoulder here, so the elbow has to point down, not out to the side like a wing.
                "stick": (tip, lean), "elbow": (-0.15, 0, -1), "pack": (3 + 2 * wave(2, 0.2), 0, 0), "bobble": (5 * wave(2, 0.3), 0, 0),
                "scarf": (-24 + 4 * wave(2), 0, 0)}

    # cheer: wind up in a crouch, jump with both arms and the stick thrown up, land, straighten.
    crouch = ease(p / 0.22) * (1 - ease((p - 0.22) / 0.14)) + 0.7 * ease((p - 0.7) / 0.1) * (1 - ease((p - 0.82) / 0.18))
    air = math.sin(pi * (p - 0.36) / 0.34) if 0.36 < p < 0.7 else 0.0
    arms = ease((p - 0.2) / 0.2) * (1 - ease((p - 0.72) / 0.26))
    back = ease(p / 0.18) * (1 - ease((p - 0.18) / 0.14))
    return {"offset": (0, 0, -0.03 - 0.17 * crouch + 0.34 * air), "hips": (4 * crouch, 0, 0), "spine": (6 * crouch, 0, 0),
            "chest": (14 * crouch - 8 * arms, 0, 0), "head": (6 * crouch - 14 * arms, 0, 0),
            "step_L": ((0.14, -0.02 * air, 0.14 + sole(30 * air) + 0.39 * air), 30 * air),
            "step_R": ((-0.14, -0.02 * air, 0.14 + sole(30 * air) + 0.39 * air), 30 * air),
            # A turn about Y that pushes a hanging arm outwards pulls a raised one in over his head, so the sign swaps on the way up.
            "upper_arm_L": (25 * back - 165 * arms, mix(-5, 30, arms), 0), "forearm_L": (-(12 + 55 * back), 0, 0),
            # At rest the right elbow is bent just enough to stand the stick on the ground, as in the idle clip.
            "upper_arm_R": (25 * back - 165 * arms, mix(5, -30, arms), 0), "forearm_R": (-(14 + 55 * back), 0, 0),
            "pack": (6 * crouch + 9 * air, 0, 0), "bobble": (-12 * air, 0, 0), "scarf": (-18 * crouch - 22 * air, 0, 0)}


def zip_strip(bm, left, right):
    """Fills the gap between two lines of points with triangles. Each line is listed from its foot
    to its far end, and the two need not be the same length: whichever has the nearer next point
    moves on, so a tall rock meets a short one beside it without a hole.
    Seen from the side where `left` really is on the left, the faces come out facing the viewer."""
    faces = []
    i = j = 0
    while i < len(left) - 1 or j < len(right) - 1:
        if j == len(right) - 1:
            go_left = True
        elif i == len(left) - 1:
            go_left = False
        else:
            go_left = (left[i + 1].co - right[j].co).length <= (right[j + 1].co - left[i].co).length
        if go_left:
            faces.append(bm.faces.new((left[i], right[j], left[i + 1])))
            i += 1
        else:
            faces.append(bm.faces.new((left[i], right[j], right[j + 1])))
            j += 1
    return faces


def waterfall_den(b, floor):
    """What is inside the cave behind the waterfall: a rug, a desk with a laptop and a lantern,
    crates, books, a map. Three.js lights the laptop's screen and puts a light in the lantern,
    so neither of them may move without the numbers there moving too."""
    wood, deep, silver, dark, red, cream, glow = (srgb("#C39A62"), srgb("#6B4A2F"), srgb("#C9CED6"), srgb("#2B2E33"),
                                                  srgb("#C8443A"), srgb("#FFF4DC"), srgb("#FFD27A"))
    rug = move(-0.1, 2.3, floor + 0.016) @ rot("Z", 6)
    b.box(red, (2.5, 1.6, 0.03), matrix=rug, mat="cloth", tile=0.8, vary=0.04)
    for s in (-1, 1):
        b.box(cream, (0.12, 1.6, 0.034), matrix=rug @ move(x=s * 1.02), mat="cloth", tile=0.8, vary=0.02)
    desk_top = 0.955
    b.box(wood, (1.7, 0.75, 0.07), matrix=move(0.5, 4.25, desk_top - 0.035), mat="planks", tile=0.8)
    for sx in (-1, 1):
        for sy in (-1, 1):
            b.box(deep, (0.09, 0.09, desk_top - 0.07 - floor), matrix=move(0.5 + sx * 0.76, 4.25 + sy * 0.29, (desk_top - 0.07 + floor) / 2), mat="timber")
    beam(b, deep, (-0.26, 4.54, 0.4), (1.26, 4.54, 0.4), 0.06)
    # Stool, pulled out a little.
    b.cone(wood, 0.25, 0.25, 0.07, segments=8, matrix=move(0.45, 3.35, 0.56), mat="timber", vary=0.05)
    for k in range(3):
        a = math.radians(90 + k * 120)
        rod(b, deep, (0.45 + math.cos(a) * 0.15, 3.35 + math.sin(a) * 0.15, 0.53), (0.45 + math.cos(a) * 0.26, 3.35 + math.sin(a) * 0.26, floor), 0.035, sides=4, mat="timber")
    # The laptop, open, its screen facing the doorway. Three.js lights the screen up.
    b.box(silver, (0.54, 0.36, 0.03), matrix=move(0.5, 4.15, desk_top + 0.015), vary=0.02)
    b.poly(dark, [(0.28, 4.03, desk_top + 0.031), (0.72, 4.03, desk_top + 0.031), (0.72, 4.26, desk_top + 0.031), (0.28, 4.26, desk_top + 0.031)], vary=0.0)
    lid_frame = move(0.5, 4.335, desk_top + 0.03) @ rot("X", -15)
    b.box(silver, (0.54, 0.025, 0.36), matrix=lid_frame @ move(z=0.18), vary=0.02)
    b.poly(srgb("#BFF2FF"), [lid_frame @ Vector(p) for p in ((-0.24, -0.014, 0.03), (0.24, -0.014, 0.03), (0.24, -0.014, 0.33), (-0.24, -0.014, 0.33))], vary=0.0)
    # A lantern standing on the desk. Three.js puts a light in it.
    lx, ly = -0.1, 4.3
    b.cone(dark, 0.1, 0.08, 0.04, segments=6, matrix=move(lx, ly, desk_top + 0.02), vary=0.0)
    b.box(glow, (0.13, 0.13, 0.2), matrix=move(lx, ly, desk_top + 0.14), vary=0.0)
    b.cone(dark, 0.115, 0.03, 0.07, segments=4, matrix=move(lx, ly, desk_top + 0.275) @ rot("Z", 45), vary=0.0)
    for p0, p1 in (((lx - 0.07, ly, desk_top + 0.29), (lx, ly, desk_top + 0.4)), ((lx, ly, desk_top + 0.4), (lx + 0.07, ly, desk_top + 0.29))):
        rod(b, dark, p0, p1, 0.012, vary=0.0)
    # Mug, and a pile of books.
    b.cone(srgb("#F4F8FF"), 0.055, 0.065, 0.11, segments=6, matrix=move(1.05, 4.02, desk_top + 0.055), vary=0.03)
    spot(b, srgb("#5B3A22"), (1.05, 4.02, desk_top + 0.112), Z_AXIS, 0.055, sides=6)
    b.box(srgb("#F4F8FF"), (0.03, 0.06, 0.07), matrix=move(1.125, 4.02, desk_top + 0.055), vary=0.03)
    for k, (colour, turn) in enumerate(((srgb("#2FA3A0"), 8), (srgb("#F2B93B"), -6), (srgb("#D8352B"), 14))):
        b.box(colour, (0.3, 0.22, 0.05), matrix=move(1.1, 4.42, desk_top + 0.025 + k * 0.05) @ rot("Z", turn), vary=0.03)
        b.box(cream, (0.28, 0.224, 0.03), matrix=move(1.1, 4.42, desk_top + 0.025 + k * 0.05) @ rot("Z", turn) @ move(x=0.014), vary=0.0)   # pages
    # Crates down the other side, more books, and a rolled map in the corner.
    crate(b, move(-1.45, 4.15, floor) @ rot("Z", 8), (0.85, 0.7, 0.6))
    crate(b, move(-1.5, 3.2, floor) @ rot("Z", -12), (0.6, 0.55, 0.45))
    crate(b, move(-1.42, 4.2, floor + 0.6) @ rot("Z", -15), (0.55, 0.5, 0.4))
    b.box(srgb("#3B6FB5"), (0.3, 0.22, 0.05), matrix=move(-1.5, 3.2, floor + 0.475) @ rot("Z", 20), vary=0.03)
    b.box(srgb("#5E8C4A"), (0.26, 0.2, 0.05), matrix=move(-1.48, 3.2, floor + 0.525) @ rot("Z", -10), vary=0.03)
    rod(b, cream, (1.85, 4.6, floor), (2.0, 4.82, 1.15), 0.05, sides=5, caps=True)
    # On the back wall: a map of somewhere, and a shelf with a pot plant.
    wall_y = 4.97
    b.poly(cream, [(-0.2, wall_y, 1.95), (-1.2, wall_y, 1.95), (-1.2, wall_y, 2.65), (-0.2, wall_y, 2.65)][::-1], vary=0.02)
    b.poly(srgb("#7BC96F"), [(-0.95, wall_y - 0.01, 2.1), (-0.5, wall_y - 0.01, 2.05), (-0.4, wall_y - 0.01, 2.4), (-0.8, wall_y - 0.01, 2.55)], vary=0.0)
    b.poly(srgb("#3B6FB5"), [(-1.15, wall_y - 0.01, 2.0), (-1.0, wall_y - 0.01, 2.0), (-1.0, wall_y - 0.01, 2.6), (-1.15, wall_y - 0.01, 2.6)], vary=0.0)
    spot(b, srgb("#C8443A"), (-0.62, wall_y - 0.02, 2.3), (0, -1, 0), 0.05, sides=4)
    b.box(wood, (1.2, 0.22, 0.05), matrix=move(0.6, 4.87, 1.75), mat="planks", tile=0.8)
    for x in (0.15, 1.05):
        beam(b, deep, (x, 4.95, 1.5), (x, 4.8, 1.73), 0.05)
    b.cone(srgb("#C4703F"), 0.07, 0.09, 0.14, segments=6, matrix=move(0.25, 4.86, 1.845), vary=0.04)
    b.blob(srgb("#57B878"), 0.13, scale=(1.0, 1.0, 1.2), matrix=move(0.25, 4.86, 2.02), jitter=0.02, vary=0.1)
    for k, colour in enumerate((srgb("#D8352B"), srgb("#F2B93B"), srgb("#2FA3A0"), srgb("#3B4A6B"))):
        b.box(colour, (0.06, 0.18, 0.24 - 0.03 * (k % 2)), matrix=move(0.62 + k * 0.075, 4.87, 1.895 - 0.015 * (k % 2)), vary=0.03)


def build_waterfall():
    """The rock a waterfall pours over, with a hidden den behind the water.

    It is the rock lining of a horseshoe cove in the hillside, as if the mountain had broken open:
    the middle holds the cave mouth and the notch the stream leaves by, and from there the rock
    swings forward into two arms that hug the cove's sides and step down to nothing. It is made of
    big blocks, each standing a little proud of or behind its neighbours and each with its own
    top, so there is no flat face, no level skyline and no straight edge to find. Only the colours
    of the mountain's own rock are used. Every edge that is not meant to be seen runs on into the
    hill or down under the ground, and there is no back and no underside.

    Axes here: X across, +Y back into the hill, Z up. Origin: the middle of the cave's doorstep.
    The ground around it is at -0.2. No water in the model: three.js draws the stream, the fall
    (3 wide, leaving the lip at (0, -0.8, 11.8)) and the pool (a disc of radius 3.8 round (0, -4.6))."""
    b = Builder(textured=True)
    bm = b.bm
    light, dark = srgb("#858A92"), srgb("#686D76")        # the two greys of the mountain in three.js
    cave, earth, moss = srgb("#857F78"), srgb("#8A7862"), srgb("#79B25C")

    def jit(amount):
        return random.uniform(-amount, amount)

    def grey(damp=1.0):
        """The mountain's rock: its two greys mixed by a random amount, which is how the ground colours each of its faces."""
        t = random.random()
        return shade([a + (d - a) * t for a, d in zip(light, dark)], damp)

    def face(verts, out):
        """A face turned so that it looks along `out`: three.js only draws the front of a face."""
        f = bm.faces.new(verts)
        f.normal_update()
        if f.normal.dot(Vector(out)) < 0:
            f.normal_flip()
        return f

    # --- the rock: one sheet of big facets, hung from lines of points that run up the face and back over the top ---
    LEVELS = (2.3, 4.7, 7.0, 9.3, 11.6)       # where the rows of facets meet, give or take

    def column(x, y, n, top, proud, steps, cap, along=Vector((0.0, 0.0)), lean=0.0):
        """One line of points: up the face from under the ground at (x, y), to the top edge at height `top`,
        then back over the top to `cap`, a point well inside the hill.
        `n` points out of the rock on the plan and `proud` is how far the face stands out along it.
        `steps` are (height, change) pairs: above a ledge the face is further back (negative change),
        above an overhang it is further out (positive).
        `along` runs along the face on the plan. The line wanders a little that way and tips over by `lean`
        for every unit it climbs, so that the cracks between blocks are neither straight nor upright."""
        marks = [(z + jit(0.55), 0.0) for z in LEVELS if z < top - 1.2 and all(abs(z - s) > 1.0 for s, _ in steps)]
        marks += [(s + jit(0.08), change) for s, change in steps if s < top - 1.0]
        profile = [(-2.0, proud + 0.45)]                  # the foot spreads a little, well under the ground
        for z, change in sorted(marks):
            profile.append((z, proud + jit(0.22)))
            if change:
                proud += change
                # The shelf of a ledge is nearly level. The underside of an overhang slopes.
                profile.append((z + (0.2 if change < 0 else 0.65), proud + jit(0.1)))
        profile.append((top, proud + jit(0.15)))
        points = []
        for z, out in profile:
            out -= 0.035 * max(z, 0.0)                    # the whole face leans back a touch as it climbs
            slip = lean * max(z, 0.0) + jit(0.15)
            points.append(Vector((x + n.x * out + along.x * slip, y + n.y * out + along.y * slip, z)))
        # Back over the top in pieces about as long as the block is wide, so the facets up there are not slivers.
        edge, end = points[-1], Vector(cap)
        pieces = max(2, round((end - edge).length / 2.6))
        for k in range(1, pieces):
            points.append(edge.lerp(end, k / pieces) + Vector((jit(0.35), jit(0.35), jit(0.2))))
        return [bm.verts.new(p) for p in points + [end]]

    def block(points, tops, proud, caps, steps=(), leans=(0.0, 0.0)):
        """One block of rock: a column at each of its edges, both square to the line between them.
        `leans` tips its two edges over. The edge of the block next door has to be given the same lean."""
        along = (Vector(points[-1]) - Vector(points[0])).normalized()
        n = Vector((along.y, -along.x))
        return [column(x, y, n, top, proud, steps, cap, along, lean) for (x, y), top, cap, lean in zip(points, tops, caps, leans)]

    # Listed from the viewer's left to right. Each block: where its two edges stand on the plan, how high
    # each edge is, how proud it stands, and where the back of its top is buried. Neighbouring blocks nearly
    # touch on the plan, and the strip between them becomes the riser of a step in the skyline.
    # The left arm is long and runs out on to level ground. The right one is short and steep, because a
    # footpath climbs the slope just outside it.
    left = [column(-11.9, -4.2, Vector((-0.9, -0.44)), 0.35, 0.0, (), (-12.6, -3.0, 1.0))]      # closes the end of the arm
    left += block([(-10.95, -4.9), (-10.6, -4.4)], [0.7, 1.3], 0.0, [(-12.5, -2.6, 1.7), (-12.0, -1.9, 2.0)], leans=(0.0, -0.04))
    left += block([(-10.25, -4.05), (-9.6, -3.2)], [3.3, 2.6], 0.4, [(-12.2, -1.4, 3.9), (-11.6, -0.2, 4.3)], leans=(-0.04, 0.06))
    left += block([(-9.25, -2.85), (-8.25, -2.1)], [5.4, 6.6], -0.35, [(-11.9, 1.3, 6.9), (-10.8, 2.8, 7.4)], leans=(0.06, -0.05))
    left += block([(-7.9, -1.8), (-6.6, -1.1)], [9.5, 8.7], 0.75, [(-10.9, 4.2, 9.8), (-9.4, 5.6, 10.5)], steps=[(5.8, 0.6)], leans=(-0.05, 0.05))
    left += block([(-6.2, -0.92), (-4.9, -0.47)], [10.9, 12.1], 0.5, [(-8.8, 6.6, 12.2), (-6.6, 8.0, 12.9)], steps=[(4.6, -1.3)], leans=(0.05, -0.04))
    left += block([(-4.45, -0.33), (-3.3, -0.08)], [13.6, 13.0], 0.95, [(-5.4, 13.2, 14.3), (-3.4, 13.2, 13.8)], steps=[(8.6, -0.7)], leans=(-0.04, 0.0))
    right = block([(3.3, -0.08), (4.5, -0.3)], [12.9, 13.5], 0.3, [(3.4, 13.2, 13.9), (5.3, 13.2, 14.2)], steps=[(7.6, 0.9)], leans=(0.0, 0.05))
    right += block([(4.95, -0.45), (6.15, -0.95)], [10.2, 10.9], -0.45, [(6.6, 8.2, 12.0), (8.6, 6.6, 11.4)], leans=(0.05, -0.05))
    right += block([(6.5, -1.2), (7.6, -2.1)], [8.2, 7.0], 0.7, [(9.3, 3.4, 8.8), (9.75, 1.2, 8.3)], steps=[(3.4, -0.9)], leans=(-0.05, 0.04))
    right += block([(7.85, -2.45), (8.35, -3.45)], [3.8, 4.5], 0.0, [(9.65, -0.5, 5.0), (9.45, -1.9, 4.5)], leans=(0.04, 0.0))
    right += block([(8.47, -3.8), (8.68, -4.45)], [1.9, 1.3], 0.3, [(9.3, -2.9, 2.4), (9.1, -3.9, 1.9)])
    right.append(column(8.95, -4.9, Vector((0.5, -0.87)), 0.4, 0.0, (), (9.05, -4.2, 1.1)))      # closes the end of the arm

    # The middle is finer: the cave mouth, the face behind the fall, and the notch the stream leaves by.
    def behind(z):
        """How far back the face is at this height. Nothing behind the falling water may stick out into it."""
        return max(-0.2, 0.03 * z + jit(0.25))

    def edge():
        return random.uniform(-0.06, 0.04)                # the rim of the cave mouth stays crisp

    def line(points):
        return [bm.verts.new(p) for p in points]
    SPRING = 4                                            # the point on a jamb where the arch springs from
    jambs = []
    for s in (-1, 1):
        jambs.append(line([(s * 2.3, -0.1, -2.0)] + [(s * 2.2, edge(), z) for z in (0.06, 1.1, 2.15, 3.2)]
                          + [(s * (x + jit(0.12)), behind(z), z + jit(0.2)) for x, z in ((2.45, 5.1), (2.6, 7.4), (2.65, 9.7))]
                          # The top of the notch's wall, then back along the bank of the stream.
                          + [(s * 2.55, 0.35 + jit(0.1), 12.6 + jit(0.1))]
                          + [(s * (2.6 + jit(0.15)), y + jit(0.4), 12.6 + y * 0.06 + jit(0.12)) for y in (3.0, 5.6, 8.2, 10.7)] + [(s * 2.8, 13.2, 13.4)]))
    arch = []
    for x, z in ((-1.1, 4.25), (0.0, 4.6), (1.1, 4.25)):
        s = x / 1.1
        arch.append(line([(x, edge(), z), (s * 1.25 + jit(0.12), behind(6.6), 6.6 + jit(0.25)), (s * 1.4 + jit(0.12), behind(9.0), 9.0 + jit(0.25)),
                          # The floor of the notch, and the bed of the stream running back from it.
                          (s * 1.6, 0.3 + jit(0.08), 11.65 + jit(0.03))]
                         + [(s * 1.55 + jit(0.1), y + jit(0.4), 11.68 + y * 0.04) for y in (3.2, 6.4, 9.8)] + [(s * 1.5, 13.2, 12.2)]))
    rock = []
    for a, c in zip(left, left[1:]):
        rock += zip_strip(bm, a, c)
    rock += zip_strip(bm, left[-1], jambs[0])
    rock += zip_strip(bm, jambs[0][SPRING:], arch[0])     # from the spring upwards: below it is the opening
    rock += zip_strip(bm, arch[0], arch[1])
    rock += zip_strip(bm, arch[1], arch[2])
    rock += zip_strip(bm, arch[2], jambs[1][SPRING:])
    rock += zip_strip(bm, jambs[1], right[0])
    for a, c in zip(right, right[1:]):
        rock += zip_strip(bm, a, c)
    for f in rock:
        f.normal_update()
        mid = f.calc_center_median()
        # Just a little darker where it is wet: the bed of the stream, and the strip behind the fall.
        b.paint([f], grey(0.84 if abs(mid.x) < 1.8 else 1.0), 0.03)

    # --- the cave: a tube of rock running 5 back from the mouth, closed at the far end ---
    floor = 0.06
    ring0 = jambs[0][1:SPRING + 1] + [column_[0] for column_ in arch] + jambs[1][SPRING:0:-1]
    rings = [ring0]
    for depth in (1.7, 3.4, 5.0):
        ring_ = []
        for k, v in enumerate(ring0):
            on_floor = k in (0, len(ring0) - 1)
            ring_.append(bm.verts.new((v.co.x * 1.07 + jit(0.1), depth + (jit(0.15) if depth < 5 else 0.0),
                                       floor if on_floor else v.co.z * 1.04 + jit(0.1))))
        rings.append(ring_)
    last = len(ring0) - 1
    for k, (r0, r1) in enumerate(zip(rings, rings[1:])):
        depth = (r0[0].co.y + r1[0].co.y) / 2
        for i in range(last):
            mid = (r0[i].co + r0[i + 1].co + r1[i].co + r1[i + 1].co) / 4
            wall_face = face([r0[i], r0[i + 1], r1[i + 1], r1[i]], Vector((0, depth, 1.8)) - mid)
            b.paint([wall_face], shade(cave, 1.05 - 0.13 * k), 0.07)       # darker the further in
        b.paint([face([r0[0], r0[last], r1[last], r1[0]], (0, 0, 1))], earth, 0.05)
    b.paint([face(rings[-1], (0, -1, 0))], shade(cave, 0.72), 0.03)
    # The step in the doorway, and the strip of rock under it that closes the mouth down to the ground.
    b.paint([face([jambs[0][0], jambs[1][0], jambs[1][1], jambs[0][1]], (0, -1, 0))], grey(0.84), 0.03)
    b.box(shade(light, 0.95), (4.2, 0.8, 0.2), matrix=move(0, -0.3, -0.04), bevel=0.04, vary=0.05)

    # --- loose stones ---
    def stone(outline, base, spread, cap=None, closed=False, damp=1.0):
        """A chunky stone. `outline` is its top, as points going anticlockwise seen from above. The sides
        run down to `base`, wider (or narrower) than the top by `spread`. `closed` gives it an underside,
        for one that can be seen from below."""
        n = len(outline)
        cx, cy = sum(p[0] for p in outline) / n, sum(p[1] for p in outline) / n
        upper = [bm.verts.new(p) for p in outline]
        lower = [bm.verts.new((cx + (p[0] - cx) * spread + jit(0.05), cy + (p[1] - cy) * spread + jit(0.05), base)) for p in outline]
        sides = [bm.faces.new((lower[k], lower[(k + 1) % n], upper[(k + 1) % n], upper[k])) for k in range(n)]
        if closed:
            sides.append(bm.faces.new(lower[::-1]))
        lid = [bm.faces.new(upper)]
        for f in bmesh.ops.triangulate(bm, faces=sides)["faces"]:
            b.paint([f], grey(damp), 0.03)
        for f in bmesh.ops.triangulate(bm, faces=lid)["faces"]:
            b.paint([f], cap or grey(damp), 0.04)

    def lump(x, y, r, top, base=-0.8, mossy=False):
        """A five-sided stone about `r` across at its foot, sat down through the ground."""
        turn = random.uniform(0, math.tau)
        outline = []
        for k in range(5):
            a = turn + (k + jit(0.2)) / 5 * math.tau
            reach = r * 0.68 * random.uniform(0.85, 1.15)
            outline.append((x + math.cos(a) * reach, y + math.sin(a) * reach, top * random.uniform(0.75, 1.1)))
        stone(outline, base, 1.45, cap=moss if mossy else None, damp=0.92)

    def boulder(x, y, z, r, squash=0.8):
        faces = b.blob(light, r, scale=(random.uniform(0.9, 1.25), random.uniform(0.85, 1.1), squash),
                       matrix=move(x, y, z) @ rot("Z", random.uniform(0, 360)), jitter=r * 0.14, vary=0.0)
        for f in faces:
            b.paint([f], grey(), 0.03)

    def shrub(x, y, z, r):
        b.blob(srgb("#3E9F68"), r, scale=(1.2, 1.0, 0.8), matrix=move(x, y, z), jitter=r * 0.12, vary=0.1)
        b.blob(srgb("#57B878"), r * 0.6, matrix=move(x + r * 0.5, y - r * 0.2, z + r * 0.35), jitter=r * 0.08, vary=0.1)

    # The spout: two flat stones side by side in the notch, their front edges 0.8 proud of the face, which the
    # water runs over and between, and a taller stone on each bank that it runs between. Three.js starts the
    # fall at the front edge, (0, -0.8, 11.8), 3 wide, so the tops and the front edges must stay where they are.
    stone([(-1.55, -0.8, 11.8), (0.4, -0.8, 11.8), (0.5, 0.5, 11.8), (0.0, 1.4, 11.78), (-1.3, 1.25, 11.78), (-1.8, 0.2, 11.8)],
          11.05, 0.8, closed=True, damp=0.86)
    stone([(0.58, -0.8, 11.8), (1.55, -0.8, 11.8), (1.85, 0.15, 11.8), (1.4, 1.2, 11.78), (0.65, 1.0, 11.78)], 10.95, 0.78, closed=True, damp=0.86)
    boulder(-2.35, 0.3, 12.3, 0.75, squash=0.85)
    boulder(2.4, 0.25, 12.2, 0.7, squash=0.9)

    # Where each arm runs out it dies into boulders, so there is no cut end to see. A few more sit at the foot.
    for x, y, z, r in ((-11.3, -5.0, 0.3, 1.15), (-12.2, -4.0, 0.1, 0.8), (-10.1, -5.4, 0.0, 0.6),
                       (8.4, -4.95, 0.25, 0.7), (7.9, -4.3, 0.0, 0.5),
                       (-6.9, -2.4, 0.2, 0.9), (-4.1, -1.9, 0.1, 0.7), (6.0, -2.2, 0.15, 0.8)):
        boulder(x, y, z, r)
    # Green is kept to a few shrubs on ledges: the ground round here goes white in winter and the rock should go with it.
    for x, y, z, r in ((-5.6, -0.45, 5.0, 0.42), (6.95, -1.75, 3.8, 0.4), (-10.5, -2.9, 3.5, 0.36)):
        shrub(x, y, z, r)

    # --- the pool ---
    # A low bank of wet rock with its crest on the rim (radius 4.0), just above the water, so that the edge of
    # the water is covered all the way round. Outside the crest it dives straight under the ground, and inside
    # it falls to a bed 0.5 down.
    cx, cy, n = 0.0, -4.6, 16
    bowl = []
    for r, z, colour in ((4.45, -0.42, None), (4.0, -0.03, None), (3.45, -0.32, srgb("#6E9799")), (2.3, -0.5, srgb("#5F8F93"))):
        ring_ = []
        for k in range(n):
            a = k / n * math.tau
            reach = r + (jit(0.12) if r > 4.2 else 0.0)
            ring_.append(bm.verts.new((cx + math.cos(a) * reach, cy + math.sin(a) * reach, z + (jit(0.025) if r == 4.0 else 0.0))))
        bowl.append((ring_, colour))
    for (r0, _), (r1, colour) in zip(bowl, bowl[1:]):
        for k in range(n):
            b.paint([face([r0[k], r0[(k + 1) % n], r1[(k + 1) % n], r1[k]], (0, 0, 1))], colour or grey(0.8), 0.04)
    b.paint([face(bowl[-1][0], (0, 0, 1))], srgb("#5F8F93"), 0.04)
    # An uneven ring of stones on the bank. It starts at one side of the cave mouth, goes round the front and
    # stops at the other side: straight in front of the cave is where the water lands. In two places the stones
    # are low and flat, which reads as a gap in the ring without baring the edge of the water.
    a, count = math.radians(128), 0
    r = random.uniform(0.55, 0.85)
    while a <= math.radians(413):
        low = 203 < math.degrees(a) < 226 or 316 < math.degrees(a) < 336
        reach = 4.05 + jit(0.12) + (r - 0.6) * 0.4        # the big ones sit further out, so the ring is not a neat circle
        lump(cx + math.cos(a) * reach, cy + math.sin(a) * reach, 0.85 if low else r,
             random.uniform(0.03, 0.06) if low else r * random.uniform(0.35, 1.05), mossy=not low and count % 7 == 3)
        following = random.choice((0.45, 0.55, 0.65, 0.8, 0.95, 1.05))
        a += 0.6 * (r + following) / 4.05                 # close enough together that their feet overlap
        r, count = following, count + 1
    for x, y, size in ((2.45, -1.5, 0.55), (3.0, -2.6, 0.5), (3.25, -3.9, 0.52)):
        lump(x, y, size, 0.05, base=-0.55)                # stepping stones round the side of the fall

    # A footpath climbs the slope just outside the right arm, through (10.2, -7), (11.1, -2) and (12, 3).
    # Nothing here may come within 1.5 of it, so anything that has strayed closer is pulled back.
    for v in bm.verts:
        if v.co.x > 7.0 and v.co.y < 5.0:
            path_x = 11.1 + (v.co.y + 2.0) * 0.18
            v.co.x = min(v.co.x, path_x - 1.7)

    waterfall_den(b, floor)
    return b.finish("waterfall")


def build_bell():
    """The frame of the summit bell: two posts on stone footings, a crossbeam and a little shingled
    cap, 3.4 high. The bell itself is bell_swing, which hangs from the irons under the beam at (0, 0, 2.42)."""
    b = Builder(textured=True)
    wood, deep, stone, roof, iron = srgb("#9A6E42"), srgb("#6B4A2F"), srgb("#9A9EA6"), srgb("#B5533C"), srgb("#2B2E33")
    for s in (-1, 1):
        b.box(wood, (0.26, 0.26, 3.05), matrix=move(s * 1.0, 0, 1.225), mat="timber", bevel=0.03)
        b.box(stone, (0.62, 0.9, 0.3), matrix=move(s * 1.0, 0, 0.1), top=(0.8, 0.85), mat="stone", vary=0.06)
        for side in (-1, 1):
            beam(b, deep, (s * 1.0, side * 0.5, 0.25), (s * 1.0, side * 0.08, 1.0), 0.12)            # props, front and back
        beam(b, deep, (s * 0.9, 0, 1.9), (s * 0.38, 0, 2.52), 0.12)                                  # brace up to the beam
        b.box(iron, (0.05, 0.16, 0.22), matrix=move(s * 0.3, 0, 2.42), vary=0.0)                     # the iron the bell hangs in
        b.box(deep, (0.14, 0.14, 0.42), matrix=move(s * 0.95, 0, 2.95), mat="timber")                # post under the cap
    b.box(wood, (2.6, 0.3, 0.26), matrix=move(z=2.63), mat="timber", bevel=0.03)
    # The cap: two shingled boards over a ridge piece, running the same way as the beam.
    b.box(deep, (2.7, 0.1, 0.1), matrix=move(z=3.3), mat="timber")
    slope, pitch = math.hypot(0.6, 0.38), math.degrees(math.atan2(0.38, 0.6))
    for side in (-1, 1):
        normal = Vector((0, side * math.sin(math.radians(pitch)), math.cos(math.radians(pitch))))
        middle = Vector((0, side * 0.3, 3.21)) - normal * 0.04
        faces = b.box(deep, (2.8, slope + 0.06, 0.08), matrix=Matrix.Translation(middle) @ rot("X", -side * pitch), mat="timber", vary=0.04)
        for f in faces:
            f.normal_update()
        upper = [f for f in faces if f.normal.dot(normal) > 0.9]
        b.paint(upper, roof, 0.05, "shingles")
        b.map_auto(upper, "shingles")
    b.box(deep, (2.86, 0.14, 0.07), matrix=move(z=3.4), mat="timber")                                # ridge capping
    return b.finish("bell")


def build_bell_swing():
    """The bell: bronze, with its headstock, clapper and a short pull rope. Origin at the pivot,
    hanging down 1.2. It swings about the X axis, the way the beam runs."""
    b = Builder()
    bronze, band, inside, wood, iron, rope = srgb("#C98A3A"), srgb("#A86F2A"), srgb("#5E4320"), srgb("#8A6238"), srgb("#2B2E33"), srgb("#E3D2A8")
    b.cone(iron, 0.035, 0.035, 0.62, segments=5, matrix=rot("Y", 90), vary=0.0)                       # the axle
    b.box(wood, (0.46, 0.16, 0.14), matrix=move(z=-0.06), bevel=0.02, vary=0.05)                      # headstock
    for s in (-1, 1):
        b.box(iron, (0.04, 0.17, 0.16), matrix=move(s * 0.14, 0, -0.07), vary=0.0)                    # straps
    n = 10
    profile = [(0.09, -0.13), (0.2, -0.2), (0.29, -0.34), (0.32, -0.62), (0.45, -0.84), (0.47, -0.9)]
    for k, ((r0, z0), (r1, z1)) in enumerate(zip(profile, profile[1:])):
        b.cone(bronze, r1, r0, z0 - z1, segments=n, matrix=move(z=(z0 + z1) / 2), vary=0.06, caps=False)
    b.cone(bronze, 0.09, 0.09, 0.02, segments=n, matrix=move(z=-0.13), vary=0.03)                     # closes the crown
    b.cone(band, 0.312, 0.326, 0.06, segments=n, matrix=move(z=-0.5), vary=0.0, caps=False)           # a cast band round the waist
    b.cone(band, 0.474, 0.474, 0.03, segments=n, matrix=move(z=-0.885), vary=0.0, caps=False)
    b.cone(inside, 0.44, 0.44, 0.01, segments=n, matrix=move(z=-0.86), vary=0.03)                     # the dark inside, seen from below
    rod(b, iron, (0, 0, -0.5), (0, 0, -0.93), 0.025, sides=4)
    ball(b, iron, 0.075, move(z=-0.95), segments=6, rings=3, vary=0.0)                                # clapper
    rod(b, rope, (0, 0, -1.0), (0.02, 0, -1.17), 0.018, sides=4, vary=0.03)
    ball(b, rope, 0.04, move(0.02, 0, -1.17), segments=5, rings=3, vary=0.03)                         # knot
    return b.finish("bell_swing")


def build_tractor():
    """A little red tractor, 3.4 long, facing -Y: big lugged back wheels, mudguards, an open seat
    and an exhaust stack. Origin on the ground under its middle."""
    b = Builder()
    red, deep, tyre, cream, steel, dark, lamp = (srgb("#D8352B"), srgb("#A8261F"), srgb("#2B2E33"), srgb("#FFF4DC"),
                                                 srgb("#8A929E"), srgb("#3B3F46"), srgb("#FFF3B0"))

    def wheel(x, y, r, w, lugs):
        s = 1 if x > 0 else -1
        b.cone(tyre, r, r, w, segments=10, matrix=move(x, y, r) @ rot("Y", 90), vary=0.05)
        b.cone(cream, r * 0.56, r * 0.46, 0.06, segments=8, matrix=move(x + s * (w / 2 + 0.025), y, r) @ rot("Y", s * 90), vary=0.03)
        b.cone(red, r * 0.2, r * 0.14, 0.05, segments=6, matrix=move(x + s * (w / 2 + 0.07), y, r) @ rot("Y", s * 90), vary=0.03)
        for k in range(lugs):
            # Tread: chunky bars round the tyre, each skewed a little like a real tractor's.
            b.box(tyre, (w + 0.05, 0.1, 0.08), matrix=move(x, y, r) @ rot("X", k / lugs * 360) @ move(z=r - 0.02) @ rot("Z", 18), vary=0.06)
    for s in (-1, 1):
        wheel(s * 0.88, 0.9, 0.75, 0.4, 10)
        wheel(s * 0.62, -1.1, 0.38, 0.22, 0)
        # Mudguard: four flat pieces bent over the back wheel.
        for a in (-45, -15, 15, 45):
            b.box(red, (0.5, 0.47, 0.05), matrix=move(s * 0.82, 0.9, 0.75) @ rot("X", a) @ move(z=0.9), vary=0.04)
        b.cone(steel, 0.07, 0.1, 0.12, segments=6, matrix=move(s * 0.42, -1.2, 1.15) @ rot("X", 90), vary=0.03)   # headlamp
        spot(b, lamp, (s * 0.42, -1.262, 1.15), (0, -1, 0), 0.085, sides=6)
        b.box(cream, (0.02, 1.0, 0.06), matrix=move(s * 0.336, -0.6, 1.02), vary=0.0)                    # coach line along the bonnet
    b.box(dark, (0.5, 2.3, 0.34), matrix=move(0, -0.1, 0.62), vary=0.04)                                 # engine and gearbox
    b.box(red, (0.66, 1.45, 0.5), matrix=move(0, -0.62, 1.03), bevel=0.08, vary=0.04)                    # bonnet
    b.box(dark, (0.5, 0.04, 0.36), matrix=move(0, -1.345, 1.02), vary=0.0)                               # grille
    for z in (0.92, 1.02, 1.12):
        b.box(cream, (0.5, 0.05, 0.03), matrix=move(0, -1.35, z), vary=0.0)
    b.box(dark, (0.56, 0.12, 0.2), matrix=move(0, -1.42, 0.7), bevel=0.03, vary=0.03)                    # front weight
    b.box(steel, (1.3, 0.1, 0.1), matrix=move(0, -1.1, 0.38), vary=0.03)                                 # front axle
    b.box(steel, (1.6, 0.16, 0.16), matrix=move(0, 0.9, 0.75), vary=0.03)                                # back axle
    b.box(red, (0.6, 0.3, 0.42), matrix=move(0, 0.2, 1.12), top=(0.9, 0.7), vary=0.04)                   # dashboard
    b.box(red, (0.6, 1.0, 0.42), matrix=move(0, 0.65, 0.85), bevel=0.05, vary=0.04)
    # Seat on a sprung post, and the steering wheel.
    b.box(dark, (0.08, 0.08, 0.14), matrix=move(0, 1.0, 1.1), vary=0.0)
    b.box(cream, (0.44, 0.4, 0.1), matrix=move(0, 0.98, 1.2), bevel=0.03, vary=0.03)
    b.box(cream, (0.44, 0.08, 0.32), matrix=move(0, 1.2, 1.38) @ rot("X", -12), bevel=0.03, vary=0.03)
    foot, hand = Vector((0, 0.3, 1.28)), Vector((0, 0.6, 1.64))
    rod(b, steel, foot, hand, 0.025, sides=4)
    b.cone(dark, 0.2, 0.2, 0.035, segments=8, matrix=Matrix.Translation(hand) @ (hand - foot).to_track_quat("Z", "Y").to_matrix().to_4x4(), vary=0.03)
    # Exhaust stack with a silencer and a rain flap, and the air cleaner beside it.
    b.cone(dark, 0.04, 0.04, 0.84, segments=6, matrix=move(0.2, -0.75, 1.68), vary=0.03)
    b.cone(steel, 0.08, 0.08, 0.3, segments=6, matrix=move(0.2, -0.75, 1.56), vary=0.04)
    b.cone(dark, 0.055, 0.055, 0.015, segments=6, matrix=move(0.2, -0.72, 2.12) @ rot("X", 35), vary=0.0)
    b.cone(steel, 0.07, 0.07, 0.16, segments=6, matrix=move(-0.2, -0.35, 1.34), vary=0.04)
    b.cone(dark, 0.085, 0.03, 0.05, segments=6, matrix=move(-0.2, -0.35, 1.445), vary=0.0)
    b.box(dark, (0.12, 0.7, 0.08), matrix=move(0, 1.5, 0.6), vary=0.03)                                  # drawbar
    b.cone(steel, 0.03, 0.03, 0.14, segments=5, matrix=move(0, 1.76, 0.66), vary=0.0)                     # hitch pin
    for s in (-1, 1):
        spot(b, srgb("#FF7A5C"), (s * 0.22, 1.152, 0.95), (0, 1, 0), 0.05, sides=5)                      # tail lamps
    return b.finish("tractor")


def build_haybale():
    """A round straw bale lying on its side: 1.5 across, 1.3 long along X. Origin on the ground under its middle."""
    b = Builder()
    straw, pale, deep, twine = srgb("#E3C36A"), srgb("#F0D98C"), srgb("#C9A64E"), srgb("#8A6238")
    r, half, n = 0.75, 0.6, 12
    centre = move(z=r - 0.03)                  # sunk a touch, as a heavy bale is
    b.cone(straw, r, r, 2 * half, segments=n, matrix=centre @ rot("Y", 90), vary=0.12, caps=False)
    for s in (-1, 1):
        # Each end is three shallow rings and a point, in turn pale and dark, so the roll of the straw shows.
        steps = [(r, 0.52, pale), (0.52, 0.28, deep), (0.28, 0.0, pale)]
        for k, (outer, inner, colour) in enumerate(steps):
            b.cone(colour, outer, inner, 0.018, segments=n, matrix=centre @ move(x=s * (half + 0.009 + k * 0.018)) @ rot("Y", s * 90), vary=0.08, caps=False)
        b.cone(twine, r + 0.008, r + 0.008, 0.04, segments=n, matrix=centre @ move(x=s * 0.3) @ rot("Y", 90), vary=0.0, caps=False)
    for k in range(9):
        # Loose straws sticking out of it, and a few fallen round it.
        a, x = random.uniform(0.3, 2.8), random.uniform(-0.5, 0.5)
        root = Vector((x, math.cos(a) * r * 0.97, r - 0.03 + math.sin(a) * r * 0.97))
        rod(b, pale, root, root + Vector((random.uniform(-0.1, 0.1), math.cos(a) * 0.16, math.sin(a) * 0.16 + 0.03)), 0.012, vary=0.1)
    for k in range(5):
        a = random.uniform(0, math.tau)
        root = Vector((random.uniform(-0.6, 0.6), random.choice((-1, 1)) * random.uniform(0.7, 0.95), 0.012))
        rod(b, pale, root, root + Vector((math.cos(a) * 0.22, math.sin(a) * 0.22, 0.0)), 0.012, vary=0.1)
    return b.finish("haybale")


def build_bottle():
    """A corked bottle with a letter rolled up inside, afloat: 1.0 long, tilted neck-up at 35 degrees
    (leaning towards +X), with the third of it below the origin under water. The paper shows as a
    pale band round the middle, tied with a red ribbon."""
    b = Builder()
    glass, pale, paper, ribbon, cork = srgb("#8FCDA8"), srgb("#D9F2E2"), srgb("#FFF4DC"), srgb("#D8352B"), srgb("#B98A55")
    frame = rot("Y", 55) @ move(z=-0.33)       # the bottle is built standing up, then laid over

    def band(colour, r0, r1, z0, z1, caps=False):
        b.cone(colour, r0, r1, z1 - z0, segments=8, matrix=frame @ move(z=(z0 + z1) / 2), vary=0.04, caps=caps)
    band(glass, 0.12, 0.15, 0.0, 0.05, caps=True)
    band(glass, 0.15, 0.15, 0.05, 0.1)
    band(pale, 0.15, 0.15, 0.1, 0.14)
    band(paper, 0.148, 0.148, 0.14, 0.25)
    band(ribbon, 0.15, 0.15, 0.25, 0.31)
    band(paper, 0.148, 0.148, 0.31, 0.42)
    band(pale, 0.15, 0.15, 0.42, 0.46)
    band(glass, 0.15, 0.15, 0.46, 0.52)
    band(glass, 0.15, 0.06, 0.52, 0.64)
    band(glass, 0.06, 0.055, 0.64, 0.86)
    band(shade(glass, 0.85), 0.07, 0.07, 0.86, 0.9, caps=True)
    band(cork, 0.05, 0.056, 0.9, 1.0, caps=True)
    # A streak of light along its upper side.
    up = Vector((-0.75, -0.66, 0))
    side = Vector((0.66, -0.75, 0)) * 0.02
    b.poly(srgb("#FFFFFF"), [frame @ (up * 0.152 + side * k + Vector((0, 0, z))) for k, z in ((-1, 0.5), (1, 0.5), (1, 0.06), (-1, 0.06))], vary=0.0, both=True)
    return b.finish("bottle")


def build_toolboard():
    """The cabin yard's tool board: planks on two posts, 5.4 wide, top at 3.4, facing -Y, with six
    hand tools hung in a row at x = -2.125, -1.275, -0.425, 0.425, 1.275 and 2.125: saw, claw hammer,
    spanner, chisel, pliers and set square. The planks below them are left bare from 1.3 to 2.0
    (middle 1.65) for three.js to stand a label under each tool."""
    b = Builder(textured=True)
    plank, post, steel, bright, red, yellow, handle, dark = (srgb("#C9A06A"), srgb("#7A5433"), srgb("#9AA3AE"), srgb("#D5DAE2"),
                                                             srgb("#D8352B"), srgb("#F2B93B"), srgb("#B8793F"), srgb("#2B2E33"))
    for k in range(5):
        b.box(shade(plank, random.uniform(0.88, 1.08)), (5.4, 0.1, 0.42), matrix=move(0, random.uniform(-0.008, 0.008), 1.47 + k * 0.42),
              mat="planks", tile=1.1, bevel=0.012)
    b.box(post, (5.6, 0.22, 0.08), matrix=move(0, 0.03, 3.4), mat="timber")                              # capping
    for s in (-1, 1):
        b.box(post, (0.24, 0.24, 3.7), matrix=move(s * 2.3, 0.17, 1.45), mat="timber", bevel=0.03)
        beam(b, shade(post, 0.85), (s * 2.3, 0.3, 1.3), (s * 2.3, 1.0, 0.0), 0.12)                       # prop behind
        b.box(shade(post, 0.85), (0.12, 0.05, 2.1), matrix=move(s * 1.2, 0.075, 2.31), mat="timber")     # battens behind the planks
    xs = [-2.125, -1.275, -0.425, 0.425, 1.275, 2.125]
    face_y = -0.05                             # the front of the planks

    def flat(colour, x, outline, thick=0.03, out=0.0, mat="plain"):
        """A flat piece lying against the board: `outline` is (x, z), anticlockwise seen from the front."""
        y = face_y - out - thick / 2
        return plate(b, colour, [(x + px, y, pz) for px, pz in outline], thick, mat=mat, tile=0.5)

    def peg(x, z, length=0.14):
        b.cone(dark, 0.025, 0.02, length, segments=5, matrix=move(x, face_y - length / 2, z) @ rot("X", 90), vary=0.0)

    # 1. Hand saw, hung by the hole in its handle, blade down.
    x = xs[0]
    flat(steel, x, [(-0.15, 2.97), (-0.07, 2.14), (0.03, 2.14), (0.14, 2.93)], 0.016, out=0.01)
    for k in range(8):
        z = 2.9 - k * 0.095
        edge = -0.15 + (2.97 - z) * 0.0964          # follows the sloping edge of the blade
        b.poly(steel, [(x + edge + 0.004, face_y - 0.018, z + 0.045), (x + edge - 0.04, face_y - 0.018, z), (x + edge + 0.012, face_y - 0.018, z - 0.045)], vary=0.03)
    flat(handle, x, [(-0.18, 2.92), (0.15, 2.88), (0.17, 3.2), (-0.11, 3.24)], 0.05, mat="timber")
    peg(x + 0.02, 3.07, 0.16)
    # 2. Claw hammer, resting head-up on two pegs.
    x = xs[1]
    b.box(handle, (0.07, 0.05, 0.82), matrix=move(x, face_y - 0.045, 2.59), mat="timber", bevel=0.012)
    b.box(red, (0.08, 0.06, 0.26), matrix=move(x, face_y - 0.045, 2.32), bevel=0.012, vary=0.03)
    b.box(steel, (0.3, 0.1, 0.11), matrix=move(x + 0.03, face_y - 0.06, 3.05), bevel=0.02, vary=0.04)
    b.box(bright, (0.03, 0.12, 0.13), matrix=move(x + 0.185, face_y - 0.06, 3.05), vary=0.0)             # striking face
    b.box(steel, (0.16, 0.08, 0.045), matrix=move(x - 0.17, face_y - 0.06, 3.03) @ rot("Y", 30), top=(0.3, 1.0), vary=0.04)   # claw
    for dx in (-0.075, 0.085):
        peg(x + dx, 2.96)
    # 3. Spanner, hung by its ring, open jaw down.
    x = xs[2]
    b.box(steel, (0.07, 0.03, 0.58), matrix=move(x, face_y - 0.025, 2.7), vary=0.04)
    b.cone(steel, 0.11, 0.11, 0.035, segments=8, matrix=move(x, face_y - 0.025, 3.08) @ rot("X", 90), vary=0.04)
    spot(b, dark, (x, face_y - 0.044, 3.08), (0, -1, 0), 0.055, sides=6)
    b.box(steel, (0.2, 0.035, 0.1), matrix=move(x, face_y - 0.025, 2.4), vary=0.04)
    for s in (-1, 1):
        b.box(steel, (0.06, 0.035, 0.18), matrix=move(x + s * 0.085, face_y - 0.025, 2.28) @ rot("Y", s * -10), vary=0.04)
    peg(x, 3.08)
    # 4. Chisel, handle up, between two pegs.
    x = xs[3]
    b.cone(yellow, 0.045, 0.058, 0.36, segments=6, matrix=move(x, face_y - 0.06, 2.99), vary=0.05)
    b.cone(shade(yellow, 0.8), 0.058, 0.03, 0.04, segments=6, matrix=move(x, face_y - 0.06, 3.19), vary=0.0)
    b.cone(srgb("#D9A441"), 0.047, 0.047, 0.05, segments=6, matrix=move(x, face_y - 0.06, 2.79), vary=0.0)   # brass ferrule
    b.box(steel, (0.08, 0.026, 0.52), matrix=move(x, face_y - 0.03, 2.51), vary=0.04)
    b.box(bright, (0.08, 0.028, 0.05), matrix=move(x, face_y - 0.03, 2.25), vary=0.0)                    # the honed edge
    for dx in (-0.075, 0.075):
        peg(x + dx, 2.74)
    # 5. Pliers, astride a peg, grips down.
    x = xs[4]
    pivot = Vector((x, face_y - 0.035, 2.86))
    for s in (-1, 1):
        # A beam's `thick` is its depth out of the board here, `tall` its width across it.
        beam(b, red, (x + s * 0.15, face_y - 0.035, 2.2), pivot, 0.04, mat="plain", tall=0.06, vary=0.03)
        beam(b, steel, pivot, (x - s * 0.035, face_y - 0.035, 3.14), 0.035, mat="plain", tall=0.065, vary=0.04)
    b.cone(dark, 0.035, 0.035, 0.05, segments=6, matrix=Matrix.Translation(pivot) @ rot("X", 90), vary=0.0)
    peg(x, 2.76)
    # 6. Set square, hooked on by its hole.
    x = xs[5]
    flat(yellow, x, [(-0.24, 2.18), (0.3, 2.18), (-0.24, 3.14)], 0.025)
    # Its hole is painted on, in the colour of the planks behind.
    b.poly(shade(plank, 0.78), [(x - 0.15, face_y - 0.026, 2.3), (x + 0.09, face_y - 0.026, 2.3), (x - 0.15, face_y - 0.026, 2.73)], vary=0.0)
    for k in range(6):
        z = 2.3 + k * 0.13
        b.poly(dark, [(x - 0.238, face_y - 0.026, z), (x - 0.19, face_y - 0.026, z), (x - 0.19, face_y - 0.026, z + 0.014), (x - 0.238, face_y - 0.026, z + 0.014)], vary=0.0)
    peg(x - 0.12, 2.6)
    return b.finish("toolboard")


def build_trophy():
    """A small gold cup with two handles on a stone plinth, 1.7 high. Origin on the ground under it."""
    b = Builder(textured=True)
    gold, deep, pale, stone = srgb("#F2B93B"), srgb("#C98F1E"), srgb("#FFE08A"), srgb("#A4A8AE")
    b.box(stone, (0.95, 0.95, 0.18), matrix=move(z=0.09), mat="stone", top=(0.94, 0.94), vary=0.05)
    b.box(shade(stone, 1.08), (0.7, 0.7, 0.56), matrix=move(z=0.46), mat="stone", bevel=0.03, vary=0.05)
    b.box(stone, (0.84, 0.84, 0.1), matrix=move(z=0.79), mat="stone", bevel=0.02, vary=0.05)
    b.poly(deep, [(-0.2, -0.352, 0.36), (0.2, -0.352, 0.36), (0.2, -0.352, 0.56), (-0.2, -0.352, 0.56)], vary=0.0)      # a blank brass plate
    b.poly(pale, [(-0.16, -0.354, 0.45), (0.16, -0.354, 0.45), (0.16, -0.354, 0.47), (-0.16, -0.354, 0.47)], vary=0.0)
    n = 10
    turn = rot("Z", 18)                        # a ten-sided cup starts with a corner at the front: this brings a flat round instead
    profile = [(0.24, 0.84), (0.1, 0.94), (0.055, 0.98), (0.055, 1.12), (0.12, 1.17), (0.27, 1.3), (0.33, 1.6), (0.35, 1.66)]
    for (r0, z0), (r1, z1) in zip(profile, profile[1:]):
        b.cone(gold, r0, r1, z1 - z0, segments=n, matrix=move(z=(z0 + z1) / 2) @ turn, vary=0.07, caps=False)
    b.cone(gold, 0.24, 0.24, 0.02, segments=n, matrix=move(z=0.85) @ turn, vary=0.03)                 # the foot's underside and top
    b.cone(deep, 0.332, 0.332, 0.01, segments=n, matrix=move(z=1.61) @ turn, vary=0.03)               # the shadowed inside of the bowl
    ball(b, pale, 0.08, move(z=1.07), scale=(1, 1, 0.7), segments=8, rings=3, vary=0.03)              # the knop on the stem
    b.cone(pale, 0.36, 0.36, 0.035, segments=n, matrix=move(z=1.672) @ turn, vary=0.0, caps=False)           # rim
    for s in (-1, 1):
        loop = [(s * 0.32, 0, 1.56), (s * 0.52, 0, 1.6), (s * 0.58, 0, 1.44), (s * 0.46, 0, 1.3), (s * 0.24, 0, 1.27)]
        for p0, p1 in zip(loop, loop[1:]):
            rod(b, gold, p0, p1, 0.03, sides=4, vary=0.05)
    # A star on the front of the bowl.
    def on_bowl(x, z):
        # The bowl's front facet leans outwards as it rises. This follows it, a hair proud.
        return Vector((x, -(0.2568 + 0.1902 * (z - 1.3)) - 0.008, z))
    star = []
    for k in range(10):
        a, reach = math.radians(90 + k * 36), (0.1 if k % 2 == 0 else 0.042)
        star.append(on_bowl(math.cos(a) * reach, 1.46 + math.sin(a) * reach))
    for k in range(10):
        b.poly(pale, [on_bowl(0, 1.46), star[k], star[(k + 1) % 10]], vary=0.0)
    return b.finish("trophy")


# --- project props ------------------------------------------------------------

def build_survey():
    """PropScribe: a surveyor's level on its tripod, looking at a small house with a clipboard propped against it."""
    b = Builder(textured=True)
    leg, metal, lens, teal = srgb("#F2B93B"), srgb("#5C6068"), srgb("#22262B"), srgb("#17B487")
    feet = []
    for i in range(3):
        a = i / 3 * math.tau + 0.5
        foot = Vector((math.cos(a) * 0.78, math.sin(a) * 0.78, 0))
        feet.append(foot)
        beam(b, leg, foot, (math.cos(a) * 0.08, math.sin(a) * 0.08, 1.68), 0.09, mat="plain", bevel=0.015)
        b.cone(metal, 0.0, 0.05, 0.16, segments=5, matrix=Matrix.Translation(foot + Vector((0, 0, 0.02))), vary=0.0)
    for i in range(3):
        beam(b, metal, feet[i].lerp(Vector((0, 0, 1.7)), 0.45), feet[(i + 1) % 3].lerp(Vector((0, 0, 1.7)), 0.45), 0.04, mat="plain", vary=0.0)
    b.cone(metal, 0.2, 0.2, 0.1, segments=8, matrix=move(z=1.72), vary=0.03)
    b.box(teal, (0.36, 0.5, 0.32), matrix=move(z=1.96), bevel=0.04, vary=0.03)
    b.cone(lens, 0.11, 0.11, 0.95, segments=8, matrix=move(z=2.0) @ rot("X", 90), vary=0.0)
    b.cone(metal, 0.15, 0.13, 0.14, segments=8, matrix=move(y=-0.5, z=2.0) @ rot("X", 90), vary=0.0)
    b.cone(srgb("#8FD3EE"), 0.11, 0.11, 0.02, segments=8, matrix=move(y=-0.575, z=2.0) @ rot("X", 90), vary=0.0)
    b.box(srgb("#D6F36A"), (0.2, 0.07, 0.06), matrix=move(z=2.15), vary=0.0)   # the bubble
    # The house being surveyed: small, to one side.
    wall_c, roof, wood = srgb("#F7ECD4"), srgb("#C8553D"), srgb("#6B4A2F")
    hx = 2.4
    b.box(wall_c, (1.8, 1.5, 1.5), matrix=move(x=hx, z=0.55), mat="plaster", tile=1.6)
    b.box(srgb("#A9A59B"), (1.9, 1.6, 0.3), matrix=move(x=hx, z=0.0), mat="stone", tile=0.9)
    for sy in (-1, 1):
        gable = [(hx - 0.9, sy * 0.75, 1.3), (hx + 0.9, sy * 0.75, 1.3), (hx, sy * 0.75, 2.12)]
        b.poly(wall_c, gable if sy < 0 else list(reversed(gable)), mat="plaster", tile=1.6)
    for sx in (-1, 1):
        roof_slab(b, roof, (hx + sx * 1.12, 1.2), (hx - sx * 0.01, 2.24), -0.98, 0.98, thick=0.09, tile=0.8)
    b.box(shade(roof, 0.75), (0.16, 2.0, 0.08), matrix=move(x=hx, z=2.26), vary=0.03)
    b.box(srgb("#A9A59B"), (0.26, 0.26, 0.6), matrix=move(hx + 0.5, 0.35, 2.05), mat="stone", tile=0.6)
    b.box(srgb("#2F7D74"), (0.42, 0.06, 0.82), matrix=move(x=hx - 0.3, y=-0.77, z=0.56), mat="planks", tile=0.6, grain=2)
    window(b, wall(hx + 0.42, -0.75, 0.86), 0.38, 0.38, glass_out=0.02, mull_out=0.04, depth=0.08, t=0.06, wood=wood)
    # The clipboard, leaning on the wall with the report half filled in.
    clip = move(hx - 0.98, -1.0, 0.36) @ rot("Z", 12) @ rot("X", -16)
    b.box(srgb("#8A6238"), (0.5, 0.04, 0.68), matrix=clip, vary=0.03)
    b.box(srgb("#FFFEF8"), (0.42, 0.02, 0.54), matrix=clip @ move(y=-0.03, z=-0.03), vary=0.0)
    b.box(metal, (0.22, 0.05, 0.07), matrix=clip @ move(y=-0.03, z=0.3), vary=0.0)
    for i in range(4):
        b.box(srgb("#9AA0A8") if i else teal, (0.3 - 0.04 * (i % 2), 0.01, 0.035), matrix=clip @ move(x=-0.02 * (i % 2), y=-0.045, z=0.14 - i * 0.1), vary=0.0)
    # A measuring staff with red and white bands, and two marker flags.
    for i in range(6):
        b.box(srgb("#E8443A" if i % 2 else "#FFFFFF"), (0.1, 0.1, 0.4), matrix=move(x=-1.3, y=-0.4, z=0.2 + i * 0.4), vary=0.0)
    for x, y in ((0.9, -1.5), (-0.6, 1.1)):
        b.cone(metal, 0.02, 0.02, 0.8, segments=4, matrix=move(x, y, 0.38), vary=0.0)
        b.poly(srgb("#E8703A"), [(x, y, 0.78), (x + 0.3, y, 0.66), (x, y, 0.54)], both=True)
    return b.finish("survey")


def build_parcels():
    """Brandemic: a pallet of branded boxes, a paper bag and two takeaway cups."""
    b = Builder(textured=True)
    card, tape, brand = srgb("#D9A85C"), srgb("#FFF6E5"), srgb("#E8443A")
    # The pallet everything is stacked on.
    for y in (-0.6, 0.0, 0.6):
        b.box(srgb("#A9794B"), (2.9, 0.14, 0.12), matrix=move(x=0.55, y=y + 0.1, z=0.05), mat="timber")
    for i in range(6):
        b.box(srgb("#C39A62"), (0.4, 1.6, 0.05), matrix=move(x=-0.68 + i * 0.49, y=0.1, z=0.135), mat="planks", tile=1.6, grain=1)
    base = 0.16

    def box(x, y, z, size, turn, label=True):
        m = move(x=x, y=y, z=base + z + size[2] / 2) @ rot("Z", turn)
        b.box(card, size, matrix=m, vary=0.07)
        # Tape over the top and down the ends, and the brand's label on the front.
        b.box(tape, (size[0] + 0.02, 0.16, size[2] + 0.02), matrix=m, vary=0.0)
        if label:
            b.box(brand, (size[0] * 0.42, 0.02, size[2] * 0.42), matrix=m @ move(y=-size[1] / 2 - 0.01), vary=0.0)
            b.box(tape, (size[0] * 0.26, 0.02, size[2] * 0.08), matrix=m @ move(y=-size[1] / 2 - 0.022), vary=0.0)
    box(0, 0, 0, (1.3, 1.1, 0.9), 8)
    box(1.3, 0.2, 0, (1.0, 1.0, 0.7), -14)
    box(0.2, 0.05, 0.9, (0.95, 0.85, 0.7), -10)
    box(0.25, 0.0, 1.6, (0.6, 0.6, 0.45), 20)
    # One box open on top of the second stack, tissue paper spilling out of it.
    m = move(x=1.32, y=0.2, z=base + 0.7 + 0.22) @ rot("Z", 12)
    b.box(card, (0.7, 0.6, 0.44), matrix=m, vary=0.06)
    for side in (-1, 1):
        b.box(shade(card, 0.9), (0.7, 0.3, 0.02), matrix=m @ move(y=side * 0.42, z=0.3) @ rot("X", side * 40), vary=0.03)
    b.blob(brand, 0.24, scale=(1.2, 1.0, 0.6), matrix=m @ move(z=0.24), jitter=0.05, vary=0.08)
    # Paper bag with a folded top and string handles.
    b.box(tape, (0.6, 0.4, 0.85), matrix=move(x=-1.3, y=-0.6, z=0.425), top=(1.0, 0.5), vary=0.03)
    b.box(brand, (0.3, 0.02, 0.3), matrix=move(x=-1.3, y=-0.79, z=0.42) @ rot("X", -6.5), vary=0.0)
    for x in (-1.42, -1.18):
        beam(b, card, (x, -0.6, 0.85), (x + 0.06, -0.6, 1.05), 0.03, mat="plain", vary=0.0)
    beam(b, card, (-1.36, -0.6, 1.05), (-1.24, -0.6, 1.05), 0.03, mat="plain", vary=0.0)
    for x, y in ((1.2, -1.0), (1.7, -1.2)):
        b.cone(srgb("#FFFFFF"), 0.14, 0.2, 0.5, segments=8, matrix=move(x=x, y=y, z=0.25), vary=0.02)
        b.cone(brand, 0.17, 0.19, 0.16, segments=8, matrix=move(x=x, y=y, z=0.26), vary=0.0, caps=False)
        b.cone(srgb("#3A2A1C"), 0.21, 0.21, 0.05, segments=8, matrix=move(x=x, y=y, z=0.52), vary=0.0)
    return b.finish("parcels")


def build_hive():
    """Merch Hive: a straw beehive on a stand, beside a washing line with a t-shirt and a tote bag pegged to it."""
    b = Builder(textured=True)
    straw, dark, wood = srgb("#F2B93B"), srgb("#C98F22"), srgb("#8A6238")
    b.box(wood, (1.4, 1.4, 0.12), matrix=move(z=0.7), mat="planks", tile=1.4)
    for x in (-0.55, 0.55):
        for y in (-0.55, 0.55):
            beam(b, wood, (x * 1.15, y * 1.15, -0.1), (x, y, 0.66), 0.12)
    # The hive is a coil of straw rope: a stack of rings, each a little narrower than the one below.
    for i, r in enumerate((0.6, 0.64, 0.62, 0.55, 0.44, 0.28)):
        b.cone(straw if i % 2 == 0 else dark, r, r * 0.93, 0.25, segments=11, matrix=move(z=0.88 + i * 0.235), vary=0.06)
    b.blob(dark, 0.12, matrix=move(z=2.22), vary=0.04)
    b.box(srgb("#2A211A"), (0.26, 0.1, 0.16), matrix=move(y=-0.6, z=0.9), vary=0.0)
    b.box(wood, (0.5, 0.3, 0.04), matrix=move(y=-0.72, z=0.79), mat="timber", tile=0.6)   # the landing board
    # Washing line between two poles.
    for x in (1.4, 4.4):
        b.box(wood, (0.13, 0.13, 2.9), matrix=move(x=x, z=1.15), mat="timber", bevel=0.02)
        b.box(wood, (0.5, 0.1, 0.1), matrix=move(x=x, z=2.4), mat="timber")
    beam(b, srgb("#FFF6E5"), (1.4, 0, 2.42), (4.4, 0, 2.42), 0.04, mat="plain", vary=0.0)
    shirt = srgb("#17B487")
    # T-shirt: body, two sleeves, and a pale print on the chest. Front and back so it shows from both sides.
    b.poly(shirt, [(2.0, 0, 1.2), (2.9, 0, 1.2), (2.9, 0, 2.4), (2.0, 0, 2.4)], vary=0.0, mat="cloth", tile=0.6, both=True)
    b.poly(shirt, [(2.0, 0, 2.4), (1.65, 0, 2.05), (1.82, 0, 1.85), (2.0, 0, 2.0)], vary=0.0, mat="cloth", tile=0.6, both=True)
    b.poly(shirt, [(2.9, 0, 2.4), (2.9, 0, 2.0), (3.08, 0, 1.85), (3.25, 0, 2.05)], vary=0.0, mat="cloth", tile=0.6, both=True)
    hexagon = [(2.45 + math.cos(i / 6 * math.tau) * 0.24, -0.02, 1.86 + math.sin(i / 6 * math.tau) * 0.24) for i in range(6)]
    b.poly(srgb("#FFF6E5"), hexagon, vary=0.0)
    tote = srgb("#FFF6E5")
    b.poly(tote, [(3.45, 0, 1.3), (4.1, 0, 1.3), (4.1, 0, 2.05), (3.45, 0, 2.05)], vary=0.0, mat="cloth", tile=0.6, both=True)
    beam(b, tote, (3.57, 0, 2.05), (3.65, 0, 2.4), 0.04, mat="plain", vary=0.0)
    beam(b, tote, (3.98, 0, 2.05), (3.9, 0, 2.4), 0.04, mat="plain", vary=0.0)
    hexagon = [(3.775 + math.cos(i / 6 * math.tau) * 0.2, -0.02, 1.66 + math.sin(i / 6 * math.tau) * 0.2) for i in range(6)]
    b.poly(srgb("#F2B93B"), hexagon, vary=0.0)
    # Wooden pegs holding them on the line.
    for x in (2.1, 2.8, 3.65, 3.9):
        b.box(srgb("#E3C690"), (0.05, 0.06, 0.16), matrix=move(x=x, z=2.4), vary=0.03)
    # A crate of folded shirts waiting to be packed.
    m = move(3.0, -0.9, -0.03) @ rot("Z", -15)
    crate(b, m, (0.8, 0.6, 0.4))
    for i, colour in enumerate(("#E8703A", "#FFF6E5", "#3B6FB5")):
        b.box(srgb(colour), (0.6, 0.44, 0.08), matrix=m @ move(z=0.44 + i * 0.085), vary=0.03, mat="cloth", tile=0.5)
    return b.finish("hive")


# --- export -----------------------------------------------------------------

def export_rigged(name, obj):
    """Exports a skinned model with its armature and every clip parked on the armature's NLA tracks.
    Nothing is applied: the mesh has to stay bound to its bones."""
    rig = obj.parent
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    rig.select_set(True)
    bpy.context.view_layer.objects.active = rig
    path = os.path.join(OUT_DIR, name + ".glb")
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", use_selection=True, export_apply=False, export_yup=True,
        export_vertex_color="ACTIVE", export_all_vertex_colors=False,
        export_skins=True, export_influence_nb=4,
        # One clip per NLA track of this armature, named after the track. (Exporting by action instead also
        # sweeps up the actions of every other rigged model in the file that shares a bone name.)
        export_animations=True, export_animation_mode="NLA_TRACKS",
        # Sampled on every frame, each clip starting at time 0, and not cut down to the scene's playback range.
        export_force_sampling=True, export_frame_range=False, export_anim_slide_to_zero=True,
        # A channel that never changes in a clip is cut down to two keys, but it has to stay: a bone held still
        # away from its rest pose (a deer's head held high) would otherwise fall back to the rest pose in three.js.
        export_optimize_animation_size=True, export_optimize_animation_keep_anim_armature=True,
    )
    tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
    print("exported", path, "triangles", tris, "bones", len(rig.data.bones), "clips", [t.name for t in rig.animation_data.nla_tracks])


def export(name, objects):
    if objects[0].parent and objects[0].parent.type == "ARMATURE":
        return export_rigged(name, objects[0])
    bpy.ops.object.select_all(action="DESELECT")
    for o in objects:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    path = os.path.join(OUT_DIR, name + ".glb")
    base = dict(filepath=path, export_format="GLB", use_selection=True, export_apply=True, export_yup=True)
    # The vertex colour option was renamed between Blender versions, so try the newer spelling first.
    for extra in (dict(export_vertex_color="ACTIVE", export_all_vertex_colors=False), dict(export_vertex_color="ACTIVE"), dict(export_colors=True), dict()):
        try:
            bpy.ops.export_scene.gltf(**base, **extra)
            tris = sum(len(p.vertices) - 2 for o in objects for p in o.data.polygons)
            print("exported", path, "triangles", tris)
            return
        except TypeError as err:
            print("retrying export without", list(extra), "-", err)


def render_preview(groups):
    """Lines every model up and renders one picture, so the shapes can be checked without opening Blender."""
    x = 0.0
    for objects in groups:
        lo = min((o.matrix_world @ Vector(c)).x for o in objects for c in o.bound_box)
        hi = max((o.matrix_world @ Vector(c)).x for o in objects for c in o.bound_box)
        for o in objects:
            o.location.x += x - lo
        x += (hi - lo) + 1.5
    scene = bpy.context.scene
    cam_data = bpy.data.cameras.new("cam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = x + 2
    cam = bpy.data.objects.new("cam", cam_data)
    scene.collection.objects.link(cam)
    cam.location = (x / 2, -60, 22)
    cam.rotation_euler = (math.radians(72), 0, 0)
    scene.camera = cam
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.display.shading.light = "STUDIO"
    scene.display.shading.color_type = "VERTEX"
    scene.display.shading.show_shadows = True
    scene.render.resolution_x = 2400
    scene.render.resolution_y = 700
    scene.render.filepath = PREVIEW_PATH
    bpy.ops.render.render(write_still=True)
    print("preview", PREVIEW_PATH)


# --- close-up renders ----------------------------------------------------------
# Only for checking the models by eye. Nothing here affects the exported files.

def add_preview_textures():
    """Wires each texture into its material, multiplied by the vertex colours, which is what
    three.js does with them. Done after the export so the pictures are not packed into the GLBs."""
    for name in SURFACES:
        mat = bpy.data.materials.get(name)
        if not mat:
            continue
        tree = mat.node_tree
        tree.nodes.clear()
        output = tree.nodes.new("ShaderNodeOutputMaterial")
        # three.js only draws the front of each face, so do the same here: a face wound the wrong way shows up as a hole.
        mat.use_backface_culling = True
        diffuse = tree.nodes.new("ShaderNodeBsdfDiffuse")
        colour = tree.nodes.new("ShaderNodeVertexColor")
        colour.layer_name = "Color"
        tree.links.new(diffuse.outputs["BSDF"], output.inputs["Surface"])
        if name == "plain":
            tree.links.new(colour.outputs["Color"], diffuse.inputs["Color"])
            continue
        picture = tree.nodes.new("ShaderNodeTexImage")
        picture.image = bpy.data.images.load(os.path.join(TEXTURE_DIR, name + ".png"))
        times = tree.nodes.new("ShaderNodeVectorMath")
        times.operation = "MULTIPLY"
        tree.links.new(colour.outputs["Color"], times.inputs[0])
        tree.links.new(picture.outputs["Color"], times.inputs[1])
        tree.links.new(times.outputs["Vector"], diffuse.inputs["Color"])


# Models that are only ever seen together, as (model, position, scale) in this file's coordinates.
ASSEMBLIES = {
    "mill": [("wheel", (3.9, 0, 2.5), 1.28), ("cog", (-1.3, -2.4, 3.5), 0.75), ("cog", (0.03, -2.4, 4.0), 0.5)],
    "owl": [("owl_head", (0, 0, 0.62), 1.0)],
    "bell": [("bell_swing", (0, 0, 2.42), 1.0)],
}


FLOATING = ("wheel", "cog", "brush", "hammer", "plane", "cloud", "duck", "pencil",
            "ufo", "gondola", "kite", "fish", "owl_head", "nessie", "sailboat", "lily",
            "bell_swing", "bottle", "waterfall")

# Extra close-ups of things the three standard views cannot see into: (view, camera position, what it looks at, lens).
# A fifth entry of True stands the model in its stage for that picture (see STAGES).
EXTRA_VIEWS = {
    "waterfall": [("nook", (1.3, -6.5, 2.5), (0.0, 3.0, 1.5), 32), ("den", (-0.6, -0.4, 2.2), (0.3, 4.6, 1.0), 24),
                  ("above", (6.0, -11.0, 22.0), (0.0, 1.0, 9.0), 40), ("lip", (3.2, -7.5, 9.6), (0.0, 0.2, 11.9), 40),
                  # In its cove: straight on, from 35 degrees to either side, and from overhead.
                  ("cove-front", (0.0, -38.0, 7.5), (0.0, 0.0, 6.0), 35, True),
                  ("cove-left", (-21.8, -31.1, 7.5), (0.0, 0.0, 6.0), 35, True),
                  ("cove-right", (21.8, -31.1, 7.5), (0.0, 0.0, 6.0), 35, True),
                  ("cove-above", (0.0, -22.0, 40.0), (0.0, 0.0, 4.0), 35, True),
                  # From about where the page's camera stands when it stops at the fall.
                  ("cove-near", (1.0, -23.0, 3.5), (0.0, 0.0, 6.8), 26, True)],
    "toolboard": [("straight", (0.0, -9.0, 2.3), (0.0, 0.0, 2.3), 50)],
}


def cove_stand_in():
    """A rough copy of the ground the waterfall stands in, with the water and the footpath, for the check
    pictures only: it shows whether any edge of the rock can be seen where the hill should hide it.
    The heights are the ones measured off the world's ground mesh, in the waterfall's own units and axes:
    a level floor at -0.2, the hill behind it from y = 6, and a slope rising up either side."""
    def table(rows, v):
        if v <= rows[0][0]:
            return rows[0][1]
        for (v0, h0), (v1, h1) in zip(rows, rows[1:]):
            if v <= v1:
                return h0 + (h1 - h0) * (v - v0) / (v1 - v0)
        return rows[-1][1]
    right_10 = ((-8, -0.2), (-6, 0.5), (-4, 2.3), (-2, 5.3), (0, 8.3), (4, 12.1), (8, 13.5))       # the ground along x = 10
    left_10 = ((-6, -0.2), (-4, 0.1), (-2, 2.0), (0, 5.9), (4, 10.8), (8, 13.5))                    # along x = -10
    left_8 = ((-2, -0.2), (0, 0.2), (2, 2.9), (4, 8.6), (6, 12.0), (8, 13.5))                       # along x = -8

    def height(x, y):
        back = table(((6, -0.2), (8, 13.0), (14, 14.0), (26, 18.0)), y)
        if x >= 8:
            side = -0.2 + (table(right_10, y) + 0.2) * min(1.0, (x - 8) / 2) + max(0.0, x - 10) * 0.5
        elif x <= -10:
            side = table(left_10, y) + min(3.0, (-10 - x) * 0.5)
        elif x <= -8:
            side = table(left_8, y) + (table(left_10, y) - table(left_8, y)) * (-8 - x) / 2
        elif x <= -7:
            side = -0.2 + (table(left_8, y) + 0.2) * (-7 - x)
        else:
            side = -0.2
        return max(back, side)
    b = Builder()
    rock, rock_dark, grass = srgb("#858A92"), srgb("#686D76"), srgb("#5FA356")
    step = 3.2                                            # the world's ground is about this coarse, in these units
    verts = {(i, j): b.bm.verts.new((i * step, j * step, height(i * step, j * step))) for i in range(-9, 10) for j in range(-6, 9)}
    for i in range(-9, 9):
        for j in range(-6, 8):
            quad = [verts[(i, j)], verts[(i + 1, j)], verts[(i + 1, j + 1)], verts[(i, j + 1)]]
            for tri in ((quad[0], quad[1], quad[2]), (quad[0], quad[2], quad[3])):
                f = b.bm.faces.new(tri)
                if max(v.co.z for v in tri) < 0.4:
                    b.paint([f], grass, 0.05)
                else:
                    t = random.random()
                    b.paint([f], [a + (d - a) * t for a, d in zip(rock, rock_dark)], 0.0)
    # The footpath, as a band 1.5 either side of its line: the rock has to stay off it.
    for k in range(10):
        ys = (-7 + k, -6 + k)
        b.poly(srgb("#C8A86B"), [(11.1 + (y + 2) * 0.18 + side, y, height(11.1 + (y + 2) * 0.18 + side, y) + 0.15)
                                 for y, side in ((ys[0], -1.5), (ys[0], 1.5), (ys[1], 1.5), (ys[1], -1.5))], vary=0.03)
    # The pool and the fall as three.js draws them.
    b.cone(srgb("#7FC4CF"), 3.8, 3.8, 0.02, segments=24, matrix=move(0, -4.6, -0.13), vary=0.0)
    b.poly(srgb("#DCEFF5"), [(-1.5, -0.8, -0.1), (1.5, -0.8, -0.1), (1.5, -0.8, 11.8), (-1.5, -0.8, 11.8)], vary=0.0)
    b.poly(srgb("#DCEFF5"), [(-1.5, -0.8, 11.8), (1.5, -0.8, 11.8), (1.5, 1.2, 11.82), (-1.5, 1.2, 11.82)], vary=0.0)
    return [b.finish("cove")]


# The surroundings a model is checked in, for the views that ask for them.
STAGES = {"waterfall": cove_stand_in}


def render_closeups(groups):
    """Renders every built model on its own, from the front left and from the back right."""
    os.makedirs(CLOSEUP_DIR, exist_ok=True)
    add_preview_textures()
    scene = bpy.context.scene
    for engine in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT", "CYCLES"):
        try:
            scene.render.engine = engine
            break
        except TypeError:
            continue
    if scene.render.engine == "CYCLES":
        scene.cycles.samples = 24
    scene.view_settings.view_transform = "Standard"
    scene.render.resolution_x = scene.render.resolution_y = 1000
    world = bpy.data.worlds.new("sky")
    world.use_nodes = True
    background = world.node_tree.nodes["Background"]
    background.inputs["Color"].default_value = (0.62, 0.78, 0.95, 1)
    background.inputs["Strength"].default_value = 0.9
    scene.world = world
    sun_data = bpy.data.lights.new("sun", "SUN")
    sun_data.energy = 3.2
    sun_data.color = (1.0, 0.94, 0.84)
    sun = bpy.data.objects.new("sun", sun_data)
    sun.rotation_euler = (math.radians(52), 0, math.radians(-38))
    scene.collection.objects.link(sun)
    ground = Builder()
    ground.cone(srgb("#6DB556"), 60, 60, 0.02, segments=24, matrix=move(z=-0.012), vary=0.0)
    ground_obj = ground.finish("ground")
    cam_data = bpy.data.cameras.new("closeup")
    cam_data.lens = 70
    cam = bpy.data.objects.new("closeup", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    everything = [o for objects in groups.values() for o in objects]
    for o in everything:
        if o.parent and o.parent.animation_data:
            # A rigged model stands in its rest pose for these pictures. The export leaves it in the last frame it sampled.
            o.parent.animation_data.use_nla = False
            o.parent.animation_data.action = None
            for bone in o.parent.pose.bones:
                bone.rotation_quaternion, bone.location = (1, 0, 0, 0), (0, 0, 0)
    for name, objects in groups.items():
        extras = []
        for part, position, scale in ASSEMBLIES.get(name, []):
            if part in groups:
                copy = groups[part][0].copy()
                copy.location, copy.scale = position, (scale, scale, scale)
                copy.hide_render = False   # the model it was copied from may be hidden by now
                scene.collection.objects.link(copy)
                extras.append(copy)
        shown = objects + extras
        for o in everything:
            o.hide_render = o not in shown
        bpy.context.view_layer.update()
        corners = [o.matrix_world @ Vector(c) for o in shown for c in o.bound_box]
        # Some things float, hang or sink in the scene. Show all of them, and keep the fake lawn out of their way.
        floating = name in FLOATING
        lowest = min(c.z for c in corners)
        lo = Vector((min(c.x for c in corners), min(c.y for c in corners), lowest if floating else max(0.0, lowest)))
        hi = Vector((max(c.x for c in corners), max(c.y for c in corners), max(c.z for c in corners)))
        centre, radius = (lo + hi) / 2, (hi - lo).length / 2
        ground_obj.hide_render = floating
        for view, direction in (("front", Vector((-0.55, -1.0, 0.42))), ("back", Vector((0.7, 1.0, 0.5))), ("side", Vector((1.0, -0.15, 0.16)))):
            direction.normalize()
            cam.location = centre + direction * (radius / math.sin(cam_data.angle / 2) * 0.9)
            cam.rotation_euler = (-direction).to_track_quat("-Z", "Y").to_euler()
            scene.render.filepath = os.path.join(CLOSEUP_DIR, "%s-%s.png" % (name, view))
            bpy.ops.render.render(write_still=True)
        stage = STAGES[name]() if name in STAGES and EXTRA_VIEWS.get(name) else []
        for view, eye, target, lens, *staged in EXTRA_VIEWS.get(name, []):
            for o in stage:
                o.hide_render = not (staged and staged[0])
            cam_data.lens = lens
            cam.location = eye
            cam.rotation_euler = (Vector(target) - Vector(eye)).to_track_quat("-Z", "Y").to_euler()
            scene.render.filepath = os.path.join(CLOSEUP_DIR, "%s-%s.png" % (name, view))
            bpy.ops.render.render(write_still=True)
        cam_data.lens = 70
        for o in extras + stage:
            bpy.data.objects.remove(o)
    for name in FILMSTRIPS:
        if name in groups:
            render_filmstrips(name, groups[name][0], cam, cam_data, ground_obj, everything)
    print("closeups", CLOSEUP_DIR)


# How the clips of a rigged model are photographed: the height of the picture and what its middle looks at
# (with exceptions for single clips), and the views as (label, direction of the camera from the model, show the lawn).
FILMSTRIPS = {
    "hiker": {"frame": (3.0, (0, 0, 1.15)), "frames": {"cheer": (4.0, (0, 0, 1.55))},   # the jump throws the stick well over his head
              "views": (("side", (-1, 0, 0), False), ("front", (0, -1, 0), False))},
    "deer": {"frame": (5.6, (0, -0.45, 1.95)), "frames": {},
             "views": (("side", (-1, 0, 0), False), ("front", (0, -1, 0), False), ("above", (-0.62, -0.5, 0.6), True))},
}


def render_filmstrips(name, obj, cam, cam_data, ground, everything):
    """Seven frames of each clip of a rigged model from each of its views, to check by eye that
    joints bend the right way, feet meet the ground and nothing passes through anything else.
    Also prints the box the model stays inside over each whole clip, in the script's axes."""
    scene = bpy.context.scene
    rig = obj.parent
    settings = FILMSTRIPS[name]
    for o in everything:
        o.hide_render = o is not obj
    # The walker's climb is up a flight of steps that the model does not have, so stand in a slope for the pictures.
    rise = 0.6 / 0.72
    bm = bmesh.new()
    # A thick slab, not a sheet: the pictures are taken dead level, and a sheet seen edge-on would not show.
    top = [bm.verts.new((x, y, (0.06 - y) * rise)) for x, y in ((-0.8, -2.0), (0.8, -2.0), (0.8, 1.6), (-0.8, 1.6))]
    bmesh.ops.extrude_face_region(bm, geom=[bm.faces.new(top)])
    for v in top:
        v.co.z -= 0.25
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new("slope")
    bm.to_mesh(mesh)
    bm.free()
    for material in ground.data.materials:
        mesh.materials.append(material)
    slope = bpy.data.objects.new("slope", mesh)
    scene.collection.objects.link(slope)
    cam_data.type = "ORTHO"
    scene.render.resolution_x = scene.render.resolution_y = 500
    rig.animation_data.use_nla = False
    for track in rig.animation_data.nla_tracks:
        action, clip = track.strips[0].action, track.name
        rig.animation_data.action = action
        if hasattr(rig.animation_data, "action_slot") and len(getattr(action, "slots", [])):
            rig.animation_data.action_slot = action.slots[0]
        first, last = action.frame_range
        climbing = name == "hiker" and clip == "climb"
        cam_data.ortho_scale, middle = settings["frames"].get(clip, settings["frame"])
        lo, hi = Vector((1e9, 1e9, 1e9)), Vector((-1e9, -1e9, -1e9))
        for frame in range(int(first), int(last) + 1):
            scene.frame_set(frame)
            posed = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
            for v in posed.data.vertices:
                for axis in range(3):
                    lo[axis], hi[axis] = min(lo[axis], v.co[axis]), max(hi[axis], v.co[axis])
        print("box", name, clip, "x %.2f..%.2f  y %.2f..%.2f  z %.2f..%.2f" % (lo.x, hi.x, lo.y, hi.y, lo.z, hi.z))
        for k in range(7):
            scene.frame_set(int(round(first + (last - first) * k / 7)))
            for label, direction, lawn in settings["views"]:
                direction = Vector(direction).normalized()
                slope.hide_render = not climbing or label == "front"     # from the front the slope would hide him
                ground.hide_render = climbing or not lawn
                cam.location = Vector(middle) + direction * 14
                cam.rotation_euler = (-direction).to_track_quat("-Z", "Y").to_euler()
                scene.render.filepath = os.path.join(CLOSEUP_DIR, "%s-%s-%s%d.png" % (name, clip, label, k))
                bpy.ops.render.render(write_still=True)
    rig.animation_data.action = None
    bpy.data.objects.remove(slope)
    cam_data.type = "PERSP"


def isolated(seed, build, *args):
    """Builds a model with its own run of random numbers, so that changing one model never
    reshuffles the bumps and tints of the ones built after it."""
    state = random.getstate()
    random.seed(seed)
    result = build(*args)
    random.setstate(state)
    return result


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    os.makedirs(OUT_DIR, exist_ok=True)
    for name, dimming in world_textures.write_all(TEXTURE_DIR).items():
        # Never more than a third brighter: past that pale colours wash out to white.
        BRIGHTEN[name] = min(1.34, 1.0 / dimming)

    # Each entry builds one file. The first five share the script's seeded run of random numbers,
    # as they always have, so the forest stays exactly as it is. Every other model gets its own.
    builders = {
        "letters": lambda: build_letters(),
        "pine_a": lambda: [build_pine("pine_a", 9.0, 2.6, 4, ["#1F6B4A", "#2A8558", "#3E9F68", "#57B878"])],
        "pine_b": lambda: [build_pine("pine_b", 6.2, 2.9, 3, ["#1B5E55", "#2A7F6F", "#46A38A"])],
        "rock": lambda: [build_rock()],
        "bush": lambda: [build_bush()],
    }
    singles = {
        "tent": build_tent, "campfire": build_campfire, "flame": build_flame, "signpost": build_signpost,
        "board": build_board, "plane": build_plane, "cloud": build_cloud, "flag": build_flag,
        "boat": build_boat, "grass": build_grass, "flowers": build_flowers,
        "easel": build_easel, "pencil": build_pencil, "brush": build_brush, "cabin": build_cabin,
        "hammer": build_hammer, "mill": build_mill, "wheel": build_wheel, "cog": build_cog, "lookout": build_lookout,
        "deer": build_deer, "rabbit": build_rabbit, "fox": build_fox, "duck": build_duck,
        "survey": build_survey, "parcels": build_parcels, "hive": build_hive, "postbox": build_postbox,
        "sheep": build_sheep, "ufo": build_ufo, "gondola": build_gondola, "pylon": build_pylon, "sailboat": build_sailboat,
        "nessie": build_nessie, "kite": build_kite, "snowman": build_snowman, "owl": build_owl, "owl_head": build_owl_head,
        "picnic": build_picnic, "van": build_van, "telescope": build_telescope, "fish": build_fish, "campseat": build_campseat,
        "lily": build_lily, "frog": build_frog, "waymark": build_waymark,
        "hiker": build_hiker,
        "waterfall": build_waterfall, "bell": build_bell, "bell_swing": build_bell_swing, "tractor": build_tractor,
        "haybale": build_haybale, "bottle": build_bottle, "toolboard": build_toolboard, "trophy": build_trophy,
    }
    for name, build in singles.items():
        builders[name] = lambda name=name, build=build: [isolated(name, build)]
    builders["balloon_a"] = lambda: [isolated("balloon_a", build_balloon, "balloon_a", "#E8703A", "#FFF1D6")]
    builders["balloon_b"] = lambda: [isolated("balloon_b", build_balloon, "balloon_b", "#F2B93B", "#FFF1D6")]

    groups = {}
    for name, build in builders.items():
        # The shared run of random numbers has to be played through in order, so the first five are
        # always built, even when only some other model is wanted.
        if ONLY and name not in ONLY and name not in ("letters", "pine_a", "pine_b", "rock", "bush"):
            continue
        objects = build()
        if ONLY and name not in ONLY:
            for o in objects:
                bpy.data.objects.remove(o)
            continue
        groups[name] = objects
    for name, objects in groups.items():
        export(name, objects)
    if PREVIEW_PATH:
        try:
            render_preview(list(groups.values()))
        except Exception as err:  # A failed preview should never block the exports above.
            print("preview failed:", err)
    if CLOSEUP_DIR:
        render_closeups(groups)


main()
