// KV, D1 e Google de mentira, para testar sem conta nenhuma.
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/store.js";
export const EMAIL = "dono@example.com";
export const VIDEO = new Uint8Array(1000).map((_, i) => i % 256);

// O Store de produção rodando em cima do SQLite do Node.
function fakeStore() {
	const db = new DatabaseSync(":memory:");
	const store = new Store({
		storage: {
			sql: {
				exec: (sql, ...args) => {
					const rows = db.prepare(sql).all(...args);
					return { toArray: () => rows };
				},
			},
			transactionSync: (run) => run(),
		},
	});
	return { idFromName: (name) => name, get: () => ({ fetch: (url, init) => store.fetch(new Request(url, init)) }) };
}

export function fakeEnv() {
	const store = new Map();
	return {
		OWNER_EMAIL: EMAIL,
		GOOGLE_CLIENT_ID: "id-teste",
		GOOGLE_CLIENT_SECRET: "segredo-teste",
		SESSION_SECRET: "sessao-teste",
		STORE: fakeStore(),
		AI: {
			run: async (model) => model.includes("whisper")
				? { segments: [{ start: 1, end: 2, text: " vamos ver a proposta comercial " }] }
				: { response: '"Proposta comercial."' },
		},
		KV: {
			get: async (key, type) => {
				const item = store.get(key);
				return item ? (type === "json" ? JSON.parse(item.value) : item.value) : null;
			},
			put: async (key, value, options) => void store.set(key, { value, metadata: options?.metadata }),
			delete: async (key) => void store.delete(key),
			list: async ({ prefix }) => ({
				list_complete: true,
				keys: [...store].filter(([k]) => k.startsWith(prefix)).map(([name, v]) => ({ name, metadata: v.metadata })),
			}),
		},
	};
}

// `calls` anota com qual credencial cada serviço foi chamado.
export const calls = [];

export function fakeGoogle(account = { email: EMAIL }) {
	return async (input, init = {}) => {
		const url = String(input);
		if (url.includes("oauth2.googleapis.com")) {
			const payload = Buffer.from(JSON.stringify({ email: account.email, email_verified: true })).toString("base64url");
			return Response.json({
				access_token: `acesso-${new URLSearchParams(init.body).get("refresh_token") ?? "login"}`,
				refresh_token: `r-${account.email}`, expires_in: 3600,
				scope: "openid email https://www.googleapis.com/auth/drive.file",
				id_token: `x.${payload}.x`,
			});
		}
		if (url.includes("api.groq.com")) {
			const key = new Headers(init.headers).get("Authorization");
			calls.push(`groq ${key}`);
			if (key.includes("recusada")) return new Response("{}", { status: 401 });
			if (url.includes("transcriptions")) return Response.json({ segments: [{ start: 0, end: 2, text: " reunião de planejamento do site " }] });
			if (url.includes("chat")) return Response.json({ choices: [{ message: { content: "Planejamento do site" } }] });
			return Response.json({ data: [] });
		}
		if (url.includes("googleapis.com/")) calls.push(`drive ${new Headers(init.headers).get("Authorization")}`);
		if (url.includes("uploadType=resumable"))
			return new Response(null, { headers: { Location: "https://upload.example/sessao" } });
		if (url.includes("alt=media")) {
			const range = new Headers(init.headers).get("Range")?.match(/bytes=(\d+)-(\d*)/);
			if (!range) return new Response(VIDEO, { headers: { "Content-Length": "1000" } });
			const start = Number(range[1]);
			const end = range[2] ? Number(range[2]) : 999;
			return new Response(VIDEO.slice(start, end + 1), {
				status: 206,
				headers: { "Content-Range": `bytes ${start}-${end}/1000`, "Content-Length": String(end - start + 1) },
			});
		}
		if (init.method === "POST") return Response.json({ id: "pasta1" });
		return Response.json({ mimeType: "video/mp4", size: "1000", trashed: false });
	};
}
