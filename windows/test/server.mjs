// Servidor local: o worker.js de verdade, contra um Google Drive falso que segue o envio retomável.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import worker from "../../src/worker.js";
import { EMAIL, fakeEnv } from "../../test/fake.mjs";

const PUBLIC = fileURLToPath(new URL("../../public/", import.meta.url));
const UNIT = 256 * 1024;
const TYPES = { html: "text/html", js: "text/javascript", css: "text/css", png: "image/png", svg: "image/svg+xml", json: "application/json" };

export async function startServer({ release = null } = {}) {
	const files = new Map(), sessions = new Map(), log = [], speech = [];
	const faults = []; // cada PUT com corpo consome uma falha: drop, lost, partial, 503, 429, expire, quota
	const state = { files, sessions, log, faults, speech, offline: false, apiFaults: [], delay: 0 };
	let count = 0, base;

	// O que o Worker pede ao Google.
	globalThis.fetch = async (input, init = {}) => {
		const url = new URL(String(input)), method = init.method ?? "GET";
		if (url.host === "oauth2.googleapis.com") return Response.json({
			access_token: "acesso", refresh_token: "renova", expires_in: 3600, scope: "openid email https://www.googleapis.com/auth/drive.file",
			id_token: `x.${Buffer.from(JSON.stringify({ email: EMAIL, email_verified: true })).toString("base64url")}.x`,
		});
		if (url.host !== "www.googleapis.com") throw new Error(`pedido inesperado: ${url}`);
		if (url.searchParams.get("uploadType") === "resumable") {
			const id = `sessao${++count}`, target = method === "PATCH" ? url.pathname.split("/").pop() : null;
			const headers = new Headers(init.headers);
			sessions.set(id, { id, target, size: Number(headers.get("X-Upload-Content-Length")) || null, type: headers.get("X-Upload-Content-Type"),
				name: JSON.parse(init.body).name, parts: [], committed: 0, done: null, gone: false });
			return new Response(null, { headers: { Location: `${base}/google/${id}` } });
		}
		if (method === "POST") return Response.json({ id: `pasta${++count}` });
		const file = files.get(url.pathname.split("/").pop());
		if (method === "PATCH") { Object.assign(file, JSON.parse(init.body)); return Response.json({}); }
		if (url.searchParams.get("alt") === "media") {
			if (!file) return new Response(null, { status: 404 });
			const range = new Headers(init.headers).get("Range")?.match(/bytes=(\d+)-(\d*)/);
			const { data } = file;
			if (!range) return new Response(data, { headers: { "Content-Length": String(data.length) } });
			const from = Number(range[1]), to = Math.min(range[2] ? Number(range[2]) : data.length - 1, data.length - 1);
			return new Response(data.subarray(from, to + 1), { status: 206, headers: { "Content-Range": `bytes ${from}-${to}/${data.length}`, "Content-Length": String(to - from + 1) } });
		}
		if (url.pathname.includes("pasta")) return Response.json({ trashed: false });
		return file ? Response.json({ mimeType: file.type, size: String(file.data.length), trashed: false }) : new Response(null, { status: 404 });
	};

	const env = {
		...fakeEnv(),
		AI: { run: async (model, input) => {
			if (!model.includes("whisper")) return { response: "Proposta comercial" };
			speech.push(Buffer.from(input.audio, "base64"));
			return { segments: [{ start: 1, end: 2, text: " vamos ver a proposta comercial " }] };
		} },
		ASSETS: { fetch: async (request) => {
			let path = new URL(request.url).pathname;
			if (path === "/") path = "/index.html";
			if (!/\.\w+$/.test(path)) path += ".html";
			try {
				return new Response(await readFile(PUBLIC + path.slice(1)), { headers: { "Content-Type": TYPES[path.split(".").pop()] ?? "application/octet-stream" } });
			} catch { return new Response("", { status: 404 }); }
		} },
	};

	function google(request, response, id, body) {
		const session = sessions.get(id), range = request.headers["content-range"];
		const answer = (status, headers = {}, text = "") => { response.writeHead(status, headers); response.end(text); };
		log.push({ id, method: request.method, range, size: body.length });
		if (!session || session.gone) return answer(404);
		if (request.method === "DELETE") { session.gone = true; return answer(499); }
		const held = () => answer(308, session.committed ? { Range: `bytes=0-${session.committed - 1}` } : {});
		const match = range?.match(/^bytes (?:(\d+)-(\d+)|\*)\/(\d+|\*)$/);
		if (!match) return answer(400, {}, "Content-Range inválido");
		if (session.done) return answer(200, { "Content-Type": "application/json" }, JSON.stringify({ id: session.done }));
		const total = match[3] === "*" ? null : Number(match[3]);
		if (session.size && total !== null && total !== session.size) return answer(400, {}, "tamanho diferente do anunciado");
		const fault = match[1] !== undefined ? faults.shift() : null;
		if (fault === "expire") { session.gone = true; return answer(410); }
		if (fault === "quota") return answer(403, {}, '{"error":{"errors":[{"reason":"storageQuotaExceeded"}]}}');
		if (typeof fault === "number") return answer(fault);
		if (match[1] !== undefined) {
			const from = Number(match[1]), to = Number(match[2]);
			if (from !== session.committed || to - from + 1 !== body.length) return answer(400, {}, `fora de ordem: ${range}, guardado ${session.committed}`);
			if (body.length % UNIT && to + 1 !== total) return answer(400, {}, "bloco não é múltiplo de 256 KiB");
			const keep = fault === "drop" || fault === "partial" ? Math.floor(body.length / UNIT / 2) * UNIT : body.length;
			session.parts.push(body.subarray(0, keep));
			session.committed += keep;
		}
		if (total !== null && session.committed === total) {
			session.done = session.target ?? `arquivo${++count}`;
			files.set(session.done, { ...files.get(session.done), data: Buffer.concat(session.parts), type: session.type, ...(session.target ? {} : { name: session.name }) });
			if (fault === "lost" || fault === "drop") return request.socket.destroy();
			return answer(200, { "Content-Type": "application/json" }, JSON.stringify({ id: session.done }));
		}
		if (fault === "drop" || fault === "lost") return request.socket.destroy();
		held();
	}

	const server = http.createServer(async (request, response) => {
		if (state.offline) return request.socket.destroy();
		const parts = [];
		for await (const part of request) parts.push(part);
		const body = Buffer.concat(parts);
		if (state.delay) await new Promise((resolve) => setTimeout(resolve, state.delay));
		if (state.offline) return request.socket.destroy();
		const upload = request.url.match(/^\/google\/(\w+)$/);
		if (upload) return google(request, response, upload[1], body);
		const fault = request.url.startsWith("/api/") && state.apiFaults.find((f) => request.url.includes(f.path) && f.times-- > 0);
		if (fault?.status) { response.writeHead(fault.status, { "Content-Type": "application/json" }); return response.end(JSON.stringify({ error: fault.error ?? "falha" })); }
		if (fault) return request.socket.destroy();
		const init = { method: request.method, headers: request.headers, body: body.length ? body : undefined };
		const reply = await worker.fetch(new Request(base + request.url, init), env, {});
		// Enquanto o servidor não tiver a rota do Windows, ela é imitada aqui, com a mesma autenticação.
		const wanted = request.url.match(/^\/api\/release\/(windows\.json|Gravador-Setup\.exe)$/)?.[1];
		if (wanted && release && reply.status !== 401) {
			const data = wanted === "windows.json" ? JSON.stringify(release.info) : release.data;
			response.writeHead(200, { "Content-Type": "application/octet-stream" });
			return response.end(data);
		}
		const data = Buffer.from(await reply.arrayBuffer());
		const headers = Object.fromEntries([...reply.headers].filter(([name]) => name !== "content-length"));
		if (reply.headers.getSetCookie().length) headers["set-cookie"] = reply.headers.getSetCookie();
		response.writeHead(reply.status, headers);
		response.end(data);
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	base = `http://127.0.0.1:${server.address().port}`;

	// Login do dono e conexão do app, pelo caminho real do Worker.
	const call = (path, init) => worker.fetch(new Request(base + path, init), env, {});
	const begin = await call("/auth/login?drive=1");
	const login = new URL(begin.headers.get("Location")).searchParams.get("state");
	const done = await call(`/auth/callback?code=c&state=${login}`, { headers: { Cookie: `__Host-state=${login}` } });
	const Cookie = done.headers.getSetCookie()[0].split(";")[0];
	const connect = async () => (await (await call("/api/devices", { method: "POST", headers: { Cookie, Origin: base } })).json()).token;
	return {
		...state, state, base, Cookie, connect, token: await connect(),
		videos: async () => (await (await call("/api/videos", { headers: { Cookie } })).json()).videos,
		page: async (id) => (await call(`/api/public/${id}`)).json(),
		get: (path) => call(path, { headers: { Cookie } }),
		close: () => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); },
	};
}
