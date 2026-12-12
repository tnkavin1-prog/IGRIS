import { useEffect, useMemo, useRef, useState } from 'react';
import { validateScene3D, type Scene3D, type SceneObject3D } from '../../main/scene3d.js';
import type * as Three from 'three';

function geometry(T: typeof Three, object: SceneObject3D): Three.BufferGeometry {
  switch (object.kind) {
    case 'box':
      return new T.BoxGeometry(1, 1, 1);
    case 'sphere':
      return new T.SphereGeometry(0.5, 24, 16);
    case 'cylinder':
      return new T.CylinderGeometry(0.5, 0.5, 1, 32);
    case 'cone':
      return new T.ConeGeometry(0.5, 1, 32);
    case 'torus':
      return new T.TorusGeometry(0.34, 0.16, 12, 32);
    case 'mesh': {
      const g = new T.BufferGeometry();
      g.setAttribute(
        'position',
        new T.Float32BufferAttribute(
          object.vertices!.flat().map((n) => n * 0.5),
          3,
        ),
      );
      g.setIndex(object.triangles!.flat());
      g.computeVertexNormals();
      return g;
    }
  }
}
export function Scene3DArtifact({
  scene,
  active,
  onToggle,
}: {
  scene: Scene3D;
  active: boolean;
  onToggle: () => void;
}) {
  const validated = useMemo(() => validateScene3D(scene), [scene]);
  const host = useRef<HTMLDivElement>(null);
  const controls = useRef<{
    rotate: (delta: number) => void;
    zoom: (factor: number) => void;
    reset: () => void;
  } | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    if (!active || !validated || !host.current) return;
    const element = host.current;
    let cancelled = false;
    let dispose = () => {};
    setStatus('loading');
    void (async () => {
      const [T, { OrbitControls }] = await Promise.all([
        import('three'),
        import('three/addons/controls/OrbitControls.js'),
      ]);
      if (cancelled) return;
      const renderer = new T.WebGLRenderer({
        antialias: true,
        alpha: false,
        powerPreference: 'low-power',
      });
      const cleanup: Array<() => void> = [
        () => {
          renderer.dispose();
          renderer.forceContextLoss();
          renderer.domElement.remove();
        },
      ];
      dispose = () => {
        for (const release of cleanup.reverse())
          try {
            release();
          } catch {}
      };
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.setClearColor(0x101722);
      renderer.domElement.setAttribute('aria-label', validated.title + ' interactive 3D canvas');
      renderer.domElement.setAttribute('role', 'img');
      element.appendChild(renderer.domElement);
      const world = new T.Scene(),
        group = new T.Group();
      world.add(group, new T.HemisphereLight(0xe4f6ff, 0x384759, 2.4));
      const light = new T.DirectionalLight(0xffffff, 3);
      light.position.set(5, 8, 6);
      world.add(light);
      for (const object of validated.objects) {
        const g = geometry(T, object);
        cleanup.push(() => g.dispose());
        const material = new T.MeshStandardMaterial({
          color: object.color,
          roughness: 0.55,
          metalness: 0.08,
          side: T.DoubleSide,
        });
        cleanup.push(() => material.dispose());
        const mesh = new T.Mesh(g, material);
        mesh.position.set(...object.position);
        mesh.scale.set(...object.size);
        if (object.rotation)
          mesh.rotation.set(
            ...(object.rotation.map(T.MathUtils.degToRad) as [number, number, number]),
          );
        group.add(mesh);
      }
      const sphere = new T.Box3().setFromObject(group).getBoundingSphere(new T.Sphere());
      const radius = Math.max(0.05, sphere.radius);
      const camera = new T.PerspectiveCamera(45, 1, Math.max(0.001, radius / 1000), radius * 100);
      camera.position
        .copy(sphere.center)
        .add(new T.Vector3(1, 0.7, 1).normalize().multiplyScalar(radius * 3.3));
      const orbit = new OrbitControls(camera, renderer.domElement);
      orbit.target.copy(sphere.center);
      orbit.enableDamping = false;
      orbit.enablePan = false;
      orbit.minDistance = radius * 1.1;
      orbit.maxDistance = radius * 10;
      orbit.update();
      orbit.saveState();
      cleanup.push(() => orbit.dispose());
      let raf = 0;
      const draw = () => {
        raf = 0;
        if (cancelled) return;
        renderer.render(world, camera);
        element.dataset.triangles = String(renderer.info.render.triangles);
        element.dataset.camera = camera.position
          .toArray()
          .map((n) => n.toFixed(4))
          .join(',');
      };
      const schedule = () => {
        if (!raf && !cancelled) raf = requestAnimationFrame(draw);
      };
      orbit.addEventListener('change', schedule);
      cleanup.push(() => {
        orbit.removeEventListener('change', schedule);
        if (raf) cancelAnimationFrame(raf);
      });
      const resize = () => {
        const w = Math.max(1, element.clientWidth),
          h = Math.max(1, element.clientHeight);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h, false);
        schedule();
      };
      const observer = new ResizeObserver(resize);
      observer.observe(element);
      cleanup.push(() => observer.disconnect());
      const lost = (event: Event) => {
        event.preventDefault();
        if (!cancelled) setStatus('error');
      };
      renderer.domElement.addEventListener('webglcontextlost', lost);
      cleanup.push(() => renderer.domElement.removeEventListener('webglcontextlost', lost));
      controls.current = {
        rotate(delta) {
          const offset = new T.Spherical().setFromVector3(
            camera.position.clone().sub(orbit.target),
          );
          offset.theta += delta;
          camera.position.copy(orbit.target).add(new T.Vector3().setFromSpherical(offset));
          orbit.update();
          schedule();
        },
        zoom(factor) {
          const offset = camera.position.clone().sub(orbit.target);
          offset.setLength(
            T.MathUtils.clamp(offset.length() * factor, orbit.minDistance, orbit.maxDistance),
          );
          camera.position.copy(orbit.target).add(offset);
          orbit.update();
          schedule();
        },
        reset() {
          orbit.reset();
          schedule();
        },
      };
      resize();
      draw();
      if (renderer.info.render.triangles < 1) throw new Error('No rendered geometry');
      if (!cancelled) setStatus('ready');
    })().catch(() => {
      if (!cancelled) {
        controls.current = null;
        dispose();
        dispose = () => {};
        setStatus('error');
      }
    });
    return () => {
      cancelled = true;
      controls.current = null;
      dispose();
    };
  }, [active, validated]);
  if (!validated) return <div className="ob-msg-meta">Invalid 3D scene removed.</div>;
  return (
    <section
      className="ob-scene3d"
      data-state={active ? status : 'closed'}
      aria-label={validated.title}
    >
      <div className="ob-scene3d-header">
        <strong>{validated.title}</strong>
        <button type="button" className="ob-btn" aria-expanded={active} onClick={onToggle}>
          {active ? 'Close 3D' : 'Explore 3D'}
        </button>
      </div>
      {validated.description && <p>{validated.description}</p>}
      {active && (
        <>
          <div ref={host} className="ob-scene3d-stage" hidden={status === 'error'} />
          {status === 'loading' && <p role="status">Preparing local 3D renderer…</p>}
          {status === 'error' && (
            <p role="status">
              3D rendering unavailable. Close and reopen to retry; scene data is preserved.
            </p>
          )}
          {status === 'ready' && (
            <div className="ob-scene3d-controls">
              <button
                type="button"
                className="ob-btn"
                aria-label="Rotate left"
                onClick={() => controls.current?.rotate(-Math.PI / 8)}
              >
                ←
              </button>
              <button
                type="button"
                className="ob-btn"
                aria-label="Rotate right"
                onClick={() => controls.current?.rotate(Math.PI / 8)}
              >
                →
              </button>
              <button
                type="button"
                className="ob-btn"
                aria-label="Zoom in"
                onClick={() => controls.current?.zoom(0.8)}
              >
                +
              </button>
              <button
                type="button"
                className="ob-btn"
                aria-label="Zoom out"
                onClick={() => controls.current?.zoom(1.25)}
              >
                −
              </button>
              <button type="button" className="ob-btn" onClick={() => controls.current?.reset()}>
                Reset view
              </button>
            </div>
          )}
        </>
      )}
      {validated.objects.some((o) => o.label) && (
        <div className="ob-scene3d-legend">
          {validated.objects
            .filter((o) => o.label)
            .map((o, i) => (
              <span key={i}>
                <i style={{ backgroundColor: o.color }} />
                {o.label}
              </span>
            ))}
        </div>
      )}
    </section>
  );
}
