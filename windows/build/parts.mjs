// Divide o instalador em partes (o Cloudflare aceita até 25 MiB por arquivo) e escreve o windows.json.
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("..", import.meta.url));
const out = `${root}../public/_release/windows`, name = "Gravador-Setup.exe", PART = 20 * 1024 * 1024;
const { version } = JSON.parse(readFileSync(`${root}package.json`, "utf8"));
const data = readFileSync(`${root}dist/${name}`);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
mkdirSync(out, { recursive: true });
for (const file of readdirSync(out)) if (file.startsWith(name) || file === "windows.json") rmSync(`${out}/${file}`);
const parts = Math.ceil(data.length / PART);
const file = (i) => `${out}/${name}.${String(i).padStart(3, "0")}`;
for (let i = 0; i < parts; i++) writeFileSync(file(i), data.subarray(i * PART, (i + 1) * PART));
const info = { version, build: Number(version.split(".").pop()), size: data.length, sha256: sha256(data), parts };
// A chave privada fica só neste computador. Sem ela, os apps instalados recusam a atualização.
const { signedText, PUBLIC_KEY } = createRequire(import.meta.url)("../app/lib/updater.js");
const key = createPrivateKey(readFileSync(`${homedir()}/Library/Application Support/Gravador-chaves/atualizacao-windows.pem`));
if (createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64") !== PUBLIC_KEY) throw new Error("A chave não é a que o app espera.");
info.signature = sign(null, signedText(info), key).toString("base64");
const joined = Buffer.concat(Array.from({ length: parts }, (_, i) => readFileSync(file(i))));
if (sha256(joined) !== info.sha256) throw new Error("As partes não formam o instalador original.");
writeFileSync(`${out}/windows.json.tmp`, `${JSON.stringify(info)}\n`);
renameSync(`${out}/windows.json.tmp`, `${out}/windows.json`);
console.log(info);
