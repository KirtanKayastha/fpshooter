(function () {
  'use strict';
  // Coordinates are [x, feetY, z] in metres. An empty spawn list samples the collider's walkable floors.
  const list = [
    {
      id: 'arena', name: 'ResoForge Arena', description: 'Close quarters across ramps, catwalks and a split-level yard.',
      thumbnail: '/maps/arena.svg', model: '/models/arena.glb', mobileModel: '/models/arena.glb', collider: '/models/arena.glb',
      spawns: [], waypoints: [], links: [], maxPlayers: 16, maxBots: 6,
      lighting: { sky: 0xb6cbd3, fog: [60, 125], ambient: [0xe0efff, 0xb09b86, 1.5], sun: [0xffe5c8, 2.2],
        sunPosition: [-30, 48, 24], floodlights: [], shadows: false }
    },
    {
      id: 'stadium', name: 'Modern Stadium', description: 'An open football pitch ringed by tiered stands and roof trusses.',
      thumbnail: '/maps/stadium.svg', model: '/models/stadium.glb', mobileModel: '/models/stadium-mobile.glb',
      collider: '/models/stadium-collision.glb', credit: 'Modern Stadium by Razny',
      source: 'https://sketchfab.com/3d-models/modern-stadium-21767e058e9e4df8a1c57352611756aa',
      spawns: [[-24,0,-38],[24,0,38],[24,0,-38],[-24,0,38],[-31,0,-10],[31,0,10],[-15,0,20],[15,0,-20],
        [-16,0,-49],[16,0,49],[31,0,-22],[-31,0,22],[39,0,55.5]],
      waypoints: [
        [-27,0,-42],[0,0,-42],[27,0,-42],[-27,0,0],[0,0,0],[27,0,0],[-27,0,42],[0,0,42],[27,0,42],
        // 9-16: the touchline, passages around both dugouts and the narrow lane behind their shelters.
        [36,0,-19],[36,0,0],[36,0,19],[41.98,0,-19],[41.98,0,0],[41.98,0,19],[41.98,0,-12.5],[41.98,0,12.5],
        [39,0,55.5],[69,.684,55.5] // 17-18: the east field tunnel beneath the stands.
      ],
      links: [[0,1],[1,2],[3,4],[4,5],[6,7],[7,8],[0,3],[3,6],[1,4],[4,7],[2,5],[5,8],
        [2,9],[5,10],[8,11],[9,10],[10,11],[9,12],[10,13],[11,14],[12,15],[15,13],[13,16],[16,14],[8,17],[14,17],[17,18]],
      maxPlayers: 24, maxBots: 8,
      lighting: { sky: 0xaebfcb, fog: [110, 300], ambient: [0xe3efff, 0x92987b, 1.55], sun: [0xffe5c7, 1.8],
        sunPosition: [-45, 80, 32], floodlights: [[-41,29,-52],[41,29,52],[41,29,-52],[-41,29,52]],
        floodIntensity: 2500, shadows: true, shadowExtent: 88 }
    }
  ];
  const maps = { list, get: id => list.find(map => map.id === id) };
  if (typeof module !== 'undefined' && module.exports) module.exports = maps;
  else globalThis.GameMaps = maps;
})();
