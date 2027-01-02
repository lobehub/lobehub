// @vitest-environment node
import type * as SSRFSafeFetchModule from '@lobechat/ssrf-safe-fetch';
import { ssrfSafeFetch } from '@lobechat/ssrf-safe-fetch';
import type OpenAI from 'openai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CreateImagePayload } from '../../types/image';
import * as imageToBase64Module from '../../utils/imageToBase64';
import * as uriParserModule from '../../utils/uriParser';
import { createOpenAICompatibleImage } from './createImage';

// Mock the console to avoid polluting test output
vi.spyOn(console, 'error').mockImplementation(() => {});
vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: vi.fn().mockResolvedValue([]),
}));

vi.mock('@lobechat/ssrf-safe-fetch', async (importOriginal) => {
  const mod = await importOriginal<typeof SSRFSafeFetchModule>();
  return { ...mod, ssrfSafeFetch: vi.fn() };
});

// Polyfill File for Node environment
if (typeof File === 'undefined') {
  // @ts-ignore
  global.File = class MockFile {
    constructor(
      public parts: any[],
      public name: string,
      public opts?: any,
    ) {}
  };
}

describe('createOpenAICompatibleImage', () => {
  let mockClient: OpenAI;

  beforeEach(() => {
    // Create a mock OpenAI client
    mockClient = {
      images: {
        generate: vi.fn(),
        edit: vi.fn(),
      },
      chat: {
        completions: {
          create: vi.fn(),
        },
      },
    } as any;

    vi.clearAllMocks();
  });

  describe('chat model mode (model with :image suffix)', () => {
    describe('processImageUrlForChat function', () => {
      it('should process base64 data URI correctly', async () => {
        const mockImageUrl =
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

        vi.spyOn(uriParserModule, 'parseDataUri').mockReturnValue({
          type: 'base64',
          base64:
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
          mimeType: 'image/png',
        });

        const mockChatResponse = {
          choices: [
            {
              message: {
                images: [
                  {
                    image_url: {
                      url: 'data:image/png;base64,generatedImageData',
                    },
                  },
                ],
              },
            },
          ],
        };

        vi.mocked(mockClient.chat.completions.create).mockResolvedValue(mockChatResponse as any);

        const payload: CreateImagePayload = {
          model: 'gemini-2.0-flash-exp:image',
          params: {
            prompt: 'Edit this image',
            imageUrls: [mockImageUrl],
          },
        };

        const result = await createOpenAICompatibleImage(mockClient, payload, 'openrouter');

        expect(result.imageUrl).toBe('data:image/png;base64,generatedImageData');
        expect(mockClient.chat.completions.create).toHaveBeenCalled();
      });

      it('should process base64 data URI without mimeType', async () => {
        const mockImageUrl = 'data:;base64,someBase64Data';

        vi.spyOn(uriParserModule, 'parseDataUri').mockReturnValue({
          type: 'base64',
          base64: 'someBase64Data',
          mimeType: null,
        });

        const mockChatResponse = {
          choices: [
            {
              message: {
                images: [
                  {
                    image_url: {
                      url: 'data:image/png;base64,result',
                    },
                  },
                ],
              },
            },
          ],
        };

        vi.mocked(mockClient.chat.completions.create).mockResolvedValue(mockChatResponse as any);

        const payload: CreateImagePayload = {
          model: 'test-model:image',
          params: {
            prompt: 'Process this',
            imageUrls: [mockImageUrl],
          },
        };

        const result = await createOpenAICompatibleImage(mockClient, payload, 'test-provider');

        expect(result.imageUrl).toBe('data:image/png;base64,result');
      });

      it('should throw error when base64 data is missing in data URI', async () => {
        const mockImageUrl = 'data:image/png;base64,';

        vi.spyOn(uriParserModule, 'parseDataUri').mockReturnValue({
          type: 'base64',
          base64: null,
          mimeType: 'image/png',
        });

        const payload: CreateImagePayload = {
          model: 'test-model:image',
          params: {
            prompt: 'Process this',
            imageUrls: [mockImageUrl],
          },
        };

        await expect(
          createOpenAICompatibleImage(mockClient, payload, 'test-provider'),
        ).rejects.toThrow(
          "Failed to process image URL: TypeError: Image URL doesn't contain base64 data",
        );
      });

      it('should process URL type by converting to base64', async () => {
        const mockHttpImageUrl = 'https://example.com/image.jpg';

        vi.spyOn(uriParserModule, 'parseDataUri').mockReturnValue({
          type: 'url',
          base64: null,
          mimeType: null,
        });

        vi.spyOn(imageToBase64Module, 'imageUrlToBase64').mockResolvedValue({
          base64: 'convertedBase64Data',
          mimeType: 'image/jpeg',
        });

        const mockChatResponse = {
          choices: [
            {
              message: {
                images: [
                  {
                    image_url: {
                      url: 'data:image/png;base64,output',
                    },
                  },
                ],
              },
            },
          ],
        };

        vi.mocked(mockClient.chat.completions.create).mockResolvedValue(mockChatResponse as any);

        const payload: CreateImagePayload = {
          model: 'vision-model:image',
          params: {
            prompt: 'Convert and process',
            imageUrls: [mockHttpImageUrl],
          },
        };

        const result = await createOpenAICompatibleImage(mockClient, payload, 'test-provider');

        expect(imageToBase64Module.imageUrlToBase64).toHaveBeenCalledWith(mockHttpImageUrl);
        expect(result.imageUrl).toBe('data:image/png;base64,output');
      });

      it('should throw error for unsupported image URL type', async () => {
        const mockInvalidUrl = 'file:///local/path/image.png';

        vi.spyOn(uriParserModule, 'parseDataUri').mockReturnValue({
          type: null,
          base64: null,
          mimeType: null,
        });

        const payload: CreateImagePayload = {
          model: 'test-model:image',
          params: {
            prompt: 'Process this',
            imageUrls: [mockInvalidUrl],
          },
        };

        await expect(
          createOpenAICompatibleImage(mockClient, payload, 'test-provider'),
        ).rejects.toThrow(
          `Failed to process image URL: TypeError: Currently we don't support image url: ${mockInvalidUrl}`,
        );
      });
    });

    describe('generateByChatModel function', () => {
      it('should generate image without imageUrl parameter', async () => {
        const mockChatResponse = {
          choices: [
            {
              message: {
                images: [
                  {
                    image_url: {
                      url: 'data:image/png;base64,generatedWithoutInputImage',
                    },
                  },
                ],
              },
            },
          ],
        };

        vi.mocked(mockClient.chat.completions.create).mockResolvedValue(mockChatResponse as any);

        const payload: CreateImagePayload = {
          model: 'gemini-2.0-flash:image',
          params: {
            prompt: 'Generate a cat image',
          },
        };

        const result = await createOpenAICompatibleImage(mockClient, payload, 'openrouter');

        expect(result.imageUrl).toBe('data:image/png;base64,generatedWithoutInputImage');
        expect(mockClient.chat.completions.create).toHaveBeenCalledWith({
          messages: [
            {
              content: [
                {
                  text: 'Generate a cat image',
                  type: 'text',
                },
              ],
              role: 'user',
            },
          ],
          model: 'gemini-2.0-flash',
          stream: false,
        });
      });

      it('should handle null imageUrl parameter', async () => {
        const mockChatResponse = {
          choices: [
            {
              message: {
                images: [
                  {
                    image_url: {
                      url: 'data:image/png;base64,generatedImage',
                    },
                  },
                ],
              },
            },
          ],
        };

        vi.mocked(mockClient.chat.completions.create).mockResolvedValue(mockChatResponse as any);

        const payload: CreateImagePayload = {
          model: 'test-model:image',
          params: {
            prompt: 'Generate image',
            imageUrl: null as any,
          },
        };

        const result = await createOpenAICompatibleImage(mockClient, payload, 'test-provider');

        expect(result.imageUrl).toBe('data:image/png;base64,generatedImage');
        // Should not include image in content array
        const callArgs = vi.mocked(mockClient.chat.completions.create).mock.calls[0][0] as any;
        expect(callArgs.messages[0].content).toHaveLength(1);
        expect(callArgs.messages[0].content[0].type).toBe('text');
      });

      it('should throw error when no message in response', async () => {
        const mockChatResponse = {
          choices: [
            {
              // message is missing
            },
          ],
        };

        vi.mocked(mockClient.chat.completions.create).mockResolvedValue(mockChatResponse as any);

        const payload: CreateImagePayload = {
          model: 'test-model:image',
          params: {
            prompt: 'Generate image',
          },
        };

        await expect(
          createOpenAICompatibleImage(mockClient, payload, 'test-provider'),
        ).rejects.toThrow('No message in chat completion response');
      });

      it('should throw error when images array is missing', async () => {
        const mockChatResponse = {
          choices: [
            {
              message: {
                content: 'Some text response',
              },
            },
          ],
        };

        vi.mocked(mockClient.chat.completions.create).mockResolvedValue(mockChatResponse as any);

        const payload: CreateImagePayload = {
          model: 'test-model:image',
          params: {
            prompt: 'Generate image',
          },
        };

        await expect(
          createOpenAICompatibleImage(mockClient, payload, 'test-provider'),
        ).rejects.toThrow('No image generated in chat completion response');
      });

      it('should throw error when images array is empty', async () => {
        const mockChatResponse = {
          choices: [
            {
              message: {
                images: [],
              },
            },
          ],
        };

        vi.mocked(mockClient.chat.completions.create).mockResolvedValue(mockChatResponse as any);

        const payload: CreateImagePayload = {
          model: 'test-model:image',
          params: {
            prompt: 'Generate image',
          },
        };

        await expect(
          createOpenAICompatibleImage(mockClient, payload, 'test-provider'),
        ).rejects.toThrow('No image generated in chat completion response');
      });

      it('should throw error when image_url is missing in images array', async () => {
        const mockChatResponse = {
          choices: [
            {
              message: {
                images: [
                  {
                    // image_url is missing
                    someOtherField: 'value',
                  },
                ],
              },
            },
          ],
        };

        vi.mocked(mockClient.chat.completions.create).mockResolvedValue(mockChatResponse as any);

        const payload: CreateImagePayload = {
          model: 'test-model:image',
          params: {
            prompt: 'Generate image',
          },
        };

        await expect(
          createOpenAICompatibleImage(mockClient, payload, 'test-provider'),
        ).rejects.toThrow('No image generated in chat completion response');
      });

      it('should throw error when url is missing in image_url object', async () => {
        const mockChatResponse = {
          choices: [
            {
              message: {
                images: [
                  {
                    image_url: {
                      // url is missing
                      detail: 'high',
                    },
                  },
                ],
              },
            },
          ],
        };

        vi.mocked(mockClient.chat.completions.create).mockResolvedValue(mockChatResponse as any);

        const payload: CreateImagePayload = {
          model: 'test-model:image',
          params: {
            prompt: 'Generate image',
          },
        };

        await expect(
          createOpenAICompatibleImage(mockClient, payload, 'test-provider'),
        ).rejects.toThrow('No image generated in chat completion response');
      });

      it('should successfully process image with valid imageUrl', async () => {
        const mockImageUrl = 'data:image/jpeg;base64,validBase64Data';

        vi.spyOn(uriParserModule, 'parseDataUri').mockReturnValue({
          type: 'base64',
          base64: 'validBase64Data',
          mimeType: 'image/jpeg',
        });

        const mockChatResponse = {
          choices: [
            {
              message: {
                images: [
                  {
                    image_url: {
                      url: 'data:image/png;base64,processedResult',
                    },
                  },
                ],
              },
            },
          ],
        };

        vi.mocked(mockClient.chat.completions.create).mockResolvedValue(mockChatResponse as any);

        const payload: CreateImagePayload = {
          model: 'vision-model:image',
          params: {
            prompt: 'Edit this image by adding a sunset',
            imageUrls: [mockImageUrl],
          },
        };

        const result = await createOpenAICompatibleImage(mockClient, payload, 'openrouter');

        expect(result.imageUrl).toBe('data:image/png;base64,processedResult');

        const callArgs = vi.mocked(mockClient.chat.completions.create).mock.calls[0][0] as any;
        expect(callArgs.messages[0].content).toHaveLength(2);
        expect(callArgs.messages[0].content[0]).toEqual({
          text: 'Edit this image by adding a sunset',
          type: 'text',
        });
        expect(callArgs.messages[0].content[1]).toEqual({
          image_url: {
            url: mockImageUrl,
          },
          type: 'image_url',
        });
      });
    });
  });

  describe('routing logic', () => {
    it('should route to chat model when model ends with :image', async () => {
      const mockChatResponse = {
        choices: [
          {
            message: {
              images: [
                {
                  image_url: {
                    url: 'data:image/png;base64,chatModelResult',
                  },
                },
              ],
            },
          },
        ],
      };

      vi.mocked(mockClient.chat.completions.create).mockResolvedValue(mockChatResponse as any);

      const payload: CreateImagePayload = {
        model: 'some-model:image',
        params: {
          prompt: 'Test routing',
        },
      };

      const result = await createOpenAICompatibleImage(mockClient, payload, 'test-provider');

      expect(result.imageUrl).toBe('data:image/png;base64,chatModelResult');
      expect(mockClient.chat.completions.create).toHaveBeenCalled();
      expect(mockClient.images.generate).not.toHaveBeenCalled();
      expect(mockClient.images.edit).not.toHaveBeenCalled();
    });

    it('should route by logical image model while sending mapped model id', async () => {
      const mockChatResponse = {
        choices: [
          {
            message: {
              images: [
                {
                  image_url: {
                    url: 'data:image/png;base64,mappedChatModelResult',
                  },
                },
              ],
            },
          },
        ],
      };

      vi.mocked(mockClient.chat.completions.create).mockResolvedValue(mockChatResponse as any);

      const payload: CreateImagePayload = {
        model: 'logical-model:image',
        params: {
          prompt: 'Test mapped routing',
        },
      };

      const result = await createOpenAICompatibleImage(mockClient, payload, 'test-provider', {
        requestModel: 'upstream-model',
        routingModel: 'logical-model:image',
      });

      expect(result.imageUrl).toBe('data:image/png;base64,mappedChatModelResult');
      expect(mockClient.chat.completions.create).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'upstream-model' }),
      );
      expect(mockClient.images.generate).not.toHaveBeenCalled();
      expect(mockClient.images.edit).not.toHaveBeenCalled();
    });

    it('should route to image mode when model does not end with :image', async () => {
      const mockImageResponse = {
        data: [
          {
            b64_json: 'imageModelBase64Result',
          },
        ],
      };

      vi.mocked(mockClient.images.generate).mockResolvedValue(mockImageResponse as any);

      const payload: CreateImagePayload = {
        model: 'dall-e-3',
        params: {
          prompt: 'Test traditional image generation',
        },
      };

      const result = await createOpenAICompatibleImage(mockClient, payload, 'openai');

      expect(result.imageUrl).toBe('data:image/png;base64,imageModelBase64Result');
      expect(mockClient.images.generate).toHaveBeenCalled();
      expect(mockClient.chat.completions.create).not.toHaveBeenCalled();
    });
  });

  describe('image mode - background parameter', () => {
    const referenceImage =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

    const mockImageResponse = { data: [{ b64_json: 'backgroundResult' }] };

    it('preserves an explicit auto PNG background for a custom model', async () => {
      vi.mocked(mockClient.images.generate).mockResolvedValue(mockImageResponse as any);

      await createOpenAICompatibleImage(
        mockClient,
        {
          model: 'custom-image-model',
          params: { background: 'auto', outputFormat: 'png', prompt: 'A red apple' },
        },
        'custom',
      );

      expect(vi.mocked(mockClient.images.generate).mock.calls[0][0]).toHaveProperty(
        'background',
        'auto',
      );
    });

    it('should omit background when it is auto', async () => {
      vi.mocked(mockClient.images.generate).mockResolvedValue(mockImageResponse as any);

      const payload: CreateImagePayload = {
        model: 'gpt-image-2',
        params: { background: 'auto', prompt: 'A red apple' },
      };

      await createOpenAICompatibleImage(mockClient, payload, 'openai');

      const requestArgs = vi.mocked(mockClient.images.generate).mock.calls[0][0];
      expect(requestArgs).not.toHaveProperty('background');
    });

    it('should forward opaque and transparent to images.generate', async () => {
      vi.mocked(mockClient.images.generate).mockResolvedValue(mockImageResponse as any);

      for (const background of ['opaque', 'transparent']) {
        vi.mocked(mockClient.images.generate).mockClear();
        const payload: CreateImagePayload = {
          model: 'gpt-image-2',
          params: { background, prompt: 'A red apple' },
        };

        await createOpenAICompatibleImage(mockClient, payload, 'openai');

        expect(vi.mocked(mockClient.images.generate).mock.calls[0][0]).toMatchObject({
          background,
        });
      }
    });

    it('should omit background auto on the edit path too', async () => {
      vi.mocked(mockClient.images.edit).mockResolvedValue(mockImageResponse as any);

      const payload: CreateImagePayload = {
        model: 'gpt-image-2',
        params: {
          background: 'auto',
          imageUrl: referenceImage,
          prompt: 'Adjust the subject',
        },
      };

      await createOpenAICompatibleImage(mockClient, payload, 'openai');

      expect(vi.mocked(mockClient.images.edit).mock.calls[0][0]).not.toHaveProperty('background');
    });

    it('forwards transparent background with all 16 reference images on edits', async () => {
      vi.mocked(mockClient.images.edit).mockResolvedValue(mockImageResponse as any);

      const payload: CreateImagePayload = {
        model: 'gpt-image-2',
        params: {
          background: 'transparent',
          imageUrls: Array.from({ length: 16 }, () => referenceImage),
          prompt: 'Cut out the subject',
        },
      };

      await createOpenAICompatibleImage(mockClient, payload, 'openai');

      const request = vi.mocked(mockClient.images.edit).mock.calls[0][0];
      expect(request).toMatchObject({ background: 'transparent' });
      expect(request.image).toHaveLength(16);
    });
  });

  describe('image mode - parameter mapping', () => {
    it('should map single imageUrl string parameter to image array', async () => {
      const mockImageResponse = {
        data: [
          {
            b64_json: 'editedImageResult',
          },
        ],
      };

      // Mock the SSRF-safe download for the input image
      const mockArrayBuffer = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer;
      vi.mocked(ssrfSafeFetch).mockResolvedValue({
        ok: true,
        arrayBuffer: async () => mockArrayBuffer,
        headers: {
          get: (name: string) => (name === 'content-type' ? 'image/jpeg' : null),
        },
      } as any);

      vi.mocked(mockClient.images.edit).mockResolvedValue(mockImageResponse as any);

      const payload: CreateImagePayload = {
        model: 'dall-e-2',
        params: {
          prompt: 'Edit image',
          imageUrl: 'https://example.com/single-image.jpg',
        },
      };

      const result = await createOpenAICompatibleImage(mockClient, payload, 'openai');

      expect(result.imageUrl).toBe('data:image/png;base64,editedImageResult');
      expect(mockClient.images.edit).toHaveBeenCalled();
    });

    it('should handle imageUrl with empty string by not converting to array', async () => {
      const mockImageResponse = {
        data: [
          {
            b64_json: 'generatedImage',
          },
        ],
      };

      vi.mocked(mockClient.images.generate).mockResolvedValue(mockImageResponse as any);

      const payload: CreateImagePayload = {
        model: 'dall-e-3',
        params: {
          prompt: 'Generate image',
          imageUrl: '',
        },
      };

      const result = await createOpenAICompatibleImage(mockClient, payload, 'openai');

      expect(result.imageUrl).toBe('data:image/png;base64,generatedImage');
      expect(mockClient.images.generate).toHaveBeenCalled();
      expect(mockClient.images.edit).not.toHaveBeenCalled();
    });

    it('should handle imageUrl with whitespace-only string', async () => {
      const mockImageResponse = {
        data: [
          {
            b64_json: 'generatedImage',
          },
        ],
      };

      vi.mocked(mockClient.images.generate).mockResolvedValue(mockImageResponse as any);

      const payload: CreateImagePayload = {
        model: 'dall-e-3',
        params: {
          prompt: 'Generate image',
          imageUrl: '   ',
        },
      };

      const result = await createOpenAICompatibleImage(mockClient, payload, 'openai');

      expect(result.imageUrl).toBe('data:image/png;base64,generatedImage');
      expect(mockClient.images.generate).toHaveBeenCalled();
      expect(mockClient.images.edit).not.toHaveBeenCalled();
    });
  });

  describe('reference images', () => {
    it('rejects imageUrl and imageUrls together instead of letting one overwrite the other', async () => {
      await expect(
        createOpenAICompatibleImage(
          mockClient,
          {
            model: 'gpt-image-2',
            params: {
              imageUrl: 'https://example.com/a.jpg',
              imageUrls: ['https://example.com/b.jpg'],
              prompt: 'Merge these images',
            },
          },
          'openai',
        ),
      ).rejects.toThrow('Pass reference images in either imageUrl or imageUrls, not both.');
      expect(mockClient.images.edit).not.toHaveBeenCalled();
      expect(mockClient.images.generate).not.toHaveBeenCalled();
    });

    it('rejects imageUrl for :image chat models, which declare only imageUrls', async () => {
      await expect(
        createOpenAICompatibleImage(
          mockClient,
          {
            model: 'google/gemini-2.5-flash-image:image',
            params: { imageUrl: 'data:image/png;base64,Zmlyc3Q=', prompt: 'Edit this image' },
          },
          'openrouter',
        ),
      ).rejects.toThrow('Chat image models take reference images in imageUrls, not imageUrl.');
      expect(mockClient.chat.completions.create).not.toHaveBeenCalled();
    });

    it('sends imageUrls references to :image chat models in order', async () => {
      const first = 'data:image/png;base64,Zmlyc3Q=';
      const second = 'data:image/jpeg;base64,c2Vjb25k';
      vi.spyOn(uriParserModule, 'parseDataUri').mockImplementation((url: string) => {
        const [, mimeType, base64] = url.match(/^data:([^;]+);base64,(.+)$/)!;
        return { base64, mimeType, type: 'base64' } as any;
      });
      vi.mocked(mockClient.chat.completions.create).mockResolvedValue({
        choices: [
          { message: { images: [{ image_url: { url: 'data:image/png;base64,chatResult' } }] } },
        ],
      } as any);

      const result = await createOpenAICompatibleImage(
        mockClient,
        {
          model: 'google/gemini-2.5-flash-image:image',
          params: { imageUrls: [first, second], prompt: 'Merge these images' },
        },
        'openrouter',
      );

      expect(result.imageUrl).toBe('data:image/png;base64,chatResult');
      const request = vi.mocked(mockClient.chat.completions.create).mock.calls[0][0] as any;
      expect(request.messages[0].content).toEqual([
        { text: 'Merge these images', type: 'text' },
        { image_url: { url: first }, type: 'image_url' },
        { image_url: { url: second }, type: 'image_url' },
      ]);
    });
  });

  describe('image mode - response format handling', () => {
    it('should handle URL format response instead of base64', async () => {
      const mockImageUrl = 'https://oaidalleapiprodscus.blob.core.windows.net/generated/image.png';
      const mockImageResponse = {
        data: [
          {
            url: mockImageUrl,
          },
        ],
      };

      vi.mocked(mockClient.images.generate).mockResolvedValue(mockImageResponse as any);

      const payload: CreateImagePayload = {
        model: 'dall-e-3',
        params: {
          prompt: 'Generate image with URL response',
        },
      };

      const result = await createOpenAICompatibleImage(mockClient, payload, 'openai');

      expect(result.imageUrl).toBe(mockImageUrl);
      expect(mockClient.images.generate).toHaveBeenCalled();
    });

    it('should throw error when imageData has neither url nor b64_json', async () => {
      const mockImageResponse = {
        data: [
          {
            // Missing both url and b64_json
            revised_prompt: 'some prompt',
          },
        ],
      };

      vi.mocked(mockClient.images.generate).mockResolvedValue(mockImageResponse as any);

      const payload: CreateImagePayload = {
        model: 'dall-e-3',
        params: {
          prompt: 'Test',
        },
      };

      await expect(createOpenAICompatibleImage(mockClient, payload, 'openai')).rejects.toThrow(
        'Invalid image response: missing both b64_json and url fields',
      );
    });

    it('should throw error when response data is not an array', async () => {
      const mockImageResponse = {
        data: 'not an array',
      };

      vi.mocked(mockClient.images.generate).mockResolvedValue(mockImageResponse as any);

      const payload: CreateImagePayload = {
        model: 'dall-e-3',
        params: {
          prompt: 'Test',
        },
      };

      await expect(createOpenAICompatibleImage(mockClient, payload, 'openai')).rejects.toThrow(
        'Invalid image response: missing or empty data array',
      );
    });

    it('should throw error when imageData is undefined in array', async () => {
      const mockImageResponse = {
        data: [undefined],
      };

      vi.mocked(mockClient.images.generate).mockResolvedValue(mockImageResponse as any);

      const payload: CreateImagePayload = {
        model: 'dall-e-3',
        params: {
          prompt: 'Test',
        },
      };

      await expect(createOpenAICompatibleImage(mockClient, payload, 'openai')).rejects.toThrow(
        'Invalid image response: first data item is null or undefined',
      );
    });
  });

  describe('image mode - animated GIF output', () => {
    it.each([
      ['custom-gif-model', 'vendor-gif', true],
      ['gpt-image-2.6-sunburst', 'image-deployment', false],
      ['image-alias', 'gpt-image-2.6-flare', false],
    ] as const)('handles GIF background for %s mapped to %s', async (model, requestModel, keep) => {
      vi.mocked(mockClient.images.generate).mockResolvedValue({
        data: [{ b64_json: 'R0lGODlh' }],
      } as any);

      await createOpenAICompatibleImage(
        mockClient,
        {
          model,
          params: { background: 'opaque', outputFormat: 'gif', prompt: 'a cat', size: '1024x1024' },
        },
        'openai',
        { requestModel },
      );

      const request = vi.mocked(mockClient.images.generate).mock.calls[0][0];
      expect(request).toMatchObject({ model: requestModel, output_format: 'gif' });
      expect(request).not.toHaveProperty('size');
      if (keep) expect(request).toHaveProperty('background', 'opaque');
      else expect(request).not.toHaveProperty('background');
    });

    it('sends GIF fields in snake_case and returns a GIF data URI', async () => {
      vi.mocked(mockClient.images.generate).mockResolvedValue({
        data: [{ b64_json: 'R0lGODlh' }],
        output_format: 'gif',
      } as any);

      const result = await createOpenAICompatibleImage(
        mockClient,
        {
          model: 'gpt-image-2.6-flare',
          params: {
            background: 'transparent',
            frameCount: 12,
            frameDurationMs: 120,
            outputFormat: 'gif',
            prompt: 'a cat',
          },
        },
        'openai',
      );

      const args = vi.mocked(mockClient.images.generate).mock.calls[0][0] as any;
      expect(args).toMatchObject({ frame_count: 12, frame_duration_ms: 120, output_format: 'gif' });
      expect(args).not.toHaveProperty('background');
      expect(args).not.toHaveProperty('frameCount');
      expect(result.imageUrl).toBe('data:image/gif;base64,R0lGODlh');
    });

    it('drops frame fields for static output', async () => {
      vi.mocked(mockClient.images.generate).mockResolvedValue({
        data: [{ b64_json: 'png' }],
      } as any);

      const result = await createOpenAICompatibleImage(
        mockClient,
        {
          model: 'gpt-image-2.6-flare',
          params: { frameCount: 9, frameDurationMs: 200, outputFormat: 'png', prompt: 'a cat' },
        },
        'openai',
      );

      const args = vi.mocked(mockClient.images.generate).mock.calls[0][0] as any;
      expect(args.output_format).toBe('png');
      expect(args).not.toHaveProperty('frame_count');
      expect(args).not.toHaveProperty('frame_duration_ms');
      expect(result.imageUrl).toBe('data:image/png;base64,png');
    });

    it('rejects GIF output with reference images before downloading them', async () => {
      global.fetch = vi.fn();

      await expect(
        createOpenAICompatibleImage(
          mockClient,
          {
            model: 'gpt-image-2.6-flare',
            params: { imageUrls: ['https://example.com/a.png'], outputFormat: 'gif', prompt: 'p' },
          },
          'openai',
        ),
      ).rejects.toThrow('Animated GIF output does not support reference images');
      expect(global.fetch).not.toHaveBeenCalled();
      expect(mockClient.images.edit).not.toHaveBeenCalled();
    });
  });

  describe('image mode - usage tracking', () => {
    it('should include modelUsage when usage is present in response', async () => {
      const mockImageResponse = {
        data: [
          {
            b64_json: 'imageWithUsage',
          },
        ],
        usage: {
          total_tokens: 1000,
          input_tokens: 100,
          output_tokens: 900,
          input_tokens_details: {
            text_tokens: 50,
            image_tokens: 50,
          },
        },
      };

      vi.mocked(mockClient.images.generate).mockResolvedValue(mockImageResponse as any);

      const payload: CreateImagePayload = {
        model: 'dall-e-3',
        params: {
          prompt: 'Generate image with usage tracking',
        },
      };

      const result = await createOpenAICompatibleImage(mockClient, payload, 'openai');

      expect(result.imageUrl).toBe('data:image/png;base64,imageWithUsage');
      expect(result.modelUsage).toBeDefined();
      expect(result.modelUsage?.inputImageTokens).toBe(50);
      expect(result.modelUsage?.inputTextTokens).toBe(50);
      expect(result.modelUsage?.outputImageTokens).toBe(900);
    });

    it('should not include modelUsage when usage is missing in response', async () => {
      const mockImageResponse = {
        data: [
          {
            b64_json: 'imageWithoutUsage',
          },
        ],
        // No usage field
      };

      vi.mocked(mockClient.images.generate).mockResolvedValue(mockImageResponse as any);

      const payload: CreateImagePayload = {
        model: 'dall-e-3',
        params: {
          prompt: 'Generate image without usage tracking',
        },
      };

      const result = await createOpenAICompatibleImage(mockClient, payload, 'openai');

      expect(result.imageUrl).toBe('data:image/png;base64,imageWithoutUsage');
      expect(result.modelUsage).toBeUndefined();
    });
  });
});
