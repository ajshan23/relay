"""Mira on a transparent background, one folder of PNGs per gesture. Opens the polished scene, never saves it.
blender -b Mira-Polished.blend -P render.py -- <out> <size> <samples> <step> Wave,Thinking,..."""
import bpy, os, sys
out, size, samples, step, names = sys.argv[sys.argv.index("--") + 1 :]
s = bpy.context.scene
bpy.data.objects["Cyclorama"].hide_render = True
s.render.film_transparent = True
s.render.engine = "CYCLES"
prefs = bpy.context.preferences.addons["cycles"].preferences
prefs.compute_device_type = "METAL"
prefs.get_devices()
for d in prefs.devices: d.use = d.type == "METAL"
s.cycles.device = "GPU"
s.cycles.samples = int(samples)
s.cycles.use_denoising = True
s.render.use_persistent_data = True
s.render.resolution_x = s.render.resolution_y = int(size)
s.render.resolution_percentage = 100
s.render.image_settings.file_format = "PNG"
s.render.image_settings.color_mode = "RGBA"
rig = bpy.data.objects["Mira • Motion"]
if rig.animation_data:
    for t in rig.animation_data.nla_tracks: t.mute = True
for part in names.split(","):
    name, _, only = part.partition(":")
    rig.animation_data.action = bpy.data.actions["Mira | " + name]
    frames = [int(only)] if only else range(1, 49, int(step))
    for f in frames:
        s.frame_set(f)
        s.render.filepath = os.path.join(out, name, "%03d.png" % f)
        bpy.ops.render.render(write_still=True)
