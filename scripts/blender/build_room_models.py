"""Builds the low-poly models of the two indoor pages, /hire (the studio) and /cv (the desk),
and exports them as GLB files.

Run from the repo root:

    blender -b --python scripts/blender/build_room_models.py -- public/world/room

Everything is generated from code so a model can be tweaked and re-exported without opening
Blender by hand. Each model is one mesh that carries its colours as vertex colours. Faces can
also ask for one of the small tiling textures the home page's models use (planks, timber, stone,
shingles, plaster, cloth, in public/world/textures): they are sorted into materials of that
name, which three.js then draws with the texture laid over the colours.

This file stands on its own. It follows the same conventions as build_world_models.py (colours,
material names, axes) but shares no code with it, so the two can change without breaking each other.

Two optional environment variables help while working on a model:

    ROOM_ONLY=mug,duck          build and export just these
    ROOM_SHEETS=/some/folder    also render the built models, six to a picture, into that folder

Sizes. The studio's models are in "room units", four to a metre: a desk is 3 high. The things
on the CV desk are in "desk units", about 3 cm each: a mug is 3 high. Blender's (x, y, z) is
three.js's (x, z, -y), so a model's front, the side the visitor sees, faces -Y here.
"""

import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT_DIR = os.path.abspath(argv[0])
TEXTURE_DIR = os.path.join(os.path.dirname(OUT_DIR), "textures")
ONLY = [name for name in os.environ.get("ROOM_ONLY", "").split(",") if name]
SHEET_DIR = os.environ.get("ROOM_SHEETS")

# The materials a face can be given. The order is the order of the material slots on every textured mesh.
SURFACES = ("plain", "planks", "timber", "stone", "shingles", "plaster", "cloth")
# How much of a model one repeat of each texture covers, in room units. Desk models pass their own.
TILE = {"planks": 4.4, "timber": 3.0, "stone": 4.0, "shingles": 3.0, "plaster": 7.0, "cloth": 1.6}
# The textures are detail maps a little darker than white, so they dim whatever they are laid over.
# Faces that use one have their colour brightened by this much to make up for it. Filled in by main().
BRIGHTEN = {name: 1.0 for name in SURFACES}

X_AXIS, Y_AXIS, Z_AXIS = Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1))


def _linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def C(hex_colour):
    """Hex string -> linear RGBA. glTF vertex colours are linear, hex codes are sRGB."""
    h = hex_colour.lstrip("#")
    return (_linear(int(h[0:2], 16) / 255), _linear(int(h[2:4], 16) / 255), _linear(int(h[4:6], 16) / 255), 1.0)


def shade(colour, amount):
    """Brightens or darkens a colour."""
    return (min(1.0, colour[0] * amount), min(1.0, colour[1] * amount), min(1.0, colour[2] * amount), 1.0)


def T(x=0.0, y=0.0, z=0.0):
    return Matrix.Translation((x, y, z))


def R(axis, degrees):
    return Matrix.Rotation(math.radians(degrees), 4, axis)


def S(x, y=None, z=None):
    return Matrix.Diagonal((x, x if y is None else y, x if z is None else z, 1.0))


def aim(a, c):
    """A matrix that stands the Z axis on the line from a to c, centred half way: for bars and rods."""
    a, c = Vector(a), Vector(c)
    return Matrix.Translation((a + c) / 2) @ (c - a).to_track_quat("Z", "Y").to_matrix().to_4x4()


class B:
    """Small wrapper around bmesh: add a shape, colour the faces it made, lay out their UVs.

    A textured builder gives its mesh a UV layer and all seven material slots. A plain one makes a
    single-material, colour-only mesh, which is all most small things need.
    """

    def __init__(self, textured=False, tile=1.0):
        self.bm = bmesh.new()
        self.textured = textured
        # Desk models are built at a different size from the room, so their textures are scaled to match.
        self.tile = tile
        if textured:
            self.bm.loops.layers.uv.new("UVMap")
        self.bm.loops.layers.float_color.new("Color")
        # Looked up again by name: adding a layer can leave earlier handles pointing at nothing.
        self.layer = self.bm.loops.layers.float_color["Color"]
        self.uv = self.bm.loops.layers.uv["UVMap"] if textured else None

    # --- colour and UVs ------------------------------------------------------

    def paint(self, faces, colour, vary=0.05, mat="plain"):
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

    def _size(self, mat, tile):
        return (tile or TILE[mat]) * self.tile

    def map_flat(self, faces, mat, tile=None, grain="u"):
        """Lays the texture flat on each face with its rows level: U runs across a wall or a floor,
        V runs up it. `grain="v"` turns it a quarter turn."""
        tile = self._size(mat, tile)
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

    def map_box(self, faces, matrix, size, mat, tile=None):
        """Lays the texture on a box in the box's own frame, with the grain along its longest edge,
        so a board that leans or turns keeps its grain running down its length."""
        tile = self._size(mat, tile)
        ou, ov = random.random(), random.random()
        axes = [matrix.col[i].xyz.normalized() for i in range(3)]
        centre = matrix.translation
        for face in faces:
            face.normal_update()
            k = max(range(3), key=lambda i: abs(face.normal.dot(axes[i])))
            rest = [i for i in range(3) if i != k]
            ui = max(rest, key=lambda i: size[i])
            vi = rest[1] if rest[0] == ui else rest[0]
            for loop in face.loops:
                d = loop.vert.co - centre
                loop[self.uv].uv = (d.dot(axes[ui]) / tile + ou, d.dot(axes[vi]) / tile + ov)

    def map_round(self, faces, matrix, radius, mat, tile=None):
        """For anything turned about the matrix's Z axis: U runs along the axis, V runs round it."""
        tile = self._size(mat, tile)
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
                # Measured from the middle of the face, so the face on the +/-180 degree seam is not stretched right round.
                a = a0 + ((a - a0 + math.pi) % math.tau - math.pi)
                loop[self.uv].uv = (d.dot(axis) / tile + ou, a * radius / tile + ov)

    def _new(self, before):
        """The faces made since `before`, a set of the faces there were."""
        return [f for f in self.bm.faces if f not in before]

    @staticmethod
    def _verts(faces):
        """The corners of some faces. New corners are found this way, through the new faces, and not
        by comparing against a set of the old ones: some operators (a subdivided icosphere is one)
        move every vertex in memory, after which no old vertex matches its former self."""
        return list({v for f in faces for v in f.verts})

    def _place(self, verts, faces, matrix):
        """Moves freshly made geometry into place. A mirroring matrix turns faces inside out, so those are turned back."""
        if matrix is None:
            return
        bmesh.ops.transform(self.bm, matrix=matrix, verts=verts)
        if matrix.determinant() < 0:
            bmesh.ops.reverse_faces(self.bm, faces=faces)

    def _done(self, faces, colour, vary, mat, tile, matrix, radius=None, size=None, flat=False):
        self.paint(faces, colour, vary, mat)
        if mat == "plain":
            return faces
        m = matrix or Matrix.Identity(4)
        if flat or (size is None and radius is None):
            self.map_flat(faces, mat, tile)
        elif size is not None:
            self.map_box(faces, m, size, mat, tile)
        else:
            self.map_round(faces, m, radius, mat, tile)
        return faces

    # --- shapes ----------------------------------------------------------------

    def box(self, colour, size, m=None, bevel=0.0, mat="plain", vary=0.05, top=None, tile=None, flat=False):
        """A box about its own centre. `bevel` knocks its edges off, `top` (x, y) pinches or flares its upper face."""
        before = set(self.bm.faces)
        bmesh.ops.create_cube(self.bm, size=1.0, matrix=Matrix.Diagonal((size[0], size[1], size[2], 1.0)))
        if top:
            for v in self._verts(self._new(before)):
                if v.co.z > 0:
                    v.co.x *= top[0]
                    v.co.y *= top[1]
        if bevel:
            edges = list({e for f in self._new(before) for e in f.edges})
            bmesh.ops.bevel(self.bm, geom=edges, offset=bevel, segments=1, affect="EDGES", profile=0.5)
        faces = self._new(before)
        self._place(self._verts(faces), faces, m)
        return self._done(faces, colour, vary, mat, tile, m, size=size, flat=flat)

    def slab(self, colour, lo, hi, **kwargs):
        """A box given by two opposite corners, for when a thing is easier to say that way."""
        size = tuple(abs(hi[i] - lo[i]) for i in range(3))
        return self.box(colour, size, T(*((lo[i] + hi[i]) / 2 for i in range(3))), **kwargs)

    def cyl(self, colour, r, depth, m=None, seg=10, r2=None, mat="plain", vary=0.05, caps=True, tile=None):
        """A cylinder or cone about its own centre, along Z. `r2` is the radius of its upper end."""
        before = set(self.bm.faces)
        bmesh.ops.create_cone(
            self.bm, cap_ends=caps, cap_tris=False, segments=seg,
            radius1=r, radius2=r if r2 is None else r2, depth=depth,
        )
        faces = self._new(before)
        self._place(self._verts(faces), faces, m)
        return self._done(faces, colour, vary, mat, tile, m, radius=max(r, r2 or 0))

    def rod(self, colour, a, c, r, seg=6, **kwargs):
        """A round bar from point a to point c."""
        return self.cyl(colour, r, (Vector(c) - Vector(a)).length, aim(a, c), seg=seg, **kwargs)

    def bar(self, colour, a, c, thick, tall=None, **kwargs):
        """A square bar from point a to point c."""
        return self.box(colour, (thick, tall or thick, (Vector(c) - Vector(a)).length), aim(a, c), **kwargs)

    def ball(self, colour, r, m=None, sub=1, jitter=0.0, mat="plain", vary=0.05, tile=None):
        """A faceted ball. Squash it with a scale in the matrix."""
        before = set(self.bm.faces)
        bmesh.ops.create_icosphere(self.bm, subdivisions=sub, radius=r)
        faces = self._new(before)
        verts = self._verts(faces)
        for v in verts:
            if jitter:
                v.co += Vector((random.uniform(-1, 1), random.uniform(-1, 1), random.uniform(-1, 1))) * jitter
        self._place(verts, faces, m)
        return self._done(faces, colour, vary, mat, tile, m, flat=True)

    def lathe(self, colour, profile, m=None, seg=10, mat="plain", vary=0.05, tile=None, caps=(True, True)):
        """Turns a profile of (radius, height) points about the Z axis: pots, mugs, shades, knobs.
        Trace the outside going up. To hollow the thing, carry on back down the inside."""
        rings = []
        for r, z in profile:
            if r < 1e-6:
                rings.append([self.bm.verts.new((0, 0, z))])
            else:
                rings.append([
                    self.bm.verts.new((r * math.cos(math.tau * k / seg), r * math.sin(math.tau * k / seg), z))
                    for k in range(seg)
                ])
        faces = []
        for lo, hi in zip(rings, rings[1:]):
            for k in range(seg):
                j = (k + 1) % seg
                if len(lo) == 1 and len(hi) == 1:
                    continue
                if len(lo) == 1:
                    faces.append(self.bm.faces.new((lo[0], hi[j], hi[k])))
                elif len(hi) == 1:
                    faces.append(self.bm.faces.new((lo[k], lo[j], hi[0])))
                else:
                    faces.append(self.bm.faces.new((lo[k], lo[j], hi[j], hi[k])))
        if caps[0] and len(rings[0]) > 1:
            faces.append(self.bm.faces.new(list(reversed(rings[0]))))
        if caps[1] and len(rings[-1]) > 1:
            faces.append(self.bm.faces.new(rings[-1]))
        self._place([v for one in rings for v in one], faces, m)
        return self._done(faces, colour, vary, mat, tile, m, radius=max(r for r, _ in profile))

    def tube(self, colour, points, r, seg=6, mat="plain", vary=0.05, radii=None, caps=True, tile=None):
        """A pipe swept along a line of points: handles, cables, tails, stems. `radii` gives each point its own."""
        points = [Vector(p) for p in points]
        rings, normal = [], None
        for i, p in enumerate(points):
            t = (points[min(i + 1, len(points) - 1)] - points[max(i - 1, 0)]).normalized()
            # Each ring is turned as little as possible from the one before, so the pipe does not twist.
            normal = t.orthogonal() if normal is None else normal - t * normal.dot(t)
            if normal.length < 1e-6:
                normal = t.orthogonal()
            normal.normalize()
            side = t.cross(normal)
            rr = radii[i] if radii else r
            rings.append([
                self.bm.verts.new(p + (normal * math.cos(math.tau * k / seg) + side * math.sin(math.tau * k / seg)) * rr)
                for k in range(seg)
            ])
        faces = []
        for lo, hi in zip(rings, rings[1:]):
            for k in range(seg):
                j = (k + 1) % seg
                faces.append(self.bm.faces.new((lo[k], lo[j], hi[j], hi[k])))
        if caps:
            faces.append(self.bm.faces.new(list(reversed(rings[0]))))
            faces.append(self.bm.faces.new(rings[-1]))
        return self._done(faces, colour, vary, mat, tile, None, flat=True)

    def prism(self, colour, outline, depth, m=None, mat="plain", vary=0.05, tile=None, bevel=0.0):
        """A flat outline of (x, y) points, anticlockwise, pushed up along Z by `depth`: letters, leaves, plates."""
        before = set(self.bm.faces)
        lo = [self.bm.verts.new((x, y, 0)) for x, y in outline]
        hi = [self.bm.verts.new((x, y, depth)) for x, y in outline]
        top = self.bm.faces.new(hi)
        self.bm.faces.new(list(reversed(lo)))
        for k in range(len(outline)):
            j = (k + 1) % len(outline)
            self.bm.faces.new((lo[k], lo[j], hi[j], hi[k]))
        if bevel:
            bmesh.ops.bevel(self.bm, geom=list(top.edges), offset=bevel, segments=1, affect="EDGES", profile=0.5)
        faces = self._new(before)
        self._place(self._verts(faces), faces, m)
        return self._done(faces, colour, vary, mat, tile, m, flat=True)

    def poly(self, colour, points, mat="plain", vary=0.03, tile=None, both=False):
        """One flat face through the points, seen from the side they run anticlockwise on.
        `both` adds a second, slightly darker face on the back, for thin things seen from either side."""
        face = self.bm.faces.new([self.bm.verts.new(p) for p in points])
        self._done([face], colour, vary, mat, tile, None, flat=True)
        if both:
            self.poly(shade(colour, 0.85), list(reversed(points)), mat, vary, tile)
        return face

    def finish(self, name):
        self.bm.normal_update()
        mesh = bpy.data.meshes.new(name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        for surface in (SURFACES if self.textured else SURFACES[:1]):
            mesh.materials.append(surface_material(surface))
        attr = mesh.color_attributes.get("Color")
        if attr:
            mesh.color_attributes.active_color = attr
            mesh.color_attributes.render_color_index = list(mesh.color_attributes).index(attr)
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.scene.collection.objects.link(obj)
        return obj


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


def arc(centre, radius, start, end, steps, plane="xz"):
    """Points along an arc, angles in degrees, in the XZ plane (seen from the front) or the XY plane (seen from above)."""
    points = []
    for i in range(steps + 1):
        a = math.radians(start + (end - start) * i / steps)
        u, v = math.cos(a) * radius, math.sin(a) * radius
        points.append(
            (centre[0] + u, centre[1], centre[2] + v) if plane == "xz" else (centre[0] + u, centre[1] + v, centre[2])
        )
    return points


def ring(radius, steps, start=0.0):
    """The corners of a regular polygon as (x, y), anticlockwise."""
    return [
        (math.cos(math.radians(start) + math.tau * i / steps) * radius, math.sin(math.radians(start) + math.tau * i / steps) * radius)
        for i in range(steps)
    ]


# The studio's colours. Ink, green and white are Kyurkchiev Group's own.
INK = C("#16191C")
INK_SOFT = C("#23282C")
GREEN = C("#1E9E5A")
WHITE = C("#F4F1E8")
CREAM = C("#E9DDC2")
OAK = C("#C8935A")
WALNUT = C("#7A5236")
DARK_WOOD = C("#4A3122")
STEEL = C("#3A3F45")
BRASS = C("#C9A24A")

# The outline of the studio's K: a bold grotesque capital, one unit tall, standing on y = 0.
K_OUTLINE = [
    (0, 0), (0.22, 0), (0.22, 0.33), (0.30, 0.42), (0.55, 0), (0.82, 0),
    (0.46, 0.58), (0.80, 1), (0.54, 1), (0.22, 0.60), (0.22, 1), (0, 1),
]
# Its full stop: a disc 0.22 across, sitting on the same line a little to the right.
K_DOT = (1.01, 0.11, 0.11)


def k_mark(b, m, colour=WHITE, dot=GREEN, depth=0.04):
    """The K and its green full stop, one unit tall in the XY plane of `m`, raised by `depth`."""
    b.prism(colour, K_OUTLINE, depth, m, vary=0.0)
    b.cyl(dot, K_DOT[2], depth, m @ T(K_DOT[0], K_DOT[1], depth / 2), seg=12, vary=0.0)


# =============================================================================
# The studio (/hire). Room units: four to a metre.
# =============================================================================

# Half the room's width and depth, and how tall its walls are. The scene code uses the same numbers.
ROOM_W, ROOM_D, ROOM_H = 22.0, 15.0, 15.0
# The hole in the back wall the window sits in: left, right, bottom, top.
WINDOW = (4.0, 19.0, 3.4, 11.6)


def build_studio():
    """The room itself: floor, three walls with panelling, and the window. The front wall and the
    ceiling are left off, like a doll's house, so the camera can see in."""
    b = B(textured=True)
    w, d, h, t = ROOM_W, ROOM_D, ROOM_H, 0.8
    wl, wr, wb, wt = WINDOW

    # The floor: a thick dark slab, boards on top.
    b.slab(C("#2A1C14"), (-w - t, -d, -1.5), (w + t, d + t, -0.1), mat="timber", vary=0.02)
    b.slab(C("#74503A"), (-w, -d, -0.1), (w, d, 0), mat="planks", vary=0.0)
    # A paler lip along the open front edge, so the cut through the floor reads as a cut.
    b.slab(C("#B98A5C"), (-w - t, -d - 0.25, -0.34), (w + t, -d, 0.02), mat="timber", vary=0.02, bevel=0.06)

    wall = C("#262C32")
    # The hole is cut a little bigger than the window, so its sides end up inside the frame. Cut to
    # the same size, each side of the hole lay in the very same plane as the inside of the frame,
    # and the two flickered through each other in jagged strips.
    g = 0.15
    walls = [
        ((-w - t, d, 0), (wl - g, d + t, h)), ((wr + g, d, 0), (w + t, d + t, h)),
        ((wl - g, d, 0), (wr + g, d + t, wb - g)), ((wl - g, d, wt + g), (wr + g, d + t, h)),
        ((-w - t, -d, 0), (-w, d, h)), ((w, -d, 0), (w + t, d, h)),
    ]
    for lo, hi in walls:
        b.slab(wall, lo, hi, mat="plaster", vary=0.015)
    # Paler caps on top of the walls, again to show where the room has been cut open.
    cap = C("#4A535B")
    b.slab(cap, (-w - t - 0.1, d - 0.1, h), (w + t + 0.1, d + t + 0.1, h + 0.3), vary=0.02)
    b.slab(cap, (-w - t - 0.1, -d, h), (-w + 0.1, d, h + 0.3), vary=0.02)
    b.slab(cap, (w - 0.1, -d, h), (w + t + 0.1, d, h + 0.3), vary=0.02)
    b.slab(cap, (-w - t - 0.1, -d - 0.12, 0), (-w + 0.02, -d, h + 0.3), vary=0.02)
    b.slab(cap, (w - 0.02, -d - 0.12, 0), (w + t + 0.1, -d, h + 0.3), vary=0.02)

    # Panelling on the lower walls: a board, upright battens, a skirting, and a green rail on top.
    panel, batten, skirting = C("#2F363D"), C("#3A434B"), C("#3B2A20")
    rail_z = 4.0

    def run(x0, y0, x1, y1, out):
        """Panelling along one stretch of wall. `out` is the way into the room: (x, y)."""
        along = Vector((x1 - x0, y1 - y0, 0))
        length = along.length
        along.normalize()
        o = Vector((out[0], out[1], 0))
        mid = Vector(((x0 + x1) / 2, (y0 + y1) / 2, 0))
        frame = Matrix((
            (along.x, o.x, 0, 0), (along.y, o.y, 0, 0), (0, 0, 1, 0), (0, 0, 0, 1),
        ))
        # The frame is mirrored for two of the three walls. box() turns its faces back the right way.
        def piece(colour, thick, lo_z, hi_z, s0=0.0, s1=length, **kw):
            centre = mid + along * ((s0 + s1) / 2 - length / 2) + o * (thick / 2) + Vector((0, 0, (lo_z + hi_z) / 2))
            b.box(colour, (s1 - s0, thick, hi_z - lo_z), Matrix.Translation(centre) @ frame, **kw)
        piece(panel, 0.1, 0.9, rail_z, vary=0.02)
        piece(skirting, 0.22, 0, 0.9, mat="timber", vary=0.03, bevel=0.05)
        piece(GREEN, 0.2, rail_z, rail_z + 0.2, vary=0.02, bevel=0.04)
        count = max(1, round(length / 2.3))
        for i in range(count + 1):
            s = min(length - 0.09, max(0.09, length * i / count))
            piece(batten, 0.17, 0.9, rail_z, s - 0.08, s + 0.08, vary=0.03)

    run(-w, d, wl - 0.45, d, (0, -1))
    run(wr + 0.45, d, w, d, (0, -1))
    run(-w, -d, -w, d, (1, 0))
    run(w, d, w, -d, (-1, 0))

    # The window: a white frame with glazing bars, a deep wooden sill and a blind rolled most of the way up.
    frame = C("#E8E4D8")
    f = 0.5
    for lo, hi in (
        ((wl - f, d - 0.2, wb - f), (wl, d + t + 0.15, wt + f)), ((wr, d - 0.2, wb - f), (wr + f, d + t + 0.15, wt + f)),
        ((wl, d - 0.2, wt), (wr, d + t + 0.15, wt + f)), ((wl, d - 0.2, wb - f), (wr, d + t + 0.15, wb)),
    ):
        b.slab(frame, lo, hi, vary=0.03, bevel=0.07)
    for x in (wl + (wr - wl) / 3, wl + (wr - wl) * 2 / 3):
        b.slab(frame, (x - 0.13, d + 0.2, wb), (x + 0.13, d + 0.5, wt), vary=0.03)
    b.slab(frame, (wl, d + 0.2, 8.6), (wr, d + 0.5, 8.84), vary=0.03)
    b.slab(C("#B98A5C"), (wl - 0.8, d - 1.1, wb - f - 0.28), (wr + 0.8, d + 0.1, wb - f), mat="timber", vary=0.03, bevel=0.08)
    b.slab(C("#D9CDB0"), (wl + 0.1, d + 0.02, wt - 1.3), (wr - 0.1, d + 0.12, wt), mat="cloth", vary=0.02)
    b.cyl(C("#B98A5C"), 0.2, wr - wl - 0.1, T((wl + wr) / 2, d + 0.05, wt - 1.3) @ R("Y", 90), seg=8, mat="timber", vary=0.03)
    b.rod(C("#D9CDB0"), ((wl + wr) / 2, d - 0.05, wt - 1.4), ((wl + wr) / 2, d - 0.05, wt - 2.3), 0.03, seg=4)
    b.ball(BRASS, 0.12, T((wl + wr) / 2, d - 0.05, wt - 2.4), sub=1)
    return b.finish("studio")


def build_office_desk():
    """The desk under the K: an oak top on a black steel frame, a drawer unit, a riser for the screens."""
    b = B(textured=True)
    wide, deep, high = 11.0, 4.6, 3.0
    oak = C("#C99A64")
    b.box(oak, (wide, deep, 0.26), T(z=high - 0.13), bevel=0.06, mat="planks", vary=0.02, tile=3.2)
    # A dark edge band under the top makes it look thinner and lighter than it is.
    b.box(C("#5B3F2B"), (wide - 0.3, deep - 0.3, 0.1), T(z=high - 0.31), mat="timber", vary=0.02)
    # Frame: two loop legs joined by a rail at the back.
    for x in (-wide / 2 + 0.55, wide / 2 - 0.55):
        for y in (-deep / 2 + 0.4, deep / 2 - 0.4):
            b.box(STEEL, (0.22, 0.22, high - 0.36), T(x, y, (high - 0.36) / 2), bevel=0.03)
            b.cyl(C("#1A1C1F"), 0.16, 0.08, T(x, y, 0.04), seg=8)
        b.box(STEEL, (0.2, deep - 0.8, 0.2), T(x, 0, 0.35), bevel=0.03)
        b.box(STEEL, (0.2, deep - 0.8, 0.2), T(x, 0, high - 0.46), bevel=0.03)
    b.box(STEEL, (wide - 1.1, 0.16, 0.9), T(0, deep / 2 - 0.4, high - 1.1), bevel=0.03)
    # Drawer unit hanging under the right-hand end.
    ux, uw, uh = wide / 2 - 2.1, 2.5, 2.2
    b.box(C("#E6E0D2"), (uw, deep - 0.9, uh), T(ux, 0.1, high - 0.36 - uh / 2), bevel=0.06, vary=0.02)
    for i in range(3):
        z = high - 0.36 - 0.42 - i * 0.7
        b.box(C("#F2EDE0"), (uw - 0.3, 0.08, 0.6), T(ux, -deep / 2 + 0.52, z), bevel=0.03, vary=0.02)
        b.box(GREEN, (0.7, 0.1, 0.09), T(ux, -deep / 2 + 0.44, z + 0.14), bevel=0.02, vary=0.0)
    # A riser at the back for the screens, with a notebook slid underneath.
    rz = high + 0.45
    b.box(shade(oak, 0.9), (6.4, 1.5, 0.14), T(-1.3, deep / 2 - 1.0, rz), bevel=0.04, mat="planks", vary=0.02, tile=3.2)
    for x in (-4.3, 1.7):
        b.box(shade(oak, 0.8), (0.16, 1.3, 0.4), T(x, deep / 2 - 1.0, high + 0.2), mat="timber", vary=0.02)
    b.box(C("#2B3A4A"), (1.5, 1.0, 0.12), T(-3.0, deep / 2 - 1.0, high + 0.06) @ R("Z", 6), bevel=0.02)
    b.box(C("#E9DDC2"), (1.4, 0.94, 0.08), T(-3.0, deep / 2 - 1.0, high + 0.15) @ R("Z", -4), bevel=0.02)
    # A hole for the cables, and the cables themselves, falling behind the desk.
    b.cyl(C("#1A1C1F"), 0.2, 0.03, T(2.4, deep / 2 - 0.6, high + 0.012), seg=10)
    b.tube(C("#1A1C1F"), [(2.4, deep / 2 - 0.6, high), (2.5, deep / 2 - 0.3, high - 1.0), (2.2, deep / 2 - 0.15, 1.2), (2.7, deep / 2 - 0.1, 0.1)], 0.05, seg=4)
    return b.finish("office_desk")


def build_monitor():
    """A screen on a stand. The picture on it is added by the scene, so this is only the casing.
    The glass is 3.5 wide and 2.0 tall, centred 1.95 above the foot, on the face at y = -0.12."""
    b = B()
    case = C("#22262B")
    b.box(STEEL, (1.5, 1.0, 0.09), T(0, 0.15, 0.045), bevel=0.04)
    b.bar(STEEL, (0, 0.35, 0.05), (0, 0.22, 1.5), 0.26, 0.12, bevel=0.03)
    b.box(STEEL, (0.5, 0.2, 0.5), T(0, 0.2, 1.6), bevel=0.05)
    b.box(case, (3.8, 0.2, 2.34), T(0, 0, 1.9), bevel=0.06, vary=0.02)
    # A thicker middle on the back, where the electronics would be.
    b.box(shade(case, 0.85), (2.4, 0.2, 1.4), T(0, 0.16, 1.9), bevel=0.08, vary=0.02)
    # The black glass, set a hair into the casing, and a power light.
    b.box(C("#0B0E11"), (3.56, 0.04, 2.06), T(0, -0.09, 1.95), vary=0.0)
    b.cyl(GREEN, 0.035, 0.03, T(1.55, -0.1, 0.84) @ R("X", 90), seg=6, vary=0.0)
    return b.finish("monitor")


def build_keyboard():
    """A small keyboard: a wedge of a base and four rows of keys."""
    b = B()
    tilt = R("X", 5)
    b.box(C("#D8D2C4"), (2.5, 0.92, 0.1), T(z=0.07) @ tilt, bevel=0.035, vary=0.02)
    keys = [C("#F4F1E8"), C("#F4F1E8"), C("#F4F1E8"), C("#E9E4D6")]
    for row in range(4):
        y = 0.3 - row * 0.2
        if row == 3:
            # The bottom row: a space bar between two pairs of keys.
            spans = [(-1.12, 0.17), (-0.92, 0.17), (0, 1.3), (0.92, 0.17), (1.12, 0.17)]
        else:
            spans = [(-1.12 + i * 0.204, 0.17) for i in range(12)]
        for x, width in spans:
            green = row == 0 and x > 1.0
            b.box(GREEN if green else random.choice(keys), (width, 0.16, 0.06), T(x, y, 0.15) @ tilt, vary=0.02)
    return b.finish("keyboard")


def build_mouse():
    b = B()
    b.ball(C("#E9E4D6"), 0.3, T(z=0.02) @ S(0.75, 1.15, 0.5), sub=2, vary=0.03)
    b.box(C("#22262B"), (0.05, 0.16, 0.05), T(0, -0.16, 0.15), vary=0.0)
    # Sliced off flat underneath, so it sits on the desk rather than sinking into it.
    bmesh.ops.bisect_plane(b.bm, geom=b.bm.verts[:] + b.bm.edges[:] + b.bm.faces[:], plane_co=(0, 0, 0), plane_no=(0, 0, 1), clear_inner=True)
    return b.finish("mouse")


def build_chair_base():
    """The part of the office chair that stays put: five feet on castors and the gas column."""
    b = B()
    black = C("#1E2125")
    for i in range(5):
        a = math.tau * i / 5 + 0.3
        tip = (math.cos(a) * 1.25, math.sin(a) * 1.25, 0.3)
        b.bar(black, (0, 0, 0.5), tip, 0.2, 0.14, bevel=0.03)
        b.cyl(C("#0F1113"), 0.16, 0.14, T(tip[0], tip[1], 0.16) @ R("Z", math.degrees(a)) @ R("X", 90), seg=8)
        b.cyl(STEEL, 0.05, 0.14, T(tip[0], tip[1], 0.3), seg=6)
    b.cyl(black, 0.26, 0.3, T(z=0.5), seg=8, r2=0.2)
    b.cyl(C("#8C9299"), 0.1, 1.1, T(z=1.15), seg=8)
    b.cyl(black, 0.17, 0.5, T(z=0.85), seg=8)
    return b.finish("chair_base")


def build_chair_seat():
    """The part that spins: seat, back and arms. Its origin is on the column, at floor level."""
    b = B(textured=True)
    black, cloth = C("#1E2125"), C("#1E9E5A")
    b.box(black, (1.2, 1.2, 0.22), T(z=1.72), bevel=0.06)
    b.box(black, (2.25, 2.15, 0.16), T(0, 0, 1.9), bevel=0.07)
    b.box(cloth, (2.1, 2.0, 0.34), T(0, -0.02, 2.12), bevel=0.14, mat="cloth", vary=0.03)
    # The back: a spine rising from under the seat, a shell, a cushion and a lumbar pad.
    b.tube(black, [(0, 0.5, 1.75), (0, 1.25, 1.8), (0, 1.42, 2.6), (0, 1.3, 3.6)], 0.13, seg=5)
    lean = T(0, 1.12, 3.5) @ R("X", -8)
    b.box(black, (2.0, 0.16, 2.3), lean, bevel=0.07, top=(0.82, 1))
    b.box(cloth, (1.84, 0.2, 2.1), lean @ T(0, -0.13, 0), bevel=0.09, mat="cloth", vary=0.03, top=(0.82, 1))
    b.box(cloth, (1.1, 0.24, 0.6), lean @ T(0, -0.1, 1.5), bevel=0.1, mat="cloth", vary=0.03)
    b.box(shade(cloth, 0.82), (1.5, 0.12, 0.5), lean @ T(0, -0.25, -0.55), bevel=0.05, mat="cloth", vary=0.02)
    for side in (-1, 1):
        x = side * 1.2
        b.tube(black, [(x * 0.9, 0.35, 1.85), (x, 0.35, 2.1), (x, 0.3, 2.75)], 0.08, seg=5)
        b.box(black, (0.3, 1.3, 0.14), T(x, 0.05, 2.8), bevel=0.05)
    b.cyl(black, 0.05, 0.5, T(0.75, 0.2, 1.72) @ R("Y", 90), seg=5)
    return b.finish("chair_seat")


BOOK_COLOURS = ["#1E9E5A", "#E9DDC2", "#C96A3F", "#E2B23C", "#2F6F7A", "#23282C", "#B8433A", "#6C7C8C", "#F4F1E8", "#14532F"]


def book_row(b, x0, x1, y, z, lean_last=True):
    """Fills a stretch of shelf with books standing on their ends. `y` is the front edge they line up near."""
    x = x0
    while x < x1 - 0.2:
        width = random.uniform(0.2, 0.42)
        height = random.uniform(1.05, 1.62)
        depth = random.uniform(0.95, 1.2)
        colour = C(random.choice(BOOK_COLOURS))
        last = x + width + 0.35 > x1
        m = T(x + width / 2, y + depth / 2 + random.uniform(0, 0.1), z + height / 2)
        if last and lean_last:
            # The last book of a row slumps against its neighbour.
            m = T(x + width / 2 + 0.16, y + depth / 2, z + height / 2 - 0.02) @ R("Y", -11)
        b.box(colour, (width, depth, height), m, bevel=0.03, vary=0.04)
        # A paler label across the spine, and a thin band near the foot.
        b.box(shade(colour, 1.6) if sum(colour[:3]) < 0.6 else shade(colour, 0.55), (width * 0.7, 0.03, height * 0.22), m @ T(0, -depth / 2, height * 0.16), vary=0.0)
        b.box(shade(colour, 0.7), (width + 0.005, 0.03, 0.05), m @ T(0, -depth / 2, -height * 0.32), vary=0.0)
        x += width + 0.02


# Where the loose book stands on the shelf, for the scene: (x, y, z) of the middle of its foot.
BOOK_GAP = (1.55, -0.12, 4.62)


def build_shelf():
    """A tall bookcase: five shelves of books and bits, with one gap left for a book the scene adds."""
    b = B(textured=True)
    wide, deep, high = 6.0, 1.7, 10.4
    wood, back = C("#9A6A44"), C("#3A2A20")
    for x in (-wide / 2 + 0.11, wide / 2 - 0.11):
        b.box(wood, (0.22, deep, high), T(x, 0, high / 2), bevel=0.04, mat="timber", vary=0.03)
    b.box(wood, (wide + 0.3, deep + 0.15, 0.24), T(0, -0.03, high + 0.06), bevel=0.06, mat="timber", vary=0.03)
    b.box(shade(wood, 0.8), (wide - 0.3, deep - 0.2, 0.5), T(0, 0.05, 0.25), mat="timber", vary=0.03)
    b.box(back, (wide - 0.3, 0.1, high - 0.4), T(0, deep / 2 - 0.05, high / 2), mat="planks", vary=0.02, tile=2.6)
    levels = [0.5, 2.5, 4.5, 6.5, 8.5]
    for z in levels:
        b.box(wood, (wide - 0.4, deep - 0.08, 0.16), T(0, 0, z + 0.04), bevel=0.03, mat="timber", vary=0.03)
    front, left, right = -deep / 2 + 0.22, -wide / 2 + 0.3, wide / 2 - 0.3
    top = lambda i: levels[i] + 0.12

    # Bottom shelf: two fabric boxes with leather pulls.
    for x, colour in ((-1.45, "#D9CDB0"), (1.45, "#2F6F7A")):
        b.box(C(colour), (2.5, 1.3, 1.5), T(x, 0, top(0) + 0.75), bevel=0.08, mat="cloth", vary=0.03)
        b.box(C("#7A5236"), (0.7, 0.05, 0.2), T(x, -0.67, top(0) + 1.05), bevel=0.03)
        b.box(C("#F4F1E8"), (0.8, 0.03, 0.34), T(x, -0.66, top(0) + 0.5), vary=0.0)
    # Second shelf: books right across.
    book_row(b, left, right, front, top(1))
    # Third shelf: books, then the gap for the loose book, then a small stack lying down with a pot plant on it.
    book_row(b, left, BOOK_GAP[0] - 0.24, front, top(2), lean_last=False)
    sx = 2.25
    for i, (colour, width) in enumerate((("#23282C", 1.25), ("#E2B23C", 1.1), ("#E9DDC2", 1.2))):
        b.box(C(colour), (width, 1.05, 0.24), T(sx, 0, top(2) + 0.12 + i * 0.25) @ R("Z", (-6, 5, -3)[i]), bevel=0.03, vary=0.03)
    b.lathe(C("#F4F1E8"), [(0.26, 0), (0.34, 0.42), (0.3, 0.42), (0.26, 0.36)], T(sx, 0, top(2) + 0.75), seg=8, vary=0.03)
    for i in range(6):
        a = math.tau * i / 6
        b.ball(C("#2E9E62"), 0.2, T(sx + math.cos(a) * 0.16, math.sin(a) * 0.16, top(2) + 1.28 + (i % 2) * 0.12) @ S(0.7, 0.7, 1.5), sub=1, vary=0.12)
    # Fourth shelf: books, a trophy and a little green K. block.
    book_row(b, left, 0.2, front, top(3))
    tz = top(3)
    b.lathe(BRASS, [(0.34, 0), (0.34, 0.1), (0.1, 0.2), (0.08, 0.55), (0.2, 0.7), (0.36, 1.2), (0.3, 1.2), (0.16, 0.76), (0, 0.72)], T(1.1, 0, tz), seg=8, vary=0.06)
    for side in (-1, 1):
        b.tube(BRASS, [(1.1 + side * 0.3, 0, tz + 1.1), (1.1 + side * 0.55, 0, tz + 1.0), (1.1 + side * 0.5, 0, tz + 0.8), (1.1 + side * 0.22, 0, tz + 0.72)], 0.035, seg=4)
    b.box(INK, (1.0, 0.5, 1.0), T(2.2, 0, tz + 0.5), bevel=0.06, vary=0.02)
    k_mark(b, T(1.9, -0.25, tz + 0.2) @ R("X", 90) @ S(0.6, 0.6, 1), depth=0.03)
    # Top shelf: a row of files and a camera.
    for i in range(4):
        colour = (GREEN, CREAM, INK_SOFT, CREAM)[i]
        b.box(colour, (0.5, 1.15, 1.55), T(left + 0.4 + i * 0.56, 0, top(4) + 0.78), bevel=0.04, vary=0.03)
        b.cyl(C("#F4F1E8"), 0.1, 0.03, T(left + 0.4 + i * 0.56, -0.585, top(4) + 0.4) @ R("X", 90), seg=8, vary=0.0)
        b.box(C("#F4F1E8"), (0.3, 0.03, 0.5), T(left + 0.4 + i * 0.56, -0.585, top(4) + 1.05), vary=0.0)
    cx = 1.5
    b.box(C("#2A2D31"), (1.1, 0.5, 0.66), T(cx, 0, top(4) + 0.33), bevel=0.06)
    b.cyl(C("#17191B"), 0.25, 0.4, T(cx + 0.1, -0.36, top(4) + 0.33) @ R("X", 90), seg=10)
    b.cyl(C("#6C8CA8"), 0.17, 0.03, T(cx + 0.1, -0.57, top(4) + 0.33) @ R("X", 90), seg=10, vary=0.0)
    b.box(C("#C8C2B4"), (0.3, 0.3, 0.1), T(cx - 0.3, 0, top(4) + 0.7), bevel=0.02)
    # On top: a trailing plant in a pot and a rolled-up poster.
    pz = high + 0.18
    b.lathe(C("#C96A3F"), [(0.4, 0), (0.55, 0.75), (0.6, 0.75), (0.6, 0.88), (0.48, 0.88), (0.44, 0.7), (0, 0.7)], T(-1.9, 0, pz), seg=9, vary=0.04)
    for i in range(9):
        a = math.tau * i / 9 + 0.2
        reach = 0.55 + (i % 3) * 0.16
        drop = 0.5 + (i % 4) * 0.5
        pts = [(-1.9, 0, pz + 0.8), (-1.9 + math.cos(a) * reach * 0.6, math.sin(a) * reach * 0.6 - 0.1, pz + 1.15),
               (-1.9 + math.cos(a) * reach, math.sin(a) * reach - 0.2, pz + 0.7 - drop * 0.3), (-1.9 + math.cos(a) * reach * 1.1, math.sin(a) * reach - 0.3, pz + 0.3 - drop)]
        b.tube(C("#2E9E62"), pts, 0.035, seg=3, vary=0.1)
        for p in pts[1:]:
            b.ball(C("#3DB873"), 0.17, T(*p) @ S(1, 1, 0.55), sub=1, vary=0.14)
    b.cyl(C("#E9DDC2"), 0.2, 2.6, T(1.2, 0.1, pz + 0.2) @ R("Y", 90), seg=8, vary=0.03)
    b.cyl(GREEN, 0.21, 0.16, T(1.2, 0.1, pz + 0.2) @ R("Y", 90), seg=8, vary=0.0)
    return b.finish("shelf")


def build_book():
    """The one loose book on the shelf. Its origin is the middle of its foot, its spine faces -Y."""
    b = B()
    colour = C("#B8433A")
    for x in (-0.19, 0.19):
        b.box(colour, (0.05, 1.1, 1.5), T(x, 0, 0.75), bevel=0.015, vary=0.03)
    b.box(colour, (0.43, 0.06, 1.5), T(0, -0.55, 0.75), bevel=0.02, vary=0.03)
    b.box(C("#F4F1E8"), (0.32, 1.0, 1.4), T(0, 0.03, 0.75), vary=0.03)
    b.box(BRASS, (0.3, 0.02, 0.3), T(0, -0.585, 1.0), vary=0.0)
    b.box(BRASS, (0.44, 0.02, 0.05), T(0, -0.585, 0.3), vary=0.0)
    return b.finish("book")


def chalk_line(b, points, colour, y=-0.02, thick=0.07):
    """A chalk stroke through (x, z) points on the board's face."""
    for (x0, z0), (x1, z1) in zip(points, points[1:]):
        length = math.hypot(x1 - x0, z1 - z0)
        # A turn about Y by a positive angle swings +X towards -Z, hence the minus.
        turn = R("Y", -math.degrees(math.atan2(z1 - z0, x1 - x0)))
        b.box(colour, (length + thick * 0.6, 0.02, thick), T((x0 + x1) / 2, y, (z0 + z1) / 2) @ turn, vary=0.12)


# The blackboard's slate: how wide and tall it is, and how high its middle hangs. Shared with the scene.
BOARD = (17.0, 11.0, 7.6)


def build_board():
    """The blackboard wall. Its slate is the page the studio's list is written on, so the middle is
    left clean and the chalk drawings keep to the corners. It faces -Y and its origin is on the floor."""
    b = B(textured=True)
    wide, tall, mid = BOARD
    lo, hi = mid - tall / 2, mid + tall / 2
    b.box(C("#12201B"), (wide, 0.2, tall), T(0, 0.1, mid), mat="plaster", vary=0.0, tile=9.0)
    oak = C("#B98A5C")
    for x in (-wide / 2 - 0.25, wide / 2 + 0.25):
        b.box(oak, (0.5, 0.42, tall + 1.0), T(x, 0.05, mid), bevel=0.07, mat="timber", vary=0.03)
    for z in (lo - 0.25, hi + 0.25):
        b.box(oak, (wide, 0.42, 0.5), T(0, 0.05, z), bevel=0.07, mat="timber", vary=0.03)
    # The ledge, with chalks, a rubber and a little heap of dust.
    b.box(oak, (wide * 0.6, 0.75, 0.16), T(0, -0.35, lo - 0.3), bevel=0.05, mat="timber", vary=0.03)
    for i, colour in enumerate(("#F4F1E8", "#1E9E5A", "#E2B23C", "#F4F1E8")):
        b.cyl(C(colour), 0.07, 0.55 - i * 0.07, T(-3.2 + i * 0.75, -0.4, lo - 0.15) @ R("Z", (12, -20, 5, 80)[i]) @ R("Y", 90), seg=6, vary=0.04)
    b.box(C("#7A5236"), (1.1, 0.42, 0.2), T(2.8, -0.38, lo - 0.02) @ R("Z", -8), bevel=0.04, mat="timber")
    b.box(C("#3A4148"), (1.1, 0.42, 0.14), T(2.8, -0.38, lo - 0.17) @ R("Z", -8), vary=0.04)

    chalk, faint = C("#75847E"), C("#4C5B55")
    # Top left: the K. itself, chalked in.
    k_mark(b, T(-wide / 2 + 0.9, 0, hi - 2.5) @ R("X", 90) @ S(1.7, 1.7, 1), colour=chalk, depth=0.02)
    # Top right: a web page in outline.
    x0, x1, z0, z1 = wide / 2 - 4.4, wide / 2 - 0.9, hi - 3.2, hi - 0.8
    chalk_line(b, [(x0, z0), (x1, z0), (x1, z1), (x0, z1), (x0, z0)], chalk)
    chalk_line(b, [(x0, z1 - 0.45), (x1, z1 - 0.45)], chalk)
    for i in range(3):
        cx = x0 + 0.35 + i * 1.08
        chalk_line(b, [(cx, z0 + 0.3), (cx + 0.8, z0 + 0.3), (cx + 0.8, z0 + 1.1), (cx, z0 + 1.1), (cx, z0 + 0.3)], faint, thick=0.05)
    chalk_line(b, [(x0 + 0.35, z1 - 0.85), (x0 + 2.2, z1 - 0.85)], faint)
    for i in range(3):
        b.cyl(chalk, 0.07, 0.02, T(x0 + 0.25 + i * 0.25, -0.02, z1 - 0.22) @ R("X", 90), seg=6)
    # Bottom right: the mountain, with a sun behind it.
    mx, mz = wide / 2 - 4.6, lo + 0.7
    chalk_line(b, [(mx, mz), (mx + 1.1, mz + 1.6), (mx + 1.5, mz + 1.1), (mx + 2.2, mz + 2.3), (mx + 3.7, mz)], chalk)
    chalk_line(b, [(mx + 1.85, mz + 1.75), (mx + 2.1, mz + 1.55), (mx + 2.3, mz + 1.8), (mx + 2.55, mz + 1.6)], faint, thick=0.05)
    sun = [(mx + 0.5 + math.cos(math.tau * i / 10) * 0.42, mz + 2.4 + math.sin(math.tau * i / 10) * 0.42) for i in range(11)]
    chalk_line(b, sun, C("#8A7B3E"), thick=0.06)
    # Bottom left: three boxes joined by arrows, a plan of sorts.
    fx, fz = -wide / 2 + 0.9, lo + 1.0
    for i in range(3):
        bx = fx + i * 1.6
        chalk_line(b, [(bx, fz), (bx + 1.0, fz), (bx + 1.0, fz + 0.7), (bx, fz + 0.7), (bx, fz)], chalk if i < 2 else C("#2C7D52"))
        if i < 2:
            chalk_line(b, [(bx + 1.1, fz + 0.35), (bx + 1.5, fz + 0.35)], faint, thick=0.05)
            chalk_line(b, [(bx + 1.36, fz + 0.48), (bx + 1.5, fz + 0.35), (bx + 1.36, fz + 0.22)], faint, thick=0.05)
    return b.finish("board")


def build_sofa():
    """A two-seater, facing -Y: a low wooden frame, fat cushions and a couple of scatter cushions."""
    b = B(textured=True)
    wide, deep = 9.4, 3.9
    green, wood = C("#1F7A4A"), C("#9A6A44")
    for x in (-wide / 2 + 0.6, wide / 2 - 0.6):
        for y in (-deep / 2 + 0.5, deep / 2 - 0.5):
            b.cyl(wood, 0.13, 0.6, T(x, y, 0.3), seg=6, r2=0.2, mat="timber")
    b.box(wood, (wide, deep, 0.3), T(0, 0, 0.72), bevel=0.08, mat="timber", vary=0.03)
    b.box(shade(green, 0.8), (wide - 0.2, deep - 0.2, 0.7), T(0, 0, 1.2), bevel=0.12, mat="cloth", vary=0.02)
    # Arms, with a rolled top.
    for side in (-1, 1):
        x = side * (wide / 2 - 0.55)
        b.box(green, (1.1, deep - 0.1, 1.9), T(x, 0, 1.9), bevel=0.3, mat="cloth", vary=0.03)
        b.cyl(shade(green, 1.1), 0.5, deep - 0.3, T(x, 0, 2.85) @ R("X", 90), seg=8, mat="cloth", vary=0.03)
    # The back, then two seat cushions and two back cushions that do not quite line up.
    b.box(green, (wide - 1.8, 0.9, 2.9), T(0, deep / 2 - 0.5, 2.4) @ R("X", -6), bevel=0.25, mat="cloth", vary=0.03)
    seat = (wide - 2.2) / 2
    for i, side in enumerate((-1, 1)):
        x = side * (seat / 2 + 0.03)
        b.box(shade(green, 1.12), (seat - 0.08, deep - 1.3, 0.7), T(x, -0.4, 1.88) @ R("Y", side * 1.5), bevel=0.2, mat="cloth", vary=0.03)
        b.box(shade(green, 1.05), (seat - 0.2, 0.75, 1.75), T(x, deep / 2 - 1.15, 2.95) @ R("X", -11) @ R("Y", side * -2), bevel=0.24, mat="cloth", vary=0.03)
    # Scatter cushions and a folded throw over one arm.
    b.box(C("#E9DDC2"), (1.5, 0.5, 1.5), T(-2.5, deep / 2 - 1.75, 2.95) @ R("X", -22) @ R("Y", 14), bevel=0.2, mat="cloth", vary=0.03)
    b.box(C("#E2B23C"), (1.3, 0.45, 1.3), T(-1.5, deep / 2 - 2.0, 2.8) @ R("X", -30) @ R("Y", -10), bevel=0.18, mat="cloth", vary=0.03)
    throw = C("#C96A3F")
    b.box(throw, (1.3, 1.9, 0.14), T(wide / 2 - 0.55, -0.3, 3.4), bevel=0.05, mat="cloth", vary=0.03)
    b.box(throw, (0.14, 1.9, 1.0), T(wide / 2 + 0.03, -0.3, 2.92), bevel=0.05, mat="cloth", vary=0.03)
    for i in range(5):
        b.box(CREAM, (0.1, 0.16, 0.26), T(wide / 2 + 0.04, -1.1 + i * 0.4, 2.3), vary=0.05)
    return b.finish("sofa")


def build_rug():
    """A woven rug: ink, with a green border, a cream line and a fringe at both short ends. Dark on
    purpose: the page's white words stand on it."""
    b = B(textured=True)
    wide, deep = 11.0, 7.4
    b.box(GREEN, (wide, deep, 0.07), T(z=0.035), mat="cloth", vary=0.02)
    b.box(CREAM, (wide - 1.0, deep - 1.0, 0.03), T(z=0.08), mat="cloth", vary=0.02)
    b.box(C("#2B3238"), (wide - 1.5, deep - 1.5, 0.02), T(z=0.1), mat="cloth", vary=0.02)
    # A row of diamonds down the middle.
    for i in range(5):
        b.box((GREEN, C("#E2B23C"), CREAM)[i % 3], (0.9, 0.9, 0.02), T(-3.2 + i * 1.6, 0, 0.12) @ R("Z", 45), mat="cloth", vary=0.02)
    for side in (-1, 1):
        for i in range(19):
            y = -deep / 2 + 0.2 + i * (deep - 0.4) / 18
            b.box(CREAM, (0.5, 0.1, 0.04), T(side * (wide / 2 + 0.22), y, 0.03) @ R("Z", random.uniform(-14, 14)), vary=0.08)
    return b.finish("rug")


def build_table():
    """A low round table on three splayed legs, with magazines and a coaster on it."""
    b = B(textured=True)
    top, wood = 1.5, C("#C99A64")
    b.lathe(wood, [(1.7, top - 0.2), (1.95, top - 0.12), (1.95, top), (0, top)], seg=14, mat="planks", vary=0.02, tile=2.6)
    b.cyl(shade(wood, 0.75), 1.1, 0.12, T(z=0.62), seg=12, mat="timber", vary=0.03)
    for i in range(3):
        a = math.tau * i / 3 + 0.5
        b.rod(shade(wood, 0.85), (math.cos(a) * 0.9, math.sin(a) * 0.9, top - 0.18), (math.cos(a) * 1.5, math.sin(a) * 1.5, 0), 0.11, seg=6, mat="timber")
    b.box(C("#E9DDC2"), (1.5, 1.1, 0.06), T(-0.5, 0.35, top + 0.03) @ R("Z", 18), bevel=0.01, vary=0.02)
    b.box(GREEN, (1.4, 1.05, 0.06), T(-0.45, 0.3, top + 0.09) @ R("Z", -9), bevel=0.01, vary=0.02)
    b.box(C("#F4F1E8"), (0.7, 0.16, 0.02), T(-0.45, 0.5, top + 0.125) @ R("Z", -9), vary=0.0)
    b.cyl(C("#7A5236"), 0.42, 0.05, T(0.75, -0.55, top + 0.025), seg=10)
    return b.finish("table")


# Where the floor lamp's bulb is, measured from its foot, for the scene's light.
FLOOR_LAMP_BULB = (0.0, -2.3, 7.5)


def build_floor_lamp():
    """An arc lamp that leans out over the sofa: a heavy foot, a brass pole and a fabric shade."""
    b = B(textured=True)
    b.lathe(C("#23282C"), [(1.1, 0), (1.1, 0.16), (0.9, 0.3), (0.2, 0.36), (0.12, 0.6), (0, 0.6)], seg=12, vary=0.03)
    pole = [(0, 0, 0.5), (0, 0.05, 5.0), (0, -0.2, 7.6), (0, -0.9, 9.0), (0, -1.8, 9.2), (0, -2.3, 8.75)]
    b.tube(BRASS, pole, 0.08, seg=6, vary=0.04)
    bx, by, bz = FLOOR_LAMP_BULB
    b.cyl(BRASS, 0.14, 0.4, T(bx, by, bz + 1.1), seg=6)
    b.lathe(C("#E9DDC2"), [(0.75, 0.75), (1.35, -0.75), (1.28, -0.75), (0.7, 0.68)], T(bx, by, bz + 0.3), seg=12, mat="cloth", vary=0.02, caps=(False, False))
    b.cyl(C("#E9DDC2"), 0.75, 0.04, T(bx, by, bz + 1.04), seg=12, mat="cloth", vary=0.02)
    for z in (bz - 0.42, bz + 1.02):
        b.lathe(BRASS, [((1.33 if z < bz else 0.76), 0), ((1.36 if z < bz else 0.79), 0.06)], T(bx, by, z), seg=12, caps=(False, False))
    # The pull cord.
    b.rod(BRASS, (bx + 0.5, by, bz + 0.2), (bx + 0.5, by, bz - 1.2), 0.02, seg=4)
    b.ball(BRASS, 0.09, T(bx + 0.5, by, bz - 1.25))
    return b.finish("floor_lamp")


def build_pendant():
    """A hanging lamp with a green enamel shade. Its origin is the bulb, and the flex runs up out of sight."""
    b = B()
    b.lathe(GREEN, [(1.5, -0.3), (1.35, 0.3), (0.8, 0.85), (0.3, 1.05), (0.26, 1.3)], seg=14, vary=0.04, caps=(False, False))
    # The inside is painted white, as enamel shades are, so it throws the light down.
    b.lathe(C("#F4F1E8"), [(0.24, 1.28), (0.28, 1.02), (0.76, 0.82), (1.3, 0.28), (1.45, -0.3)], seg=14, vary=0.02, caps=(False, False))
    b.lathe(GREEN, [(1.45, -0.3), (1.52, -0.34), (1.5, -0.3)], seg=14, vary=0.0, caps=(False, False))
    b.cyl(BRASS, 0.3, 0.3, T(z=1.42), seg=8, r2=0.2)
    b.cyl(C("#1A1C1F"), 0.045, 14, T(z=8.5), seg=5)
    return b.finish("pendant")


GINGER, GINGER_DARK, FUR_CREAM = C("#E08A3C"), C("#B9642A"), C("#F6E3C5")


def build_cat_body():
    """A ginger cat curled up asleep, without its head: that is a model of its own so it can lift."""
    b = B()
    faces = b.ball(GINGER, 1.0, T(0, 0, 0.3) @ S(1.5, 1.08, 0.98), sub=2, jitter=0.02, vary=0.04)
    # Tabby stripes: bands of darker fur across the back.
    for face in faces:
        c = face.calc_center_median()
        if c.z > 0.7 and math.sin(c.x * 7.0 + 0.6) > 0.45:
            b.paint([face], GINGER_DARK, 0.04)
    # A haunch at the back and a shoulder at the front, so the loaf is not just an egg.
    b.ball(GINGER, 0.7, T(0.8, -0.45, 0.5) @ S(1, 0.9, 0.95), sub=2, vary=0.04)
    b.ball(GINGER, 0.55, T(-0.95, -0.3, 0.5), sub=2, vary=0.04)
    # The tail, wrapped round to the front, with a dark tip.
    tail = [(1.3, 0.5, 0.25), (1.72, -0.25, 0.22), (1.3, -1.0, 0.2), (0.45, -1.24, 0.2), (-0.35, -1.2, 0.2)]
    b.tube(GINGER, tail, 0.2, seg=6, radii=[0.26, 0.25, 0.22, 0.2, 0.16], vary=0.04)
    b.ball(GINGER_DARK, 0.18, T(-0.47, -1.19, 0.2) @ S(1.3, 1, 1), sub=1)
    # Front paws, tucked under the chin.
    for x in (-1.25, -0.8):
        b.ball(FUR_CREAM, 0.2, T(x, -0.95, 0.15) @ S(1.3, 1, 0.75), sub=1, vary=0.03)
    # Sliced off flat underneath, so it sits on the cushion.
    bmesh.ops.bisect_plane(b.bm, geom=b.bm.verts[:] + b.bm.edges[:] + b.bm.faces[:], plane_co=(0, 0, 0), plane_no=(0, 0, 1), clear_inner=True)
    return b.finish("cat_body")


def build_cat_head():
    """The cat's head, asleep: eyes shut. The scene adds open eyes when it wakes. Origin at the neck."""
    b = B()
    b.ball(GINGER, 0.58, T(0, 0, 0.1) @ S(1.08, 0.95, 0.88), sub=2, vary=0.04)
    for side in (-1, 1):
        x = side * 0.36
        # An ear: a dark outside and a pink inside, tipped a little outwards.
        m = T(x, 0.05, 0.5) @ R("Y", side * 16)
        b.cyl(GINGER_DARK, 0.24, 0.42, m @ T(0, 0, 0.12), seg=4, r2=0.02, vary=0.04)
        b.cyl(C("#F2A7A0"), 0.15, 0.3, m @ T(0, -0.07, 0.1), seg=4, r2=0.01, vary=0.0)
        # A closed eye: a short dark curve.
        b.tube(C("#3A2418"), [(x - 0.13, -0.5, 0.17), (x, -0.545, 0.12), (x + 0.13, -0.5, 0.17)], 0.028, seg=4, vary=0.0)
        b.ball(FUR_CREAM, 0.17, T(side * 0.13, -0.5, -0.08) @ S(1.1, 0.8, 0.85), sub=1, vary=0.02)
        for k in (-1, 0, 1):
            b.rod(C("#F4F1E8"), (side * 0.2, -0.55, -0.06), (side * 0.78, -0.5, -0.06 + k * 0.12), 0.012, seg=3, vary=0.0)
    b.ball(C("#E77F86"), 0.06, T(0, -0.6, 0.02) @ S(1.2, 0.8, 0.8), sub=1, vary=0.0)
    # A stripe or three on the forehead.
    for x in (-0.14, 0, 0.14):
        b.box(GINGER_DARK, (0.05, 0.2, 0.03), T(x, -0.3, 0.53) @ R("X", -38), vary=0.0)
    return b.finish("cat_head")


def build_pot():
    """A big ceramic plant pot on a saucer, full of soil."""
    b = B()
    white = C("#EFE9DA")
    b.lathe(white, [(0.95, 0), (1.0, 0.1), (0.72, 0.16), (1.02, 1.55), (1.12, 1.55), (1.12, 1.8), (0.98, 1.8), (0.92, 1.62)], seg=12, vary=0.03)
    b.cyl(C("#2A1C14"), 0.93, 0.04, T(z=1.62), seg=12, vary=0.05)
    # A green band round the belly.
    b.lathe(GREEN, [(0.865, 0.78), (0.935, 1.1)], seg=12, vary=0.0, caps=(False, False))
    for i in range(5):
        a = i * 2.4
        b.ball(C("#3A2A20"), 0.12, T(math.cos(a) * 0.5, math.sin(a) * 0.5, 1.66), sub=1, vary=0.1)
    return b.finish("pot")


def leaf(b, base, heading, length, width, colour, droop=0.3, fold=0.18):
    """One broad leaf: two halves folded along a midrib, starting at `base` and reaching along `heading`."""
    base, heading = Vector(base), Vector(heading).normalized()
    side = heading.cross(Z_AXIS)
    if side.length < 1e-4:
        side = X_AXIS.copy()
    side.normalize()
    up = side.cross(heading)
    mid = base + heading * length * 0.5 + up * length * 0.06
    tip = base + heading * length - up * length * droop
    for s in (-1, 1):
        edge = base + heading * length * 0.42 + side * s * width / 2 + up * (fold * width + length * 0.05)
        far = base + heading * length * 0.8 + side * s * width * 0.3 + up * (fold * width * 0.5 - length * droop * 0.5)
        # Each half is two faces, so the leaf also bends along its length.
        near, rest = ([base, edge, mid], [mid, edge, far, tip]) if s > 0 else ([base, mid, edge], [mid, tip, far, edge])
        b.poly(shade(colour, 1.0 if s > 0 else 0.86), near, vary=0.06, both=True)
        b.poly(shade(colour, 0.94 if s > 0 else 0.8), rest, vary=0.06, both=True)


def build_leaves():
    """The plant itself: stems fanning out of the soil, each ending in a broad leaf. Its origin is
    the soil, so the scene can make it grow by scaling it."""
    b = B()
    greens = [C("#2E9E62"), C("#23824F"), C("#3DB873"), C("#1F7A4A")]
    stems = [(0, 0.0, 3.9, 1.5), (55, 0.5, 3.1, 1.3), (118, 0.62, 2.7, 1.2), (176, 0.45, 3.3, 1.35), (236, 0.7, 2.5, 1.15), (300, 0.52, 3.0, 1.3), (20, 0.85, 1.9, 1.0), (200, 0.9, 1.8, 0.95)]
    for i, (angle, lean, height, size) in enumerate(stems):
        a = math.radians(angle)
        out = Vector((math.cos(a), math.sin(a), 0))
        top = out * lean * height * 0.55 + Vector((0, 0, height))
        b.tube(greens[1], [(0, 0, 0), tuple(out * lean * height * 0.12 + Vector((0, 0, height * 0.5))), tuple(top)], 0.05, seg=4, vary=0.06)
        heading = out * (0.5 + lean) + Vector((0, 0, 0.75 - lean * 0.6))
        leaf(b, top, heading, size * 1.5, size * 1.15, greens[i % 4])
    return b.finish("leaves")


def build_flower():
    """A small flower the plant puts out once it has grown. Origin at the foot of its stalk."""
    b = B()
    b.rod(C("#23824F"), (0, 0, 0), (0, 0, 0.7), 0.03, seg=4)
    for i in range(6):
        a = math.tau * i / 6
        b.ball(C("#F7C7D4"), 0.16, T(math.cos(a) * 0.2, math.sin(a) * 0.2, 0.74) @ S(1, 1, 0.5), sub=1, vary=0.05)
    b.ball(C("#E2B23C"), 0.13, T(0, 0, 0.78), sub=1, vary=0.0)
    return b.finish("flower")


def build_clock():
    """A wall clock without its hands, which the scene adds and sets to the visitor's own time.
    It faces -Y. The face is 1.15 in radius."""
    b = B()
    spin = R("X", 90)
    b.lathe(INK, [(1.38, 0), (1.42, 0.2), (1.3, 0.26), (1.18, 0.14)], spin, seg=20, vary=0.03, caps=(True, False))
    b.cyl(C("#F4F1E8"), 1.2, 0.04, T(0, -0.12, 0) @ spin, seg=20, vary=0.0)
    for i in range(12):
        a = math.tau * i / 12
        big = i % 3 == 0
        r = 0.98 if big else 1.02
        b.box(GREEN if i == 0 else INK, (0.07 if big else 0.04, 0.02, 0.24 if big else 0.14), T(math.sin(a) * r, -0.15, math.cos(a) * r) @ R("Y", math.degrees(a)), vary=0.0)
    return b.finish("clock")


def build_mug():
    """A white mug of coffee with a green dot on it. Desk units: 3 tall."""
    b = B()
    b.lathe(C("#F4F1E8"), [(1.0, 0), (1.12, 0.12), (1.2, 2.9), (1.2, 3.0), (1.06, 3.0), (1.02, 0.3), (0, 0.3)], seg=14, vary=0.03)
    b.cyl(C("#3A2418"), 1.04, 0.04, T(z=2.62), seg=14, vary=0.04)
    b.tube(C("#F4F1E8"), [(1.1, 0, 2.45), (1.75, 0, 2.5), (2.0, 0, 1.6), (1.7, 0, 0.75), (1.1, 0, 0.7)], 0.19, seg=6, vary=0.03)
    b.cyl(GREEN, 0.34, 0.05, T(0, -1.17, 1.6) @ R("X", 90), seg=10, vary=0.0)
    return b.finish("mug")


# The snow globe's glass, added by the scene: (radius, height of its centre).
GLOBE_GLASS = (1.75, 2.45)


def build_snowglobe():
    """The inside and the stand of a snow globe: the home page's mountain, with pines, on a turned
    wooden base. Desk units. The glass and the snow are added by the scene."""
    b = B(textured=True, tile=0.5)
    b.lathe(C("#7A5236"), [(1.6, 0), (1.7, 0.15), (1.7, 0.4), (1.45, 0.55), (1.5, 0.95), (1.3, 1.1), (0, 1.1)], seg=14, mat="timber", vary=0.03)
    b.lathe(BRASS, [(1.72, 0.2), (1.72, 0.34)], seg=14, vary=0.0, caps=(False, False))
    # Snowy ground, the mountain with its white cap, and three pines.
    b.lathe(C("#F4F1E8"), [(1.4, 1.1), (1.25, 1.32), (0.6, 1.5), (0, 1.52)], seg=10, vary=0.03)
    b.cyl(C("#6E7F9A"), 0.85, 1.5, T(0.1, 0.25, 2.15), seg=6, r2=0.16, vary=0.08)
    b.cyl(C("#F4F1E8"), 0.42, 0.75, T(0.1, 0.25, 2.72), seg=6, r2=0.0, vary=0.03)
    b.cyl(C("#55657F"), 0.6, 0.9, T(-0.55, 0.45, 1.85), seg=5, r2=0.0, vary=0.08)
    for x, y, s in ((-0.75, -0.4, 1.0), (0.75, -0.3, 0.85), (0.2, -0.75, 0.7)):
        b.cyl(C("#7A5236"), 0.05, 0.2, T(x, y, 1.48), seg=4)
        for i in range(3):
            b.cyl((C("#1F6B4A"), C("#2A8558"), C("#3E9F68"))[i], (0.3 - i * 0.07) * s, 0.34 * s, T(x, y, 1.62 + i * 0.2 * s + 0.1), seg=6, r2=0.0, vary=0.06)
    return b.finish("snowglobe")


def picture(b, x, z, wide, tall, wood):
    """A picture frame on the wall at (x, z): bars round the edge and a cream mount. Returns the
    middle of its picture as a matrix to draw on (x across, y up, z out towards the viewer)."""
    bar = 0.22
    for sx in (-1, 1):
        b.box(wood, (bar, 0.22, tall + bar), T(x + sx * wide / 2, -0.11, z), bevel=0.05, mat="timber", vary=0.03)
    for sz in (-1, 1):
        b.box(wood, (wide + bar, 0.22, bar), T(x, -0.11, z + sz * tall / 2), bevel=0.05, mat="timber", vary=0.03)
    b.box(C("#EFE9DA"), (wide, 0.06, tall), T(x, -0.05, z), vary=0.0)
    return T(x, -0.085, z) @ R("X", 90)


def build_frames():
    """Three pictures for the wall over the sofa, facing -Y: the mountain at dusk, the studio's K.
    and a page layout."""
    b = B(textured=True)
    oak, black = C("#B98A5C"), C("#23282C")
    # The mountain.
    m = picture(b, -3.4, 0.4, 3.2, 4.2, oak)
    b.box(C("#2B2F52"), (2.6, 3.6, 0.01), m @ T(0, 0, 0.005), vary=0.0)
    b.box(C("#7A4860"), (2.6, 1.3, 0.012), m @ T(0, -0.55, 0.008), vary=0.0)
    b.box(C("#E28A5B"), (2.6, 0.7, 0.014), m @ T(0, -1.0, 0.01), vary=0.0)
    b.cyl(C("#F6D9A0"), 0.36, 0.01, m @ T(0.6, 0.25, 0.018), seg=12, vary=0.0)
    b.prism(C("#1C2A33"), [(-1.3, -1.8), (1.3, -1.8), (1.3, -1.0), (0.75, -0.1), (0.4, -0.6), (-0.15, 0.75), (-0.8, -0.5), (-1.3, -0.9)], 0.02, m @ T(0, 0, 0.012), vary=0.0)
    b.prism(C("#F4F1E8"), [(-0.42, 0.2), (-0.15, 0.75), (0.07, 0.2), (-0.08, 0.34), (-0.2, 0.18), (-0.3, 0.32)], 0.012, m @ T(0, 0, 0.03), vary=0.0)
    # The K.
    m = picture(b, 0.2, 1.1, 2.6, 2.6, black)
    b.box(INK, (2.1, 2.1, 0.01), m @ T(0, 0, 0.005), vary=0.0)
    k_mark(b, m @ T(-0.62, -0.62, 0.01) @ S(1.25, 1.25, 1), depth=0.02)
    # The page layout.
    m = picture(b, 0.5, -1.7, 3.4, 2.2, oak)
    b.box(C("#F4F1E8"), (2.9, 1.7, 0.01), m @ T(0, 0, 0.005), vary=0.0)
    b.box(GREEN, (2.9, 0.26, 0.012), m @ T(0, 0.72, 0.008), vary=0.0)
    b.box(C("#23282C"), (1.2, 0.16, 0.012), m @ T(-0.7, 0.32, 0.008), vary=0.0)
    b.box(C("#B9B2A2"), (1.0, 0.07, 0.012), m @ T(-0.8, 0.1, 0.008), vary=0.0)
    for i in range(3):
        b.box((C("#E9DDC2"), C("#D9CDB0"), GREEN)[i], (0.8, 0.62, 0.012), m @ T(-0.95 + i * 0.95, -0.42, 0.008), vary=0.0)
    return b.finish("frames")


def build_mountain():
    """What the studio's window looks out on: the home page's mountain at dusk, as a row of peaks
    with lower, darker hills in front. Far away, so it is big: 90 wide."""
    b = B()
    rock, snow, hill = C("#3B3A63"), C("#E7C5CF"), C("#17222B")
    peaks = [(-34, 0, 13, 17), (-20, 3, 17, 24), (-3, 0, 22, 33), (13, 4, 16, 22), (27, 1, 14, 19), (40, 3, 11, 14)]
    for x, y, r, h in peaks:
        b.cyl(shade(rock, random.uniform(0.85, 1.1)), r, h, T(x, y, h / 2) @ R("Z", random.uniform(0, 60)), seg=7, r2=0.4, vary=0.1)
        # The snow: a cap that hangs lower down one side, as if the wind had been at it.
        cap = h * 0.3
        b.cyl(snow, r * cap / h * 1.12, cap, T(x, y, h - cap / 2 + 0.05) @ R("Z", random.uniform(0, 60)), seg=7, r2=0.42, vary=0.05)
        b.cyl(snow, r * cap / h * 0.8, cap * 0.5, T(x + r * 0.12, y - r * 0.12, h - cap * 1.05) @ R("Z", 20), seg=5, r2=r * cap / h * 0.5, vary=0.05)
    for i in range(9):
        x = -42 + i * 10.5 + random.uniform(-2, 2)
        r, h = random.uniform(8, 12), random.uniform(4, 8)
        b.ball(shade(hill, random.uniform(0.85, 1.2)), 1.0, T(x, -9, 0) @ S(r, 5, h), sub=1, jitter=0.06, vary=0.08)
    return b.finish("mountain")


# =============================================================================
# The desk (/cv). Desk units: about 3 cm each, so a mug is 3 tall.
# =============================================================================

# Desk models are small, so the textures are drawn finer on them than on the room.
DESK_TILE = 0.5
# The desk top: how long it is, and where its front and back edges are. Its surface is z = 0.
DESK_LENGTH, DESK_FRONT, DESK_BACK = 324.0, -12.0, 13.0

PAPER, PAPER_SHADE, PRINT = C("#F4F1E8"), C("#DDD8CA"), C("#8E8A80")


def build_desktop():
    """The long desk the CV is laid out on, and the wall behind it. It starts at x = 0 and runs to the right."""
    b = B(textured=True, tile=4.3)
    length, front, back = DESK_LENGTH, DESK_FRONT, DESK_BACK
    wood = C("#6E4A33")
    b.slab(wood, (0, front, -1.5), (length, back, 0), mat="planks", vary=0.0, bevel=0.22)
    # A paler strip let into the front edge, an apron under it, and a drawer every so often.
    b.slab(C("#A87C52"), (0, front - 0.06, -0.95), (length, front + 0.05, -0.45), mat="timber", vary=0.02)
    b.slab(shade(wood, 0.6), (1, front + 1.2, -6.5), (length - 1, front + 2.2, -1.5), mat="timber", vary=0.02)
    for x in range(14, int(length), 44):
        b.slab(shade(wood, 0.8), (x, front + 0.95, -5.6), (x + 22, front + 1.25, -2.0), mat="timber", vary=0.02, bevel=0.1)
        b.cyl(BRASS, 0.42, 0.5, T(x + 11, front + 0.8, -3.8) @ R("X", 90), seg=8, r2=0.3)
    # The wall: dark plaster, a board along the back of the desk and a picture rail higher up.
    b.slab(C("#231E1B"), (0, back, -8), (length, back + 1, 46), mat="plaster", vary=0.0)
    b.slab(shade(wood, 0.85), (0, back - 0.5, 0), (length, back, 1.4), mat="timber", vary=0.02, bevel=0.12)
    b.slab(C("#3A2C24"), (0, back - 0.35, 30), (length, back, 30.8), mat="timber", vary=0.02, bevel=0.1)
    return b.finish("desktop")


# The desk lamp's bulb, measured from the middle of its foot: (x, y, z). The scene hangs its light here.
DESK_LAMP_BULB = (4.3, 0.0, 9.0)


def build_desk_lamp():
    """An anglepoise lamp in green enamel, reaching to the right over whatever is being read."""
    b = B()
    b.lathe(GREEN, [(2.2, 0), (2.3, 0.18), (2.1, 0.5), (0.6, 0.72), (0.5, 1.0), (0, 1.0)], seg=14, vary=0.04)
    b.cyl(C("#F4F1E8"), 0.22, 0.16, T(1.3, -0.9, 0.62), seg=8)
    foot, elbow, head = Vector((0, 0, 1.0)), Vector((-2.4, 0, 7.0)), Vector((3.0, 0, 10.6))
    for a, c in ((foot, elbow), (elbow, head)):
        for y in (-0.28, 0.28):
            b.rod(C("#DADDE0"), a + Vector((0, y, 0)), c + Vector((0, y, 0)), 0.09, seg=5)
    # The springs that hold the arm up, drawn as thin rods beside it.
    b.rod(STEEL, foot + Vector((0.5, 0, 0.2)), foot.lerp(elbow, 0.45) + Vector((0.25, 0, 0)), 0.06, seg=4)
    b.rod(STEEL, elbow + Vector((-0.3, 0, 0.55)), elbow.lerp(head, 0.45) + Vector((-0.1, 0, 0.35)), 0.06, seg=4)
    for p in (foot, elbow, head):
        b.cyl(BRASS, 0.3, 0.86, T(*p) @ R("X", 90), seg=8)
    # The shade, pointing down and a little to the right. White inside, so it throws the light.
    down = Vector((0.5, 0, -0.87)).normalized()
    m = Matrix.Translation(head + down * 0.2) @ down.to_track_quat("Z", "Y").to_matrix().to_4x4()
    b.lathe(GREEN, [(0.42, -0.5), (0.55, 0.3), (1.2, 1.3), (2.0, 2.7), (2.06, 2.72)], m, seg=14, vary=0.04, caps=(True, False))
    b.lathe(C("#F4F1E8"), [(2.0, 2.7), (1.14, 1.3), (0.5, 0.36), (0, 0.36)], m, seg=14, vary=0.02, caps=(False, False))
    b.cyl(BRASS, 0.3, 0.4, m @ T(0, 0, -0.6), seg=8, r2=0.2)
    # The flex, trailing off towards the wall.
    b.tube(C("#1A1C1F"), [(-1.9, 0.6, 0.3), (-2.8, 1.6, 0.08), (-2.6, 3.4, 0.08), (-3.6, 5.0, 0.08)], 0.09, seg=4)
    return b.finish("desk_lamp")


def text_lines(b, m, x, y, count, widths, colour=None, gap=0.3, thick=0.11, z=0.012):
    """Rows of grey bars standing in for printed text. (x, y) is the left end of the first row,
    in the plane of `m`. Returns the y below the last row."""
    for i in range(count):
        width = random.uniform(*widths)
        b.box(colour or PRINT, (width, thick, 0.012), m @ T(x + width / 2, y, z), vary=0.04)
        y -= gap
    return y


def build_cv_sheet():
    """The CV itself, printed: two sheets held by a paperclip, with a name, headings and lines of text."""
    b = B()
    b.box(PAPER_SHADE, (7.0, 9.9, 0.03), T(0.45, 0.3, 0.015) @ R("Z", 6), vary=0.0)
    b.box(PAPER, (7.0, 9.9, 0.03), T(0, 0, 0.05), vary=0.0)
    m = T(0, 0, 0.065)
    # The name, with the green full stop after it, and the contact line.
    b.box(INK, (3.5, 0.42, 0.012), m @ T(-1.25, 4.1, 0.012), vary=0.0)
    b.cyl(GREEN, 0.2, 0.012, m @ T(0.82, 3.98, 0.012), seg=10, vary=0.0)
    b.box(PRINT, (4.6, 0.1, 0.012), m @ T(-0.7, 3.5, 0.012), vary=0.0)
    y = 2.85
    for lines in (3, 7, 3):
        b.box(GREEN, (1.7, 0.2, 0.012), m @ T(-2.15, y, 0.012), vary=0.0)
        b.box(INK, (6.0, 0.03, 0.012), m @ T(0, y - 0.24, 0.012), vary=0.0)
        y = text_lines(b, m, -3.0, y - 0.52, lines, (3.6, 5.9)) - 0.3
    clip = [(-2.6, 4.7, 0.12), (-2.6, 5.15, 0.12), (-2.25, 5.15, 0.12), (-2.25, 4.1, 0.12), (-2.75, 4.1, 0.12), (-2.75, 5.0, 0.12)]
    b.tube(C("#B9BEC4"), clip, 0.035, seg=4, vary=0.0)
    return b.finish("cv_sheet")


def build_pen():
    """A ballpoint, lying along X with its tip to the left."""
    b = B()
    b.cyl(INK, 0.18, 4.0, T(0.3, 0, 0.18) @ R("Y", 90), seg=8, vary=0.03)
    b.cyl(BRASS, 0.18, 0.5, T(-1.95, 0, 0.18) @ R("Y", -90), seg=8, r2=0.05)
    b.cyl(GREEN, 0.19, 0.5, T(2.4, 0, 0.18) @ R("Y", 90), seg=8, vary=0.0)
    b.box(C("#B9BEC4"), (1.5, 0.1, 0.05), T(1.6, 0, 0.38), vary=0.0)
    return b.finish("pen")


def pencil(b, m, length, colour, sharp=True):
    """A six-sided pencil along the Z axis of `m`, point up, rubber at the bottom."""
    b.cyl(colour, 0.16, length, m @ T(0, 0, length / 2), seg=6, vary=0.05)
    b.cyl(C("#B9BEC4"), 0.17, 0.3, m @ T(0, 0, -0.15), seg=6, vary=0.0)
    b.cyl(C("#E77F86"), 0.15, 0.3, m @ T(0, 0, -0.45), seg=6, vary=0.0)
    if sharp:
        b.cyl(C("#E8CB9A"), 0.16, 0.5, m @ T(0, 0, length + 0.25), seg=6, r2=0.05, vary=0.03)
        b.cyl(C("#2A2D31"), 0.05, 0.16, m @ T(0, 0, length + 0.58), seg=6, r2=0.0, vary=0.0)


def build_pencil():
    """A pencil lying on the desk along X, point to the left."""
    b = B()
    pencil(b, T(2.4, 0, 0.15) @ R("Y", -90), 4.6, C("#1E9E5A"))
    return b.finish("pencil")


def build_pen_pot():
    """A pot of pencils, a ruler, a brush and a pair of scissors."""
    b = B()
    b.lathe(INK_SOFT, [(1.35, 0), (1.5, 0.15), (1.5, 3.2), (1.36, 3.2), (1.32, 0.3), (0, 0.3)], seg=12, vary=0.04)
    b.lathe(GREEN, [(1.52, 1.1), (1.52, 1.5)], seg=12, vary=0.0, caps=(False, False))
    for i, (x, y, lean, turn, length, colour) in enumerate((
        (-0.5, 0.3, 9, 20, 4.4, "#E2B23C"), (0.4, 0.5, 7, 150, 4.9, "#1E9E5A"), (0.1, -0.5, 11, 260, 4.1, "#C96A3F"), (0.7, -0.2, 6, 80, 4.6, "#2F6F7A"),
    )):
        pencil(b, T(x, y, 1.0) @ R("Z", turn) @ R("Y", lean), length, C(colour))
    # A steel ruler with its marks, and a brush.
    ruler = T(-0.7, -0.35, 0.4) @ R("Z", 30) @ R("Y", -8)
    b.box(C("#C9CCD1"), (0.9, 0.06, 5.6), ruler @ T(0, 0, 2.8), vary=0.02)
    for i in range(9):
        b.box(INK, (0.4 if i % 2 else 0.25, 0.07, 0.04), ruler @ T(0.2 if i % 2 else 0.3, 0, 3.2 + i * 0.26), vary=0.0)
    brush = T(-0.2, 0.75, 0.5) @ R("Z", 100) @ R("Y", 10)
    b.cyl(C("#B98A5C"), 0.11, 4.2, brush @ T(0, 0, 2.1), seg=6)
    b.cyl(C("#B9BEC4"), 0.13, 0.5, brush @ T(0, 0, 4.4), seg=6)
    b.cyl(C("#3A2418"), 0.13, 0.7, brush @ T(0, 0, 5.0), seg=6, r2=0.02)
    # Scissors: two orange loops showing over the rim.
    for side in (-1, 1):
        cx, cz = 0.75 + side * 0.33, 4.15
        loop = [(cx + math.cos(math.tau * k / 8) * 0.3, -0.75, cz + math.sin(math.tau * k / 8) * 0.42) for k in range(9)]
        b.tube(C("#E0703A"), loop, 0.08, seg=4, caps=False, vary=0.04)
        b.rod(C("#C9CCD1"), (cx, -0.75, cz - 0.4), (0.75, -0.6, 2.6), 0.07, seg=4)
    return b.finish("pen_pot")


def build_rubber_duck():
    """A rubber duck, facing -Y. It squeaks, of course."""
    b = B()
    yellow = C("#F6C42C")
    b.ball(yellow, 1.0, T(0, 0.1, 0.62) @ S(0.95, 1.3, 0.82), sub=2, vary=0.04)
    b.cyl(yellow, 0.42, 0.75, T(0, 1.2, 1.05) @ R("X", -55), seg=6, r2=0.05, vary=0.04)
    for side in (-1, 1):
        b.ball(shade(yellow, 0.93), 0.6, T(side * 0.82, 0.25, 0.75) @ R("X", 12) @ S(0.3, 1.1, 0.62), sub=1, vary=0.03)
        b.ball(C("#17191B"), 0.09, T(side * 0.3, -1.13, 1.95), sub=1, vary=0.0)
    b.ball(yellow, 0.7, T(0, -0.6, 1.75), sub=2, vary=0.04)
    # The bill: two flat halves, slightly open.
    orange = C("#F0802A")
    b.box(orange, (0.62, 0.62, 0.12), T(0, -1.4, 1.66) @ R("X", 6), bevel=0.05, top=(0.8, 0.9), vary=0.04)
    b.box(shade(orange, 0.85), (0.5, 0.5, 0.1), T(0, -1.33, 1.52) @ R("X", -8), bevel=0.04, vary=0.04)
    bmesh.ops.bisect_plane(b.bm, geom=b.bm.verts[:] + b.bm.edges[:] + b.bm.faces[:], plane_co=(0, 0, 0), plane_no=(0, 0, 1), clear_inner=True)
    return b.finish("rubber_duck")


def flat_book(b, m, wide, deep, thick, colour, band=None):
    """A book lying down, spine towards -Y: two boards, a spine, and the pages showing on the other three sides."""
    for z in (0.05, thick - 0.05):
        b.box(colour, (wide, deep, 0.1), m @ T(0, 0, z), bevel=0.03, vary=0.03)
    b.box(colour, (wide, 0.12, thick), m @ T(0, -deep / 2 + 0.06, thick / 2), bevel=0.03, vary=0.03)
    b.box(PAPER, (wide - 0.24, deep - 0.3, thick - 0.2), m @ T(0, 0.03, thick / 2), vary=0.03)
    label = band or (shade(colour, 1.7) if sum(colour[:3]) < 0.5 else shade(colour, 0.5))
    b.box(label, (wide * 0.42, 0.03, thick * 0.5), m @ T(-wide * 0.12, -deep / 2 - 0.005, thick / 2), vary=0.0)
    for x in (-wide / 2 + 0.5, wide / 2 - 0.5):
        b.box(label, (0.12, 0.03, thick - 0.06), m @ T(x, -deep / 2 - 0.005, thick / 2), vary=0.0)


# How tall the stack of textbooks is: the scene stands the puzzle cube on top.
BOOKS_TOP = 5.1


def build_books():
    """A stack of four fat textbooks, none of them quite square to the one below, with a ribbon marking a page."""
    b = B()
    z = 0.0
    for wide, deep, thick, colour, turn, dx in (
        (8.6, 6.4, 1.5, "#23515E", 3, 0.0), (8.0, 6.0, 1.2, "#C96A3F", -5, 0.2), (7.4, 5.6, 1.3, "#E9DDC2", 4, -0.2), (6.6, 5.0, 1.1, "#1E9E5A", -8, 0.3),
    ):
        flat_book(b, T(dx, 0, z) @ R("Z", turn), wide, deep, thick, C(colour))
        z += thick
    b.poly(C("#B8433A"), [(1.2, -2.9, 2.2), (1.7, -2.9, 2.2), (1.75, -3.6, 1.0), (1.25, -3.75, 1.0)], both=True)
    b.poly(C("#B8433A"), [(1.25, -3.75, 1.0), (1.75, -3.6, 1.0), (1.5, -3.75, 0.55)], both=True)
    return b.finish("books")


def build_certificate():
    """The T Level certificate in a frame, leaning back on a strut. It faces -Y."""
    b = B(textured=True, tile=DESK_TILE)
    lean = R("X", -14)
    wide, tall, bar = 9.4, 7.0, 0.55
    centre = lean @ T(0, 0, tall / 2 + bar)
    oak = C("#B98A5C")
    for sx in (-1, 1):
        b.box(oak, (bar, 0.5, tall + bar * 2), centre @ T(sx * (wide / 2 + bar / 2), 0, 0), bevel=0.1, mat="timber", vary=0.03)
    for sz in (-1, 1):
        b.box(oak, (wide, 0.5, bar), centre @ T(0, 0, sz * (tall / 2 + bar / 2)), bevel=0.1, mat="timber", vary=0.03)
    b.box(PAPER, (wide, 0.1, tall), centre @ T(0, 0.05, 0), vary=0.0)
    b.box(C("#3A2C24"), (wide + bar, 0.08, tall + bar), centre @ T(0, 0.24, 0), vary=0.02)
    # The strut it leans on.
    top = lean @ Vector((0, 0.3, tall * 0.75))
    b.bar(C("#3A2C24"), top, (0, top.y + 2.6, 0.05), 0.9, 0.14)
    page = centre @ R("X", 90)
    # A gold line round the edge, a heading, the name, and the small print.
    gold = C("#C9A24A")
    for sx in (-1, 1):
        b.box(gold, (0.06, tall - 0.9, 0.012), page @ T(sx * (wide / 2 - 0.45), 0, 0.012), vary=0.0)
    for sy in (-1, 1):
        b.box(gold, (wide - 0.9, 0.06, 0.012), page @ T(0, sy * (tall / 2 - 0.45), 0.012), vary=0.0)
    b.box(INK, (4.4, 0.42, 0.012), page @ T(0, 2.1, 0.012), vary=0.0)
    b.box(PRINT, (2.6, 0.12, 0.012), page @ T(0, 1.5, 0.012), vary=0.0)
    b.box(GREEN, (5.4, 0.3, 0.012), page @ T(0, 0.6, 0.012), vary=0.0)
    for i, width in enumerate((6.2, 5.6, 3.8)):
        b.box(PRINT, (width, 0.1, 0.012), page @ T(0, -0.1 - i * 0.36, 0.012), vary=0.0)
    b.box(INK, (2.2, 0.04, 0.012), page @ T(-2.4, -2.2, 0.012), vary=0.0)
    b.tube(INK, [tuple(page @ Vector((-3.3 + i * 0.3, -2.0 + (0.22 if i % 2 else 0), 0.03))) for i in range(7)], 0.025, seg=3, vary=0.0)
    # The seal: a green rosette with a gold middle and two ribbon tails.
    seal = page @ T(2.7, -1.75, 0.012)
    star = [(math.cos(math.tau * i / 20) * (0.82 if i % 2 else 0.66), math.sin(math.tau * i / 20) * (0.82 if i % 2 else 0.66)) for i in range(20)]
    for dx in (-0.28, 0.28):
        b.prism(shade(GREEN, 0.8), [(dx - 0.22, -1.25), (dx, -1.05), (dx + 0.22, -1.25), (dx + 0.2, 0), (dx - 0.2, 0)], 0.012, seal, vary=0.0)
    b.prism(GREEN, star, 0.03, seal, vary=0.03)
    b.cyl(gold, 0.42, 0.02, seal @ T(0, 0, 0.04), seg=12, vary=0.0)
    return b.finish("certificate")


def build_notebook():
    """A ring-bound notebook with an elastic strap and a pencil left on top."""
    b = B()
    b.box(C("#23282C"), (5.6, 7.6, 0.12), T(0, 0, 0.06), bevel=0.04, vary=0.02)
    b.box(PAPER, (5.4, 7.4, 0.5), T(0.05, 0, 0.37), vary=0.03)
    b.box(GREEN, (5.6, 7.6, 0.12), T(0, 0, 0.68), bevel=0.04, vary=0.02)
    b.box(INK, (0.3, 7.62, 0.02), T(1.7, 0, 0.75), vary=0.0)
    a_mark(b, T(-1.3, 1.3, 0.742) @ S(1.5, 1.5, 1), PAPER, GREEN)
    for i in range(14):
        y = -3.4 + i * 0.52
        loop = [(-2.65 + math.cos(math.tau * k / 6 + 0.5) * 0.3, y, 0.38 + math.sin(math.tau * k / 6 + 0.5) * 0.42) for k in range(7)]
        b.tube(C("#B9BEC4"), loop, 0.045, seg=3, caps=False, vary=0.0)
    pencil(b, T(-1.8, -2.6, 0.9) @ R("Z", 24) @ R("Y", 90), 4.4, C("#E2B23C"))
    return b.finish("notebook")


# The laptop's lid is hinged along this line of its base: (y, z). The scene opens and shuts it.
LAPTOP_HINGE = (3.6, 0.42)


def build_laptop_base():
    """The bottom half of a laptop: keys, a trackpad, and a hinge bar along the back."""
    b = B()
    metal = C("#C9CCD1")
    b.box(metal, (11.2, 7.6, 0.4), T(0, 0, 0.2), bevel=0.1, vary=0.02)
    b.box(C("#2A2D31"), (10.0, 3.6, 0.02), T(0, 1.05, 0.41), vary=0.0)
    for row in range(5):
        y = 2.45 - row * 0.7
        spans = [(-3.6, 1.3), (0, 5.6), (3.6, 1.3)] if row == 4 else [(-4.5 + i * 0.75, 0.62) for i in range(13)]
        for x, width in spans:
            b.box(C("#3A3F45"), (width, 0.58, 0.07), T(x, y, 0.455), vary=0.06)
    b.box(shade(metal, 0.9), (3.4, 2.1, 0.02), T(0, -2.35, 0.41), vary=0.0)
    b.cyl(C("#2A2D31"), 0.2, 9.0, T(0, LAPTOP_HINGE[0], LAPTOP_HINGE[1]) @ R("Y", 90), seg=6, vary=0.02)
    return b.finish("laptop_base")


def build_laptop_lid():
    """The laptop's screen, standing straight up from its hinge, which is the model's origin.
    The glass is 10.2 wide and 6.4 tall, centred 3.75 up, on the face at y = -0.14."""
    b = B()
    metal = C("#C9CCD1")
    b.box(metal, (11.2, 0.24, 7.4), T(0, 0, 3.75), bevel=0.1, vary=0.02)
    b.box(C("#0B0E11"), (10.7, 0.04, 6.9), T(0, -0.12, 3.75), vary=0.0)
    b.cyl(C("#3A3F45"), 0.06, 0.03, T(0, -0.14, 7.05) @ R("X", 90), seg=6, vary=0.0)
    # On the back, a green dot where a maker's badge would be.
    b.cyl(GREEN, 0.55, 0.04, T(0, 0.13, 3.9) @ R("X", 90), seg=12, vary=0.0)
    return b.finish("laptop_lid")


def build_phone():
    """A phone lying face up, showing a student app: a header and a grid of tiles."""
    b = B()
    b.box(C("#17191B"), (2.7, 5.5, 0.3), T(0, 0, 0.15), bevel=0.12, vary=0.02)
    m = T(0, 0, 0.3)
    b.box(C("#F4F1E8"), (2.4, 5.1, 0.012), m @ T(0, 0, 0.006), vary=0.0)
    b.box(C("#B8433A"), (2.4, 1.0, 0.012), m @ T(0, 2.05, 0.012), vary=0.0)
    b.box(C("#F4F1E8"), (1.2, 0.16, 0.012), m @ T(-0.35, 2.0, 0.02), vary=0.0)
    tiles = ["#1E9E5A", "#2F6F7A", "#E2B23C", "#C96A3F", "#6C7C8C", "#B8433A", "#23515E", "#E9DDC2", "#1E9E5A"]
    for i, colour in enumerate(tiles):
        b.box(C(colour), (0.62, 0.62, 0.012), m @ T(-0.76 + (i % 3) * 0.76, 1.0 - (i // 3) * 0.8, 0.012), vary=0.0)
        b.box(PRINT, (0.4, 0.06, 0.012), m @ T(-0.76 + (i % 3) * 0.76, 0.62 - (i // 3) * 0.8, 0.012), vary=0.0)
    b.box(C("#DDD8CA"), (2.4, 0.6, 0.012), m @ T(0, -2.25, 0.012), vary=0.0)
    for i in range(4):
        b.cyl(C("#B8433A") if i == 0 else PRINT, 0.12, 0.012, m @ T(-0.9 + i * 0.6, -2.25, 0.02), seg=8, vary=0.0)
    b.box(C("#17191B"), (0.7, 0.14, 0.014), m @ T(0, 2.47, 0.014), vary=0.0)
    return b.finish("phone")


def build_clipboard():
    """A surveyor's clipboard: a sketch of a house, a list of checks mostly ticked, and a signature."""
    b = B(textured=True, tile=DESK_TILE)
    b.box(C("#8A6240"), (7.8, 10.8, 0.14), T(0, 0, 0.07), bevel=0.05, mat="timber", vary=0.02)
    b.box(PAPER_SHADE, (7.0, 9.6, 0.03), T(0.1, -0.35, 0.155) @ R("Z", -1.5), vary=0.0)
    b.box(PAPER, (7.0, 9.6, 0.03), T(0, -0.3, 0.185), vary=0.0)
    # The clip.
    b.box(C("#B9BEC4"), (3.4, 0.9, 0.22), T(0, 4.75, 0.3), bevel=0.06, vary=0.02)
    b.box(C("#8C9299"), (2.2, 0.8, 0.1), T(0, 5.0, 0.55) @ R("X", 18), bevel=0.03, vary=0.02)
    b.cyl(C("#17191B"), 0.2, 0.3, T(0, 5.25, 0.3), seg=8)
    m = T(0, -0.3, 0.2)
    b.box(INK, (2.6, 0.26, 0.012), m @ T(-1.9, 3.9, 0.012), vary=0.0)
    # The sketch: a house in outline, with a door, a window and a line of ground.
    def stroke(points, colour=INK, thick=0.07):
        for (x0, y0), (x1, y1) in zip(points, points[1:]):
            length = math.hypot(x1 - x0, y1 - y0)
            b.box(colour, (length + thick * 0.5, thick, 0.012), m @ T((x0 + x1) / 2, (y0 + y1) / 2, 0.012) @ R("Z", math.degrees(math.atan2(y1 - y0, x1 - x0))), vary=0.0)
    stroke([(-2.9, 1.2), (-2.9, 2.5), (-1.9, 3.3), (-0.9, 2.5), (-0.9, 1.2), (-2.9, 1.2)])
    stroke([(-3.2, 2.35), (-1.9, 3.4), (-0.6, 2.35)])
    stroke([(-2.1, 1.2), (-2.1, 1.95), (-1.65, 1.95), (-1.65, 1.2)], thick=0.05)
    stroke([(-2.7, 1.75), (-2.35, 1.75), (-2.35, 2.1), (-2.7, 2.1), (-2.7, 1.75)], thick=0.05)
    stroke([(-3.3, 1.2), (-0.5, 1.2)])
    text_lines(b, m, 0.0, 3.1, 5, (1.8, 3.0))
    # The checks.
    for i in range(5):
        y = 0.4 - i * 0.62
        stroke([(-3.0, y - 0.17), (-2.66, y - 0.17), (-2.66, y + 0.17), (-3.0, y + 0.17), (-3.0, y - 0.17)], thick=0.045)
        if i < 4:
            stroke([(-2.95, y), (-2.83, y - 0.12), (-2.6, y + 0.22)], GREEN, 0.07)
        width = random.uniform(3.0, 5.2)
        b.box(PRINT, (width, 0.11, 0.012), m @ T(-2.3 + width / 2, y, 0.012), vary=0.04)
    b.tube(C("#23515E"), [tuple(m @ Vector((0.8 + i * 0.32, -3.6 + (0.28, -0.1, 0.2, -0.16, 0.12, 0, 0.05)[i], 0.04))) for i in range(7)], 0.03, seg=3, vary=0.0)
    b.box(INK, (3.0, 0.03, 0.012), m @ T(1.8, -3.95, 0.012), vary=0.0)
    return b.finish("clipboard")


def build_house():
    """A card model of a house on a baseboard, the kind a surveyor might keep on the desk."""
    b = B(textured=True, tile=DESK_TILE)
    b.box(C("#2E8B57"), (6.4, 5.2, 0.24), T(0, 0, 0.12), bevel=0.06, mat="cloth", vary=0.03)
    white = C("#F1ECDD")
    w, d, h = 3.6, 2.8, 2.5
    base = 0.24
    b.box(white, (w, d, h), T(0, 0.3, base + h / 2), bevel=0.03, vary=0.02)
    # The roof: two slopes that overhang the walls, and a gable at each end.
    rise, run = 1.5, d / 2 + 0.35
    slope = math.degrees(math.atan2(rise, run))
    length = math.hypot(rise, run)
    roof = C("#C96A3F")
    for side in (-1, 1):
        b.box(roof, (w + 0.5, length + 0.1, 0.16), T(0, 0.3 + side * run / 2, base + h + rise / 2 - 0.02) @ R("X", -side * slope), mat="shingles", vary=0.03, tile=1.4)
    for sx in (-1, 1):
        x = sx * w / 2
        pts = [(x, 0.3 - d / 2, base + h), (x, 0.3 + d / 2, base + h), (x, 0.3, base + h + rise * (d / 2) / run)]
        b.poly(white, pts if sx > 0 else list(reversed(pts)), both=True)
    b.box(shade(roof, 0.8), (w + 0.55, 0.22, 0.22), T(0, 0.3, base + h + rise - 0.03) @ R("X", 45), vary=0.03)
    b.box(C("#B8433A"), (0.55, 0.55, 1.2), T(0.95, 0.75, base + h + 1.1), bevel=0.03, vary=0.03)
    b.box(white, (0.68, 0.68, 0.14), T(0.95, 0.75, base + h + 1.72), bevel=0.03, vary=0.02)
    # Door and windows on the front, one window on each end.
    fy = 0.3 - d / 2 - 0.01
    b.box(GREEN, (0.62, 0.05, 1.25), T(-0.2, fy, base + 0.63), vary=0.0)
    b.ball(BRASS, 0.05, T(0.0, fy - 0.04, base + 0.6), sub=1)
    b.box(C("#B9B2A2"), (0.9, 0.3, 0.1), T(-0.2, fy - 0.15, base + 0.05), vary=0.02)
    for x, z in ((-1.2, 1.45), (0.95, 1.45), (0.95, 0.55)):
        b.box(C("#2B3A4A"), (0.62, 0.04, 0.72), T(x, fy, base + z + 0.1), vary=0.0)
        b.box(white, (0.05, 0.06, 0.72), T(x, fy, base + z + 0.1), vary=0.0)
        b.box(white, (0.62, 0.06, 0.05), T(x, fy, base + z + 0.1), vary=0.0)
        b.box(white, (0.76, 0.1, 0.07), T(x, fy - 0.02, base + z - 0.29), vary=0.0)
    for sx in (-1, 1):
        b.box(C("#2B3A4A"), (0.04, 0.62, 0.72), T(sx * (w / 2 + 0.01), 0.3, base + 1.5), vary=0.0)
    # A tree, a hedge and a path.
    b.cyl(C("#7A5236"), 0.08, 1.0, T(-2.5, -1.6, base + 0.5), seg=5)
    b.ball(C("#2E9E62"), 0.62, T(-2.5, -1.6, base + 1.4), sub=1, jitter=0.06, vary=0.1)
    for i in range(4):
        b.ball(C("#23824F"), 0.36, T(1.3 + i * 0.48, -2.0, base + 0.22), sub=1, jitter=0.04, vary=0.1)
    b.box(C("#D9CDB0"), (0.7, 1.3, 0.03), T(-0.2, -1.8, base + 0.015), vary=0.02)
    return b.finish("house")


# The site's own mark, a sibling of the studio's K.: a capital A, one unit tall, and its green full stop.
A_OUTLINE = [(0, 0), (0.273, 0), (0.352, 0.202), (0.791, 0.202), (0.869, 0), (1.138, 0), (0.746, 1), (0.413, 1)]
A_HOLE = [(0.423, 0.409), (0.717, 0.409), (0.570, 0.796)]
A_DOT = (1.285, 0.14, 0.1425)


def a_mark(b, m, colour, behind, depth=0.02):
    """The A. mark in the XY plane of `m`. The hole in the A is a patch of whatever colour is behind it."""
    b.prism(colour, A_OUTLINE, depth, m, vary=0.0)
    b.prism(behind, A_HOLE, depth + 0.004, m, vary=0.0)
    b.cyl(GREEN, A_DOT[2], depth, m @ T(A_DOT[0], A_DOT[1], depth / 2), seg=12, vary=0.0)


def build_a_frame():
    """A small framed print of the A. mark for the wall behind the desk. It faces -Y."""
    b = B(textured=True, tile=DESK_TILE)
    wide, tall, bar = 6.0, 6.0, 0.5
    for sx in (-1, 1):
        b.box(C("#23282C"), (bar, 0.5, tall + bar * 2), T(sx * (wide / 2 + bar / 2), -0.25, 0), bevel=0.1, vary=0.03)
    for sz in (-1, 1):
        b.box(C("#23282C"), (wide, 0.5, bar), T(0, -0.25, sz * (tall / 2 + bar / 2)), bevel=0.1, vary=0.03)
    b.box(PAPER, (wide, 0.1, tall), T(0, -0.1, 0), vary=0.0)
    a_mark(b, T(-1.9, -0.16, -1.35) @ R("X", 90) @ S(2.7, 2.7, 1), INK, PAPER)
    return b.finish("a_frame")


def build_tape():
    """A tape measure with a length of tape pulled out along the desk."""
    b = B()
    yellow = C("#E2B23C")
    b.box(yellow, (3.0, 1.3, 2.8), T(0, 0, 1.4), bevel=0.45, vary=0.03)
    b.cyl(INK, 0.85, 1.36, T(0.1, 0, 1.5) @ R("X", 90), seg=12, vary=0.02)
    b.cyl(GREEN, 0.35, 1.4, T(0.1, 0, 1.5) @ R("X", 90), seg=10, vary=0.0)
    b.box(INK, (0.9, 0.7, 0.3), T(-0.5, 0, 2.85), bevel=0.08, vary=0.02)
    # The tape, lying on the desk, with its marks and the hook on the end.
    b.box(C("#F0D878"), (6.4, 0.8, 0.04), T(-4.4, 0, 0.1) @ R("Y", 1.2), vary=0.02)
    for i in range(15):
        long = i % 5 == 0
        b.box(INK, (0.05, 0.5 if long else 0.26, 0.012), T(-1.7 - i * 0.38, 0.14 if long else 0.26, 0.135 + i * 0.008), vary=0.0)
    b.box(C("#B9BEC4"), (0.08, 0.9, 0.5), T(-7.6, 0, 0.26), vary=0.0)
    return b.finish("tape")


def build_cards():
    """A small stack of the studio's business cards, a little fanned out, with one lying loose beside it."""
    b = B()
    for i in range(7):
        b.box(shade(PAPER, 0.93 + (i % 2) * 0.05), (4.4, 2.6, 0.05), T(i * 0.02, 0, 0.025 + i * 0.05) @ R("Z", (4, -3, 6, -1, 3, -5, 0)[i]), vary=0.0)
    top = T(0.12, 0, 0.35)
    k_mark(b, top @ T(-1.7, -0.55, 0) @ S(1.1, 1.1, 1), colour=INK, depth=0.012)
    b.box(PRINT, (1.5, 0.09, 0.012), top @ T(1.1, 0.2, 0.006), vary=0.0)
    b.box(PRINT, (1.1, 0.09, 0.012), top @ T(0.9, -0.15, 0.006), vary=0.0)
    # The loose one is face down: ink, with the mark in white.
    loose = T(4.0, -1.4, 0.03) @ R("Z", -24)
    b.box(INK, (4.4, 2.6, 0.05), loose, vary=0.0)
    k_mark(b, loose @ T(-0.75, -0.6, 0.025) @ S(1.25, 1.25, 1), depth=0.012)
    return b.finish("cards")


CARDBOARD, PARCEL_TAPE = C("#C89A62"), C("#E6CFA0")


def parcel(b, m, wide, deep, tall, label=True):
    """A taped-up cardboard box standing on the Z = 0 plane of `m`, with an address label on its front."""
    b.box(CARDBOARD, (wide, deep, tall), m @ T(0, 0, tall / 2), bevel=0.06, vary=0.05)
    # Tape along the join of the flaps and a little way down each end.
    b.box(PARCEL_TAPE, (wide + 0.03, 0.8, 0.03), m @ T(0, 0, tall), vary=0.02)
    for sx in (-1, 1):
        b.box(PARCEL_TAPE, (0.03, 0.8, tall * 0.34), m @ T(sx * (wide / 2 + 0.005), 0, tall * 0.83), vary=0.02)
    b.box(shade(CARDBOARD, 0.7), (0.03, deep, 0.03), m @ T(0, 0, tall + 0.002), vary=0.0)
    if label:
        front = m @ T(wide * 0.12, -deep / 2 - 0.012, tall * 0.5) @ R("X", 90)
        b.box(PAPER, (wide * 0.46, tall * 0.42, 0.02), front, vary=0.0)
        for i in range(3):
            b.box(PRINT, (wide * (0.3, 0.24, 0.16)[i], tall * 0.035, 0.012), front @ T(-wide * 0.04, tall * (0.1 - i * 0.09), 0.012), vary=0.0)
        b.box(GREEN, (wide * 0.08, wide * 0.08, 0.012), front @ T(wide * 0.16, -tall * 0.13, 0.012), vary=0.0)


def build_boxes():
    """Surplus stock on its way out: three taped parcels and one still open, tissue paper showing."""
    b = B()
    parcel(b, T(0, 0.6, 0) @ R("Z", 4), 6.2, 5.0, 4.0)
    parcel(b, T(0.3, 0.5, 4.03) @ R("Z", -12), 4.2, 3.6, 2.8)
    parcel(b, T(4.9, -1.9, 0) @ R("Z", -22), 3.4, 3.0, 2.4)
    # The open one: four walls, a dark inside, flaps standing out.
    m = T(-5.6, -0.9, 0) @ R("Z", 14)
    wide, deep, tall = 4.6, 4.0, 3.0
    for sx in (-1, 1):
        b.box(CARDBOARD, (0.1, deep, tall), m @ T(sx * wide / 2, 0, tall / 2), vary=0.05)
        b.box(shade(CARDBOARD, 1.08), (1.9, deep - 0.1, 0.07), m @ T(sx * (wide / 2 + 0.78), 0, tall + 0.42) @ R("Y", -sx * 32), vary=0.04)
    for sy in (-1, 1):
        b.box(CARDBOARD, (wide, 0.1, tall), m @ T(0, sy * deep / 2, tall / 2), vary=0.05)
        b.box(shade(CARDBOARD, 1.08), (wide - 0.1, 1.7, 0.07), m @ T(0, sy * (deep / 2 + 0.62), tall + 0.5) @ R("X", sy * 40), vary=0.04)
    b.box(shade(CARDBOARD, 0.55), (wide - 0.1, deep - 0.1, 0.05), m @ T(0, 0, tall - 0.9), vary=0.0)
    for x, y, r in ((-0.9, 0.5, 1.1), (0.8, -0.4, 1.2), (0.2, 0.9, 0.9)):
        b.ball(C("#F4F1E8"), r, m @ T(x, y, tall - 0.75) @ S(1, 1, 0.6), sub=1, jitter=0.12, vary=0.05)
    b.ball(GREEN, 0.7, m @ T(-0.3, -0.6, tall - 0.35) @ S(1.2, 1, 0.7), sub=1, jitter=0.1, vary=0.06)
    return b.finish("boxes")


def build_tape_roll():
    """A roll of brown parcel tape on its card core, with the end lifting."""
    b = B()
    b.lathe(C("#B5793F"), [(1.05, 0), (1.6, 0), (1.6, 1.3), (1.05, 1.3)], seg=14, vary=0.03, caps=(False, False))
    b.lathe(C("#D9C4A0"), [(1.05, 1.3), (0.95, 1.3), (0.95, 0), (1.05, 0)], seg=14, vary=0.03, caps=(False, False))
    b.lathe(C("#D9C4A0"), [(1.05, 1.3), (1.05, 0)], seg=14, vary=0.03, caps=(False, False))
    b.box(C("#C28A4E"), (1.2, 0.04, 1.3), T(0.55, -1.66, 0.65) @ R("Z", -10), vary=0.02)
    return b.finish("tape_roll")


def build_paper_plane():
    """A paper dart, nose towards -Y. Its origin is the middle of its keel."""
    b = B()
    nose, keel, spine = (0, -2.6, 0.12), (0, 2.0, -0.45), (0, 2.0, 0.2)
    for side in (-1, 1):
        tip = (side * 1.7, 2.0, 0.34)
        fold = (side * 0.28, 2.0, 0.22)
        wing = [nose, tip, fold] if side < 0 else [nose, fold, tip]
        b.poly(shade(PAPER, 1.0 if side < 0 else 0.92), wing, both=True)
        body = [nose, fold, keel] if side < 0 else [nose, keel, fold]
        b.poly(shade(PAPER, 0.84 if side < 0 else 0.78), body, both=True)
    return b.finish("paper_plane")


def build_tablet():
    """A tablet propped on a stand, showing a web page in progress: header, a headline, three cards."""
    b = B()
    lean = R("X", -20)
    wide, tall = 7.4, 10.0
    centre = lean @ T(0, 0, tall / 2 + 0.1)
    b.box(C("#17191B"), (wide, 0.32, tall), centre, bevel=0.12, vary=0.02)
    top = lean @ Vector((0, 0.2, tall * 0.62))
    b.bar(C("#3A3F45"), top, (0, top.y + 3.2, 0.06), 2.2, 0.16, bevel=0.04)
    page = centre @ T(0, -0.17, 0) @ R("X", 90)
    b.box(PAPER, (wide - 0.7, tall - 0.9, 0.012), page, vary=0.0)
    b.box(GREEN, (wide - 0.7, 0.9, 0.012), page @ T(0, tall / 2 - 0.9, 0.008), vary=0.0)
    for i in range(3):
        b.box(PAPER, (0.7, 0.12, 0.012), page @ T(0.6 + i * 0.95, tall / 2 - 0.9, 0.016), vary=0.0)
    b.cyl(PAPER, 0.2, 0.012, page @ T(-2.8, tall / 2 - 0.9, 0.016), seg=8, vary=0.0)
    b.box(INK, (4.6, 0.5, 0.012), page @ T(-0.85, 2.4, 0.008), vary=0.0)
    b.box(INK, (3.2, 0.5, 0.012), page @ T(-1.55, 1.7, 0.008), vary=0.0)
    text_lines(b, page, -3.15, 0.95, 2, (3.6, 5.4), thick=0.14, gap=0.36, z=0.008)
    b.box(GREEN, (1.9, 0.6, 0.012), page @ T(-2.2, -0.4, 0.008), vary=0.0)
    for i in range(3):
        card = page @ T(-2.15 + i * 2.15, -2.6, 0.008)
        b.box(C("#E9DDC2"), (1.9, 2.6, 0.012), card, vary=0.0)
        b.box((C("#2F6F7A"), C("#E2B23C"), C("#C96A3F"))[i], (1.9, 1.1, 0.012), card @ T(0, 0.75, 0.006), vary=0.0)
        b.box(PRINT, (1.4, 0.12, 0.012), card @ T(-0.1, -0.2, 0.006), vary=0.0)
        b.box(PRINT, (1.0, 0.12, 0.012), card @ T(-0.3, -0.55, 0.006), vary=0.0)
    return b.finish("tablet")


def build_stopwatch():
    """A stopwatch lying on its back. The hand is the scene's, so it can run."""
    b = B()
    b.lathe(C("#B9BEC4"), [(1.5, 0), (1.75, 0.15), (1.75, 0.5), (1.6, 0.62), (1.45, 0.5)], seg=18, vary=0.04, caps=(True, False))
    b.cyl(PAPER, 1.5, 0.04, T(0, 0, 0.5), seg=18, vary=0.0)
    for i in range(12):
        a = math.tau * i / 12
        big = i % 3 == 0
        b.box(INK, (0.07 if big else 0.04, 0.3 if big else 0.18, 0.012), T(math.sin(a) * 1.22, math.cos(a) * 1.22, 0.53) @ R("Z", -math.degrees(a)), vary=0.0)
    b.cyl(C("#DDD8CA"), 0.36, 0.012, T(0, -0.6, 0.53), seg=10, vary=0.0)
    b.cyl(INK, 0.1, 0.1, T(0, 0, 0.56), seg=8, vary=0.0)
    # The crown with its ring, and a button either side.
    b.cyl(C("#8C9299"), 0.3, 0.6, T(0, 1.95, 0.32) @ R("X", 90), seg=8)
    b.cyl(GREEN, 0.36, 0.3, T(0, 2.35, 0.32) @ R("X", 90), seg=8, vary=0.0)
    loop = [(math.cos(math.tau * k / 10) * 0.55, 2.9 + math.sin(math.tau * k / 10) * 0.55, 0.3) for k in range(11)]
    b.tube(C("#B9BEC4"), loop, 0.07, seg=4, caps=False)
    for side in (-1, 1):
        b.cyl(C("#8C9299"), 0.2, 0.5, T(side * 1.25, 1.45, 0.32) @ R("Z", -side * 40) @ R("X", 90), seg=6)
    return b.finish("stopwatch")


def build_blocks():
    """Ten building blocks stacked four, three, two, one: one for each component built at Engage Media."""
    b = B()
    size = 1.5
    colours = ["#1E9E5A", "#E9DDC2", "#E2B23C", "#C96A3F", "#2F6F7A"]
    index = 0
    for row, count in enumerate((4, 3, 2, 1)):
        for i in range(count):
            x = (i - (count - 1) / 2) * (size + 0.1) + random.uniform(-0.06, 0.06)
            m = T(x, random.uniform(-0.08, 0.08), row * size + size / 2) @ R("Z", random.uniform(-7, 7))
            colour = C(colours[(index * 3 + row) % 5])
            b.box(colour, (size, size, size), m, bevel=0.14, vary=0.04)
            # A different sign on the front of each: bars, a disc, a button, an arrow.
            front = m @ T(0, -size / 2 - 0.005, 0) @ R("X", 90)
            sign = shade(colour, 0.5) if sum(colour[:3]) > 0.8 else shade(colour, 2.2)
            kind = index % 4
            if kind == 0:
                for k in range(3):
                    b.box(sign, (0.8, 0.12, 0.012), front @ T(0, 0.26 - k * 0.26, 0), vary=0.0)
            elif kind == 1:
                b.cyl(sign, 0.36, 0.012, front, seg=10, vary=0.0)
            elif kind == 2:
                b.box(sign, (0.9, 0.4, 0.012), front, vary=0.0)
            else:
                b.prism(sign, [(-0.28, -0.36), (0.38, 0), (-0.28, 0.36)], 0.012, front, vary=0.0)
            index += 1
    return b.finish("blocks")


def build_sticky():
    """One sticky note for the wall, facing -Y, with its bottom corner curling away. It is left
    nearly white: the scene tints each one a different colour."""
    b = B()
    w = 1.5
    white = C("#FFFFFF")
    b.poly(white, [(-w, 0, w), (-w, 0, -w), (w * 0.3, 0, -w), (w, 0, -w * 0.3), (w, 0, w)], vary=0.0, both=True)
    b.poly(shade(white, 0.86), [(w * 0.3, 0, -w), (w * 0.95, -0.45, -w * 0.9), (w, 0, -w * 0.3)], vary=0.0, both=True)
    # The strip of glue along the top holds it a hair flatter, which reads as a darker band.
    b.poly(shade(white, 0.93), [(-w, -0.004, w), (-w, -0.004, w * 0.62), (w, -0.004, w * 0.62), (w, -0.004, w)], vary=0.0)
    return b.finish("sticky")


def build_sticky_pad():
    """A pad of sticky notes on the desk, the top one starting to peel."""
    b = B()
    yellow = C("#F3D45B")
    b.box(shade(yellow, 0.9), (3.0, 3.0, 0.7), T(0, 0, 0.35), vary=0.02)
    for i in range(5):
        b.box(shade(yellow, 0.75), (3.01, 3.01, 0.012), T(0, 0, 0.1 + i * 0.13), vary=0.0)
    b.poly(yellow, [(-1.5, 1.5, 0.71), (-1.5, -1.5, 0.71), (0.5, -1.5, 0.71), (1.5, -0.5, 0.71), (1.5, 1.5, 0.71)], vary=0.0)
    b.poly(shade(yellow, 1.12), [(0.5, -1.5, 0.71), (1.45, -1.4, 1.2), (1.5, -0.5, 0.71)], vary=0.0, both=True)
    b.tube(INK, [(-0.9 + i * 0.3, 0.45 + (0.2 if i % 2 else 0), 0.73) for i in range(6)], 0.03, seg=3, vary=0.0)
    b.box(INK, (1.4, 0.05, 0.012), T(-0.3, -0.1, 0.72), vary=0.0)
    return b.finish("sticky_pad")


def build_headphones():
    """Headphones lying flat, the band curving away behind the two cups."""
    b = B(textured=True, tile=DESK_TILE)
    for side in (-1, 1):
        x = side * 2.5
        b.lathe(INK_SOFT, [(1.25, 0), (1.5, 0.2), (1.5, 0.7), (1.3, 0.85), (0, 0.85)], T(x, 0, 0), seg=12, vary=0.04)
        b.lathe(C("#D9CDB0"), [(1.35, 0.85), (1.42, 1.1), (1.2, 1.3), (0.8, 1.3), (0.7, 1.05), (0, 1.0)], T(x, 0, 0), seg=12, mat="cloth", vary=0.03, caps=(False, False))
        b.lathe(GREEN, [(1.52, 0.3), (1.52, 0.46)], T(x, 0, 0), seg=12, vary=0.0, caps=(False, False))
        b.box(STEEL, (0.3, 0.9, 0.3), T(x, 1.55, 0.45), bevel=0.06)
    band = arc((0, 1.9, 0.45), 2.5, 180, 0, 12, plane="xy")
    b.tube(INK_SOFT, band, 0.2, seg=5, vary=0.04)
    b.tube(C("#D9CDB0"), band[4:9], 0.3, seg=5, mat="cloth", vary=0.03)
    b.tube(C("#17191B"), [(-2.5, -1.4, 0.3), (-2.8, -2.6, 0.1), (-1.6, -3.4, 0.1), (-1.9, -4.6, 0.1)], 0.07, seg=4)
    return b.finish("headphones")


# The globe: how big the ball is, how high its middle sits on the stand, and how far its axis leans.
GLOBE = (2.9, 5.1, 23.0)


def build_globe_stand():
    """A desk globe's stand: a turned foot and the arc that holds the ball by its poles."""
    b = B(textured=True, tile=DESK_TILE)
    radius, height, tilt = GLOBE
    b.lathe(C("#7A5236"), [(2.1, 0), (2.2, 0.2), (1.9, 0.5), (0.5, 0.75), (0.35, 1.3), (0.5, 1.5), (0, 1.5)], seg=14, mat="timber", vary=0.03)
    b.lathe(BRASS, [(2.22, 0.12), (2.22, 0.26)], seg=14, vary=0.0, caps=(False, False))
    hoop = arc((0, 0, height), radius + 0.32, 90 - tilt, 270 - tilt, 14)
    b.tube(BRASS, hoop, 0.13, seg=5, vary=0.04)
    b.tube(BRASS, [(0, 0, 1.4), (-0.5, 0, 1.75), hoop[11]], 0.14, seg=5, vary=0.04)
    for p in (hoop[0], hoop[-1]):
        b.ball(BRASS, 0.24, T(*p), sub=1)
    return b.finish("globe_stand")


def build_globe_ball():
    """The globe itself, about its own centre with its axis along Z: sea, a scatter of land, white at the poles."""
    b = B()
    radius = GLOBE[0]
    sea, land, sand, ice = C("#2F6F9A"), C("#3DAA6A"), C("#D9B36A"), C("#F4F1E8")
    for face in b.ball(sea, radius, sub=3, vary=0.05):
        p = face.calc_center_median() / radius
        # A few overlapping waves make blobs that pass for continents at this size.
        value = math.sin(p.x * 3.1 + 1.0) * math.cos(p.y * 2.7 - 0.4) + math.sin(p.z * 2.3 + p.x * 1.7) * 0.8 + math.cos(p.y * 4.1 + p.z * 2.0) * 0.35
        if abs(p.z) > 0.9:
            b.paint([face], ice, 0.03)
        elif value > 0.55:
            b.paint([face], sand if value > 1.05 else land, 0.08)
    return b.finish("globe_ball")


def build_passport():
    """A passport with a boarding pass tucked inside it, lying on the desk."""
    b = B()
    red = C("#6E1F2B")
    b.box(red, (3.1, 4.4, 0.08), T(0, 0, 0.04), bevel=0.03, vary=0.02)
    b.box(PAPER, (3.0, 4.2, 0.14), T(0.03, 0, 0.15), vary=0.02)
    b.box(red, (3.1, 4.4, 0.08), T(0, 0, 0.26), bevel=0.03, vary=0.02)
    gold = C("#C9A24A")
    m = T(0, 0, 0.305)
    for i, width in enumerate((1.9, 1.3)):
        b.box(gold, (width, 0.14, 0.012), m @ T(0, 1.55 - i * 0.28, 0), vary=0.0)
    # A plain made-up crest: a ring, a shield and a star. Not any real country's arms.
    b.lathe(gold, [(0.62, 0), (0.74, 0), (0.74, 0.012), (0.62, 0.012)], m @ T(0, 0.1, 0), seg=14, vary=0.0, caps=(False, False))
    b.prism(gold, [(-0.3, 0.3), (-0.3, -0.05), (0, -0.38), (0.3, -0.05), (0.3, 0.3)], 0.012, m @ T(0, 0.1, 0), vary=0.0)
    b.box(gold, (1.5, 0.14, 0.012), m @ T(0, -1.2, 0), vary=0.0)
    b.box(gold, (0.5, 0.3, 0.012), m @ T(0, -1.65, 0), vary=0.0)
    # The boarding pass, sticking out to the right.
    p = T(1.9, -0.3, 0.2) @ R("Z", -7)
    b.box(PAPER, (4.6, 2.0, 0.03), p, vary=0.0)
    b.box(GREEN, (4.6, 0.36, 0.012), p @ T(0, 0.82, 0.02), vary=0.0)
    for i in range(6):
        b.box(PRINT, (0.04, 0.16, 0.012), p @ T(1.2, -0.7 + i * 0.26, 0.02), vary=0.0)
    b.box(INK, (0.9, 0.26, 0.012), p @ T(0.2, 0.2, 0.02), vary=0.0)
    b.box(PRINT, (1.2, 0.1, 0.012), p @ T(0.35, -0.2, 0.02), vary=0.0)
    for i in range(7):
        b.box(INK, (0.06 + (i % 3) * 0.04, 0.9, 0.012), p @ T(1.5 + i * 0.12, -0.2, 0.02), vary=0.0)
    b.prism(INK, [(-0.3, 0), (0.3, 0.14), (0.1, 0), (0.3, -0.14)], 0.012, p @ T(0.95, 0.2, 0.02), vary=0.0)
    return b.finish("passport")


def build_goggles():
    """Swimming goggles: two blue lenses, a nose bridge and the strap lying in a loop behind."""
    b = B()
    for side in (-1, 1):
        m = T(side * 1.1, 0, 0.55) @ R("Y", side * 10) @ R("X", 60)
        b.lathe(INK_SOFT, [(0.6, 0), (0.95, 0.12), (1.0, 0.5), (0.86, 0.62), (0.8, 0.5)], m @ S(1.15, 0.85, 1), seg=10, vary=0.04, caps=(True, False))
        b.cyl(C("#58B4E8"), 0.92, 0.04, m @ T(0, 0, 0.5) @ S(1.15, 0.85, 1), seg=10, vary=0.06)
        b.box(C("#C9E8F8"), (0.4, 0.1, 0.012), m @ T(-0.3, 0.3, 0.53) @ R("Z", 30), vary=0.0)
    b.tube(INK_SOFT, [(-0.3, -0.15, 0.62), (0, -0.25, 0.72), (0.3, -0.15, 0.62)], 0.1, seg=4)
    strap = [(2.1, 0.2, 0.5), (3.2, 1.2, 0.2), (2.6, 3.4, 0.12), (0.2, 4.2, 0.12), (-2.4, 3.5, 0.12), (-3.2, 1.3, 0.2), (-2.1, 0.2, 0.5)]
    b.tube(GREEN, strap, 0.16, seg=4, vary=0.04)
    b.box(INK_SOFT, (0.5, 0.5, 0.3), T(0.3, 4.2, 0.16), bevel=0.05)
    return b.finish("goggles")


def build_dumbbell():
    """A hex dumbbell, along X: it rests on two flats, so it does not roll away."""
    b = B()
    # A six-sided weight turned so that one flat is down. Its middle is then this high.
    flat, r = R("Y", 90) @ R("Z", 30), 1.7
    z = r * math.cos(math.radians(30))
    b.cyl(C("#B9BEC4"), 0.36, 4.0, T(0, 0, z) @ R("Y", 90), seg=8, vary=0.03)
    for i in range(7):
        b.cyl(C("#8C9299"), 0.385, 0.14, T(-0.84 + i * 0.28, 0, z) @ R("Y", 90), seg=8, vary=0.0)
    for side in (-1, 1):
        b.cyl(BRASS, 0.55, 0.3, T(side * 1.55, 0, z) @ R("Y", 90), seg=8)
        b.cyl(INK_SOFT, r, 1.3, T(side * 2.35, 0, z) @ flat, seg=6, vary=0.05)
        b.cyl(GREEN, r * 0.8, 0.12, T(side * 3.03, 0, z) @ flat, seg=6, vary=0.0)
        b.cyl(INK_SOFT, r * 0.86, 0.5, T(side * 3.2, 0, z) @ flat, seg=6, r2=r * 0.86, vary=0.05)
    return b.finish("dumbbell")


def build_photos():
    """Three instant photos from a month in eastern Europe, fanned out: hills at dusk, a sea, a town."""
    b = B()
    def photo(m):
        b.box(PAPER, (3.2, 3.9, 0.04), m, vary=0.0)
        return m @ T(0, 0.3, 0.026)
    # Hills at dusk.
    p = photo(T(-2.9, 0.3, 0.02) @ R("Z", 12))
    b.box(C("#2B2F52"), (2.8, 2.8, 0.012), p, vary=0.0)
    b.box(C("#E28A5B"), (2.8, 1.0, 0.012), p @ T(0, -0.5, 0.004), vary=0.0)
    b.cyl(C("#F6D9A0"), 0.34, 0.012, p @ T(0.5, 0.1, 0.008), seg=10, vary=0.0)
    b.prism(C("#1C2A33"), [(-1.4, -1.4), (1.4, -1.4), (1.4, -0.6), (0.6, 0.2), (0.1, -0.5), (-0.6, 0.5), (-1.4, -0.4)], 0.012, p @ T(0, 0, 0.006), vary=0.0)
    # The sea, with a sail.
    p = photo(T(0.1, -0.2, 0.07) @ R("Z", -6))
    b.box(C("#9CD3E8"), (2.8, 2.8, 0.012), p, vary=0.0)
    b.box(C("#2F6F9A"), (2.8, 1.3, 0.012), p @ T(0, -0.75, 0.004), vary=0.0)
    b.prism(PAPER, [(-0.1, -0.35), (0.55, -0.35), (-0.1, 0.75)], 0.012, p @ T(-0.2, 0, 0.008), vary=0.0)
    b.box(C("#B8433A"), (1.0, 0.16, 0.012), p @ T(0.0, -0.48, 0.012), vary=0.0)
    b.cyl(C("#F6D9A0"), 0.26, 0.012, p @ T(0.85, 0.85, 0.008), seg=10, vary=0.0)
    # A town: roofs and a couple of domes.
    p = photo(T(3.0, 0.4, 0.12) @ R("Z", -19))
    b.box(C("#F3D9B0"), (2.8, 2.8, 0.012), p, vary=0.0)
    for x, width, height, colour in ((-0.95, 0.8, 1.3, "#C96A3F"), (-0.1, 0.9, 1.9, "#E9DDC2"), (0.85, 0.9, 1.5, "#B8433A")):
        b.box(C(colour), (width, height, 0.012), p @ T(x, -1.4 + height / 2, 0.006), vary=0.0)
        b.cyl(C("#2F6F7A"), width * 0.4, 0.012, p @ T(x, -1.4 + height, 0.01), seg=10, vary=0.0)
    b.box(C("#E2B23C"), (1.6, 0.5, 0.02), T(3.1, 2.25, 0.16) @ R("Z", -24), vary=0.0)
    return b.finish("photos")


# The cork board on the wall behind the skills: how wide and tall its cork is.
CORK = (34.0, 10.6)


def build_corkboard():
    """A cork board in an oak frame, facing -Y, with a few things already pinned to it.
    The sticky notes are the scene's: one for each skill."""
    b = B(textured=True, tile=DESK_TILE)
    wide, tall = CORK
    bar = 0.9
    b.box(C("#B98658"), (wide, 0.3, tall), T(0, -0.15, 0), mat="plaster", vary=0.0, tile=5.0)
    oak = C("#9A6A44")
    for sx in (-1, 1):
        b.box(oak, (bar, 0.7, tall + bar * 2), T(sx * (wide / 2 + bar / 2), -0.35, 0), bevel=0.14, mat="timber", vary=0.03)
    for sz in (-1, 1):
        b.box(oak, (wide, 0.7, bar), T(0, -0.35, sz * (tall / 2 + bar / 2)), bevel=0.14, mat="timber", vary=0.03)
    return b.finish("corkboard")


def build_pin():
    """A drawing pin, point into the wall (+Y). Nearly white, tinted by the scene."""
    b = B()
    b.lathe(C("#FFFFFF"), [(0.3, 0), (0.34, 0.1), (0.16, 0.18), (0.14, 0.42), (0.3, 0.5), (0.26, 0.6), (0, 0.62)], R("X", 90), seg=8, vary=0.04)
    return b.finish("pin")


# =============================================================================
# Exporting, and pictures to check the models by
# =============================================================================

def texture_gain():
    """Works out how much each texture darkens what it is laid over, from the pictures themselves,
    so faces that use one can be brightened to make up for it."""
    for name in SURFACES[1:]:
        path = os.path.join(TEXTURE_DIR, name + ".png")
        if not os.path.exists(path):
            continue
        image = bpy.data.images.load(path)
        pixels = list(image.pixels)
        # Every 16th pixel is plenty for an average. The values are sRGB, the sum has to be in linear light.
        sample = [_linear(v) for i in range(0, len(pixels), 64) for v in pixels[i:i + 3]]
        mean = sum(sample) / len(sample)
        # Never more than a third brighter: past that pale colours wash out to white.
        BRIGHTEN[name] = min(1.34, 1.0 / mean)
        bpy.data.images.remove(image)
        print("texture", name, "mean", round(mean, 3))


def export(name, obj):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    path = os.path.join(OUT_DIR, name + ".glb")
    base = dict(filepath=path, export_format="GLB", use_selection=True, export_apply=True, export_yup=True)
    # The vertex colour option was renamed between Blender versions, so try the newer spelling first.
    for extra in (dict(export_vertex_color="ACTIVE", export_all_vertex_colors=False), dict(export_vertex_color="ACTIVE"), dict(export_colors=True), dict()):
        try:
            bpy.ops.export_scene.gltf(**base, **extra)
            tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
            print("exported", name, "triangles", tris, "size", [round(d, 2) for d in obj.dimensions])
            return
        except TypeError as err:
            print("retrying export without", list(extra), "-", err)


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
        diffuse = tree.nodes.new("ShaderNodeBsdfDiffuse")
        colour = tree.nodes.new("ShaderNodeVertexColor")
        colour.layer_name = "Color"
        tree.links.new(diffuse.outputs["BSDF"], output.inputs["Surface"])
        path = os.path.join(TEXTURE_DIR, name + ".png")
        if name == "plain" or not os.path.exists(path):
            tree.links.new(colour.outputs["Color"], diffuse.inputs["Color"])
            continue
        picture_node = tree.nodes.new("ShaderNodeTexImage")
        picture_node.image = bpy.data.images.load(path)
        times = tree.nodes.new("ShaderNodeVectorMath")
        times.operation = "MULTIPLY"
        tree.links.new(colour.outputs["Color"], times.inputs[0])
        tree.links.new(picture_node.outputs["Color"], times.inputs[1])
        tree.links.new(times.outputs["Vector"], diffuse.inputs["Color"])


def render_sheets(objects):
    """Renders the models six to a picture, each scaled to fill its own cell, so a whole batch can
    be judged at a glance. Two pictures per batch: from the front left, and from the back right."""
    os.makedirs(SHEET_DIR, exist_ok=True)
    add_preview_textures()
    scene = bpy.context.scene
    for engine in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT", "CYCLES"):
        try:
            scene.render.engine = engine
            break
        except TypeError:
            continue
    scene.view_settings.view_transform = "Standard"
    scene.render.resolution_x, scene.render.resolution_y = 1800, 1200
    world = bpy.data.worlds.new("backdrop")
    world.use_nodes = True
    background = world.node_tree.nodes["Background"]
    background.inputs["Color"].default_value = (0.2, 0.22, 0.25, 1)
    background.inputs["Strength"].default_value = 1.0
    scene.world = world
    sun_data = bpy.data.lights.new("sun", "SUN")
    sun_data.energy = 3.0
    sun = bpy.data.objects.new("sun", sun_data)
    scene.collection.objects.link(sun)
    cam_data = bpy.data.cameras.new("sheet")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = 3.0
    cam = bpy.data.objects.new("sheet", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    names = list(objects)
    for o in objects.values():
        o.hide_render = True
    for start in range(0, len(names), 6):
        batch = names[start:start + 6]
        for view, direction in (("front", Vector((-0.5, -1.0, 0.55))), ("back", Vector((0.6, 1.0, 0.5)))):
            direction.normalize()
            across = Z_AXIS.cross(-direction).normalized() * -1
            upward = across.cross(direction).normalized()
            sun.rotation_euler = (direction + upward * 0.5 - across * 0.6).to_track_quat("Z", "Y").to_euler()
            copies = []
            for i, name in enumerate(batch):
                source = objects[name]
                corners = [Vector(c) for c in source.bound_box]
                lo = Vector((min(c.x for c in corners), min(c.y for c in corners), min(c.z for c in corners)))
                hi = Vector((max(c.x for c in corners), max(c.y for c in corners), max(c.z for c in corners)))
                scale = 0.92 / max(0.001, (hi - lo).length)
                copy = source.copy()
                copy.hide_render = False
                cell = across * (i % 3 - 1) * 1.0 + upward * (0.5 - i // 3) * 1.0
                copy.scale = (scale, scale, scale)
                copy.location = cell - (lo + hi) / 2 * scale
                scene.collection.objects.link(copy)
                copies.append(copy)
            cam.location = direction * 30
            cam.rotation_euler = (-direction).to_track_quat("-Z", "Y").to_euler()
            scene.render.filepath = os.path.join(SHEET_DIR, "%02d-%s.png" % (start // 6, view))
            print("sheet", start // 6, view, batch)
            bpy.ops.render.render(write_still=True)
            for copy in copies:
                bpy.data.objects.remove(copy)
    print("sheets", SHEET_DIR)


BUILDERS = {}


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    os.makedirs(OUT_DIR, exist_ok=True)
    texture_gain()
    objects = {}
    for name, build in BUILDERS.items():
        if ONLY and name not in ONLY:
            continue
        # Each model gets its own run of random numbers, seeded by its name, so changing one model
        # never reshuffles the tints and wobbles of the others.
        random.seed(name)
        objects[name] = build()
    for name, obj in objects.items():
        export(name, obj)
    if SHEET_DIR:
        render_sheets(objects)


BUILDERS.update({
    "studio": build_studio, "office_desk": build_office_desk, "monitor": build_monitor, "keyboard": build_keyboard,
    "mouse": build_mouse, "chair_base": build_chair_base, "chair_seat": build_chair_seat, "shelf": build_shelf,
    "book": build_book, "board": build_board, "sofa": build_sofa, "rug": build_rug, "table": build_table,
    "floor_lamp": build_floor_lamp, "pendant": build_pendant, "cat_body": build_cat_body, "cat_head": build_cat_head,
    "pot": build_pot, "leaves": build_leaves, "flower": build_flower, "clock": build_clock, "mug": build_mug,
    "snowglobe": build_snowglobe, "frames": build_frames, "mountain": build_mountain,
    # The desk.
    "desktop": build_desktop, "desk_lamp": build_desk_lamp, "cv_sheet": build_cv_sheet, "pen": build_pen,
    "pencil": build_pencil, "pen_pot": build_pen_pot, "rubber_duck": build_rubber_duck, "books": build_books,
    "certificate": build_certificate, "notebook": build_notebook, "laptop_base": build_laptop_base,
    "laptop_lid": build_laptop_lid, "phone": build_phone, "clipboard": build_clipboard, "house": build_house,
    "a_frame": build_a_frame, "tape": build_tape, "cards": build_cards, "boxes": build_boxes,
    "tape_roll": build_tape_roll, "paper_plane": build_paper_plane, "tablet": build_tablet,
    "stopwatch": build_stopwatch, "blocks": build_blocks, "sticky": build_sticky, "sticky_pad": build_sticky_pad,
    "headphones": build_headphones, "globe_stand": build_globe_stand, "globe_ball": build_globe_ball,
    "passport": build_passport, "goggles": build_goggles, "dumbbell": build_dumbbell, "photos": build_photos,
    "corkboard": build_corkboard, "pin": build_pin,
})

main()
