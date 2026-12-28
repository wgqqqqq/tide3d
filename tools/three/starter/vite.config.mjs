export default {
  resolve: { alias: [{ find: /^three$/, replacement: '@tide3d/three' }] },
  optimizeDeps: { exclude: ['three', '@tide3d/three'] },
  base: './',
};
