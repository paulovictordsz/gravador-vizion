import { test } from "node:test";
import assert from "node:assert/strict";
import { Downsampler, RATE, SoundClock } from "../app/ui/sound.js";

test("48 kHz para 16 kHz: preserva a voz e corta o que viraria chiado", () => {
	const level = (hertz, channels = 1) => {
		const down = new Downsampler(), out = [];
		for (let b = 0; b < 50; b++) {
			const block = new Float32Array(960 * channels);
			for (let i = 0; i < 960; i++) block.fill(Math.sin((2 * Math.PI * hertz * (b * 960 + i)) / RATE) / 2, i * channels, (i + 1) * channels);
			out.push(...down.push(block, channels));
		}
		assert.equal(out.length, 16_000);
		return Math.max(...out.slice(1000).map(Math.abs)) / 0x7fff;
	};
	assert.ok(Math.abs(level(1000) - 0.5) < 0.02);
	assert.ok(Math.abs(level(3000, 2) - 0.5) < 0.03);
	assert.ok(level(12_000) < 0.02);
});

test("blocos quebrados não perdem amostras", () => {
	const down = new Downsampler();
	let total = 0;
	for (const size of [100, 101, 7, 959, 1, 832, 1000]) total += down.push(new Float32Array(size), 1).length;
	assert.equal(total, 1000);
});

test("uma hora com relógios diferentes: o som continua junto do vídeo", () => {
	const clock = new SoundClock();
	let seed = 7, worst = 0;
	const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
	for (let i = 1; i <= 180_000; i++) {
		const real = i * 0.02 * 1.0002; // o relógio do som atrasa 0,02 %
		const now = real + 0.005 + random() * 0.03 + (i % 9000 === 0 ? 0.6 : 0); // engasgos de 600 ms
		clock.place(clock.wall(i * 0.02, now), 960);
		worst = Math.max(worst, Math.abs(clock.time - real));
	}
	assert.ok(worst < 0.16, `diferença máxima ${worst}`);
});

test("buraco vira silêncio e sobra é descartada", () => {
	const clock = new SoundClock();
	assert.equal(clock.place(0.02, 960), 0);
	assert.equal(clock.place(1.04, 960), 48_000);
	assert.equal(clock.place(0.5, 960), -1);
	assert.ok(Math.abs(clock.time - 1.04) < 1e-9);
});
