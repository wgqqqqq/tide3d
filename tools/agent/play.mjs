// Compatibility with the earlier direct Node entry. Play uses the game host.
process.argv.splice(2, 0, 'play');
await import('../three/native/game.mjs');
