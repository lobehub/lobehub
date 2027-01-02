import { encode } from 'silk-wasm';
import { describe, expect, it, vi } from 'vitest';

import {
  decodeWechatVoice,
  DEFAULT_WECHAT_VOICE_SAMPLE_RATE,
  isSilkStream,
  normalizeSilkStream,
  pcmS16ToWav,
  splitOpusRawPackets,
} from './voice';

const SILK_MAGIC = Buffer.from('#!SILK_V3', 'ascii');

/**
 * 200ms 440Hz sine as mono pcm_s16le, then SILK-encoded by silk-wasm. The
 * encoder emits the Tencent form (`0x02` + `#!SILK_V3`), same as WeChat.
 */
async function makeSilk(sampleRate = DEFAULT_WECHAT_VOICE_SAMPLE_RATE): Promise<Buffer> {
  const samples = Math.round(sampleRate * 0.2);
  const pcm = new Int16Array(samples);
  for (let i = 0; i < samples; i++) {
    pcm[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 8000);
  }
  const { data } = await encode(pcm.buffer, sampleRate);
  return Buffer.from(data);
}

/** 220ms 440Hz sine in the container newer WeChat clients send: 11 Opus packets of 20ms. */
const OPUS_RAW = Buffer.from(
  'IyFPUFVTX1JBV19WMQIBAB4AuH60QCiH4jlhxjIT1l6IvGh3SDObBiEapeYAGBw1HgC4Q7wA85mIc98yU+3i534HFVjlevuefdcNMnlwAtEeALgF6NZ+ShP/WhYApNg3KYb+MZFNd+jjtwtFk9Cj2B4AuCIQtUZ1TQGvrfMQPYPL1QXeyMI3TtwuM9ZBuVeVHgC4JH2SOMqsv3o+69vEMwHmb/Q2ByBBK44QyzPIJ9MeALgYJC+KeKSX9h1MzNQGw3nqvzqbLkIDntY2nAQoSh4AuCRu9/ts/O82H67Yc41t8ag+A/r7nn3XDTJ5eF8VHgC4BejUNHy1BOrQDMlXoLIWuckRTXfo47cLRZPbQ9geALgiELVGfhrLXesTJn1tV1TpEHqJevPcLjPWQblXlR4AuCR9kjjKrL96PuvbxDMB5m/0NgcgQSuOEMszyCfTHgC4fpxmaUDBqRyOoDpcTGOmL+2+bQV+26CACB4ADsw=',
  'base64',
);

const readWavHeader = (wav: Buffer) => ({
  audioFormat: wav.readUInt16LE(20),
  bitsPerSample: wav.readUInt16LE(34),
  channels: wav.readUInt16LE(22),
  data: wav.subarray(36, 40).toString('ascii'),
  dataSize: wav.readUInt32LE(40),
  riff: wav.subarray(0, 4).toString('ascii'),
  riffSize: wav.readUInt32LE(4),
  sampleRate: wav.readUInt32LE(24),
  wave: wav.subarray(8, 12).toString('ascii'),
});

describe('normalizeSilkStream / isSilkStream', () => {
  it('keeps a Tencent-prefixed SILK stream as is', () => {
    const prefixed = Buffer.concat([Buffer.from([0x02]), SILK_MAGIC, Buffer.from([1, 2, 3])]);
    expect(isSilkStream(prefixed)).toBe(true);
    expect(normalizeSilkStream(prefixed)).toBe(prefixed);
  });

  it('adds the 0x02 prefix to a bare SILK stream', () => {
    const bare = Buffer.concat([SILK_MAGIC, Buffer.from([1, 2, 3])]);
    expect(isSilkStream(bare)).toBe(true);
    const normalized = normalizeSilkStream(bare);
    expect(normalized[0]).toBe(0x02);
    expect(normalized.subarray(1).equals(bare)).toBe(true);
  });

  it('rejects non-SILK bytes', () => {
    expect(isSilkStream(Buffer.from('hello world'))).toBe(false);
    expect(isSilkStream(Buffer.from([0x02, 0x00, 0x01]))).toBe(false);
    expect(isSilkStream(Buffer.alloc(0))).toBe(false);
    const raw = Buffer.from('hello world');
    expect(normalizeSilkStream(raw)).toBe(raw);
  });
});

describe('pcmS16ToWav', () => {
  it('writes a valid mono 16-bit RIFF header', () => {
    const pcm = new Uint8Array([0, 0, 1, 0, 2, 0, 3, 0]);
    const wav = pcmS16ToWav(pcm, 16_000);
    expect(wav.length).toBe(44 + pcm.length);
    expect(readWavHeader(wav)).toEqual({
      audioFormat: 1,
      bitsPerSample: 16,
      channels: 1,
      data: 'data',
      dataSize: 8,
      riff: 'RIFF',
      riffSize: 36 + 8,
      sampleRate: 16_000,
      wave: 'WAVE',
    });
    expect(wav.subarray(44).equals(Buffer.from(pcm))).toBe(true);
  });
});

describe('splitOpusRawPackets', () => {
  it('reads every length-prefixed packet up to the end', () => {
    const packets = splitOpusRawPackets(OPUS_RAW);
    expect(packets.map((packet) => packet.length)).toEqual(Array.from({ length: 11 }, () => 30));
  });

  it.each([
    ['no packets', OPUS_RAW.subarray(0, 16)],
    ['a header cut short', OPUS_RAW.subarray(0, 14)],
    ['half a length', OPUS_RAW.subarray(0, 17)],
    ['an empty packet', Buffer.concat([OPUS_RAW.subarray(0, 16), Buffer.from([0, 0])])],
  ])('rejects %s', (_, stream) => {
    expect(() => splitOpusRawPackets(stream)).toThrow(/OPUS_RAW_V1/);
  });
});

describe('decodeWechatVoice', () => {
  it('decodes SILK to a playable WAV using the protocol default sample rate', async () => {
    const silk = await makeSilk();
    const result = await decodeWechatVoice(silk, { encode_type: 6 });

    expect(result.mimeType).toBe('audio/wav');
    expect(result.name).toBe('voice.wav');
    const header = readWavHeader(result.buffer);
    expect(header.riff).toBe('RIFF');
    expect(header.sampleRate).toBe(DEFAULT_WECHAT_VOICE_SAMPLE_RATE);
    // 200ms mono 16-bit @ 24kHz ≈ 9600 bytes; decoder pads to frame boundary.
    expect(header.dataSize).toBeGreaterThanOrEqual(9600);
    expect(result.durationMs).toBeGreaterThanOrEqual(200);
  });

  it('honours voice_item.sample_rate', async () => {
    const silk = await makeSilk(16_000);
    const result = await decodeWechatVoice(silk, { encode_type: 6, sample_rate: 16_000 });
    expect(readWavHeader(result.buffer).sampleRate).toBe(16_000);
  });

  it('decodes a bare #!SILK_V3 stream even without encode_type', async () => {
    const silk = await makeSilk();
    expect(silk[0]).toBe(0x02);
    const bare = silk.subarray(1);
    const result = await decodeWechatVoice(bare);
    expect(result.mimeType).toBe('audio/wav');
    expect(readWavHeader(result.buffer).dataSize).toBeGreaterThanOrEqual(9600);
  });

  // Production sample 2026-12-30: iLink sent this container with the MP3 encode type.
  it.each([7, 6, undefined])('decodes raw Opus labelled encode_type %s', async (encode_type) => {
    const onError = vi.fn();
    const result = await decodeWechatVoice(OPUS_RAW, { encode_type }, onError);

    expect(onError).not.toHaveBeenCalled();
    expect(result).toMatchObject({ durationMs: 220, mimeType: 'audio/wav', name: 'voice.wav' });
    const header = readWavHeader(result.buffer);
    expect(header).toMatchObject({ channels: 1, dataSize: 220 * 24 * 2, sampleRate: 24_000 });

    // The tone itself survives: 440Hz crosses zero upwards about 440 times a second.
    const pcm = new Int16Array(new Uint8Array(result.buffer.subarray(44)).buffer);
    const crossings = pcm.filter((sample, i) => i > 0 && pcm[i - 1]! < 0 && sample >= 0).length;
    expect(crossings / 0.22).toBeGreaterThan(380);
    expect(crossings / 0.22).toBeLessThan(500);
  });

  it('falls back and reports the error when a raw Opus stream is cut off', async () => {
    const onError = vi.fn();
    const cut = OPUS_RAW.subarray(0, -5);
    const result = await decodeWechatVoice(cut, { encode_type: 7 }, onError);

    expect(result).toEqual({ buffer: cut, mimeType: 'audio/opus', name: 'voice.opus' });
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('decodes SILK that is labelled MP3', async () => {
    const result = await decodeWechatVoice(await makeSilk(), { encode_type: 7 });
    expect(result.mimeType).toBe('audio/wav');
  });

  it('passes MP3 through untouched', async () => {
    const mp3 = Buffer.from([0xff, 0xfb, 0x90, 0x00]);
    const result = await decodeWechatVoice(mp3, { encode_type: 7 });
    expect(result).toEqual({ buffer: mp3, mimeType: 'audio/mpeg', name: 'voice.mp3' });
  });

  it('falls back to raw audio/silk when the stream is not SILK', async () => {
    const onError = vi.fn();
    const raw = Buffer.from('not audio');
    const result = await decodeWechatVoice(raw, undefined, onError);
    expect(result).toEqual({ buffer: raw, mimeType: 'audio/silk', name: 'voice.silk' });
    expect(onError).not.toHaveBeenCalled();
  });

  it('falls back and reports the error when SILK decoding fails', async () => {
    const onError = vi.fn();
    const corrupt = Buffer.concat([
      Buffer.from([0x02]),
      SILK_MAGIC,
      Buffer.from([0xff, 0xff, 0xff]),
    ]);
    const result = await decodeWechatVoice(corrupt, { encode_type: 6 }, onError);
    expect(result.mimeType).toBe('audio/silk');
    expect(result.name).toBe('voice.silk');
    expect(result.buffer).toBe(corrupt);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
