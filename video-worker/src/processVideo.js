import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeVideo } from "./encode.js";

const lease = () => new Date(Date.now() + 120000);

const removeAttempt = async (client, bucket, prefix) => {
    for await (const item of client.listObjectsV2(bucket, prefix, true)) {
        await client.removeObject(bucket, item.name);
    }
};

export const processVideo = async (files, client, bucket, id) => {
    const attempt = randomUUID();
    const file = await files.findOneAndUpdate(
        { _id: id, status: "ready", "video.status": "queued" },
        { $set: {
            "video.attempt": attempt,
            "video.status": "processing",
            "video.retryAt": lease(),
            "video.progress": 1,
        } },
    );
    if (!file) {
        const current = await files.findOne(
            { _id: id },
            { projection: { status: 1, "video.status": 1 } },
        );
        if (!current) {
            console.warn(`[videos] Missing file ${id} in ${files.dbName}.files`);
            return "missing";
        }
        console.log(`[videos] Skipping ${id}: file=${current.status}, video=${current.video?.status}`);
        return;
    }
    console.log("[videos] Processing", id.toString());

    const claim = { _id: id, status: "ready", "video.attempt": attempt, "video.status": "processing" };
    const prefix = id + "/" + attempt + "/";
    let directory;
    let lastProgress = 1;
    const update = async (fields) => {
        const result = await files.updateOne(claim, { $set: { ...fields, updatedAt: new Date() } });
        if (!result.matchedCount) throw new Error("Video job no longer active");
    };
    const progress = async (percent) => {
        if (percent <= lastProgress) return;
        await update({ "video.progress": percent, "video.retryAt": lease() });
        lastProgress = percent;
        console.log(`[videos] ${id} ${percent}%`);
    };
    const timer = setInterval(() => {
        update({ "video.retryAt": lease() }).catch((error) => console.error(error.message));
    }, 30000);

    try {
        if (file.video.attempt) {
            await removeAttempt(client, bucket, id + "/" + file.video.attempt + "/");
        }
        directory = await mkdtemp(join(tmpdir(), "dd-video-"));
        await client.fGetObject(bucket, id + "/source", join(directory, "source"));
        await progress(5);
        const result = await encodeVideo(directory, file.video.resolutions, progress);
        const outputs = (await readdir(directory)).filter((name) => /\.(ts|key|m3u8)$/.test(name));
        let bytes = 0;
        for (const [index, name] of outputs.entries()) {
            const path = join(directory, name);
            bytes += (await stat(path)).size;
            await client.fPutObject(bucket, prefix + name, path);
            await progress(85 + Math.floor(14 * (index + 1) / outputs.length));
        }

        await update({
            "video.duration": result.duration,
            "video.resolutions": result.resolutions,
            "video.outputBytes": bytes,
            "video.progress": 100,
            "video.status": "ready",
            "video.retryAt": null,
        });
        console.log(`[videos] ${id} 100% ready`);
    } catch (error) {
        console.error("[videos]", id, error.message);
        await files.updateOne(claim, { $set: {
            "video.status": "failed",
            "video.error": "Processing failed. Check the video format and selected resolutions.",
            "video.retryAt": null,
        } });
        const current = await files.findOne({ _id: id, "video.attempt": attempt, "video.status": "ready" });
        if (!current) await removeAttempt(client, bucket, prefix);
    } finally {
        clearInterval(timer);
        if (directory) await rm(directory, { recursive: true, force: true });
    }
};
