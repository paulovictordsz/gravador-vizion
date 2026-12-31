// Uma gravação no disco. Fica em uma pasta própria até o Drive confirmar o envio.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

class Job {
	constructor(dir, meta) {
		this.dir = dir;
		this.meta = meta;
		this.waiters = [];
		this.view = { status: "recording", percent: 0, message: "" };
		this.cancelled = false;
		this.bytes = this.#size(this.video);
	}

	static create(root, title, mime = "video/mp4") {
		const dir = path.join(root, `${Date.now()}-${randomUUID().slice(0, 8)}`);
		fs.mkdirSync(dir, { recursive: true });
		const job = new Job(dir, {
			title, mime, createdAt: new Date().toISOString(), done: false, duration: 0,
			id: null, uploadUrl: null, offset: 0, fileId: null, live: false,
		});
		job.save();
		return job;
	}

	/** Gravações que sobraram de uma abertura anterior, da mais antiga para a mais nova. */
	static pending(root) {
		if (!fs.existsSync(root)) return [];
		return fs.readdirSync(root).sort().flatMap((name) => {
			const dir = path.join(root, name);
			try {
				return [new Job(dir, JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8")))];
			} catch {
				return []; // pasta sem registro legível: não apaga nada por conta própria
			}
		});
	}

	get instant() { return this.meta.mime === "video/mp4"; }
	get video() { return path.join(this.dir, this.meta.mime === "video/mp4" ? "video.mp4" : "video.webm"); }
	get fixed() { return path.join(this.dir, "final.mp4"); }
	get audio() { return path.join(this.dir, "audio.pcm"); }
	get audioBytes() { return this.#size(this.audio); }

	#size(file) {
		try { return fs.statSync(file).size; } catch { return 0; }
	}

	// Troca o arquivo de uma vez: uma queda no meio não deixa registro pela metade.
	save() {
		const file = path.join(this.dir, "meta.json");
		fs.writeFileSync(`${file}.tmp`, JSON.stringify(this.meta));
		fs.renameSync(`${file}.tmp`, file);
	}

	set(changes) {
		Object.assign(this.meta, changes);
		if (fs.existsSync(this.dir)) this.save();
	}

	async write(data, position) {
		this.handle ??= await fs.promises.open(this.video, "w+");
		let done = 0;
		while (done < data.length) {
			const { bytesWritten } = await this.handle.write(data, done, data.length - done, position + done);
			done += bytesWritten;
		}
		this.bytes = Math.max(this.bytes, position + data.length);
		this.wake();
	}

	async writeAudio(data) { await fs.promises.appendFile(this.audio, data); }
	async addThumb(ms, data) { await fs.promises.writeFile(path.join(this.dir, `thumb-${Math.round(ms)}.jpg`), data); }

	/** A miniatura mais próxima de um terço do vídeo, como no Mac. */
	thumb() {
		if (!fs.existsSync(this.dir)) return null;
		const target = (this.meta.duration * 1000) / 3;
		const best = fs.readdirSync(this.dir).map((name) => name.match(/^thumb-(\d+)\.jpg$/)).filter(Boolean)
			.sort((a, b) => Math.abs(a[1] - target) - Math.abs(b[1] - target))[0];
		return best ? fs.readFileSync(path.join(this.dir, best[0])) : null;
	}

	async read(file, position, length) {
		const handle = await fs.promises.open(file, "r");
		try {
			const buffer = Buffer.alloc(length);
			let done = 0;
			while (done < length) {
				const { bytesRead } = await handle.read(buffer, done, length - done, position + done);
				if (!bytesRead) break;
				done += bytesRead;
			}
			return buffer.subarray(0, done);
		} finally {
			await handle.close();
		}
	}

	async finish(duration) {
		await this.handle?.sync().catch(() => {});
		await this.handle?.close();
		this.handle = null;
		this.set({ duration, done: true });
		this.wake();
	}

	/** Espera chegar mais vídeo, o fim da gravação ou o cancelamento. */
	more() { return new Promise((resolve) => this.waiters.push(resolve)); }
	wake() { for (const resolve of this.waiters.splice(0)) resolve(); }

	async remove() {
		await this.handle?.close().catch(() => {});
		this.handle = null;
		// O antivírus do Windows pode segurar um arquivo por instantes.
		await fs.promises.rm(this.dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
	}
}

module.exports = { Job };
