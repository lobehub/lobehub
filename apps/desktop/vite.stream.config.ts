import { createRendererConfig, STREAM_RENDERER_INPUTS } from './vite.renderer.config';

export default createRendererConfig({ extendsOutput: true, inputs: STREAM_RENDERER_INPUTS });
