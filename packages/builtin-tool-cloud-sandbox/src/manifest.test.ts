import { describe, expect, it } from 'vitest';

import { CloudSandboxManifest } from './manifest';
import { systemPrompt } from './systemRole';
import { CloudSandboxApiName } from './types';

const readFileApi = CloudSandboxManifest.api.find(
  (api) => api.name === CloudSandboxApiName.readFile,
);

describe('cloud sandbox readFile prompt', () => {
  // The sandbox service uploads image paths and returns them as visual tool
  // results. A description that only promised "the file content as a string"
  // made models convert images to ASCII/base64 in the shell instead.
  it('tells the model readFile shows image files directly', () => {
    const description = readFileApi?.description ?? '';

    expect(description).not.toContain('Output is the file content as a string');
    expect(description).toMatch(/PNG\/JPEG\/GIF\/WebP/);
    expect(description).toMatch(/For an image path, call readFile directly/);
    expect(description).toMatch(/Never use shell commands or code to convert images/);
    expect(description).toMatch(/base64\/data URI/);
    expect(description).toMatch(/10 MB/);
  });

  it('keeps the system prompt in line with the readFile description', () => {
    const capability = systemPrompt.split('\n').find((line) => line.includes('**readFile**'));

    expect(capability).toMatch(/image files such as PNG, JPEG, GIF, and WebP/);
    expect(systemPrompt).toMatch(/Call 'readFile' on the image path directly/);
  });
});
