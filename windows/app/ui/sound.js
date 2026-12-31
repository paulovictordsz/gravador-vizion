// Linha do tempo do áudio: contínua, sem buracos e presa ao relógio do vídeo.
export const RATE = 48_000;

/** Reduz de 48 kHz para 16 kHz mono (o que a transcrição usa), com filtro contra chiado. */
export class Downsampler {
	constructor() {
		const taps = 31, cut = 7200 / RATE, middle = (taps - 1) / 2;
		this.filter = Float32Array.from({ length: taps }, (_, i) => {
			const x = i - middle;
			const sinc = x === 0 ? 2 * cut : Math.sin(2 * Math.PI * cut * x) / (Math.PI * x);
			return sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1)));
		});
		this.history = new Float32Array(taps - 1);
		this.phase = 0;
	}

	push(block, channels) {
		const frames = block.length / channels, keep = this.history.length;
		const mono = new Float32Array(keep + frames);
		mono.set(this.history);
		for (let i = 0; i < frames; i++) {
			let sum = 0;
			for (let c = 0; c < channels; c++) sum += block[i * channels + c];
			mono[keep + i] = sum / channels;
		}
		const out = [];
		let at = this.phase;
		for (; at < frames; at += 3) {
			let sum = 0;
			for (let k = 0; k <= keep; k++) sum += mono[at + k] * this.filter[k];
			out.push(Math.max(-1, Math.min(1, sum)) * 0x7fff);
		}
		this.phase = at - frames;
		this.history = mono.slice(frames);
		return Int16Array.from(out);
	}
}

/**
 * Decide o que fazer com cada bloco: escrever, completar com silêncio ou descartar.
 * O atraso entre o relógio do áudio e o do computador é o menor visto nos últimos segundos,
 * então um engasgo do app não vira buraco no som.
 */
export class SoundClock {
	constructor(tolerance = 0.12) {
		this.tolerance = tolerance;
		this.frames = 0;
		this.windows = [];
	}

	/** Converte o instante do relógio do áudio para o do computador, em segundos. */
	wall(end, now) {
		const delay = now - end, slot = Math.floor(now / 5);
		const last = this.windows.at(-1);
		if (last?.slot === slot) last.delay = Math.min(last.delay, delay);
		else this.windows.push({ slot, delay });
		if (this.windows.length > 3) this.windows.shift();
		return end + Math.min(...this.windows.map((item) => item.delay));
	}

	get time() { return this.frames / RATE; }

	/** `end` é o fim do bloco na linha do tempo do vídeo. Devolve quantas amostras de silêncio vêm antes, ou -1 para descartar. */
	place(end, frames) {
		const drift = end - (this.time + frames / RATE);
		if (drift < -this.tolerance) return -1;
		const silence = drift > this.tolerance ? Math.round(drift * RATE) : 0;
		this.frames += silence + frames;
		return silence;
	}
}
