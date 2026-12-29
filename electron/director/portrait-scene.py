# SPDX-License-Identifier: GPL-3.0-or-later
"""Create a self-contained Blender 4.5 portrait from the private job directory."""
import math
import os
import struct

import bpy
import numpy as np


def read_geometry():
    with open("geometry.bin", "rb") as source:
        vertices, faces, count, colors = struct.unpack("<HHHB", source.read(7))
        if not (3 <= vertices <= 2400 and 1 <= faces <= 5000 and 48 <= count <= 2880
                and count % 24 == 0 and colors <= 16):
            raise ValueError("Invalid geometry size")
        uv = np.fromfile(source, "<f4", vertices * 2).reshape(vertices, 2)
        triangles = np.fromfile(source, "<u2", faces * 3).reshape(faces, 3)
        palette = np.fromfile(source, "u1", colors * 3).reshape(colors, 3)
        indices = np.fromfile(source, "u1", faces) if colors else None
        if colors and (len(indices) != faces or indices.max() >= colors):
            raise ValueError("Invalid materials")
        frames = np.fromfile(source, "<f4", count * vertices * 3).reshape(count, vertices, 3)
        if source.read(1) or triangles.max() >= vertices:
            raise ValueError("Invalid geometry data")
    for points in (uv, frames):
        if not (-2048 <= points.min() and points.max() <= 2048):
            raise ValueError("Invalid vertex")
    # Top-left image origin to bottom-left UV, camera looking along world +Y.
    uv /= 640
    uv[:, 1] = 1 - uv[:, 1]
    # Transform one pose at a time to avoid a second full-length frame buffer.
    for pose in frames:
        pose[:, 0] -= 320
        pose[:, 1], pose[:, 2] = pose[:, 2], 320 - pose[:, 1]
        pose /= 160
    return uv, triangles, frames, palette, indices


def add_object(name, data):
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def textured_mesh(name, points, faces, uv, image, lit):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(points, [], faces)
    if mesh.validate():
        raise ValueError("Invalid face topology")
    layer = mesh.uv_layers.new(name="Photo")
    for loop in mesh.loops:
        layer.data[loop.index].uv = uv[loop.vertex_index]
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    shader = nodes.get("Principled BSDF")
    texture = nodes.new("ShaderNodeTexImage")
    texture.location = (-600, 300)
    texture.image = image
    texture.extension = "EXTEND"
    nodes.active = texture
    links.new(texture.outputs["Color"], shader.inputs["Emission Color"])
    shader.inputs["Emission Strength"].default_value = 0.9 if lit else 1.0
    shader.inputs["Specular IOR Level"].default_value = 0
    if lit:
        links.new(texture.outputs["Color"], shader.inputs["Base Color"])
    else:
        # Keep the background independent of lighting changes on the face.
        shader.inputs["Base Color"].default_value = (0, 0, 0, 1)
    mesh.materials.append(material)
    return add_object(name, mesh)


def linear_rgb(rgb):
    # Renderer palette and backdrop use display-referred 8-bit sRGB.
    return tuple(c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4
                 for c in (float(channel) / 255 for channel in rgb))


def head_materials(face, palette, indices):
    mesh = face.data
    for index, rgb in enumerate(palette[1:], start=1):
        color = (*linear_rgb(rgb), 1)
        material = bpy.data.materials.new(f"Head {index:02}")
        material.diffuse_color = color
        material.use_nodes = True
        shader = material.node_tree.nodes.get("Principled BSDF")
        shader.inputs["Base Color"].default_value = color
        shader.inputs["Specular IOR Level"].default_value = 0
        shader.inputs["Emission Color"].default_value = color
        shader.inputs["Emission Strength"].default_value = 0.9
        mesh.materials.append(material)
    for polygon, index in zip(mesh.polygons, indices):
        polygon.material_index = int(index)
        polygon.use_smooth = True


def animate(face, poses):
    # Absolute shape keys keep every frame editable with a single timing curve.
    face.shape_key_add(name="Frame 001", from_mix=False)
    keys = face.data.shape_keys
    keys.use_relative = False
    for number, pose in enumerate(poses[1:], start=2):
        key = face.shape_key_add(name=f"Frame {number:03}", from_mix=False)
        key.data.foreach_set("co", pose.ravel())
        key.interpolation = "KEY_LINEAR"
    # Blender accumulates rounding error when spacing thousands of keys.
    # Sample their actual times to avoid blending adjacent poses at integer frames.
    keys.keyframe_insert(data_path="eval_time", frame=1)
    timing = keys.animation_data.action.fcurves[0]
    times = np.array([(i, key.frame) for i, key in enumerate(keys.key_blocks, 1)], dtype=np.float32)
    timing.keyframe_points.add(len(poses) - 1)
    timing.keyframe_points.foreach_set("co", times.ravel())
    for point in timing.keyframe_points:
        point.interpolation = "LINEAR"
    timing.update()


def build():
    uv, triangles, poses, palette, indices = read_geometry()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.frame_start, scene.frame_end = 1, len(poses)
    scene.view_settings.view_transform = "Standard"
    render = scene.render
    render.resolution_x = render.resolution_y = 640
    render.resolution_percentage = 100
    render.fps = 24
    render.fps_base = 1
    render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 4
    scene.cycles.use_denoising = False
    scene.cycles.max_bounces = 0
    render.image_settings.file_format = "FFMPEG"
    render.ffmpeg.format = "MPEG4"
    render.ffmpeg.codec = "H264"
    render.ffmpeg.constant_rate_factor = "HIGH"
    render.filepath = "//portrait.mp4"

    image = bpy.data.images.load(os.path.abspath("portrait.jpg"))
    if tuple(image.size) != (640, 640):
        raise ValueError("Invalid portrait size")
    image.pack()
    image.filepath_raw = image.packed_files[0].filepath = "//portrait.jpg"
    face = textured_mesh("Face", poses[0].tolist(), triangles.tolist(), uv, image, True)
    if indices is not None:
        head_materials(face, palette, indices)
        scene.world = bpy.data.worlds.new("Backdrop")
        scene.world.color = linear_rgb((23, 28, 39))
        scene.world.use_nodes = True
        scene.world.node_tree.nodes["Background"].inputs["Color"].default_value = (*scene.world.color, 1)
    else:
        background = textured_mesh("Background", [(-2, 0, -2), (2, 0, -2), (2, 0, 2), (-2, 0, 2)],
                                   [(0, 1, 2, 3)], [(0, 0), (1, 0), (1, 1), (0, 1)], image, False)
        background.location.y = 14
    # The studio extends the 852 MediaPipe faces with 32 eye and 18 mouth triangles.
    if indices is None and len(uv) == 478 and len(triangles) == 902:
        mouth = bpy.data.materials.new("Mouth interior")
        mouth.diffuse_color = (0.044, 0.006, 0.009, 1)
        face.data.materials.append(mouth)
        for polygon in face.data.polygons[884:]:
            polygon.material_index = 1
    animate(face, poses)
    camera = add_object("Camera", bpy.data.cameras.new("Camera"))
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = 4
    camera.location.y = -18
    camera.rotation_euler.x = math.pi / 2
    scene.camera = camera
    lamp = add_object("Softbox", bpy.data.lights.new("Softbox", "AREA"))
    lamp.location = (-2, -9, 4)
    lamp.rotation_euler = (-lamp.location).to_track_quat("-Z", "Y").to_euler()
    lamp.data.energy = 110
    lamp.data.size = 6

    if os.path.isfile("audio.wav"):
        strip = scene.sequence_editor_create().strips.new_sound("Voice", os.path.abspath("audio.wav"), 1, 1)
        strip.sound.pack()
        strip.sound.filepath = "//audio.wav"
        if not strip.sound.packed_file:
            raise ValueError("Could not pack voice")
        render.ffmpeg.audio_codec = "AAC"
        render.ffmpeg.audio_channels = "MONO"

    face.select_set(True)
    bpy.context.view_layer.objects.active = face
    for area in bpy.data.screens["Layout"].areas:
        if area.type == "VIEW_3D":
            space = area.spaces.active
            space.camera = camera
            if indices is not None:
                space.shading.background_type = "WORLD"
                space.region_3d.view_location = (0, 0, 0)
                space.region_3d.view_rotation = camera.rotation_euler.to_quaternion()
                space.region_3d.view_distance = 4.5
            space.region_3d.view_perspective = "CAMERA"
            space.shading.type = "SOLID"
            space.shading.color_type = "TEXTURE"
            space.shading.light = "FLAT"
            space.overlay.show_overlays = False
    scene.frame_set(1)
    result = bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath("portrait.blend"),
                                         compress=False, relative_remap=False)
    if "FINISHED" not in result:
        raise RuntimeError("Could not save scene")


build()
