/**
 * 粘贴/拖入图片的预处理。
 *
 * 图片直接以 data URL 存进提示词 HTML —— 这是刻意的选择：
 *   1) 云存储只提供 1 小时有效的签名地址，存进内容会过期；
 *   2) 存储桶只有 `users/<uid>`（仅本人）与 `shared`（全站可读）两级，
 *      放 shared 等于让别的租户能列出所有图片，破坏多租户隔离；
 *   3) data URL 跟着行数据走，RLS 与正文完全一致，导出/复制也还在。
 * 代价是行体积，所以这里先做压缩并给硬上限：超限就明确报错，不静默降质。
 */

const ACCEPTED = /^image\/(png|jpeg|webp|gif|bmp|avif)$/i;

/** 压缩后的目标体积上限：单张 320 KB（base64 后约 430 KB） */
export const MAX_IMAGE_BYTES = 320 * 1024;
/** 原图上限：20 MB，超过基本是误操作 */
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
/** 长边上限：截图在 1400px 宽下已经足够看清 */
const MAX_EDGE = 1400;

export interface PreparedImage {
  dataUrl: string;
  width: number;
  height: number;
  /** 压缩后实际字节数（估算，base64 长度换算） */
  bytes: number;
}

function base64Bytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  const body = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return Math.round((body.length * 3) / 4);
}

async function decode(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file);
    } catch {
      /* 部分格式（如老 GIF）createImageBitmap 会失败，退回 <img> */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('图片解码失败，换一张试试'));
      image.src = url;
    });
  } finally {
    // 解码完成后再释放；<img> 已把像素读进内存
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

function draw(
  source: ImageBitmap | HTMLImageElement,
  width: number,
  height: number,
  opaque: boolean,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('浏览器不支持图片处理');
  if (opaque) {
    // JPEG 没有透明通道，先把底色刷白，避免透明区域变黑
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
  }
  context.imageSmoothingQuality = 'high';
  context.drawImage(source as CanvasImageSource, 0, 0, width, height);
  return canvas;
}

/**
 * 把用户粘贴的图片压到可用体积。
 *
 * 先按长边缩到 1400，再逐步降质量/尺寸，直到落进上限；
 * 全程用 WebP（体积约为 PNG 的 1/5），失败则退回 JPEG。
 */
export async function prepareImage(file: File): Promise<PreparedImage> {
  if (!ACCEPTED.test(file.type)) {
    throw new Error('只支持 PNG / JPG / WebP / GIF 图片，截图与拖拽的图片都可以');
  }
  if (file.size > MAX_SOURCE_BYTES) {
    throw new Error('图片超过 20MB，请先裁剪或压缩后再粘贴');
  }

  const source = await decode(file);
  const naturalWidth = 'width' in source ? source.width : 0;
  const naturalHeight = 'height' in source ? source.height : 0;
  if (!naturalWidth || !naturalHeight) throw new Error('读不出图片尺寸，换一张试试');

  const opaque = !/png|webp|gif/i.test(file.type);
  let edge = Math.min(MAX_EDGE, Math.max(naturalWidth, naturalHeight));
  let quality = 0.86;

  for (let attempt = 0; attempt < 7; attempt += 1) {
    const scale = edge / Math.max(naturalWidth, naturalHeight);
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));
    const canvas = draw(source, width, height, opaque);

    const webp = canvas.toDataURL('image/webp', quality);
    const dataUrl = webp.startsWith('data:image/webp')
      ? webp
      : canvas.toDataURL('image/jpeg', quality);
    const bytes = base64Bytes(dataUrl);

    if (bytes <= MAX_IMAGE_BYTES) {
      if ('close' in source) source.close();
      return { dataUrl, width, height, bytes };
    }

    // 先降质量，再缩尺寸：质量对观感影响更小
    if (quality > 0.62) quality -= 0.08;
    else edge = Math.round(edge * 0.82);
  }

  if ('close' in source) source.close();
  throw new Error('这张图压缩后仍超过 320KB，请裁剪掉无关区域后再粘贴');
}
