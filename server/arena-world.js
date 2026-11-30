'use strict';

const path = require('node:path');
const Arena = require('../public/js/arena');
const Maps = require('../public/js/maps');
const MeshWorld = require('../public/js/mesh-world');
const worlds = new Map();

module.exports = function loadArenaWorld(map = Maps.list[0]) {
  if (!map) return Promise.reject(new Error('Default arena is not registered'));
  if (!worlds.has(map.id)) {
    const ready = import('./model-loader.mjs').then(async ({ loadModelFile }) => {
      const { scene } = await loadModelFile(path.join(__dirname, '../public', map.collider));
      const world = MeshWorld.fromScene(scene);
      world.spawnPoints = map.spawns;
      Arena.spawnPoints(world); // A map without a supported spawn is not playable.
      return world;
    }).catch(err => {
      worlds.delete(map.id); // A new room can retry after a missing asset is restored.
      throw err;
    });
    worlds.set(map.id, ready);
  }
  return worlds.get(map.id);
};
