import { Storage } from "../../../models/storage.model.js";
import { updateBucketCors } from "../../../utils/minio/updateBucketCors.js";

export const applyStorageCors = async (storage, configuration) => {
    const pendingUpdate = { _id: storage._id, "cors.status": "pending" };

    try {
        const appliedConfiguration = await updateBucketCors(storage.bucket.name, configuration);
        const appliedAt = new Date();

        await Storage.updateOne(pendingUpdate, {
            $set: {
                "cors.appliedConfiguration": appliedConfiguration,
                "cors.status": "applied",
                "cors.appliedAt": appliedAt,
                "cors.lastError": null,
            },
        });

        return { appliedConfiguration, appliedAt };
    } catch (error) {
        await Storage.updateOne(pendingUpdate, {
            $set: {
                "cors.status": "error",
                "cors.lastError": String(error.message || "CORS update failed").slice(0, 500),
            },
        });

        throw error;
    }
};
