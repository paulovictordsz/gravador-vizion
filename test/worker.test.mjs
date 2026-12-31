import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import worker, { CSP } from "../src/worker.js";
import { calls, fakeEnv, fakeGoogle } from "./fake.mjs";

const ORIGIN = "https://gravador.example";

async function signIn(env, email, drive = !email) {
	globalThis.fetch = fakeGoogle(email ? { email } : undefined);
	const start = await call(env, drive ? "/auth/login?drive=1" : "/auth/login");
	const state = new URL(start.headers.get("Location")).searchParams.get("state");
	return call(env, `/auth/callback?code=c&state=${state}`, { headers: { Cookie: `__Host-state=${state}` } });
}

const call = (env, path, init) => worker.fetch(new Request(ORIGIN + path, init), env);

test("sem login a API responde 401", async () => {
	assert.equal((await call(fakeEnv(), "/api/videos")).status, 401);
});

test("outra conta Google fica pendente e não toca no Drive", async () => {
	const env = fakeEnv();
	const response = await signIn(env, "intruso@example.com");
	const Cookie = response.headers.getSetCookie()[0].split(";")[0];
	assert.equal((await call(env, "/api/videos", { headers: { Cookie } })).status, 403);
	assert.equal(await env.KV.get("google:refresh"), null);
});

test("cookie forjado é recusado", async () => {
	const response = await call(fakeEnv(), "/api/videos", { headers: { Cookie: "session=9999999999.x" } });
	assert.equal(response.status, 401);
});

test("enviar, listar, assistir com Range e excluir", async () => {
	const env = fakeEnv();
	const login = await signIn(env);
	assert.equal(login.status, 302);
	const Cookie = login.headers.getSetCookie()[0].split(";")[0];
	const post = (path, body, origin = ORIGIN) =>
		call(env, path, { method: "POST", body: JSON.stringify(body), headers: { Cookie, Origin: origin } });

	const file = { title: "Demo", mimeType: "video/mp4;codecs=avc1", size: 1000 };
	assert.equal((await post("/api/uploads", file, "https://mal.example")).status, 403);
	assert.equal((await (await post("/api/uploads", file)).json()).uploadUrl, "https://upload.example/sessao");

	const saved = await post("/api/videos", { fileId: "arq1", title: "Demo" });
	assert.equal(saved.status, 201);
	const { id } = await saved.json();

	const list = await (await call(env, "/api/videos", { headers: { Cookie } })).json();
	assert.equal(list.videos[0].title, "Demo");

	// Público: sem cookie, e sem expor o id do arquivo no Drive.
	const info = await (await call(env, `/api/public/${id}`)).json();
	assert.equal(info.fileId, undefined);
	const part = await call(env, `/stream/${id}`, { headers: { Range: "bytes=10-19" } });
	assert.equal(part.status, 206);
	assert.equal(part.headers.get("Content-Range"), "bytes 10-19/1000");
	assert.equal((await part.arrayBuffer()).byteLength, 10);

	const removed = await call(env, `/api/videos/${id}`, { method: "DELETE", headers: { Cookie, Origin: ORIGIN } });
	assert.equal(removed.status, 200);
	assert.equal((await call(env, `/stream/${id}`)).status, 404);
});

test("app conectado: link antes do envio, conclusão e revogação", async () => {
	const env = fakeEnv();
	const Cookie = (await signIn(env)).headers.getSetCookie()[0].split(";")[0];
	const web = { Cookie, Origin: ORIGIN };
	const { token } = await (await call(env, "/api/devices", { method: "POST", headers: web })).json();
	const app = { Authorization: `Bearer ${token}` };
	const post = (path, body) => call(env, path, { method: "POST", headers: app, body: JSON.stringify(body) });

	assert.equal((await post("/api/devices", {})).status, 404);
	const { id, uploadUrl } = await (await post("/api/instant", { title: "Ao vivo" })).json();
	assert.ok(uploadUrl);
	assert.equal((await (await call(env, `/api/public/${id}`)).json()).status, "uploading");
	assert.equal((await call(env, `/stream/${id}`)).status, 409);
	assert.equal((await post(`/api/videos/${id}/complete`, { fileId: "arq1" })).status, 200);
	assert.equal((await call(env, `/stream/${id}`)).status, 200);
	assert.ok((await (await post(`/api/videos/${id}/replace`, { size: 10 })).json()).uploadUrl);

	await call(env, "/api/devices", { method: "DELETE", headers: web });
	assert.equal((await call(env, "/api/videos", { headers: app })).status, 401);
});

test("pastas, renomear, miniatura e visualizações", async () => {
	const env = fakeEnv();
	const Cookie = (await signIn(env)).headers.getSetCookie()[0].split(";")[0];
	const send = (method, path, body, headers = { Cookie, Origin: ORIGIN }) =>
		call(env, path, { method, headers, body: body instanceof Uint8Array ? body : JSON.stringify(body) });
	const visitor = { Origin: ORIGIN };
	const list = async () => (await call(env, "/api/videos", { headers: { Cookie } })).json();

	const { id } = await (await send("POST", "/api/videos", { fileId: "arq1", title: "A", duration: 12 })).json();
	const folder = (await (await send("POST", "/api/folders", { name: "Clientes" })).json()).id;
	assert.equal((await send("PATCH", `/api/videos/${id}`, { title: "B", folderId: folder })).status, 200);
	assert.equal((await send("PUT", `/api/videos/${id}/thumbnail`, new Uint8Array([1, 2]))).status, 400);
	assert.equal((await send("PUT", `/api/videos/${id}/thumbnail`, new Uint8Array([0xff, 0xd8, 0]))).status, 200);
	assert.equal((await call(env, `/thumb/${id}`)).headers.get("Content-Type"), "image/jpeg");

	await send("POST", `/api/public/${id}/view`, {}, visitor);
	await send("POST", `/api/public/${id}/view`, {}, visitor);
	await send("POST", `/api/public/${id}/view`, {}); // dono não conta
	assert.equal((await send("POST", `/api/public/${id}/view`, {}, {})).status, 403);

	let [video] = (await list()).videos;
	assert.deepEqual([video.title, video.folderId, video.views, video.duration], ["B", folder, 1, 12]);

	const info = await (await call(env, `/api/public/${id}`)).json();
	assert.equal(info.owner, false);
	assert.equal(info.folderId, undefined);

	await send("DELETE", `/api/folders/${folder}`, {});
	[video] = (await list()).videos;
	assert.equal(video.folderId, null);
});

test("transcrição em pedaços, só para o dono", async () => {
	const env = fakeEnv();
	const Cookie = (await signIn(env)).headers.getSetCookie()[0].split(";")[0];
	const headers = { Cookie, Origin: ORIGIN };
	const { id } = await (await call(env, "/api/videos", { method: "POST", headers, body: JSON.stringify({ fileId: "arq1", title: "A" }) })).json();
	const send = (offset, h = headers) => call(env, `/api/videos/${id}/transcript?offset=${offset}`, { method: "POST", headers: h, body: new Uint8Array(100) });

	assert.equal((await send(0, { Origin: ORIGIN })).status, 401);
	await send(0);
	await send(60);
	const info = await (await call(env, `/api/public/${id}`)).json();
	assert.deepEqual(info.transcript.map((s) => [s.start, s.text]), [[1, "vamos ver a proposta comercial"], [61, "vamos ver a proposta comercial"]]);
	await send(0); // gerar de novo substitui
	assert.equal((await (await call(env, `/api/public/${id}`)).json()).transcript.length, 1);
});

test("Drive organizado por ano e mês, e renomear acompanha", async () => {
	const env = fakeEnv();
	const Cookie = (await signIn(env)).headers.getSetCookie()[0].split(";")[0];
	const headers = { Cookie, Origin: ORIGIN };
	const sent = [];
	const fake = globalThis.fetch;
	globalThis.fetch = (url, init) => (init?.body && typeof init.body === "string" && sent.push(JSON.parse(init.body)), fake(url, init));

	await call(env, "/api/instant", { method: "POST", headers, body: JSON.stringify({ title: "Gravação 21/12/2026, 10:00" }) });
	assert.equal(sent[0].name, "Gravador");
	assert.match(sent[1].name, /^\d{4}$/);
	assert.match(sent[2].name, /^\d{2} - \p{L}+$/u);
	assert.match(sent[3].name, /^\d{4}-\d{2}-\d{2} \d{2}h\d{2} - Gravação\.mp4$/);

	const { id } = await (await call(env, "/api/videos", { method: "POST", headers, body: JSON.stringify({ fileId: "arq1", title: "A" }) })).json();
	sent.length = 0;
	await call(env, `/api/videos/${id}`, { method: "PATCH", headers, body: JSON.stringify({ title: "Proposta" }) });
	assert.match(sent.at(-1).name, / - Proposta\.mp4$/);
});

test("pacote do app só sai para quem está conectado", async () => {
	const env = fakeEnv();
	env.ASSETS = { fetch: async (request) => new Response(new URL(request.url).pathname) };
	assert.equal((await call(env, "/_release/Gravador.zip")).status, 404);
	assert.equal((await call(env, "/api/release/Gravador.zip")).status, 401);
	const Cookie = (await signIn(env)).headers.getSetCookie()[0].split(";")[0];
	const response = await call(env, "/api/release/version.json", { headers: { Cookie } });
	assert.equal(await response.text(), "/_release/version.json");
});

test("progresso do envio e título pela fala", async () => {
	const env = fakeEnv();
	const Cookie = (await signIn(env)).headers.getSetCookie()[0].split(";")[0];
	const headers = { Cookie, Origin: ORIGIN };
	const post = (path, body) => call(env, path, { method: "POST", headers, body: body instanceof Uint8Array ? body : JSON.stringify(body) });
	const info = async (id) => (await call(env, `/api/public/${id}`)).json();

	const { id } = await (await post("/api/instant", { title: "Gravação 21/12/2026, 10:00" })).json();
	await post(`/api/videos/${id}/progress`, { percent: 42.7 });
	assert.equal((await info(id)).progress, 42);
	await post(`/api/videos/${id}/complete`, { fileId: "arq1" });
	await post(`/api/videos/${id}/transcript?offset=0&final=1`, new Uint8Array(100));
	assert.equal((await info(id)).title, "Proposta comercial");

	// Título escolhido pela pessoa não é trocado sozinho.
	await call(env, `/api/videos/${id}`, { method: "PATCH", headers, body: JSON.stringify({ title: "Meu nome" }) });
	await post(`/api/videos/${id}/transcript?offset=0&final=1`, new Uint8Array(100));
	assert.equal((await info(id)).title, "Meu nome");
});

test("outra conta só usa depois de autorizada e não vê os vídeos dos outros", async () => {
	const env = fakeEnv();
	const session = async (email) => (await signIn(env, email)).headers.getSetCookie()[0].split(";")[0];
	const owner = await session();
	const guest = await session("convidada@example.com");
	const as = (Cookie, path, method = "GET", body) =>
		call(env, path, { method, headers: { Cookie, Origin: ORIGIN }, body: body && JSON.stringify(body) });
	const mine = (await (await as(owner, "/api/instant", "POST", { title: "Privado" })).json()).id;

	assert.equal((await (await as(guest, "/api/me")).json()).status, "pending");
	for (const path of ["/api/videos", "/api/release/version.json"]) assert.equal((await as(guest, path)).status, 403);
	assert.equal((await as(guest, "/api/instant", "POST", { title: "x" })).status, 403);
	assert.equal((await as(guest, "/api/users")).status, 403);
	assert.equal((await (await as(owner, "/api/me")).json()).waiting, 1);

	const path = "/api/users/convidada%40example.com";
	assert.equal((await as(guest, path, "PATCH", { status: "approved" })).status, 403);
	assert.equal((await as(owner, path, "PATCH", { status: "approved" })).status, 200);
	assert.equal((await as(guest, "/api/instant", "POST", { title: "sem Drive" })).status, 409);
	await signIn(env, "convidada@example.com", true);
	assert.deepEqual((await (await as(guest, "/api/videos")).json()).videos, []);
	assert.equal((await as(guest, `/api/videos/${mine}`, "DELETE")).status, 404);
	assert.equal((await (await as(guest, `/api/public/${mine}`)).json()).owner, false);
	const theirs = (await (await as(guest, "/api/instant", "POST", { title: "Da convidada" })).json()).id;
	assert.equal((await as(guest, `/api/videos/${theirs}`, "PATCH", { title: "Novo" })).status, 200);
	assert.equal((await (await as(owner, "/api/videos")).json()).videos.length, 1);

	const { token } = await (await as(guest, "/api/devices", "POST")).json();
	const app = () => call(env, "/api/videos", { headers: { Authorization: `Bearer ${token}` } });
	assert.equal((await app()).status, 200);
	await as(owner, path, "PATCH", { status: "blocked" });
	assert.equal((await app()).status, 403);
	assert.equal((await as(guest, "/api/videos")).status, 403);
});

test("raiz mostra a apresentação ou a biblioteca, e o login volta para onde a pessoa estava", async () => {
	const env = fakeEnv();
	env.ASSETS = { fetch: async (request) => new Response(new URL(request.url).pathname) };
	const at = async (path, Cookie = "") => call(env, path, { headers: { Cookie } });
	assert.equal(await (await at("/")).text(), "/landing");
	assert.equal(await (await at("/login")).text(), "/login");
	const Cookie = (await signIn(env)).headers.getSetCookie()[0].split(";")[0];
	assert.equal(await (await at("/", Cookie)).text(), "/");
	assert.equal((await at("/login", Cookie)).headers.get("Location"), "/");
	assert.equal((await at("/login?erro=drive", Cookie)).headers.get("Location"), "/?erro=drive");
	assert.equal((await at("/login?erro=//mau.example", Cookie)).headers.get("Location"), "/");

	const start = await at("/auth/login?next=download");
	const state = new URL(start.headers.get("Location")).searchParams.get("state");
	assert.equal((await at(`/auth/callback?code=c&state=${state}`, `__Host-state=${state}`)).headers.get("Location"), "/download");
	assert.equal((await at(`/auth/callback?error=access_denied&state=${state}`, `__Host-state=${state}`)).headers.get("Location"), "/login?erro=cancelado");
	assert.equal((await at("/auth/callback?code=c&state=outro")).headers.get("Location"), "/login?erro=expirado");
});

test("cada pessoa usa o próprio Drive e a própria chave, nunca os do dono", async () => {
	const env = fakeEnv();
	const session = async (...args) => (await signIn(env, ...args)).headers.getSetCookie()[0].split(";")[0];
	const owner = await session();
	const as = (Cookie, path, method = "GET", body) => call(env, path, {
		method, headers: { Cookie, Origin: ORIGIN }, body: body instanceof Uint8Array ? body : body && JSON.stringify(body),
	});
	await as(owner, "/api/signup", "PUT", { open: true });
	const email = "ana@example.com";
	const ana = await session(email);
	assert.equal((await as(ana, "/api/signup", "PUT", { open: false })).status, 403);
	assert.deepEqual(await (await as(ana, "/api/me")).json(), { email, admin: false, status: "approved", drive: false, aiKey: null });
	await session(email, true);

	env.AI = { run: () => assert.fail("usou a IA do dono") };
	calls.length = 0;
	const { id } = await (await as(ana, "/api/instant", "POST", { title: "Gravação 1" })).json();
	await as(ana, `/api/videos/${id}/complete`, "POST", { fileId: "arqAna" });
	await call(env, `/stream/${id}`);
	assert.ok(calls.length > 3 && calls.every((c) => c === `drive Bearer acesso-r-${email}`), calls.join());

	const transcribe = () => as(ana, `/api/videos/${id}/transcript?offset=0&final=1`, "POST", new Uint8Array(100));
	assert.equal((await transcribe()).status, 400); // sem chave não cai na cota do dono
	assert.equal((await as(ana, "/api/ai-key", "PUT", { key: "gsk_recusada_recusada_recusada" })).status, 400);
	const key = "gsk_chaveDaAna0123456789abcd";
	assert.deepEqual(await (await as(ana, "/api/ai-key", "PUT", { key })).json(), { aiKey: "abcd" });
	assert.equal((await transcribe()).status, 200);
	assert.ok(calls.includes(`groq Bearer ${key}`));
	assert.equal((await (await call(env, `/api/public/${id}`)).json()).title, "Planejamento do site");

	const saved = JSON.stringify(await (await env.STORE.get().fetch("https://store/", {
		method: "POST", body: JSON.stringify([["SELECT * FROM users", []]]),
	})).json());
	assert.ok(!saved.includes(key) && !saved.includes(`r-${email}`), "credencial sem criptografia");

	// Nem o dono do app mexe nos vídeos dela; bloquear tira os links do ar.
	assert.equal((await as(owner, `/api/videos/${id}`, "DELETE")).status, 404);
	await as(owner, `/api/users/${encodeURIComponent(email)}`, "PATCH", { status: "blocked" });
	assert.equal((await call(env, `/stream/${id}`)).status, 404);
	await as(owner, `/api/users/${encodeURIComponent(email)}`, "PATCH", { status: "approved" });
	assert.equal((await as(ana, "/api/me", "DELETE")).status, 200);
	assert.equal((await call(env, `/api/public/${id}`)).status, 404);
});

test("instalador do Windows sai inteiro a partir das partes, só para quem tem acesso", async () => {
	// No Cloudflare existe pronto; aqui basta repassar os bytes.
	globalThis.FixedLengthStream ??= class extends TransformStream { constructor() { super(); } };
	const env = fakeEnv();
	const files = {};
	env.ASSETS = {
		fetch: async (request) => {
			const body = files[new URL(request.url).pathname];
			return body === undefined ? new Response("", { status: 404 }) : new Response(body);
		},
	};
	assert.equal((await call(env, "/api/release/Gravador-Setup.exe")).status, 401);
	const Cookie = (await signIn(env)).headers.getSetCookie()[0].split(";")[0];
	const get = (path) => call(env, path, { headers: { Cookie } });
	assert.equal((await get("/api/release/Gravador-Setup.exe")).status, 404);
	files["/_release/windows/windows.json"] = JSON.stringify({ version: "0.1", size: 9, parts: 3 });
	["MZa", "bcd", "efg"].forEach((part, i) => (files[`/_release/windows/Gravador-Setup.exe.00${i}`] = part));
	const response = await get("/api/release/Gravador-Setup.exe");
	assert.equal(response.status, 200);
	assert.equal(await response.text(), "MZabcdefg");
	assert.equal((await get("/api/release/windows.json")).status, 200);
	// Faltando um pedaço, o download falha em vez de entregar um arquivo quebrado.
	delete files["/_release/windows/Gravador-Setup.exe.002"];
	await assert.rejects(get("/api/release/Gravador-Setup.exe").then((r) => r.text()));
});

test("pasta é renomeada sem mudar de endereço, só pelo dono dela", async () => {
	const env = fakeEnv();
	const session = async (...args) => (await signIn(env, ...args)).headers.getSetCookie()[0].split(";")[0];
	const owner = await session();
	const send = (Cookie, method, path, body) =>
		call(env, path, { method, headers: { Cookie, Origin: ORIGIN }, body: JSON.stringify(body) });
	const { id } = await (await send(owner, "POST", "/api/folders", { name: "Antes" })).json();
	assert.equal((await send(owner, "PATCH", `/api/folders/${id}`, { name: " Depois " })).status, 200);
	assert.equal((await send(owner, "PATCH", `/api/folders/${id}`, { name: " " })).status, 400);
	await session("bia@example.com");
	await send(owner, "PATCH", "/api/users/bia@example.com", { status: "approved" });
	const guest = await session("bia@example.com");
	assert.equal((await send(guest, "PATCH", `/api/folders/${id}`, { name: "Minha" })).status, 404);
	const { folders } = await (await call(env, "/api/videos", { headers: { Cookie: owner } })).json();
	assert.deepEqual(folders, [{ id, name: "Depois" }]);
});

test("páginas protegidas, limites por minuto e por dia, e corpo grande recusado", async () => {
	const file = (name) => readFileSync(new URL(`../public/${name}`, import.meta.url), "utf8");
	assert.ok(file("_headers").includes(`Content-Security-Policy: ${CSP}\n`), "_headers e worker.js diferentes");
	const inline = file("download.html").match(/<script>(.*?)<\/script>/s)[1];
	assert.ok(CSP.includes(createHash("sha256").update(inline).digest("base64")));

	const env = fakeEnv();
	const Cookie = (await signIn(env)).headers.getSetCookie()[0].split(";")[0];
	const send = (method, path, body, headers) => call(env, path, { method, headers: { Cookie, Origin: ORIGIN, ...headers }, body });
	const { id } = await (await send("POST", "/api/videos", JSON.stringify({ fileId: "arq1", title: "A\u202e\nB" }))).json();
	const video = await (await call(env, `/api/public/${id}`)).json();
	assert.equal(video.title, "A B");
	const stream = await call(env, `/stream/${id}`);
	assert.match(stream.headers.get("Content-Security-Policy"), /sandbox/);
	assert.equal(stream.headers.get("X-Frame-Options"), "DENY");
	assert.equal((await send("POST", "/api/folders", `{"name":"${"x".repeat(20_000)}"}`)).status, 413);
	assert.equal((await send("POST", "/api/folders", "isto não é json")).status, 400);

	// Página enviada como se fosse vídeo não entra na biblioteca.
	const real = globalThis.fetch;
	globalThis.fetch = async (url, init) => String(url).includes("fields=mimeType") ? Response.json({ mimeType: "text/html", size: "9" }) : real(url, init);
	assert.equal((await send("POST", "/api/videos", JSON.stringify({ fileId: "pagina" }))).status, 400);
	globalThis.fetch = real;

	for (let i = 0; i < 20; i++) assert.equal((await send("POST", "/api/devices")).status, 201);
	assert.equal((await send("POST", "/api/devices")).status, 429);

	const keys = [];
	env.LIMIT_VISITOR = { limit: async ({ key }) => ({ success: keys.push(key) < 3 }) };
	const from = (ip) => call(env, "/api/public/nada", { headers: { "CF-Connecting-IP": ip } });
	await from("2001:db8::1");
	await from("2001:db8:0:0:5::9");
	assert.equal(keys[0], keys[1]);
	const blocked = await from("192.0.2.1");
	assert.equal(blocked.status, 429);
	assert.equal(blocked.headers.get("Retry-After"), "60");
});
