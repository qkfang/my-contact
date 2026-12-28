// Downloads the face models from OpenCV Zoo, pinned by commit and checked by hash.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MODEL_FILES, MODEL_FOLDER } from '../lib/faces/models.js';

const SOURCE = 'https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models';
const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');
const folder = process.argv[2] ?? MODEL_FOLDER;
await mkdir(folder, { recursive: true });

for (const { file, directory, hash } of Object.values(MODEL_FILES)) {
  const target = path.join(folder, file);
  const current = await readFile(target).catch(() => null);
  if (current && sha256(current) === hash) continue;
  console.log(`Downloading ${file}…`);
  const response = await fetch(`${SOURCE}/${directory}/${file}`);
  if (!response.ok) throw new Error(`Download failed: ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (sha256(buffer) !== hash) throw new Error(`${file} does not match its expected hash.`);
  await writeFile(`${target}.tmp`, buffer);
  await rename(`${target}.tmp`, target);
}
console.log('Face models are ready.');
