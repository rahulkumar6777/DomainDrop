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
