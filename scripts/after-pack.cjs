// electron-builder afterPack hook: remove Electron's sample app, which is copied
// along with the custom electronDist but is never needed by Keo.
const fs = require('node:fs');
const path = require('node:path');

exports.default = async function afterPack(context) {
  const target = path.join(context.appOutDir, 'resources', 'default_app.asar');
  if (fs.existsSync(target)) fs.rmSync(target);
  // Files the packing has left out before: never an installer without them.
  const asar = path.join(context.appOutDir, 'resources', 'app.asar');
  const packed = new Set(require('@electron/asar').listPackage(asar).map((f) => f.replace(/\\/g, '/')));
  for (const f of ['/node_modules/three/build/three.module.js', '/node_modules/three/examples/jsm/controls/OrbitControls.js', '/node_modules/three/examples/jsm/loaders/GLTFLoader.js', '/node_modules/lucide-static/sprite.svg']) if (!packed.has(f)) throw new Error(`The packed app is missing ${f}.`);
  // Listening on this PC: the speech engine's files must be outside the archive (Windows loads them itself).
  const engine = path.join(context.appOutDir, 'resources', 'app.asar.unpacked', 'node_modules', 'sherpa-onnx-win-x64');
  for (const f of ['sherpa-onnx.node', 'onnxruntime.dll', 'sherpa-onnx-c-api.dll']) if (!fs.existsSync(path.join(engine, f))) throw new Error(`The packed app is missing the speech engine's ${f}.`);
};
