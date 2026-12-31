// Atualização: confere a versão no servidor, baixa o instalador, valida e instala em silêncio.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, createPublicKey, verify } = require("node:crypto");
const { Failure } = require("./api.js");

// Só quem tem a chave privada, guardada fora do servidor, consegue publicar uma atualização que o app aceite.
const PUBLIC_KEY = "MCowBQYDK2VwAyEA93jJ1ZmHFE7uj/CNzhtRdgp9fVZY7cMNWMyvyrCNgv8=";
const signedText = ({ version, build, size, sha256 }) => Buffer.from(`gravador-windows\n${version}\n${build}\n${size}\n${sha256.toLowerCase()}`);

function signed(release, key) {
	if (typeof release.signature !== "string") return false;
	return verify(null, signedText(release), createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" }),
		Buffer.from(release.signature, "base64"));
}

const LIMIT = 400 * 1024 * 1024;

/** O número da compilação é o último da versão: 1.0.7 -> 7. */
const buildOf = (version) => Number(version.split(".").pop());

function validate(release) {
	const { version, build, size, sha256 } = release ?? {};
	const ok = typeof version === "string" && /^\d+(\.\d+){1,3}$/.test(version)
		&& Number.isInteger(build) && build > 0
		&& Number.isInteger(size) && size > 0 && size <= LIMIT
		&& typeof sha256 === "string" && /^[0-9a-f]{64}$/i.test(sha256);
	return ok ? { version, build, size, sha256: sha256.toLowerCase() } : null;
}

class Updater {
	constructor({ api, folder, version, key = PUBLIC_KEY }) {
		Object.assign(this, { api, folder, key, build: buildOf(version) });
	}

	/** `null` quando não há novidade ou não deu para consultar. Nunca incomoda ninguém. */
	async check() {
		try {
			const info = await this.api.json("GET", "api/release/windows.json");
			const release = validate(info);
			return release && signed(info, this.key) && release.build > this.build ? release : null;
		} catch {
			return null;
		}
	}

	/** Baixa e confere. Devolve o caminho do instalador pronto para executar. */
	async download(release, progress = () => {}) {
		await fs.promises.rm(this.folder, { recursive: true, force: true });
		await fs.promises.mkdir(this.folder, { recursive: true });
		const file = path.join(this.folder, "Gravador-Setup.exe");
		const response = await this.api.request("GET", "api/release/Gravador-Setup.exe", { timeout: 30 * 60_000 });
		const hash = createHash("sha256");
		const handle = await fs.promises.open(`${file}.parcial`, "w");
		let size = 0;
		try {
			for await (const chunk of response.body) {
				size += chunk.length;
				if (size > release.size) break;
				hash.update(chunk);
				await handle.writeFile(chunk);
				progress(Math.floor((size * 100) / release.size));
			}
		} catch {
			throw new Failure("A conexão caiu durante a atualização. Tente de novo.");
		} finally {
			await handle.close();
		}
		if (size !== release.size || hash.digest("hex") !== release.sha256) {
			await fs.promises.rm(`${file}.parcial`, { force: true });
			throw new Failure("A atualização chegou incompleta e foi descartada. Tente de novo.");
		}
		await fs.promises.rename(`${file}.parcial`, file);
		return file;
	}

	/** Opções entendidas pelo instalador: silencioso, atualização e abrir o app no fim. */
	static get arguments() { return ["/S", "--updated", "--force-run"]; }
}

module.exports = { Updater, validate, buildOf, signedText, PUBLIC_KEY };
