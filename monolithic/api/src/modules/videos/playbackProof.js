import { randomUUID, webcrypto } from "node:crypto";
import jwt from "jsonwebtoken";
import { getRedisClient } from "../../config/redis/redis.js";
import { envs } from "../../lib/env.js";
import { AppError } from "../../utils/errors/AppError.js";

const audience = "video-playback-v2";
const lifetime = 10000;
const clockTolerance = 2000;

const importKey = async (value) => {
    if (typeof value !== "string" || !/^[A-Za-z0-9+/]{87}=$/.test(value)) {
        throw new AppError("Expected a P-256 playback public key", 400);
    }
    return webcrypto.subtle.importKey(
        "raw", Buffer.from(value, "base64"),
        { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"],
    );
};

export const issuePlaybackToken = async (fileId, publicKey, expiresIn) => {
    try {
        await importKey(publicKey);
    } catch {
        throw new AppError("Provide a valid P-256 playback public key", 400);
    }
    return jwt.sign({ sub: fileId, publicKey }, envs.VIDEO_TOKEN_SECRET, {
        audience, expiresIn, jwtid: randomUUID(), algorithm: "HS256",
    });
};

export const verifyPlaybackProof = async (req) => {
    const { fileId, token, asset } = req.params;
    const proof = req.get("X-Playback-Proof") || "";
    const match = /^(\d{13})\.([a-f0-9-]{36})\.([A-Za-z0-9+/]{86}==)$/.exec(proof);
    const denied = new AppError("Invalid or expired playback proof", 403);
    if (!match || req.method !== "GET") throw denied;

    const [, timestamp, nonce, signature] = match;
    const age = Date.now() - Number(timestamp);
    if (age < -clockTolerance || age >= lifetime) throw denied;

    let session;
    try {
        session = jwt.verify(token, envs.VIDEO_TOKEN_SECRET, {
            algorithms: ["HS256"], audience, subject: fileId,
        });
        const key = await importKey(session.publicKey);
        const payload = ["GET", token, asset, timestamp, nonce].join("\n");
        const valid = await webcrypto.subtle.verify(
            { name: "ECDSA", hash: "SHA-256" }, key,
            Buffer.from(signature, "base64"), Buffer.from(payload),
        );
        if (!valid) throw denied;
    } catch {
        throw denied;
    }

    // Redis serializes concurrent copies of the same proof across API instances.
    const used = await getRedisClient().set(
        `video:proof:${session.jti}:${nonce}`, "1", "PX", lifetime + clockTolerance, "NX",
    );
    if (!used) throw denied;
};
