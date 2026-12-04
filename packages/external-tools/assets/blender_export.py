"""Aether M38: Blender headless GLB export.

Usage (via the blender CLI tool definition):
  blender -b <input.blend> --python blender_export.py -- <outputDir> <outputName>

Real execution requires Blender to be installed; without it the registry
probe reports the tool unavailable and no output is fabricated.
"""
import os
import sys


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if len(argv) != 2:
        print("usage: blender_export.py -- <outputDir> <outputName>", file=sys.stderr)
        return 2
    output_dir, output_name = argv
    try:
        import bpy
    except ImportError:
        print("bpy not available: run inside Blender", file=sys.stderr)
        return 3
    os.makedirs(output_dir, exist_ok=True)
    target = os.path.join(output_dir, output_name)
    bpy.ops.export_scene.gltf(filepath=target, export_format="GLB")
    print(f"exported {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
