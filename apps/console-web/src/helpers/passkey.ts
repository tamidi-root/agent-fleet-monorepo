import { type Bytes, fromBase64Url, PASSKEY_PRF_INPUT, randomBytes, toBase64Url, utf8 } from "common";

//-- Passkeys here only unlock the tenant key (sign-in stays with Google): the WebAuthn PRF extension gives the same
//-- secret every time for this site and passkey, and the platform never sees it. No server ceremony is needed, since
//-- nothing is authenticated to the server with it.

export interface PasskeySecret {
    credentialId: string;
    prf: Bytes;
}

export const passkeysAvailable = () => typeof window.PublicKeyCredential !== "undefined" && !!navigator.credentials;

const bytesOf = (value: BufferSource): Bytes =>
    value instanceof ArrayBuffer ? new Uint8Array(value.slice(0)) : new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));

const prfOf = (credential: PublicKeyCredential) => {
    const first = credential.getClientExtensionResults().prf?.results?.first;
    return first ? bytesOf(first) : undefined;
};

//-- Ask a passkey (one of `credentialIds`, or any of the site's) for its PRF secret.
export const evaluatePasskey = async (credentialIds: string[]): Promise<PasskeySecret | undefined> => {
    const credential = await navigator.credentials.get({
        publicKey: {
            challenge: randomBytes(32),
            allowCredentials: credentialIds.map((id) => ({ type: "public-key", id: fromBase64Url(id) })),
            userVerification: "required",
            extensions: { prf: { eval: { first: PASSKEY_PRF_INPUT } } },
        },
    });
    if (!(credential instanceof PublicKeyCredential)) return undefined;
    const prf = prfOf(credential);
    return prf && { credentialId: toBase64Url(new Uint8Array(credential.rawId)), prf };
};

//-- A new passkey and its PRF secret; no secret when the authenticator can't do PRF (then the recovery code is the
//-- only way to unlock). Throws when the owner cancels.
export const createPasskey = async (user: { id: string; email: string; name: string }): Promise<{ credentialId: string; prf?: Bytes }> => {
    const credential = await navigator.credentials.create({
        publicKey: {
            rp: { name: "Agent Fleet" },
            user: { id: utf8(user.id), name: user.email, displayName: user.name || user.email },
            challenge: randomBytes(32),
            pubKeyCredParams: [
                { type: "public-key", alg: -7 },
                { type: "public-key", alg: -257 },
            ],
            authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
            extensions: { prf: { eval: { first: PASSKEY_PRF_INPUT } } },
        },
    });
    if (!(credential instanceof PublicKeyCredential)) throw new Error("No passkey was created");

    const credentialId = toBase64Url(new Uint8Array(credential.rawId));
    //-- some authenticators only say PRF is enabled at creation and give the output on the next use
    const prf = prfOf(credential) ?? (credential.getClientExtensionResults().prf?.enabled ? (await evaluatePasskey([credentialId]))?.prf : undefined);
    return { credentialId, prf };
};
