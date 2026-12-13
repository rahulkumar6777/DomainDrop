import "dotenv/config";
import { connect } from "amqp-connection-manager";
import { MongoClient, ObjectId } from "mongodb";
import { Client } from "minio";
import { processVideo } from "./processVideo.js";

const env = process.env;
for (const name of ["MONGODB_URI", "RABBITMQ_URL", "MINIO_ENDPOINT", "MINIO_PORT",
    "MINIO_ACCESS_KEY", "MINIO_SECRET_KEY", "VIDEO_BUCKET"]) {
    if (!env[name]) throw new Error("Missing " + name);
}

const client = new Client({
    endPoint: env.MINIO_ENDPOINT,
    port: Number(env.MINIO_PORT),
    useSSL: true,
    accessKey: env.MINIO_ACCESS_KEY,
    secretKey: env.MINIO_SECRET_KEY,
    region: "auto",
});
const mongo = new MongoClient(env.MONGODB_URI, { authSource: "admin" });
await mongo.connect();
const files = mongo.db().collection("files");
const queue = env.VIDEO_QUEUE?.trim() || (
    env.NODE_ENV === "production" ? "domaindrop.video.hls.prod" : "domaindrop.video.hls.dev"
);
const connection = connect([env.RABBITMQ_URL]);
connection.on("connectFailed", ({ err }) => console.error("[videos] RabbitMQ", err.message));

const consumer = connection.createChannel({
    setup: async (channel) => {
        await channel.assertQueue(queue, { durable: true });
        await channel.prefetch(1);
        await channel.consume(queue, async (message) => {
            if (!message) return;
            try {
                const id = message.content.toString();
                const database = message.properties.headers?.database;
                if (database && database !== files.dbName) {
                    console.error(`[videos] Queue ${queue} received a job for ${database}, worker uses ${files.dbName}`);
                    channel.reject(message, false);
                    return;
                }
                if (!ObjectId.isValid(id)) {
                    console.warn("[videos] Invalid file ID");
                    channel.reject(message, false);
                    return;
                }
                const result = await processVideo(files, client, env.VIDEO_BUCKET, new ObjectId(id));
                if (result === "missing") {
                    // The publishing API retries unclaimed records without a hot requeue loop.
                    channel.reject(message, false);
                    return;
                }
                channel.ack(message);
            } catch (error) {
                // The API recovers expired claims even if RabbitMQ drops this connection.
                console.error("[videos] Job interrupted", error.message);
                if (connection.isConnected()) {
                    try {
                        channel.nack(message, false, true);
                    } catch (channelError) {
                        console.error(channelError.message);
                    }
                }
            }
        });
        console.log(`[videos] Listening on ${queue}, database ${mongo.db().databaseName}`);
    },
});
consumer.on("error", (error) => console.error("[videos]", error.message));
