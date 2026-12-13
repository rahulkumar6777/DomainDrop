# DomainDrop video streaming

The API reserves the source file quota and signs the browser upload. Once MinIO confirms the file size, the API records a queued job on the file and publishes its ID to the environment's durable RabbitMQ queue. Each worker processes one job at a time.

## Configuration

For local development, set these in both `monolithic/api/.env` and `video-worker/.env`.

- `RABBITMQ_URL` points to the same RabbitMQ virtual host. Use an AMQP or AMQPS connection URI.
- `VIDEO_QUEUE` must match on the API and its workers. The default is `domaindrop.video.hls.prod` for `NODE_ENV=production` and `domaindrop.video.hls.dev` otherwise. Docker defaults to production. Use a unique queue per database or deployment sharing a broker.
- `VIDEO_BUCKET` names a dedicated private bucket, for example `domaindrop-video`. The API creates it and applies private access and dashboard CORS at startup. Use a new name and keep it stable.
- `MONGODB_URI` includes the same database name as the API. The worker reads and updates the files collection.
- `MINIO_ENDPOINT`, `MINIO_PORT`, `MINIO_ACCESS_KEY` and `MINIO_SECRET_KEY` connect to MinIO over HTTPS. Worker credentials need access only to the video bucket.

Set `VIDEO_TOKEN_SECRET` in the API environment only. Generate an independent random secret with at least 32 bytes. Keep API keys, the token secret and storage credentials on the server.

Run `npm ci` in the API, web and worker directories. Start RabbitMQ and the API before uploading. Run `npm start` in this directory with Node 24. The worker uses FFmpeg and ffprobe from PATH when available and falls back to the installed npm binaries. Check that the database printed at startup matches the API database. Alternatively build the worker here with `docker build -t dd-video-worker .` and run it with `docker run --env-file .env dd-video-worker`. Give the worker temporary disk space for the source and all renditions.

If your broker enforces a delivery acknowledgement timeout, configure it above your longest encoding job. The worker acknowledges after processing and renews its MongoDB lease every 30 seconds.

## GitHub Actions deployment

The [worker workflow](../.github/workflows/video-worker.yml) builds a Linux amd64 image and tests encrypted HLS on pull requests. Pushes to `main` that change `video-worker/**` or the workflow deploy the tested image over SSH. To deploy manually, run **Actions → Video worker → Run workflow** on `main`.

1. On an amd64 Linux VPS, install Docker and allow the SSH deployment user to run Docker without an interactive prompt. Reserve the container name `video-worker` for this service.
2. In GitHub Actions, add seven separate repository secrets named `MONGODB_URI`, `RABBITMQ_URL`, `MINIO_ENDPOINT`, `MINIO_PORT`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY` and `VIDEO_BUCKET`. Paste only the value for each. Use service addresses reachable from inside Docker. The deploy step sends these over SSH and Docker injects them into the worker at startup. No VPS environment file is needed. Rerun the deployment to apply secret changes.
3. In GitHub **Settings → Secrets and variables → Actions**, add secrets `VPS_HOST`, `VPS_USER` and `VPS_SSH_KEY` (a dedicated non-interactive private key). Authorize the matching public key for the deployment user. Set `VPS_PORT` for a custom port. The default is 22.
4. For SSH host verification, set the optional Actions **variable** `VPS_FINGERPRINT` to the `SHA256:...` field from `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` in the trusted VPS console. Omitting it skips host identity verification.

GitHub Actions publishes the tested image to `ghcr.io/<owner>/<repo>-video-worker` and passes its immutable digest to `appleboy/ssh-action`. The deployment job uses its own read-only package token to pull the image. GitHub supplies both job tokens automatically. The repository needs permission to publish packages and read the worker package.

The new container has 90 seconds to register its RabbitMQ consumer. If startup fails, the existing worker keeps running. Both workers can consume briefly during handover. An interrupted encoding job can restart from its source after the MongoDB lease expires. Inspect the running worker with `docker logs --tail 50 video-worker`.

### Migrating from the shared queue

Deploy both the API and worker. Set `VIDEO_QUEUE=domaindrop.video.hls.prod` on the production API. GitHub Actions uses this value automatically unless you override the optional `VIDEO_QUEUE` secret. Check that both startup logs report the same queue and database. Stop legacy consumers once the new services are running.

The API checks for missed jobs every ten seconds. When a consumer is connected and the queue is empty, it republishes confirmed uploads still waiting for a claim after five minutes. Active processing uses a separate renewable lease. Existing messages on the legacy queue stay there. A database mismatch in the worker log means you should check the API and worker MongoDB settings and queue names.

## Developer flow

In Files choose a video, private or public HLS and a maximum quality. The API also accepts a list of heights in the upload ticket. Omitting video options stores an ordinary file. The encoder skips heights larger than the input. At least one requested height must fit.

```js
const file = await client.files.upload({
  spaceId,
  file: './lecture.mp4',
  path: 'lectures/week-1.mp4',
  mimeType: 'video/mp4',
  video: { visibility: 'private', resolutions: [144, 240, 360, 480, 720, 1080] },
})

const { video } = await client.files.get(file.id)
console.log(video.status, video.progress)
```

Poll `GET /api/v1/files/:fileId` every few seconds until `file.video.status` is ready or failed. Progress covers fetching the source (1–5%), encoding (5–85%) and publishing outputs (85–99%). The worker writes 100% once all objects are stored. Retry a failed job with `POST /api/v1/videos/:fileId/retry`. Deleting a file removes its source and streaming assets. The current quota charges the original upload. Encoded size is reported separately in `video.outputBytes`.

## Private playback

Use your application's server to resolve the lesson and verify the viewer's entitlement before issuing a link. The following Express handler assumes your authentication middleware sets req.user and your application provides the course lookup and enrollment check.

```js
app.post('/lessons/:id/play', express.json(), async (req, res) => {
  const lesson = await findLesson(req.params.id)
  if (!lesson || !req.user || !await canWatch(req.user.id, lesson.courseId)) {
    return res.sendStatus(403)
  }
  const playback = await client.videos.createPlaybackToken(lesson.videoId, {
    expiresIn: 900,
    publicKey: req.body.publicKey,
  })
  res.set('Cache-Control', 'no-store').json(playback)
})
```

The REST equivalent is `POST /api/v1/videos/:fileId/playback` with a files:read API key. Append `playback.path` to the API base ending in `/api`. Use the resulting URL with an HLS player. Request a new URL through the same entitlement check before expiry for long sessions. Public playback URLs have no expiry.

Private sessions require the browser’s P-256 public key and a fresh X-Playback-Proof header per request. Follow the browser example in Developer docs → Guides → Video streaming. Each proof lasts 10 seconds and Redis accepts it once. Redact the token path in access logs. An authorized viewer can still capture the stream.
