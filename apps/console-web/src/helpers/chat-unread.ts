import { createContext, useContext } from "react";

//-- The agents' unread messages for the signed-in person (the red count on Message buttons): kept by the chat panel
//-- (components/chat-panel.tsx), which also chimes when an agent writes.
export const ChatUnreadContext = createContext<ReadonlyMap<string, number>>(new Map());

export const useChatUnread = (agentId: string) => useContext(ChatUnreadContext).get(agentId) ?? 0;

//-- replies that come together chime once
const CHIME_GAP_MS = 2000;
const CHIME_VOLUME = 0.6;
//-- two quick rising sine notes, E5 then A5, each with a quiet octave above for brightness
const NOTES = [
    { frequency: 659.25, at: 0, length: 0.22 },
    { frequency: 880, at: 0.11, length: 0.28 },
];

let context: AudioContext | undefined;
let lastChime = 0;

//-- An agent wrote: a short two-note chime, made here (no sound file). Browsers play sound only after the person used the
//-- page; before that it stays silent.
export const chime = () => {
    const now = Date.now();
    if (now - lastChime < CHIME_GAP_MS) return;
    lastChime = now;
    try {
        context ??= new AudioContext();
        if (context.state === "suspended") void context.resume().catch(() => undefined);
        const start = context.currentTime + 0.02;
        for (const note of NOTES) {
            for (const [ratio, peak, length] of [
                [1, 0.22, note.length],
                [2, 0.08, note.length * 0.6],
            ]) {
                const gain = context.createGain();
                gain.connect(context.destination);
                gain.gain.setValueAtTime(0, start + note.at);
                gain.gain.linearRampToValueAtTime(peak * CHIME_VOLUME, start + note.at + 0.006);
                gain.gain.exponentialRampToValueAtTime(0.0001, start + note.at + length);
                const oscillator = context.createOscillator();
                oscillator.type = "sine";
                oscillator.frequency.setValueAtTime(note.frequency * ratio, start + note.at);
                oscillator.connect(gain);
                oscillator.start(start + note.at);
                oscillator.stop(start + note.at + length + 0.02);
            }
        }
    } catch {
        //-- no sound here (no Web Audio): the count still shows
    }
};
