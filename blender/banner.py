"""Баннер репозитория: python banner.py <сэмплы> <масштаб %> <скриншот окна.png>"""
import sys, runpy, pathlib, math
ARGS = sys.argv[1:]; HERE = pathlib.Path(__file__).resolve().parent
src = (HERE / "lamp.py").read_text().split('if WHAT == "blend":')[0]     # берём из сцены программы материалы и саму лампу
sys.argv = ["lamp.py", "banner", ARGS[0], ARGS[1]]; exec(compile(src, "lamp.py", "exec"))
sc.render.resolution_x, sc.render.resolution_y = 2400, 1200; c.max_bounces = 7
lin = lambda h: tuple((int(h[i:i + 2], 16) / 255) ** 2.2 for i in (1, 3, 5))
def hang(x, y, z, col, power=1.0, size=1.0):
    root = bpy.data.objects.new("Подвес", None); sc.collection.objects.link(root)
    for o in lamp(True):
        o.parent = root
        for m in o.data.materials:
            if m.name.startswith("колба"):
                b = m.node_tree.nodes["Principled BSDF"]; b.inputs["Emission Color"].default_value = (*lin(col), 1)
                for n in m.node_tree.nodes:
                    if n.bl_idname == "ShaderNodeMix": n.inputs["A"].default_value = 11 * power
                    if n.bl_idname == "ShaderNodeSeparateXYZ": tc = m.node_tree.nodes.new("ShaderNodeTexCoord"); m.node_tree.links.new(tc.outputs["Object"], n.inputs[0])
    root.location = (x, y, z); root.scale = (size,) * 3
wall = mat("стена", (.30, .30, .32), .78); nt = wall.node_tree; n = nt.nodes.new("ShaderNodeTexNoise"); n.inputs["Scale"].default_value = 3; n.inputs["Detail"].default_value = 9
bp = nt.nodes.new("ShaderNodeBump"); bp.inputs["Strength"].default_value = .10; nt.links.new(n.outputs[0], bp.inputs["Height"]); nt.links.new(bp.outputs[0], nt.nodes["Principled BSDF"].inputs["Normal"])
bpy.ops.mesh.primitive_plane_add(size=60, location=(0, 3.2, 0), rotation=(math.radians(90), 0, 0)); shade(bpy.context.object, wall)
bpy.ops.mesh.primitive_plane_add(size=60, location=(0, 0, -3.45)); shade(bpy.context.object, mat("пол", (.035, .035, .04), .16, coat=.5))
MOODS = (("Ambient", -5.9, .4, .35, "#1450ff", 1.0, 1), ("Groove", -4.0, 1.3, 1.7, "#6a20ff", 1.0, .92), ("Drive", -2.2, .2, .95, "#ff1fa0", .95, 1),
         ("Rage", 1.6, 2.0, 2.92, "#ff1a0a", .95, .85), ("Rest", 4.5, 2.1, 2.95, "#ff7a14", .85, .85), ("Tender", 7.6, 2.0, 3.08, "#ffb87a", .75, .85))
for name, x, y, z, col, power, size in MOODS: hang(x, y, z, col, power, size)
# окно программы: стеклянная плитка со снимком
W_, H_, R_ = 7.5, 4.955, .34; ring = []
for cx, cy, a0 in ((W_ / 2 - R_, H_ / 2 - R_, 0), (-W_ / 2 + R_, H_ / 2 - R_, 90), (-W_ / 2 + R_, -H_ / 2 + R_, 180), (W_ / 2 - R_, -H_ / 2 + R_, 270)):
    ring += [(cx + R_ * math.cos(math.radians(a0 + q * 6)), cy + R_ * math.sin(math.radians(a0 + q * 6))) for q in range(16)]
k = len(ring); v = [(x, 0, z) for x, z in ring] + [(x, .16, z) for x, z in ring]
me = bpy.data.meshes.new("Окно"); me.from_pydata(v, [], [tuple(range(k))[::-1], tuple(range(k, 2 * k))] + [(i, (i + 1) % k, (i + 1) % k + k, i + k) for i in range(k)]); uv = me.uv_layers.new()
for poly in me.polygons:
    for li in poly.loop_indices: p = me.vertices[me.loops[li].vertex_index].co; uv.data[li].uv = (p.x / W_ + .5, p.z / H_ + .5)
win = bpy.data.objects.new("Окно", me); sc.collection.objects.link(win)
shot = mat("снимок", (0, 0, 0), .12, coat=.0); nt = shot.node_tree; tx = nt.nodes.new("ShaderNodeTexImage"); tx.image = bpy.data.images.load(ARGS[2]); b = nt.nodes["Principled BSDF"]
nt.links.new(tx.outputs["Color"], b.inputs["Emission Color"]); b.inputs["Emission Strength"].default_value = .92; b.inputs["Specular IOR Level"].default_value = .25
me.materials.append(shot); me.materials.append(mat("торец", (.25, .25, .27), .25, 1))
for i, poly in enumerate(me.polygons): poly.material_index = 0 if i == 0 else 1
win.location = (3.75, -1.5, -.93); win.rotation_euler = (math.radians(-2), 0, math.radians(-13))
area((-2, -9, 7), (2, 0, 0), 5, 60); world(.006)
camera((0, -17.5, .25), (0, 0, -.12), 36)
sc.render.filepath = str(HERE / "out" / "banner.png"); bpy.ops.render.render(write_still=True)
from bpy_extras.object_utils import world_to_camera_view as project; import json, mathutils
marks = []
for name, x, y, z, *_, size in MOODS:
    p = project(sc, sc.camera, mathutils.Vector((x, y, z - .86 * size))); marks.append([name, round(p.x * 1920), round((1 - p.y) * 960)])
(HERE / "out" / "marks.js").write_text("const MARKS = " + json.dumps(marks))
