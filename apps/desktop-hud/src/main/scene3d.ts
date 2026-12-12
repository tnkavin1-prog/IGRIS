/** Safe, bounded data-only scene contract shared by the privileged process and renderer. */
export type Vec3 = [number, number, number];
export type SceneObjectKind = 'box' | 'sphere' | 'cylinder' | 'cone' | 'torus' | 'mesh';
export interface SceneObject3D {
  kind: SceneObjectKind;
  position: Vec3;
  size: Vec3;
  color: string;
  rotation?: Vec3;
  label?: string;
  vertices?: Vec3[];
  triangles?: Vec3[];
}
export interface Scene3D {
  title: string;
  objects: SceneObject3D[];
  description?: string;
}
const kinds = new Set<SceneObjectKind>(['box', 'sphere', 'cylinder', 'cone', 'torus', 'mesh']);
function record(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const proto = Object.getPrototypeOf(raw);
  return proto === Object.prototype || proto === null ? (raw as Record<string, unknown>) : null;
}
function keysOnly(value: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}
function vector(raw: unknown, min: number, max: number, integer = false): Vec3 | null {
  if (
    !Array.isArray(raw) ||
    raw.length !== 3 ||
    !raw.every(
      (n) =>
        typeof n === 'number' &&
        Number.isFinite(n) &&
        n >= min &&
        n <= max &&
        (!integer || Number.isSafeInteger(n)),
    )
  )
    return null;
  return [raw[0], raw[1], raw[2]];
}
function text(raw: unknown, limit: number): string | null {
  return typeof raw === 'string' &&
    raw.trim().length > 0 &&
    raw.length <= limit &&
    !Array.from(raw).some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
    ? raw.trim()
    : null;
}
export function validateScene3D(raw: unknown): Scene3D | null {
  if (typeof raw === 'string') {
    if (raw.length > 120000) return null;
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const scene = record(raw);
  if (
    !scene ||
    !keysOnly(scene, ['title', 'objects', 'description']) ||
    !Array.isArray(scene.objects) ||
    !scene.objects.length ||
    scene.objects.length > 40
  )
    return null;
  const title = text(scene.title, 120);
  if (!title) return null;
  const description = scene.description === undefined ? undefined : text(scene.description, 500);
  if (description === null) return null;
  const objects: SceneObject3D[] = [];
  let meshTriangles = 0;
  for (const item of scene.objects) {
    const obj = record(item);
    if (
      !obj ||
      !keysOnly(obj, [
        'kind',
        'position',
        'size',
        'color',
        'rotation',
        'label',
        'vertices',
        'triangles',
      ]) ||
      typeof obj.kind !== 'string' ||
      !kinds.has(obj.kind as SceneObjectKind)
    )
      return null;
    const kind = obj.kind as SceneObjectKind;
    const position = vector(obj.position, -100, 100),
      size = vector(obj.size, 0.05, 40);
    if (!position || !size || typeof obj.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(obj.color))
      return null;
    const rotation = obj.rotation === undefined ? undefined : vector(obj.rotation, -360, 360);
    const label = obj.label === undefined ? undefined : text(obj.label, 120);
    if (rotation === null || label === null) return null;
    const result: SceneObject3D = {
      kind,
      position,
      size,
      color: obj.color,
      ...(rotation ? { rotation } : {}),
      ...(label ? { label } : {}),
    };
    if (kind === 'mesh') {
      if (
        !Array.isArray(obj.vertices) ||
        obj.vertices.length < 3 ||
        obj.vertices.length > 1024 ||
        !Array.isArray(obj.triangles) ||
        obj.triangles.length < 1 ||
        obj.triangles.length > 2048
      )
        return null;
      const vertices = obj.vertices.map((v) => vector(v, -1, 1));
      const triangles = obj.triangles.map((v) => vector(v, 0, vertices.length - 1, true));
      if (vertices.some((v) => !v) || triangles.some((v) => !v || new Set(v).size !== 3))
        return null;
      meshTriangles += triangles.length;
      if (meshTriangles > 8192) return null;
      result.vertices = vertices as Vec3[];
      result.triangles = triangles as Vec3[];
    } else if (obj.vertices !== undefined || obj.triangles !== undefined) return null;
    objects.push(result);
  }
  return { title, objects, ...(description ? { description } : {}) };
}
export function isInteractive3DRequest(raw: string): boolean {
  return (
    /\b(?:interactive|rotatable|orbitable)\s+3d\b|\b3d\s+(?:interactive|rotatable|orbitable)\b/i.test(
      raw,
    ) && !/\bsvg\b/i.test(raw)
  );
}
/** Only a simple unqualified single solid gets a deterministic local scene. */
export function localInteractive3D(raw: string): Scene3D | null {
  if (!isInteractive3DRequest(raw)) return null;
  const match = raw
    .trim()
    .replace(/[.!?]+$/, '')
    .match(
      /^(?:please\s+)?(?:(?:show|draw|create|make|generate|display|explain)\s+(?:me\s+)?(?:an?\s+|the\s+)?)?(?:interactive|rotatable|orbitable)\s+3d\s+(cylinder|cone|sphere|cube|cuboid|torus)$/i,
    );
  if (!match) return null;
  const subject = match[1]!.toLowerCase();
  const kind: SceneObjectKind =
    subject === 'cube' || subject === 'cuboid' ? 'box' : (subject as SceneObjectKind);
  const size: Vec3 =
    subject === 'cuboid'
      ? [3, 2, 1.5]
      : subject === 'cylinder' || subject === 'cone'
        ? [2, 3, 2]
        : [2, 2, 2];
  return {
    title: subject[0]!.toUpperCase() + subject.slice(1),
    description: 'Illustrative geometry; no numerical dimensions were supplied.',
    objects: [{ kind, position: [0, 0, 0], size, color: '#6dcaf1', label: subject }],
  };
}
