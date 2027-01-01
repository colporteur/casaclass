// The old app saved a copy of itself on phones and computers. This replaces that
// copy: it clears what was saved, removes itself, and reopens the page so the
// visitor is sent to the new address.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.includes(self.registration.scope)) await caches.delete(key)
    }
    await self.registration.unregister()
    for (const client of await self.clients.matchAll({ type: 'window' })) client.navigate(client.url)
  })())
})
