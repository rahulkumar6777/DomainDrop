import { connect } from "amqp-connection-manager";
import { File } from "../../models/file.model.js";
import { createBucket } from "../../utils/minio/createBucket.js";
import { envs } from "../../lib/env.js";

const queue = envs.VIDEO_QUEUE;
const claimTimeout = 5 * 60 * 1000;
let connection;
let channel;
let publishing = false;

// The ready file is the outbox. Reclaim jobs if a publisher or encoder crashed.
export const publishVideos = async (checkUnclaimed = false) => {
    if (!connection?.isConnected() || publishing) return;
    publishing = true;
    try {
        const due = [{
            "video.status": { $in: ["queued", "processing"] },
            "video.retryAt": { $lte: new Date() },
        }];
        // A broker confirmation proves delivery to the queue, not a MongoDB claim.
        // Recover missing deliveries only after the worker has drained its backlog.
        if (checkUnclaimed) {
            const { messageCount, consumerCount } = await channel.checkQueue(queue);
            if (messageCount === 0 && consumerCount > 0) {
                due.push({
                    "video.status": "queued",
                    "video.retryAt": null,
                    updatedAt: { $lte: new Date(Date.now() - claimTimeout) },
                });
            }
        }

        for (let count = 0; count < 50; count++) {
            const retryAt = new Date(Date.now() + claimTimeout);
            const file = await File.findOneAndUpdate(
                { status: "ready", $or: due },
                { $set: { "video.status": "queued", "video.retryAt": retryAt } },
                { sort: { "video.retryAt": 1 } },
            ).select("_id").lean();
            if (!file) break;

            const claim = { _id: file._id, "video.status": "queued", "video.retryAt": retryAt };
            try {
                await channel.sendToQueue(queue, Buffer.from(String(file._id)), {
                    persistent: true,
                    headers: { database: File.db.name },
                });
                await File.updateOne(
                    claim,
                    { $unset: { "video.retryAt": 1 } },
                );
            } catch (error) {
                await File.updateOne(
                    claim,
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
    channel.on("connect", () => {
        console.log(`[videos] Publishing to ${queue}, database ${File.db.name}`);
        void publishVideos(true);
    });
    channel.on("error", (error) => console.error("[videos] Queue", error.message));
    setInterval(() => publishVideos(true), 10000).unref();
};
