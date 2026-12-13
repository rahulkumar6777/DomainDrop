import { spawn, execFile, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { writeFile } from "node:fs/promises";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);
const resolveTool = (name, installer) => {
    const result = spawnSync(name, ["-version"], { windowsHide: true, stdio: "ignore" });
    return result.status === 0 ? name : require(installer).path;
};

const ffmpeg = resolveTool("ffmpeg", "@ffmpeg-installer/ffmpeg");
const ffprobe = resolveTool("ffprobe", "@ffprobe-installer/ffprobe");
const probe = promisify(execFile);
const inputOptions = ["-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,webm,avi,flv,mpegts,mpeg"];
const bitrates = new Map([[144, 200], [240, 400], [360, 800], [480, 1400], [720, 2800], [1080, 5000]]);

const encodeQuality = async (directory, height, duration, onProgress) => {
    const rate = bitrates.get(height);
    const encoder = spawn(ffmpeg, [
        "-nostdin", "-v", "error", "-progress", "pipe:1",
        ...inputOptions, "-i", "source", "-map", "0:v:0", "-map", "0:a:0?",
        "-vf", "scale=-2:" + height, "-c:v", "libx264", "-preset", "veryfast",
        "-pix_fmt", "yuv420p", "-b:v", rate + "k", "-threads", "2",
        "-force_key_frames", "expr:gte(t,n_forced*6)", "-c:a", "aac", "-b:a", "96k",
        "-f", "hls", "-hls_time", "6", "-hls_playlist_type", "vod",
        "-hls_key_info_file", "key.info", "-hls_segment_filename", height + "-%06d.ts",
        height + ".m3u8",
    ], { cwd: directory, windowsHide: true, timeout: 6 * 3600000 });

    const finished = new Promise((resolve, reject) => {
        encoder.once("error", reject);
        encoder.once("close", (code) => {
            if (code === 0) resolve();
            else reject(new Error("FFmpeg failed for " + height + "p"));
        });
    });
    encoder.stderr.pipe(process.stderr, { end: false });
    const lines = createInterface({ input: encoder.stdout });
    const readProgress = async () => {
        for await (const line of lines) {
            if (line.startsWith("out_time_ms=")) {
                const seconds = Number(line.slice(12)) / 1000000;
                if (Number.isFinite(seconds)) await onProgress(Math.min(1, seconds / duration));
            }
        }
    };
    try {
        await Promise.all([finished, readProgress()]);
    } catch (error) {
        encoder.kill();
        throw error;
    }
};

export const encodeVideo = async (directory, requested, progress) => {
    const { stdout } = await probe(ffprobe, [
        "-v", "error", ...inputOptions, "-select_streams", "v:0",
        "-show_entries", "stream=height,width:format=duration", "-of", "json", "source",
    ], { cwd: directory, windowsHide: true, timeout: 30000 });
    const { streams, format } = JSON.parse(stdout);
    const duration = Number(format?.duration);
    const source = streams?.[0];
    if (!source?.height || !source.width || !Number.isFinite(duration) || duration <= 0) {
        throw new Error("Invalid video stream");
    }

    const resolutions = requested.filter((height) => height <= source.height && bitrates.has(height));
    if (!resolutions.length) throw new Error("Source is smaller than requested qualities");

    const master = ["#EXTM3U", "#EXT-X-VERSION:3"];
    for (const [index, height] of resolutions.entries()) {
        const key = height + ".key";
        await writeFile(directory + "/" + key, randomBytes(16));
        await writeFile(directory + "/key.info", key + "\n" + key + "\n");
        await encodeQuality(directory, height, duration, (fraction) =>
            progress(5 + Math.floor(80 * (index + fraction) / resolutions.length)));
        const width = Math.round(source.width * height / source.height / 2) * 2;
        const bandwidth = (bitrates.get(height) + 96) * 1200;
        master.push(`#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},RESOLUTION=${width}x${height}`, height + ".m3u8");
    }
    await writeFile(directory + "/master.m3u8", master.join("\n") + "\n");
    return { duration, resolutions };
};
