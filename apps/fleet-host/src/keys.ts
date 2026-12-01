import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";

//-- The computer's Ed25519 key. The private half stays in the instance directory (PKCS#8 PEM); the platform
//-- keeps the public half (SPKI DER, base64) and checks signatures with it.
export const generateComputerKey = () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    return {
        privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    };
};

//-- The computer's X25519 key for agent keys: PKCS#8 PEM kept here, the raw public half (base64url) registered with
//-- a proof made with the registration secret.
export const generateEncryptionKey = () => {
    const { privateKey, publicKey } = generateKeyPairSync("x25519");
    const x = publicKey.export({ format: "jwk" }).x;
    if (!x) throw new Error("Could not read the public key");
    return { privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), publicKey: x };
};

export const publicKeyOf = (privateKeyPem: string) => createPublicKey(createPrivateKey(privateKeyPem)).export({ type: "spki", format: "der" }).toString("base64");

export const signMessage = (privateKeyPem: string, message: string) => sign(null, Buffer.from(message), createPrivateKey(privateKeyPem)).toString("base64");
