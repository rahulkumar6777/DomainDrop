import { useEffect, useRef, useState } from 'react'
import AppModal from '../../components/app/AppModal.jsx'
import { privateHlsOptions } from './playbackProof.js'

function VideoPreview({ file, playback, privateKey, onClose }) {
  const player = useRef(null)
  const [error, setError] = useState('')
  const base = (import.meta.env.VITE_API_URL || '/api').replace(/\/$/, '')
  const url = new URL(base + playback.path, window.location.origin).href

  useEffect(() => {
    const video = player.current
    let stopped = false
    let hls
    const open = async () => {
      if (!privateKey && video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = url
        return
      }

      const { default: Hls } = await import('hls.js')
      if (stopped) return
      if (!Hls.isSupported()) throw new Error('This browser cannot play HLS video.')
      hls = new Hls(privateKey ? privateHlsOptions(url, privateKey, playback.serverTime) : {})
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) setError('Playback failed. Reopen the video to try again.')
      })
      hls.loadSource(url)
      hls.attachMedia(video)
    }
    open().catch((reason) => setError(reason.message))

    return () => {
      stopped = true
      hls?.destroy()
      video.removeAttribute('src')
      video.load()
    }
  }, [url, privateKey, playback.serverTime])

  return (
    <AppModal wide title={file.originalName} copy={file.video.resolutions.map((height) => height + 'p').join(' · ')} onClose={onClose}>
      <div className="app-form">
        {error && <p role="alert">{error}</p>}
        <video ref={player} width="100%" controls playsInline controlsList="nodownload" onError={() => setError('Could not play this video.')} />
        <label htmlFor="video-id">Video ID</label>
        <input id="video-id" readOnly value={file.id} onFocus={(event) => event.target.select()} />
        {file.video.visibility === 'public' && (
          <>
            <label htmlFor="video-url">Public HLS link</label>
            <input id="video-url" readOnly value={url} onFocus={(event) => event.target.select()} />
          </>
        )}
      </div>
    </AppModal>
  )
}

export default VideoPreview
