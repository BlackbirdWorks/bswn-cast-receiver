# bswn-cast-receiver

Custom Chromecast Web Receiver for [Blackbird White Noise (`bswn`)](https://github.com/BlackbirdWorks/bswn).

## Architecture

- **Gapless Web Audio playback**: Uses `@regosen/gapless-5` configured in WebAudio-only, single-track loop mode (`useWebAudio: true`, `useHTML5Audio: false`, `loop: true`, `singleMode: true`) to play `.opus` tracks seamlessly.
- **Lightweight CAF dummy media**: Intercepts `LOAD` requests, passes a silent 1-second placeholder (`assets/dummy-v2.mp4` for video-capable devices or `assets/dummy.mp3` for audio-only devices) to the Cast Application Framework (CAF) to keep memory usage low and prevent idle disconnects, and drives real audio through Gapless5.
- **Android TV vs. speaker behavior**: On Android TV / BRAVIA user agents, renders hidden `<video>` elements (`stealth-audio-player` and `dummy-video`) to prevent screensavers from interrupting playback. On audio-only speakers, creates a hidden `<audio>` element.
- **Hybrid local server + fallback**: When a `LOAD` URL points to the sender phone's local HTTP server (`/audio/...`), sends a 2-second `HEAD` probe with Private Network Access `targetAddressSpace`. If the probe fails, times out, or decoding fails, playback falls back to the hosted GitHub Pages assets (`https://blackbirdworks.github.io/bswn-cast-receiver/assets/<filename>`).
- **Lifecycle sync**: Syncs CAF `PAUSE`, `PLAYING`, and `REQUEST_STOP` events with Gapless5, clears loading text on load/play/pause/stop/error, stops the Cast context when backgrounded (`visibilitychange`), and manages Screen Wake Lock while visible.

## Scripts

```bash
npm run dev       # Start local Vite dev server
npm run lint      # Run ESLint
npm test          # Run Vitest unit tests with coverage gates
npm run build     # Build single-file bundle into dist/
npm run preview   # Preview built dist/ output
```

## Asset Parity

The `.opus` files in `public/assets/` must stay identical to `shared/res/raw/` in the `bswn` Android repository.
