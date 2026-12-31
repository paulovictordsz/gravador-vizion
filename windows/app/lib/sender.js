// Envia cada gravação ao Drive, retoma de onde parou e só apaga depois da confirmação.
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const { Failure } = require("./api.js");
const { wav } = require("./wav.js");

const UNIT = 256 * 1024; // o Google exige blocos múltiplos disso
const LIVE = 8 * UNIT;
const REST = 32 * UNIT;
const MINUTE = 16_000 * 2 * 60; // um minuto de áudio para transcrever

class Sender extends EventEmitter {
	constructor({ api, fetch, movie, pause = 1000 }) {
		super();
		Object.assign(this, { api, fetch, movie, pause });
		this.jobs = new Map(); // job -> promessa do trabalho em andamento
		this.naps = new Set();
		this.requests = new Set();
	}

	get active() { return [...this.jobs.keys()]; }

	/** A rede voltou ou a pessoa pediu: tenta agora, sem esperar o intervalo. */
	kick() {
		for (const wake of [...this.naps]) wake();
		for (const controller of [...this.requests]) controller.abort();
	}

	nap(attempt) {
		return new Promise((resolve) => {
			const wake = () => { clearTimeout(timer); this.naps.delete(wake); resolve(); };
			const timer = setTimeout(wake, Math.min(30, 2 ** attempt) * this.pause);
			this.naps.add(wake);
		});
	}

	show(job, view) {
		Object.assign(job.view, view);
		this.emit("change", job);
	}

	/** Pode ser chamado no começo da gravação; termina quando tudo estiver no Drive. */
	run(job) {
		if (this.jobs.has(job)) return this.jobs.get(job);
		const work = (async () => {
			this.#afterRecording(job).catch(() => {});
			for (;;) {
				const late = job.meta.done; // o fim da gravação já era conhecido nesta tentativa
				try {
					await this.#process(job);
					break;
				} catch (error) {
					if (job.cancelled) break;
					// Falha durante a gravação não interrompe ninguém: tenta de novo quando ela acabar.
					if (!late) {
						while (!job.meta.done && !job.cancelled) await job.more();
						if (!job.cancelled) continue;
						break;
					}
					this.show(job, { status: "failed", message: error.message, gone: error.status === 404 });
					break;
				}
			}
		})().finally(() => {
			job.stopReport?.();
			this.jobs.delete(job);
		});
		this.jobs.set(job, work);
		return work;
	}

	retry(job) {
		// O vídeo foi excluído no site: vira um vídeo novo.
		if (job.view.gone) job.set({ id: null, spareId: null, uploadUrl: null, offset: 0, fileId: null, live: false });
		job.set({ restarts: 0 });
		this.show(job, { status: "sending", message: "", gone: false });
		return this.run(job);
	}

	async #process(job) {
		const { meta } = job;
		if (meta.done) this.show(job, { status: meta.live ? "ready" : "sending" });
		if (!meta.fileId) await this.#upload(job);
		if (!meta.live) await this.#publish(job);
		this.show(job, { status: "ready", percent: 100, message: "" });
		// O link já funciona. Daqui em diante, nada pode desfazer isso.
		if (job.instant) await this.#optimize(job).catch(() => {});
		if (!job.cancelled) await this.#transcribe(job).catch(() => {});
		if (job.cancelled) return;
		await job.remove();
		this.emit("finished", job);
	}

	/** Repete enquanto fizer sentido: sem rede, para sempre; com erro do servidor, algumas vezes. */
	async #insist(job, action, limit = 6) {
		let failures = 0;
		for (let attempt = 0; ; attempt++) {
			if (job.cancelled) throw new Failure("Cancelado.");
			try {
				const result = await action();
				if (job.view.status === "waiting") this.show(job, { status: job.meta.live ? "ready" : "sending" });
				return result;
			} catch (error) {
				if (job.cancelled || (!error.offline && (!error.retry || ++failures >= limit))) throw error;
				if (error.offline && job.meta.done && !job.meta.live) this.show(job, { status: "waiting" });
				await this.nap(attempt);
			}
		}
	}

	async #open(job) {
		const { meta } = job;
		if (meta.uploadUrl) return;
		if (!job.instant) {
			// WebM: sem link antecipado, o envio começa quando a gravação acaba.
			while (!meta.done && !job.cancelled) await job.more();
			const { uploadUrl } = await this.#insist(job, () => this.api.createUpload(meta.title, meta.mime, job.bytes));
			return job.set({ uploadUrl, offset: 0 });
		}
		const { id, uploadUrl } = await this.#insist(job, () => this.api.start(meta.title));
		// Com o link já criado, a sessão nova vem com um vídeo a mais, que é apagado no fim.
		if (meta.id) {
			const old = meta.spareId;
			job.set({ spareId: id, uploadUrl, offset: 0 });
			if (old) await this.api.remove(old).catch(() => {});
		} else {
			job.set({ id, uploadUrl, offset: 0 });
			this.show(job, {});
		}
	}

	async #upload(job) {
		const { meta } = job;
		for (;;) {
			await this.#open(job);
			try {
				const fileId = await this.#send(job, {
					file: job.video, url: meta.uploadUrl, offset: meta.offset, resumed: meta.offset > 0 || meta.done,
					size: () => job.bytes, done: () => meta.done, moved: (offset) => job.set({ offset }),
				});
				return job.set({ fileId });
			} catch (error) {
				// Sessão vencida ou recusada: recomeça em outra, a partir do disco.
				const again = error.expired && (meta.restarts ?? 0) < 3 && !job.cancelled;
				if (!again) throw error;
				job.set({ uploadUrl: null, offset: 0, restarts: (meta.restarts ?? 0) + 1 });
			}
		}
	}

	/** Um PUT na sessão do Google. Devolve { id } no fim ou { offset } com o que ele já guardou. */
	async #put(url, range, body) {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 300_000);
		this.requests.add(controller);
		let response, text;
		try {
			response = await this.fetch(url, {
				method: "PUT", headers: { "Content-Range": range }, body, redirect: "manual", signal: controller.signal,
			});
			text = await response.text();
		} catch {
			throw new Failure("Sem conexão com o Google Drive.", { offline: true });
		} finally {
			clearTimeout(timer);
			this.requests.delete(controller);
		}
		const { status } = response;
		if (status === 200 || status === 201) {
			try { return { id: String(JSON.parse(text).id) }; } catch { throw new Failure("O Drive deu uma resposta inesperada.", { retry: true }); }
		}
		if (status === 308) {
			const last = response.headers.get("range")?.match(/-(\d+)$/)?.[1];
			return { offset: last === undefined ? 0 : Number(last) + 1 };
		}
		if (status >= 500 || status === 429 || status === 408 || /rateLimitExceeded/i.test(text))
			throw new Failure(`O Google Drive respondeu ${status}.`, { status, retry: true });
		if (/storageQuotaExceeded/.test(text))
			throw new Failure("O seu Google Drive está sem espaço. Libere espaço e tente de novo.", { status });
		throw Object.assign(new Failure(`O Google Drive recusou o envio (${status}).`, { status }), { expired: true });
	}

	async #send(job, { file, url, offset, size, done, moved, resumed }) {
		let unsure = resumed; // depois de uma falha, pergunta ao Drive até onde ele guardou
		let failures = 0, attempt = 0;
		for (;;) {
			if (job.cancelled) throw new Failure("Cancelado.");
			const total = size(), ended = done();
			const left = total - offset;
			if (!ended && left < LIVE && !unsure) {
				await job.more();
				continue;
			}
			let reply;
			const asking = unsure;
			try {
				// Sem o fim conhecido, o total vai como "*" e o bloco precisa ser múltiplo de 256 KiB.
				let length = asking ? 0 : Math.min(left, ended ? REST : LIVE);
				if (!(ended && offset + length === total)) length -= length % UNIT;
				const range = length ? `${offset}-${offset + length - 1}` : "*";
				reply = await this.#put(url, `bytes ${range}/${ended ? total : "*"}`,
					length ? await job.read(file, offset, length) : undefined);
				// Resposta sem avanço também conta como falha, para não repetir sem parar.
				if (!asking && !reply.id && reply.offset <= offset) throw new Failure("O Google Drive não avançou no envio.", { retry: true });
			} catch (error) {
				if (job.cancelled || (!error.offline && (!error.retry || ++failures >= 8))) throw error;
				if (error.offline && ended && !job.meta.live) this.show(job, { status: "waiting" });
				unsure = true;
				await this.nap(attempt++);
				continue;
			}
			if (job.view.status === "waiting") this.show(job, { status: "sending" });
			unsure = false;
			if (reply.id) return reply.id;
			if (reply.offset > size()) throw Object.assign(new Failure("O envio saiu de ordem."), { expired: true });
			if (reply.offset > offset) failures = attempt = 0;
			if (reply.offset !== offset) moved(reply.offset);
			offset = reply.offset;
		}
	}

	/** Quando a gravação termina: miniatura e porcentagem na página, enquanto o resto sobe. */
	async #afterRecording(job) {
		while (!job.meta.done && !job.cancelled) await job.more();
		if (job.cancelled || job.meta.fileId) return;
		this.show(job, { status: "sending" });
		let last = -1;
		const report = async () => {
			if (!job.bytes) return;
			const percent = Math.min(99, Math.floor((job.meta.offset * 100) / job.bytes));
			if (percent === last) return;
			last = percent;
			this.show(job, { percent });
			if (job.meta.id) await this.api.progress(job.meta.id, percent).catch(() => {});
		};
		const timer = setInterval(report, 1000);
		job.stopReport = () => clearInterval(timer);
		await this.#thumbnail(job);
	}

	async #thumbnail(job) {
		const image = !job.meta.thumb && job.meta.id && job.thumb();
		if (image) await this.api.thumbnail(job.meta.id, image).then(() => job.set({ thumb: true }), () => {});
	}

	async #publish(job) {
		const { meta } = job;
		job.stopReport?.();
		if (job.instant) {
			await this.#insist(job, () => this.api.complete(meta.id, { fileId: meta.fileId, duration: meta.duration }));
			job.set({ live: true });
			if (meta.spareId) await this.api.remove(meta.spareId).catch(() => {});
		} else {
			const { id } = await this.#insist(job, () =>
				this.api.saveVideo({ fileId: meta.fileId, title: meta.title, duration: meta.duration }));
			job.set({ id, live: true });
		}
		await this.#thumbnail(job);
	}

	/** Reorganiza o MP4, com duração e índice no começo, e troca o conteúdo no Drive. */
	async #optimize(job) {
		const { meta } = job;
		if (meta.optimized) return;
		if (!meta.fixed || !fs.existsSync(job.fixed)) {
			const exact = await this.movie.optimize(job.video, job.fixed);
			job.set({ fixed: true, exact, fixUrl: null, fixOffset: 0 });
		}
		const { size } = fs.statSync(job.fixed);
		if (!meta.fixUrl) {
			const { uploadUrl } = await this.#insist(job, () => this.api.replace(meta.id, size));
			job.set({ fixUrl: uploadUrl, fixOffset: 0 });
		}
		await this.#send(job, {
			file: job.fixed, url: meta.fixUrl, offset: meta.fixOffset, resumed: meta.fixOffset > 0,
			size: () => size, done: () => true, moved: (fixOffset) => job.set({ fixOffset }),
		});
		job.set({ optimized: true });
		// Gravação recuperada perde o último trecho incompleto: acerta a duração na página.
		if (Math.abs(meta.exact - meta.duration) > 0.3)
			await this.api.complete(meta.id, { fileId: meta.fileId, duration: meta.exact }).catch(() => {});
	}

	/** Áudio em WAV de 1 minuto, na ordem. O servidor acumula as frases e cria o título. */
	async #transcribe(job) {
		const total = job.audioBytes;
		for (let part = job.meta.spoken ?? 0; part * MINUTE < total; part++) {
			const samples = await job.read(job.audio, part * MINUTE, Math.min(MINUTE, total - part * MINUTE));
			const final = (part + 1) * MINUTE >= total;
			await this.#insist(job, () => this.api.transcript(job.meta.id, part * 60, wav(samples), final), 3);
			job.set({ spoken: part + 1 });
		}
	}

	/** Apaga a gravação daqui, do Drive e da biblioteca. */
	async discard(job) {
		job.cancelled = true;
		job.stopReport?.();
		job.set({ discard: true }); // se o app fechar agora, termina na próxima abertura
		job.wake();
		const running = this.jobs.get(job);
		if (running) this.kick();
		await running;
		const { uploadUrl, fileId, id, spareId } = job.meta;
		try {
			if (uploadUrl && !fileId)
				await this.fetch(uploadUrl, { method: "DELETE", signal: AbortSignal.timeout(15_000) }).then((r) => r.text(), () => {});
			for (const video of [id, spareId].filter(Boolean))
				await this.api.remove(video).catch((error) => { if (error.status !== 404) throw error; });
		} catch (error) {
			if (error.offline || error.retry) return; // fica marcada para apagar depois
		}
		await job.remove();
	}

	/** Na abertura: termina o que ficou pela metade, uma gravação por vez. */
	async recover(jobs) {
		for (const job of jobs) {
			if (job.meta.discard) {
				await this.discard(job);
				continue;
			}
			if (!job.meta.done) {
				const duration = job.bytes ? await this.movie.duration(job.video).catch(() => 0) : 0;
				if (!duration) { // nada aproveitável foi gravado
					await this.discard(job);
					continue;
				}
				await job.finish(duration);
			}
			this.emit("recovered", job);
			await this.run(job);
		}
	}
}

module.exports = { Sender, UNIT, LIVE, REST };
