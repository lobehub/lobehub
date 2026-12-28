import { describe, expect, it } from 'vitest';

import { getFileShape } from './fileShape';

describe('getFileShape', () => {
  it.each([
    ['说明.pdf', undefined, 'paper'],
    ['合同.docx', undefined, 'paper'],
    ['旧合同.doc', 'application/msword', 'paper'],
    ['预算.xlsx', undefined, 'sheet'],
    ['预算.xls', undefined, 'sheet'],
    ['汇报.pptx', undefined, 'slides'],
    ['汇报', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'slides'],
    ['截图.png', undefined, 'picture'],
    ['方案.md', undefined, 'article'],
    ['页面.html', undefined, 'webPage'],
    ['录屏.mp4', undefined, 'video'],
    ['index.ts', undefined, 'code'],
    ['素材.zip', undefined, 'file'],
    ['录音.mp3', undefined, 'file'],
    ['模型.glb', undefined, 'file'],
    ['模型', 'model/gltf+json', 'file'],
  ])('%s (%s) is drawn as %s', (fileName, fileType, shape) => {
    expect(getFileShape({ fileName, fileType })).toBe(shape);
  });

  it('is a plain file while the name is unknown', () => {
    expect(getFileShape({})).toBe('file');
  });
});
