"""Aether M38: convert an OBJ model to GLB (single material, triangulated).

Usage: obj_to_glb.py <input.obj> <output.glb>
"""
import json
import math
import struct
import sys


def parse_obj(path):
    pos, uv, norm = [], [], []
    verts = []
    vmap = {}
    indices = []

    def resolve(raw, count):
        v = int(raw)
        idx = v - 1 if v > 0 else count + v
        if idx < 0 or idx >= count:
            raise ValueError(f"OBJ index {raw} out of range")
        return idx

    def vertex_for(token):
        if token in vmap:
            return vmap[token]
        parts = token.split("/")
        pi = resolve(parts[0], len(pos))
        p = pos[pi]
        t = (0.0, 0.0)
        n = None
        if len(parts) > 1 and parts[1]:
            t = uv[resolve(parts[1], len(uv))]
        if len(parts) > 2 and parts[2]:
            n = norm[resolve(parts[2], len(norm))]
        verts.append((p, t, n))
        vmap[token] = len(verts) - 1
        return vmap[token]

    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            parts = line.strip().split()
            if not parts:
                continue
            head = parts[0]
            if head == "v":
                pos.append(tuple(float(x) for x in parts[1:4]))
            elif head == "vt":
                uv.append(tuple(float(x) for x in parts[1:3]))
            elif head == "vn":
                norm.append(tuple(float(x) for x in parts[1:4]))
            elif head == "f":
                vs = [vertex_for(tok) for tok in parts[1:]]
                for i in range(1, len(vs) - 1):
                    indices.extend([vs[0], vs[i], vs[i + 1]])
    if not indices:
        raise ValueError("OBJ contains no faces")
    # Fill missing normals with face-accumulated normals.
    normals = [[0.0, 0.0, 0.0] for _ in verts]
    has_norm = all(v[2] is not None for v in verts)
    if has_norm:
        normals = [list(v[2]) for v in verts]
    else:
        for t in range(0, len(indices), 3):
            a, b, c = (verts[indices[t + k]][0] for k in range(3))
            e1 = [b[i] - a[i] for i in range(3)]
            e2 = [c[i] - a[i] for i in range(3)]
            n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
            for k in range(3):
                idx = indices[t + k]
                for i in range(3):
                    normals[idx][i] += n[i]
        for n in normals:
            l = math.sqrt(sum(x * x for x in n)) or 1.0
            for i in range(3):
                n[i] /= l
    positions = [c for v in verts for c in v[0]]
    uvs = [c for v in verts for c in v[1]]
    flat_normals = [c for n in normals for c in n]
    return positions, flat_normals, uvs, indices


def write_glb(path, positions, normals, uvs, indices):
    bin_parts = []
    views = []
    accessors = []
    offset = 0

    def add_view(data, target=None):
        nonlocal offset
        pad = (4 - offset % 4) % 4
        if pad:
            bin_parts.append(b"\x00" * pad)
            offset += pad
        view = {"buffer": 0, "byteOffset": offset, "byteLength": len(data)}
        if target:
            view["target"] = target
        views.append(view)
        bin_parts.append(data)
        offset += len(data)
        return len(views) - 1

    def add_acc(view, ctype, count, atype, mn=None, mx=None):
        acc = {"bufferView": view, "componentType": ctype, "count": count, "type": atype}
        if mn is not None:
            acc["min"] = mn
            acc["max"] = mx
        accessors.append(acc)
        return len(accessors) - 1

    pos_bytes = struct.pack(f"<{len(positions)}f", *positions)
    nrm_bytes = struct.pack(f"<{len(normals)}f", *normals)
    uv_bytes = struct.pack(f"<{len(uvs)}f", *uvs)
    idx_bytes = struct.pack(f"<{len(indices)}I", *indices)
    xs, ys, zs = positions[0::3], positions[1::3], positions[2::3]
    pos_acc = add_acc(add_view(pos_bytes, 34962), 5126, len(positions) // 3, "VEC3",
                      [min(xs), min(ys), min(zs)], [max(xs), max(ys), max(zs)])
    nrm_acc = add_acc(add_view(nrm_bytes, 34962), 5126, len(normals) // 3, "VEC3")
    uv_acc = add_acc(add_view(uv_bytes, 34962), 5126, len(uvs) // 2, "VEC2")
    idx_acc = add_acc(add_view(idx_bytes, 34963), 5125, len(indices), "SCALAR")
    bin_data = b"".join(bin_parts)
    gltf = {
        "asset": {"version": "2.0", "generator": "Project Aether M38 obj_to_glb"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": "converted", "mesh": 0}],
        "meshes": [{"name": "converted", "primitives": [{
            "attributes": {"POSITION": pos_acc, "NORMAL": nrm_acc, "TEXCOORD_0": uv_acc},
            "indices": idx_acc, "material": 0, "mode": 4,
        }]}],
        "materials": [{"name": "converted", "pbrMetallicRoughness": {
            "baseColorFactor": [1, 1, 1, 1], "metallicFactor": 0, "roughnessFactor": 1}}],
        "bufferViews": views,
        "accessors": accessors,
        "buffers": [{"byteLength": len(bin_data)}],
    }
    json_bytes = json.dumps(gltf).encode("utf-8")
    json_pad = (4 - len(json_bytes) % 4) % 4
    bin_pad = (4 - len(bin_data) % 4) % 4
    total = 12 + 8 + len(json_bytes) + json_pad + 8 + len(bin_data) + bin_pad
    with open(path, "wb") as fh:
        fh.write(struct.pack("<III", 0x46546C67, 2, total))
        fh.write(struct.pack("<II", len(json_bytes) + json_pad, 0x4E4F534A))
        fh.write(json_bytes + b" " * json_pad)
        fh.write(struct.pack("<II", len(bin_data) + bin_pad, 0x004E4942))
        fh.write(bin_data + b"\x00" * bin_pad)


def main():
    if len(sys.argv) != 3:
        print("usage: obj_to_glb.py <input.obj> <output.glb>", file=sys.stderr)
        return 2
    positions, normals, uvs, indices = parse_obj(sys.argv[1])
    write_glb(sys.argv[2], positions, normals, uvs, indices)
    print(f"converted {len(indices) // 3} triangles")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
