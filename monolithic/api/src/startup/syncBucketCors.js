import { Storage } from "../models/storage.model.js";
import { applyStorageCors } from "../modules/storage/services/applyStorageCors.js";
import { getDefaultCorsOrigin } from "../utils/storage/corsConfiguration.js";

export const syncBucketCors = async () => {
    const origin = getDefaultCorsOrigin();
    const buckets = Storage.find({ "bucket.name": { $type: "string", $ne: "" } })
        .select("bucket.name")
        .lean()
        .cursor();
    let updated = 0;
    let skipped = 0;
    let failed = 0;

    for await (const { _id, bucket } of buckets) {
        try {
            const storage = await Storage.findOneAndUpdate(
                { _id, "cors.status": { $ne: "pending" } },
                { $set: { "cors.status": "pending" } },
                { returnDocument: "after" },
            ).select("bucket cors.configuration cors.appliedConfiguration").lean();

            if (!storage) {
                skipped += 1;
                continue;
            }

            const configuration = storage.cors?.configuration ?? storage.cors?.appliedConfiguration;
            await applyStorageCors(storage, configuration ?? undefined);
            updated += 1;
        } catch (error) {
            failed += 1;
            console.error(`[storage] Bucket CORS sync failed for ${bucket.name}`, error.message);
        }
    }

    console.log(`[storage] Bucket CORS sync for ${origin}: ${updated} updated, ${skipped} skipped, ${failed} failed`);
};
