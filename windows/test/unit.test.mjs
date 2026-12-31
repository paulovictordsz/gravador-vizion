import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

console.error = () => {}; // o Worker anota cada falha provocada aqui
const realFetch = globalThis.fetch;
const { startServer } = await import("./server.mjs");
const require = createRequire(import.meta.url);
const { Api } = require("../app/lib/api.js");
const { Job } = require("../app/lib/job.js");
const { Sender, LIVE } = require("../app/lib/sender.js");
const { Updater, validate, buildOf, signedText } = require("../app/lib/updater.js");
const crypto = require("node:crypto");
const { tokenFrom } = require("../app/lib/protocol.js");
const { Prefs, Account } = require("../app/lib/store.js");
const movie = require("../app/lib/movie.js");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "gravador-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const sha = (data) => createHash("sha256").update(data).digest("hex");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Um MP4 fragmentado de verdade, com 12 s e ~6 MB.
const sample = path.join(root, "amostra.mp4");
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30", "-f", "lavfi", "-i", "sine=440", "-t", "12",
	"-c:v", "libx264", "-preset", "ultrafast", "-b:v", "4M", "-minrate", "4M", "-maxrate", "4M", "-bufsize", "4M", "-g", "60", "-bf", "0", "-c:a", "aac",
	"-movflags", "frag_keyframe+empty_moov+default_base_moof", sample]);
const VIDEO = fs.readFileSync(sample);
let folders = 0;

const servers = [];
afterEach(() => Promise.all(servers.splice(0).map((server) => server.close().catch(() => {}))));

async function setup(options) {
	const server = await startServer(options);
	servers.push(server);
	const folder = path.join(root, `caso${++folders}`);
	const api = new Api({ base: server.base, fetch: realFetch, token: () => server.token });
	const make = () => new Sender({ api, fetch: realFetch, movie, pause: 2 });
	return { server, folder, api, make, sender: make() };
}

/** Escreve o vídeo em pedaços, como na gravação ao vivo. */
async function record(job, { seconds = 12, from = 0, upto = VIDEO.length, step = 300_000 } = {}) {
	for (let at = from; at < upto; at += step) {
		await job.write(VIDEO.subarray(at, Math.min(upto, at + step)), at);
		await job.writeAudio(Buffer.alloc(32_000 * seconds * step / VIDEO.length & ~1, 1));
		await wait(1);
	}
	await job.addThumb(4000, Buffer.from([0xff, 0xd8, 1, 2]));
	await job.addThumb(400, Buffer.from([0xff, 0xd8, 9, 9]));
}

/** Confere o resultado como quem assiste: página pronta, arquivo tocável, duração, título, pasta vazia. */
async function check({ server, folder }, job) {
	assert.equal(job.view.status, "ready", job.view.message);
	const { id } = job.meta;
	const page = await server.page(id);
	assert.equal(page.status, "ready");
	assert.ok(Math.abs(page.duration - 12) < 0.2);
	assert.equal(page.transcript[0].text, "vamos ver a proposta comercial");
	assert.equal(page.title, "Proposta comercial");
	const stream = await server.get(`/stream/${id}`);
	const data = Buffer.from(await stream.arrayBuffer());
	assert.equal(stream.headers.get("content-type"), "video/mp4");
	const file = path.join(folder, "baixado.mp4");
	fs.writeFileSync(file, data);
	const info = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-count_frames", "-show_entries", "stream=codec_name,nb_read_frames:format=duration", "-of", "json", file]));
	assert.deepEqual(info.streams.map((s) => s.codec_name), ["h264", "aac"]);
	assert.equal(Number(info.streams[0].nb_read_frames), 360);
	assert.ok(Math.abs(Number(info.format.duration) - 12) < 0.2);
	assert.ok(data.indexOf("moov") < data.indexOf("mdat"), "índice no começo");
	assert.equal((await server.get(`/thumb/${id}`)).status, 200);
	assert.equal((await server.videos()).length, 1, "sem vídeos duplicados");
	assert.deepEqual(fs.readdirSync(folder).filter((name) => name !== "baixado.mp4"), [], "nada sobra no disco");
	assert.equal([...server.files.values()].filter((f) => !f.trashed).length, 1);
	await server.close();
}

async function begin(context) {
	const { api, folder, sender } = context;
	const job = Job.create(folder, "Gravação 22/12/2026 10:00");
	const { id, uploadUrl } = await api.start(job.meta.title);
	job.set({ id, uploadUrl });
	return { job, work: sender.run(job) };
}

test("envia enquanto grava, com blocos de 256 KiB, e troca pelo MP4 final", async () => {
	const context = await setup();
	const { job, work } = await begin(context);
	await record(job);
	await wait(60);
	const live = context.server.log.filter((l) => l.size);
	assert.ok(live.length >= 2, "blocos subiram antes do fim");
	assert.ok(live.every((l) => l.size === LIVE && l.range.endsWith("/*")));
	await job.finish(12);
	await work;
	await check(context, job);
});

for (const [name, faults] of Object.entries({
	"conexão cai no meio do bloco": ["drop", null, "drop"],
	"o Drive guarda só parte do bloco (308 parcial)": ["partial", "partial"],
	"o Drive recebe tudo e a resposta se perde": [null, null, "lost", "lost"],
	"erros 5xx e 429 seguidos": [503, 500, 429, 502],
	"sessão de envio vence no meio": [null, "expire"],
	"tudo junto": ["partial", 503, "drop", "expire", "lost", 500, "partial", "lost"],
})) test(`falha: ${name}`, async () => {
	const context = await setup();
	const { job, work } = await begin(context);
	context.server.faults.push(...faults);
	await record(job);
	await job.finish(12);
	await work;
	assert.equal(context.server.faults.length, 0, "todas as falhas aconteceram");
	await check(context, job);
});

test("sem internet do começo ao fim da gravação: envia quando ela volta", async () => {
	const context = await setup();
	context.server.state.offline = true;
	const job = Job.create(context.folder, "Gravação 22/12/2026 10:00");
	const work = context.sender.run(job);
	await record(job);
	await job.finish(12);
	await wait(60);
	assert.equal(job.view.status, "waiting");
	assert.equal(job.meta.id, null);
	context.server.state.offline = false;
	context.sender.kick();
	await work;
	await check(context, job);
});

test("app fechado no meio da gravação: recupera na próxima abertura", async () => {
	const context = await setup();
	const { job } = await begin(context);
	await record(job, { upto: VIDEO.length - 1_000_000 });
	await wait(40);
	const { id } = job.meta;
	job.cancelled = true; job.wake(); // o processo antigo deixa de existir
	await wait(20);
	// Queda no meio de uma escrita: o arquivo termina com um bloco pela metade.
	const [left] = Job.pending(context.folder);
	assert.equal(left.meta.done, false);
	const sender = context.make();
	await sender.recover([left]);
	assert.equal(left.view.status, "ready", left.view.message);
	assert.equal(left.meta.id, id, "mesmo link");
	const page = await context.server.page(id);
	assert.equal(page.status, "ready");
	assert.ok(page.duration > 8 && page.duration < 12, `duração ${page.duration}`);
	assert.deepEqual(fs.readdirSync(context.folder), []);
	const data = Buffer.from(await (await context.server.get(`/stream/${id}`)).arrayBuffer());
	const file = path.join(root, "recuperado.mp4");
	fs.writeFileSync(file, data);
	const real = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]));
	assert.ok(Math.abs(real - page.duration) < 0.1, `página ${page.duration}, arquivo ${real}`);
	assert.equal(execFileSync("ffmpeg", ["-v", "error", "-i", file, "-f", "null", "-"]).toString(), "");
	await context.server.close();
});

test("app fechado durante o envio: continua do ponto confirmado", async () => {
	const context = await setup();
	const { job } = await begin(context);
	await record(job);
	await wait(60);
	job.cancelled = true; job.wake();
	await wait(20);
	const [left] = Job.pending(context.folder);
	const sent = left.meta.offset, before = context.server.log.length;
	assert.ok(sent >= LIVE);
	await left.finish(12);
	await context.make().recover([left]);
	const first = context.server.log.slice(before).filter((l) => l.size)[0];
	assert.equal(first.range.split("-")[0], `bytes ${sent}`);
	await check(context, left);
});

test("descartar apaga daqui, do Drive e da biblioteca", async () => {
	const context = await setup();
	const { job, work } = await begin(context);
	await record(job, { upto: 3_000_000 });
	await wait(30);
	await context.sender.discard(job);
	await work;
	assert.equal((await context.server.videos()).length, 0);
	assert.ok([...context.server.sessions.values()].every((s) => s.gone));
	assert.deepEqual(fs.readdirSync(context.folder), []);
	await context.server.close();
});

test("descartar sem internet: termina de apagar na próxima abertura", async () => {
	const context = await setup();
	const { job } = await begin(context);
	await record(job, { upto: 900_000 });
	context.server.state.offline = true;
	await context.sender.discard(job);
	const left = Job.pending(context.folder);
	assert.equal(left.length, 1);
	context.server.state.offline = false;
	await context.make().recover(left);
	assert.equal((await context.server.videos()).length, 0);
	assert.deepEqual(fs.readdirSync(context.folder), []);
	await context.server.close();
});

test("Drive sem espaço: avisa, guarda o vídeo e envia ao tentar de novo", async () => {
	const context = await setup();
	const { job, work } = await begin(context);
	context.server.faults.push("quota", "quota", "quota");
	await record(job);
	await job.finish(12);
	await work;
	assert.equal(job.view.status, "failed");
	assert.match(job.view.message, /sem espaço/);
	assert.ok(fs.existsSync(job.video));
	context.server.faults.length = 0;
	await context.sender.retry(job);
	await check(context, job);
});

test("servidor falha ao concluir e ao trocar o arquivo", async () => {
	const context = await setup();
	const { job, work } = await begin(context);
	context.server.state.apiFaults.push({ path: "/complete", times: 2, status: 502 }, { path: "/replace", times: 1 }, { path: "/thumbnail", times: 1, status: 500 });
	await record(job);
	await job.finish(12);
	await work;
	await check(context, job);
});

test("transcrição recusada não derruba o vídeo", async () => {
	const context = await setup();
	const { job, work } = await begin(context);
	context.server.state.apiFaults.push({ path: "/transcript", times: 9, status: 400, error: "Informe a sua chave" });
	await record(job);
	await job.finish(12);
	await work;
	assert.equal(job.view.status, "ready");
	assert.deepEqual(fs.readdirSync(context.folder), []);
	await context.server.close();
});

test("vídeo excluído no site durante o envio: tentar de novo cria outro", async () => {
	const context = await setup();
	const { job, work } = await begin(context);
	await context.api.remove(job.meta.id);
	await record(job);
	await job.finish(12);
	await work;
	assert.equal(job.view.status, "failed");
	await context.sender.retry(job);
	assert.equal(job.view.status, "ready");
	assert.equal((await context.server.videos()).length, 1);
	await context.server.close();
});

test("WebM vai pela rota de arquivo pronto, com o tipo certo", async () => {
	const context = await setup();
	const job = Job.create(context.folder, "Gravação 22/12/2026 10:00", "video/webm");
	const work = context.sender.run(job);
	await job.write(randomBytes(3_000_000), 0);
	await job.write(Buffer.from("cabecalho"), 0); // o WebM volta ao começo para gravar a duração
	assert.equal(context.server.log.length, 0);
	await job.finish(12);
	await work;
	assert.equal(job.view.status, "ready", job.view.message);
	assert.equal((await context.server.get(`/stream/${job.meta.id}`)).headers.get("content-type"), "video/webm");
	const [file] = context.server.files.values();
	assert.equal(file.data.length, 3_000_000);
	assert.equal(file.data.subarray(0, 9).toString(), "cabecalho");
	await context.server.close();
});

test("transcrição em pedaços de 1 minuto, com a posição certa", async () => {
	const context = await setup();
	const { job, work } = await begin(context);
	await job.write(VIDEO, 0);
	await job.writeAudio(Buffer.alloc(32_000 * 130, 1));
	await job.finish(12);
	await work;
	assert.deepEqual(context.server.speech.map((wav) => (wav.length - 44) / 32_000), [60, 60, 10]);
	assert.equal(context.server.speech[0].toString("latin1", 0, 4), "RIFF");
	assert.deepEqual((await context.server.page(job.meta.id)).transcript.map((s) => s.start), [1, 61, 121]);
	await context.server.close();
});

test("conta desconectada: pede para conectar e mantém o arquivo", async () => {
	const context = await setup();
	const { job, work } = await begin(context);
	const good = context.server.token;
	context.api.token = () => "x".repeat(43);
	await record(job);
	await job.finish(12);
	await work;
	assert.equal(job.view.status, "failed");
	assert.match(job.view.message, /Conecte/);
	context.api.token = () => good;
	await context.sender.retry(job);
	await check(context, job);
});

test("endereço gravador:// nos argumentos do Windows", () => {
	const token = randomBytes(32).toString("base64url");
	const exe = "C:\\Users\\Ana\\AppData\\Local\\Programs\\gravador\\Gravador.exe";
	assert.equal(tokenFrom([exe, `gravador://connect?token=${token}`]), token);
	assert.equal(tokenFrom([exe, "--allow-file-access-from-files", "--original-process-start-time=1", `gravador://connect/?token=${token}`]), token);
	assert.equal(tokenFrom([exe, `GRAVADOR://CONNECT?token=${token}`]), token);
	for (const bad of [[exe], [exe, "--oculto"], [exe, "gravador://connect"], [exe, "gravador://connect?token=curto"], [exe, `gravador://outra?token=${token}`],
		[exe, `gravador://connect?token=${token}%0a`], [exe, `gravador://connect?token=${"a".repeat(600)}`], [exe, `https://connect?token=${token}`],
		[exe, `gravador://connect/x?token=${token}`], [exe, `gravador://connect?token=<script>${token}`]])
		assert.equal(tokenFrom(bad), null, bad.join(" "));
});

test("atualização: só versão mais nova, íntegra e no tamanho certo", async () => {
	const data = randomBytes(5_000_000);
	const release = { data, info: { version: "1.0.9", build: 9, size: data.length, sha256: sha(data), parts: 1 } };
	const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
	const key = publicKey.export({ type: "spki", format: "der" }).toString("base64");
	release.info.signature = crypto.sign(null, signedText(release.info), privateKey).toString("base64");
	const { server, api, folder } = await setup({ release });
	const updater = (version) => new Updater({ api, folder, version, key });
	assert.equal(await new Updater({ api, folder, version: "1.0.8" }).check(), null, "assinada por outra chave");
	assert.equal(await updater("1.0.9").check(), null);
	assert.equal(await updater("1.0.10").check(), null);
	const found = await updater("1.0.8").check();
	assert.equal(found.build, 9);
	const seen = [];
	const file = await updater("1.0.8").download(found, (p) => seen.push(p));
	assert.equal(sha(fs.readFileSync(file)), release.info.sha256);
	assert.equal(seen.at(-1), 100);
	release.data = Buffer.concat([data.subarray(0, -1), Buffer.from([data.at(-1) ^ 1])]);
	await assert.rejects(updater("1.0.8").download(found), /descartada/);
	release.data = data.subarray(0, 1000);
	await assert.rejects(updater("1.0.8").download(found), /descartada/);
	assert.deepEqual(fs.readdirSync(folder), []);
	await server.close();
	assert.equal(await updater("1.0.1").check(), null, "sem rede, sem aviso");
	assert.equal(validate({ ...release.info, sha256: "x" }), null);
	assert.equal(validate({ ...release.info, size: 9e12 }), null);
	assert.equal(validate(null), null);
	assert.equal(buildOf("1.0.12"), 12);
	assert.deepEqual(Updater.arguments, ["/S", "--updated", "--force-run"]);
});

test("preferências inválidas são ignoradas e a conta fica criptografada", () => {
	const folder = path.join(root, "prefs");
	fs.mkdirSync(folder);
	fs.writeFileSync(path.join(folder, "preferencias.json"), '{"mode":"tudo","countdown":false,"shortcut":"R","extra":1}');
	const prefs = new Prefs(folder);
	assert.deepEqual([prefs.values.mode, prefs.values.countdown, prefs.values.shortcut, prefs.values.extra], ["screen", false, "Alt+Shift+R", undefined]);
	assert.equal(prefs.set("shortcut", "Ctrl+Alt+F9"), true);
	assert.equal(prefs.set("__proto__", {}), false);
	assert.equal(new Prefs(folder).values.shortcut, "Ctrl+Alt+F9");
	const safe = { isEncryptionAvailable: () => true, encryptString: (t) => Buffer.from(t).map((b) => b ^ 7), decryptString: (b) => Buffer.from(b.map((x) => x ^ 7)).toString() };
	const token = randomBytes(32).toString("base64url");
	new Account(folder, safe).save(token, "ana@example.com");
	assert.ok(!fs.readFileSync(path.join(folder, "conta.bin")).includes(token));
	assert.equal(new Account(folder, safe).token, token);
	fs.writeFileSync(path.join(folder, "conta.bin"), "lixo");
	assert.equal(new Account(folder, safe).token, null);
});

test("conectar: o navegador devolve a conta ao app sozinho, e só a ele", async (t) => {
	const { Connector } = require("../app/lib/connect.js");
	const { server } = await setup();
	const visit = (url) => realFetch(url, { redirect: "manual", headers: { Connection: "close" } });
	let opened, result;
	const finished = () => new Promise((resolve) => { result = resolve; });
	const connector = new Connector({ base: server.base, fetch: realFetch, open: (url) => { opened = new URL(url); },
		done: (token, email) => result({ token, email }), failed: (error) => result({ error }) });
	t.after(() => connector.stop());

	// Já com sessão no navegador: volta direto.
	await connector.start();
	let end = finished();
	let back = (await server.get(opened.pathname + opened.search)).headers.get("Location");
	assert.match(back, /^http:\/\/127\.0\.0\.1:\d+\/conectar\?codigo=/);
	const forged = new URL(back);
	forged.searchParams.set("estado", "x".repeat(43));
	assert.equal((await visit(forged)).status, 404);
	const reply = await visit(back);
	assert.equal(reply.headers.get("Location"), `${server.base}/?app=conectado`);
	const { token } = await end;
	const me = await realFetch(`${server.base}/api/me`, { headers: { Authorization: `Bearer ${token}` } });
	assert.equal(me.status, 200);
	await assert.rejects(visit(back)); // a porta fecha depois do primeiro uso

	// O código sozinho, sem o segredo do app, não vale.
	const stolen = await realFetch(`${server.base}/api/connect`, { method: "POST", body: JSON.stringify({ codigo: new URL(back).searchParams.get("codigo"), segredo: "outro" }) });
	assert.equal(stolen.status, 400);

	// Sem sessão: passa pelo Google e retoma o pedido.
	await connector.start();
	end = finished();
	const first = await visit(opened);
	assert.equal(first.headers.get("Location"), "/auth/login?next=conectar");
	const kept = first.headers.getSetCookie()[0].split(";")[0];
	const login = await visit(`${server.base}/auth/login?next=conectar`);
	const state = new URL(login.headers.get("Location")).searchParams.get("state");
	const logged = await realFetch(`${server.base}/auth/callback?code=c&state=${state}`, { redirect: "manual", headers: { Cookie: `__Host-state=${state}` } });
	assert.equal(logged.headers.get("Location"), "/conectar");
	const session = logged.headers.getSetCookie()[0].split(";")[0];
	back = (await realFetch(`${server.base}/conectar`, { redirect: "manual", headers: { Cookie: `${session}; ${kept}` } })).headers.get("Location");
	await visit(back);
	assert.ok((await end).token);
	connector.stop();
	await server.close();
});
