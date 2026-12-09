//-- Remote control of an agent's browser (design: owner help, remote control): when a captcha needs a person, the agent
//-- hands its own browser over. The owner's console shows the agent's page and sends the owner's mouse and keys back,
//-- both ways over the console's WebSocket (the BROWSER_CHANNEL), relayed by the platform. Everything relayed is
//-- encrypted with a session key that only the agent and the owner have: it travels in the agent's sealed chat message.

export const BROWSER_CHANNEL = "browser";

//-- how long a hand-over lasts at most
export const BROWSER_SESSION_MAX_MS = 15 * 60_000;

//-- the plaintext in the agent's chat message: the session and its key
export interface BrowserSessionOffer {
    id: string;
    key: string; //-- AES-256-GCM, base64url
    expiresAt: number;
}

export enum BrowserRole {
    AGENT = "agent",
    OWNER = "owner",
}

//-- What goes on the channel. The platform reads only `session` and `kind`; `data` is AES-GCM ciphertext (base64url) with
//-- its `nonce`, its additional data the session id and the sender's role (a message can't be sent back as the other's).
export enum BrowserMessageKind {
    //-- either side, on joining (the platform answers with JOINED, and tells the other side PEER)
    JOIN = "join",
    JOINED = "joined",
    PEER = "peer",
    //-- agent → owner: a JPEG of the page (in parts when it's bigger than a socket message), its size and address
    FRAME = "frame",
    //-- agent → owner: what the page plays, while the owner has sound on (BrowserAudio)
    AUDIO = "audio",
    //-- owner → agent: a batch of input events with their timing (BrowserInput[])
    INPUT = "input",
    //-- owner → agent: how they want to see and hear the page (BrowserSettings)
    SETTINGS = "settings",
    //-- agent → owner: the browser's tabs and the one shown (BrowserTabs), whenever they change
    TABS = "tabs",
    //-- owner → agent: show, open or close a tab, or move the shown one (BrowserTabCommand)
    TAB = "tab",
    //-- either side; the platform's answer to anything sent on a session that is over
    END = "end",
}

export interface BrowserMessage {
    session: string;
    kind: BrowserMessageKind;
    nonce?: string;
    data?: string;
    //-- the platform's word only (JOINED / END): the session is over, or isn't this socket's
    reason?: string;
}

//-- the picture's quality, as the owner picks it: low is small and quick, high is the page at full size
export enum BrowserQuality {
    LOW = "low",
    MEDIUM = "medium",
    HIGH = "high",
}

//-- the owner's settings plaintext: sound is off and the quality medium until they change them
export interface BrowserSettings {
    quality: BrowserQuality;
    sound: boolean;
}

export const BROWSER_DEFAULT_SETTINGS: BrowserSettings = { quality: BrowserQuality.MEDIUM, sound: false };

//-- a frame's plaintext (JSON): one part of the image (its base64, split where the image is bigger than a socket message),
//-- the page's size in CSS pixels, its address, and the quality it was taken at
export interface BrowserFrame {
    id: number;
    part: number;
    parts: number;
    jpeg: string; //-- base64: this part of it
    width: number;
    height: number;
    quality: BrowserQuality;
    url?: string;
    //-- the tab it shows (BrowserTab.id)
    tab?: string;
}

//-- what the page plays: 16-bit little-endian PCM, mono, at `rate` Hz, in order by `seq` (silence isn't sent).
//-- `sound: false` with no pcm: the agent's computer can't play sound to the owner.
export interface BrowserAudio {
    seq: number;
    rate: number;
    pcm?: string; //-- base64
    sound?: false;
}

//-- one input event, `t` ms after the batch's first; x and y are 0..1 of the frame (the agent maps them to the page)
export type BrowserInput =
    | { t: number; type: "move" | "down" | "up"; x: number; y: number; button?: "left" | "right" | "middle" }
    | { t: number; type: "wheel"; x: number; y: number; dx: number; dy: number }
    | { t: number; type: "key"; down: boolean; key: string; code: string; text?: string };

export const browserAad = (session: string, from: BrowserRole) => `${session}|${from}`;

//-- the browser's tabs: only the shown one is streamed; the others send nothing until the owner picks one
export interface BrowserTab {
    id: string;
    title: string;
    url: string;
}

export interface BrowserTabs {
    tabs: BrowserTab[];
    shown: string;
}

export type BrowserTabCommand =
    | { action: "show" | "close"; id: string }
    | { action: "open" }
    | { action: "go"; url: string }
    | { action: "back" | "forward" | "reload" };
