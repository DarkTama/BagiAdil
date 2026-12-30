/**
 * Browser-only QR image decoding. `jsqr` is lazy-loaded on first use so the
 * initial bundle stays untouched. No image ever leaves the device.
 */

const INITIAL_MAX_DIMENSION = 1200;
const RETRY_MAX_DIMENSION = 2400;

function imageToImageData(img, maxDimension) {
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (!width || !height) return null;
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return {
    data: ctx.getImageData(0, 0, canvas.width, canvas.height),
    width: canvas.width,
    height: canvas.height,
    originalWidth: width,
    originalHeight: height,
  };
}

/**
 * Decode a QR code from an uploaded image file.
 * @param {File|Blob} file
 * @returns {Promise<string|null>} decoded payload, or null when unreadable
 */
export async function decodeQrFromFile(file) {
  if (!file) return null;
  const url = URL.createObjectURL(file);
  try {
    const img = new window.Image();
    await new Promise((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('image load failed'));
      img.src = url;
    });

    const { default: jsQR } = await import('jsqr');
    const decoder = typeof jsQR === 'function' ? jsQR : jsQR?.default;
    if (typeof decoder !== 'function') return null;

    const first = imageToImageData(img, INITIAL_MAX_DIMENSION);
    if (!first) return null;
    const result = decoder(first.data.data, first.width, first.height, {
      inversionAttempts: 'attemptBoth',
    });
    if (result?.data) return result.data;

    // Retry once at higher resolution when the original image was downscaled.
    if (Math.max(first.originalWidth, first.originalHeight) > INITIAL_MAX_DIMENSION) {
      const retry = imageToImageData(img, RETRY_MAX_DIMENSION);
      if (retry) {
        const retryResult = decoder(retry.data.data, retry.width, retry.height, {
          inversionAttempts: 'attemptBoth',
        });
        if (retryResult?.data) return retryResult.data;
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
