import { concat, copy, fromBase64Url, utf8 } from "./crypto/encoding";

//-- An agent's SSH key for git (docs/agent-git-access-plan.md §1), made with Web Crypto in the tenant owner's browser
//-- (Node too): RSA 4096, as Azure DevOps takes RSA keys only. The private half is PKCS#8 PEM, which OpenSSH reads;
//-- the public half is an OpenSSH `ssh-rsa` line to add to the tenant owner's GitHub and Azure DevOps accounts.

export interface SshKeyPair {
    //-- "-----BEGIN PRIVATE KEY-----" (PKCS#8)
    privateKeyPem: string;
    //-- "ssh-rsa <base64> <comment>"
    publicKey: string;
}

const uint32 = (value: number) => new Uint8Array([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);

//-- SSH wire format (RFC 4251 §5): a length-prefixed string
const sshString = (bytes: Uint8Array) => concat(uint32(bytes.length), bytes);

//-- an unsigned big-endian integer as an SSH mpint: no leading zeros, a 0x00 first when the top bit is set
const sshMpint = (bytes: Uint8Array) => {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start++;
    const trimmed = bytes.subarray(start);
    return sshString(trimmed[0]! & 0x80 ? concat(new Uint8Array([0]), trimmed) : trimmed);
};

const toBase64 = (bytes: Uint8Array) => {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
};

const toPem = (label: string, der: Uint8Array) => `-----BEGIN ${label}-----\n${toBase64(der).match(/.{1,64}/g)!.join("\n")}\n-----END ${label}-----\n`;

//-- the OpenSSH public key line for an RSA public key's exponent and modulus (big-endian bytes)
export const sshRsaPublicKey = (exponent: Uint8Array, modulus: Uint8Array, comment = "") =>
    `ssh-rsa ${toBase64(concat(sshString(utf8("ssh-rsa")), sshMpint(exponent), sshMpint(modulus)))}${comment ? ` ${comment}` : ""}`;

export const generateSshKeyPair = async (comment = ""): Promise<SshKeyPair> => {
    const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 4096, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
    const pkcs8 = copy(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
    const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    if (!jwk.n || !jwk.e) throw new Error("RSA public key without modulus or exponent");
    return { privateKeyPem: toPem("PRIVATE KEY", pkcs8), publicKey: sshRsaPublicKey(fromBase64Url(jwk.e), fromBase64Url(jwk.n), comment) };
};
