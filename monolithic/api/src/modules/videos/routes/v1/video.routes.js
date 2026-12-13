import express from "express";
import { authReq } from "../../../../middlewares/authReq.middleware.js";
import { requireScope } from "../../../../middlewares/authorizeRequest.middleware.js";
import { createPlayback, streamVideo, retryVideo } from "../../controllers/video.controller.js";

const router = express.Router();

router.post("/:fileId/playback", authReq, requireScope("files:read"), createPlayback);
router.post("/:fileId/retry", authReq, requireScope("files:write"), retryVideo);
router.get("/:fileId/hls/:token/:asset", streamVideo);

export default router;
