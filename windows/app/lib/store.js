// Preferências (texto simples) e a credencial (criptografada pelo Windows).
const fs = require("node:fs");
const path = require("node:path");
const { TOKEN } = require("./protocol.js");

const DEFAULTS = {
	mode: "screen", camera: null, microphone: "", systemAudio: false,
	countdown: true, openBrowser: true, shortcut: "Alt+Shift+R", bubble: "small", welcomed: false,
};
// "" = microfone padrão do sistema; null = desligado.
const text = (value) => typeof value === "string" && value.length <= 300;
const VALID = {
	mode: (v) => v === "screen" || v === "window",
	camera: (v) => v === null || text(v),
	microphone: (v) => v === null || text(v),
	systemAudio: (v) => typeof v === "boolean",
	countdown: (v) => typeof v === "boolean",
	openBrowser: (v) => typeof v === "boolean",
	shortcut: (v) => text(v) && /^((Ctrl|Alt|Shift)\+){1,3}([A-Z0-9]|F([1-9]|1[0-2]))$/.test(v),
	bubble: (v) => v === "small" || v === "large",
	welcomed: (v) => typeof v === "boolean",
};

function writeSafely(file, data) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(`${file}.tmp`, data);
	fs.renameSync(`${file}.tmp`, file);
}

class Prefs {
	constructor(folder) {
		this.file = path.join(folder, "preferencias.json");
		this.values = { ...DEFAULTS };
		try {
			const saved = JSON.parse(fs.readFileSync(this.file, "utf8"));
			for (const key of Object.keys(DEFAULTS)) if (key in saved && VALID[key](saved[key])) this.values[key] = saved[key];
		} catch {}
	}

	set(key, value) {
		if (!Object.hasOwn(VALID, key) || !VALID[key](value)) return false;
		this.values[key] = value;
		try { writeSafely(this.file, JSON.stringify(this.values)); } catch {}
		return true;
	}
}

class Account {
	constructor(folder, safeStorage) {
		this.file = path.join(folder, "conta.bin");
		this.safe = safeStorage;
		this.token = null;
		this.email = null;
		try {
			const { token, email } = JSON.parse(safeStorage.decryptString(fs.readFileSync(this.file)));
			if (TOKEN.test(token)) Object.assign(this, { token, email: email ?? null });
		} catch {}
	}

	save(token, email) {
		Object.assign(this, { token, email: email ?? null });
		// Sem criptografia disponível, a conta vale só até fechar o app.
		try {
			if (this.safe.isEncryptionAvailable()) writeSafely(this.file, this.safe.encryptString(JSON.stringify({ token, email })));
		} catch (error) {
			console.error(error); // conectado do mesmo jeito; só não fica guardado
		}
	}

	clear() {
		this.token = this.email = null;
		fs.rmSync(this.file, { force: true });
	}
}

module.exports = { Prefs, Account, DEFAULTS };
