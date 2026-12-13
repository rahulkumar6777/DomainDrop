import { Globe2, Lock, ShieldCheck } from 'lucide-react'
import { Link } from 'react-router-dom'
import CodeBlock from '../components/CodeBlock.jsx'
import DocsPageHeader from '../components/DocsPageHeader.jsx'
import proofHelper from '../../files/playbackProof.js?raw'

const ticket = `{
  "spaceId": "<your-space-id>",
  "path": "algebra/solving-equations.mp4",
  "size": 90227325,
  "mimeType": "video/mp4",
  "video": {
    "visibility": "private",
    "resolutions": [144, 240, 360, 480, 720, 1080]
  }
}`

const server = `// Node.js 20+ and Express 5. Mount after your session middleware.
const api = process.env.DOMAIN_DROP_API_BASE.replace(/\\/$/, '')
const lessons = new Map([
  ['intro', { id: process.env.INTRO_VIDEO_ID, visibility: 'public' }],
  ['equations', {
    id: process.env.EQUATIONS_VIDEO_ID,
    visibility: 'private',
    courseId: 'algebra'
  }]
])

async function requestVideo(path, options = {}) {
  const response = await fetch(api + path, {
    ...options,
    headers: {
      'x-api-key': process.env.DOMAIN_DROP_API_KEY,
      'Content-Type': 'application/json'
    }
  })
  if (!response.ok) throw new Error('DomainDrop HTTP ' + response.status)
  return response.json()
}

app.post('/lessons/:slug/playback', express.json(), async (req, res) => {
  res.set('Cache-Control', 'no-store')
  const lesson = lessons.get(req.params.slug)
  if (!lesson) return res.sendStatus(404)

  if (lesson.visibility === 'private') {
    if (!req.user) return res.sendStatus(401)
    const allowed = await hasActiveEnrollment(req.user.id, lesson.courseId)
    if (!allowed) return res.sendStatus(403)
    if (!req.body?.publicKey) return res.sendStatus(400)
  }

  const { file } = await requestVideo('/files/' + lesson.id)
  if (file.video?.visibility !== lesson.visibility) {
    return res.sendStatus(409)
  }
  if (file.video.status !== 'ready') {
    return res.status(409).json({
      status: file.video.status,
      progress: file.video.progress
    })
  }

  const { playback } = await requestVideo('/videos/' + lesson.id + '/playback', {
    method: 'POST',
    body: JSON.stringify({ expiresIn: 900, publicKey: req.body?.publicKey })
  })
  res.json({
    url: api.replace(/\\/v1$/, '') + playback.path,
    expiresAt: playback.expiresAt,
    serverTime: playback.serverTime
  })
})`

const enrollment = `// Example for a MongoDB collection named enrollments
async function hasActiveEnrollment(userId, courseId) {
  const record = await enrollments.findOne({
    userId,
    courseId,
    status: 'active',
    expiresAt: { $gt: new Date() }
  })
  return Boolean(record)
}`

const markup = `<video id="lesson" controls playsinline width="100%"></video>
<p id="message" role="status"></p>`

const player = `import Hls from 'hls.js'
import { createPlaybackKey, privateHlsOptions } from './playbackProof.js'

const video = document.querySelector('#lesson')
const message = document.querySelector('#message')
let player
let renewal

function stop() {
  clearTimeout(renewal)
  player?.destroy()
  video.removeAttribute('src')
  video.load()
}

async function loadLesson(slug) {
  try {
    const key = slug === 'intro' ? null : await createPlaybackKey()
    const response = await fetch('/lessons/' + encodeURIComponent(slug) + '/playback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ publicKey: key?.publicKey })
    })
    if (response.status === 401) throw new Error('Sign in to watch.')
    if (response.status === 403) throw new Error('An active enrollment is required.')
    if (!response.ok) throw new Error('This lesson is unavailable. Try again later.')

    const { url, expiresAt, serverTime } = await response.json()
    const position = video.currentTime
    const resume = !video.paused
    stop()
    message.textContent = ''
    video.addEventListener('loadedmetadata', () => {
      video.currentTime = position
      if (resume) video.play().catch(() => { message.textContent = 'Press play to resume.' })
    }, { once: true })

    if (!key && video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = url
    } else if (Hls.isSupported()) {
      player = new Hls(key ? privateHlsOptions(url, key.privateKey, serverTime) : {})
      player.loadSource(url)
      player.attachMedia(video)
    } else {
      throw new Error('This browser cannot play HLS.')
    }

    if (expiresAt) {
      const delay = Date.parse(expiresAt) - serverTime - 60000
      renewal = setTimeout(() => loadLesson(slug), Math.max(delay, 10000))
    }
  } catch (error) {
    stop()
    message.textContent = error.message
  }
}

loadLesson('equations') // Use 'intro' for the public lesson
window.addEventListener('pagehide', stop, { once: true })`

function VideoGuidePage() {
  return (
    <article className="docs-page">
      <DocsPageHeader eyebrow="Guide" title="Video streaming" copy="Build a course with a free introduction and a members-only lesson. DomainDrop prepares adaptive HLS streams. Your application decides who can watch each lesson." />

      <section className="delivery-doc-grid">
        <div><Globe2 size={21} /><h2>Public introduction</h2><p>Anyone with the playlist URL can watch. The link has no expiry. Use it for trailers or free classes.</p><code>public</code></div>
        <div><Lock size={21} /><h2>Private lesson</h2><p>Check the student’s enrollment on your server before issuing a temporary playback URL.</p><code>private</code></div>
      </section>

      <section className="docs-section-block">
        <h2>Upload the two lessons</h2>
        <p>Open <Link to="/app/files">Files</Link>, choose Upload file and select an MP4. Choose Public HLS for the introduction and Private HLS for the paid class. Set the maximum quality and start each upload. Once processing finishes, open the preview and copy the Video ID for each lesson.</p>
        <p>For a public-only site, copy the Public HLS link from the preview and feed it directly to your player. Keep paid videos private from the first upload. Hiding a public link behind a login page still leaves the original link accessible.</p>
        <h3>Upload from your own teacher dashboard</h3>
        <p>Check that the signed-in teacher can edit the course. From your server, request a ticket with <code>files:write</code>. Set the exact byte size, a unique path and the visibility chosen by the teacher. The example requests six qualities. The encoder skips heights above the source resolution.</p>
        <CodeBlock code={ticket} language="json" title="POST /api/v1/files/upload-url" />
        <p>Follow the <Link to="/developer/guides/upload-files">upload guide</Link> for signed PUT requests, ETags and multipart completion. Save the returned <code>file.id</code> with the lesson. Omitting <code>video</code> creates an ordinary file. For browser uploads, the video bucket must allow the uploader’s origin and expose ETag.</p>
      </section>

      <section className="docs-section-block">
        <h2>Show processing progress</h2>
        <p>After completion, poll <code>GET /api/v1/files/:fileId</code> from your backend every three seconds. Read <code>file.video.status</code> and <code>file.video.progress</code>. The original file can already be ready while its stream is encoding.</p>
        <CodeBlock title="Example during encoding" language="json" code={JSON.stringify({ file: { status: 'ready', video: { visibility: 'private', status: 'processing', progress: 52 } } }, null, 2)} />
        <p>Show a queue label for queued jobs and a percentage for processing. Stop polling on ready or failed. On failure, inspect <code>file.video.error</code>. A teacher can retry a transient failure with <code>POST /api/v1/videos/:fileId/retry</code>. Publish the lesson when the video reaches ready.</p>
      </section>

      <section className="docs-section-block">
        <h2>Check access on your server</h2>
        <p>Create a <Link to="/app/developer/api-keys">server API key</Link> with <code>files:read</code>. Set <code>DOMAIN_DROP_API_KEY</code> and <code>DOMAIN_DROP_API_BASE</code> on the server. The base must be reachable by the browser and end in <code>/api/v1</code>. Set <code>INTRO_VIDEO_ID</code> and <code>EQUATIONS_VIDEO_ID</code> to the IDs from the preview.</p>
        <p>This example assumes an Express app with optional session middleware that sets <code>req.user</code> for signed-in viewers. Replace the map with a lookup of published lessons in your database. Resolve the file and course from the same lesson so a viewer cannot substitute another video ID.</p>
        <CodeBlock title="Lesson playback route" language="javascript" code={server} />
        <p>Implement the access check using your own payment or enrollment records. This MongoDB example assumes matching ID types and a date in <code>expiresAt</code>. For a subscription, check that the active plan includes this course. For a lifetime purchase, check that payment is settled and the purchase is still valid.</p>
        <CodeBlock title="Enrollment check" language="javascript" code={enrollment} />
      </section>

      <div className="docs-callout warning">
        <ShieldCheck size={19} />
        <div><strong>Private playback requires a browser key</strong><span>Forward only the public key after verifying enrollment. The browser keeps a non-exportable private key in memory and signs every playlist, key and segment request. Each proof expires after 10 seconds and works once. Revoking enrollment blocks renewal. The current session can sign requests until it expires. Viewers can still record a lesson.</span></div>
      </div>

      <section className="docs-section-block">
        <h2>Play the lesson and renew access</h2>
        <p>Serve the page and lesson route from the same origin over HTTPS or localhost. Run <code>npm install hls.js</code> in your frontend. Save both modules below and load lesson.js after the video element. Private playback requires a browser with Web Crypto and HLS.js support. Native video tags alone cannot send the proof header.</p>
        <CodeBlock title="Lesson page" language="html" code={markup} />
        <CodeBlock title="playbackProof.js" language="javascript" code={proofHelper} />
        <CodeBlock title="lesson.js" language="javascript" code={player} />
        <p>The player asks your backend for a new link one minute before expiry. Each renewal checks enrollment again and reloads the stream at the previous position. A brief pause is possible. Public links return <code>expiresAt: null</code> and skip renewal.</p>
      </section>

      <section className="docs-section-block">
        <h2>Test the course before publishing</h2>
        <p>Open the introduction in a signed-out window. It should play. For the paid lesson, expect 401 when signed out, 403 with an expired enrollment and playback with an active enrollment. Revoke access during playback and verify that the next renewal stops the player.</p>
        <p>Paste a private playlist URL into a fresh tab. Expect 403. If the player returns 409, compare the lesson visibility with the uploaded video and check processing progress. Use the <Link to="/developer/api/files">Files API reference</Link> for the upload, playback and retry requests.</p>
      </section>
    </article>
  )
}

export default VideoGuidePage
