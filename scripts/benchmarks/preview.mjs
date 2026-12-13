// Benchmark-only static preview. Avoid spending the worker's model-load
// timeout dynamically compressing several hundred MB of local ONNX data.
import { preview } from 'vite';

const [port, dist] = process.argv.slice(2);
const server = await preview({
  build: { outDir: dist },
  preview: { host: '127.0.0.1', port: Number(port), strictPort: true, open: false },
  plugins: [{
    name: 'identity-for-local-onnx',
    configurePreviewServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (/\.onnx(?:\?|$)/.test(req.url ?? '')) req.headers['accept-encoding'] = 'identity';
        next();
      });
    },
  }],
});
server.printUrls();
