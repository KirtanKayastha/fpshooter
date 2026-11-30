'use strict';

const path = require('node:path');
const MeshWorld = require('../public/js/mesh-world');
const { arenaUrl } = require('../public/js/game-config');

module.exports = async function loadArenaWorld() {
  const { loadModelFile } = await import('./model-loader.mjs');
  const { scene } = await loadModelFile(path.join(__dirname, '../public', arenaUrl));
  return MeshWorld.fromScene(scene);
};
