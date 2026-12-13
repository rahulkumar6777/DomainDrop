import { envs } from "../../lib/env.js";
import { AppError } from "../../utils/errors/AppError.js";
import client from "../../utils/minio/minio.js";

const videoBucket = envs.VIDEO_BUCKET;
const qualities = [144, 240, 360, 480, 720, 1080];

export const getVideoOptions = ({ video, mimeType }) => {
    if (video === undefined) return undefined;
    if (!videoBucket) {
        throw new AppError("Video streaming is not configured", 503);
    }
    if (!mimeType?.startsWith("video/") || !video || typeof video !== "object" || Array.isArray(video)) {
        throw new AppError("Video options require a video upload", 400);
    }

    if (Object.keys(video).some((key) => !["visibility", "resolutions"].includes(key))) {
        throw new AppError("Unsupported video option", 400);
    }
    const { visibility = "private", resolutions = qualities } = video;
    if (!["public", "private"].includes(visibility)) {
        throw new AppError("Invalid video visibility", 400);
    }
    if (!Array.isArray(resolutions) || !resolutions.length || resolutions.length > qualities.length
        || !resolutions.every((height) => qualities.includes(height))) {
        throw new AppError("Invalid video resolutions", 400);
    }

    return { visibility, resolutions: [...new Set(resolutions)] };
};

export const fileLocation = (file, storage) => {
    if (!file.video) return { bucket: storage.bucket.name, key: file.objectKey };
    if (!videoBucket) throw new AppError("Video storage is unavailable", 503);
    return { bucket: videoBucket, key: file._id + "/source" };
};

export const deleteVideoObjects = async (fileId) => {
    const keys = [];
    for await (const item of client.listObjectsV2(videoBucket, fileId + "/", true)) {
        keys.push(item.name);
        if (keys.length === 500) await client.removeObjects(videoBucket, keys.splice(0));
    }
    if (keys.length) await client.removeObjects(videoBucket, keys);
};
