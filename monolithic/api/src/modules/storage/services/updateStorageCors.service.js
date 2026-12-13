import { Storage } from "../../../models/storage.model.js";
import { AppError } from "../../../utils/errors/AppError.js";
import { normalizeUserStorageCorsConfiguration } from "../../../utils/storage/corsConfiguration.js";
import { applyStorageCors } from "./applyStorageCors.js";
import { storageCorsResponse } from "./storageCorsResponse.js";


export const updateStorageCors = async (req) => {
    const userId = req.auth?.userId;
    if (!userId) {
        throw new AppError("Unauthorized request", 401);
    }

    let configuration;
    try {
        configuration = normalizeUserStorageCorsConfiguration(req.body);
    } catch (error) {
        throw new AppError(error.message, 400);
    }

    const storage = await Storage.findOneAndUpdate(
        {
            userId,
            status: "active",
            "cors.status": { $ne: "pending" },
        },
        {
            $set: {
                "cors.configuration": configuration,
                "cors.status": "pending",
                "cors.lastError": null,
            },
        },
        { returnDocument: "after", runValidators: true },
    ).select("bucket cors status");

    if (!storage) {
        const existingStorage = await Storage.findOne({ userId })
            .select("status cors.status")
            .lean();

        if (!existingStorage) {
            throw new AppError("Storage not found", 404);
        }

        if (existingStorage.cors?.status === "pending") {
            throw new AppError("A bucket CORS update is already in progress", 409);
        }

        throw new AppError("Storage is not active", 409);
    }

    try {
        const { appliedConfiguration, appliedAt } = await applyStorageCors(storage, configuration);

        return storageCorsResponse({
            configuration,
            appliedConfiguration,
            status: "applied",
            appliedAt,
        });
    } catch {
        throw new AppError("Unable to update bucket CORS", 502);
    }
};
