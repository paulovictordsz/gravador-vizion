// Conexão da conta pelo navegador, com volta automática (RFC 8252): o app espera numa porta deste
// computador e o site devolve um código. O código só vale junto com o segredo, que nunca sai do app.
const http = require("node:http");
const { createHash, randomBytes } = require("node:crypto");

const WAIT = 10 * 60_000;
const secret = () => randomBytes(32).toString("base64url");

class Connector {
	/** `done(token, email)` quando conecta; `failed(mensagem)` quando o site recusa. */
	constructor({ base, fetch, open, done, failed }) {
		Object.assign(this, { base, fetch, open, done, failed, server: null });
	}

	async start() {
		this.stop();
		const proof = secret(), state = secret();
		const server = this.server = http.createServer((request, response) => this.answer(request, response, { proof, state, server }));
		server.on("error", () => {});
		await new Promise((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", resolve); // só este computador alcança
		});
		this.timer = setTimeout(() => this.stop(), WAIT);
		this.timer.unref?.();
		const query = new URLSearchParams({
			porta: server.address().port, estado: state, desafio: createHash("sha256").update(proof).digest("base64url"),
		});
		this.open(`${this.base}/conectar?${query}`);
	}

	async answer(request, response, { proof, state, server }) {
		const back = (result) => {
			response.writeHead(302, { Location: `${this.base}/?app=${result}`, "Cache-Control": "no-store", Connection: "close" });
			response.end();
		};
		const url = new URL(request.url, "http://127.0.0.1");
		// Outra página não conhece o `estado`, então não consegue conectar uma conta aqui.
		if (request.method !== "GET" || url.pathname !== "/conectar" || request.headers.host !== `127.0.0.1:${server.address()?.port}`
			|| url.searchParams.get("estado") !== state || this.server !== server) {
			response.writeHead(404, { Connection: "close" });
			return response.end();
		}
		this.server = null; // vale uma vez só
		try {
			const reply = await this.fetch(`${this.base}/api/connect`, {
				method: "POST", headers: { "Content-Type": "application/json" }, redirect: "error",
				body: JSON.stringify({ codigo: url.searchParams.get("codigo"), segredo: proof }), signal: AbortSignal.timeout(30_000),
			});
			const { token, email, error } = await reply.json();
			if (!reply.ok || !token) throw new Error(error);
			back("conectado");
			Promise.resolve(this.done(token, email)).catch(console.error);
		} catch (error) {
			back("falhou");
			this.failed(/^[A-ZÀ-Ú].*\.$/.test(error.message) ? error.message : "Não consegui conectar. Confira a internet e tente de novo.");
		} finally {
			clearTimeout(this.timer);
			server.close();
		}
	}

	stop() {
		clearTimeout(this.timer);
		this.server?.close();
		this.server = null;
	}
}

module.exports = { Connector };
