import { connect } from "amqp-connection-manager";
import { File } from "../../models/file.model.js";
import { createBucket } from "../../utils/minio/createBucket.js";
import { envs } from "../../lib/env.js";

const queue = "domaindrop.video.hls";
let connection;
let channel;
let publishing = false;

// The ready file is the outbox. Reclaim jobs if a publisher or encoder crashed.
export const publishVideos = async () => {
    if (!connection?.isConnected() || publishing) return;
    publishing = true;
    try {
        for (let count = 0; count < 50; count++) {
            const file = await File.findOneAndUpdate(
                {
                    status: "ready",
                    "video.status": { $in: ["queued", "processing"] },
                    "video.retryAt": { $lte: new Date() },
                },
                { $set: { "video.status": "queued", "video.retryAt": new Date(Date.now() + 300000) } },
                { sort: { "video.retryAt": 1 } },
            ).select("_id").lean();
            if (!file) break;

            try {
                await channel.sendToQueue(queue, Buffer.from(String(file._id)), { persistent: true });
                await File.updateOne(
                    { _id: file._id, "video.status": "queued" },
                    { $unset: { "video.retryAt": 1 } },
                );
            } catch (error) {
                await File.updateOne(
                    { _id: file._id, "video.status": "queued" },
                    { $set: { "video.retryAt": new Date() } },
                );
                throw error;
            }
        }
    } catch (error) {
        console.error("[videos] Publish failed", error.message);
    } finally {
        publishing = false;
    }
};

export const startVideoQueue = async () => {
    if (!envs.VIDEO_BUCKET) return;
    if (/^dd-[a-f0-9]{24}$/i.test(envs.VIDEO_BUCKET)) throw new Error("Use a dedicated video bucket");
    await createBucket(envs.VIDEO_BUCKET, "private");
    connection = connect([envs.RABBITMQ_URL]);
    connection.on("connectFailed", ({ err }) => console.error("[videos] RabbitMQ", err.message));
    channel = connection.createChannel({
        publishTimeout: 10000,
        setup: (broker) => broker.assertQueue(queue, { durable: true }),
    });
    channel.on("connect", publishVideos);
    channel.on("error", (error) => console.error("[videos] Queue", error.message));
    setInterval(publishVideos, 10000).unref();
};
