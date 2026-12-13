# DomainDrop video ko apni teaching website mein kaise lagayein

Is guide mein ek free **Algebra Intro** aur ek paid **Equations** class ko same website par chalate hain. Example Node.js 20+, Express 5, MongoDB aur browser mein HLS.js use karta hai. Dusre backends bhi yahi REST requests bhej sakte hain.

**Sabse important rule** — student sirf lesson ka slug aur apni temporary public key bhejta hai. Aapka server trusted session se student, verified school context se tenant aur apne database se course aur video ID nikaalta hai. Har private playback request aur renewal par enrollment check hota hai.

| Cheez | Kahan rahegi | Kaam |
|---|---|---|
| Student login cookie | Teaching website | Student ki identity verify karna |
| DomainDrop API key | Teaching backend ka secret store | File metadata aur playback session lena |
| Temporary private key | Browser memory | Har HLS request sign karna |
| Public key | Browser se teaching backend, phir DomainDrop | Playback session ko us key se bind karna |
| MinIO credentials aur VIDEO_TOKEN_SECRET | DomainDrop infrastructure | App integration ke liye inki zarurat nahi hai |

## 1. Videos upload karo

1. DomainDrop dashboard mein **Files → Upload file** kholo. Intro ke liye **Public HLS** aur paid class ke liye **Private HLS** choose karo. Original-only upload se HLS stream nahi banti.
2. Processing complete hone par preview se dono Video IDs copy karo. Agar upload khud automate karte ho, server se `POST /api/v1/files/upload-url` mein `video: { visibility: 'private', resolutions: [144, 240, 360, 720] }` bhejo. Upload complete hone ke baad `GET /api/v1/files/:fileId` par `file.video.status === 'ready'` ka wait karo. `file.video.progress` percentage hai.
3. Apni app mein teacher ko sirf uske authorized courses edit karne do. Lesson publish karte waqt uploaded video ki ownership, school mapping aur visibility verify karo. Ek shared DomainDrop account mein apne database ki tenant mapping zaroor check karo.
4. Sirf public video embed karna ho to preview ka **Public HLS link** directly HLS.js mein laga sakte ho. Public link kisi ke paas bhi chalega. Public upload ko paid banane ke liye private HLS copy banao aur purani public copy ka access hatao. Pehle downloaded copies revoke nahi hoti.

## 2. Backend configure karo

DomainDrop se playback ke liye sirf `files:read` scope wali key banao. Teacher upload ke liye alag server key par `files:write` rakho. Frontend bundle, VITE variables, browser storage aur logs mein API key mat rakho.

```dotenv
DOMAIN_DROP_API_BASE=https://api.example.com/api/v1
DOMAIN_DROP_API_KEY=<server-only-key>
```

Example host ko apne actual DomainDrop API host se replace karo. Browser ko bhi is HTTPS host tak pahunch chahiye. Player aur teaching backend ko same origin par serve karo.

Apne MongoDB mein ye fields map karo. Example mein IDs strings hain. Agar ObjectId use karte ho to query aur stored ID ka type same rakho. Har school mein lesson slug unique rakho.

```js
// lessons collection. Placeholder IDs ko actual Video IDs se replace karo.
{ schoolId: 'school-1', slug: 'intro', courseId: 'algebra',
  videoId: '<public-video-id>', visibility: 'public', published: true }
{ schoolId: 'school-1', slug: 'equations', courseId: 'algebra',
  videoId: '<private-video-id>', visibility: 'private', published: true }

// enrollments collection. expiresAt MongoDB Date hai.
{ schoolId: 'school-1', studentId: 'student-42', courseId: 'algebra',
  status: 'active', expiresAt: new Date('2030-01-01T00:00:00Z') }
```

Payment provider ka verified event milne par enrollment activate karo. Refund, chargeback ya cancellation par apne access rules ke hisaab se record update karo. Subscription plan mein course included hona chahiye. Lifetime purchase ke liye expiry query ko verified, non-refunded purchase check se replace karo aur session cap rakho.

## 3. Playback route lagao

Ye file teaching app ke backend mein add karo. Pehle session middleware se active account verify karke `req.user.id` set karo. Trusted tenant lookup se `req.schoolId` set karo. Anonymous intro ke liye bhi school resolve hona chahiye. Client se aayi `userId`, `schoolId`, `videoId`, `isPaid` ya `expiresIn` values ko authorization ke liye use mat karo.

```js
// server/lessonPlayback.mjs
import express from 'express'

export function mountLessonPlayback(app, { lessons, enrollments, verifyCsrf }) {
  const api = process.env.DOMAIN_DROP_API_BASE?.replace(/\/$/, '')
  const apiKey = process.env.DOMAIN_DROP_API_KEY
  if (!apiKey || !api || !api.endsWith('/api/v1') || new URL(api).protocol !== 'https:') {
    throw new Error('Check DomainDrop server configuration')
  }

  async function domainDrop(path, body) {
    const response = await fetch(api + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8000),
      redirect: 'error'
    })
    if (!response.ok) throw new Error('DomainDrop request failed')
    return response.json()
  }

  app.post('/api/lessons/:slug/playback', express.json({ limit: '2kb' }), verifyCsrf, async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const { slug } = req.params
    if (!req.schoolId || !/^[a-z0-9-]{1,100}$/.test(slug)) return res.sendStatus(404)

    const lesson = await lessons.findOne({ schoolId: req.schoolId, slug, published: true })
    if (!lesson || !['private', 'public'].includes(lesson.visibility)
        || !/^[a-f0-9]{24}$/i.test(lesson.videoId)) return res.sendStatus(404)

    const paid = lesson.visibility === 'private'
    const publicKey = req.body?.publicKey
    let expiresIn = 300
    if (paid) {
      if (!req.user?.id) return res.sendStatus(401)
      if (!lesson.courseId) return res.sendStatus(403)
      const enrollment = await enrollments.findOne({
        schoolId: req.schoolId,
        studentId: req.user.id,
        courseId: lesson.courseId,
        status: 'active',
        expiresAt: { $gt: new Date() }
      })
      if (!enrollment || !(enrollment.expiresAt instanceof Date)) return res.sendStatus(403)
      const remaining = Math.floor((enrollment.expiresAt.getTime() - Date.now()) / 1000)
      expiresIn = Math.min(300, remaining - 20)
      if (expiresIn < 60) return res.sendStatus(403)
      if (typeof publicKey !== 'string' || !/^[A-Za-z0-9+/]{87}=$/.test(publicKey)) {
        return res.sendStatus(400)
      }
    }

    try {
      const { file } = await domainDrop('/files/' + lesson.videoId)
      if (file.video?.visibility !== lesson.visibility || file.video.status !== 'ready') {
        return res.sendStatus(409)
      }
      const { playback } = await domainDrop('/videos/' + lesson.videoId + '/playback',
        paid ? { publicKey, expiresIn } : {})
      if (paid && !playback.expiresAt) return res.sendStatus(409)
      return res.json({
        url: api.replace(/\/v1$/, '') + playback.path,
        expiresAt: playback.expiresAt,
        serverTime: playback.serverTime
      })
    } catch {
      return res.sendStatus(502)
    }
  })
}
```

Server startup mein apne existing middleware aur database ko wire karo. `verifyCsrf` aapki app ka middleware hai jo session ke against `X-CSRF-Token` validate karta hai. Anonymous intro ke liye guest session ko bhi CSRF token do.

```js
import { mountLessonPlayback } from './lessonPlayback.mjs'

app.use(resolveSchool, loadSession)
mountLessonPlayback(app, {
  lessons: db.collection('lessons'),
  enrollments: db.collection('enrollments'),
  verifyCsrf
})
```

Session cookie par Secure, HttpOnly aur suitable SameSite policy rakho. Playback route ko per student aur IP rate-limit karo. Production error handler mein client ko stack traces aur provider responses expose mat karo. [OWASP authorization](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html) · [OWASP CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)

## 4. Browser player attach karo

Frontend mein `npm install hls.js@1` run karo. HTTPS ya localhost use karo. Private playback ke liye Web Crypto aur HLS.js supported browser chahiye. Direct `video.src` private stream ke custom proof headers nahi bhej sakta.

### browser/playbackProof.js

```js
const base64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))

export async function createPlaybackKey() {
  if (!globalThis.crypto?.subtle) throw new Error('Private playback requires HTTPS or localhost.')
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'],
  )
  const publicKey = base64(await crypto.subtle.exportKey('raw', pair.publicKey))
  return { publicKey, privateKey: pair.privateKey }
}

export function privateHlsOptions(url, privateKey, serverTime) {
  const directory = new URL('.', url)
  const token = directory.pathname.split('/').at(-2)
  const offset = serverTime - Date.now()

  return {
    async xhrSetup(xhr, requestUrl) {
      const target = new URL(requestUrl, directory)
      if (new URL('.', target).href !== directory.href) throw new Error('Unexpected playback URL')
      const asset = target.pathname.split('/').at(-1)
      const timestamp = Date.now() + offset
      const nonce = crypto.randomUUID()
      const payload = ['GET', token, asset, timestamp, nonce].join('\n')
      const signature = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(payload),
      )
      xhr.open('GET', target.href, true)
      xhr.setRequestHeader('X-Playback-Proof', [timestamp, nonce, base64(signature)].join('.'))
    },
  }
}
```

### browser/lessonPlayer.js

```js
// browser/lessonPlayer.js
import Hls from 'hls.js'
import { createPlaybackKey, privateHlsOptions } from './playbackProof.js'

export function attachLesson(video, slug, csrfToken, showError) {
  let player
  let timer
  const controller = new AbortController()

  function stop() {
    controller.abort()
    clearTimeout(timer)
    player?.destroy()
    video.pause()
    video.removeAttribute('src')
    video.load()
  }

  async function load() {
    try {
      const key = await createPlaybackKey()
      const response = await fetch('/api/lessons/' + encodeURIComponent(slug) + '/playback', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ publicKey: key.publicKey }),
        signal: controller.signal
      })
      if (response.status === 401) throw new Error('Please sign in.')
      if (response.status === 403) throw new Error('Access denied. Check your enrollment.')
      if (!response.ok) throw new Error('Lesson unavailable. Please retry.')

      const { url, serverTime, expiresAt } = await response.json()
      if (controller.signal.aborted) return
      const position = video.currentTime
      const resume = !video.paused
      player?.destroy()
      if (!expiresAt && video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = url
        return
      }
      if (!Hls.isSupported()) throw new Error('This browser needs HLS.js support.')
      const config = expiresAt ? privateHlsOptions(url, key.privateKey, serverTime) : {}
      player = new Hls({ ...config, startPosition: position })
      player.on(Hls.Events.ERROR, (_event, details) => {
        if (details.fatal && !controller.signal.aborted) {
          stop()
          showError('Playback interrupted. Reopen the lesson.')
        }
      })
      player.loadSource(url)
      player.attachMedia(video)
      if (resume) video.play().catch(() => showError('Press play to resume.'))
      if (expiresAt) {
        const delay = Date.parse(expiresAt) - serverTime - 30000
        timer = setTimeout(load, Math.max(10000, delay))
      }
    } catch (error) {
      if (controller.signal.aborted) return
      stop()
      showError(error.message)
    }
  }

  load()
  return stop
}
```

### Lesson page

Server template se escaped CSRF token aur current lesson slug render karo. Is example mein page same-origin module bundle load karta hai.

```html
<meta name="csrf-token" content="{{csrfToken}}">
<video id="lesson" data-slug="equations" controls playsinline width="100%"></video>
<p id="message" role="status"></p>
<script type="module" src="/src/watch.js"></script>
```

```js
// src/watch.js — import path apne project ke according adjust karo
import { attachLesson } from './browser/lessonPlayer.js'

const video = document.querySelector('#lesson')
const csrf = document.querySelector('meta[name="csrf-token"]').content
const stop = attachLesson(video, video.dataset.slug, csrf, (message) => {
  document.querySelector('#message').textContent = message
})
window.addEventListener('pagehide', stop, { once: true })
```

Intro ke liye `data-slug="intro"` use karo. SPA mein component unmount, logout aur lesson switch par `stop()` call karo. Logout par server session bhi revoke karo. Player renewal par position restore karta hai, isliye short pause aa sakta hai.

## 5. Access kitni der chalega?

| Control | Current behavior |
|---|---|
| Public HLS | Link ki expiry nahi hai. Free content ke liye hai. |
| Private session | Is example mein maximum 300 seconds. DomainDrop 60–86400 seconds accept karta hai. Enrollment end se 20 seconds ka margin rakha hai. Agar 80 seconds se kam bache hain to naya session deny hota hai. |
| Renewal | Expiry se lagbhag 30 seconds pehle backend enrollment dobara check karta hai. |
| Request proof | Master, quality playlist, AES key aur har chunk ke liye fresh signature. 10 seconds ki validity aur Redis mein one-time nonce. |
| Refund ya logout | Agla renewal deny hota hai. Pehle issued session se expiry tak naye requests sign ho sakte hain. Buffered video bhi chal sakti hai. |

**Copied link doosre browser mein akela kaam nahi karega.** Signature session token aur specific asset se bound hai. Public key possession device identity ya genuine browser ka certificate nahi hai. Authorized student apna client chala sakta hai, credentials share kar sakta hai ya content record kar sakta hai. Is setup se 100% copying prevention ya instant revocation guarantee nahi milti. Immediate revocation ke liye DomainDrop ko session ID revoke karne aur har media request par revocation check karne ka support chahiye. [Proof-of-possession security considerations](https://www.rfc-editor.org/rfc/rfc9449.html#section-11)

API aur reverse proxy par HTTPS aur accurate clocks rakho. Private HLS routes par shared CDN caching bypass karo. Proxy ko OPTIONS, GET aur `X-Playback-Proof` forward karna hai. Access logs, analytics aur error reports se playback token, proof header aur session cookies redact karo. Inline user content sanitize karo aur scripts ko trusted sources tak restrict karo. Page par chalne wali malicious JavaScript valid session ka misuse kar sakti hai.

## 6. Publish karne se pehle test karo

Apne staging project mein do schools, ek active student aur ek expired student se verify karo.

| Test | Expected result |
|---|---|
| Signed-out guest intro khole | Public video play ho |
| Guest paid lesson khole, valid CSRF ke saath | 401 |
| Active student apne course ka lesson khole | 200 aur adaptive playback |
| Doosre course ka student, refunded ya expired enrollment | 403 |
| Doosre school ka lesson ya unpublished slug | 404 |
| Missing ya invalid CSRF token | Middleware access deny kare |
| Private master link ko fresh tab mein kholo | 403 |
| Same proof dobara use ho ya proof 10 seconds purana ho | 403 |
| Lesson visibility aur DomainDrop visibility alag ho | 409, playback rok do |
| Enrollment revoke karke next renewal ka wait karo | 403 aur player stop ho |
| DomainDrop unavailable ho | 502, private content ke liye public fallback mat do |

Agar authorized playback par 403 mile, DevTools mein OPTIONS response, proof header ki presence, API clock aur Redis health check karo. Agar 409 mile to video processing aur visibility check karo. Player ko milne wala URL DomainDrop API ka HLS route hai. Browser ko direct MinIO credentials dene ki zarurat nahi hai.
