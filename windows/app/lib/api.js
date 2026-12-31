// Cliente do Worker. O endereço é fixo; só os testes trocam.
const { version } = require("../../package.json");

class Failure extends Error {
	/** `offline`: sem rede. `retry`: vale tentar de novo sozinho. */
	constructor(message, { status = 0, offline = false, retry = false } = {}) {
		super(message);
		Object.assign(this, { status, offline, retry });
	}
}

class Api {
	constructor({ base, fetch, token }) {
		Object.assign(this, { base, fetch, token });
	}

	link(id) { return `${this.base}/v/${id}`; }

	async request(method, path, { json, raw, type, token = this.token(), timeout = 45_000 } = {}) {
		if (!token) throw new Failure("Conecte a sua conta para enviar.", { status: 401 });
		const headers = { Authorization: `Bearer ${token}`, "X-Gravador": `windows/${version}` };
		if (json) headers["Content-Type"] = "application/json";
		if (raw) headers["Content-Type"] = type;
		let response;
		try {
			response = await this.fetch(`${this.base}/${path}`, {
				method, headers, body: json ? JSON.stringify(json) : raw,
				redirect: "error", cache: "no-store", signal: AbortSignal.timeout(timeout),
			});
		} catch {
			throw new Failure("Sem conexão com a internet.", { offline: true });
		}
		if (response.ok) return response;
		const reply = await response.json().catch(() => ({}));
		const { status } = response;
		if (status === 401) throw new Failure("O app não está mais conectado. Conecte a sua conta de novo.", { status });
		throw new Failure(typeof reply.error === "string" ? reply.error : `O servidor respondeu ${status}.`,
			{ status, retry: status >= 500 || status === 429 || status === 408 });
	}

	async json(...args) {
		const response = await this.request(...args);
		return response.json().catch(() => { throw new Failure("O servidor deu uma resposta inesperada.", { retry: true }); });
	}

	me(token) { return this.json("GET", "api/me", { token }); }
	start(title) { return this.json("POST", "api/instant", { json: { title } }); }
	complete(id, body) { return this.json("POST", `api/videos/${id}/complete`, { json: body }); }
	progress(id, percent) { return this.json("POST", `api/videos/${id}/progress`, { json: { percent } }); }
	replace(id, size) { return this.json("POST", `api/videos/${id}/replace`, { json: { size } }); }
	remove(id) { return this.json("DELETE", `api/videos/${id}`); }
	thumbnail(id, raw) { return this.json("PUT", `api/videos/${id}/thumbnail`, { raw, type: "image/jpeg" }); }
	transcript(id, offset, raw, final) {
		return this.json("POST", `api/videos/${id}/transcript?offset=${offset}${final ? "&final=1" : ""}`,
			{ raw, type: "audio/wav", timeout: 120_000 });
	}
	// Só para WebM: o link instantâneo do servidor é sempre MP4.
	createUpload(title, mimeType, size) { return this.json("POST", "api/uploads", { json: { title, mimeType, size } }); }
	saveVideo(body) { return this.json("POST", "api/videos", { json: body }); }
}

module.exports = { Api, Failure };
