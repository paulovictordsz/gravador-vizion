// Copia as bibliotecas de vídeo para dentro do app: o pacote final não leva node_modules.
import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("..", import.meta.url));
const out = `${root}app/vendor`;
mkdirSync(out, { recursive: true });
const bunny = `${root}node_modules/mediabunny`, aac = `${root}node_modules/@mediabunny/aac-encoder`;
copyFileSync(`${bunny}/dist/bundles/mediabunny.min.mjs`, `${out}/mediabunny.mjs`);
copyFileSync(`${bunny}/dist/bundles/mediabunny.node.cjs`, `${out}/mediabunny.node.cjs`);
copyFileSync(`${bunny}/LICENSE`, `${out}/LICENSE-mediabunny`);
copyFileSync(`${aac}/dist/bundles/mediabunny-aac-encoder.worker.js`, `${out}/aac-worker.js`);
cpSync(`${aac}/licenses`, `${out}/licencas-aac`, { recursive: true });
const source = readFileSync(`${aac}/dist/bundles/mediabunny-aac-encoder.min.mjs`, "utf8");
const fixed = source.replace(/from\s*"mediabunny"/g, 'from"./mediabunny.mjs"');
if (fixed === source || fixed.includes('"mediabunny"')) throw new Error("O codificador AAC mudou de formato.");
writeFileSync(`${out}/aac.mjs`, fixed);
