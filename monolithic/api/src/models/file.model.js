import mongoose from "mongoose";
import { isValidRelativePath } from "../utils/storage/filePath.js";

export const FILE_STATUSES = Object.freeze([
    "pending",
    "ready",
    "deleting",
    "failed",
]);

const DELETABLE_FILE_STATUSES = Object.freeze(["pending", "ready", "failed"]);

const safeInteger = {
    validator: Number.isSafeInteger,
    message: "Upload part values must be safe integers",
};

const fileSchema = new mongoose.Schema(
    {
        originalName: {
            type: String,
            required: true,
            trim: true,
            maxlength: 1024,
        },
        mimeType: {
            type: String,
            required: true,
            trim: true,
            lowercase: true,
            default: "application/octet-stream",
        },
        objectKey: {
            type: String,
            required: true,
            trim: true,
            maxlength: 1024,
            immutable: true,
        },
        size: {
            type: Number,
            required: true,
            min: 1,
            validate: {
                validator: Number.isSafeInteger,
                message: "File size must be a safe integer",
            },
        },
        etag: {
            type: String,
            trim: true,
            default: null,
        },
        checksumSha256: {
            type: String,
            trim: true,
            lowercase: true,
            match: [/^[a-f0-9]{64}$/, "Invalid SHA-256 checksum"],
            default: null,
        },
        spaceId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Space",
            required: true,
        },
        relativePath: {
            type: String,
            required: true,
            trim: true,
            maxlength: 1024,
            immutable: true,
            validate: {
                validator: isValidRelativePath,
                message: "Invalid file path",
            },
        },
        ownerId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            immutable: true,
        },
        status: {
            type: String,
            enum: FILE_STATUSES,
            default: "pending",
            required: true,
        },
        video: {
            type: new mongoose.Schema({
                visibility: { type: String, enum: ["public", "private"], default: "private" },
                resolutions: [Number],
                status: {
                    type: String,
                    enum: ["waiting", "queued", "processing", "ready", "failed"],
                    default: "waiting",
                },
                progress: { type: Number, default: 0 },
                duration: Number,
                outputBytes: Number,
                error: String,
                retryAt: Date,
                attempt: String,
            }, { _id: false }),
        },
        uploadType: {
            type: String,
            enum: ["single", "multipart"],
            default: "single",
            required: true,
            immutable: true,
        },
        multipartUploadId: {
            type: String,
            trim: true,
            maxlength: 1024,
            default: null,
        },
        partSize: {
            type: Number,
            min: 1,
            default: null,
            validate: safeInteger,
        },
        partCount: {
            type: Number,
            min: 1,
            max: 10000,
            default: null,
            validate: safeInteger,
        },
        uploadedAt: {
            type: Date,
            default: null,
        },
        uploadExpiresAt: {
            type: Date,
            default: null,
        },
        failureReason: {
            type: String,
            trim: true,
            maxlength: 500,
            default: null,
            select: false,
        },
        deletionFromStatus: {
            type: String,
            enum: DELETABLE_FILE_STATUSES,
            default: null,
        },
        deleteReason: {
            type: String,
            enum: ["user", "expired"],
            default: null,
        },
        deletionLeaseId: {
            type: String,
            default: null,
            select: false,
        },
        deletionLeaseUntil: {
            type: Date,
            default: null,
            select: false,
        },
    },
    {
        timestamps: true,
        optimisticConcurrency: true,
    },
);

// An object key only needs to be unique inside its owner's isolated bucket.
fileSchema.index({ ownerId: 1, objectKey: 1 }, { unique: true });
fileSchema.index({ ownerId: 1, spaceId: 1, createdAt: -1 });
fileSchema.index({ ownerId: 1, status: 1, createdAt: -1 });
fileSchema.index({ status: 1, uploadExpiresAt: 1 });
fileSchema.index({ status: 1, deletionLeaseUntil: 1 });
fileSchema.index({ "video.status": 1, "video.retryAt": 1 }, { sparse: true });

export const File = mongoose.models.File || mongoose.model("File", fileSchema);
