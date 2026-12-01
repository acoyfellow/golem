// The golem breaking the page, then time running backwards to mend it.
//
// The thread and the input are each painted, with pretext laying out their text exactly as the DOM does,
// onto one pane of "glass". The mask falls under gravity. Where it strikes a pane, cracks race outward
// from the point of impact, radial lines and rings like a struck window, and the pane falls apart along
// them into wedges that tumble and catch the light. At the input the mask itself splits. Every frame is
// recorded, so mending is the same motion played in reverse.
import { layoutWithLines, prepareWithSegments } from "@chenglou/pretext";
import * as Sound from "./sound.ts";

/** Gravity in pixels per second squared. */
const GRAVITY = 2600;
/** How long the pieces fall, when mending begins, and how long mending takes, in milliseconds. */
const FALL_MS = 1900;
/** How long the dark lasts after the pieces fall, before dawn. */
const DARK_MS = 1300;
const MEND_MS = 4200;
/** How long cracks take to spread before a pane gives way. */
const CRACK_MS = 150;

interface Pane {
	readonly canvas: HTMLCanvasElement;
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
	/** Where the pane is struck: the top of its first text, or its top edge. */
	readonly strikeAt: number;
	readonly isInput: boolean;
	readonly isMask: boolean;
	/** Filled when it is struck. */
	crack: { readonly x: number; readonly y: number; readonly rays: ReadonlyArray<ReadonlyArray<readonly [number, number]>> } | null;
	struckAt: number;
	first: number;
	count: number;
}

interface Piece {
	readonly pane: number;
	readonly cx: number;
	readonly cy: number;
	readonly poly: ReadonlyArray<number>;
	readonly tint: number;
	/** Whether the wedge carries any text or paint. Empty glass is not drawn once it breaks. */
	readonly hasInk: boolean;
	x: number;
	y: number;
	r: number;
	flip: number;
	vx: number;
	vy: number;
	vr: number;
	vflip: number;
}

/** One recorded frame: the mask's drop, each pane's crack progress (0 whole, 0..1 cracking, 2 broken), and every piece's pose. */
interface Frame {
	readonly maskY: number;
	readonly state: Float32Array;
	readonly pose: Float32Array;
}

const random = (min: number, max: number) => min + Math.random() * (max - min);
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));

const measurer = document.createElement("canvas").getContext("2d");
const measure = (text: string, font: string) => {
	if (measurer === null) return 0;
	measurer.font = font;
	return measurer.measureText(text).width;
};

/** Paints `el`'s text into `ctx` at (`dx`, `dy`), laid out by pretext to match the DOM. */
const paintText = (ctx: CanvasRenderingContext2D, el: HTMLElement, dx: number, dy: number) => {
	const rect = el.getBoundingClientRect();
	const style = getComputedStyle(el);
	const isField = el instanceof HTMLTextAreaElement;
	const text = isField ? el.value || el.placeholder : el.textContent ?? "";
	const before = getComputedStyle(el, "::before");
	const prefix = before.content.startsWith('"') ? (JSON.parse(before.content) as string) : "";
	const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
	const lineHeight = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.5;
	const padLeft = Number.parseFloat(style.paddingLeft);
	const padTop = Number.parseFloat(style.paddingTop);
	const contentWidth = rect.width - padLeft - Number.parseFloat(style.paddingRight);
	const prefixWidth = prefix === "" ? 0 : measure(prefix, font);
	const prepared = prepareWithSegments(text, font, {
		whiteSpace: style.whiteSpace.startsWith("pre") ? "pre-wrap" : "normal",
		letterSpacing: Number.parseFloat(style.letterSpacing) || 0,
	});
	const { lines } = layoutWithLines(prepared, Math.max(1, contentWidth - prefixWidth), lineHeight);
	ctx.save();
	ctx.translate(dx, dy);
	if (style.backgroundColor !== "rgba(0, 0, 0, 0)") {
		ctx.fillStyle = style.backgroundColor;
		ctx.fillRect(0, 0, rect.width, rect.height);
	}
	if (Number.parseFloat(style.borderTopWidth) > 0) {
		ctx.strokeStyle = style.borderTopColor;
		ctx.strokeRect(0.5, 0.5, rect.width - 1, rect.height - 1);
	}
	ctx.font = font;
	ctx.textBaseline = "middle";
	// Canvas text renders a touch heavier than the page's grayscale antialiasing; this evens it out.
	ctx.globalAlpha = 0.86;
	const color = isField && el.value === "" ? getComputedStyle(el, "::placeholder").color : style.color;
	lines.forEach((line, index) => {
		const x = style.textAlign === "center" ? padLeft + (contentWidth - line.width) / 2 : padLeft;
		const y = padTop + index * lineHeight + lineHeight / 2;
		if (index === 0 && prefix !== "") {
			ctx.fillStyle = before.color;
			ctx.fillText(prefix, x, y);
		}
		ctx.fillStyle = color;
		ctx.fillText(line.text, x + (index === 0 ? prefixWidth : 0), y);
	});
	ctx.restore();
};

/** Paints the mask as it looks now: face, scar, pupils and the inscription. */
const paintMask = (ctx: CanvasRenderingContext2D, mask: HTMLElement, rect: DOMRect) => {
	ctx.imageSmoothingEnabled = false;
	for (const image of mask.querySelectorAll<HTMLImageElement>("img")) ctx.drawImage(image, 0, 0, rect.width, rect.height);
	for (const pupil of mask.querySelectorAll<HTMLElement>(".pupil")) {
		const box = pupil.getBoundingClientRect();
		ctx.fillStyle = getComputedStyle(pupil).backgroundColor;
		ctx.fillRect(box.left - rect.left, box.top - rect.top, box.width, box.height);
	}
	const emet = mask.querySelector<HTMLElement>(".emet");
	if (emet !== null) {
		const box = emet.getBoundingClientRect();
		const style = getComputedStyle(emet);
		ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
		ctx.fillStyle = style.color;
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.fillText(emet.textContent ?? "", box.left - rect.left + box.width / 2, box.top - rect.top + box.height / 2);
	}
};

/**
 * A fracture pattern around (x, y) covering a w×h pane: jittered rays out from the impact, crossed by
 * rings that widen with distance. Returns the rays (for drawing cracks) and the wedge shards between them.
 */
const fracture = (w: number, h: number, x: number, y: number) => {
	const reach = Math.hypot(Math.max(x, w - x), Math.max(y, h - y)) + 20;
	const rayCount = 11 + Math.floor(Math.random() * 4);
	const angles = Array.from({ length: rayCount }, (_, i) => ((i + random(-0.3, 0.3)) / rayCount) * Math.PI * 2);
	const radii = [0];
	for (let r = random(10, 16); r < reach; r *= random(1.6, 2)) radii.push(r);
	radii.push(reach);
	const rays = angles.map((angle) =>
		radii.map((r, k) => {
			const bend = k === 0 ? 0 : random(-0.12, 0.12);
			return [x + Math.cos(angle + bend) * r, y + Math.sin(angle + bend) * r] as const;
		}),
	);
	const shards: Array<ReadonlyArray<readonly [number, number]>> = [];
	for (let i = 0; i < rayCount; i++) {
		const a = rays[i];
		const b = rays[(i + 1) % rayCount];
		if (a === undefined || b === undefined) continue;
		for (let k = 0; k < radii.length - 1; k++) {
			const quad = [a[k], a[k + 1], b[k + 1], b[k]].filter((p): p is readonly [number, number] => p !== undefined);
			const xs = quad.map(([px]) => px);
			const ys = quad.map(([, py]) => py);
			// Skip wedges that miss the pane entirely.
			if (Math.max(...xs) < 0 || Math.min(...xs) > w || Math.max(...ys) < 0 || Math.min(...ys) > h) continue;
			shards.push(quad);
		}
	}
	return { rays, shards };
};

let active: { readonly cleanup: () => void } | undefined;

/**
 * Breaks the page, waits on `atDawn` while it lies in pieces (the app resets the conversation and shows
 * the dawn card), then mends it. The conversation's glass stays broken: time has gone back to before it.
 * Resolves when the page is whole again.
 */
export const run = async (atDawn: () => Promise<void>) => {
	active?.cleanup();
	const mask = document.querySelector<HTMLElement>(".mask");
	const composer = document.querySelector<HTMLElement>(".composer");
	const scroll = document.querySelector<HTMLElement>(".scroll");
	if (mask === null || composer === null || scroll === null) return;

	const dpr = devicePixelRatio || 1;
	const overlay = document.createElement("canvas");
	Object.assign(overlay.style, { position: "fixed", inset: "0", width: "100vw", height: "100vh", pointerEvents: "none", zIndex: "4" });
	overlay.width = innerWidth * dpr;
	overlay.height = innerHeight * dpr;
	document.body.append(overlay);
	const ctx = overlay.getContext("2d");
	if (ctx === null) return;

	const panes: Array<Pane> = [];
	const pieces: Array<Piece> = [];
	const hidden: Array<HTMLElement> = [];
	const addPane = (rect: DOMRect, paint: (c: CanvasRenderingContext2D) => void, strikeAt: number, flags: { isInput: boolean; isMask: boolean }) => {
		const canvas = document.createElement("canvas");
		canvas.width = Math.ceil(rect.width * dpr);
		canvas.height = Math.ceil(rect.height * dpr);
		const local = canvas.getContext("2d");
		if (local === null) return;
		local.scale(dpr, dpr);
		paint(local);
		panes.push({ canvas, left: rect.left, top: rect.top, width: rect.width, height: rect.height, strikeAt, ...flags, crack: null, struckAt: 0, first: 0, count: 0 });
	};
	const hide = (el: HTMLElement) => {
		el.style.visibility = "hidden";
		hidden.push(el);
	};

	// The thread pane: everything visible in the conversation, with the thread's own top fade.
	const scrollRect = scroll.getBoundingClientRect();
	const texts = [...scroll.querySelectorAll<HTMLElement>(".listening, .turn[data-role='user'] .text, .turn[data-role='assistant'] .text > span:not(.cursor), .code, .stats, .error")].filter((el) => {
		const r = el.getBoundingClientRect();
		return r.bottom > scrollRect.top && r.top < scrollRect.bottom && r.width > 0;
	});
	if (texts.length > 0) {
		const strikeAt = Math.max(scrollRect.top, Math.min(...texts.map((el) => el.getBoundingClientRect().top)));
		addPane(scrollRect, (c) => {
			for (const el of texts) {
				const r = el.getBoundingClientRect();
				paintText(c, el, r.left - scrollRect.left, r.top - scrollRect.top);
			}
			const fade = c.createLinearGradient(0, 0, 0, 40);
			fade.addColorStop(0, "rgba(0, 0, 0, 0)");
			fade.addColorStop(1, "rgba(0, 0, 0, 1)");
			c.globalCompositeOperation = "destination-in";
			c.fillStyle = fade;
			c.fillRect(0, 0, scrollRect.width, scrollRect.height);
		}, strikeAt, { isInput: false, isMask: false });
		hide(scroll);
	}

	// The input pane: the rule, the field and "send", as one sheet.
	const composerRect = composer.getBoundingClientRect();
	addPane(composerRect, (c) => {
		const rule = composer.querySelector<HTMLElement>(".rule");
		if (rule !== null) {
			const r = rule.getBoundingClientRect();
			c.fillStyle = getComputedStyle(rule.querySelector("span") ?? rule).backgroundColor;
			c.fillRect(r.left - composerRect.left, r.top - composerRect.top, r.width, 1);
		}
		for (const el of composer.querySelectorAll<HTMLElement>("textarea, .send")) {
			const r = el.getBoundingClientRect();
			paintText(c, el, r.left - composerRect.left, r.top - composerRect.top);
		}
	}, composerRect.top, { isInput: true, isMask: false });
	hide(composer);

	const start = mask.getBoundingClientRect();
	addPane(start, (c) => paintMask(c, mask, start), Number.POSITIVE_INFINITY, { isInput: false, isMask: true });
	const maskPane = panes.length - 1;

	// What does not break fades.
	const fades = [...document.querySelectorAll<HTMLElement>(".top, .bottom")].map((el) =>
		el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 500, delay: 700, fill: "forwards" }),
	);

	const frames: Array<Frame> = [];
	let maskY = 0;
	let maskV = -330;

	/** Cuts a struck pane along its fracture and sends the wedges flying from the impact. */
	const strike = (index: number, x: number, y: number, power: number, now: number) => {
		const pane = panes[index];
		if (pane === undefined || pane.crack !== null) return;
		const local = fracture(pane.width, pane.height, x - pane.left, y - pane.top);
		pane.crack = { x: x - pane.left, y: y - pane.top, rays: local.rays };
		pane.struckAt = now;
		pane.first = pieces.length;
		const ink = pane.canvas.getContext("2d")?.getImageData(0, 0, pane.canvas.width, pane.canvas.height).data;
		const inked = (quad: ReadonlyArray<readonly [number, number]>) => {
			if (ink === undefined) return true;
			const xs = quad.map(([px]) => px);
			const ys = quad.map(([, py]) => py);
			const [x0, x1, y0, y1] = [Math.max(0, Math.min(...xs)), Math.min(pane.width, Math.max(...xs)), Math.max(0, Math.min(...ys)), Math.min(pane.height, Math.max(...ys))];
			for (let sy = y0; sy < y1; sy += 3) {
				for (let sx = x0; sx < x1; sx += 3) {
					if ((ink[(Math.floor(sy * dpr) * pane.canvas.width + Math.floor(sx * dpr)) * 4 + 3] ?? 0) > 24) return true;
				}
			}
			return false;
		};
		for (const quad of local.shards) {
			const cx = quad.reduce((sum, [px]) => sum + px, 0) / quad.length;
			const cy = quad.reduce((sum, [, py]) => sum + py, 0) / quad.length;
			const dx = cx - pane.crack.x;
			const dy = cy - pane.crack.y;
			const distance = Math.max(1, Math.hypot(dx, dy));
			const speed = power * Math.exp(-distance / 280) + 60;
			pieces.push({
				pane: index,
				cx,
				cy,
				poly: quad.flatMap(([px, py]) => [px - cx, py - cy]),
				tint: random(-0.18, 0.12),
				hasInk: inked(quad),
				x: 0,
				y: pane.isMask ? maskY : 0,
				r: 0,
				flip: 0,
				vx: (dx / distance) * speed + random(-40, 40),
				vy: (dy / distance) * speed * 0.55 - random(120, 320),
				vr: random(-5, 5),
				vflip: random(-9, 9),
			});
		}
		pane.count = pieces.length - pane.first;
	};

	/** 0: whole; between 0 and 1: cracks spreading; 2: in pieces. */
	const progress = (pane: Pane, now: number) => (pane.crack === null ? 0 : now - pane.struckAt < CRACK_MS ? Math.max(0.001, (now - pane.struckAt) / CRACK_MS) : 2);

	/** Panes that are not put back: after dawn, the old conversation never happened. */
	const forgotten = new Set<number>();
	const draw = (state: Float32Array, pose: Float32Array, dropNow: number, jitter: number, alpha = 1, clear = true) => {
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		if (clear) ctx.clearRect(0, 0, innerWidth, innerHeight);
		ctx.globalAlpha = alpha;
		panes.forEach((pane, index) => {
			if (forgotten.has(index)) return;
			const s = state[index] ?? 0;
			if (pane.isMask && s < 2) {
				// Afterimages leave the whole mask alone; only the real frame moves it.
				if (alpha < 1) return;
				mask.style.transform = `translate3d(0, ${dropNow}px, 0)`;
				mask.style.visibility = "";
				return;
			}
			if (pane.isMask) mask.style.visibility = "hidden";
			if (s < 2) {
				ctx.drawImage(pane.canvas, pane.left, pane.top, pane.width, pane.height);
				if (s > 0 && pane.crack !== null) {
					// The cracks, spreading outward from the impact.
					ctx.save();
					ctx.translate(pane.left, pane.top);
					ctx.strokeStyle = `rgba(235, 228, 210, ${0.5 * (1 - s * 0.4)})`;
					ctx.lineWidth = 1;
					ctx.beginPath();
					for (const ray of pane.crack.rays) {
						const reach = Math.max(1, Math.floor(ray.length * s));
						ray.slice(0, reach + 1).forEach(([px, py], k) => (k === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
					}
					ctx.stroke();
					ctx.restore();
				}
				return;
			}
			for (let p = pane.first; p < pane.first + pane.count; p++) {
				const piece = pieces[p];
				if (piece === undefined || !piece.hasInk) continue;
				const x = pose[p * 4] ?? 0;
				const y = pose[p * 4 + 1] ?? 0;
				const r = pose[p * 4 + 2] ?? 0;
				const flip = pose[p * 4 + 3] ?? 0;
				ctx.save();
				ctx.translate(pane.left + piece.cx + x + random(-jitter, jitter), pane.top + piece.cy + y + random(-jitter, jitter));
				ctx.rotate(r);
				// Tumbling: squash along one axis as the wedge turns over.
				ctx.scale(Math.max(0.08, Math.abs(Math.cos(flip))), 1);
				ctx.beginPath();
				for (let v = 0; v < piece.poly.length; v += 2) {
					if (v === 0) ctx.moveTo(piece.poly[v] ?? 0, piece.poly[v + 1] ?? 0);
					else ctx.lineTo(piece.poly[v] ?? 0, piece.poly[v + 1] ?? 0);
				}
				ctx.closePath();
				ctx.save();
				ctx.clip();
				ctx.drawImage(pane.canvas, -piece.cx, -piece.cy, pane.width, pane.height);
				// Each wedge catches a little more or less light, and darkens as it turns away.
				const light = piece.tint - (1 - Math.abs(Math.cos(flip))) * 0.35;
				ctx.fillStyle = light >= 0 ? `rgba(255, 248, 230, ${light * 0.25})` : `rgba(0, 0, 0, ${-light})`;
				ctx.fill();
				ctx.restore();
				// A glint along the broken edge.
				ctx.strokeStyle = `rgba(240, 232, 214, ${0.12 + Math.abs(Math.sin(flip)) * 0.25})`;
				ctx.lineWidth = 0.75;
				ctx.stroke();
				ctx.restore();
			}
		});
	};

	const snapshot = (now: number) => {
		const state = new Float32Array(panes.length);
		panes.forEach((pane, index) => (state[index] = progress(pane, now)));
		const pose = new Float32Array(pieces.length * 4);
		pieces.forEach((piece, p) => {
			pose[p * 4] = piece.x;
			pose[p * 4 + 1] = piece.y;
			pose[p * 4 + 2] = piece.r;
			pose[p * 4 + 3] = piece.flip;
		});
		return { maskY, state, pose };
	};

	const cleanup = () => {
		for (const fade of fades) fade.cancel();
		for (const el of hidden) el.style.visibility = "";
		mask.style.transform = "";
		mask.style.visibility = "";
		overlay.remove();
		active = undefined;
	};
	active = { cleanup };

	// Show the painted copy in the same frame the DOM is hidden, so nothing blinks.
	const first = snapshot(performance.now());
	draw(first.state, first.pose, 0, 0);

	// The tremble before it lets go.
	await mask.animate(
		Array.from({ length: 13 }, (_, i) => ({ translate: `${i === 12 ? 0 : Math.sin(i * 2.3) * 2.5}px ${-i * 0.5}px` })),
		{ duration: 420, easing: "linear" },
	).finished;
	if (active?.cleanup !== cleanup) return;

	// The fall, recorded frame by frame.
	const began = performance.now();
	let last = began;
	let hits = 0;
	while (performance.now() - began < FALL_MS) {
		const now = await nextFrame();
		const dt = Math.min(0.033, (now - last) / 1000);
		last = now;
		const maskWhole = panes[maskPane]?.crack === null;
		if (maskWhole) {
			maskV += GRAVITY * dt;
			maskY += maskV * dt;
			const bottom = start.bottom + maskY;
			const impactX = start.left + start.width / 2;
			panes.forEach((pane, index) => {
				if (pane.isMask || pane.isInput || pane.crack !== null || bottom < pane.strikeAt + 4) return;
				strike(index, impactX, bottom - 6, 950, now);
				Sound.play("crack");
				// It is thrown back up a little, then falls through.
				maskV = hits === 0 ? -maskV * 0.32 : maskV * 0.8;
				hits += 1;
			});
			const input = panes.find((pane) => pane.isInput);
			if (input !== undefined && bottom >= input.strikeAt + 4) {
				Sound.play("shatter");
				strike(panes.indexOf(input), impactX, input.strikeAt + 8, 1100, now);
				strike(maskPane, start.left + start.width / 2, start.top + maskY + start.height * 0.6, 1150, now - CRACK_MS);
			}
		}
		for (const piece of pieces) {
			const pane = panes[piece.pane];
			if (pane === undefined || now - pane.struckAt < CRACK_MS) continue;
			piece.vy += GRAVITY * dt;
			piece.x += piece.vx * dt;
			piece.y += piece.vy * dt;
			piece.r += piece.vr * dt;
			piece.flip += piece.vflip * dt;
		}
		const frame = snapshot(now);
		frames.push(frame);
		draw(frame.state, frame.pose, maskY, 0);
	}
	if (active?.cleanup !== cleanup) return;

	// Darkness, then dawn: the app resets the conversation and shows the dawn card while it lies in pieces.
	await wait(DARK_MS);
	if (active?.cleanup !== cleanup) return;
	await atDawn();
	if (active?.cleanup !== cleanup) return;
	panes.forEach((pane, index) => {
		if (!pane.isMask && !pane.isInput) forgotten.add(index);
	});
	const splitFrame = frames.findIndex((frame) => (frame.state[maskPane] ?? 0) >= 2);
	const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
	// The reversed crumble ends as the mask reforms.
	const reformAt = (() => {
		const target = splitFrame < 0 ? 0 : splitFrame / Math.max(1, frames.length - 1);
		for (let t = 0; t <= 1; t += 0.01) if (1 - ease(t) <= target) return t * (MEND_MS / 1000);
		return MEND_MS / 1000;
	})();
	// Softer than the break itself: mending should feel like a held breath, not another crash.
	// Softer than the break itself: mending should feel like a held breath, not another crash.
	Sound.playReversed("shatter", reformAt, 0.25);
	for (const fade of fades) fade.reverse();
	const mendStart = performance.now();
	const fullPose = new Float32Array(pieces.length * 4);
	const trail: Array<number> = [];
	let lastTick = 0;
	while (true) {
		const now = await nextFrame();
		if (active?.cleanup !== cleanup) return;
		const t = Math.min(1, (now - mendStart) / MEND_MS);
		const index = Math.round((1 - ease(t)) * (frames.length - 1));
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, innerWidth, innerHeight);
		const presence = Math.sin(Math.PI * t);
		// Afterimages: the last few poses, fainter the older they are.
		trail.unshift(index);
		trail.length = Math.min(trail.length, 4);
		for (let g = trail.length - 1; g >= 1; g--) {
			const ghost = frames[trail[g] ?? 0];
			if (ghost === undefined) continue;
			fullPose.fill(0);
			fullPose.set(ghost.pose);
			draw(ghost.state, fullPose, ghost.maskY, 0, 0.12 * (4 - g) * presence, false);
		}
		const frame = frames[index];
		if (frame !== undefined) {
			fullPose.fill(0);
			fullPose.set(frame.pose);
			draw(frame.state, fullPose, frame.maskY, t > 0.9 && t < 1 ? 1 : 0, 1, false);
		}
		ctx.globalAlpha = 1;
		// A clock running backwards: sparse ticks, racing in the middle, slowing as it settles.
		if (now - lastTick > 70 + 260 * Math.abs(Math.cos(Math.PI * t))) {
			Sound.play("tick");
			lastTick = now;
		}
		if (t >= 1) break;
	}
	await wait(120);
	cleanup();
};

/** Puts the page back at once, if it is still broken. */
export const restore = () => active?.cleanup();
