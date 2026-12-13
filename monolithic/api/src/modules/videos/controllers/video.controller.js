import { issuePlaybackToken, verifyPlaybackProof } from "../playbackProof.js";
import { pipeline } from "node:stream/promises";
import { File } from "../../../models/file.model.js";
import { Storage } from "../../../models/storage.model.js";
import { AppError } from "../../../utils/errors/AppError.js";
import client from "../../../utils/minio/minio.js";
import { envs } from "../../../lib/env.js";
import { publishVideos } from "../videoQueue.js";

const validateId = (id) => {
    if (!/^[a-f0-9]{24}$/i.test(id)) throw new AppError("Invalid video id", 400);
};

export const retryVideo = async (req, res) => {
    const { fileId } = req.params;
    validateId(fileId);
    const result = await File.updateOne(
        { _id: fileId, ownerId: req.auth.userId, status: "ready", "video.status": "failed" },
        { $set: {
            "video.status": "queued",
            "video.progress": 0,
            "video.error": null,
            "video.retryAt": new Date(),
        } },
    );
    if (!result.modifiedCount) throw new AppError("No failed video to retry", 409);
    void publishVideos();
    res.status(202).json({ success: true });
};

export const createPlayback = async (req, res) => {
    const { fileId } = req.params;
    validateId(fileId);
    const file = await File.findOne({
        _id: fileId,
        ownerId: req.auth.userId,
        status: "ready",
        "video.status": "ready",
    }).select("video").lean();
    if (!file) throw new AppError("Ready video not found", 404);

    const expiresIn = req.body?.expiresIn ?? 900;
    if (!Number.isInteger(expiresIn) || expiresIn < 60 || expiresIn > 86400) {
        throw new AppError("expiresIn must be between 60 and 86400 seconds", 400);
    }
    const isPrivate = file.video.visibility === "private";
    const token = isPrivate
        ? await issuePlaybackToken(fileId, req.body?.publicKey, expiresIn)
        : "public";

    res.set("Cache-Control", "no-store").json({
        success: true,
        playback: {
            path: `/v1/videos/${fileId}/hls/${token}/master.m3u8`,
            serverTime: Date.now(),
            expiresAt: isPrivate ? new Date(Date.now() + expiresIn * 1000) : null,
        },
    });
};

export const streamVideo = async (req, res) => {
    const { fileId, token, asset } = req.params;
    validateId(fileId);
    if (!/^(master\.m3u8|\d{3,4}(\.m3u8|\.key|-\d{6,}\.ts))$/.test(asset)) {
        throw new AppError("Invalid video asset", 404);
    }
    if (token !== "public") await verifyPlaybackProof(req);
    const file = await File.findOne({
        _id: fileId,
        status: "ready",
        "video.status": "ready",
        "video.visibility": token === "public" ? "public" : "private",
    }).select("ownerId video.attempt").lean();
    if (!file || !await Storage.exists({ userId: file.ownerId, status: "active" })) {
        throw new AppError("Video unavailable", 404);
    }

    const stream = await client.getObject(envs.VIDEO_BUCKET, file._id + "/" + file.video.attempt + "/" + asset);
    const types = { m3u8: "application/vnd.apple.mpegurl", ts: "video/mp2t", key: "application/octet-stream" };
    res.removeHeader("Access-Control-Allow-Credentials");
    res.set({
        "Content-Type": types[asset.split(".").at(-1)],
        "Cache-Control": "private, no-store",
        "Access-Control-Allow-Origin": "*",
        "Cross-Origin-Resource-Policy": "cross-origin",
    });
    await pipeline(stream, res);
};
