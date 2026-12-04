"""Aether M38: inspect a model file and write a JSON report.

Usage: model_inspect.py <input> <output.json>
"""
import json
import os
import struct
import sys


def inspect(path):
    data = open(path, "rb").read()
    report = {"file": os.path.basename(path), "byteLength": len(data)}
    if data[:4] == b"glTF":
        json_len = struct.unpack("<I", data[12:16])[0]
        gltf = json.loads(data[20:20 + json_len])
        report["format"] = "glb"
        report["meshes"] = len(gltf.get("meshes", []))
        report["nodes"] = len(gltf.get("nodes", []))
        report["materials"] = len(gltf.get("materials", []))
        tris = 0
        for mesh in gltf.get("meshes", []):
            for prim in mesh.get("primitives", []):
                idx = prim.get("indices")
                if idx is not None:
                    tris += gltf["accessors"][idx]["count"] // 3
        report["triangles"] = tris
    else:
        text = data.decode("utf-8", errors="replace")
        if text.lstrip().lower().startswith("solid") or path.lower().endswith(".stl"):
            report["format"] = "stl"
            report["triangles"] = text.count("facet")
        else:
            report["format"] = "obj"
            report["vertices"] = sum(1 for line in text.splitlines() if line.startswith("v "))
            report["faces"] = sum(1 for line in text.splitlines() if line.startswith("f "))
    return report


def main():
    if len(sys.argv) != 3:
        print("usage: model_inspect.py <input> <output.json>", file=sys.stderr)
        return 2
    report = inspect(sys.argv[1])
    with open(sys.argv[2], "w", encoding="utf-8") as fh:
        json.dump(report, fh, indent=2)
    print(f"inspected {report['file']}: {report.get('format')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
