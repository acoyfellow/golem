// The golem's awareness of the viewer: its eyes follow the pointer, and it notices when the tab is left.
import { play, warm } from "./sound.ts";

const TITLE = "golem";
const AWAY_TITLE = "it is still here";

/** Sets `data-gaze` on the page to where the pointer is, relative to the mask. CSS moves the eyes. */
const watchPointer = () => {
	addEventListener(
		"pointermove",
		(event) => {
			const mask = document.querySelector(".mask");
			if (mask === null) return;
			const { left, width } = mask.getBoundingClientRect();
			const offset = event.clientX - (left + width / 2);
			document.documentElement.dataset.gaze = offset < -width ? "left" : offset > width ? "right" : "center";
		},
		{ passive: true },
	);
};

const watchTab = () => {
	document.addEventListener("visibilitychange", () => {
		document.title = document.hidden ? AWAY_TITLE : TITLE;
	});
};

/** Prepares the audio on the first interaction (browsers allow audio only after one), so no sound starts late. */
const warmSound = () => {
	const once = () => {
		warm();
		removeEventListener("pointerdown", once, true);
		removeEventListener("keydown", once, true);
	};
	addEventListener("pointerdown", once, true);
	addEventListener("keydown", once, true);
};

/**
 * Keeps the thread scrolled to the newest text while it streams, but only while the viewer is already
 * at the bottom, so scrolling up to read is never interrupted.
 */
const followThread = () => {
	let isPinned = true;
	document.addEventListener(
		"scroll",
		(event) => {
			const scroll = event.target;
			if (!(scroll instanceof HTMLElement) || !scroll.classList.contains("scroll")) return;
			isPinned = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 48;
		},
		{ capture: true, passive: true },
	);
	new MutationObserver(() => {
		const scroll = document.querySelector(".scroll");
		if (isPinned && scroll !== null) scroll.scrollTop = scroll.scrollHeight;
	}).observe(document.body, { childList: true, subtree: true, characterData: true });
};

/**
 * Typing sounds like a Cherry MX Brown keyboard: one sound as a key goes down and a quieter one as it
 * comes back up. Held keys do not repeat it, and Enter is left to the heavier send sound.
 */
const typeSounds = () => {
	const isPrompt = (target: EventTarget | null) => target instanceof HTMLTextAreaElement && target.id === "prompt";
	document.addEventListener("keydown", (event) => {
		if (!isPrompt(event.target) || event.repeat || (event.key === "Enter" && !event.shiftKey)) return;
		play(event.key === " " ? "space" : "keyDown");
	});
	document.addEventListener("keyup", (event) => {
		if (!isPrompt(event.target) || event.key === "Enter") return;
		play("keyUp");
	});
};

export const awaken = () => {
	typeSounds();
	watchPointer();
	watchTab();
	warmSound();
	followThread();
};
