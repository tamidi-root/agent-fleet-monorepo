import jwt from "jsonwebtoken";

export const encodeJwt = (claims: object, secret: string, audience: string, expirationSeconds?: number) => {
    return jwt.sign(claims, secret, {
        audience,
        ...(expirationSeconds && { expiresIn: expirationSeconds }),
    });
};

export const decodeJwt = (token: string, secret: string, audience: string) => {
    return jwt.verify(token, secret, { audience });
};
