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
    //-- agent → owner: a JPEG of the page and its size, and the page's address when it changes
    FRAME = "frame",
    //-- owner → agent: a batch of input events with their timing (BrowserInput[])
    INPUT = "input",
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

//-- a frame's plaintext (JSON): the image, the page's size in CSS pixels, its address
export interface BrowserFrame {
    jpeg: string; //-- base64
    width: number;
    height: number;
    url?: string;
}

//-- one input event, `t` ms after the batch's first; x and y are 0..1 of the frame (the agent maps them to the page)
export type BrowserInput =
    | { t: number; type: "move" | "down" | "up"; x: number; y: number; button?: "left" | "right" | "middle" }
    | { t: number; type: "wheel"; x: number; y: number; dx: number; dy: number }
    | { t: number; type: "key"; down: boolean; key: string; code: string; text?: string };

export const browserAad = (session: string, from: BrowserRole) => `${session}|${from}`;
