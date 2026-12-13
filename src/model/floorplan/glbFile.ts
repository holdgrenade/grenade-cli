/**
 * Pure: the `.glb` of a floor-plan model. Each floor is one top-level node (a group in the model tool) holding one
 * mesh, a primitive per material. Positions are whole steps of 2 mm in 16 bits (`KHR_mesh_quantization`; the node
 * scales them back), normals are bytes, and every vertex carries its object's number in `_OBJ`.
 */
import { MATERIALS, type FloorMesh, type Material } from "./mesh.js";

const STEP = 0.002;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;

export interface GlbFloor {
  label: string;
  /** Metres above the first floor. */
  height: number;
  mesh: FloorMesh;
}

/** sRGB "#rrggbb" as the linear color a glTF material holds. */
function linear(hex: string): number[] {
  return [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return Number((c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).toFixed(5));
  });
}

export function glbFile(floors: readonly GlbFloor[]): Uint8Array {
  const chunks: Buffer[] = [];
  let length = 0;
  const views: object[] = [];
  const accessors: object[] = [];
  const materials: object[] = [];
  const materialIndex = new Map<Material, number>();

  const view = (data: Buffer, target: number, stride?: number): number => {
    const pad = (4 - (length % 4)) % 4;
    if (pad > 0) chunks.push(Buffer.alloc(pad));
    length += pad;
    views.push({ buffer: 0, byteOffset: length, byteLength: data.length, target, ...(stride ? { byteStride: stride } : {}) });
    chunks.push(data);
    length += data.length;
    return views.length - 1;
  };
  const material = (name: Material): number => {
    const known = materialIndex.get(name);
    if (known !== undefined) return known;
    const [color, alpha, metallic, roughness] = MATERIALS[name];
    materials.push({
      name,
      pbrMetallicRoughness: { baseColorFactor: [...linear(color), alpha], metallicFactor: metallic, roughnessFactor: roughness },
      ...(alpha < 1 ? { alphaMode: "BLEND", doubleSided: true } : {}),
    });
    materialIndex.set(name, materials.length - 1);
    return materials.length - 1;
  };

  const meshes = floors.map((floor) => {
    const primitives = [...floor.mesh.geometry].map(([name, g]) => {
      const count = g.positions.length / 3;
      const steps = g.positions.map((v) => Math.round(v / STEP));
      const positions = Buffer.alloc(count * 8);
      const normals = Buffer.alloc(count * 4);
      const objects = Buffer.alloc(count * 4);
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < count; i++) {
        for (let k = 0; k < 3; k++) {
          const step = steps[i * 3 + k] ?? 0;
          if (step < -32768 || step > 32767) throw new Error(`${floor.label} is wider than a model can be (65 m from its origin)`);
          positions.writeInt16LE(step, i * 8 + k * 2);
          normals.writeInt8(Math.round((g.normals[i * 3 + k] ?? 0) * 127), i * 4 + k);
          min[k] = Math.min(min[k] ?? step, step);
          max[k] = Math.max(max[k] ?? step, step);
        }
        objects.writeUInt16LE(g.objects[i] ?? 0, i * 4);
      }
      const small = count < 65536;
      const indices = Buffer.alloc(g.indices.length * (small ? 2 : 4));
      g.indices.forEach((index, i) => (small ? indices.writeUInt16LE(index, i * 2) : indices.writeUInt32LE(index, i * 4)));
      const first = accessors.length;
      accessors.push(
        { bufferView: view(positions, ARRAY_BUFFER, 8), componentType: 5122, count, type: "VEC3", min, max },
        { bufferView: view(normals, ARRAY_BUFFER, 4), componentType: 5120, normalized: true, count, type: "VEC3" },
        { bufferView: view(objects, ARRAY_BUFFER, 4), componentType: 5123, count, type: "SCALAR" },
        { bufferView: view(indices, ELEMENT_ARRAY_BUFFER), componentType: small ? 5123 : 5125, count: g.indices.length, type: "SCALAR" },
      );
      return { attributes: { POSITION: first, NORMAL: first + 1, _OBJ: first + 2 }, indices: first + 3, material: material(name) };
    });
    return { name: floor.label, primitives };
  });

  const tail = (4 - (length % 4)) % 4;
  if (tail > 0) chunks.push(Buffer.alloc(tail));
  const bin = Buffer.concat(chunks);
  const gltf = {
    asset: { version: "2.0", generator: "grenade model build" },
    extensionsUsed: ["KHR_mesh_quantization"],
    extensionsRequired: ["KHR_mesh_quantization"],
    scene: 0,
    scenes: [{ nodes: floors.map((_, i) => i) }],
    nodes: floors.map((floor, i) => ({ name: floor.label, mesh: i, translation: [0, floor.height, 0], scale: [STEP, STEP, STEP] })),
    meshes,
    materials,
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: bin.length }],
  };
  let json = Buffer.from(JSON.stringify(gltf));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, " ")]);
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "latin1");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  const chunk = (data: Buffer, type: string): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(data.length, 0);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, data]);
  };
  return Buffer.concat([header, chunk(json, "JSON"), chunk(bin, "BIN\0")]);
}
