"""Auracover: сцена с лампой. Проходы света рендерятся отдельно, цвет накладывает программа.
   python lamp.py <проход> <сэмплы> <масштаб %>      проходы: room_amb room_light lamp_body lamp_glow knob button cap blend"""
import bpy, math, sys
import pathlib; OUT = pathlib.Path(__file__).resolve().parent / "out"
from mathutils import Vector
WHAT = sys.argv[1]; SAMPLES = int(sys.argv[2]); SCALE = int(sys.argv[3])
W, H = 1264, 1416             # блок 632x708, двойная плотность

bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = "CYCLES"; c = sc.cycles
c.samples = SAMPLES; c.use_denoising = True; c.denoiser = "OPENIMAGEDENOISE"; c.max_bounces = 10; c.caustics_refractive = False; c.caustics_reflective = False
sc.render.resolution_x, sc.render.resolution_y, sc.render.resolution_percentage = W, H, SCALE
sc.render.image_settings.file_format = "PNG"; sc.render.image_settings.color_mode = "RGBA"; sc.render.image_settings.color_depth = "16"
sc.view_settings.view_transform = "Standard"
sc.world = bpy.data.worlds.new("w"); sc.world.use_nodes = True
def world(v): sc.world.node_tree.nodes["Background"].inputs[0].default_value = (v, v, v * 1.05, 1); sc.world.node_tree.nodes["Background"].inputs[1].default_value = 1
world(0)

def mat(name, color=(.8, .8, .8), rough=.5, metal=0, emit=None, trans=0, ior=1.45, coat=0, sss=0):
    m = bpy.data.materials.new(name); m.use_nodes = True; b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1); b.inputs["Roughness"].default_value = rough; b.inputs["Metallic"].default_value = metal
    b.inputs["Transmission Weight"].default_value = trans; b.inputs["IOR"].default_value = ior; b.inputs["Coat Weight"].default_value = coat
    b.inputs["Coat Roughness"].default_value = .15; b.inputs["Subsurface Weight"].default_value = sss
    if emit: b.inputs["Emission Color"].default_value = (*emit[0], 1); b.inputs["Emission Strength"].default_value = emit[1]
    return m
def shade(o, m, bevel=0, seg=6):
    o.data.materials.append(m)
    if bevel:
        x = o.modifiers.new("b", "BEVEL"); x.width = bevel; x.segments = seg; x.limit_method = "ANGLE"; x.angle_limit = math.radians(40)
    for p in o.data.polygons: p.use_smooth = True
    return o
def lathe(name, pts, m, seg=128, z=0):
    """Тело вращения по профилю [(радиус, высота)]"""
    v, f = [], []
    for r, h in pts:
        for i in range(seg): a = 2 * math.pi * i / seg; v.append((r * math.cos(a), r * math.sin(a), h + z))
    for j in range(len(pts) - 1):
        for i in range(seg): k = (i + 1) % seg; f.append((j * seg + i, j * seg + k, (j + 1) * seg + k, (j + 1) * seg + i))
    me = bpy.data.meshes.new(name); me.from_pydata(v, [], f); me.validate(); o = bpy.data.objects.new(name, me); sc.collection.objects.link(o)
    bpy.context.view_layer.objects.active = o; o.select_set(True); bpy.ops.object.mode_set(mode="EDIT"); bpy.ops.mesh.select_all(action="SELECT"); bpy.ops.mesh.remove_doubles(threshold=1e-5); bpy.ops.mesh.normals_make_consistent(inside=False); bpy.ops.object.mode_set(mode="OBJECT"); o.select_set(False)
    return shade(o, m)
def curve(pts, steps=24):
    """Сглаживание профиля Catmull-Rom"""
    out = []
    P = [pts[0]] + pts + [pts[-1]]
    for i in range(1, len(P) - 2):
        for s in range(steps):
            t = s / steps; a, b, c_, d = P[i - 1], P[i], P[i + 1], P[i + 2]
            out.append(tuple(max(0, .5 * (2 * b[k] + (c_[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c_[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c_[k] + d[k]) * t ** 3)) if k == 0 else .5 * (2 * b[k] + (c_[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c_[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c_[k] + d[k]) * t ** 3) for k in (0, 1)))
    return out + [pts[-1]]
def area(loc, target, size, power, sy=None, color=(1, 1, 1)):
    l = bpy.data.lights.new("a", "AREA"); l.size = size; l.energy = power; l.color = color
    if sy: l.shape = "RECTANGLE"; l.size_y = sy
    o = bpy.data.objects.new("a", l); sc.collection.objects.link(o); o.location = loc
    o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler(); o.visible_camera = False; return o
def camera(loc, target, lens=85, ortho=None):
    cd = bpy.data.cameras.new("c"); o = bpy.data.objects.new("c", cd); sc.collection.objects.link(o); o.location = loc
    o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler(); cd.lens = lens
    if ortho: cd.type = "ORTHO"; cd.ortho_scale = ortho
    sc.camera = o; return o
def box(name, loc, dim, m, bevel):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc); o = bpy.context.object; o.name = name; o.scale = dim; bpy.ops.object.transform_apply(scale=True); return shade(o, m, bevel, 10)

# ---------------------------------------------------------------- лампа (метры * 10)
Z0 = 0  # центр колбы
def lamp(on):
    glass = mat("колба", (.93, .93, .92), .32, sss=.25, coat=.25, emit=((1, 1, 1), 5.0) if on else None)
    if on:
        nt = glass.node_tree; N = nt.nodes.new; lw = N("ShaderNodeLayerWeight"); lw.inputs["Blend"].default_value = .5
        geo = N("ShaderNodeNewGeometry"); sep = N("ShaderNodeSeparateXYZ"); nt.links.new(geo.outputs["Position"], sep.inputs[0])
        rz = N("ShaderNodeMapRange"); rz.inputs["From Min"].default_value = .42; rz.inputs["From Max"].default_value = -.35; rz.inputs["To Min"].default_value = .75; rz.inputs["To Max"].default_value = 1.7; nt.links.new(sep.outputs["Z"], rz.inputs["Value"])
        rf = N("ShaderNodeMapRange"); rf.inputs["From Min"].default_value = 0; rf.inputs["From Max"].default_value = 1; rf.inputs["To Min"].default_value = 1; rf.inputs["To Max"].default_value = .42; nt.links.new(lw.outputs["Facing"], rf.inputs["Value"])
        mul = N("ShaderNodeMath"); mul.operation = "MULTIPLY"; nt.links.new(rz.outputs[0], mul.inputs[0]); nt.links.new(rf.outputs[0], mul.inputs[1])
        lp = N("ShaderNodeLightPath"); st = N("ShaderNodeMix"); st.inputs["A"].default_value = 7.5; nt.links.new(lp.outputs["Is Camera Ray"], st.inputs["Factor"]); nt.links.new(mul.outputs[0], st.inputs["B"])
        nt.links.new(st.outputs[0], nt.nodes["Principled BSDF"].inputs["Emission Strength"])
    white = mat("корпус", (.86, .86, .85), .38, coat=.15)
    black = mat("патрон", (.018, .018, .02), .33, coat=.4)
    steel = mat("кольцо", (.75, .74, .72), .22, 1)
    parts = [lathe("Колба", curve([(0, -.62), (.2, -.592), (.40, -.47), (.55, -.27), (.61, -.02), (.585, .2), (.52, .36)]), glass)]
    parts.append(lathe("Корпус", [(.0, .355)] + [(.522, .356), (.53, .362), (.532, .375)] + curve([(.525, .40), (.47, .62), (.395, .86), (.335, 1.03), (.325, 1.08)], 10) + [(.31, 1.095), (0, 1.095)], white))
    parts.append(lathe("Кольцо", [(0, 1.09), (.30, 1.09), (.315, 1.10), (.315, 1.135), (.30, 1.145), (0, 1.145)], steel))
    parts.append(lathe("Патрон", [(0, 1.14), (.36, 1.14), (.385, 1.155), (.39, 1.18), (.39, 1.78), (.38, 1.82), (.34, 1.85), (.14, 1.87), (.1, 1.90), (.085, 1.98), (.075, 2.0), (0, 2.0)], black))
    for z in (1.32, 1.36, 1.40): parts.append(lathe("Рифление", [(.388, z - .008), (.397, z), (.388, z + .008)], black))
    parts.append(lathe("Провод", [(.032, 1.98), (.032, 9)], black, 24))
    return parts
def room():
    wall = mat("штукатурка", (.62, .62, .63), .85)
    nt = wall.node_tree; n = nt.nodes.new("ShaderNodeTexNoise"); n.inputs["Scale"].default_value = 26; n.inputs["Detail"].default_value = 9
    bmp = nt.nodes.new("ShaderNodeBump"); bmp.inputs["Strength"].default_value = .10; bmp.inputs["Distance"].default_value = .05
    nt.links.new(n.outputs[0], bmp.inputs["Height"]); nt.links.new(bmp.outputs[0], nt.nodes["Principled BSDF"].inputs["Normal"])
    pts = [(-9, -3.05), (.55, -3.05)] + [(.55 + 1.1 * math.sin(a), -1.95 - 1.1 * math.cos(a)) for a in [i * math.pi / 2 / 16 for i in range(1, 17)]] + [(1.65, 9)]
    v = [(x, y, z) for y, z in pts for x in (-12, 12)]; f = [(2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2) for i in range(len(pts) - 1)]
    me = bpy.data.meshes.new("Стена"); me.from_pydata(v, [], f); o = bpy.data.objects.new("Стена", me); sc.collection.objects.link(o); shade(o, wall)
    a = mat("матовый", (.70, .70, .71), .55); b = mat("тёмный", (.05, .05, .055), .28, coat=.5)
    box("Ступень", (-1.75, .25, -2.72), (2.5, 1.5, .66), a, .14)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=128, ring_count=64, radius=.50, location=(-1.30, .1, -1.89)); shade(bpy.context.object, b)
    ring = lathe("Диск", [(.0, -.09), (.72, -.09), (.76, -.075), (.78, -.04), (.78, .04), (.76, .075), (.72, .09), (0, .09)], a); ring.rotation_euler = (math.radians(90), 0, math.radians(14)); ring.location = (-2.35, .72, -1.61)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=96, ring_count=48, radius=.24, location=(.15, -.35, -2.81)); shade(bpy.context.object, a)

def hero_camera(): camera((0, -15, -.35), (0, 0, -.18), 87)
def studio():
    area((-4.5, -5, 4), (0, 0, .3), 2.2, 330, 4); area((5, -3, 1.5), (0, 0, .4), 1.2, 190, 5); area((0, 4, 5), (0, 0, .5), 4, 160)

def icon():
    n = 220; e = 4.2; R = 1.0; ring = []
    for i in range(n):
        a = 2 * math.pi * i / n; cs, sn = math.cos(a), math.sin(a); ring.append((math.copysign(abs(cs) ** (2 / e), cs) * R, math.copysign(abs(sn) ** (2 / e), sn) * R))
    prof = [(0, -.2), (1, -.2)] + [(1 - .055 * (1 - math.cos(a)), .055 * math.sin(a) - .055) for a in [j * math.pi / 2 / 12 for j in range(13)]] + [(0, 0)]
    v = [(x * s_, y * s_, z) for s_, z in prof for x, y in ring]; f = [(j * n + i, j * n + (i + 1) % n, (j + 1) * n + (i + 1) % n, (j + 1) * n + i) for j in range(len(prof) - 1) for i in range(n)]
    me = bpy.data.meshes.new("Плитка"); me.from_pydata(v, [], f); o = bpy.data.objects.new("Плитка", me); sc.collection.objects.link(o); shade(o, mat("плитка", (.012, .012, .014), .30, coat=.6))
    # видна только сфера колбы: горловина уходит в темноту
    g = mat("сфера", (.02, .02, .022), .16, coat=1); nt = g.node_tree; N = nt.nodes.new
    geo = N("ShaderNodeNewGeometry"); sep = N("ShaderNodeSeparateXYZ"); nt.links.new(geo.outputs["Normal"], sep.inputs[0])
    mr = N("ShaderNodeMapRange"); mr.inputs["From Min"].default_value = .95; mr.inputs["From Max"].default_value = -1.0; nt.links.new(sep.outputs["Y"], mr.inputs["Value"])
    cr = N("ShaderNodeValToRGB"); el = cr.color_ramp.elements; cr.color_ramp.interpolation = "B_SPLINE"
    for p, c_ in ((0, (0, 0, 0, 1)), (.34, (.004, .003, .008, 1)), (.47, (.10, .02, .07, 1)), (.57, (.85, .20, .05, 1)), (.68, (1, .66, .36, 1)), (.80, (1, .95, .88, 1)), (1, (1, 1, 1, 1))):
        x = el.new(p) if p not in (0, 1) else (el[0] if p == 0 else el[-1]); x.color = c_
    nt.links.new(mr.outputs[0], cr.inputs[0]); nt.links.new(cr.outputs[0], nt.nodes["Principled BSDF"].inputs["Emission Color"]); nt.nodes["Principled BSDF"].inputs["Emission Strength"].default_value = 1.1
    bpy.ops.mesh.primitive_uv_sphere_add(segments=192, ring_count=96, radius=.64, location=(0, 0, .30)); shade(bpy.context.object, g)
    area((-.6, 4.6, 1.5), (0, .5, .3), 3.0, 120, .8)
    sc.render.resolution_x = sc.render.resolution_y = 1024; camera((0, 0, 10), (0, 0, 0), ortho=2.12); world(.02); sc.render.film_transparent = True

if WHAT == "blend":
    lamp(True); room(); hero_camera(); studio(); bpy.ops.wm.save_as_mainfile(filepath=str(OUT / "auracover-lamp.blend")); sys.exit()
if WHAT in ("room_amb", "room_light"):
    room(); hero_camera()
    if WHAT == "room_amb":
        world(.010); area((-6, -6, 6), (-.5, 1, -1.2), 3, 62, color=(.86, .92, 1)); area((7, -3, 1), (0, 1.6, -1), 1.5, 16, 6, color=(1, .92, .84))
    else:
        for o in lamp(True): o.visible_camera = False
elif WHAT == "lamp_body":
    lamp(False); hero_camera(); studio(); world(.05); sc.render.film_transparent = True
elif WHAT == "lamp_glow":
    lamp(True); hero_camera(); sc.render.film_transparent = True; before = set(bpy.data.objects); room()
    for o in set(bpy.data.objects) - before: o.visible_camera = False
    # отражённый от комнаты свет на корпусе и патроне
    area((0, -3.2, -2.2), (0, 0, .8), 2.4, 60); area((2.6, 1.2, -.8), (0, 0, 1), 1.2, 40); area((-2.6, 1.2, -.8), (0, 0, 1), 1.2, 40)
elif WHAT == "icon":
    icon()
elif WHAT in ("knob", "knob_rim", "button", "button_rim", "cap", "cap_rim", "caph", "caph_rim"):
    kind, rim = WHAT.split("_")[0], WHAT.endswith("_rim")
    sc.render.resolution_x = sc.render.resolution_y = {"knob": 640, "button": 400, "cap": 320, "caph": 320}[kind]
    porcelain = mat("фарфор", (.86, .855, .85), .34, coat=.35)
    if kind == "knob":
        lathe("Ручка", [(0, .62), (.80, .62)] + [(.80 + .12 * math.sin(a), .50 + .12 * math.cos(a)) for a in [i * math.pi / 2 / 10 for i in range(1, 11)]] + [(.935, .2), (.955, .06), (.95, 0)], porcelain, 256)
        lathe("Чаша", [(0, .6205), (.60, .6205)], porcelain, 256)
        camera((0, 0, 10), (0, 0, 0), ortho=3.1)
    elif kind == "button":
        lathe("Кнопка", curve([(0, .30), (.4, .315), (.72, .36), (.86, .37), (.94, .30), (.96, .12), (.95, 0)], 10), porcelain, 256); camera((0, 0, 10), (0, 0, 0), ortho=3.1)
    else:
        box("Ползунок", (0, 0, .28), (1.15, 1.9, .56), porcelain, .2); box("Риска", (0, 0, .565), (.8, .07, .02) if kind == "cap" else (.07, 1.1, .02), mat("риска", (.05, .05, .05), .4), .008); camera((0, 0, 10), (0, 0, 0), ortho=3.3)
    bpy.ops.mesh.primitive_plane_add(size=20); fl = bpy.context.object; fl.is_shadow_catcher = not rim
    if rim:
        fl.hide_render = True; area((-5, 1.2, .9), (0, 0, .35), 1.2, 160, 1.2)
    else:
        area((-1.8, 4.2, 7), (0, 0, 0), 3.4, 330); area((2, -2, 8), (0, 0, 0), 6, 150); world(.42)
    sc.render.film_transparent = True
if WHAT in ("desk", "puck", "puck_glow", "floor"):
    sc.render.film_transparent = WHAT != "floor"
    if WHAT == "floor":
        fl = mat("пол", (.78, .77, .75), .6); nt = fl.node_tree; N = nt.nodes.new; L = nt.links.new
        n = N("ShaderNodeTexNoise"); n.inputs["Scale"].default_value = 5; n.inputs["Detail"].default_value = 12; n.inputs["Roughness"].default_value = .62
        r = N("ShaderNodeValToRGB"); r.color_ramp.elements[0].position = .32; r.color_ramp.elements[0].color = (.50, .50, .50, 1); r.color_ramp.elements[1].position = .7; r.color_ramp.elements[1].color = (.80, .80, .80, 1)
        L(n.outputs[0], r.inputs[0]); L(r.outputs[0], nt.nodes["Principled BSDF"].inputs["Base Color"]); b = N("ShaderNodeBump"); b.inputs["Strength"].default_value = .12; L(n.outputs[0], b.inputs["Height"]); L(b.outputs[0], nt.nodes["Principled BSDF"].inputs["Normal"])
        for i in range(4):
            for j in range(4): box("Плита", (i - 1.5, j - 1.5, -.05), (.992, .992, .1), fl, .006)
        bpy.ops.mesh.primitive_plane_add(size=8, location=(0, 0, -.03)); shade(bpy.context.object, mat("шов", (.12, .12, .12), .9))
        area((-3, 3, 4), (0, 0, 0), 5, 260); world(.55); sc.render.resolution_x = sc.render.resolution_y = 1100; camera((0, 0, 10), (0, 0, 0), ortho=4)
    elif WHAT == "desk":
        top = mat("стол", (.030, .030, .033), .42, coat=.3); alu = mat("металл", (.55, .55, .56), .32, 1); por = mat("фарфор", (.80, .795, .79), .36, coat=.3); dark = mat("пластик", (.018, .018, .02), .35, coat=.4); cloth = mat("ткань", (.10, .10, .11), .9)
        box("Стол", (0, -.17, .72), (1.42, .66, .04), top, .018)
        box("Подставка", (0, -.02, .755), (.26, .18, .02), alu, .01); box("Ножка", (0, .02, .9), (.05, .03, .3), alu, .008)
        box("Монитор", (0, .0, 1.05), (.66, .045, .38), dark, .012); box("Экран", (0, -.026, 1.05), (.63, .004, .35), mat("экран", (.7, .8, 1), .3, emit=((.55, .72, 1), 5)), .001)
        box("Коврик", (.02, -.32, .745), (.62, .24, .004), cloth, .002); box("Клавиатура", (-.05, -.32, .757), (.36, .125, .018), por, .008)
        for r_ in range(4):
            for q in range(12): box("Клавиша", (-.05 - .155 + q * .0282, -.32 + .042 - r_ * .028, .768), (.0235, .0235, .008), por, .003)
        bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24, radius=.034, location=(.235, -.325, .755)); m_ = bpy.context.object; m_.scale = (.85, 1.35, .6); shade(m_, por)
        lathe("Кружка", [(0, .05), (.034, .05), (.036, .0), (.04, 0), (.042, .09), (.036, .092), (.034, .06), (0, .06)], por, 64, .74).location = (-.55, -.25, 0)
        box("Сиденье", (0, -.86, .46), (.50, .48, .09), cloth, .045); box("Спинка", (0, -1.13, .75), (.46, .07, .55), cloth, .034)
        for sx in (-1, 1): box("Подлокотник", (sx * .29, -.90, .66), (.05, .28, .03), dark, .014)
        bpy.ops.mesh.primitive_plane_add(size=20); bpy.context.object.is_shadow_catcher = True
        area((-1.6, 2.4, 4), (0, -.4, .4), 1.6, 70); area((1.5, -2, 4), (0, -.4, .4), 3, 26); world(.30)
        sc.render.resolution_x = sc.render.resolution_y = 880; camera((0, -.4, 10), (0, -.4, 0), ortho=2.0)
    else:
        lit = WHAT == "puck_glow"
        por = mat("фарфор", (.86, .855, .85), .34, coat=.35)
        lathe("Шайба", [(0, .16), (.60, .16), (.66, .20)] + [(.80 + .16 * math.sin(a), .22 + .12 * math.cos(a)) for a in [i * math.pi / 2 / 10 for i in range(0, 11)]] + [(.97, .08), (.96, 0)], por, 256)
        dome = mat("купол", (.90, .90, .89), .28, sss=.2, coat=.6, emit=((1, 1, 1), 3.2) if lit else None)
        bpy.ops.mesh.primitive_uv_sphere_add(segments=128, ring_count=64, radius=.56, location=(0, 0, .14)); shade(bpy.context.object, dome)
        bpy.ops.mesh.primitive_plane_add(size=20); bpy.context.object.is_shadow_catcher = True
        if lit: bpy.context.object.hide_render = True
        else: area((-1.8, 4.2, 7), (0, 0, 0), 3.4, 330); area((2, -2, 8), (0, 0, 0), 6, 150); world(.42)
        sc.render.resolution_x = sc.render.resolution_y = 360; camera((0, 0, 10), (0, 0, 0), ortho=3.1)
sc.render.filepath = str(OUT / f"{WHAT}.png")
bpy.ops.render.render(write_still=True)
