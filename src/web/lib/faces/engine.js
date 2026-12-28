import { access } from 'node:fs/promises';
import path from 'node:path';
import { MODEL_FILES, MODEL_FOLDER } from './models.js';

const MAX_SIDE = 1600;
const DETECT_SIDE = 1280;
const MIN_SCORE = 0.7;
const MAX_FACES = 50;
// Where the eyes, nose and mouth corners sit in the 112×112 picture SFace expects.
const TEMPLATE = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
const SIZE = 112;

export class ImageError extends Error {
  status = 400;
}

/** The similarity transform that best maps the landmarks onto the template, as [a, b, tx, ty]. */
export function alignment(points, target = TEMPLATE) {
  const mean = (list, i) => list.reduce((sum, p) => sum + p[i], 0) / list.length;
  const [px, py, qx, qy] = [mean(points, 0), mean(points, 1), mean(target, 0), mean(target, 1)];
  let a = 0, b = 0, norm = 0;
  points.forEach(([x, y], i) => {
    const [dx, dy, ex, ey] = [x - px, y - py, target[i][0] - qx, target[i][1] - qy];
    a += dx * ex + dy * ey;
    b += dx * ey - dy * ex;
    norm += dx * dx + dy * dy;
  });
  a /= norm;
  b /= norm;
  return [a, b, qx - (a * px - b * py), qy - (b * px + a * py)];
}

/** Cuts out an aligned face, as the planar RGB values SFace takes. */
function alignedFace({ data, width, height }, landmarks) {
  const [a, b, tx, ty] = alignment(landmarks);
  const scale = a * a + b * b;
  const out = new Float32Array(3 * SIZE * SIZE);
  for (let v = 0; v < SIZE; v++) {
    for (let u = 0; u < SIZE; u++) {
      const x = Math.min(Math.max((a * (u - tx) + b * (v - ty)) / scale, 0), width - 1);
      const y = Math.min(Math.max((a * (v - ty) - b * (u - tx)) / scale, 0), height - 1);
      const [x0, y0] = [Math.floor(x), Math.floor(y)];
      const [x1, y1] = [Math.min(x0 + 1, width - 1), Math.min(y0 + 1, height - 1)];
      const [fx, fy] = [x - x0, y - y0];
      for (let c = 0; c < 3; c++) {
        const at = (px, py) => data[(py * width + px) * 3 + c];
        const top = at(x0, y0) * (1 - fx) + at(x1, y0) * fx;
        const bottom = at(x0, y1) * (1 - fx) + at(x1, y1) * fx;
        out[c * SIZE * SIZE + v * SIZE + u] = top * (1 - fy) + bottom * fy;
      }
    }
  }
  return out;
}

const overlap = (a, b) => {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  return (width * height) / (a.width * a.height + b.width * b.height - width * height);
};

/** Reads YuNet's outputs, one cell per position at each of three scales. */
export function decodeDetections(outputs, width, height, minScore = MIN_SCORE) {
  const found = [];
  for (const stride of [8, 16, 32]) {
    const [cols, rows] = [width / stride, height / stride];
    const value = (name) => outputs[`${name}_${stride}`].data;
    const [cls, obj, box, kps] = [value('cls'), value('obj'), value('bbox'), value('kps')];
    for (let i = 0; i < cols * rows; i++) {
      const score = Math.sqrt(Math.min(Math.max(cls[i], 0), 1) * Math.min(Math.max(obj[i], 0), 1));
      if (score < minScore) continue;
      const [col, row] = [i % cols, Math.floor(i / cols)];
      const w = Math.exp(box[i * 4 + 2]) * stride;
      const h = Math.exp(box[i * 4 + 3]) * stride;
      found.push({
        score,
        x: (col + box[i * 4]) * stride - w / 2,
        y: (row + box[i * 4 + 1]) * stride - h / 2,
        width: w,
        height: h,
        landmarks: [0, 1, 2, 3, 4].map((p) => [(col + kps[i * 10 + p * 2]) * stride, (row + kps[i * 10 + p * 2 + 1]) * stride]),
      });
    }
  }
  const kept = [];
  for (const face of found.sort((a, b) => b.score - a.score)) {
    if (kept.every((other) => overlap(face, other) < 0.3)) kept.push(face);
    if (kept.length === MAX_FACES) break;
  }
  return kept;
}

/**
 * Finds the faces in a picture and describes each one. The models load on first use.
 * Boxes are given as fractions of the picture, so any size of it can show them.
 */
export function faceEngine(folder = MODEL_FOLDER) {
  let loading;
  const load = () => (loading ??= (async () => {
    const [{ default: ort }, { default: sharp }] = await Promise.all([import('onnxruntime-node'), import('sharp')]);
    // Level 3 hides the warnings about how the SFace file was exported.
    const open = (file) => ort.InferenceSession.create(path.join(folder, file), { logSeverityLevel: 3 });
    const [detector, recognizer] = await Promise.all([open(MODEL_FILES.detector.file), open(MODEL_FILES.recognizer.file)]);
    return { ort, sharp, detector, recognizer };
  })().catch((error) => {
    loading = undefined;
    throw error;
  }));

  // One picture at a time, so that several requests cannot use up the memory of a small server.
  let queue = Promise.resolve();
  const oneAtATime = (work) => {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  };

  const read = async (sharp, buffer) => {
    try {
      const { data, info } = await sharp(buffer, { limitInputPixels: 50_000_000 })
        .rotate()
        .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .toColourspace('srgb')
        .raw()
        .toBuffer({ resolveWithObject: true });
      return { data, width: info.width, height: info.height };
    } catch {
      throw new ImageError('That picture cannot be read. Use a JPEG, PNG or WebP file.');
    }
  };

  const detectFaces = async ({ ort, sharp, detector }, image) => {
    const scale = Math.min(1, DETECT_SIDE / Math.max(image.width, image.height));
    const [w, h] = [Math.round(image.width * scale), Math.round(image.height * scale)];
    const [width, height] = [Math.ceil(w / 32) * 32, Math.ceil(h / 32) * 32];
    const pixels = scale === 1 ? image.data : await sharp(image.data, { raw: { width: image.width, height: image.height, channels: 3 } })
      .resize(w, h, { fit: 'fill' }).raw().toBuffer();
    // Planar BGR, padded to a multiple of 32.
    const input = new Float32Array(3 * width * height);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        for (let c = 0; c < 3; c++) input[c * width * height + y * width + x] = pixels[(y * w + x) * 3 + 2 - c];
      }
    }
    const outputs = await detector.run({ input: new ort.Tensor('float32', input, [1, 3, height, width]) });
    return decodeDetections(outputs, width, height).map((face) => ({
      ...face,
      x: face.x / scale,
      y: face.y / scale,
      width: face.width / scale,
      height: face.height / scale,
      landmarks: face.landmarks.map(([x, y]) => [x / scale, y / scale]),
    }));
  };

  const describe = async ({ ort, recognizer }, image, landmarks) => {
    const tensor = new ort.Tensor('float32', alignedFace(image, landmarks), [1, 3, SIZE, SIZE]);
    const outputs = await recognizer.run({ [recognizer.inputNames[0]]: tensor });
    const vector = outputs[recognizer.outputNames[0]].data;
    const length = Math.hypot(...vector);
    return Array.from(vector, (v) => Math.round((v / length) * 1e5) / 1e5);
  };

  return {
    async available() {
      try {
        await Promise.all(Object.values(MODEL_FILES).map((m) => access(path.join(folder, m.file))));
        return true;
      } catch {
        return false;
      }
    },
    detect(buffer) {
      return oneAtATime(async () => {
        const models = await load();
        const image = await read(models.sharp, buffer);
        const faces = [];
        // Left to right, the order people name those in a photo.
        for (const face of (await detectFaces(models, image)).sort((a, b) => a.x - b.x)) {
          const clamp = (value, max) => Math.min(Math.max(value / max, 0), 1);
          const x = clamp(face.x, image.width);
          const y = clamp(face.y, image.height);
          faces.push({
            box: {
              x,
              y,
              width: clamp(face.x + face.width, image.width) - x,
              height: clamp(face.y + face.height, image.height) - y,
            },
            score: face.score,
            size: Math.round(Math.min(face.width, face.height)),
            descriptor: await describe(models, image, face.landmarks),
          });
        }
        return faces;
      });
    },
  };
}
