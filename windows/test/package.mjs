// Confere o instalador por dentro, sem executar nada. Uso: node test/package.mjs
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const { NtExecutable, NtExecutableResource, Resource } = await import("resedit");
const asar = require("@electron/asar");
const find = (dir, name) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name === name).map((e) => path.join(e.parentPath, e.name));
const sevenZip = [...find(`${root}.cache/builder`, "7zz"), ...find(`${root}.cache/builder`, "7za")].find((file) => { try { execFileSync(file, ["i"], { stdio: "ignore" }); return true; } catch { return false; } });
assert.ok(sevenZip, "7-Zip do electron-builder não encontrado");
const sha = (data) => createHash("sha256").update(data).digest("hex");
const temp = mkdtempSync(path.join(os.tmpdir(), "pacote-"));
try {
	const setup = readFileSync(`${root}dist/Gravador-Setup.exe`), info = JSON.parse(readFileSync(`${root}../public/_release/windows/windows.json`));
	const parts = readdirSync(`${root}../public/_release/windows`).filter((n) => n.startsWith("Gravador-Setup.exe.")).sort().map((n) => readFileSync(`${root}../public/_release/windows/${n}`));
	assert.equal(parts.length, info.parts);
	assert.ok(parts.every((p) => p.length <= 20 * 1024 * 1024));
	assert.equal(sha(Buffer.concat(parts)), info.sha256);
	assert.equal(sha(setup), info.sha256);
	assert.equal(setup.length, info.size);
	const exe = (data) => {
		const pe = data.readUInt32LE(0x3c), file = NtExecutable.from(data, { ignoreCert: true }), res = NtExecutableResource.from(file);
		const version = Resource.VersionInfo.fromEntries(res.entries)[0];
		const strings = version.getStringValues(version.getAllLanguagesForStringValues()[0]);
		const manifest = res.entries.filter((e) => e.type === 24).map((e) => Buffer.from(e.bin).toString()).join("");
		return { machine: data.readUInt16LE(pe + 4).toString(16), icons: Resource.IconGroupEntry.fromEntries(res.entries)[0].icons.map((i) => i.width || 256), product: strings.ProductName, version: strings.FileVersion, level: manifest.match(/level="(\w+)"/)?.[1] };
	};
	console.log("instalador", exe(setup));
	execFileSync(sevenZip, ["x", "-y", `-o${temp}/a`, `${root}dist/Gravador-Setup.exe`], { stdio: "ignore" });
	console.log("conteúdo do instalador", readdirSync(`${temp}/a`), readdirSync(`${temp}/a/$PLUGINSDIR`));
	execFileSync(sevenZip, ["x", "-y", `-o${temp}/app`, find(`${temp}/a`, "app-64.7z")[0]], { stdio: "ignore" });
	const app = exe(readFileSync(`${temp}/app/Gravador.exe`));
	console.log("Gravador.exe", app);
	assert.equal(app.machine, "8664");
	assert.equal(app.version, info.version);
	assert.equal(app.level, "asInvoker");
	const pack = `${temp}/app/resources/app.asar`, files = asar.listPackage(pack).map((f) => f.replaceAll("\\", "/"));
	const has = (file) => assert.ok(files.includes(file), `falta ${file}`);
	const read = (file) => asar.extractFile(pack, file.slice(1)).toString();
	assert.ok(!files.some((f) => /\.node$|\.dylib$|node_modules|harness|\/test/.test(f)), "sobras no pacote");
	assert.deepEqual(readdirSync(`${temp}/app`, { recursive: true }).filter((f) => /\.(node|dylib)$/.test(f)), []);
	for (const file of ["/app/main.js", "/app/preload.js", "/package.json"]) has(file);
	let links = 0;
	for (const file of files.filter((f) => /^\/app\/(?!vendor).*\.(js|html)$/.test(f))) { // todo arquivo citado precisa existir
		const source = read(file);
		assert.equal(source, readFileSync(path.join(root, file), "utf8"), `${file} desatualizado`);
		for (const [, target] of source.matchAll(/(?:require\(|from |src=|href=|addModule\()"(\.{0,2}[\w./-]+\.(?:js|mjs|cjs|css|json|svg))"/g)) {
			links++;
			has(target.startsWith("./vendor") ? `/app${target.slice(1)}` : path.posix.join(path.posix.dirname(file), target));
		}
	}
	const script = readFileSync(`${root}build/installer.nsh`, "utf8"), debug = readFileSync(`${root}dist/builder-debug.yml`, "utf8");
	assert.match(script, /Software\\Classes\\gravador\\shell\\open\\command/);
	assert.match(debug, /installer\.nsh/);
	console.log("ok:", files.length, "itens no asar,", links, "referências conferidas,", (readdirSync(`${temp}/app/locales`)).join(" "));
	const fuses = await (await import("@electron/fuses")).getCurrentFuseWire(`${temp}/app/Gravador.exe`);
	console.log("fuses (48 = desligado, 49 = ligado)", JSON.stringify(fuses));
} finally { rmSync(temp, { recursive: true, force: true }); }
