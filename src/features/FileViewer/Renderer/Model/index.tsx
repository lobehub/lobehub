import { MAX_MODEL_BYTES, type ModelFormat } from '@lobechat/utils/modelPreview';
import { readBlobWithLimit } from '@lobechat/utils/readBlobWithLimit';
import { Center } from '@lobehub/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  Box3,
  DirectionalLight,
  HemisphereLight,
  type Object3D,
  PerspectiveCamera,
  Scene,
  Sphere,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

import FileSketch from '@/components/Skeleton/Sketch/File';

import { toSameOriginFileProxyUrl } from '../../fileProxyUrl';
import { disposeModel, parseModel } from './parse';

const readModel = async (source: string | Blob, signal: AbortSignal) => {
  if (typeof source !== 'string') {
    if (source.size > MAX_MODEL_BYTES) throw new RangeError('Model exceeds preview size limit');
    return source;
  }
  const response = await fetch(toSameOriginFileProxyUrl(source), { signal });
  if (!response.ok) throw new Error('Model download failed');
  return readBlobWithLimit(response, MAX_MODEL_BYTES);
};

const mountModel = (host: HTMLDivElement, model: Object3D) => {
  const { center, radius } = new Box3().setFromObject(model).getBoundingSphere(new Sphere());
  if (!Number.isFinite(radius) || radius <= 0) throw new Error('Invalid model bounds');
  const scene = new Scene();
  const light = new DirectionalLight(0xffffff, 2);
  light.position.set(3, 5, 4);
  scene.add(model, new HemisphereLight(0xffffff, 0x888899, 2), light);
  const camera = new PerspectiveCamera(45, 1, radius / 1000, radius * 1000);
  const renderer = new WebGLRenderer({ alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  host.append(renderer.domElement);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(center);
  controls.minDistance = radius * 0.01;
  controls.maxDistance = radius * 100;
  const draw = () => renderer.render(scene, camera);
  let framed = false;
  const resize = () => {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (!framed) {
      const angle = Math.atan(Math.tan(Math.PI / 8) * Math.min(camera.aspect, 1));
      camera.position
        .set(1, 0.6, 2)
        .setLength((1.1 * radius) / Math.sin(angle))
        .add(center);
      controls.update();
      controls.saveState();
      framed = true;
    }
    draw();
  };
  const reset = () => controls.reset();
  const observer = new ResizeObserver(resize);
  const cleanup = () => {
    observer.disconnect();
    controls.removeEventListener('change', draw);
    renderer.domElement.removeEventListener('dblclick', reset);
    controls.dispose();
    renderer.dispose();
    renderer.domElement.remove();
  };
  try {
    resize();
    observer.observe(host);
    controls.addEventListener('change', draw);
    renderer.domElement.addEventListener('dblclick', reset);
    return cleanup;
  } catch (error) {
    cleanup();
    throw error;
  }
};

interface Props {
  fallback: (tooLarge: boolean) => ReactNode;
  format: ModelFormat;
  source: string | Blob;
}

export default function ModelViewer({ fallback, format, source }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed' | 'oversized'>('loading');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let unmount: (() => void) | undefined;
    let model: Object3D | undefined;
    const load = async () => {
      setStatus('loading');
      let blob: Blob;
      try {
        blob = await readModel(source, signal);
      } catch (error) {
        if (!signal.aborted) setStatus(error instanceof RangeError ? 'oversized' : 'failed');
        return;
      }
      const bytes = await blob.arrayBuffer();
      if (signal.aborted) return;
      model = await parseModel(format, bytes);
      if (signal.aborted || !container.current) {
        disposeModel(model);
        return;
      }
      unmount = mountModel(container.current, model);
      setStatus('ready');
    };
    void load().catch(() => {
      if (!signal.aborted) {
        if (model) disposeModel(model);
        model = undefined;
        setStatus('failed');
      }
    });
    return () => {
      controller.abort();
      unmount?.();
      if (model) disposeModel(model);
    };
  }, [format, source]);
  return (
    <Center
      height="100%"
      style={{ position: 'relative', minHeight: 0, overflow: 'hidden' }}
      width="100%"
    >
      <div
        ref={container}
        style={{
          position: 'absolute',
          inset: 0,
          visibility: status === 'ready' ? 'visible' : 'hidden',
        }}
      />
      {status === 'loading' && <FileSketch />}
      {(status === 'failed' || status === 'oversized') && fallback(status === 'oversized')}
    </Center>
  );
}
