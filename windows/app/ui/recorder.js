// Tela invisível que captura, mistura e codifica. O processo principal chama as funções de `gravar`.
import { Output, StreamTarget, Mp4OutputFormat, WebMOutputFormat, EncodedVideoPacketSource, EncodedPacket,
	AudioSampleSource, AudioSample } from "./vendor/mediabunny.mjs";
import { banned, limitTime, pickVideo, prepareAac, videoConfig } from "./codecs.js";
import { Downsampler, RATE, SoundClock } from "./sound.js";

const bridge = window.gravador;
const FRAME = 1000 / 30;
const event = (type, message) => bridge.send("recorder:event", { type, message });
const problem = (code, message) => Object.assign(new Error(message), { code });

let take = null; // a gravação em andamento
let force = {}; // só os testes mudam

class Take {
	constructor(options) {
		this.options = options;
		this.bubble = options.bubble;
		this.streams = [];
		this.latest = null; // último quadro da tela
		this.face = null; // último quadro da câmera
		this.running = false;
		this.pausedFor = 0;
		this.pausedAt = null;
		this.lastVideo = -1;
		this.lastKey = -Infinity;
		this.nextThumb = 0.4;
		this.closed = false;
		this.audioQueue = Promise.resolve();
		this.videoQueue = Promise.resolve();
	}

	/* ---------- preparação ---------- */

	async open() {
		await Promise.all([this.openScreen(), this.openMicrophone(), this.options.camera !== null && this.openCamera()]);
		const first = await this.firstFrame;
		this.video = await pickVideo(first.width, first.height, force.video);
		if (!this.video) throw problem("codec", "Este computador não conseguiu gravar vídeo. Atualize o Windows e o driver de vídeo e tente de novo.");
		this.channels = this.hasSystemAudio ? 2 : 1;
		this.hasAudio = this.options.microphone !== null || this.hasSystemAudio;
		if (this.hasAudio && this.video.mime === "video/mp4") this.aac = await prepareAac(this.channels, force.aac);
		if (this.hasAudio) await this.openMixer();
		this.canvas = new OffscreenCanvas(this.video.width, this.video.height);
		this.context = this.canvas.getContext("2d", { alpha: false });
		return { mime: this.video.mime, codec: this.video.key, aac: this.aac, width: this.video.width, height: this.video.height, audio: this.hasAudio };
	}

	async openScreen() {
		const video = { frameRate: { ideal: 30, max: 30 }, width: { max: 2560 }, height: { max: 2560 } };
		const sound = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
		let stream;
		try {
			stream = await navigator.mediaDevices.getDisplayMedia({ video, audio: this.options.systemAudio && sound });
		} catch (error) {
			// Sem saída de som no computador, a captura do sistema falha: grava sem ela.
			if (!this.options.systemAudio) throw problem("screen", "O Windows não liberou a imagem desta tela ou janela. Escolha outra e tente de novo.");
			stream = await navigator.mediaDevices.getDisplayMedia({ video }).catch(() => {
				throw problem("screen", "O Windows não liberou a imagem desta tela ou janela. Escolha outra e tente de novo.");
			});
		}
		this.keep(stream);
		this.screenStream = stream;
		this.hasSystemAudio = stream.getAudioTracks().length > 0;
		const [track] = stream.getVideoTracks();
		track.contentHint = "detail";
		track.onended = () => { if (!this.closed) event("ended"); };
		let gotFirst, failed;
		this.firstFrame = new Promise((resolve, reject) => { gotFirst = resolve; failed = reject; });
		const timer = setTimeout(() => failed(problem("screen", "Esta janela não enviou imagem. Deixe-a aberta, sem minimizar, e tente de novo.")), 6000);
		this.firstFrame.catch(() => {});
		this.follow(track, (frame) => {
			this.latest?.close();
			this.latest = frame;
			clearTimeout(timer);
			gotFirst({ width: frame.displayWidth, height: frame.displayHeight });
			this.emit();
		});
	}

	async openMicrophone() {
		const { microphone } = this.options;
		if (microphone === null) return;
		try {
			this.microphone = await this.askMicrophone(microphone);
		} catch (error) {
			if (error.name === "NotFoundError") this.options.microphone = null; // computador sem microfone
			else throw problem("mic", error.name === "NotAllowedError"
				? "O Windows está bloqueando o microfone. Libere nas configurações ou escolha Sem microfone."
				: "O microfone não respondeu. Confira a conexão ou escolha Sem microfone.");
		}
	}

	async askMicrophone(id) {
		const audio = { noiseSuppression: true, autoGainControl: true, echoCancellation: Boolean(this.options.systemAudio) };
		const ask = (deviceId) => navigator.mediaDevices.getUserMedia({ audio: { ...audio, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) } });
		// O microfone escolhido pode estar desconectado: usa o padrão do sistema.
		const stream = await ask(id).catch((error) => {
			if (id && (error.name === "OverconstrainedError" || error.name === "NotFoundError")) return ask("");
			throw error;
		});
		return this.keep(stream);
	}

	async openCamera() {
		const { camera } = this.options;
		// A bolha não aparece na captura de uma janela: ela é desenhada no vídeo.
		const stream = await navigator.mediaDevices.getUserMedia({ video: { ...(camera ? { deviceId: { ideal: camera } } : {}), width: { ideal: 1280 }, height: { ideal: 720 } } }).catch(() => null);
		if (!stream) return; // a bolha já avisou o que houve; a gravação segue sem câmera
		this.keep(stream);
		this.follow(stream.getVideoTracks()[0], (frame) => {
			this.face?.close();
			this.face = frame;
			this.emit();
		});
	}

	async openMixer() {
		// Sem saída de som: nada é reproduzido e funciona até em computador sem alto-falante.
		const audio = this.audio = new AudioContext({ sampleRate: RATE, latencyHint: "interactive", sinkId: { type: "none" } });
		await audio.audioWorklet.addModule("tap.js");
		this.tap = new AudioWorkletNode(audio, "tap", {
			numberOfInputs: 1, numberOfOutputs: 1, channelCount: this.channels, channelCountMode: "explicit",
			channelInterpretation: "speakers", processorOptions: { channels: this.channels },
		});
		this.tap.connect(audio.destination);
		if (this.hasSystemAudio) audio.createMediaStreamSource(new MediaStream(this.screenStream.getAudioTracks())).connect(this.tap);
		if (this.microphone) this.plug(this.microphone);
		this.clock = new SoundClock();
		this.down = new Downsampler();
		this.tap.port.onmessage = ({ data }) => this.sound(data.block, data.end);
		await audio.resume();
	}

	plug(stream) {
		const node = this.audio.createMediaStreamSource(stream);
		node.connect(this.tap);
		stream.getAudioTracks()[0].onended = async () => {
			// Fone desligado no meio: passa para o microfone que sobrou.
			node.disconnect();
			event("mic-lost");
			for (let attempt = 0; attempt < 120 && !this.closed; attempt++) {
				const next = await this.askMicrophone("").catch(() => null);
				if (next && !this.closed) {
					this.plug(next);
					return event("mic-back");
				}
				await new Promise((resolve) => setTimeout(resolve, 2000));
			}
		};
	}

	keep(stream) {
		if (this.closed) stream.getTracks().forEach((track) => track.stop());
		else this.streams.push(stream);
		return stream;
	}

	async follow(track, use) {
		const reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 2 }).readable.getReader();
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) return;
				if (this.closed) value.close();
				else use(value);
			}
		} catch {} // a faixa acabou; `onended` cuida do resto
	}

	/* ---------- gravação ---------- */

	async begin() {
		const mp4 = this.video.mime === "video/mp4";
		const writable = new WritableStream({ write: ({ data, position }) => bridge.invoke("recorder:chunk", { data, position }) });
		this.output = new Output({
			format: mp4 ? new Mp4OutputFormat({ fastStart: "fragmented", minimumFragmentDuration: 1 }) : new WebMOutputFormat(),
			target: new StreamTarget(writable),
		});
		this.videoSource = new EncodedVideoPacketSource(mp4 ? "avc" : "vp8");
		this.output.addVideoTrack(this.videoSource, { frameRate: undefined });
		if (this.hasAudio) {
			this.audioSource = new AudioSampleSource({ codec: mp4 ? "aac" : "opus", bitrate: 128_000 });
			this.output.addAudioTrack(this.audioSource);
		}
		await this.output.start();
		this.encoder = new VideoEncoder({
			output: (chunk, meta) => {
				const packet = EncodedPacket.fromEncodedChunk(chunk);
				this.videoQueue = this.videoQueue.then(() => this.videoSource.add(packet, meta)).catch((error) => this.fail(error));
			},
			error: (error) => {
				banned.add(this.video.key); // na próxima gravação, tenta outro codificador
				this.fail(error);
			},
		});
		this.encoder.configure(videoConfig(this.video, this.video));
		this.startedAt = performance.now();
		this.running = true;
		this.emit(true);
		// Tela parada não gera quadros: repete o último para o vídeo seguir andando.
		this.beat = setInterval(() => {
			const now = this.now();
			if (now === null) return;
			if (now - this.lastVideo > 0.45) this.emit(true);
			// Som parado (troca de aparelho): completa com silêncio para não travar o arquivo.
			if (this.hasAudio && now - this.clock.time > 2) this.silence(Math.round((now - this.clock.time - 0.3) * RATE));
		}, 150);
	}

	/** Segundos na linha do tempo do vídeo; `null` quando pausado. */
	now(at = performance.now()) {
		if (!this.running || this.pausedAt !== null) return null;
		return Math.max(0, (at - this.startedAt - this.pausedFor) / 1000);
	}

	emit(always = false) {
		const time = this.now();
		if (time === null || !this.latest || this.encoder.state !== "configured") return;
		if (!always && (time - this.lastVideo) * 1000 < FRAME * 0.8) return;
		if (time <= this.lastVideo) return;
		if (this.encoder.encodeQueueSize > 6) return; // computador sobrecarregado: pula quadros, não acumula
		this.encode(time);
	}

	encode(time) {
		const { width, height } = this.video;
		const timing = { timestamp: Math.round(time * 1e6), duration: Math.round(FRAME * 1000) };
		const source = this.latest;
		const direct = !this.face && source.displayWidth === width && source.displayHeight === height;
		if (!direct) this.draw(source, width, height);
		const frame = new VideoFrame(direct ? source : this.canvas, timing);
		const keyFrame = time - this.lastKey >= 2;
		if (keyFrame) this.lastKey = time;
		this.encoder.encode(frame, { keyFrame });
		this.lastVideo = time;
		if (time >= this.nextThumb) this.thumb(frame, time);
		frame.close();
	}

	/** Encaixa a janela no quadro (ela pode mudar de tamanho) e desenha a câmera por cima. */
	draw(source, width, height) {
		const { context } = this;
		const scale = Math.min(width / source.displayWidth, height / source.displayHeight);
		const w = source.displayWidth * scale, h = source.displayHeight * scale;
		if (w < width - 1 || h < height - 1) {
			context.fillStyle = "#0b0c09";
			context.fillRect(0, 0, width, height);
		}
		context.drawImage(source, (width - w) / 2, (height - h) / 2, w, h);
		const { face, bubble } = this;
		if (!face || !bubble) return;
		const side = Math.min(height, width) * Math.min(0.5, Math.max(0.2, bubble.size));
		const half = side / 2, gap = side * 0.08;
		const x = Math.min(width - half - gap, Math.max(half + gap, bubble.x * width));
		const y = Math.min(height - half - gap, Math.max(half + gap, bubble.y * height));
		const crop = Math.min(face.displayWidth, face.displayHeight);
		context.save();
		context.beginPath();
		context.arc(x, y, half, 0, Math.PI * 2);
		context.fillStyle = "#f5f5f5";
		context.fill();
		context.beginPath();
		context.arc(x, y, half - Math.max(2, side * 0.014), 0, Math.PI * 2);
		context.clip();
		context.translate(x, y);
		context.scale(-1, 1); // espelhada, como na bolha
		context.drawImage(face, (face.displayWidth - crop) / 2, (face.displayHeight - crop) / 2, crop, crop, -half, -half, side, side);
		context.restore();
	}

	/** Guarda uma imagem de tempos em tempos (0,4 s, 0,6 s, 0,9 s…): no fim, uma cai perto de um terço do vídeo. */
	thumb(frame, time) {
		this.nextThumb = time * 1.5;
		const width = 640, height = Math.max(2, Math.round((640 * this.video.height) / this.video.width));
		const canvas = new OffscreenCanvas(width, height);
		canvas.getContext("2d").drawImage(frame, 0, 0, width, height);
		(async () => {
			for (const quality of [0.75, 0.5, 0.3]) {
				const image = await canvas.convertToBlob({ type: "image/jpeg", quality });
				if (image.size > 290_000) continue;
				return bridge.invoke("recorder:thumb", { ms: Math.round(time * 1000), data: new Uint8Array(await image.arrayBuffer()) });
			}
		})().catch(() => {});
	}

	sound(block, end) {
		const wall = this.clock.wall(end, performance.now() / 1000);
		const time = this.now(wall * 1000);
		if (time === null || wall * 1000 < this.startedAt || (this.resumedAt && wall * 1000 < this.resumedAt)) return;
		const silence = this.clock.place(time, block.length / this.channels);
		if (silence < 0) return;
		if (silence) this.write(new Float32Array(silence * this.channels), this.clock.frames - silence - block.length / this.channels);
		this.write(block, this.clock.frames - block.length / this.channels);
	}

	silence(frames) {
		if (frames <= 0) return;
		this.clock.frames += frames;
		this.write(new Float32Array(frames * this.channels), this.clock.frames - frames);
	}

	write(data, from) {
		const speech = this.down.push(data, this.channels);
		if (speech.length) bridge.invoke("recorder:audio", new Uint8Array(speech.buffer)).catch(() => {});
		this.audioQueue = this.audioQueue.then(async () => {
			const sample = new AudioSample({ format: "f32", numberOfChannels: this.channels, sampleRate: RATE, timestamp: from / RATE, data });
			try { await this.audioSource.add(sample); } finally { sample.close(); }
		}).catch((error) => this.fail(error));
	}

	pause() {
		if (this.pausedAt === null) this.pausedAt = performance.now();
	}

	resume() {
		if (this.pausedAt === null) return;
		this.resumedAt = performance.now();
		this.pausedFor += this.resumedAt - this.pausedAt;
		this.pausedAt = null;
		this.emit(true);
	}

	fail(error) {
		if (this.failed || this.closed) return;
		this.failed = true;
		console.error(error);
		event("error", "O Windows interrompeu a gravação do vídeo.");
	}

	/* ---------- fim ---------- */

	async end() {
		if (this.pausedAt !== null) { // o tempo parado não entra no vídeo
			this.pausedFor += performance.now() - this.pausedAt;
			this.pausedAt = null;
		}
		const duration = this.now();
		if (this.latest && !this.failed && duration > this.lastVideo) this.encode(duration);
		if (this.hasAudio && duration - this.clock.time > 0.05) this.silence(Math.round((duration - this.clock.time) * RATE));
		this.running = false;
		clearInterval(this.beat);
		if (this.encoder.state === "configured") await limitTime(this.encoder.flush(), 5000).catch(() => {});
		await limitTime(Promise.all([this.videoQueue, this.audioQueue]), 5000).catch(() => {});
		try {
			await limitTime(this.output.finalize(), 10_000);
		} finally {
			this.close();
		}
		return { duration };
	}

	close() {
		if (this.closed) return;
		this.closed = true;
		this.running = false;
		clearInterval(this.beat);
		if (this.encoder && this.encoder.state !== "closed") this.encoder.close();
		this.streams.forEach((stream) => stream.getTracks().forEach((track) => track.stop()));
		this.latest?.close();
		this.face?.close();
		this.latest = this.face = null;
		this.audio?.close();
	}
}

const safely = (run) => async (payload) => {
	try {
		return (await run(payload)) ?? {};
	} catch (error) {
		console.error(error);
		return { error: { code: error.code && typeof error.code === "string" ? error.code : "", message: typeof error.code === "string" ? error.message : "A gravação falhou. Tente de novo." } };
	}
};

globalThis.gravar = {
	prepare: safely(async (options) => {
		take?.close();
		const mine = take = new Take(options);
		try {
			return await mine.open();
		} catch (error) {
			mine.close();
			throw error;
		}
	}),
	go: safely(() => take.begin()),
	pause: safely(() => take?.pause()),
	resume: safely(() => take?.resume()),
	bubble: safely((bubble) => { if (take) take.bubble = bubble; }),
	stop: safely(async () => {
		const mine = take;
		take = null;
		return mine.end();
	}),
	cancel: safely(async () => {
		const mine = take;
		take = null;
		mine?.close();
		await mine?.output?.cancel().catch(() => {});
	}),
	force: safely((value) => { force = value ?? {}; }),
};
