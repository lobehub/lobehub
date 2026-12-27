import { describe, expect, it } from 'vitest';

import { WebBrowsingManifest } from './manifest';
import { resolveWebBrowsingManifest } from './resolveManifest';
import { buildSearchApiSpec } from './searchApiSpec';
import { WebBrowsingApiName } from './types';

const getSearchApi = (manifest: typeof WebBrowsingManifest) =>
  manifest.api.find((api) => api.name === WebBrowsingApiName.search)!;

describe('resolveWebBrowsingManifest', () => {
  it('keeps the static search schema equal to the unknown-capability branch', () => {
    const resolved = resolveWebBrowsingManifest({});

    expect(resolved).toEqual(WebBrowsingManifest);
    expect(buildSearchApiSpec()).toEqual(
      expect.objectContaining({
        description: getSearchApi(WebBrowsingManifest).description,
        parameters: getSearchApi(WebBrowsingManifest).parameters,
      }),
    );
  });

  it('advertises all three modes when both image modes are supported', () => {
    const search = getSearchApi(
      resolveWebBrowsingManifest({
        searchImageModes: ['text_to_image', 'image_to_image'],
      })!,
    );

    expect(search.description).toContain('image.ref');
    expect(search.description).toContain('searchCategories: ["images"]');
    expect(search.description).toContain('![](imgSrc)');
    expect(search.description).toContain(
      'Present them visually with a suitable image-presentation option (prefer inline a2ui ImageGrid when <inline_visuals> is in context, or another suitable visual tool, falling back to Markdown ![](imgSrc) with imgSrc verbatim and url credited)',
    );
    expect(search.description).not.toContain('renderUI');
    expect(search.description).toContain('DeepSeek cached links expire in about 7 days');
    expect(search.description).toContain('direct links to origin hosts');
    expect(search.description).toContain('if an image fails to load, search again');
    expect(search.description).not.toContain('score');
    expect(search.description).not.toContain('authority');
    expect(search.description).toContain('imageAlt');
    expect(search.description).toContain('fetchSingleImage');
    expect(search.description).toContain('fetchMultiImage');
    expect(search.parameters.properties.image).toBeDefined();
    expect(search.parameters.properties.searchCategories.items.enum).toContain('images');
    expect(search.parameters.required).toBeUndefined();
  });

  it('removes image-to-image input but keeps text-to-image when only text_to_image is supported', () => {
    const search = getSearchApi(
      resolveWebBrowsingManifest({ searchImageModes: ['text_to_image'] })!,
    );

    expect(search.description).toContain('Image-to-image search is not supported');
    expect(search.description).toContain('![](imgSrc)');
    expect(search.parameters.properties.image).toBeUndefined();
    expect(search.parameters.properties.searchCategories.items.enum).toContain('images');
    expect(search.parameters.required).toEqual(['query']);
  });

  it('keeps image-to-image input but removes the images category when only image_to_image is supported', () => {
    const resolved = resolveWebBrowsingManifest({ searchImageModes: ['image_to_image'] })!;
    const search = getSearchApi(resolved);

    expect(search.description).toContain('Text-to-image search is not supported');
    expect(search.description).toContain('![](imgSrc)');
    expect(search.parameters.properties.image).toBeDefined();
    expect(search.parameters.properties.searchCategories.items.enum).not.toContain('images');
    expect(search.parameters.required).toBeUndefined();
    expect(resolved.systemRole).toEqual(WebBrowsingManifest.systemRole);
  });

  it('removes all image-search inputs when no provider supports them', () => {
    const resolved = resolveWebBrowsingManifest({ searchImageModes: [] })!;
    const search = getSearchApi(resolved);

    expect(search.description).toContain('Image search is not enabled');
    expect(search.description).not.toContain('![](imgSrc)');
    expect(search.description).not.toContain('fetchSingleImage');
    expect(search.parameters.properties.image).toBeUndefined();
    expect(search.parameters.properties.searchCategories.items.enum).not.toContain('images');
    expect(search.parameters.required).toEqual(['query']);
    expect(resolved.systemRole).not.toContain('image.ref');
    expect(resolved.systemRole).not.toContain('imgSrc');
    expect(resolved.systemRole).not.toContain('fetchSingleImage');
    expect(resolved.systemRole).not.toContain('Image-search availability');
    expect(resolved.systemRole).toContain('Default to plain queries');
    expect(resolved.systemRole).toContain('Cite sources');
  });

  it('explains capability-dependent retry guidance in the unknown branch', () => {
    const search = getSearchApi(resolveWebBrowsingManifest({})!);

    expect(search.description).toContain('ImageSearchNotSupported');
    expect(search.description).toContain('![](imgSrc)');
    expect(search.description).toContain('Markdown');
    expect(search.parameters.properties.image).toBeDefined();
    expect(search.parameters.properties.searchCategories.items.enum).toContain('images');
  });

  it('only replaces the search API and keeps the fetch image APIs', () => {
    const resolved = resolveWebBrowsingManifest({ searchImageModes: ['text_to_image'] })!;

    expect(resolved.api.filter((api) => api.name !== WebBrowsingApiName.search)).toEqual(
      WebBrowsingManifest.api.filter((api) => api.name !== WebBrowsingApiName.search),
    );
    expect(resolved.api.map((api) => api.name)).toEqual(
      expect.arrayContaining([
        WebBrowsingApiName.fetchSingleImage,
        WebBrowsingApiName.fetchMultiImage,
      ]),
    );
  });
});
