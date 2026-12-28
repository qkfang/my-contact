import path from 'node:path';

export const MODEL_FOLDER = path.join(import.meta.dirname, '..', '..', 'models');

// YuNet finds faces (MIT licence). SFace describes a face as 128 numbers (Apache 2.0).
export const MODEL_FILES = {
  detector: {
    file: 'face_detection_yunet_2026may.onnx',
    directory: 'face_detection_yunet',
    hash: 'ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0',
  },
  recognizer: {
    file: 'face_recognition_sface_2021dec.onnx',
    directory: 'face_recognition_sface',
    hash: '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
  },
};
