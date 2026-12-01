// Dark, tactile sounds by modal synthesis: a muffled strike plus a few low resonances, each decaying
// at its own rate, which is what makes a sound read as a heavy material. Each is rendered sample by
// sample into a buffer ahead of time, so playback starts the instant it is asked for. Heavy sounds
// also feed a dim room, a generated reverb tail.

export type Sound = "keyDown" | "keyUp" | "space" | "send" | "done" | "error" | "on" | "knock" | "crack" | "shatter" | "forget" | "toll" | "tick";

const STORAGE_KEY = "golem:sound";

export let isEnabled = (() => {
	try {
		return localStorage.getItem(STORAGE_KEY) !== "off";
	} catch {
		return true;
	}
})();

/**
 * One resonance: frequency in hertz, decay time constant in seconds, relative amplitude. With `drop`, the
 * pitch falls toward `f × drop` over `dropTime` seconds, which is what makes a short thump sound heavy.
 */
interface Mode {
	readonly f: number;
	readonly decay: number;
	readonly amp: number;
	readonly drop?: number;
	readonly dropTime?: number;
}

/**
 * Debris: many tiny ringing cracks scattered after the strike, thinning out over time. This is what
 * makes a sound read as something breaking rather than something being hit.
 */
interface Grains {
	readonly count: number;
	readonly spreadMs: number;
	readonly fMin: number;
	readonly fMax: number;
	readonly decayMs: number;
	readonly amp: number;
}

/** A burst of noise through a band-pass filter: no pitch, just a colored, damped thud or tick. */
interface Band {
	readonly f: number;
	readonly q: number;
	readonly decay: number;
	readonly amp: number;
}

interface Recipe {
	readonly modes: ReadonlyArray<Mode>;
	readonly bands?: ReadonlyArray<Band>;
	readonly grains?: Grains;
	/** The strike: noise amplitude, decay in milliseconds, and the low-pass cutoff that muffles it. */
	readonly strike: number;
	readonly strikeMs: number;
	readonly strikeCutoff: number;
	readonly gain: number;
	/** How much of the sound feeds the room. */
	readonly room: number;
	/** Pre-rendered variants with slightly shifted pitch, so repeats don't sound identical. */
	readonly variants: number;
}

const RECIPES: Record<Sound, Recipe> = {
	// A Cherry MX Brown going down: a short, low thump whose pitch falls as the keycap bottoms out,
	// the case resonating under it, and only a little damped plastic on top. No high tick, no ring.
	keyDown: {
		modes: [
			{ f: 240, decay: 0.018, amp: 1, drop: 0.5, dropTime: 0.01 },
			{ f: 120, decay: 0.024, amp: 0.55 },
		],
		bands: [
			{ f: 380, q: 1.4, decay: 0.007, amp: 0.35 },
			{ f: 1100, q: 1.2, decay: 0.003, amp: 0.12 },
		],
		strike: 0,
		strikeMs: 1,
		strikeCutoff: 2000,
		gain: 0.17,
		room: 0,
		variants: 5,
	},
	// The same key coming back up: a lighter, shorter knock.
	keyUp: {
		modes: [{ f: 330, decay: 0.008, amp: 0.8, drop: 0.7, dropTime: 0.006 }],
		bands: [{ f: 900, q: 1.2, decay: 0.003, amp: 0.2 }],
		strike: 0,
		strikeMs: 1,
		strikeCutoff: 2000,
		gain: 0.06,
		room: 0,
		variants: 5,
	},
	// The space bar: a deeper, longer thump on stabilizers.
	space: {
		modes: [
			{ f: 170, decay: 0.026, amp: 1, drop: 0.55, dropTime: 0.014 },
			{ f: 95, decay: 0.032, amp: 0.6 },
		],
		bands: [{ f: 300, q: 1.2, decay: 0.01, amp: 0.35 }],
		strike: 0,
		strikeMs: 1,
		strikeCutoff: 2000,
		gain: 0.2,
		room: 0,
		variants: 3,
	},
	// A heavy key bottoming out.
	send: {
		modes: [
			{ f: 95, decay: 0.09, amp: 1 },
			{ f: 190, decay: 0.05, amp: 0.5 },
			{ f: 1200, decay: 0.006, amp: 0.2 },
		],
		strike: 0.6,
		strikeMs: 1.2,
		strikeCutoff: 2500,
		gain: 0.3,
		room: 0.15,
		variants: 1,
	},
	// A hollow, low stone resonance.
	done: {
		modes: [
			{ f: 220, decay: 0.14, amp: 0.8 },
			{ f: 330, decay: 0.09, amp: 0.45 },
			{ f: 495, decay: 0.05, amp: 0.25 },
		],
		strike: 0.3,
		strikeMs: 1.5,
		strikeCutoff: 1500,
		gain: 0.16,
		room: 0.35,
		variants: 1,
	},
	// A deep, dead drop.
	error: {
		modes: [
			{ f: 45, decay: 0.5, amp: 1 },
			{ f: 70, decay: 0.3, amp: 0.6 },
		],
		strike: 0.4,
		strikeMs: 3,
		strikeCutoff: 600,
		gain: 0.3,
		room: 0.4,
		variants: 1,
	},
	on: {
		modes: [
			{ f: 900, decay: 0.008, amp: 0.5 },
			{ f: 300, decay: 0.015, amp: 0.4 },
		],
		strike: 0.5,
		strikeMs: 0.8,
		strikeCutoff: 3000,
		gain: 0.1,
		room: 0,
		variants: 1,
	},
	// A palm on heavy stone.
	knock: {
		modes: [
			{ f: 58, decay: 0.35, amp: 1 },
			{ f: 87, decay: 0.25, amp: 0.7 },
			{ f: 141, decay: 0.12, amp: 0.5 },
			{ f: 310, decay: 0.05, amp: 0.25 },
		],
		strike: 0.5,
		strikeMs: 1.5,
		strikeCutoff: 900,
		gain: 0.4,
		room: 0.3,
		variants: 3,
	},
	// A sharp crack with a little debris: the line breaking.
	crack: {
		modes: [
			{ f: 120, decay: 0.08, amp: 0.8 },
			{ f: 340, decay: 0.03, amp: 0.4 },
		],
		grains: { count: 18, spreadMs: 140, fMin: 1800, fMax: 6500, decayMs: 4, amp: 0.55 },
		strike: 0.9,
		strikeMs: 2,
		strikeCutoff: 6000,
		gain: 0.32,
		room: 0.3,
		variants: 2,
	},
	// Stone giving way: a deep boom under a long, thinning crumble of fragments.
	shatter: {
		modes: [
			{ f: 42, decay: 0.6, amp: 1 },
			{ f: 63, decay: 0.45, amp: 0.7 },
			{ f: 97, decay: 0.25, amp: 0.4 },
		],
		grains: { count: 70, spreadMs: 650, fMin: 900, fMax: 7000, decayMs: 6, amp: 0.6 },
		strike: 1.2,
		strikeMs: 8,
		strikeCutoff: 5000,
		gain: 0.45,
		room: 0.45,
		variants: 1,
	},
	// A deep bronze bell, far off: the partials of a real bell (hum, prime, tierce, quint, nominal).
	toll: {
		modes: [
			{ f: 49, decay: 2.2, amp: 0.7 },
			{ f: 98, decay: 1.6, amp: 1 },
			{ f: 117.6, decay: 1.3, amp: 0.55 },
			{ f: 147, decay: 1, amp: 0.35 },
			{ f: 196, decay: 0.9, amp: 0.45 },
			{ f: 294, decay: 0.5, amp: 0.2 },
			{ f: 392, decay: 0.4, amp: 0.12 },
		],
		strike: 0.25,
		strikeMs: 4,
		strikeCutoff: 1800,
		gain: 0.16,
		room: 0.45,
		variants: 1,
	},
	// A clock's tick: a small, dry wooden knock.
	tick: {
		modes: [
			{ f: 2300, decay: 0.004, amp: 0.6 },
			{ f: 1150, decay: 0.007, amp: 0.5 },
		],
		bands: [{ f: 1800, q: 1.5, decay: 0.002, amp: 0.3 }],
		strike: 0,
		strikeMs: 1,
		strikeCutoff: 3000,
		gain: 0.07,
		room: 0.25,
		variants: 4,
	},
	// Something hollow sinking away.
	forget: {
		modes: [
			{ f: 82, decay: 0.9, amp: 1 },
			{ f: 123, decay: 0.7, amp: 0.6 },
			{ f: 164, decay: 0.45, amp: 0.35 },
		],
		strike: 0.15,
		strikeMs: 20,
		strikeCutoff: 300,
		gain: 0.25,
		room: 0.7,
		variants: 1,
	},
};

let context: AudioContext | undefined;
let room: ConvolverNode | undefined;
const buffers = new Map<Sound, ReadonlyArray<AudioBuffer>>();
let hum: { readonly gain: GainNode; readonly stop: () => void } | undefined;

/** Renders a recipe into a buffer: summed damped sines plus a muffled noise strike, peak-normalized to `gain`. */
const render = (ctx: AudioContext, recipe: Recipe, pitch: number) => {
	const rate = ctx.sampleRate;
	const longest = Math.max(0, ...recipe.modes.map((mode) => mode.decay), ...(recipe.bands ?? []).map((band) => band.decay));
	const seconds = Math.min(7, Math.max(longest * 7, (recipe.grains?.spreadMs ?? 0) / 1000 + 0.05, 0.03));
	const buffer = ctx.createBuffer(1, Math.ceil(rate * seconds), rate);
	const samples = buffer.getChannelData(0);
	const strikeDecay = recipe.strikeMs / 1000;
	// One-pole low-pass coefficient for the strike noise.
	const smoothing = Math.exp((-2 * Math.PI * recipe.strikeCutoff) / rate);
	const phases = recipe.modes.map(() => Math.random() * Math.PI * 2);
	// Grain onsets cluster early and thin out (an exponential spread), each with its own pitch and loudness.
	const grains = Array.from({ length: recipe.grains?.count ?? 0 }, () => {
		const g = recipe.grains as Grains;
		return {
			at: (-Math.log(1 - Math.random() * 0.98) / 3) * (g.spreadMs / 1000),
			f: g.fMin * (g.fMax / g.fMin) ** Math.random(),
			decay: (g.decayMs / 1000) * (0.5 + Math.random()),
			amp: g.amp * (0.3 + Math.random() * 0.7),
		};
	});
	const bands = (recipe.bands ?? []).map((band) => {
		const w = (2 * Math.PI * band.f * pitch) / rate;
		const alpha = Math.sin(w) / (2 * band.q);
		const a0 = 1 + alpha;
		return { band, b0: alpha / a0, b2: -alpha / a0, a1: (-2 * Math.cos(w)) / a0, a2: (1 - alpha) / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
	});
	let noise = 0;
	let peak = 0;
	for (let i = 0; i < samples.length; i++) {
		const t = i / rate;
		noise = (1 - smoothing) * (Math.random() * 2 - 1) + smoothing * noise;
		let value = recipe.strike * noise * Math.exp(-t / strikeDecay);
		recipe.modes.forEach((mode, m) => {
			const f = mode.f * pitch;
			const drop = mode.drop ?? 1;
			const tau = mode.dropTime ?? 1;
			// The phase of a frequency falling from f to f×drop with time constant tau.
			const phase = 2 * Math.PI * f * (drop * t + (1 - drop) * tau * (1 - Math.exp(-t / tau)));
			value += mode.amp * Math.exp(-t / mode.decay) * Math.sin(phase + (phases[m] ?? 0));
		});
		for (const f of bands) {
			const x = Math.random() * 2 - 1;
			const y = f.b0 * x + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2;
			f.x2 = f.x1;
			f.x1 = x;
			f.y2 = f.y1;
			f.y1 = y;
			value += f.band.amp * y * Math.exp(-t / f.band.decay);
		}
		for (const grain of grains) {
			const local = t - grain.at;
			if (local < 0 || local > grain.decay * 6) continue;
			value += grain.amp * Math.exp(-local / grain.decay) * (Math.sin(2 * Math.PI * grain.f * local) + 0.5 * (Math.random() * 2 - 1));
		}
		// A 0.3 ms fade-in removes the step at sample zero without softening the strike.
		value *= Math.min(1, t / 0.0003);
		samples[i] = value;
		peak = Math.max(peak, Math.abs(value));
	}
	for (let i = 0; i < samples.length; i++) samples[i] = ((samples[i] ?? 0) / peak) * recipe.gain;
	return buffer;
};

/** A dim room: 1.4 seconds of decaying, darkened stereo noise as a reverb impulse. */
const makeRoom = (ctx: AudioContext) => {
	const length = Math.ceil(ctx.sampleRate * 1.4);
	const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
	for (let channel = 0; channel < 2; channel++) {
		const samples = impulse.getChannelData(channel);
		let smoothed = 0;
		for (let i = 0; i < length; i++) {
			smoothed = 0.12 * (Math.random() * 2 - 1) + 0.88 * smoothed;
			samples[i] = smoothed * Math.exp((-4 * i) / length);
		}
	}
	const convolver = ctx.createConvolver();
	convolver.buffer = impulse;
	convolver.connect(ctx.destination);
	return convolver;
};

/** Creates the audio context, the room and every sound ahead of time, so the first sound has no delay. */
export const warm = () => {
	try {
		context ??= new AudioContext({ latencyHint: "interactive" });
		if (context.state === "suspended") void context.resume();
		room ??= makeRoom(context);
		for (const sound of Object.keys(RECIPES) as Array<Sound>) {
			if (buffers.has(sound)) continue;
			const recipe = RECIPES[sound];
			const pitches = Array.from({ length: recipe.variants }, (_, i) => (recipe.variants === 1 ? 1 : 0.95 + (0.1 * i) / (recipe.variants - 1)));
			buffers.set(sound, pitches.map((pitch) => render(context as AudioContext, recipe, pitch)));
		}
		return context;
	} catch {
		return undefined;
	}
};

/**
 * Plays a sound now if the browser allows sound before any interaction; otherwise on the first click or
 * key press, if that comes within `withinMs`. Browsers block audio until a person interacts with the
 * page, except on sites they have engaged with a lot or allowed sound on.
 */
export const playAsSoonAsAllowed = (sound: Sound, withinMs: number) => {
	if (!isEnabled) return;
	const ctx = warm();
	if (ctx === undefined) return;
	const deadline = performance.now() + withinMs;
	let isDone = false;
	// Plays at most once, and never after the deadline: a bell long after the moment would feel broken.
	const tryNow = () => {
		if (isDone || ctx.state !== "running" || performance.now() > deadline) return;
		isDone = true;
		play(sound);
	};
	// resume() settles at once when allowed, and stays pending while the page has had no interaction.
	void ctx.resume().then(tryNow);
	setTimeout(() => {
		if (ctx.state === "running") return;
		const onFirst = () => {
			removeEventListener("pointerdown", onFirst, true);
			removeEventListener("keydown", onFirst, true);
			void ctx.resume().then(tryNow);
		};
		addEventListener("pointerdown", onFirst, true);
		addEventListener("keydown", onFirst, true);
	}, 150);
};

export const play = (sound: Sound) => {
	if (!isEnabled) return;
	const ctx = warm();
	const variants = buffers.get(sound);
	if (ctx === undefined || variants === undefined) return;
	const source = ctx.createBufferSource();
	source.buffer = variants[Math.floor(Math.random() * variants.length)] ?? null;
	source.connect(ctx.destination);
	const recipe = RECIPES[sound];
	if (recipe.room > 0 && room !== undefined) {
		const send = ctx.createGain();
		send.gain.value = recipe.room;
		source.connect(send).connect(room);
	}
	source.start();
};

const reversed = new Map<Sound, AudioBuffer>();

/**
 * Plays a sound backwards so that it ends `endInSeconds` from now, as if time were running in reverse.
 * If that leaves too little time, the start of the reversed sound is skipped.
 */
export const playReversed = (sound: Sound, endInSeconds: number, volume = 1) => {
	if (!isEnabled) return;
	const ctx = warm();
	const forward = buffers.get(sound)?.[0];
	if (ctx === undefined || forward === undefined) return;
	let buffer = reversed.get(sound);
	if (buffer === undefined) {
		buffer = ctx.createBuffer(forward.numberOfChannels, forward.length, forward.sampleRate);
		for (let channel = 0; channel < forward.numberOfChannels; channel++) {
			buffer.getChannelData(channel).set([...forward.getChannelData(channel)].reverse());
		}
		reversed.set(sound, buffer);
	}
	const source = ctx.createBufferSource();
	const level = ctx.createGain();
	level.gain.value = volume;
	source.buffer = buffer;
	source.connect(level).connect(ctx.destination);
	const recipe = RECIPES[sound];
	if (recipe.room > 0 && room !== undefined) {
		const send = ctx.createGain();
		send.gain.value = recipe.room * volume;
		source.connect(send).connect(room);
	}
	const startIn = endInSeconds - buffer.duration;
	if (startIn >= 0) source.start(ctx.currentTime + startIn);
	else source.start(ctx.currentTime, -startIn);
};

/**
 * Swells a low hum while the golem writes, and lets it fade when it stops: looped noise through a
 * low-pass filter whose cutoff drifts slowly, so it breathes.
 */
export const setHum = (isOn: boolean) => {
	try {
		if (isOn && isEnabled && hum === undefined) {
			const ctx = warm();
			if (ctx === undefined) return;
			const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
			const samples = noise.getChannelData(0);
			for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
			const source = ctx.createBufferSource();
			const filter = ctx.createBiquadFilter();
			const drift = ctx.createOscillator();
			const driftDepth = ctx.createGain();
			const gain = ctx.createGain();
			source.buffer = noise;
			source.loop = true;
			filter.type = "lowpass";
			filter.frequency.value = 120;
			filter.Q.value = 5;
			drift.frequency.value = 0.18;
			driftDepth.gain.value = 40;
			drift.connect(driftDepth).connect(filter.frequency);
			gain.gain.setValueAtTime(0.0001, ctx.currentTime);
			gain.gain.exponentialRampToValueAtTime(0.1, ctx.currentTime + 1.2);
			source.connect(filter).connect(gain).connect(ctx.destination);
			source.start();
			drift.start();
			hum = {
				gain,
				stop: () => {
					source.stop(ctx.currentTime + 1.6);
					drift.stop(ctx.currentTime + 1.6);
				},
			};
		} else if (!isOn && hum !== undefined) {
			const { gain, stop } = hum;
			const ctx = gain.context;
			gain.gain.cancelScheduledValues(ctx.currentTime);
			gain.gain.setValueAtTime(Math.max(gain.gain.value, 0.0001), ctx.currentTime);
			gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 1.5);
			stop();
			hum = undefined;
		}
	} catch {
		hum = undefined;
	}
};

export const setEnabled = (enabled: boolean) => {
	isEnabled = enabled;
	if (!enabled) setHum(false);
	try {
		localStorage.setItem(STORAGE_KEY, enabled ? "on" : "off");
	} catch {}
};
