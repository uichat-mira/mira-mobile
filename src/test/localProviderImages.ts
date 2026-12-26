import { Buffer } from 'node:buffer';
import { crc32, deflateSync } from 'node:zlib';
import type { ChatAttachment } from '../chat/chatAttachment';
import type { OpenAiStandardProtocol as Protocol } from '../provider/openAiStandardProtocol';
import type { WireMessage } from './localProviderEndpoint';

function uint32(value: number) {
  const result = Buffer.alloc(4);
  result.writeUInt32BE(value);
  return result;
}

function pngChunk(type: string, data: Buffer) {
  const payload = Buffer.concat([Buffer.from(type), data]);
  return Buffer.concat([uint32(data.length), payload, uint32(crc32(payload))]);
}

// Valid solid-color PNGs. Uncompressed DEFLATE keeps byte size proportional
// to pixel count so we can vary image count independently of total bytes.
export function syntheticImage(id: string, rgb: number[], width = 16, height = width): ChatAttachment {
  const row = Buffer.alloc(1 + width * 3);
  row.fill(Buffer.from(rgb), 1);
  const png = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', Buffer.concat([uint32(width), uint32(height), Buffer.from([8, 2, 0, 0, 0])])),
    pngChunk('IDAT', deflateSync(Buffer.concat(Array(height).fill(row)), { level: 0 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return { id, kind: 'image', name: id + '.png', mimeType: 'image/png', size: png.length,
    dataUrl: 'data:image/png;base64,' + png.toString('base64') };
}

export function matchesImages(message: WireMessage, protocol: Protocol, expected: readonly ChatAttachment[]) {
  if (!Array.isArray(message.content)) return false;
  const images = message.content.filter(part => part.type === 'image_url' || part.type === 'input_image');
  return images.length === expected.length && images.every((part, index) => {
    const url = protocol === 'openai-responses'
      ? part.type === 'input_image' && typeof part.image_url === 'string' && part.image_url
      : part.type === 'image_url' && typeof part.image_url === 'object' && part.image_url.url;
    return Boolean(url && url.startsWith('data:image/png;base64,') &&
      Buffer.from(url.split(',')[1], 'base64').equals(Buffer.from(expected[index].dataUrl?.split(',')[1] ?? '', 'base64')));
  });
}
