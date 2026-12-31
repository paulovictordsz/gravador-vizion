// Roda o app inteiro neste computador contra o servidor local. Uso: node test/e2e.mjs [cenário...]
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { startServer } from "./server.mjs";

// Abre janelas e o Electron de verdade: só roda com pedido explícito.
if (process.env.GRAVADOR_E2E !== "1") {
	console.log("Este teste abre o app neste computador. Para rodar: GRAVADOR_E2E=1 npm run e2e");
	process.exit(0);
}
const here = fileURLToPath(new URL(".", import.meta.url));
const ELECTRON = `${here}../node_modules/electron/dist/Electron.app/Contents/MacOS/Electron`;
const APP = process.env.GRAVADOR_APP ?? path.join(here, ".."); // também roda o app.asar do instalador
const SHOTS = process.env.GRAVADOR_CAPTURAS ?? path.join(here, "capturas");
fs.mkdirSync(SHOTS, { recursive: true });
const root = fs.mkdtempSync(path.join(os.tmpdir(), "gravador-e2e-"));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const children = new Set();
let runs = 0;

function launch(server, { data = path.join(root, `dados${++runs}`), args = [], options = {}, handle = true } = {}) {
	const child = spawn(ELECTRON, [APP, ...args], {
		stdio: ["ignore", "pipe", "pipe", "ipc"],
		env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "1", GRAVADOR_TESTE: path.join(here, "harness.cjs"), GRAVADOR_OPCOES: JSON.stringify({ base: server.base, data, ...options }) },
	});
	children.add(child);
	let output = "", next = 0;
	const pending = new Map();
	child.stdout.on("data", (d) => (output += d));
	child.stderr.on("data", (d) => (output += d));
	child.on("message", ({ id, value, error }) => { const [ok, no] = pending.get(id); pending.delete(id); error ? no(new Error(error)) : ok(value); });
	const exited = new Promise((resolve) => child.on("exit", (code) => { children.delete(child); for (const [, no] of pending.values()) no(new Error("o app fechou")); resolve(code); }));
	const send = (action, ...parameters) => new Promise((resolve, reject) => {
		pending.set(++next, [resolve, reject]);
		child.send({ id: next, action, args: parameters });
	});
	const run = (page, code) => send("run", page, code);
	const until = async (what, check, ms = 15_000) => {
		const end = Date.now() + ms;
		for (let last; ;) {
			try { last = await check(); if (last) return last; } catch (error) { last = error; }
			if (Date.now() > end) throw new Error(`não aconteceu: ${what} (${last}) aviso: ${await run("launcher", "state?.notice?.text").catch(() => "")}\n${output.slice(-1500)}`);
			await wait(60);
		}
	};
	return {
		child, data, exited, run, until, output: () => output, seen: () => send("seen"), visible: () => send("visible"), send,
		shot: (page, name) => send("shot", page, path.join(SHOTS, `${name}.png`)),
		click: (page, id) => run(page, `document.getElementById(${JSON.stringify(id)}).click()`),
		text: (page, id) => run(page, `document.getElementById(${JSON.stringify(id)}).textContent`),
		see: (page) => until(`janela ${page}`, async () => (await send("visible")).includes(page)),
		hidden: (page, ms) => until(`${page} sumir`, async () => !(await send("visible")).includes(page), ms),
		quit: async () => { await send("quit"); await Promise.race([exited, wait(6000).then(() => { throw new Error("não fechou"); })]); },
	};
}

const connected = (server, extra) => launch(server, { args: [`gravador://connect?token=${server.token}`], ...extra });
const ready = async (app) => {
	await app.see("launcher");
	await app.until("fontes na tela", () => app.run("launcher", "document.querySelectorAll('.source').length > 0 && !document.getElementById('record').disabled"));
};
/** Começa a gravar e espera a barra aparecer. */
async function start(app, { camera = false, mode = "Screen", sound = false, countdown = false } = {}) {
	await app.run("launcher", `(async()=>{await gravador.invoke("launcher:set",{key:"countdown",value:${countdown}});await gravador.invoke("launcher:set",{key:"systemAudio",value:${sound}});
		if(${camera}){const s=document.getElementById("camera");s.selectedIndex=1;s.onchange()}else await gravador.invoke("launcher:set",{key:"camera",value:null})})()`);
	await app.click("launcher", `tab${mode}`);
	await wait(400);
	await app.click("launcher", "record");
}
async function saved(server, app, name) {
	const { copied } = await app.seen();
	const id = copied.at(-1).split("/").pop();
	await app.until("vídeo pronto e pasta vazia", async () => (await server.page(id)).status === "ready" && !fs.readdirSync(path.join(app.data, "pendentes")).length, 20_000);
	return inspect(server, id, name);
}
async function inspect(server, id, name) {
	const page = await server.page(id);
	const response = await server.get(`/stream/${id}`);
	const type = response.headers.get("content-type");
	const file = path.join(root, `${name}.${type.split("/")[1]}`);
	fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
	const info = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-count_frames", "-show_entries", "stream=codec_name,profile,width,height,nb_read_frames,pix_fmt:format=duration,size", "-of", "json", file]));
	const video = info.streams.find((s) => s.width), audio = info.streams.find((s) => !s.width);
	const problems = execFileSync("ffmpeg", ["-v", "warning", "-i", file, "-f", "null", "-"], { stdio: ["ignore", "pipe", "pipe"] }).toString();
	assert.equal(problems, "");
	return { id, page, file, type, video, audio, duration: Number(info.format.duration), frames: Number(video.nb_read_frames), size: Number(info.format.size) };
}
const frameAt = (file, at, name) => execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", String(at), "-i", file, "-frames:v", "1", path.join(SHOTS, `${name}.png`)]);

/** Instantes em que o clarão aparece no vídeo e o bipe no som. */
function sync(file) {
	const raw = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-vf", "crop=iw/3:ih/5:iw/3:ih/20,scale=1:1,format=gray,fps=100", "-f", "rawvideo", "-"], { maxBuffer: 1e8 });
	const pcm = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], { maxBuffer: 1e9 });
	const flashes = [], beeps = [];
	for (let i = 1; i < raw.length; i++) if (raw[i] > 128 && raw[i - 1] <= 128) flashes.push(i / 100);
	let quiet = 9999;
	for (let i = 0; i + 1 < pcm.length; i += 2) {
		if (Math.abs(pcm.readInt16LE(i)) > 3000) { if (quiet > 2400) beeps.push(i / 2 / 8000); quiet = 0; } else quiet++;
	}
	const gaps = flashes.map((f) => beeps.map((b) => b - f).sort((a, b) => Math.abs(a) - Math.abs(b))[0]).filter((g) => g !== undefined);
	return { flashes, beeps, gaps };
}

const scenarios = {
	async completo() {
		const server = await startServer();
		const app = connected(server);
		await ready(app);
		await app.until("conta", async () => (await app.run("launcher", "state.email")) === "dono@example.com");
		await start(app, { sound: true, camera: true, countdown: true });
		await app.see("countdown");
		await app.shot("countdown", "contagem");
		await app.see("controls");
		await app.hidden("countdown");
		await wait(700);
		assert.ok((await app.visible()).includes("bubble"));
		await app.shot("bubble", "bolha");
		await wait(3000);
		await app.shot("controls", "barra");
		await app.click("controls", "pause");
		await wait(300);
		await app.shot("controls", "barra-pausada");
		const shown = await app.text("controls", "time");
		await wait(2000);
		assert.equal(await app.text("controls", "time"), shown, "o tempo para na pausa");
		await app.click("controls", "pause");
		await wait(3500);
		await app.click("controls", "stop");
		await app.see("card");
		await wait(150);
		await app.shot("card", "cartao-enviando");
		const { copied, opened, audio } = await app.seen();
		assert.equal(copied.length, 1);
		assert.equal(copied[0], opened.at(-1));
		assert.deepEqual(audio, [true]);
		const video = await saved(server, app, "completo");
		await wait(200);
		await app.shot("card", "cartao-pronto");
		assert.equal(video.type, "video/mp4");
		assert.equal(video.video.codec_name, "h264");
		assert.equal(video.audio.codec_name, "aac");
		assert.ok(video.duration > 6.5 && video.duration < 9.5, `duração ${video.duration} sem os 2 s de pausa`);
		assert.ok(Math.abs(video.duration - video.page.duration) < 0.15);
		assert.ok(video.frames / video.duration > 20, `${video.frames} quadros`);
		assert.equal(video.page.title, "Proposta comercial");
		assert.equal((await server.get(`/thumb/${video.id}`)).status, 200);
		assert.ok(server.log.some((l) => l.range?.endsWith("/*")) || video.size < 2 ** 21, "subiu durante a gravação");
		await app.hidden("card", 14_000);
		frameAt(video.file, 2, "quadro-tela-inteira");
		const { gaps } = sync(video.file);
		await app.quit();
		return { duração: video.duration, quadros: video.frames, tamanho: `${video.video.width}x${video.video.height}`, perfil: video.video.profile, sincronismo: gaps.map((g) => Math.round(g * 1000)) };
	},

	async janela() {
		const server = await startServer();
		const app = connected(server);
		await ready(app);
		// Prova o caminho de um Windows sem placa compatível e sem Media Foundation.
		await app.run("recorder", 'gravar.force({video:"prefer-software",aac:"embutido"})');
		await start(app, { mode: "Window", camera: true });
		await app.see("controls");
		await wait(2000);
		await app.send("resizeSource", "window:10:0", 640, 600);
		await wait(2500);
		await app.click("controls", "stop");
		const video = await saved(server, app, "janela");
		frameAt(video.file, 1, "quadro-janela-com-camera");
		frameAt(video.file, 3.8, "quadro-janela-redimensionada");
		assert.deepEqual([video.video.codec_name, video.audio.codec_name], ["h264", "aac"]);
		assert.ok(/Baseline/.test(video.video.profile), video.video.profile);
		await app.quit();
		return { duração: video.duration, quadros: video.frames, tamanho: `${video.video.width}x${video.video.height}`, perfil: video.video.profile };
	},

	async webm() {
		const server = await startServer();
		const app = connected(server);
		await ready(app);
		await app.run("recorder", 'gravar.force({video:"vp8"})');
		await start(app);
		await app.see("controls");
		await wait(2500);
		await app.click("controls", "stop");
		await app.until("link copiado", async () => (await app.seen()).copied.length === 1);
		const video = await saved(server, app, "webm");
		assert.equal(video.type, "video/webm");
		assert.deepEqual([video.video.codec_name, video.audio.codec_name], ["vp8", "opus"]);
		assert.ok(video.duration > 2 && Math.abs(video.duration - video.page.duration) < 0.15, "WebM com duração no arquivo");
		assert.equal((await app.seen()).opened.length, 1);
		await app.quit();
		return { duração: video.duration, tipo: video.type };
	},

	async queda() {
		const server = await startServer();
		const app = connected(server);
		await ready(app);
		await start(app);
		await app.see("controls");
		await wait(4500);
		const [folder] = fs.readdirSync(path.join(app.data, "pendentes"));
		const { id } = JSON.parse(fs.readFileSync(path.join(app.data, "pendentes", folder, "meta.json")));
		app.child.kill("SIGKILL"); // como uma queda de energia
		await app.exited;
		const again = launch(server, { data: app.data, args: ["--oculto"] });
		await again.until("recuperado", async () => (await server.page(id)).status === "ready" && !fs.readdirSync(path.join(app.data, "pendentes")).length, 20_000);
		assert.ok(!(await again.visible()).includes("launcher"), "--oculto não abre janela");
		const video = await inspect(server, id, "queda");
		assert.ok(video.duration > 2.5, `recuperou ${video.duration} s`);
		await again.quit();
		return { recuperado: video.duration };
	},

	async rede() {
		const server = await startServer();
		const app = connected(server);
		await ready(app);
		server.state.offline = true;
		await start(app);
		await app.see("controls");
		await wait(2500);
		await app.click("controls", "stop");
		await app.see("card");
		await app.until("aviso sem internet", async () => /Sem internet/.test(await app.text("card", "status")));
		await app.shot("card", "cartao-sem-internet");
		assert.equal((await app.seen()).copied.length, 0);
		server.state.offline = false;
		const { copied } = await app.until("link", async () => { const s = await app.seen(); return s.copied.length && s; }, 40_000);
		assert.equal(copied.length, 1);
		const video = await saved(server, app, "rede");
		await app.quit();
		return { duração: video.duration };
	},

	async controles() {
		const server = await startServer();
		const app = connected(server);
		await ready(app);
		await start(app);
		await app.see("controls");
		await wait(1500);
		await app.click("controls", "restart");
		await app.shot("controls", "barra-confirmacao");
		await app.click("controls", "yes");
		await app.until("tempo zerado", async () => /^0:0[01]$/.test(await app.text("controls", "time")) && (await server.videos()).length === 1, 9000);
		await wait(1200);
		await app.click("controls", "discard");
		await app.click("controls", "no");
		assert.equal(await app.run("controls", "document.getElementById('bar').hidden"), false);
		await app.click("controls", "discard");
		await app.click("controls", "yes");
		await app.hidden("controls");
		await app.until("nada sobrou", async () => !(await server.videos()).length && !fs.readdirSync(path.join(app.data, "pendentes")).length);
		// A janela gravada fecha no meio: encerra sozinho e envia.
		await app.run("launcher", "0");
		const other = launch(server, { data: app.data }); // segunda abertura só mostra a janela da primeira
		await other.exited;
		await app.see("launcher");
		await start(app, { mode: "Window" });
		await app.see("controls");
		await wait(2000);
		await app.send("closeSource", "window:10:0");
		await app.see("card");
		const closed = await saved(server, app, "janela-fechada");
		// O gravador trava: o que já estava no disco vai para o Drive.
		await (async () => { const reopen = launch(server, { data: app.data }); await reopen.exited; })();
		await app.see("launcher");
		await start(app);
		await app.see("controls");
		await wait(3500);
		await app.send("crash", "recorder");
		await app.see("card");
		const crashed = await saved(server, app, "travou");
		assert.ok(crashed.duration > 1.5);
		// Sair no meio da gravação não pergunta nada e não perde nada.
		await (async () => { const reopen = launch(server, { data: app.data }); await reopen.exited; })();
		await app.see("launcher");
		await start(app);
		await app.see("controls");
		await wait(2500);
		await app.quit();
		const again = launch(server, { data: app.data, args: ["--oculto"] });
		await again.until("enviado depois", async () => { const v = await server.videos(); return v.length === 3 && v.every((x) => x.status === "ready"); }, 20_000);
		await again.quit();
		return { janelaFechada: closed.duration, travou: crashed.duration };
	},

	async conta() {
		const data = randomBytes(3_000_000);
		const release = { data, info: { version: "1.0.99", build: 99, size: data.length, sha256: createHash("sha256").update(data).digest("hex") } };
		const server = await startServer({ release });
		const app = launch(server);
		await app.see("launcher");
		await app.until("tela de conectar", () => app.run("launcher", "!document.getElementById('connect').hidden"));
		await wait(200);
		await app.shot("launcher", "conectar");
		await app.click("launcher", "connectButton");
		assert.deepEqual((await app.seen()).opened, [`${server.base}/`]);
		const link = async (token) => { const other = launch(server, { data: app.data, args: [`gravador://connect?token=${token}`] }); await other.exited; };
		await link("x".repeat(43));
		await app.until("link vencido", async () => /não vale mais/.test(await app.text("launcher", "noticeText")));
		await link(server.token);
		await app.until("conectado", () => app.run("launcher", "state.connected && state.email === 'dono@example.com'"));
		assert.ok(!fs.readFileSync(path.join(app.data, "conta.bin")).includes(server.token));
		assert.ok(!app.output().includes(server.token), "token fora do log");
		await ready(app);
		await app.until("botão atualizar", () => app.run("launcher", "!document.getElementById('update').hidden"));
		await app.shot("launcher", "inicio-atualizar");
		await app.click("launcher", "gear");
		await wait(150);
		await app.shot("launcher", "configuracoes");
		await app.click("launcher", "back");
		// Outra conta por um link que ninguém pediu aqui: precisa de confirmação.
		const second = await server.connect();
		server.state.apiFaults.push({ path: "/api/me", times: 1, status: 500 });
		await link(second);
		await app.until("oferta", () => app.run("launcher", "!document.getElementById('offer').hidden"));
		await app.shot("launcher", "trocar-conta");
		await app.click("launcher", "offerNo");
		await app.until("volta", () => app.run("launcher", "!document.getElementById('home').hidden"));
		await app.click("launcher", "update");
		await app.exited;
		return { atualização: "baixou, conferiu e chamou o instalador" };
	},

	async telas() {
		const server = await startServer();
		const app = connected(server);
		await ready(app);
		await app.run("launcher", `gravador.invoke("launcher:set",{key:"camera",value:""})`);
		await wait(500);
		await app.shot("launcher", "inicio-tela");
		await app.click("launcher", "tabWindow");
		await wait(300);
		await app.shot("launcher", "inicio-janelas");
		// Tela pequena com escala de 200%: 960x540 pontos, menos a barra de tarefas.
		await app.send("size", "launcher", 420, 476);
		await wait(300);
		await app.shot("launcher", "inicio-escala-200");
		await app.click("launcher", "tabScreen");
		await wait(300);
		await app.shot("launcher", "inicio-escala-200-tela");
		await app.click("launcher", "gear");
		await wait(200);
		await app.shot("launcher", "configuracoes-escala-200");
		// Isolamento das telas.
		const safe = await app.run("launcher", `(async()=>{const r={node:typeof require,process:typeof process};
			r.eval=await fetch("https://example.com").then(()=>"saiu",()=>"bloqueado");r.canal=await gravador.invoke("recorder:chunk",{}).then(()=>"aceito",()=>"recusado");
			r.janela=String(window.open("https://example.com"));location.href="https://example.com";await new Promise(r=>setTimeout(r,300));r.onde=location.href;return r})()`);
		assert.deepEqual(safe, { node: "undefined", process: "undefined", eval: "bloqueado", canal: "recusado", janela: "null", onde: "app://gravador/launcher.html" });
		await app.quit();
		return safe;
	},
};

const chosen = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(scenarios);
let failed = 0;
process.on("exit", () => { for (const child of children) child.kill("SIGKILL"); fs.rmSync(root, { recursive: true, force: true }); });
console.error = () => {};
for (const name of chosen) {
	const begin = Date.now();
	try {
		const result = await scenarios[name]();
		console.log(`✔ ${name} (${((Date.now() - begin) / 1000).toFixed(1)} s)`, JSON.stringify(result));
	} catch (error) {
		failed++;
		console.log(`✖ ${name}: ${error.stack}`);
		if (process.env.GUARDAR) execFileSync("cp", ["-R", root, process.env.GUARDAR]);
	}
	for (const child of children) child.kill("SIGKILL");
}
process.exit(failed ? 1 : 0);
